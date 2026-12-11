import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import * as jwt from 'jsonwebtoken';
import { SessionTokenClaims } from '@megabrain/contracts/cortex';

// Task 3.9: example from docs/contracts/session-token.md passes signature verification and contract schema.
const doc = readFileSync(
  join(__dirname, '../../../docs/contracts/session-token.md'),
  'utf8',
);
const block = (tag: string) => {
  const m = new RegExp('```\\w+ ' + tag + '\\n([\\s\\S]*?)\\n```').exec(doc);
  if (!m) throw new Error(`block ${tag} not found`);
  return m[1];
};

describe('docs/contracts/session-token.md', () => {
  it('пример токена подписан ключом из JWKS примера и совпадает с claims', () => {
    const { keys } = JSON.parse(block('jwks')) as { keys: { kid: string }[] };
    const token = block('token').trim();
    const header = jwt.decode(token, { complete: true })?.header;
    const jwk = keys.find((k) => k.kid === header?.kid);
    expect(jwk).toBeDefined();
    const key = createPublicKey({ key: jwk as never, format: 'jwk' });
    const claims = jwt.verify(token, key, {
      algorithms: ['ES256'],
      audience: 'megabrain-session',
      ignoreExpiration: true,
    });
    expect(claims).toEqual(JSON.parse(block('claims')));
    expect(SessionTokenClaims.safeParse(claims).success).toBe(true);
  });
});
