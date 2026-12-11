/**
 * External identifiers in tokens, events, and the internal API (cortex ↔ megabrain-core contract):
 * user is `user:{id}` (`user:42`), session is a string containing its ID.
 */
export const userRef = (id: number): string => `user:${id}`;

/** `user:42` → 42; `undefined` for unrecognized formats. */
export function parseUserRef(ref: string): number | undefined {
  const m = /^user:([1-9]\d{0,15})$/.exec(ref);
  return m ? Number(m[1]) : undefined;
}
