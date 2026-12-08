import { accessMode, grantsFor } from './databases.controller';

const tools = {
  all: ['create_order', 'erp_sql', 'stock'],
  read: ['erp_sql', 'stock'],
};
const g = (...t: string[]) => new Set(t.map((x) => `connection:use:erp:${x}`));

describe('доступ роли к базе целиком', () => {
  it('режим по выданным правам', () => {
    expect(accessMode('erp', tools, new Set())).toBe('none');
    expect(accessMode('erp', tools, g('erp_sql', 'stock'))).toBe('read');
    expect(
      accessMode('erp', tools, g('erp_sql', 'stock', 'create_order')),
    ).toBe('full');
    expect(accessMode('erp', tools, g('stock'))).toBe('custom');
    expect(accessMode('erp', tools, g('create_order'))).toBe('custom');
  });

  it('права другой базы и посторонние права не влияют', () => {
    const other = new Set([
      'connection:use:erp2:erp_sql',
      'agent:run:*',
      ...g('erp_sql', 'stock'),
    ]);
    expect(accessMode('erp', tools, other)).toBe('read');
  });

  it('база только из инструментов чтения: режим «чтение»', () => {
    const ro = { all: ['a', 'b'], read: ['a', 'b'] };
    expect(accessMode('erp', ro, g('a', 'b'))).toBe('read');
  });

  it('права для режима', () => {
    expect(grantsFor('erp', tools, 'none')).toEqual([]);
    expect(grantsFor('erp', tools, 'read')).toEqual([
      'connection:use:erp:erp_sql',
      'connection:use:erp:stock',
    ]);
    expect(grantsFor('erp', tools, 'full')).toHaveLength(3);
  });
});
