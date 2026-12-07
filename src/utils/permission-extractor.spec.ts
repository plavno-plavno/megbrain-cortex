import { Controller, Delete, Get } from '@nestjs/common';
import { PermissionExtractor } from '@utils/permission-extractor';
import { Permission } from '@utils/decorators/permission.decorator';
import { CapabilityPermission } from '@utils/decorators/capability-permission.decorator';
import { MethodList } from '@utils/enum/methods';

@CapabilityPermission({
  name: 'Access widgets of other users',
  resource: 'widget',
})
@Controller({ path: 'widget', version: '1' })
class WithCapabilityController {
  @Permission({
    name: 'Get widget by id',
    resource: 'widget',
    isDefault: true,
  })
  @Get(':id')
  getById() {
    return null;
  }

  @Permission({ name: 'Delete widget by id', resource: 'widget' })
  @Delete(':id')
  remove() {
    return null;
  }
}

@Controller({ path: 'widget', version: '1' })
class WithoutCapabilityController {
  @Permission({ name: 'Get widget by id', resource: 'widget' })
  @Get(':id')
  getById() {
    return null;
  }
}

@CapabilityPermission(
  { name: 'First capability', resource: 'widget' },
  { name: 'Second capability', resource: 'widget', isDefault: true },
)
@Controller({ path: 'widget', version: '1' })
class TwoCapabilitiesController {}

const extract = (controller: any) =>
  PermissionExtractor.extractFromController(
    controller,
    'Widget management',
    '/api/v1/widget',
  );

describe('PermissionExtractor', () => {
  describe('capability permissions', () => {
    it('emits a permission that belongs to no route', () => {
      const capability = extract(WithCapabilityController).permissions.find(
        (permission) => permission.name === 'Access widgets of other users',
      );

      expect(capability).toBeDefined();
      expect(capability?.route).toHaveLength(1);
      expect(capability?.route[0].path).toBeNull();
      expect(capability?.route[0].resource).toBe('widget');
      expect(capability?.route[0].isDefault).toBe(false);
    });

    it('leaves the method unset so the column default applies', () => {
      const [capability] = extract(WithCapabilityController).permissions;

      expect(capability.route[0].method).toBeUndefined();
    });

    it('falls back to the resource derived from the base path', () => {
      const declared = PermissionExtractor.extractFromController(
        TwoCapabilitiesController,
        'Widget management',
        '/api/v1/widget',
      );

      expect(declared.permissions.map((p) => p.name)).toEqual([
        'First capability',
        'Second capability',
      ]);
      expect(declared.permissions[1].route[0].isDefault).toBe(true);
    });

    it('emits nothing when the controller declares none', () => {
      const names = extract(WithoutCapabilityController).permissions.map(
        (permission) => permission.name,
      );

      expect(names).toEqual(['Get widget by id']);
    });
  });

  describe('route permissions', () => {
    it('are neither removed nor overwritten by a capability declaration', () => {
      const routePermissions = extract(
        WithCapabilityController,
      ).permissions.filter((permission) => permission.route[0].path !== null);

      expect(routePermissions).toHaveLength(2);
      expect(routePermissions[0]).toMatchObject({
        name: 'Get widget by id',
        route: [
          {
            path: '/api/v1/widget/:id',
            method: MethodList.GET,
            isDefault: true,
          },
        ],
      });
      expect(routePermissions[1].route[0].method).toBe(MethodList.DELETE);
    });

    it('are extracted identically whether or not a capability is declared', () => {
      const withCapability = extract(WithCapabilityController).permissions.find(
        (permission) => permission.name === 'Get widget by id',
      );
      const withoutCapability = extract(
        WithoutCapabilityController,
      ).permissions.find(
        (permission) => permission.name === 'Get widget by id',
      );

      expect(withCapability?.route[0].path).toBe(
        withoutCapability?.route[0].path,
      );
      expect(withCapability?.route[0].method).toBe(
        withoutCapability?.route[0].method,
      );
    });
  });
});
