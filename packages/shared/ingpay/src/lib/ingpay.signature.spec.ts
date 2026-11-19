import { createHash } from 'crypto';

import { verifyIngPayNotification } from './ingpay.signature';

const config = {
  merchantId: 'merchant-1',
  serviceId: '11111111-2222-4333-8444-555555555555',
  serviceKey: 'service-key',
};
const body = '{"transaction":{"id":"tr-1","status":"settled"}}';

function header(
  alg: string,
  raw = body,
  merchant = config.merchantId,
  service = config.serviceId,
): string {
  const signature = createHash(alg)
    .update(raw + config.serviceKey)
    .digest('hex');
  return `merchantid=${merchant};serviceid=${service};signature=${signature};alg=${alg}`;
}

describe('ingpay: verifyIngPayNotification', () => {
  it.each(['sha224', 'sha256', 'sha384', 'sha512'])(
    'accepts a body signed with %s',
    (alg) => {
      expect(verifyIngPayNotification(header(alg), body, config)).toBe(true);
      expect(
        verifyIngPayNotification(header(alg), Buffer.from(body), config),
      ).toBe(true);
    },
  );

  it('rejects a changed body', () => {
    expect(
      verifyIngPayNotification(
        header('sha256'),
        body.replace('settled', 'new'),
        config,
      ),
    ).toBe(false);
  });

  it('rejects another merchant or shop even with a valid signature', () => {
    expect(
      verifyIngPayNotification(
        header('sha256', body, 'merchant-2'),
        body,
        config,
      ),
    ).toBe(false);
    expect(
      verifyIngPayNotification(
        header('sha256', body, config.merchantId, 'other-service'),
        body,
        config,
      ),
    ).toBe(false);
  });

  it.each([
    undefined,
    '',
    'garbage',
    header('md5'),
    header('sha256').replace('alg=sha256', 'alg=sha256;alg=sha512'),
    header('sha256').replace(/signature=[0-9a-f]+/, 'signature=zz'),
    header('sha256').replace(/signature=[0-9a-f]+/, 'signature=abcd'),
  ])('rejects a malformed header %#', (value) => {
    expect(verifyIngPayNotification(value, body, config)).toBe(false);
  });

  it('rejects everything without a shop key', () => {
    expect(
      verifyIngPayNotification(header('sha256'), body, {
        ...config,
        serviceKey: '',
      }),
    ).toBe(false);
  });
});
