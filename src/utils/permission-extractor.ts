import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { MethodList } from '@utils/enum/methods';
import {
  PERMISSION_KEY,
  PermissionMetadata,
} from '@utils/decorators/permission.decorator';
import {
  CAPABILITY_PERMISSION_KEY,
  CapabilityPermissionMetadata,
} from '@utils/decorators/capability-permission.decorator';

export interface ExtractedPermission {
  name: string;
  description?: string;
  route: {
    // null for a capability permission, which belongs to no route.
    path: string | null;
    // Left undefined for a capability permission so the column default applies.
    method?: MethodList;
    resource?: string;
    isDefault?: boolean;
  }[];
}

export interface ModulePermissions {
  name: string;
  resource: string;
  hasSubmodules: boolean;
  permissions: ExtractedPermission[];
}

const REQUEST_METHOD_MAP: Partial<Record<RequestMethod, MethodList>> = {
  [RequestMethod.GET]: MethodList.GET,
  [RequestMethod.POST]: MethodList.POST,
  [RequestMethod.PUT]: MethodList.PUT,
  [RequestMethod.PATCH]: MethodList.PATCH,
  [RequestMethod.DELETE]: MethodList.DELETE,
  [RequestMethod.OPTIONS]: MethodList.OPTIONS,
  [RequestMethod.ALL]: MethodList.ANY,
};

/**
 * Utility class to extract permissions from controllers using reflection
 */
export class PermissionExtractor {
  private static reflector = new Reflector();

  /**
   * Extract permissions from a controller class
   * @param controllerClass Controller class
   * @param moduleName Module name for permissions
   * @param basePath Base path for the controller (e.g., '/api/v1/assistants')
   * @param resourceOverride Resource to use instead of the one derived from the
   *   base path. Only for a controller that declares no path of its own, where
   *   the derived value would be the version segment — see
   *   PermissionReflectionService.
   * @returns Module permissions configuration
   */
  static extractFromController(
    controllerClass: any,
    moduleName: string,
    basePath: string,
    resourceOverride?: string,
  ): ModulePermissions {
    const permissions: ExtractedPermission[] = [
      ...this.extractCapabilityPermissions(controllerClass, basePath),
    ];
    const prototype = controllerClass.prototype;
    const methodNames = Object.getOwnPropertyNames(prototype);

    for (const methodName of methodNames) {
      if (methodName === 'constructor') continue;

      const method = prototype[methodName];
      if (typeof method !== 'function') continue;

      // Get permission metadata
      const permissionMeta: PermissionMetadata = this.reflector.get(
        PERMISSION_KEY,
        method,
      );

      if (!permissionMeta) continue;

      // Get HTTP method and path from NestJS decorators
      const httpMethod = this.getHttpMethod(method);
      const methodPath = this.getMethodPath(method);

      if (!httpMethod) continue;

      const fullPath = this.buildFullPath(basePath, methodPath);

      permissions.push({
        name: permissionMeta.name,
        description: permissionMeta.description,
        route: [
          {
            path: fullPath,
            method: httpMethod,
            isDefault: permissionMeta.isDefault ?? false,
          },
        ],
      });
    }

    return {
      name: moduleName,
      resource: resourceOverride ?? this.extractResourceFromPath(basePath),
      hasSubmodules: false,
      permissions,
    };
  }

  /**
   * Read the capability permissions declared on the controller class.
   *
   * These belong to no route, so they carry a null path and leave the method
   * to the column default. The metadata sits on the class, which is why it can
   * neither overwrite nor be overwritten by the per-handler @Permission.
   */
  private static extractCapabilityPermissions(
    controllerClass: any,
    basePath: string,
  ): ExtractedPermission[] {
    const declared: CapabilityPermissionMetadata[] =
      this.reflector.get(CAPABILITY_PERMISSION_KEY, controllerClass) ?? [];

    return declared.map((capability) => ({
      name: capability.name,
      description: capability.description,
      route: [
        {
          path: null,
          resource:
            capability.resource ?? this.extractResourceFromPath(basePath),
          isDefault: capability.isDefault ?? false,
        },
      ],
    }));
  }

  /**
   * Get HTTP method from route decorators (@Get, @Post, ...).
   * NestJS stores the verb as a RequestMethod enum value (a number, where
   * RequestMethod.GET === 0), so it must be compared against undefined
   * rather than used as a truthy value.
   */
  private static getHttpMethod(method: () => void): MethodList | null {
    const methodMetadata: RequestMethod | undefined = this.reflector.get(
      METHOD_METADATA,
      method,
    );

    if (methodMetadata === undefined) {
      return null;
    }

    return REQUEST_METHOD_MAP[methodMetadata] ?? null;
  }

  /**
   * Get method path from @Get, @Post, etc. decorators
   */
  private static getMethodPath(method: () => void): string {
    const pathMetadata = this.reflector.get(PATH_METADATA, method);
    return pathMetadata && pathMetadata !== '/' ? pathMetadata : '';
  }

  /**
   * Build full path combining base path and method path
   */
  private static buildFullPath(basePath: string, methodPath: string): string {
    const cleanBasePath = basePath.replace(/\/$/, '');
    const cleanMethodPath = methodPath.replace(/^\//, '');

    if (!cleanMethodPath) {
      return cleanBasePath;
    }

    return `${cleanBasePath}/${cleanMethodPath}`;
  }

  /**
   * Extract resource name from base path
   */
  private static extractResourceFromPath(path: string): string {
    const segments = path.split('/').filter(Boolean);
    // Return the last segment as resource name (e.g., 'assistants' from '/api/v1/assistants')
    return segments[segments.length - 1] || 'unknown';
  }
}
