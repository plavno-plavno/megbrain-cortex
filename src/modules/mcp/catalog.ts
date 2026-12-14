import { z } from 'zod';

/** Admin API response to an internal request: status and body. */
export interface ApiResult {
  status: number;
  body: unknown;
}

/** Calls the admin API on behalf of the user (relayed; path without `/api/v1`). */
export type Api = (
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  opts?: { query?: Record<string, unknown>; body?: unknown },
) => Promise<ApiResult>;

/** Tool error with an admin-API-style error code. */
export class ToolError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly params: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/**
 * MCP tool — wrapper over an existing admin API operation (design, decision 1): permissions, validation,
 * errors, and auditing come from the route. `permission` only hides the tool from `tools/list`; the route
 * itself enforces the permission. `routes` lists the routes called by the tool (verified by the catalog test).
 */
export interface ToolDef {
  name: string;
  title: string;
  description: string;
  /** Permission required for the tool to be visible; `null` means visible to everyone signed in via MCP. */
  permission: string | null;
  readOnly: boolean;
  destructive?: boolean;
  input: z.ZodObject;
  routes: readonly string[];
  /** Console screen for entering secrets for this operation (if required). */
  consolePath?: (input: Record<string, unknown>) => string;
  run: (input: Record<string, unknown>, api: Api) => Promise<ApiResult>;
}

const id = (what: string) => z.string().min(1).max(200).describe(what);
const listInput = {
  q: z.string().max(200).optional().describe('Search text'),
  page: z.number().int().min(1).optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('Page size, default 50'),
};
const reason = z
  .string()
  .max(1000)
  .optional()
  .describe('Reason written to the audit log');
const enc = encodeURIComponent;
const page = (i: Record<string, unknown>) => ({
  q: i.q,
  page: i.page,
  limit: i.limit ?? 50,
});

/** Picks object fields matching schema keys (excluding `undefined`). */
const pick = (i: Record<string, unknown>, keys: string[]) =>
  Object.fromEntries(
    keys.filter((k) => i[k] !== undefined).map((k) => [k, i[k]]),
  );

const t = (d: ToolDef) => d;

export const TOOLS: readonly ToolDef[] = [
  // Profile
  t({
    name: 'whoami',
    title: 'Who am I',
    description:
      'Current cortex user: id, email, roles and the console permissions they hold. Call first to see what you may change.',
    permission: null,
    readOnly: true,
    input: z.object({}),
    routes: ['GET /me/access'],
    run: (_i, api) => api('GET', '/me/access'),
  }),

  // Agents
  t({
    name: 'agents_list',
    title: 'List agents',
    description:
      'Agents catalog: id, title, status, published version, draft state.',
    permission: 'admin:agents:read',
    readOnly: true,
    input: z.object(listInput),
    routes: ['GET /admin/agents'],
    run: (i, api) => api('GET', '/admin/agents', { query: page(i) }),
  }),
  t({
    name: 'agent_get',
    title: 'Get agent',
    description:
      'Agent summary for the builder: status, versions, current draft state and who edits it.',
    permission: 'admin:agents:read',
    readOnly: true,
    input: z.object({ agentId: id('Agent id') }),
    routes: ['GET /admin/agents/:agentId/builder'],
    run: (i, api) =>
      api('GET', `/admin/agents/${enc(String(i.agentId))}/builder`),
  }),
  t({
    name: 'agent_versions',
    title: 'Agent versions',
    description: 'Published and uploaded versions of an agent.',
    permission: 'admin:agents:read',
    readOnly: true,
    input: z.object({ agentId: id('Agent id') }),
    routes: ['GET /admin/agents/:agentId/versions'],
    run: (i, api) =>
      api('GET', `/admin/agents/${enc(String(i.agentId))}/versions`),
  }),
  t({
    name: 'agent_builder_catalog',
    title: 'Builder catalog',
    description:
      'Tools that can be connected to agents (with keys and risk classes) and models available to agents.',
    permission: 'admin:agents:read',
    readOnly: true,
    input: z.object({}),
    routes: ['GET /admin/agents/builder/catalog'],
    run: (_i, api) => api('GET', '/admin/agents/builder/catalog'),
  }),
  t({
    name: 'agent_create',
    title: 'Create agent',
    description:
      'Create a new agent with an empty draft. id: lowercase latin, digits and "-" (suggested from the title when omitted).',
    permission: 'admin:agents:edit',
    readOnly: false,
    input: z.object({
      title: z.string().min(1).max(200),
      id: z.string().max(100).optional(),
    }),
    routes: ['POST /admin/agents'],
    run: (i, api) =>
      api('POST', '/admin/agents', { body: pick(i, ['title', 'id']) }),
  }),
  t({
    name: 'agent_draft_get',
    title: 'Get draft',
    description:
      'The agent draft: spec (model, tools with approvals, limits, skills, capabilities), texts (instructions markdown, skill texts), meta (title, description, starters, run roles) and revision. Read it before agent_draft_update.',
    permission: 'admin:agents:read',
    readOnly: true,
    input: z.object({ agentId: id('Agent id') }),
    routes: ['GET /admin/agents/:agentId/draft'],
    run: (i, api) =>
      api('GET', `/admin/agents/${enc(String(i.agentId))}/draft`),
  }),
  t({
    name: 'agent_draft_open',
    title: 'Open draft',
    description:
      'Start a draft from the current published version when the agent has none.',
    permission: 'admin:agents:edit',
    readOnly: false,
    input: z.object({ agentId: id('Agent id') }),
    routes: ['POST /admin/agents/:agentId/draft'],
    run: (i, api) =>
      api('POST', `/admin/agents/${enc(String(i.agentId))}/draft`),
  }),
  t({
    name: 'agent_draft_update',
    title: 'Edit draft',
    description:
      'Change the agent draft. Pass the revision from agent_draft_get and only the parts to change: spec keys replace the same top-level keys (e.g. spec.tools = [{ref:"registry:web.fetch@1"}, {ref:"mcp:erp", allow:["find_products", {name:"create_order", approval:"always"}]}], spec.model, spec.limits), texts.instructions replaces the instructions, texts.skills merges by skill name, meta keys (title, description, starters, run) replace. The draft is validated like an edit in the console; a stale revision returns draft_conflict.',
    permission: 'admin:agents:edit',
    readOnly: false,
    input: z.object({
      agentId: id('Agent id'),
      revision: z.number().int().min(1),
      spec: z.record(z.string(), z.unknown()).optional(),
      texts: z
        .object({
          instructions: z.string().max(400_000).optional(),
          skills: z.record(z.string(), z.string().max(200_000)).optional(),
        })
        .optional(),
      meta: z
        .object({
          title: z.string().max(200).optional(),
          description: z.string().max(1000).optional(),
          starters: z.array(z.string().max(200)).max(6).optional(),
          run: z.array(z.string().max(100)).optional(),
        })
        .optional(),
    }),
    routes: [
      'GET /admin/agents/:agentId/draft',
      'PUT /admin/agents/:agentId/draft',
    ],
    run: async (i, api) => {
      const path = `/admin/agents/${enc(String(i.agentId))}/draft`;
      const cur = await api('GET', path);
      if (cur.status >= 300) return cur;
      const d = cur.body as {
        spec: Record<string, unknown>;
        texts: { instructions: string; skills: Record<string, string> };
        meta: Record<string, unknown>;
      };
      const texts = (i.texts ?? {}) as {
        instructions?: string;
        skills?: Record<string, string>;
      };
      return api('PUT', path, {
        body: {
          revision: i.revision,
          spec: { ...d.spec, ...((i.spec as object) ?? {}) },
          texts: {
            instructions: texts.instructions ?? d.texts.instructions,
            skills: { ...d.texts.skills, ...(texts.skills ?? {}) },
          },
          meta: { ...d.meta, ...((i.meta as object) ?? {}) },
        },
      });
    },
  }),
  t({
    name: 'agent_draft_validate',
    title: 'Validate draft',
    description:
      'Run the full draft validation (schema, tools, approvals, mentions) and return errors and warnings by field.',
    permission: 'admin:agents:edit',
    readOnly: true,
    input: z.object({ agentId: id('Agent id') }),
    routes: ['POST /admin/agents/:agentId/draft/validate'],
    run: (i, api) =>
      api('POST', `/admin/agents/${enc(String(i.agentId))}/draft/validate`),
  }),
  t({
    name: 'agent_draft_diff',
    title: 'Draft diff',
    description:
      'What the draft changes compared to the published version, including what became more dangerous.',
    permission: 'admin:agents:read',
    readOnly: true,
    input: z.object({ agentId: id('Agent id') }),
    routes: ['GET /admin/agents/:agentId/draft/diff'],
    run: (i, api) =>
      api('GET', `/admin/agents/${enc(String(i.agentId))}/draft/diff`),
  }),
  t({
    name: 'agent_draft_spec',
    title: 'Draft spec',
    description: 'The AgentSpec that publishing the draft would produce.',
    permission: 'admin:agents:read',
    readOnly: true,
    input: z.object({ agentId: id('Agent id') }),
    routes: ['GET /admin/agents/:agentId/draft/spec'],
    run: (i, api) =>
      api('GET', `/admin/agents/${enc(String(i.agentId))}/draft/spec`),
  }),
  t({
    name: 'agent_publish',
    title: 'Publish agent',
    description:
      'Publish the draft as a new agent version available to employees. Fails if the draft has validation errors. Ask the user before calling.',
    permission: 'admin:agents:publish',
    readOnly: false,
    destructive: true,
    input: z.object({
      agentId: id('Agent id'),
      revision: z.number().int().min(1).optional(),
      note: z.string().max(2000).optional().describe('Release note'),
    }),
    routes: ['POST /admin/agents/:agentId/draft/publish'],
    run: (i, api) =>
      api('POST', `/admin/agents/${enc(String(i.agentId))}/draft/publish`, {
        body: pick(i, ['revision', 'note']),
      }),
  }),
  t({
    name: 'agent_draft_reject',
    title: 'Reject draft',
    description: 'Reject a draft submitted for review.',
    permission: 'admin:agents:publish',
    readOnly: false,
    input: z.object({ agentId: id('Agent id'), reason }),
    routes: ['POST /admin/agents/:agentId/draft/reject'],
    run: (i, api) =>
      api('POST', `/admin/agents/${enc(String(i.agentId))}/draft/reject`, {
        body: pick(i, ['reason']),
      }),
  }),
  t({
    name: 'agent_rollback',
    title: 'Roll back agent',
    description:
      'Make an earlier version current again. Ask the user before calling.',
    permission: 'admin:agents:publish',
    readOnly: false,
    destructive: true,
    input: z.object({
      agentId: id('Agent id'),
      version: z.number().int().min(1),
      reason,
    }),
    routes: ['POST /admin/agents/:agentId/rollback'],
    run: (i, api) =>
      api('POST', `/admin/agents/${enc(String(i.agentId))}/rollback`, {
        body: pick(i, ['version', 'reason']),
      }),
  }),
  t({
    name: 'agent_stop',
    title: 'Stop agent',
    description:
      'Emergency stop: the agent stops running for everyone until resumed.',
    permission: 'admin:agents:stop',
    readOnly: false,
    destructive: true,
    input: z.object({ agentId: id('Agent id'), reason }),
    routes: ['POST /agents/:agentId/stop'],
    run: (i, api) =>
      api('POST', `/agents/${enc(String(i.agentId))}/stop`, {
        body: pick(i, ['reason']),
      }),
  }),
  t({
    name: 'agent_resume',
    title: 'Resume agent',
    description: 'Resume a stopped agent.',
    permission: 'admin:agents:stop',
    readOnly: false,
    input: z.object({ agentId: id('Agent id'), reason }),
    routes: ['POST /agents/:agentId/resume'],
    run: (i, api) =>
      api('POST', `/agents/${enc(String(i.agentId))}/resume`, {
        body: pick(i, ['reason']),
      }),
  }),

  // Roles
  t({
    name: 'roles_list',
    title: 'List roles',
    description: 'Roles with their user counts.',
    permission: 'admin:roles:list',
    readOnly: true,
    input: z.object(listInput),
    routes: ['GET /admin/roles'],
    run: (i, api) => api('GET', '/admin/roles', { query: page(i) }),
  }),
  t({
    name: 'permission_catalog',
    title: 'Permission catalog',
    description:
      'Everything a role can be granted: agent run rights, tools, databases, MCP connections (grants) and console/API permissions (console).',
    permission: 'admin:roles:list',
    readOnly: true,
    input: z.object({}),
    routes: ['GET /admin/permission-catalog'],
    run: (_i, api) => api('GET', '/admin/permission-catalog'),
  }),
  t({
    name: 'role_access_get',
    title: 'Get role access',
    description: 'Grants and console permissions of a role.',
    permission: 'admin:roles:list',
    readOnly: true,
    input: z.object({ roleId: z.number().int().min(1) }),
    routes: ['GET /admin/roles/:id/access'],
    run: (i, api) => api('GET', `/admin/roles/${i.roleId}/access`),
  }),
  t({
    name: 'role_access_set',
    title: 'Set role access',
    description:
      'Replace the access of a role: grants (values from permission_catalog, target grants) and console (target console). Send the full lists — read role_access_get first.',
    permission: 'admin:roles:write',
    readOnly: false,
    destructive: true,
    input: z.object({
      roleId: z.number().int().min(1),
      grants: z.array(z.string().max(300)).max(2000),
      console: z.array(z.string().max(200)).max(500),
    }),
    routes: ['PUT /admin/roles/:id/access'],
    run: (i, api) =>
      api('PUT', `/admin/roles/${i.roleId}/access`, {
        body: pick(i, ['grants', 'console']),
      }),
  }),
  t({
    name: 'role_create',
    title: 'Create role',
    description: 'Create a role with a name and description.',
    permission: 'admin:roles:create',
    readOnly: false,
    input: z.object({
      name: z.string().min(2).max(100),
      description: z.string().min(1).max(500),
    }),
    routes: ['POST /roles'],
    run: (i, api) =>
      api('POST', '/roles', { body: pick(i, ['name', 'description']) }),
  }),
  t({
    name: 'role_update',
    title: 'Update role',
    description: 'Rename a role or change its description.',
    permission: 'admin:roles:update',
    readOnly: false,
    input: z.object({
      roleId: z.number().int().min(1),
      name: z.string().min(2).max(100).optional(),
      description: z.string().min(1).max(500).optional(),
    }),
    routes: ['PATCH /roles/:id'],
    run: (i, api) =>
      api('PATCH', `/roles/${i.roleId}`, {
        body: pick(i, ['name', 'description']),
      }),
  }),
  t({
    name: 'role_delete',
    title: 'Delete role',
    description: 'Delete a role. Ask the user before calling.',
    permission: 'admin:roles:delete',
    readOnly: false,
    destructive: true,
    input: z.object({ roleId: z.number().int().min(1) }),
    routes: ['DELETE /roles/:id'],
    run: (i, api) => api('DELETE', `/roles/${i.roleId}`),
  }),

  // Users and devices
  t({
    name: 'users_list',
    title: 'List users',
    description:
      'Users with roles, status and department. Filter by role (effective: direct or from a department) and by department (with nested departments unless nested=false).',
    permission: 'admin:users:read',
    readOnly: true,
    input: z.object({
      ...listInput,
      role: z.string().max(100).optional().describe('Role name'),
      departmentId: z.number().int().min(1).optional(),
      nested: z.boolean().optional(),
    }),
    routes: ['GET /admin/users'],
    run: (i, api) =>
      api('GET', '/admin/users', {
        query: {
          ...page(i),
          role: i.role,
          department: i.departmentId,
          nested: i.nested === false ? 'false' : undefined,
        },
      }),
  }),
  t({
    name: 'user_get',
    title: 'Get user',
    description: 'User card: roles, devices, status, environment.',
    permission: 'admin:users:read-one',
    readOnly: true,
    input: z.object({ userId: z.number().int().min(1) }),
    routes: ['GET /admin/users/:id'],
    run: (i, api) => api('GET', `/admin/users/${i.userId}`),
  }),
  t({
    name: 'user_set_roles',
    title: 'Set user roles',
    description: 'Replace the roles of a user (role ids from roles_list).',
    permission: 'admin:users:update',
    readOnly: false,
    destructive: true,
    input: z.object({
      userId: z.number().int().min(1),
      roleIds: z.array(z.number().int().min(1)).max(50),
    }),
    routes: ['PUT /admin/users/:id/roles'],
    run: (i, api) =>
      api('PUT', `/admin/users/${i.userId}/roles`, {
        body: pick(i, ['roleIds']),
      }),
  }),
  t({
    name: 'user_set_department',
    title: 'Move user to a department',
    description:
      'Move a user to a department (departmentId from departments_tree) or out of all departments (null). Roles of the department apply to the user. Users from Active Directory are moved only by directory sync.',
    permission: 'admin:users:update',
    readOnly: false,
    input: z.object({
      userId: z.number().int().min(1),
      departmentId: z.number().int().min(1).nullable(),
    }),
    routes: ['PUT /admin/users/:id/department'],
    run: (i, api) =>
      api('PUT', `/admin/users/${i.userId}/department`, {
        body: { departmentId: i.departmentId },
      }),
  }),
  t({
    name: 'user_disable',
    title: 'Disable user',
    description:
      'Disable a user: sessions and devices stop working. Ask the user before calling.',
    permission: 'admin:users:disable',
    readOnly: false,
    destructive: true,
    input: z.object({ userId: z.number().int().min(1), reason }),
    routes: ['POST /users/:id/disable'],
    run: (i, api) =>
      api('POST', `/users/${i.userId}/disable`, { body: pick(i, ['reason']) }),
  }),
  t({
    name: 'user_enable',
    title: 'Enable user',
    description: 'Enable a disabled user.',
    permission: 'admin:users:disable',
    readOnly: false,
    input: z.object({ userId: z.number().int().min(1), reason }),
    routes: ['POST /users/:id/enable'],
    run: (i, api) =>
      api('POST', `/users/${i.userId}/enable`, { body: pick(i, ['reason']) }),
  }),
  t({
    name: 'devices_list',
    title: 'List devices',
    description: 'Registered desktop devices and their status.',
    permission: 'admin:devices:read',
    readOnly: true,
    input: z.object(listInput),
    routes: ['GET /admin/devices'],
    run: (i, api) => api('GET', '/admin/devices', { query: page(i) }),
  }),
  t({
    name: 'device_revoke',
    title: 'Revoke device',
    description: 'Revoke a device: its sessions end immediately.',
    permission: 'admin:devices:revoke',
    readOnly: false,
    destructive: true,
    input: z.object({ deviceId: id('Device id'), reason }),
    routes: ['POST /devices/:deviceId/revoke'],
    run: (i, api) =>
      api('POST', `/devices/${enc(String(i.deviceId))}/revoke`, {
        body: pick(i, ['reason']),
      }),
  }),
  t({
    name: 'device_restore',
    title: 'Restore device',
    description: 'Restore a revoked device.',
    permission: 'admin:devices:restore',
    readOnly: false,
    input: z.object({ deviceId: id('Device id'), reason }),
    routes: ['POST /devices/:deviceId/restore'],
    run: (i, api) =>
      api('POST', `/devices/${enc(String(i.deviceId))}/restore`, {
        body: pick(i, ['reason']),
      }),
  }),

  // MCP connections
  t({
    name: 'connections_list',
    title: 'List MCP connections',
    description:
      'MCP connections and databases connected to cortex: status, tools, risk classes.',
    permission: 'admin:connections:read',
    readOnly: true,
    input: z.object(listInput),
    routes: ['GET /admin/connections'],
    run: (i, api) => api('GET', '/admin/connections', { query: page(i) }),
  }),
  t({
    name: 'connection_get',
    title: 'Get connection',
    description: 'One connection with its tools and their risk classes.',
    permission: 'admin:connections:read',
    readOnly: true,
    input: z.object({ connectionId: id('Connection id') }),
    routes: ['GET /connections/:id'],
    run: (i, api) => api('GET', `/connections/${enc(String(i.connectionId))}`),
  }),
  t({
    name: 'mcp_catalog_search',
    title: 'Search MCP catalog',
    description:
      'Search the public MCP server registry to find a server to connect.',
    permission: 'admin:connections:read',
    readOnly: true,
    input: z.object(listInput),
    routes: ['GET /connections/catalog'],
    run: (i, api) => api('GET', '/connections/catalog', { query: page(i) }),
  }),
  t({
    name: 'connection_create_mcp',
    title: 'Connect MCP server',
    description:
      'Connect a remote MCP server (streamable HTTP) and load its tools. access="service" (default): one shared connection without a key — servers that need a shared access key get it from a human in the console (the error links there); this tool never accepts keys. access="user": no key in cortex, each employee who runs an agent signs in to the service with their own account; if the server requires sign-in the connection is created empty and tools appear after the first employee sign-in.',
    permission: 'admin:connections:create',
    readOnly: false,
    input: z.object({
      id: z
        .string()
        .regex(/^[a-z0-9][a-z0-9_-]{1,63}$/)
        .describe('Connection id'),
      title: z.string().min(1).max(200),
      url: z.string().max(1000),
      access: z.enum(['service', 'user']).optional(),
      catalogName: z.string().max(300).optional(),
    }),
    routes: ['POST /connections/mcp'],
    consolePath: () => '/connections',
    run: (i, api) =>
      api('POST', '/connections/mcp', {
        body: pick(i, ['id', 'title', 'url', 'access', 'catalogName']),
      }),
  }),
  t({
    name: 'connection_refresh_tools',
    title: 'Refresh connection tools',
    description: 'Reload the tool list of a connection from its server.',
    permission: 'admin:connections:update',
    readOnly: false,
    input: z.object({ connectionId: id('Connection id') }),
    routes: ['POST /connections/:id/tools/refresh'],
    run: (i, api) =>
      api('POST', `/connections/${enc(String(i.connectionId))}/tools/refresh`),
  }),
  t({
    name: 'connection_tool_set_risk',
    title: 'Set tool risk class',
    description:
      'Set the risk class of one tool of a connection: read, write, external or irreversible. Tools without a class cannot be connected to agents.',
    permission: 'admin:connections:update',
    readOnly: false,
    input: z.object({
      connectionId: id('Connection id'),
      tool: id('Tool name'),
      riskClass: z.enum(['read', 'write', 'external', 'irreversible']),
    }),
    routes: ['PUT /connections/:id/tools/:tool/risk-class'],
    run: (i, api) =>
      api(
        'PUT',
        `/connections/${enc(String(i.connectionId))}/tools/${enc(String(i.tool))}/risk-class`,
        { body: pick(i, ['riskClass']) },
      ),
  }),
  t({
    name: 'connection_close',
    title: 'Close connection',
    description:
      'Emergency close of a connection: agents stop using it. Ask the user before calling.',
    permission: 'admin:connections:close',
    readOnly: false,
    destructive: true,
    input: z.object({ connectionId: id('Connection id'), reason }),
    routes: ['POST /connections/:id/close'],
    run: (i, api) =>
      api('POST', `/connections/${enc(String(i.connectionId))}/close`, {
        body: pick(i, ['reason']),
      }),
  }),
  t({
    name: 'connection_delete',
    title: 'Delete connection',
    description:
      'Delete a connection and its stored key. Ask the user before calling.',
    permission: 'admin:connections:delete',
    readOnly: false,
    destructive: true,
    input: z.object({ connectionId: id('Connection id') }),
    routes: ['DELETE /connections/:id'],
    run: (i, api) =>
      api('DELETE', `/connections/${enc(String(i.connectionId))}`),
  }),

  // Databases
  t({
    name: 'databases_list',
    title: 'List databases',
    description: 'Connected databases and which roles may use them.',
    permission: 'admin:connections:read',
    readOnly: true,
    input: z.object({}),
    routes: ['GET /admin/databases'],
    run: (_i, api) => api('GET', '/admin/databases'),
  }),
  t({
    name: 'database_get',
    title: 'Get database',
    description: 'Connection parameters of a database (without the password).',
    permission: 'admin:connections:read',
    readOnly: true,
    input: z.object({ connectionId: id('Connection id') }),
    routes: ['GET /connections/:id/database'],
    run: (i, api) =>
      api('GET', `/connections/${enc(String(i.connectionId))}/database`),
  }),
  t({
    name: 'database_update',
    title: 'Update database',
    description:
      'Change database parameters (title, host, port, database, user, read-only, schemas...). The password is changed only in the console.',
    permission: 'admin:connections:update',
    readOnly: false,
    input: z.object({
      connectionId: id('Connection id'),
      changes: z
        .record(z.string(), z.unknown())
        .describe('Fields to change, as returned by database_get'),
    }),
    routes: ['PUT /connections/:id/database'],
    consolePath: (i) => `/databases/${enc(String(i.connectionId))}`,
    run: (i, api) =>
      api('PUT', `/connections/${enc(String(i.connectionId))}/database`, {
        body: i.changes,
      }),
  }),
  t({
    name: 'database_access_set',
    title: 'Set database access',
    description:
      'Change which roles may use which databases (same body as the console databases screen; read databases_list first).',
    permission: 'admin:roles:write',
    readOnly: false,
    destructive: true,
    input: z.object({
      access: z
        .record(z.string(), z.unknown())
        .describe('Access document as in databases_list'),
    }),
    routes: ['PUT /admin/databases/access'],
    run: (i, api) => api('PUT', '/admin/databases/access', { body: i.access }),
  }),

  // Tool registry
  t({
    name: 'tools_list',
    title: 'List registry tools',
    description: 'Built-in runtime tools with versions and risk classes.',
    permission: 'admin:tools:read',
    readOnly: true,
    input: z.object(listInput),
    routes: ['GET /admin/tools'],
    run: (i, api) => api('GET', '/admin/tools', { query: page(i) }),
  }),
  t({
    name: 'tool_set_risk',
    title: 'Set registry tool risk',
    description: 'Set the risk class of a built-in tool version.',
    permission: 'admin:tools:risk',
    readOnly: false,
    input: z.object({
      name: id('Tool name, e.g. web.fetch'),
      version: z.number().int().min(1),
      riskClass: z.enum(['read', 'write', 'external', 'irreversible']),
    }),
    routes: ['PUT /tools/:name/:version/risk-class'],
    run: (i, api) =>
      api('PUT', `/tools/${enc(String(i.name))}/${i.version}/risk-class`, {
        body: pick(i, ['riskClass']),
      }),
  }),

  // Departments
  t({
    name: 'departments_tree',
    title: 'Department tree',
    description:
      'All departments as a flat list with parentId: name, source (manual or directory), roles of the department, users directly and with nested departments.',
    permission: 'admin:departments:read',
    readOnly: true,
    input: z.object({
      archived: z
        .boolean()
        .optional()
        .describe('Include departments archived by directory sync'),
    }),
    routes: ['GET /admin/departments/tree'],
    run: (i, api) =>
      api('GET', '/admin/departments/tree', {
        query: { archived: i.archived ? 'true' : undefined },
      }),
  }),
  t({
    name: 'department_get',
    title: 'Get department',
    description:
      'Department card: path from the root, source, roles, users (direct and in nested departments).',
    permission: 'admin:departments:read',
    readOnly: true,
    input: z.object({ departmentId: z.number().int().min(1) }),
    routes: ['GET /admin/departments/:id'],
    run: (i, api) => api('GET', `/admin/departments/${i.departmentId}`),
  }),
  t({
    name: 'department_create',
    title: 'Create department',
    description: 'Create a manual department, optionally inside a parent.',
    permission: 'admin:departments:create',
    readOnly: false,
    input: z.object({
      name: z.string().min(1).max(200),
      parentId: z.number().int().min(1).nullable().optional(),
    }),
    routes: ['POST /admin/departments'],
    run: (i, api) =>
      api('POST', '/admin/departments', {
        body: pick(i, ['name', 'parentId']),
      }),
  }),
  t({
    name: 'department_update',
    title: 'Rename or move department',
    description:
      'Rename a manual department or move it under another parent (null = root). Departments from Active Directory change only by sync.',
    permission: 'admin:departments:update',
    readOnly: false,
    input: z.object({
      departmentId: z.number().int().min(1),
      name: z.string().min(1).max(200).optional(),
      parentId: z.number().int().min(1).nullable().optional(),
    }),
    routes: ['PATCH /admin/departments/:id'],
    run: (i, api) =>
      api('PATCH', `/admin/departments/${i.departmentId}`, {
        body: pick(i, ['name', 'parentId']),
      }),
  }),
  t({
    name: 'department_delete',
    title: 'Delete department',
    description:
      'Delete an empty manual department (no users, no nested departments).',
    permission: 'admin:departments:delete',
    readOnly: false,
    destructive: true,
    input: z.object({ departmentId: z.number().int().min(1) }),
    routes: ['DELETE /admin/departments/:id'],
    run: (i, api) => api('DELETE', `/admin/departments/${i.departmentId}`),
  }),
  t({
    name: 'department_set_roles',
    title: 'Set department roles',
    description:
      'Replace the roles of a department (role ids from roles_list). They apply to every user of the department and of nested departments. Ask the user before removing roles.',
    permission: 'admin:roles:write',
    readOnly: false,
    destructive: true,
    input: z.object({
      departmentId: z.number().int().min(1),
      roleIds: z.array(z.number().int().min(1)).max(50),
    }),
    routes: ['PUT /admin/departments/:id/roles'],
    run: (i, api) =>
      api('PUT', `/admin/departments/${i.departmentId}/roles`, {
        body: pick(i, ['roleIds']),
      }),
  }),

  // Active Directory
  t({
    name: 'directory_get',
    title: 'Get Active Directory settings',
    description:
      'Active Directory connection: address, account, search root and filter, department source, interval, AD password sign-in, last sync run. The password is never shown.',
    permission: 'admin:settings:read',
    readOnly: true,
    input: z.object({}),
    routes: ['GET /admin/directory'],
    run: (_i, api) => api('GET', '/admin/directory'),
  }),
  t({
    name: 'directory_update',
    title: 'Update Active Directory settings',
    description:
      'Change Active Directory settings: url, startTls, bindDn, baseDn, userFilter, searchOus, departmentSource (ou | attribute), departmentAttribute, intervalMinutes, loginEnabled, disableThreshold, enabled. The account password is entered only in the console.',
    permission: 'admin:settings:edit',
    readOnly: false,
    input: z.object({
      changes: z.record(z.string(), z.unknown()),
    }),
    routes: ['PUT /admin/directory'],
    consolePath: () => '/settings/directory',
    run: (i, api) => api('PUT', '/admin/directory', { body: i.changes }),
  }),
  t({
    name: 'directory_test',
    title: 'Test Active Directory connection',
    description:
      'Bind and search without changes: number of users and departments, up to 10 sample users.',
    permission: 'admin:settings:edit',
    readOnly: true,
    input: z.object({}),
    routes: ['POST /admin/directory/test'],
    run: (_i, api) => api('POST', '/admin/directory/test'),
  }),
  t({
    name: 'directory_sync',
    title: 'Sync Active Directory now',
    description:
      'Run directory sync and return its report. A run that would disable too many users stops as aborted (directory_mass_disable): show the report to the user and repeat with confirm=true only if they agree.',
    permission: 'admin:settings:edit',
    readOnly: false,
    destructive: true,
    input: z.object({
      confirm: z
        .boolean()
        .optional()
        .describe('Apply a mass disable the user has confirmed'),
    }),
    routes: ['POST /admin/directory/sync'],
    run: (i, api) =>
      api('POST', '/admin/directory/sync', {
        body: { wait: true, confirm: i.confirm === true },
      }),
  }),
  t({
    name: 'directory_runs',
    title: 'Active Directory sync runs',
    description:
      'Recent sync runs with counts and errors, newest first; or one run by id.',
    permission: 'admin:settings:read',
    readOnly: true,
    input: z.object({
      runId: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    routes: ['GET /admin/directory/runs', 'GET /admin/directory/runs/:id'],
    run: (i, api) =>
      i.runId
        ? api('GET', `/admin/directory/runs/${i.runId}`)
        : api('GET', '/admin/directory/runs', { query: { limit: i.limit } }),
  }),

  // LLM
  t({
    name: 'llm_connections_list',
    title: 'List LLM connections',
    description:
      'LLM provider connections: models, default model, whether a key is set (keys are never shown).',
    permission: 'admin:settings:read',
    readOnly: true,
    input: z.object({}),
    routes: ['GET /admin/settings/llm'],
    run: (_i, api) => api('GET', '/admin/settings/llm'),
  }),
  t({
    name: 'llm_connection_update',
    title: 'Update LLM connection',
    description:
      'Change an LLM connection: title, base URL, models, default model, default flag. The API key is changed only in the console.',
    permission: 'admin:settings:edit',
    readOnly: false,
    input: z.object({
      connectionId: id('LLM connection id'),
      changes: z.record(z.string(), z.unknown()),
    }),
    routes: ['PATCH /admin/settings/llm/:id'],
    consolePath: (i) => `/settings/llm/${enc(String(i.connectionId))}`,
    run: (i, api) =>
      api('PATCH', `/admin/settings/llm/${enc(String(i.connectionId))}`, {
        body: i.changes,
      }),
  }),
  t({
    name: 'llm_harness_get',
    title: 'Get assistant model',
    description:
      'Model of the built-in cortex assistant (agent builder helper).',
    permission: 'admin:settings:read',
    readOnly: true,
    input: z.object({}),
    routes: ['GET /admin/settings/llm/harness'],
    run: (_i, api) => api('GET', '/admin/settings/llm/harness'),
  }),
  t({
    name: 'llm_harness_set',
    title: 'Set assistant model',
    description:
      'Set the model of the built-in cortex assistant: {provider: LLM connection id, id: model id}, or null for the default.',
    permission: 'admin:settings:edit',
    readOnly: false,
    input: z.object({
      model: z
        .object({ provider: z.string().max(100), id: z.string().max(200) })
        .nullable(),
    }),
    routes: ['PUT /admin/settings/llm/harness'],
    run: (i, api) =>
      api('PUT', '/admin/settings/llm/harness', {
        body: { model: i.model },
      }),
  }),

  // Audit
  t({
    name: 'audit_search',
    title: 'Search audit log',
    description:
      'Audit records, newest first, optionally for one subject (subjectType: agent, role, user, connection, device...).',
    permission: 'admin:audit:read',
    readOnly: true,
    input: z.object({
      subjectType: z.string().max(50).optional(),
      subjectId: z.string().max(200).optional(),
      page: z.number().int().min(1).optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    routes: ['GET /audit'],
    run: (i, api) =>
      api('GET', '/audit', {
        query: {
          subjectType: i.subjectType,
          subjectId: i.subjectId,
          page: i.page ?? 1,
          limit: i.limit ?? 50,
        },
      }),
  }),

  // Quotas & Limits
  t({
    name: 'quota_policy_get',
    title: 'Get quota policy',
    description:
      'Tenant-wide renewable token quota settings: session window hours, weekly reset schedule, token weights, default user limits, and tenant caps.',
    permission: 'admin:policy:read',
    readOnly: true,
    input: z.object({}),
    routes: ['GET /admin/quotas/policy'],
    run: (_i, api) => api('GET', '/admin/quotas/policy'),
  }),
  t({
    name: 'quota_policy_set',
    title: 'Update quota policy',
    description:
      'Change tenant-wide renewable token quota settings (sessionWindowHours 1..72, weeklyResetDay 1..7, weeklyResetHour 0..23, IANA timezone, weights, default and tenant caps in weighted units; null = unlimited).',
    permission: 'admin:policy:write',
    readOnly: false,
    input: z.object({
      sessionWindowHours: z.number().int().min(1).max(72).optional(),
      weeklyResetDay: z.number().int().min(1).max(7).optional(),
      weeklyResetHour: z.number().int().min(0).max(23).optional(),
      timezone: z.string().min(1).max(64).optional(),
      inputWeight: z.number().min(0).max(10).optional(),
      cachedInputWeight: z.number().min(0).max(10).optional(),
      outputWeight: z.number().min(0).max(10).optional(),
      defaultSessionQuotaUnits: z.number().int().min(0).nullable().optional(),
      defaultWeeklyQuotaUnits: z.number().int().min(0).nullable().optional(),
      tenantSessionQuotaUnits: z.number().int().min(0).nullable().optional(),
      tenantWeeklyQuotaUnits: z.number().int().min(0).nullable().optional(),
    }),
    routes: ['PUT /admin/quotas/policy'],
    run: (i, api) =>
      api('PUT', '/admin/quotas/policy', {
        body: pick(i, [
          'sessionWindowHours',
          'weeklyResetDay',
          'weeklyResetHour',
          'timezone',
          'inputWeight',
          'cachedInputWeight',
          'outputWeight',
          'defaultSessionQuotaUnits',
          'defaultWeeklyQuotaUnits',
          'tenantSessionQuotaUnits',
          'tenantWeeklyQuotaUnits',
        ]),
      }),
  }),
  t({
    name: 'role_limits_set',
    title: 'Set role run limits and quotas',
    description:
      'Update per-run guardrails (maxSteps, maxTokens, maxRunSeconds) and renewable weighted token quotas (sessionQuotaUnits, weeklyQuotaUnits; null = inherit defaults) for a role.',
    permission: 'admin:policy:write',
    readOnly: false,
    input: z.object({
      roleId: z.number().int().min(1),
      maxSteps: z.number().int().min(1).max(10_000).optional(),
      maxTokens: z.number().int().min(1_000).max(1_000_000_000).optional(),
      maxRunSeconds: z.number().int().min(10).max(86_400).optional(),
      sessionQuotaUnits: z.number().int().min(0).nullable().optional(),
      weeklyQuotaUnits: z.number().int().min(0).nullable().optional(),
    }),
    routes: ['PUT /admin/roles/:id/limits'],
    run: (i, api) =>
      api('PUT', `/admin/roles/${i.roleId}/limits`, {
        body: pick(i, [
          'maxSteps',
          'maxTokens',
          'maxRunSeconds',
          'sessionQuotaUnits',
          'weeklyQuotaUnits',
        ]),
      }),
  }),
  t({
    name: 'department_quotas_get',
    title: 'Get department quotas',
    description:
      'Department session and weekly weighted token budgets, current usage, remaining units, resetsAt, and ancestor department budgets.',
    permission: 'admin:departments:read',
    readOnly: true,
    input: z.object({ departmentId: z.number().int().min(1) }),
    routes: ['GET /admin/departments/:id/quotas'],
    run: (i, api) => api('GET', `/admin/departments/${i.departmentId}/quotas`),
  }),
  t({
    name: 'department_quotas_set',
    title: 'Set department quotas',
    description:
      'Set session and/or weekly weighted token budgets for a department (applies to all members of this department and nested departments; null = no budget cap).',
    permission: 'admin:policy:write',
    readOnly: false,
    input: z.object({
      departmentId: z.number().int().min(1),
      sessionQuotaUnits: z.number().int().min(0).nullable().optional(),
      weeklyQuotaUnits: z.number().int().min(0).nullable().optional(),
    }),
    routes: ['PUT /admin/departments/:id/quotas'],
    run: (i, api) =>
      api('PUT', `/admin/departments/${i.departmentId}/quotas`, {
        body: pick(i, ['sessionQuotaUnits', 'weeklyQuotaUnits']),
      }),
  }),
  t({
    name: 'user_quotas_get',
    title: 'Get user quotas',
    description:
      'User current weighted token usage, effective limits across tenant/departments/roles/override, active override details, and blocked status.',
    permission: 'admin:users:read',
    readOnly: true,
    input: z.object({ userId: z.number().int().min(1) }),
    routes: ['GET /admin/users/:id/quotas'],
    run: (i, api) => api('GET', `/admin/users/${i.userId}/quotas`),
  }),
  t({
    name: 'user_quota_override_set',
    title: 'Set or clear user quota override',
    description:
      'Create/update a personal quota override for a user (with optional ISO expiresAt and note), or pass clear=true to delete the override.',
    permission: 'admin:policy:write',
    readOnly: false,
    input: z.object({
      userId: z.number().int().min(1),
      clear: z.boolean().optional(),
      sessionQuotaUnits: z.number().int().min(0).nullable().optional(),
      weeklyQuotaUnits: z.number().int().min(0).nullable().optional(),
      expiresAt: z.string().nullable().optional(),
      note: z.string().max(1000).nullable().optional(),
      reason,
    }),
    routes: [
      'PUT /admin/users/:id/quotas/override',
      'DELETE /admin/users/:id/quotas/override',
    ],
    run: (i, api) =>
      i.clear
        ? api('DELETE', `/admin/users/${i.userId}/quotas/override`, {
            body: pick(i, ['reason']),
          })
        : api('PUT', `/admin/users/${i.userId}/quotas/override`, {
            body: pick(i, [
              'sessionQuotaUnits',
              'weeklyQuotaUnits',
              'expiresAt',
              'note',
            ]),
          }),
  }),
  t({
    name: 'user_quota_reset',
    title: 'Reset user quota window',
    description:
      'Immediately reset the active session or weekly quota window for a user (audited; reason is required).',
    permission: 'admin:policy:write',
    readOnly: false,
    input: z.object({
      userId: z.number().int().min(1),
      window: z.enum(['session', 'weekly']).default('session'),
      reason: z.string().trim().min(1).max(500),
    }),
    routes: ['POST /admin/users/:id/quotas/reset'],
    run: (i, api) =>
      api('POST', `/admin/users/${i.userId}/quotas/reset`, {
        body: { window: i.window ?? 'session', reason: i.reason },
      }),
  }),
  t({
    name: 'user_quota_bonus_grant',
    title: 'Grant user quota bonus',
    description:
      'Grant one-off bonus weighted token units to the current session or weekly window of a user (not carried over to next window; reason is required).',
    permission: 'admin:policy:write',
    readOnly: false,
    input: z.object({
      userId: z.number().int().min(1),
      window: z.enum(['session', 'weekly']),
      units: z.number().int().positive(),
      reason: z.string().trim().min(1).max(500),
    }),
    routes: ['POST /admin/users/:id/quotas/bonus'],
    run: (i, api) =>
      api('POST', `/admin/users/${i.userId}/quotas/bonus`, {
        body: { window: i.window, units: i.units, reason: i.reason },
      }),
  }),
];
