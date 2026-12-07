import {
  ModulesPayloadInterface,
  SubModulePayloadInterface,
  PermissionPayload,
  RoutePayloadInterface,
} from '@config/permission-config';
import { PermissionEntity } from '@modules/permission/entities/permission.entity';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PermissionReflectionService } from '@utils/permission-reflection.service';

@Injectable()
export class PermissionSeedService {
  constructor(
    @InjectRepository(PermissionEntity)
    private repository: Repository<PermissionEntity>,
    private readonly permissionReflectionService: PermissionReflectionService,
  ) {}
  permissions: RoutePayloadInterface[] = [];

  async run() {
    console.log('🔍 Starting permission seeding from configuration...');

    // Manually load controllers for seeding context to extract real @Permission data
    await this.permissionReflectionService.loadControllersForSeeding();

    // Get modules from reflection service - extracting real @Permission data
    const modules =
      this.permissionReflectionService.generateAllModulePermissions();
    console.log(`📊 Found ${modules.length} modules with permissions`);

    // Track permissions per module
    const modulePermissionCounts = new Map<string, number>();

    for (const moduleData of modules) {
      const initialPermissionCount = this.permissions.length;
      let resource = moduleData.resource;
      this.assignResourceAndConcatPermission(moduleData, resource);

      if (moduleData.submodules) {
        for (const submodule of moduleData.submodules) {
          resource = submodule.resource || resource;
          this.assignResourceAndConcatPermission(submodule, resource);
        }
      }

      // Calculate permissions added for this module
      const permissionsAdded = this.permissions.length - initialPermissionCount;
      modulePermissionCounts.set(moduleData.name, permissionsAdded);
      console.log(`  ├─ ${moduleData.name}: ${permissionsAdded} permissions`);
    }

    console.log(
      `📝 Processing ${this.permissions.length} permissions for database seeding`,
    );

    if (this.permissions && this.permissions.length > 0) {
      let permissionsToCreate = await Promise.all(
        this.permissions.map(async (element) => {
          // description is the unique column and is derived from the
          // @Permission name, so it is the stable identity of a permission
          // even when a route's path or method changes.
          const found = await this.repository.findOne({
            where: { description: element.description },
          });
          if (found) {
            // Re-apply the freshly extracted values (path, method, isDefault)
            // to the existing row instead of echoing its stale state back.
            return { id: found.id, ...element };
          } else {
            return element;
          }
        }),
      );

      for (const i in permissionsToCreate) {
        const { id, ...record } = permissionsToCreate[i];
        if (id) {
          await this.repository
            .createQueryBuilder()
            .update(PermissionEntity)
            .set(record)
            .where('id = :id', { id })
            .execute();
          delete permissionsToCreate[i];
        }
      }
      permissionsToCreate = permissionsToCreate.filter((n) => n);

      if (permissionsToCreate.length) {
        console.log(
          `➕ Inserting ${permissionsToCreate.length} new permissions`,
        );
        await this.repository
          .createQueryBuilder()
          .insert()
          .into(PermissionEntity)
          .values(permissionsToCreate as unknown as PermissionEntity)
          .orIgnore()
          .execute();
      }
    }

    // Log final count and module summary
    const totalCount = await this.repository.count();
    console.log(
      `📋 Permission seeding completed! Total permissions in database: ${totalCount}`,
    );

    // Display summary of permissions per module
    if (modulePermissionCounts.size > 0) {
      console.log('\n📈 Permission Summary by Module:');
      let totalModulePermissions = 0;
      for (const [moduleName, count] of modulePermissionCounts.entries()) {
        console.log(`  📦 ${moduleName}: ${count} permissions`);
        totalModulePermissions += count;
      }
      console.log(
        `  🔢 Total processed: ${totalModulePermissions} permissions across ${modulePermissionCounts.size} modules`,
      );
    }
  }

  assignResourceAndConcatPermission(
    modules: ModulesPayloadInterface | SubModulePayloadInterface,
    resource: string,
  ) {
    if (modules.permissions) {
      for (const permission of modules.permissions) {
        this.concatPermissions(permission, resource);
      }
    }
  }

  concatPermissions(permission: PermissionPayload, resource: string) {
    const description = permission.name;
    for (const data of permission.route) {
      data.resource = data.resource || resource;
      data.description = data.description || description;
      data.isDefault = data.isDefault || false;
    }
    this.permissions = this.permissions.concat(permission.route);
  }
}
