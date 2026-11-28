import Anthropic from '@anthropic-ai/sdk';
import { requestCostUsd } from '@creditflow/shared';

/**
 * Minimal agent loop over the Messages API with tools WE define (ADR-0012,
 * ADR-0013). Used by the role agents that exercise the product (agents/) and
 * by the Agentic Operations specialists. No built-in tools, no shell, no file writes: an agent can
 * only do what its tools allow. Hard limits on turns and on estimated cost.
 */

export interface AgentTool {
  name: string;
  description: string;
  input_schema: Anthropic.Tool.InputSchema;
  /** Returns the text the model sees. Throwing sends an error tool_result. */
  run(input: Record<string, unknown>): Promise<string>;
}

export interface ToolCallRecord {
  name: string;
  input: unknown;
  ok: boolean;
  /** Truncated output, for reports. */
  output: string;
  /** Full output length (before truncation). */
  outputChars: number;
  durationMs: number;
}

export type AgentStop =
  | 'done'
  | 'max_turns'
  | 'budget'
  | 'refusal'
  | 'max_tokens'
  | 'error'
  /** shouldStop() answered true (e.g. an admin cancelled the request). */
  | 'cancelled'
  /** deadlineAt reached (wall-clock limit). */
  | 'timeout';

export interface AgentRunResult {
  stop: AgentStop;
  finalText: string;
  turns: number;
  toolCalls: ToolCallRecord[];
  usage: { inputTokens: number; outputTokens: number };
  costUsd: number;
  error?: string;
}

export interface AgentRunOptions {
  client: Pick<Anthropic, 'messages'>;
  model: string;
  effort?: 'low' | 'medium' | 'high';
  system: string;
  task: string;
  tools: AgentTool[];
  maxTurns: number;
  /** Stop before a request once the estimated spend reaches this amount. */
  maxCostUsd: number;
  maxTokens?: number;
  /** Awaited after each tool call (e.g. to persist the trace). Errors are not caught. */
  onToolCall?: (call: ToolCallRecord) => void | Promise<void>;
  /** Checked before every model request; true stops the loop with 'cancelled'. */
  shouldStop?: () => boolean | Promise<boolean>;
  /** Epoch ms. No model request starts after it; the loop stops with 'timeout'. */
  deadlineAt?: number;
  /** Overrides the client's per-request timeout (capped by the remaining time to deadlineAt). */
  requestTimeoutMs?: number;
  /**
   * Aborts the in-flight model request and stops the loop with 'cancelled'
   * (e.g. process shutdown). Only sent to the client when given.
   */
  signal?: AbortSignal;
  /**
   * Sent once, with the tool results, when the next turns are about to run out
   * (at most 3 turns left, or budget for fewer than 3 requests of the current
   * size), so the agent records what it has before the loop stops.
   */
  wrapUpReminder?: string;
}

const MAX_TOOL_OUTPUT = 20_000;

/**
 * Estimated cost with prompt caching: uncached input at the list price, cache
 * writes at 1.25x (5-minute TTL), cache reads at 0.1x. The price tier follows
 * the total prompt size of the request.
 */
export function cachedRequestCostUsd(
  model: string,
  uncached: number,
  written: number,
  read: number,
  output: number,
): number {
  const total = uncached + written + read;
  if (total === 0) return requestCostUsd(model, 0, output);
  const perInputToken = requestCostUsd(model, total, 0) / total;
  const outputCost = requestCostUsd(model, total, output) - requestCostUsd(model, total, 0);
  const cost = perInputToken * (uncached + 1.25 * written + 0.1 * read) + outputCost;
  return Math.round(cost * 1e6) / 1e6;
}

const clip = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}\n…[truncado: ${text.length - max} caracteres]` : text;

export async function runToolAgent(o: AgentRunOptions): Promise<AgentRunResult> {
  const result: AgentRunResult = {
    stop: 'done',
    finalText: '',
    turns: 0,
    toolCalls: [],
    usage: { inputTokens: 0, outputTokens: 0 },
    costUsd: 0,
  };
  const tools: Anthropic.Tool[] = o.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.input_schema,
  }));
  const byName = new Map(o.tools.map((t) => [t.name, t]));
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: o.task }];

  // Cost of the previous request: the next one is at least as large (the history only grows),
  // so the loop stops BEFORE a request that would cross the limit.
  let lastRequestCost = 0;
  let reminded = false;
  while (true) {
    if (result.turns >= o.maxTurns) return { ...result, stop: 'max_turns' };
    if (result.costUsd + lastRequestCost > o.maxCostUsd) return { ...result, stop: 'budget' };
    if (o.deadlineAt !== undefined && Date.now() >= o.deadlineAt)
      return { ...result, stop: 'timeout' };
    if (o.signal?.aborted) return { ...result, stop: 'cancelled' };
    if (o.shouldStop && (await o.shouldStop())) return { ...result, stop: 'cancelled' };
    result.turns++;

    const remaining = o.deadlineAt === undefined ? undefined : o.deadlineAt - Date.now();
    const timeout =
      remaining === undefined
        ? o.requestTimeoutMs
        : Math.max(1_000, Math.min(o.requestTimeoutMs ?? remaining, remaining));

    let response: Anthropic.Message;
    try {
      response = await o.client.messages.create(
        {
          model: o.model,
          max_tokens: o.maxTokens ?? 8000,
          // Static prefix cached explicitly; the growing history cached automatically.
          system: [{ type: 'text', text: o.system, cache_control: { type: 'ephemeral' } }],
          cache_control: { type: 'ephemeral' },
          tools,
          output_config: { effort: o.effort ?? 'low' },
          messages,
        },
        timeout === undefined && !o.signal
          ? undefined
          : {
              ...(timeout === undefined ? {} : { timeout }),
              ...(o.signal ? { signal: o.signal } : {}),
            },
      );
    } catch (err) {
      if (o.signal?.aborted) return { ...result, stop: 'cancelled' };
      const status = err instanceof Anthropic.APIError ? ` ${err.status ?? ''}` : '';
      const name = err instanceof Error ? err.constructor.name : 'unknown';
      return { ...result, stop: 'error', error: `${name}${status}` };
    }

    const u = response.usage;
    const written = u.cache_creation_input_tokens ?? 0;
    const read = u.cache_read_input_tokens ?? 0;
    const input = u.input_tokens + written + read;
    result.usage.inputTokens += input;
    result.usage.outputTokens += u.output_tokens;
    lastRequestCost = cachedRequestCostUsd(o.model, u.input_tokens, written, read, u.output_tokens);
    result.costUsd += lastRequestCost;

    const text = response.content
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join('\n')
      .trim();
    if (text) result.finalText = text;

    if (response.stop_reason === 'refusal') return { ...result, stop: 'refusal' };
    if (response.stop_reason === 'max_tokens') return { ...result, stop: 'max_tokens' };
    if (response.stop_reason !== 'tool_use') return { ...result, stop: 'done' };

    // Full content back, thinking blocks included and unchanged.
    messages.push({ role: 'assistant', content: response.content });
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== 'tool_use') continue;
      const tool = byName.get(block.name);
      let output: string;
      let ok = true;
      const started = Date.now();
      try {
        if (!tool) throw new Error(`Ferramenta desconhecida: ${block.name}`);
        output = await tool.run((block.input ?? {}) as Record<string, unknown>);
      } catch (err) {
        ok = false;
        output = `Erro: ${err instanceof Error ? err.message : String(err)}`;
      }
      const call: ToolCallRecord = {
        name: block.name,
        input: block.input,
        ok,
        output: clip(output, 2_000),
        outputChars: output.length,
        durationMs: Date.now() - started,
      };
      result.toolCalls.push(call);
      await o.onToolCall?.(call);
      results.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: clip(output, MAX_TOOL_OUTPUT),
        ...(ok ? {} : { is_error: true }),
      });
    }
    const turnsLeft = o.maxTurns - result.turns;
    const budgetLeft = o.maxCostUsd - result.costUsd;
    if (
      o.wrapUpReminder &&
      !reminded &&
      (turnsLeft <= 3 || (lastRequestCost > 0 && budgetLeft < 3 * lastRequestCost))
    ) {
      reminded = true;
      messages.push({
        role: 'user',
        content: [...results, { type: 'text', text: o.wrapUpReminder }],
      });
    } else messages.push({ role: 'user', content: results });
  }
}
