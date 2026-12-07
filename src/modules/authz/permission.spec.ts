import {
  agentRunPermission,
  hasGrant,
  normalizePermission,
  parsePermission,
  permissionMatches,
  toolPermission,
} from './permission';

describe('формат прав ресурс:действие[:уточнение]', () => {
  it('разбирает право с уточнением, содержащим двоеточие', () => {
    expect(parsePermission('connection:use:erp:stock.get')).toEqual({
      resource: 'connection',
      action: 'use',
      qualifier: 'erp:stock.get',
    });
    expect(parsePermission('admin:roles')).toEqual({
      resource: 'admin',
      action: 'roles',
    });
  });

  it.each(['', 'agent', 'Agent:run', 'agent:', 'agent:run: x', ':run'])(
    'отклоняет неверное право %p',
    (s) => expect(() => normalizePermission(s)).toThrow(),
  );

  it('сценарий «Право на конкретного агента»: право на другого агента не даёт запуска', () => {
    const granted = [agentRunPermission('supplier-monitor')];
    expect(hasGrant(granted, agentRunPermission('order-review'))).toBe(false);
    expect(hasGrant(granted, agentRunPermission('supplier-monitor'))).toBe(
      true,
    );
  });

  it('сценарий «Право на инструмент подключения»: только указанный инструмент', () => {
    const granted = ['connection:use:erp:stock.get'];
    expect(hasGrant(granted, toolPermission('mcp:erp/stock.get'))).toBe(true);
    expect(hasGrant(granted, toolPermission('mcp:erp/po.create'))).toBe(false);
  });

  it('право без уточнения не покрывает право с уточнением и наоборот', () => {
    expect(permissionMatches('agent:run', 'agent:run:x')).toBe(false);
    expect(permissionMatches('agent:run:x', 'agent:run')).toBe(false);
  });

  it('встроенный инструмент: право не зависит от версии', () => {
    expect(toolPermission('web.fetch@1')).toBe('tool:use:web.fetch');
    expect(toolPermission('web.fetch@2')).toBe('tool:use:web.fetch');
  });
});
