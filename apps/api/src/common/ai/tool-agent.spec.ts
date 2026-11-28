import type Anthropic from '@anthropic-ai/sdk';
import { type AgentTool, cachedRequestCostUsd, runToolAgent } from './tool-agent.js';

type Reply = { stop: string; content: unknown[]; tokens?: [number, number] };

function fakeClient(replies: Reply[]) {
  const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const client = {
    messages: {
      create: async (params: Anthropic.MessageCreateParamsNonStreaming) => {
        requests.push(structuredClone(params));
        const r = replies.shift();
        if (!r) throw new Error('no more replies');
        return {
          stop_reason: r.stop,
          content: r.content,
          usage: { input_tokens: r.tokens?.[0] ?? 1000, output_tokens: r.tokens?.[1] ?? 100 },
        };
      },
    },
  } as unknown as Pick<Anthropic, 'messages'>;
  return { client, requests };
}

const echo: AgentTool = {
  name: 'echo',
  description: 'echo',
  input_schema: { type: 'object', properties: { v: { type: 'string' } } },
  run: async (i) => `eco:${String(i.v)}`,
};
const broken: AgentTool = {
  ...echo,
  name: 'broken',
  run: async () => Promise.reject(new Error('falhou')),
};

const base = { model: 'claude-haiku-5-5', system: 's', task: 't', maxTurns: 5, maxCostUsd: 1 };

describe('runToolAgent', () => {
  it('runs tools, returns errors as tool results and stops at end_turn', async () => {
    const { client, requests } = fakeClient([
      {
        stop: 'tool_use',
        content: [
          { type: 'tool_use', id: 'a', name: 'echo', input: { v: 'x' } },
          { type: 'tool_use', id: 'b', name: 'broken', input: {} },
        ],
      },
      { stop: 'end_turn', content: [{ type: 'text', text: 'pronto' }] },
    ]);
    const r = await runToolAgent({ ...base, client, tools: [echo, broken] });
    expect(r).toMatchObject({ stop: 'done', finalText: 'pronto', turns: 2 });
    expect(r.toolCalls.map((c) => [c.name, c.ok, c.output])).toEqual([
      ['echo', true, 'eco:x'],
      ['broken', false, 'Erro: falhou'],
    ]);
    // Both results go back in ONE user message; the error is flagged.
    const last = requests[1]!.messages.at(-1)!;
    expect(last.role).toBe('user');
    expect(last.content).toEqual([
      { type: 'tool_result', tool_use_id: 'a', content: 'eco:x' },
      { type: 'tool_result', tool_use_id: 'b', content: 'Erro: falhou', is_error: true },
    ]);
    expect(r.usage).toEqual({ inputTokens: 2000, outputTokens: 200 });
    expect(r.costUsd).toBeGreaterThan(0);
  });

  it('stops on the turn limit and on the cost limit', async () => {
    const loop = (): Reply => ({
      stop: 'tool_use',
      content: [{ type: 'tool_use', id: 'x', name: 'echo', input: { v: '1' } }],
      tokens: [1_000_000, 0],
    });
    const turns = await runToolAgent({
      ...base,
      maxTurns: 2,
      maxCostUsd: 100,
      client: fakeClient([loop(), loop(), loop()]).client,
      tools: [echo],
    });
    expect(turns).toMatchObject({ stop: 'max_turns', turns: 2 });

    // 1M input tokens of Haiku 5.5 ≈ US$ 0.50: the second request never happens.
    const { client, requests } = fakeClient([loop(), loop()]);
    const budget = await runToolAgent({ ...base, maxCostUsd: 0.1, client, tools: [echo] });
    expect(budget.stop).toBe('budget');
    expect(requests).toHaveLength(1);
  });

  it('reports a refusal and a provider error without throwing', async () => {
    const refused = await runToolAgent({
      ...base,
      client: fakeClient([{ stop: 'refusal', content: [] }]).client,
      tools: [],
    });
    expect(refused.stop).toBe('refusal');
    const failed = await runToolAgent({ ...base, client: fakeClient([]).client, tools: [] });
    expect(failed).toMatchObject({ stop: 'error', error: 'Error' });
  });
});

describe('cachedRequestCostUsd', () => {
  it('prices cache writes at 1.25x and cache reads at 0.1x of the input price', () => {
    // Haiku 5.5, small prompt tier: US$ 0.10 per million input tokens.
    expect(cachedRequestCostUsd('claude-haiku-5-5', 10_000, 0, 0, 0)).toBeCloseTo(0.001, 6);
    expect(cachedRequestCostUsd('claude-haiku-5-5', 0, 10_000, 0, 0)).toBeCloseTo(0.00125, 6);
    expect(cachedRequestCostUsd('claude-haiku-5-5', 0, 0, 10_000, 0)).toBeCloseTo(0.0001, 6);
    expect(cachedRequestCostUsd('claude-haiku-5-5', 0, 0, 0, 1_000)).toBeCloseTo(0.0005, 6);
  });
});

describe('runToolAgent caching', () => {
  it('marks the system prompt and the conversation for caching', async () => {
    const { client, requests } = fakeClient([{ stop: 'end_turn', content: [] }]);
    await runToolAgent({ ...base, client, tools: [echo] });
    const req = requests[0] as unknown as {
      system: Array<{ cache_control?: unknown }>;
      cache_control?: unknown;
    };
    expect(req.system[0]!.cache_control).toEqual({ type: 'ephemeral' });
    expect(req.cache_control).toEqual({ type: 'ephemeral' });
  });
});

describe('runToolAgent — cancellation, deadline and trace (ADR-0013)', () => {
  const toolTurn = (id: string): Reply => ({
    stop: 'tool_use',
    content: [{ type: 'tool_use', id, name: 'echo', input: { v: id } }],
  });

  it('stops with "cancelled" before the next request once shouldStop answers true', async () => {
    const { client, requests } = fakeClient([toolTurn('a'), toolTurn('b'), toolTurn('c')]);
    let checks = 0;
    const r = await runToolAgent({
      ...base,
      client,
      tools: [echo],
      shouldStop: () => ++checks > 2,
    });
    expect(r.stop).toBe('cancelled');
    expect(requests).toHaveLength(2);
    expect(r.toolCalls).toHaveLength(2);
  });

  it('stops with "timeout" once the deadline has passed and never starts a request after it', async () => {
    const { client, requests } = fakeClient([toolTurn('a')]);
    const r = await runToolAgent({ ...base, client, tools: [echo], deadlineAt: Date.now() - 1 });
    expect(r).toMatchObject({ stop: 'timeout', turns: 0 });
    expect(requests).toHaveLength(0);
  });

  it('records output size and duration, and awaits onToolCall', async () => {
    const { client } = fakeClient([toolTurn('a'), { stop: 'end_turn', content: [] }]);
    const persisted: string[] = [];
    const r = await runToolAgent({
      ...base,
      client,
      tools: [echo],
      onToolCall: async (c) => {
        await new Promise((res) => setTimeout(res, 5));
        persisted.push(`${c.name}:${c.outputChars}`);
      },
    });
    expect(persisted).toEqual(['echo:5']);
    expect(r.toolCalls[0]).toMatchObject({ outputChars: 5 });
    expect(r.toolCalls[0]!.durationMs).toBeGreaterThanOrEqual(0);
  });
});

describe('runToolAgent — abort signal (ADR-0013, shutdown)', () => {
  it('aborts the in-flight request and stops with "cancelled"', async () => {
    const controller = new AbortController();
    const seen: unknown[] = [];
    const client = {
      messages: {
        create: (_p: unknown, opts?: { signal?: AbortSignal }) => {
          seen.push(opts?.signal);
          return new Promise((_, reject) =>
            opts?.signal?.addEventListener('abort', () => reject(new Error('aborted'))),
          );
        },
      },
    } as unknown as Pick<Anthropic, 'messages'>;
    const run = runToolAgent({ ...base, client, tools: [], signal: controller.signal });
    controller.abort();
    expect(await run).toMatchObject({ stop: 'cancelled', turns: 1 });
    expect(seen[0]).toBe(controller.signal);
  });

  it('sends no request options when neither signal nor timeout is given (unchanged calls)', async () => {
    const opts: unknown[] = [];
    const client = {
      messages: {
        create: async (_p: unknown, o?: unknown) => {
          opts.push(o);
          return {
            stop_reason: 'end_turn',
            content: [],
            usage: { input_tokens: 1, output_tokens: 1 },
          };
        },
      },
    } as unknown as Pick<Anthropic, 'messages'>;
    await runToolAgent({ ...base, client, tools: [] });
    expect(opts).toEqual([undefined]);
  });
});

describe('runToolAgent — wrap-up reminder', () => {
  const toolTurn = (id: string): Reply => ({
    stop: 'tool_use',
    content: [{ type: 'tool_use', id, name: 'echo', input: { v: id } }],
  });

  it('tells the agent once, with the tool results, that its turns are running out', async () => {
    const { client, requests } = fakeClient(['a', 'b', 'c', 'd', 'e'].map(toolTurn));
    const r = await runToolAgent({
      ...base,
      maxTurns: 5,
      client,
      tools: [echo],
      wrapUpReminder: 'Registre agora.',
    });
    expect(r.stop).toBe('max_turns');
    const reminders = requests.flatMap((q) =>
      q.messages.flatMap((m) =>
        Array.isArray(m.content)
          ? m.content.filter((b) => b.type === 'text' && b.text === 'Registre agora.')
          : [],
      ),
    );
    // Sent after turn 2 (3 left) and then carried in the history: appears in requests 3, 4 and 5.
    expect(reminders).toHaveLength(3);
    const firstWith = requests.findIndex((q) =>
      JSON.stringify(q.messages).includes('Registre agora.'),
    );
    expect(firstWith).toBe(2);
  });
});
