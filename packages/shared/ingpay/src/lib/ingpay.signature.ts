import { createHash, timingSafeEqual } from 'crypto';

const ALGORITHMS = ['sha224', 'sha256', 'sha384', 'sha512'] as const;

export type IngPaySignatureAlgorithm = (typeof ALGORITHMS)[number];

/**
 * Checks an ING Pay notification. The `X-Imoje-Signature` header reads
 * `merchantid=…;serviceid=…;signature=…;alg=…`, and the signature is the hex
 * digest of the raw body followed directly by the shop key (no HMAC, no
 * separator). The merchant and shop in the header must be the configured
 * ones: a valid signature of another shop of the same merchant is rejected.
 *
 * `rawBody` must be the exact bytes received — never a re-serialized object.
 * Report notifications (csv, mt940) are unsigned and are always rejected here.
 */
export function verifyIngPayNotification(
  header: string | undefined | null,
  rawBody: string | Buffer,
  config: { merchantId: string; serviceId: string; serviceKey: string },
): boolean {
  if (typeof header !== 'string' || header.length > 1024) return false;
  if (!config.serviceKey || !config.merchantId || !config.serviceId)
    return false;

  const fields = new Map<string, string>();
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at <= 0) return false;
    const name = part.slice(0, at).trim().toLowerCase();
    if (fields.has(name)) return false;
    fields.set(name, part.slice(at + 1).trim());
  }

  const alg = fields.get('alg') as IngPaySignatureAlgorithm | undefined;
  const signature = fields.get('signature') ?? '';
  if (!alg || !ALGORITHMS.includes(alg)) return false;
  if (fields.get('merchantid') !== config.merchantId) return false;
  if (fields.get('serviceid') !== config.serviceId) return false;
  if (!/^[0-9a-f]+$/i.test(signature)) return false;

  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody);
  const expected = createHash(alg)
    .update(Buffer.concat([body, Buffer.from(config.serviceKey)]))
    .digest();
  const received = Buffer.from(signature, 'hex');

  return (
    received.length === expected.length && timingSafeEqual(received, expected)
  );
}
