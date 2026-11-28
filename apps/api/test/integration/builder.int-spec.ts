import type Anthropic from '@anthropic-ai/sdk';
import { Role } from '@creditflow/shared';
import { BuilderService, BUILDER_CLIENT } from '../../src/modules/builder/builder.service.js';
import { type TestApp, createTestApp, signedIn } from '../helpers/app.js';
import { resetDatabase } from '../helpers/database.js';

/** Scripted model: reads the README, submits one insight, then finishes. No network, no cost. */
function scriptedClient() {
  let call = 0;
  return {
    messages: {
      create: async () => {
        call++;
        const usage = { input_tokens: 2_000, output_tokens: 300 };
        if (call === 1)
          return {
            stop_reason: 'tool_use',
            usage,
            content: [
              {
                type: 'tool_use',
                id: 'r',
                name: 'read_file',
                input: { path: 'README.md', endLine: 5 },
              },
            ],
          };
        if (call === 2)
          return {
            stop_reason: 'tool_use',
            usage,
            content: [
              {
                type: 'tool_use',
                id: 'i',
                name: 'submit_insight',
                input: {
                  title: 'Exportar relatório da análise de IA em PDF',
                  category: 'FEATURE',
                  priority: 'MEDIUM',
                  area: 'Análise de IA',
                  description:
                    'O relatório de apoio da análise de IA só existe na tela da solicitação.',
                  rationale:
                    'Analistas anexam evidências ao dossiê de crédito e hoje copiam o texto à mão.',
                  suggestion: 'Adicionar exportação em PDF do relatório por template.',
                  files: ['README.md', '.env'],
                },
              },
            ],
          };
        return {
          stop_reason: 'end_turn',
          usage,
          content: [{ type: 'text', text: 'Li o README.' }],
        };
      },
    },
  } as unknown as Pick<Anthropic, 'messages'>;
}

describe('builder (integration)', () => {
  let t: TestApp;
  let client: ReturnType<typeof scriptedClient> | null;

  beforeAll(async () => {
    t = await createTestApp((b) =>
      // Delegates to the scripted client of the current test.
      b.overrideProvider(BUILDER_CLIENT).useValue({
        messages: { create: (params: never) => client!.messages.create(params) },
      }),
    );
  });
  beforeEach(async () => {
    await resetDatabase(t.prisma);
    client = scriptedClient();
  });
  afterAll(async () => {
    await t?.close();
  });

  it('lets an admin generate insights that list and can be reviewed; nobody else', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    const analyst = await signedIn(t, Role.ANALYST);

    expect((await admin.http.get('/api/v1/builder/config').expect(200)).body).toMatchObject({
      available: true,
      model: 'claude-haiku-5-5',
    });
    const run = (await admin.http.post('/api/v1/builder/runs').expect(202)).body;
    expect(run).toMatchObject({ trigger: 'WEB', requestedBy: { id: admin.user.id } });
    await t.app.get(BuilderService).idle();

    const [done] = (await admin.http.get('/api/v1/builder/runs').expect(200)).body;
    expect(done).toMatchObject({
      id: run.id,
      status: 'SUCCEEDED',
      insightCount: 1,
      summary: 'Li o README.',
    });
    expect(Number(done.costUsd)).toBeGreaterThan(0);

    const [insight] = (await admin.http.get('/api/v1/builder/insights').expect(200)).body;
    expect(insight).toMatchObject({
      title: 'Exportar relatório da análise de IA em PDF',
      status: 'NEW',
      files: ['README.md'], // .env is never visible to the builder
    });
    const reviewed = await admin.http
      .patch(`/api/v1/builder/insights/${insight.id}`, { status: 'ACCEPTED' })
      .expect(200);
    expect(reviewed.body).toMatchObject({ status: 'ACCEPTED', reviewedBy: { id: admin.user.id } });
    expect(
      (await admin.http.get('/api/v1/builder/insights?status=NEW').expect(200)).body,
    ).toHaveLength(0);
    await admin.http
      .patch(`/api/v1/builder/insights/${insight.id}`, { status: 'DONE' })
      .expect(400);

    const actions = (
      await t.prisma.auditEvent.findMany({ where: { action: { startsWith: 'builder.' } } })
    ).map((e) => e.action);
    expect(actions.sort()).toEqual([
      'builder.insight_reviewed',
      'builder.run_completed',
      'builder.run_requested',
    ]);

    for (const path of [
      '/api/v1/builder/config',
      '/api/v1/builder/runs',
      '/api/v1/builder/insights',
    ])
      await analyst.http.get(path).expect(403);
    await analyst.http.post('/api/v1/builder/runs').expect(403);
  });

  it('runs one at a time and fails a run that produced no insight', async () => {
    const admin = await signedIn(t, Role.ADMIN);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    client = {
      messages: {
        create: async () => (
          await gate,
          {
            stop_reason: 'end_turn',
            usage: { input_tokens: 10, output_tokens: 5 },
            content: [{ type: 'text', text: 'Nada a sugerir.' }],
          }
        ),
      },
    } as unknown as ReturnType<typeof scriptedClient>;
    await admin.http.post('/api/v1/builder/runs').expect(202);
    const busy = await admin.http.post('/api/v1/builder/runs').expect(409);
    expect(busy.body.type).toBe('/problems/builder-in-progress');
    release();
    await t.app.get(BuilderService).idle();
    const [run] = (await admin.http.get('/api/v1/builder/runs').expect(200)).body;
    expect(run).toMatchObject({ status: 'FAILED', errorCode: 'no-insights', insightCount: 0 });
  });
});

describe('builder insights ordering (integration)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp((b) => b.overrideProvider(BUILDER_CLIENT).useValue(null));
  });
  afterAll(async () => {
    await t?.close();
  });

  it('lists HIGH first even when it is older than the 200 most recent insights', async () => {
    await resetDatabase(t.prisma);
    const admin = await signedIn(t, Role.ADMIN);
    const run = await t.prisma.builderRun.create({
      data: {
        trigger: 'CLI',
        model: 'claude-haiku-5-5',
        status: 'SUCCEEDED',
        finishedAt: new Date(),
      },
    });
    const insight = (title: string, priority: 'HIGH' | 'LOW', createdAt: Date) => ({
      runId: run.id,
      title,
      category: 'QUALITY' as const,
      priority,
      area: 'Teste de ordenação',
      description: 'd',
      rationale: 'r',
      suggestion: 's',
      files: [],
      createdAt,
    });
    await t.prisma.builderInsight.create({
      data: insight('Antigo e importante', 'HIGH', new Date(2020, 0, 1)),
    });
    await t.prisma.builderInsight.createMany({
      data: Array.from({ length: 205 }, (_, i) =>
        insight(`Recente ${i}`, 'LOW', new Date(2026, 0, 1, 0, i)),
      ),
    });
    const list = (await admin.http.get('/api/v1/builder/insights').expect(200)).body;
    expect(list).toHaveLength(200);
    expect(list[0]).toMatchObject({ title: 'Antigo e importante', priority: 'HIGH' });
    // Without a key the builder explains why it cannot run.
    const config = (await admin.http.get('/api/v1/builder/config').expect(200)).body;
    expect(config).toMatchObject({ available: false });
    expect((await admin.http.post('/api/v1/builder/runs').expect(503)).body.type).toBe(
      '/problems/builder-unavailable',
    );
  });
});
