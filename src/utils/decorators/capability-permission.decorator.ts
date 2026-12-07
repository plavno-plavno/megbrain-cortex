import { SetMetadata } from '@nestjs/common';

export const CAPABILITY_PERMISSION_KEY = 'capability-permission';

export interface CapabilityPermissionMetadata {
  name: string;
  description?: string;
  resource?: string;
  isDefault?: boolean;
}

/**
 * Declares permissions that are not tied to a route.
 *
 * A capability is something a role may be granted that has no endpoint of its
 * own — "may act on another user's data", for instance. The per-route
 * @Permission decorator cannot express it: it is read one entry per handler,
 * and a capability has no handler to sit on.
 *
 * Applied to the controller class rather than a method, so it can never
 * collide with or overwrite the route permissions declared inside it. The
 * seeder emits a row per declared capability with a null path — see
 * PermissionExtractor.
 *
 * @example
 * @CapabilityPermission({
 *   name: 'Access addresses of other users',
 *   resource: 'address',
 * })
 * @Controller({ path: 'address', version: '1' })
 * export class AddressController {}
 */
export const CapabilityPermission = (
  ...permissions: CapabilityPermissionMetadata[]
) => SetMetadata(CAPABILITY_PERMISSION_KEY, permissions);
