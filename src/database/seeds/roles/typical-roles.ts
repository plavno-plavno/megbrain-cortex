/**
 * Типовые роли установки (identity-access, «Типовые роли»; задача 3.4). Сид создаёт их на чистой базе
 * и не трогает уже существующие: после установки состав прав меняет администратор клиента.
 *
 * `admin` — имена `@Permission` маршрутов админ-API; права, которых ещё нет в таблице `permission`
 * (маршрут появится в следующих группах), подхватываются повторным запуском сида только для ролей,
 * созданных этим запуском. `superuser` — оператор платформы, получает все права.
 */
export interface TypicalRole {
  name: string;
  description: string;
  admin: readonly string[];
  device: {
    allowRoots: boolean;
    allowWrite: boolean;
    uploadFileTypes: string[];
  };
}

const OFFICE = [
  'pdf',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'odt',
  'ods',
  'odp',
  'rtf',
  'txt',
  'md',
  'csv',
  'tsv',
  'json',
  'xml',
  'yaml',
  'yml',
  'html',
  'log',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
];

export const SUPERUSER_ROLE = {
  id: 1,
  name: 'superuser',
  description: 'Оператор платформы',
} as const;

export const TYPICAL_ROLES: readonly TypicalRole[] = [
  {
    name: 'employee',
    description: 'Сотрудник',
    admin: ['space:create'],
    device: { allowRoots: true, allowWrite: false, uploadFileTypes: OFFICE },
  },
  {
    name: 'agent-author',
    description: 'Автор агентов',
    admin: [
      'admin:agents:read',
      'admin:agents:upload',
      'admin:agents:edit',
      'admin:agents:publish',
      'space:create',
    ],
    device: { allowRoots: true, allowWrite: false, uploadFileTypes: OFFICE },
  },
  {
    name: 'unit-head',
    description: 'Руководитель подразделения',
    admin: [
      'admin:users:read',
      'admin:users:read-one',
      'admin:departments:read',
      'admin:devices:read',
      'space:create',
    ],
    device: { allowRoots: true, allowWrite: false, uploadFileTypes: OFFICE },
  },
  {
    name: 'client-admin',
    description: 'Администратор клиента',
    admin: ['*', 'space:create'],
    device: { allowRoots: true, allowWrite: false, uploadFileTypes: OFFICE },
  },
  {
    name: 'security-officer',
    description: 'Офицер безопасности',
    admin: [
      'admin:users:read',
      'admin:users:read-one',
      'admin:users:disable',
      'admin:devices:read',
      'admin:devices:revoke',
      'admin:devices:restore',
      'admin:audit:read',
      'admin:agents:read',
      'admin:agents:stop',
      'admin:connections:read',
      'admin:connections:close',
      'admin:roles:read',
      'admin:tools:read',
      'admin:policy:read',
      'admin:runs:read',
      'admin:runs:stop',
      'admin:spaces:read',
    ],
    device: { allowRoots: false, allowWrite: false, uploadFileTypes: [] },
  },
];
