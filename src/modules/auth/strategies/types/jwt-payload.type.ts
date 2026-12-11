import type { CortexSessionClaims } from '@modules/auth/session-token.service';

/** Verified cortex session token. */
export type JwtPayloadType = CortexSessionClaims;
