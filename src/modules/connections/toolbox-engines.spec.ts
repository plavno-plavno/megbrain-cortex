import {
  DatabaseWizardInput,
  TOOLBOX_ENGINES,
  toolboxConfig,
} from './toolbox-engines';

const docs = (yaml: string) =>
  yaml
    .split('\n---\n')
    .map((d) => d.replace(/^#.*\n/, ''))
    .map((d) => JSON.parse(d) as Record<string, unknown>);

const base = {
  id: 'erp2',
  title: 'ERP',
  host: 'demo-db',
  port: 5432,
  database: 'erp',
  user: 'reader',
  password: 'p@ss',
};

describe('toolboxConfig (мастер подключения базы)', () => {
  it('postgres «только чтение»: источник с запретом записи, таблицы и SQL класса read, набор = id', () => {
    const input = DatabaseWizardInput.parse({
      ...base,
      engine: 'postgres',
      access: 'read',
    });
    const { yaml, tools } = toolboxConfig(
      input,
      TOOLBOX_ENGINES.postgres!,
      'ERP',
    );
    const [src, tables, sql, set] = docs(yaml);
    expect(src).toMatchObject({
      kind: 'source',
      name: 'erp2-source',
      type: 'postgres',
      host: 'demo-db',
      port: 5432,
      database: 'erp',
      user: 'reader',
      password: 'p@ss',
      queryParams: { default_transaction_read_only: 'on' },
    });
    expect(tables).toMatchObject({
      kind: 'tool',
      name: 'erp2_tables',
      type: 'postgres-list-tables',
      source: 'erp2-source',
    });
    expect(sql).toMatchObject({
      name: 'erp2_sql',
      type: 'postgres-execute-sql',
    });
    expect(set).toEqual({
      kind: 'toolset',
      name: 'erp2',
      tools: ['erp2_tables', 'erp2_sql'],
    });
    expect(tools).toEqual([
      { name: 'erp2_tables', read: true },
      { name: 'erp2_sql', read: true },
    ]);
  });

  it('«чтение и запись»: SQL класса write, без запрета записи; cockroach включает режим записи', () => {
    const pg = toolboxConfig(
      DatabaseWizardInput.parse({
        ...base,
        engine: 'postgres',
        access: 'full',
      }),
      TOOLBOX_ENGINES.postgres!,
      'ERP',
    );
    expect(docs(pg.yaml)[0].queryParams).toBeUndefined();
    expect(pg.tools.find((t) => t.name === 'erp2_sql')?.read).toBe(false);
    const cr = toolboxConfig(
      DatabaseWizardInput.parse({
        ...base,
        engine: 'cockroachdb',
        access: 'full',
      }),
      TOOLBOX_ENGINES.cockroachdb!,
      'ERP',
    );
    expect(docs(cr.yaml)[0]).toMatchObject({ enableWriteMode: true });
  });

  it('sqlite: путь к файлу уходит в database; только SQL-инструмент', () => {
    const r = toolboxConfig(
      DatabaseWizardInput.parse({
        id: 'sales2',
        title: 'Продажи',
        engine: 'sqlite',
        access: 'read',
        path: '/data/sales/sales.db',
      }),
      TOOLBOX_ENGINES.sqlite!,
      'Продажи',
    );
    expect(docs(r.yaml)[0]).toMatchObject({
      type: 'sqlite',
      database: '/data/sales/sales.db',
    });
    expect(r.tools.map((t) => t.name)).toEqual(['sales2_sql']);
  });

  it('пустой пароль не пишется; лишние поля входа отвергаются схемой', () => {
    const r = toolboxConfig(
      DatabaseWizardInput.parse({
        ...base,
        password: '',
        engine: 'mysql',
        access: 'read',
      }),
      TOOLBOX_ENGINES.mysql!,
      'ERP',
    );
    expect(docs(r.yaml)[0].password).toBeUndefined();
    expect(
      DatabaseWizardInput.safeParse({
        ...base,
        engine: 'mysql',
        access: 'read',
        sslKey: 'x',
      }).success,
    ).toBe(false);
  });
});
