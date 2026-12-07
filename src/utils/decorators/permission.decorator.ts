import { SetMetadata } from '@nestjs/common';

export const PERMISSION_KEY = 'permission';

export interface PermissionMetadata {
  name: string;
  description?: string;
  resource?: string;
  isPublic?: boolean;
  isDefault?: boolean;
}

/**
 * Decorator to define permission metadata for controller methods
 * @param options Permission configuration
 */
export const Permission = (options: PermissionMetadata) =>
  SetMetadata(PERMISSION_KEY, options);
