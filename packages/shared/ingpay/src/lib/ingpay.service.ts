import { HttpService } from '@nestjs/axios';
import { Injectable, Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { firstValueFrom } from 'rxjs';

import {
  ITransPaymentSingleService,
  ITransRefundRequest,
  ITransRefundResult,
  Trans,
  TransStatus,
} from '@smartsoft001/trans-domain';

import {
  IIngPayConfigProvider,
  INGPAY_CONFIG_PROVIDER,
  IngPayConfig,
} from './ingpay.config';

function responseOf(e: unknown): { status?: number; data?: unknown } {
  if (
    typeof e === 'object' &&
    e !== null &&
    'response' in e &&
    typeof e.response === 'object' &&
    e.response !== null
  ) {
    const response = e.response as { status?: unknown; data?: unknown };
    return {
      status: typeof response.status === 'number' ? response.status : undefined,
      data: response.data,
    };
  }

  return {};
}

/**
 * HTTP errors retain the request, and every ING Pay request carries the
 * Bearer token. Neither the raw error nor its message may reach a log or an
 * upstream handler, so only the operation, the HTTP status and ING's own
 * error code (e.g. `TRX-ERROR-120100`) survive.
 */
function ingPayFailure(operation: string, e: unknown): Error {
  const { status, data } = responseOf(e);
  const code =
    typeof data === 'object' &&
    data !== null &&
    'code' in data &&
    typeof data.code === 'string' &&
    /^[A-Z0-9_-]{1,40}$/.test(data.code)
      ? data.code
      : undefined;
  const message =
    `ING Pay ${operation} failed` +
    (status === undefined ? '' : ` (HTTP ${status}${code ? ' ' + code : ''})`);

  Logger.error(message, IngPayService.name);

  return new Error(message);
}

/** ING Pay statuses of payments, transactions and refunds. */
type IngPayStatus =
  | 'new'
  | 'pending'
  | 'settled'
  | 'authorized'
  | 'rejected'
  | 'cancelled'
  | 'error';

interface IngPayTransaction {
  id: string;
  type: 'sale' | 'refund';
  status: IngPayStatus;
  amount?: number | string;
  title?: string;
  refunds?: IngPayTransaction[];
}

/**
 * ING Pay (formerly imoje) through a hosted payment link: `create` opens a
 * link (`POST /payment`) and redirects the payer to its page, where every
 * method enabled for the shop is offered (no card data passes through the
 * shop, so no PCI DSS). `getStatus` reads the link and its transactions;
 * refunds go to the settled sale transaction.
 */
@Injectable()
export class IngPayService implements ITransPaymentSingleService {
  constructor(
    private readonly httpService: HttpService,
    private config: IngPayConfig,
    private moduleRef: ModuleRef,
  ) {}

  async create(obj: {
    id: string;
    name: string;
    amount: number;
    firstName?: string;
    lastName?: string;
    email?: string;
    contactPhone?: string;
    clientIp: string;
    data: any;
    options?: any;
  }): Promise<{ orderId: string; redirectUrl: string }> {
    const config = await this.getConfig(obj.data);

    if (!Number.isSafeInteger(obj.amount) || obj.amount <= 0)
      throw new Error('ING Pay amount must be a positive integer');
    // The payment link requires both names; ING rejects empty ones anyway.
    const firstName = obj.firstName?.trim();
    const lastName = obj.lastName?.trim();
    if (!firstName || !lastName)
      throw new Error('ING Pay needs the payer first and last name');

    const data: Record<string, unknown> = {
      serviceId: config.serviceId,
      amount: obj.amount,
      currency: 'PLN',
      orderId: String(obj.id).slice(0, 100),
      title: String(obj.name).slice(0, 255),
      returnUrl: config.continueUrl,
      successReturnUrl: config.continueUrl,
      failureReturnUrl: config.continueUrl,
      customer: {
        firstName: firstName.slice(0, 100),
        lastName: lastName.slice(0, 100),
        ...(obj.email ? { email: obj.email } : {}),
        ...(obj.contactPhone ? { phone: obj.contactPhone } : {}),
      },
    };
    if (config.notifyUrl) data['notificationUrl'] = config.notifyUrl;

    let response;
    try {
      response = await firstValueFrom(
        this.httpService.post(this.url(config, 'payment'), data, {
          headers: this.headers(config),
          maxRedirects: 0,
        }),
      );
    } catch (e) {
      throw ingPayFailure('payment creation', e);
    }

    const payment = response.data?.payment;
    if (typeof payment?.id !== 'string' || !payment.id)
      throw new Error('ING Pay payment answer without an id');
    if (!this.isHttps(payment.url))
      throw new Error('ING Pay payment answer without a payment page');

    return { orderId: payment.id, redirectUrl: payment.url };
  }

  /**
   * A settled sale transaction of the link is a completed payment, whatever
   * the link says; otherwise the link status decides: `new`, `pending` and
   * `authorized` are pending, `rejected`, `cancelled` and `error` canceled.
   */
  async getStatus<T>(
    trans: Trans<T>,
  ): Promise<{ status: TransStatus; data: any }> {
    const config = await this.getConfig(trans.data);
    const payment = await this.payment(trans, config);
    const sales: IngPayTransaction[] = Array.isArray(payment.transactions)
      ? payment.transactions.filter(
          (x: IngPayTransaction) => x?.type === 'sale',
        )
      : [];
    const settled = sales.find((x) => x.status === 'settled');

    return {
      status: settled ? 'completed' : this.statusOf(payment.status),
      data: {
        paymentId: payment.id,
        status: payment.status,
        ...(settled ? { transactionId: settled.id } : {}),
      },
    };
  }

  async refund(trans: Trans<any>, comment: string): Promise<any> {
    return this.refundAmount(trans, {
      amount: trans.amount,
      key: 'full-' + String(trans.id).replace(/[^A-Za-z0-9_-]/g, ''),
      comment,
    });
  }

  /**
   * Partial refund of the settled sale transaction. ING Pay has no
   * idempotency key, so the refund key goes into the refund title
   * (`[key]`) and the transaction's refunds are read first: a retry after a
   * lost answer finds the earlier refund instead of refunding twice.
   */
  async refundAmount(
    trans: Trans<any>,
    refund: ITransRefundRequest,
  ): Promise<ITransRefundResult> {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(refund.key))
      throw new Error('ING Pay refund key is malformed');
    if (!Number.isSafeInteger(refund.amount) || refund.amount <= 0)
      throw new Error('ING Pay refund amount must be a positive integer');

    const config = await this.getConfig(trans.data);
    const payment = await this.payment(trans, config);
    const sale = (payment.transactions ?? []).find(
      (x: IngPayTransaction) => x?.type === 'sale' && x.status === 'settled',
    );
    if (!sale?.id) throw new Error('ING Pay payment without a settled sale');

    const marker = '[' + refund.key + ']';
    const earlier = (await this.transaction(sale.id, config)).refunds?.find(
      (x) => typeof x?.title === 'string' && x.title.includes(marker),
    );
    if (earlier) return this.refundResult(earlier);

    const comment = refund.comment.replace(/[\r\n]+/g, ' ').trim();
    const data = {
      type: 'refund',
      serviceId: config.serviceId,
      amount: refund.amount,
      title:
        (comment ? comment.slice(0, 255 - marker.length - 1) + ' ' : '') +
        marker,
    };

    let response;
    try {
      response = await firstValueFrom(
        this.httpService.post(
          this.url(config, 'transaction', sale.id, 'refund'),
          data,
          { headers: this.headers(config), maxRedirects: 0 },
        ),
      );
    } catch (e) {
      throw ingPayFailure('refund', e);
    }

    return this.refundResult(response.data?.transaction ?? response.data);
  }

  async refundStatus(
    trans: Trans<any>,
    refundId: string,
  ): Promise<ITransRefundResult> {
    const config = await this.getConfig(trans.data);

    return this.refundResult(await this.transaction(refundId, config));
  }

  private refundResult(refund: any): ITransRefundResult {
    if (typeof refund?.id !== 'string' || !refund.id)
      throw new Error('ING Pay refund answer without a refund id');
    const status =
      refund.status === 'settled'
        ? 'succeeded'
        : ['rejected', 'cancelled', 'error'].includes(refund.status)
          ? 'failed'
          : 'pending';

    return { refundId: refund.id, status };
  }

  private async payment(trans: Trans<any>, config: IngPayConfig) {
    const url = this.url(config, 'payment', this.getOrderId(trans));
    let response;
    try {
      response = await firstValueFrom(
        this.httpService.get(url, {
          headers: this.headers(config),
          maxRedirects: 0,
        }),
      );
    } catch (e) {
      throw ingPayFailure('status lookup', e);
    }

    // The schema wraps the link in `payment`, the documented example is flat.
    const payment = response.data?.payment ?? response.data;
    if (typeof payment?.id !== 'string')
      throw new Error('ING Pay status answer without a payment');

    return payment;
  }

  private async transaction(
    id: string,
    config: IngPayConfig,
  ): Promise<IngPayTransaction> {
    let response;
    try {
      response = await firstValueFrom(
        this.httpService.get(this.url(config, 'transaction', id), {
          headers: this.headers(config),
          maxRedirects: 0,
        }),
      );
    } catch (e) {
      throw ingPayFailure('transaction lookup', e);
    }

    // As with payments: wrapped in the schema, flat in the example.
    return response.data?.transaction ?? response.data;
  }

  private statusOf(status: unknown): TransStatus {
    switch (status) {
      case 'settled':
        return 'completed';
      case 'rejected':
      case 'cancelled':
      case 'error':
        return 'canceled';
      default:
        return 'pending';
    }
  }

  private getOrderId(trans: Trans<any>): string {
    const historyItem = trans.history.find((x) => x.status === 'started');

    if (!historyItem?.data?.orderId) {
      throw new Error('Transaction without start status');
    }

    return historyItem.data.orderId;
  }

  private headers(config: IngPayConfig) {
    return {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + config.token,
    };
  }

  private url(config: IngPayConfig, ...segments: string[]): string {
    const base = config.test
      ? 'https://api.sandbox.pay.ing.pl/v1/merchant/'
      : 'https://api.pay.ing.pl/v1/merchant/';

    return (
      base + [config.merchantId, ...segments].map(encodeURIComponent).join('/')
    );
  }

  private isHttps(url: unknown): url is string {
    if (typeof url !== 'string') return false;
    try {
      return new URL(url).protocol === 'https:';
    } catch {
      return false;
    }
  }

  private async getConfig(data: any): Promise<IngPayConfig> {
    let provider: IIngPayConfigProvider | undefined;
    try {
      provider = this.moduleRef.get(INGPAY_CONFIG_PROVIDER, { strict: false });
    } catch {
      provider = undefined;
    }
    if (!provider) {
      Logger.warn('ING Pay config provider not found', IngPayService.name);
      return this.config;
    }

    // A provider that fails (settings missing or unreadable) stops the call:
    // falling back to the static configuration could use other credentials.
    return provider.get(data);
  }
}
