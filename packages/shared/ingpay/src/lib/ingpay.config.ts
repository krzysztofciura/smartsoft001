/**
 * Injection token filled by the host application (`useValue` or a subclass);
 * the required fields are therefore definitely assigned, never by a constructor.
 *
 * The values come from the ING Pay panel: Sklepy → shop → Szczegóły → Dane do
 * integracji ("Identyfikator klienta", "Identyfikator sklepu", "Klucz sklepu",
 * "Token autoryzacyjny"). `test` selects the sandbox
 * (`api.sandbox.pay.ing.pl`).
 */
export class IngPayConfig {
  test?: boolean;
  /** "Identyfikator klienta": the merchant segment of every API path. */
  merchantId!: string;
  /** "Identyfikator sklepu": UUID v4 of the shop (service). */
  serviceId!: string;
  /** "Klucz sklepu": signs notifications; never sent to the API. */
  serviceKey!: string;
  /** "Token autoryzacyjny": the `Authorization: Bearer` token. */
  token!: string;
  /** Where the payer lands after the payment page (success and failure alike). */
  continueUrl!: string;
  /** HTTPS address of the notification endpoint (ING rejects localhost and ports). */
  notifyUrl?: string;
}

export const INGPAY_CONFIG_PROVIDER = 'INGPAY_CONFIG_PROVIDER';

export abstract class IIngPayConfigProvider {
  abstract get(data: any): Promise<IngPayConfig>;
}
