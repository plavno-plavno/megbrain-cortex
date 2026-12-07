import type { CortexSessionClaims } from '@modules/auth/session-token.service';

/** Проверенный сессионный токен cortex. */
export type JwtPayloadType = CortexSessionClaims;
