import { HttpService } from '@nestjs/axios';
import { Logger } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { of, throwError } from 'rxjs';

import { IngPayConfig, INGPAY_CONFIG_PROVIDER } from './ingpay.config';
import { IngPayService } from './ingpay.service';

const config: IngPayConfig = {
  merchantId: 'merchant-1',
  serviceId: '11111111-2222-4333-8444-555555555555',
  serviceKey: 'service-key',
  token: 'bearer-token',
  continueUrl: 'https://shop.example/continue',
  notifyUrl: 'https://shop.example/notify',
  test: true,
};

const base = 'https://api.sandbox.pay.ing.pl/v1/merchant/merchant-1';

const started = {
  id: 't-1',
  amount: 1000,
  data: {},
  history: [{ status: 'started', data: { orderId: 'pay-1' } }],
} as any;

const order = {
  id: 'order-1',
  name: 'Order 1',
  amount: 1000,
  firstName: 'Jan',
  lastName: 'Kowalski',
  email: 'jan@example.com',
  clientIp: '127.0.0.1',
  data: {},
  options: {},
};

describe('ingpay: IngPayService', () => {
  let http: { post: jest.Mock; get: jest.Mock };
  let moduleRef: { get: jest.Mock };
  let service: IngPayService;
  let errors: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(Logger, 'warn').mockImplementation();
    errors = jest.spyOn(Logger, 'error').mockImplementation();
    http = { post: jest.fn(), get: jest.fn() };
    moduleRef = {
      get: jest.fn(() => {
        throw new Error('not registered');
      }),
    };
    service = new IngPayService(
      http as unknown as HttpService,
      config,
      moduleRef as unknown as ModuleRef,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe('create', () => {
    it('opens a payment link with the Bearer token and returns its page', async () => {
      http.post.mockReturnValueOnce(
        of({
          data: {
            payment: { id: 'pay-1', url: 'https://paywall.pay.ing.pl/s/x' },
          },
        }),
      );

      expect(await service.create(order)).toEqual({
        orderId: 'pay-1',
        redirectUrl: 'https://paywall.pay.ing.pl/s/x',
      });

      const [url, body, options] = http.post.mock.calls[0];
      expect(url).toBe(base + '/payment');
      expect(body).toEqual({
        serviceId: config.serviceId,
        amount: 1000,
        currency: 'PLN',
        orderId: 'order-1',
        title: 'Order 1',
        returnUrl: config.continueUrl,
        successReturnUrl: config.continueUrl,
        failureReturnUrl: config.continueUrl,
        notificationUrl: config.notifyUrl,
        customer: {
          firstName: 'Jan',
          lastName: 'Kowalski',
          email: 'jan@example.com',
        },
      });
      expect(options.headers.Authorization).toBe('Bearer bearer-token');
      expect(options.maxRedirects).toBe(0);
    });

    it('uses the production API without the test flag', async () => {
      service = new IngPayService(
        http as unknown as HttpService,
        { ...config, test: false },
        moduleRef as unknown as ModuleRef,
      );
      http.post.mockReturnValueOnce(
        of({
          data: { payment: { id: 'p', url: 'https://paywall.pay.ing.pl/s/x' } },
        }),
      );

      await service.create(order);

      expect(http.post.mock.calls[0][0]).toBe(
        'https://api.pay.ing.pl/v1/merchant/merchant-1/payment',
      );
    });

    it('needs both names and a positive integer amount', async () => {
      await expect(service.create({ ...order, lastName: ' ' })).rejects.toThrow(
        'first and last name',
      );
      await expect(service.create({ ...order, amount: 10.5 })).rejects.toThrow(
        'positive integer',
      );
      expect(http.post).not.toHaveBeenCalled();
    });

    it('rejects an answer without an HTTPS payment page', async () => {
      http.post.mockReturnValueOnce(
        of({
          data: { payment: { id: 'p', url: 'http://paywall.example/s/x' } },
        }),
      );

      await expect(service.create(order)).rejects.toThrow('payment page');
    });

    it('never leaks the token from a failed request', async () => {
      http.post.mockReturnValueOnce(
        throwError(() => ({
          message: 'Request failed: Authorization Bearer bearer-token',
          config: { headers: { Authorization: 'Bearer bearer-token' } },
          response: {
            status: 422,
            data: { code: 'TRX-ERROR-1', message: 'x' },
          },
        })),
      );

      const error = await service.create(order).catch((e) => e);

      expect(error.message).toBe(
        'ING Pay payment creation failed (HTTP 422 TRX-ERROR-1)',
      );
      expect(JSON.stringify(errors.mock.calls)).not.toContain('bearer-token');
    });
  });

  describe('getStatus', () => {
    it.each([
      ['new', 'pending'],
      ['pending', 'pending'],
      ['authorized', 'pending'],
      ['rejected', 'canceled'],
      ['cancelled', 'canceled'],
      ['error', 'canceled'],
      ['settled', 'completed'],
    ])('maps a link in state %s to %s', async (state, expected) => {
      http.get.mockReturnValueOnce(
        of({
          data: { payment: { id: 'pay-1', status: state, transactions: [] } },
        }),
      );

      expect((await service.getStatus(started)).status).toBe(expected);
      expect(http.get.mock.calls[0][0]).toBe(base + '/payment/pay-1');
    });

    it('reads a flat answer and treats a settled sale as completed', async () => {
      http.get.mockReturnValueOnce(
        of({
          data: {
            id: 'pay-1',
            status: 'pending',
            transactions: [
              { id: 'tr-0', type: 'sale', status: 'rejected' },
              { id: 'tr-1', type: 'sale', status: 'settled' },
            ],
          },
        }),
      );

      expect(await service.getStatus(started)).toEqual({
        status: 'completed',
        data: { paymentId: 'pay-1', status: 'pending', transactionId: 'tr-1' },
      });
    });

    it('needs the started history entry', async () => {
      await expect(
        service.getStatus({ ...started, history: [] }),
      ).rejects.toThrow('Transaction without start status');
    });
  });

  describe('refunds', () => {
    const settledPayment = of({
      data: {
        payment: {
          id: 'pay-1',
          status: 'settled',
          transactions: [{ id: 'tr-1', type: 'sale', status: 'settled' }],
        },
      },
    });

    it('refunds the settled sale with the key in the title', async () => {
      http.get
        .mockReturnValueOnce(settledPayment)
        .mockReturnValueOnce(
          of({ data: { transaction: { id: 'tr-1', refunds: [] } } }),
        );
      http.post.mockReturnValueOnce(
        of({
          data: { transaction: { id: 'rf-1', type: 'refund', status: 'new' } },
        }),
      );

      expect(
        await service.refundAmount(started, {
          amount: 250,
          key: 'key-1',
          comment: 'Partial\nrefund',
        }),
      ).toEqual({ refundId: 'rf-1', status: 'pending' });

      const [url, body, options] = http.post.mock.calls[0];
      expect(url).toBe(base + '/transaction/tr-1/refund');
      expect(body).toEqual({
        type: 'refund',
        serviceId: config.serviceId,
        amount: 250,
        title: 'Partial refund [key-1]',
      });
      expect(options.headers.Authorization).toBe('Bearer bearer-token');
    });

    it('returns the earlier refund on a retry instead of refunding twice', async () => {
      http.get.mockReturnValueOnce(settledPayment).mockReturnValueOnce(
        of({
          data: {
            transaction: {
              id: 'tr-1',
              refunds: [
                {
                  id: 'rf-1',
                  type: 'refund',
                  status: 'settled',
                  title: 'x [key-1]',
                },
              ],
            },
          },
        }),
      );

      expect(
        await service.refundAmount(started, {
          amount: 250,
          key: 'key-1',
          comment: '',
        }),
      ).toEqual({ refundId: 'rf-1', status: 'succeeded' });
      expect(http.post).not.toHaveBeenCalled();
    });

    it('refuses without a settled sale or with a malformed key', async () => {
      http.get.mockReturnValueOnce(
        of({
          data: {
            payment: { id: 'pay-1', status: 'pending', transactions: [] },
          },
        }),
      );

      await expect(
        service.refundAmount(started, { amount: 1, key: 'k', comment: '' }),
      ).rejects.toThrow('settled sale');
      await expect(
        service.refundAmount(started, {
          amount: 1,
          key: 'bad key]',
          comment: '',
        }),
      ).rejects.toThrow('key');
    });

    it('full refund uses the transaction amount and a stable key', async () => {
      http.get
        .mockReturnValueOnce(settledPayment)
        .mockReturnValueOnce(of({ data: { id: 'tr-1', refunds: [] } }));
      http.post.mockReturnValueOnce(
        of({ data: { transaction: { id: 'rf-2', status: 'pending' } } }),
      );

      await service.refund(started, 'Cancel');

      expect(http.post.mock.calls[0][1]).toMatchObject({
        amount: 1000,
        title: 'Cancel [full-t-1]',
      });
    });

    it.each([
      ['settled', 'succeeded'],
      ['rejected', 'failed'],
      ['cancelled', 'failed'],
      ['error', 'failed'],
      ['pending', 'pending'],
    ])('reads a refund in state %s as %s', async (state, expected) => {
      http.get.mockReturnValueOnce(
        of({ data: { transaction: { id: 'rf-1', status: state } } }),
      );

      expect(await service.refundStatus(started, 'rf-1')).toEqual({
        refundId: 'rf-1',
        status: expected,
      });
      expect(http.get.mock.calls[0][0]).toBe(base + '/transaction/rf-1');
    });
  });

  it('takes the configuration from the provider when registered', async () => {
    const provided = { ...config, merchantId: 'other' };
    moduleRef.get.mockImplementation((token) => {
      expect(token).toBe(INGPAY_CONFIG_PROVIDER);
      return { get: async () => provided };
    });
    http.get.mockReturnValueOnce(
      of({ data: { payment: { id: 'pay-1', status: 'new' } } }),
    );

    await service.getStatus(started);

    expect(http.get.mock.calls[0][0]).toBe(
      'https://api.sandbox.pay.ing.pl/v1/merchant/other/payment/pay-1',
    );
  });
});
