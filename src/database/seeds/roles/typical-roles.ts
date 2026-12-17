/**
 * Built-in installation roles (identity-access, "Built-in roles"; task 3.4). The seed creates them on a fresh DB
 * and leaves existing ones untouched: after installation, the client admin manages their permissions.
 *
 * `admin` — `@Permission` names of admin-API routes; permissions not yet in the `permission` table
 * (route added in later groups) are picked up on a subsequent seed run only for roles
 * created by this run. `superuser` — platform operator, receives all permissions.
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
      'admin:contexts:read',
      'admin:contexts:curate',
      'space:create',
    ],
    device: { allowRoots: true, allowWrite: false, uploadFileTypes: OFFICE },
  },
  {
    name: 'context-curator',
    description: 'Куратор базы знаний и контекстов',
    admin: [
      'admin:contexts:read',
      'admin:contexts:curate',
      'admin:departments:read',
      'admin:policy:read',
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
      'admin:contexts:read',
    ],
    device: { allowRoots: false, allowWrite: false, uploadFileTypes: [] },
  },
];
