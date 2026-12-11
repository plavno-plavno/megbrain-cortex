import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';
import * as jwt from 'jsonwebtoken';
import {
  CapabilityTokenClaims,
  EXAMPLE_CAPABILITY_CLAIMS_LIST,
} from '@megabrain/contracts/cortex';

// Task 7.8: the example from docs/contracts/capability-token.md passes signature verification and the contract schema.
const doc = readFileSync(
  join(__dirname, '../../../docs/contracts/capability-token.md'),
  'utf8',
);
const block = (tag: string) => {
  const m = new RegExp('```\\w+ ' + tag + '\\n([\\s\\S]*?)\\n```').exec(doc);
  if (!m) throw new Error(`block ${tag} not found`);
  return m[1];
};

describe('docs/contracts/capability-token.md', () => {
  it('пример подписан ключом из JWKS примера, claims — общий пример contracts', () => {
    const { keys } = JSON.parse(block('jwks')) as { keys: { kid: string }[] };
    const token = block('token').trim();
    const kid = jwt.decode(token, { complete: true })?.header.kid;
    const key = createPublicKey({
      key: keys.find((k) => k.kid === kid) as never,
      format: 'jwk',
    });
    const claims = jwt.verify(token, key, {
      algorithms: ['ES256'],
      audience: 'megabrain-run',
      ignoreExpiration: true,
    });
    expect(claims).toEqual(JSON.parse(block('claims')));
    expect(claims).toEqual(EXAMPLE_CAPABILITY_CLAIMS_LIST);
    expect(CapabilityTokenClaims.safeParse(claims).success).toBe(true);
  });
});
