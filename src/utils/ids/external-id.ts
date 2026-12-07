/**
 * Внешние идентификаторы в токенах, событиях и внутреннем API (контракт cortex ↔ megabrain-core):
 * пользователь — `user:{id}` (`user:42`), сессия — строка с её номером.
 */
export const userRef = (id: number): string => `user:${id}`;

/** `user:42` → 42; `undefined` для чужого формата. */
export function parseUserRef(ref: string): number | undefined {
  const m = /^user:([1-9]\d{0,15})$/.exec(ref);
  return m ? Number(m[1]) : undefined;
}
