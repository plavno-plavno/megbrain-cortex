import {
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { generateText, tool, type ModelMessage } from 'ai';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { AuditService } from '@modules/audit/audit.service';
import { LlmService } from '@modules/llm/llm.service';
import { userRef } from '@utils/ids/external-id';
import {
  assertMutableAgent,
  assertNotReservedAgentId,
} from '../platform/guards';
import { BuilderService } from './builder.service';
import { shortToolName } from './sections';

const POLICY = z.enum(['never', 'once', 'always', 'auto', 'steered']);

/**
 * Assistant tools — builder form edits. They are executed by the UI (the same form, validation, and autosave
 * as manual editing), so only descriptions and schemas are defined here without `execute`: the model takes a step,
 * the UI applies the edits, and sends the result in the next request.
 */
export const ASSISTANT_TOOLS = {
  set_basics: tool({
    description:
      'Set the agent title and/or the description employees see in the agent catalog.',
    inputSchema: z.object({
      title: z.string().max(200).optional(),
      description: z.string().max(1000).optional(),
    }),
  }),
  set_instructions: tool({
    description:
      'Replace the whole system instructions of the agent (markdown). Mention connected tools exactly as the catalog "mention" field (e.g. /web.fetch). Send the complete new text, not a diff.',
    inputSchema: z.object({ text: z.string().min(1).max(400_000) }),
  }),
  upsert_skill: tool({
    description:
      'Add or replace a skill: a named piece of instructions the agent loads when the description matches the task. name: lowercase latin, digits, ".", "_", "-".',
    inputSchema: z.object({
      name: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/),
      description: z.string().min(1).max(1000),
      text: z.string().min(1).max(200_000),
    }),
  }),
  remove_skill: tool({
    description: 'Remove a skill by name.',
    inputSchema: z.object({ name: z.string().max(100) }),
  }),
  set_tools: tool({
    description:
      'Connect or disconnect tools by their exact catalog key. approval: never (runs without approval), once (once per session), always (every call), auto (a supervisor model decides), steered (when foreign content is involved). Prefer "always" for irreversible tools and "once" for external ones unless told otherwise.',
    inputSchema: z.object({
      add: z
        .array(
          z.object({ key: z.string().max(300), approval: POLICY.optional() }),
        )
        .max(100)
        .optional(),
      remove: z.array(z.string().max(300)).max(100).optional(),
    }),
  }),
  set_model: tool({
    description:
      'Choose the model from the list of available models (provider = connection id).',
    inputSchema: z.object({
      provider: z.string().max(100),
      id: z.string().max(200),
    }),
  }),
  set_limits: tool({
    description:
      'Set run limits: maxSteps (1..10000), maxTokens (1..100000000), timeout like 30m or 2h.',
    inputSchema: z.object({
      maxSteps: z.number().int().min(1).max(10_000).optional(),
      maxTokens: z.number().int().min(1).max(100_000_000).optional(),
      timeout: z
        .string()
        .regex(/^[1-9]\d*(ms|s|m|h|d)$/)
        .optional(),
    }),
  }),
  set_starters: tool({
    description:
      'Replace the example prompts shown to employees (up to 6, each up to 200 chars).',
    inputSchema: z.object({
      starters: z.array(z.string().min(1).max(200)).max(6),
    }),
  }),
};

const Body = z.object({
  /** Conversation in AI SDK message format; the UI stores it locally and sends it in full. */
  messages: z.array(z.any()).min(1).max(80),
  /** Current form state and validation issues as seen by the UI. */
  form: z.record(z.string(), z.unknown()),
  issues: z
    .array(
      z.object({ path: z.string().max(200), message: z.string().max(500) }),
    )
    .max(200)
    .default([]),
  lang: z.string().max(5).default('ru'),
});

/** Saved conversation: messages for the model and the feed as seen by the UI. */
const History = z.object({
  messages: z.array(z.any()).max(400),
  lines: z
    .array(
      z.object({
        kind: z.enum(['user', 'assistant', 'action']),
        text: z.string().max(200_000),
        ok: z.boolean().optional(),
      }),
    )
    .max(1000),
});
const HISTORY_MAX_BYTES = 2_000_000;

const LANGUAGE_NAME: Record<string, string> = {
  ru: 'Russian',
  en: 'English',
  de: 'German',
  es: 'Spanish',
  sv: 'Swedish',
  fi: 'Finnish',
  pl: 'Polish',
  ar: 'Arabic',
  ur: 'Urdu',
};

/** Agent builder assistant: model from LLM settings ("built-in cortex assistant model"). */
@Injectable()
export class BuilderAssistantService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly builder: BuilderService,
    private readonly llm: LlmService,
    private readonly audit: AuditService,
  ) {}

  /** Admin conversation with the assistant about an agent; empty if none exists yet. */
  async history(agentId: string, userId: number) {
    await this.ensureAgent(agentId);
    const [row] = (await this.ds.query(
      `SELECT messages, lines, "updatedAt" FROM agent_assistant_chat WHERE "agentId" = $1 AND "userId" = $2`,
      [agentId, userId],
    )) as { messages: unknown[]; lines: unknown[]; updatedAt: Date }[];
    return row ?? { messages: [], lines: [], updatedAt: null };
  }

  /** Saves the entire conversation (sent by the UI after each step); deletes it if empty. */
  async saveHistory(agentId: string, raw: unknown, userId: number) {
    await this.ensureMutableAgent(agentId);
    const h = History.safeParse(raw);
    if (!h.success)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'invalid assistant history',
      });
    if (!h.data.lines.length && !h.data.messages.length) {
      await this.ds.query(
        `DELETE FROM agent_assistant_chat WHERE "agentId" = $1 AND "userId" = $2`,
        [agentId, userId],
      );
      return { messages: [], lines: [], updatedAt: null };
    }
    const messages = JSON.stringify(h.data.messages);
    const lines = JSON.stringify(h.data.lines);
    if (messages.length + lines.length > HISTORY_MAX_BYTES)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'assistant conversation is too large',
      });
    const [row] = (await this.ds.query(
      `INSERT INTO agent_assistant_chat ("agentId", "userId", messages, lines, "updatedAt")
       VALUES ($1, $2, $3::jsonb, $4::jsonb, now())
       ON CONFLICT ("agentId", "userId") DO UPDATE SET messages = EXCLUDED.messages, lines = EXCLUDED.lines, "updatedAt" = now()
       RETURNING "updatedAt"`,
      [agentId, userId, messages, lines],
    )) as { updatedAt: Date }[];
    return { ...h.data, updatedAt: row.updatedAt };
  }

  private async ensureAgent(agentId: string) {
    const [a] = (await this.ds.query(
      `SELECT id, kind, origin FROM agent WHERE id = $1`,
      [agentId],
    )) as {
      id: string;
      kind: 'custom' | 'system';
      origin: 'tenant' | 'platform';
    }[];
    if (!a)
      throw new NotFoundException({
        code: 'agent_not_found',
        message: `agent ${agentId} not found`,
      });
    return a;
  }

  private async ensureMutableAgent(agentId: string) {
    assertNotReservedAgentId(agentId);
    const a = await this.ensureAgent(agentId);
    assertMutableAgent(a);
    return a;
  }

  async step(agentId: string, raw: unknown, userId: number) {
    await this.ensureMutableAgent(agentId);
    const b = Body.safeParse(raw);
    if (!b.success)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'invalid assistant request',
        errors: b.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
        })),
      });
    const size = JSON.stringify(raw).length;
    if (size > 1_000_000)
      throw new UnprocessableEntityException({
        code: 'invalid_request',
        message: 'assistant conversation is too large',
      });
    const { model, ref } = await this.llm.harnessLanguageModel();
    const catalog = await this.builder.catalog(userId);
    const system = systemPrompt({
      agentId,
      lang: LANGUAGE_NAME[b.data.lang] ?? 'Russian',
      form: b.data.form,
      issues: b.data.issues,
      catalog,
    });
    let r;
    try {
      r = await generateText({
        model,
        system,
        messages: b.data.messages as ModelMessage[],
        tools: ASSISTANT_TOOLS,
        maxRetries: 1,
        abortSignal: AbortSignal.timeout(120_000),
      });
    } catch (e) {
      throw new UnprocessableEntityException({
        code: 'assistant_model_failed',
        message:
          e instanceof Error ? e.message.slice(0, 300) : 'model call failed',
      });
    }
    // Log only the event, model, and size; conversation and draft texts are not logged.
    await this.audit.record(this.ds.manager, {
      actor: userRef(userId),
      action: 'agent.builder_assist',
      subjectType: 'agent',
      subjectId: agentId,
      details: {
        model: `${ref.provider}/${ref.id}`,
        requestBytes: size,
        toolCalls: r.toolCalls.map((c) => c.toolName),
        tokens: r.usage.totalTokens ?? null,
      },
    });
    return {
      messages: r.response.messages,
      toolCalls: r.toolCalls.map((c) => ({
        toolCallId: c.toolCallId,
        toolName: c.toolName,
        input: c.input,
      })),
      text: r.text,
      finishReason: r.finishReason,
      model: ref,
      usage: { totalTokens: r.usage.totalTokens ?? null },
    };
  }
}

function systemPrompt(p: {
  agentId: string;
  lang: string;
  form: Record<string, unknown>;
  issues: { path: string; message: string }[];
  catalog: Awaited<ReturnType<BuilderService['catalog']>>;
}) {
  const tools = p.catalog.groups.flatMap((g) =>
    g.tools.map((t) => ({
      key: t.key,
      mention: `/${shortToolName(t.key)}`,
      group: g.title,
      risk: t.riskClass ?? 'unclassified (cannot be connected)',
      description: t.description,
    })),
  );
  return [
    `You are the agent builder assistant of megabrain cortex. You help an administrator create and edit the AI agent "${p.agentId}" by changing its draft through your tools.`,
    `Always answer in ${p.lang}. Be brief: say what you changed and why, ask a short question only when the request is ambiguous.`,
    'How it works: each tool call edits the form on the screen; the administrator sees the change on the left immediately, the draft autosaves and is validated. Nothing is published by you — publishing is a separate human action.',
    'Rules: write instructions as clear markdown for the agent (role, goal, steps, constraints, output format); mention connected tools exactly by their \"mention\" field from the catalog (e.g. /web.fetch — keep dots, never replace them with underscores), mentions of tools that are not connected are flagged; connect only tools from the catalog by exact key; tools without a risk class cannot be connected; do not invent tool keys or models; keep existing content unless asked to change it; when replacing instructions send the full text.',
    `Available tools (catalog):\n${JSON.stringify(tools)}`,
    `Available models:\n${JSON.stringify(p.catalog.models.map((m) => ({ provider: m.provider, id: m.id, label: m.label })))}`,
    `Current form state (JSON):\n${JSON.stringify(p.form)}`,
    p.issues.length
      ? `Current validation issues:\n${JSON.stringify(p.issues)}`
      : 'The draft currently passes validation.',
  ].join('\n\n');
}
