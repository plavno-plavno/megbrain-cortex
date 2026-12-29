import { Injectable, OnModuleInit } from '@nestjs/common';
import { DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { PermissionExtractor } from './permission-extractor';
import { ModulesPayloadInterface } from '@config/permission-config';
import { PERMISSION_KEY } from './decorators/permission.decorator';
import { CAPABILITY_PERMISSION_KEY } from './decorators/capability-permission.decorator';

/**
 * Global service for generating permissions from controllers using reflection
 * Automatically scans all controllers with @Permission decorators
 * Replaces the manual permission files mechanism
 */
@Injectable()
export class PermissionReflectionService implements OnModuleInit {
  private controllers: Map<string, any> = new Map();

  /**
   * The resource a permission is seeded under is derived from the controller's
   * @Controller path — the resource given in @Permission is not read for route
   * permissions. A controller that declares no path leaves only the version
   * segment behind, so its permissions would seed under 'v1' and appear that
   * way in GET /permissions/resources, which the panel renders as its resource
   * list. Naming the resource here keeps the derivation untouched for every
   * other controller.
   */
  private static readonly RESOURCE_OVERRIDES: Record<string, string> = {
    CommentController: 'comment',
    PaymentController: 'payment',
  };

  constructor(
    private readonly discoveryService: DiscoveryService,
    private readonly metadataScanner: MetadataScanner,
    private readonly reflector: Reflector,
  ) {}

  /**
   * Automatically scan and register all controllers with @Permission decorators
   */
  async onModuleInit() {
    await this.scanControllers();
  }

  /**
   * Manually load and scan controllers for seeding context
   * This bypasses NestJS module dependency issues
   */
  async loadControllersForSeeding() {
    // Manually import and register controllers
    const controllerClasses = await this.importControllerClasses();

    for (const controllerClass of controllerClasses) {
      const controllerPath = this.getControllerPath(controllerClass);

      if (!controllerPath) continue;

      // Check if controller has any methods with @Permission decorators
      const hasPermissionMethods =
        this.hasPermissionDecorators(controllerClass);

      if (hasPermissionMethods) {
        const moduleName = this.generateModuleName(controllerClass.name);
        const basePath = `/api/v1${controllerPath}`;
        const resourceOverride =
          PermissionReflectionService.RESOURCE_OVERRIDES[controllerClass.name];
        const resource =
          resourceOverride ?? this.extractResourceFromPath(controllerPath);

        this.controllers.set(moduleName, {
          controllerClass,
          basePath,
          resource,
          resourceOverride,
          moduleName,
        });
      }
    }
  }

  /**
   * Dynamically import controller classes to avoid module dependency issues
   */
  private async importControllerClasses(): Promise<any[]> {
    const controllers: any[] = [];

    try {
      // Import controllers that we know have @Permission decorators
      const controllerImports = [
        () =>
          import('../modules/users/users.controller').then(
            (m) => m.UsersController,
          ),
        () =>
          import('../modules/organizations/organization.controller').then(
            (m) => m.OrganizationController,
          ),
        () =>
          import('../modules/permission/permissions.controller').then(
            (m) => m.PermissionsController,
          ),
        () =>
          import('../modules/role/roles.controller').then(
            (m) => m.RolesController,
          ),
        () =>
          import('../modules/auth/auth.controller').then(
            (m) => m.AuthController,
          ),
        () =>
          import('../modules/departments/department.controller').then(
            (m) => m.DepartmentsController,
          ),
        () =>
          import('../modules/authz/authz.controller').then(
            (m) => m.AuthzController,
          ),
        () =>
          import('../modules/devices/devices.controller').then(
            (m) => m.DevicesAdminController,
          ),
        () =>
          import('../modules/audit/audit.controller').then(
            (m) => m.AuditController,
          ),
        () =>
          import('../modules/tools/tools.controller').then(
            (m) => m.ToolsAdminController,
          ),
        () =>
          import('../modules/connections/connections.controller').then(
            (m) => m.ConnectionsAdminController,
          ),
        () =>
          import('../modules/connectors/registry.module').then(
            (m) => m.ConnectorAdminController,
          ),
        () =>
          import('../modules/agents/agents.controller').then(
            (m) => m.AgentsAdminController,
          ),
        () =>
          import('../modules/agents/builder/builder.controller').then(
            (m) => m.BuilderController,
          ),
        () =>
          import('../modules/llm/llm.controller').then(
            (m) => m.LlmAdminController,
          ),
        () =>
          import('../modules/runs/runs.controller').then(
            (m) => m.PolicyAdminController,
          ),
        () =>
          import('../modules/provisioning/provisioning.controller').then(
            (m) => m.ProvisioningAdminController,
          ),
        () =>
          import('../modules/shutdown/shutdown.controller').then(
            (m) => m.ShutdownController,
          ),
        () =>
          import('../modules/console/console.controller').then(
            (m) => m.ConsoleController,
          ),
        () =>
          import('../modules/console/databases.controller').then(
            (m) => m.DatabasesController,
          ),
        () =>
          import('../modules/console/role-access.controller').then(
            (m) => m.RoleAccessController,
          ),
        () =>
          import('../modules/mcp/mcp-admin.controller').then(
            (m) => m.McpAdminController,
          ),
        () =>
          import('../modules/departments/departments-admin.controller').then(
            (m) => m.DepartmentsAdminController,
          ),
        () =>
          import('../modules/directory/directory.controller').then(
            (m) => m.DirectoryController,
          ),
        () =>
          import('../modules/observability/observability.controller').then(
            (m) => m.ObservabilityController,
          ),
        () =>
          import('../modules/spaces/spaces.controller').then(
            (m) => m.SpacesController,
          ),
        () =>
          import('../modules/spaces/admin-spaces.controller').then(
            (m) => m.AdminSpacesController,
          ),
        () =>
          import('../modules/quotas/quotas.controller').then(
            (m) => m.AdminQuotasController,
          ),
        () =>
          import('../modules/contexts/contexts-admin.controller').then(
            (m) => m.ContextsAdminController,
          ),
      ];

      // Load all controllers in parallel
      const loadedControllers = await Promise.allSettled(
        controllerImports.map((importFn) => importFn()),
      );

      // Filter successful imports, surfacing failures instead of dropping
      // them silently (a broken import here means those permissions never
      // get seeded, with no other signal that anything went wrong).
      for (const result of loadedControllers) {
        if (result.status === 'fulfilled' && result.value) {
          controllers.push(result.value);
        } else if (result.status === 'rejected') {
          console.warn(
            'Failed to load controller for seeding:',
            result.reason?.message ?? result.reason,
          );
        }
      }
    } catch (error) {
      console.warn('Some controllers could not be loaded:', error.message);
    }

    return controllers;
  }

  /**
   * Scan all controllers in the application for @Permission decorators
   */
  private scanControllers(): void {
    const controllers = this.discoveryService.getControllers();

    for (const controller of controllers) {
      const { metatype } = controller;

      if (!metatype) continue;

      const controllerPath = this.getControllerPath(metatype);

      if (!controllerPath) continue;

      // Check if controller has any methods with @Permission decorators
      const hasPermissionMethods = this.hasPermissionDecorators(metatype);

      if (hasPermissionMethods) {
        const moduleName = this.generateModuleName(metatype.name);
        const basePath = `/api/v1${controllerPath}`;
        const resourceOverride =
          PermissionReflectionService.RESOURCE_OVERRIDES[metatype.name];
        const resource =
          resourceOverride ?? this.extractResourceFromPath(controllerPath);

        this.controllers.set(moduleName, {
          controllerClass: metatype,
          basePath,
          resource,
          resourceOverride,
          moduleName,
        });
      }
    }
  }

  /**
   * Check if controller has methods with @Permission decorators
   */
  private hasPermissionDecorators(controllerClass: any): boolean {
    const capabilityMeta = this.reflector.get(
      CAPABILITY_PERMISSION_KEY,
      controllerClass,
    );
    if (Array.isArray(capabilityMeta) && capabilityMeta.length > 0) {
      return true;
    }

    const prototype = controllerClass.prototype;
    const methodNames = Object.getOwnPropertyNames(prototype);

    for (const methodName of methodNames) {
      if (methodName === 'constructor') continue;

      const method = prototype[methodName];
      if (typeof method !== 'function') continue;

      const permissionMeta = this.reflector.get(PERMISSION_KEY, method);
      if (permissionMeta) {
        return true;
      }
    }

    return false;
  }

  /**
   * Get controller path from @Controller decorator
   */
  private getControllerPath(controllerClass: any): string | null {
    const controllerMeta = this.reflector.get('path', controllerClass);
    return controllerMeta || null;
  }

  /**
   * Generate module name from controller class name
   */
  private generateModuleName(controllerName: string): string {
    // Convert 'AssistantsController' to 'Assistants management'
    const baseName = controllerName.replace('Controller', '');
    return `${baseName} management`;
  }

  /**
   * Generate all registered module permissions using reflection
   * @returns Array of module permissions compatible with PermissionConfiguration
   */
  generateAllModulePermissions(): ModulesPayloadInterface[] {
    const modulePermissions: ModulesPayloadInterface[] = [];

    for (const [, config] of this.controllers) {
      const extractedPermissions = PermissionExtractor.extractFromController(
        config.controllerClass,
        config.moduleName,
        config.basePath,
        config.resourceOverride,
      );

      const modulePermission: ModulesPayloadInterface = {
        name: extractedPermissions.name,
        resource: extractedPermissions.resource,
        hasSubmodules: extractedPermissions.hasSubmodules,
        permissions: extractedPermissions.permissions.map((permission) => ({
          name: permission.name,
          resource: config.resource,
          route: permission.route,
        })),
      };

      modulePermissions.push(modulePermission);
    }

    return modulePermissions;
  }

  /**
   * Generate permissions for a specific module
   * @param moduleName Module name to generate permissions for
   * @returns Module permissions or null if module not found
   */
  generateModulePermissions(
    moduleName: string,
  ): ModulesPayloadInterface | null {
    const config = this.controllers.get(moduleName);
    if (!config) {
      return null;
    }

    const extractedPermissions = PermissionExtractor.extractFromController(
      config.controllerClass,
      config.moduleName,
      config.basePath,
      config.resourceOverride,
    );

    return {
      name: extractedPermissions.name,
      resource: extractedPermissions.resource,
      hasSubmodules: extractedPermissions.hasSubmodules,
      permissions: extractedPermissions.permissions.map((permission) => ({
        name: permission.name,
        resource: config.resource,
        route: permission.route,
      })),
    };
  }

  /**
   * Get all registered controller names
   * @returns Array of registered module names
   */
  getRegisteredModules(): string[] {
    return Array.from(this.controllers.keys());
  }

  /**
   * Check if a module is registered
   * @param moduleName Module name to check
   * @returns Whether the module is registered
   */
  isModuleRegistered(moduleName: string): boolean {
    return this.controllers.has(moduleName);
  }

  /**
   * Extract resource name from base path
   * @param path API path
   * @returns Resource name
   */
  private extractResourceFromPath(path: string): string {
    const segments = path.split('/').filter(Boolean);
    return segments[segments.length - 1] || 'unknown';
  }

  /**
   * Get debug information about scanned controllers
   * @returns Array of controller information for debugging
   */
  getScannedControllersInfo(): Array<{
    moduleName: string;
    controllerName: string;
    basePath: string;
    resource: string;
    methodCount: number;
  }> {
    const info: Array<any> = [];

    for (const [, config] of this.controllers) {
      const extractedPermissions = PermissionExtractor.extractFromController(
        config.controllerClass,
        config.moduleName,
        config.basePath,
        config.resourceOverride,
      );

      info.push({
        moduleName: config.moduleName,
        controllerName: config.controllerClass.name,
        basePath: config.basePath,
        resource: config.resource,
        methodCount: extractedPermissions.permissions.length,
      });
    }

    return info;
  }
}
