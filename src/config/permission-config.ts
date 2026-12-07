import {
  SUPERUSER_ROLE,
  TYPICAL_ROLES,
} from 'src/database/seeds/roles/typical-roles';
import { MethodList } from '@utils/enum/methods';

// All permissions are now handled by decorators in controllers
// No permission module imports needed

interface PermissionConfigInterface {
  roles: Array<rolePayload>;
  defaultRoutes?: Array<RoutePayloadInterface>;
}

interface rolePayload {
  id: number;
  name: string;
  description: string;
}

export interface RoutePayloadInterface {
  // null for a capability permission, which belongs to no route.
  path: string | null;
  // Omitted for a capability permission so the column default applies.
  method?: MethodList;
  resource?: string;
  description?: string;
  isDefault?: boolean;
  id?: number;
}

export interface ModulesPayloadInterface {
  name: string;
  resource: string;
  hasSubmodules: boolean;
  route?: string;
  submodules?: Array<SubModulePayloadInterface>;
  permissions?: Array<PermissionPayload>;
}

export interface SubModulePayloadInterface {
  name: string;
  resource?: string;
  route?: string;
  permissions?: Array<PermissionPayload>;
}

export interface PermissionPayload {
  name: string;
  resource?: string;
  route: Array<RoutePayloadInterface>;
}

// Permissions themselves are declared by decorators in controllers and are
// seeded from reflection over them — @Permission per route,
// @CapabilityPermission on the controller class. This configuration only
// carries the seeded roles.
export const PermissionConfiguration: PermissionConfigInterface = {
  roles: [
    SUPERUSER_ROLE,
    ...TYPICAL_ROLES.map(({ id, name, description }) => ({
      id,
      name,
      description,
    })),
  ],
};
