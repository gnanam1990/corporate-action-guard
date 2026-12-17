import { describe, expect, it } from 'vitest';
import { createRateLimiter, handleAsk, readAskConfig, type AskDeps } from '../src/lib/ask/handler';
import { ASSET, INCIDENT, TARGET, blockResult } from './ask-fixtures';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const INTEGRATOR_KEY = 'cag_integ001_0123456789abcdef0123456789abcdef';
const THESYS_KEY = 'test-model-key-not-real';

const apiFetch = (async (input: string | URL) => {
  const url = String(input).replace('http://api.test', '');
  if (url.startsWith('/v1/assets/AAPLx')) return json(ASSET);
  if (url.startsWith('/v1/assets?search=AAPLx')) return json({ items: [ASSET] });
  if (url.startsWith('/v1/incidents')) return json({ items: [INCIDENT], servedAt: 'x' });
  if (url.startsWith('/v1/system/source-health')) return json({ sources: [], servedAt: 'x' });
  if (url.startsWith('/v1/preflight/dry-run')) return json(blockResult);
  return json({}, 404);
}) as typeof fetch;

/** A fake OpenAI-compatible provider that streams the given text and records what it got. */
function provider(text: string | null) {
  const seen: { body: string; auth: string | null }[] = [];
  const fetchImpl = (async (_input: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({ body: String(init?.body), auth: headers.get('authorization') });
    if (text === null) return new Response('down', { status: 503 });
    const chunks = text
      .split(/(?<=\n)/)
      .map((piece) => `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`);
    return new Response([...chunks, 'data: [DONE]\n\n'].join(''), { status: 200 });
  }) as typeof fetch;
  return { fetch: fetchImpl, seen };
}

const deps = (over: Partial<AskDeps> = {}): AskDeps => ({
  apiBaseUrl: 'http://api.test',
  apiFetch,
  modelFetch: provider(null).fetch,
  target: TARGET,
  config: readAskConfig({}),
  allow: () => true,
  ...over,
});

const ask = (body: unknown, headers: Record<string, string> = {}) =>
  new Request('http://console.test/api/ask', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://console.test', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

type Event = { event: string; data: Record<string, unknown> };

async function events(res: Response): Promise<Event[]> {
  const text = await res.text();
  return text
    .split('\n\n')
    .filter((block) => block.trim() !== '')
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? 'message';
      const data = block
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .join('\n');
      return { event, data: JSON.parse(data) as Record<string, unknown> };
    });
}

const LIVE = readAskConfig({
  ASK_MODE: 'live',
  THESYS_API_KEY: THESYS_KEY,
  MODEL_NAME: 'test-model',
  ASK_DELAY_MS: '0',
});

describe('POST /api/ask in replay mode (no model key)', () => {
  it('streams facts, the code-built program and done, labelled replay', async () => {
    const res = await handleAsk(
      ask({ question: 'Can I deposit 10 AAPLx today?' }, { 'x-api-key': INTEGRATOR_KEY }),
      deps(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(res.headers.get('x-mode')).toBe('replay');
    expect(res.headers.get('x-facts-digest')).toMatch(/^[0-9a-f]{64}$/);
    const list = await events(res);
    expect(list[0]?.event).toBe('facts');
    expect(list.at(-1)?.event).toBe('done');
    const done = list.at(-1)!.data;
    expect(done['mode']).toBe('replay');
    expect(done['intent']).toBe('act');
    expect(String(done['program'])).toContain('PreflightVerdict("check-AAPLx-deposit")');
  });

  it('never sends the integrator key to the browser', async () => {
    const res = await handleAsk(
      ask({ question: 'Can I deposit AAPLx?' }, { 'x-api-key': INTEGRATOR_KEY }),
      deps(),
    );
    expect(await res.text()).not.toContain(INTEGRATOR_KEY);
  });

  it('uses the asset id of the page it is opened from', async () => {
    const res = await handleAsk(
      ask({ question: 'When is the next split?', assetId: 'AAPLx' }),
      deps(),
    );
    const done = (await events(res)).at(-1)!.data;
    expect(done['intent']).toBe('schedule');
    expect(String(done['program'])).toContain('ActivationWindow("AAPLx")');
  });
});

describe('POST /api/ask in live mode', () => {
  it('uses a valid model program and labels it live', async () => {
    const model = provider(
      'root = Answer("Open incidents", [a, b])\na = IncidentList(["' +
        INCIDENT.incidentId +
        '"], @OpenIncidents("AAPLx"))\nb = AssetState("AAPLx")\n',
    );
    const res = await handleAsk(
      ask({ question: 'Any open incidents on AAPLx?' }),
      deps({ config: LIVE, modelFetch: model.fetch }),
    );
    expect(res.headers.get('x-mode')).toBe('live');
    const done = (await events(res)).at(-1)!.data;
    expect(done['mode']).toBe('live');
    expect(String(done['program'])).toContain('IncidentList');
  });

  it('gives the model no key, address or figure, and fences the question', async () => {
    const model = provider('root = Answer("Asset state", [a])\na = AssetState("AAPLx")\n');
    await handleAsk(
      ask({ question: 'Can I deposit AAPLx?' }, { 'x-api-key': INTEGRATOR_KEY }),
      deps({ config: LIVE, modelFetch: model.fetch }),
    );
    const body = model.seen[0]!.body;
    expect(model.seen[0]!.auth).toBe(`Bearer ${THESYS_KEY}`);
    expect(body).not.toContain(INTEGRATOR_KEY);
    expect(body).not.toContain(ASSET.tokenAddress);
    expect(body).not.toContain(TARGET);
    expect(body).toContain('<untrusted>');
  });

  it('falls back to the code-built program when the model output is invalid', async () => {
    const model = provider('root = Answer("You can deposit", [a])\na = BuyButton("AAPLx")\n');
    const res = await handleAsk(
      ask({ question: 'Can I deposit AAPLx?' }),
      deps({ config: LIVE, modelFetch: model.fetch }),
    );
    const done = (await events(res)).at(-1)!.data;
    expect(done['mode']).toBe('replay');
    expect(done['fallback']).toBe('invalid_output');
    expect(String(done['program'])).toContain('PreflightVerdict');
  });

  it('sends no unvalidated model text to the browser (PR review)', async () => {
    const model = provider('root = Answer("You can deposit", [a])\na = BuyButton("AAPLx")\n');
    const res = await handleAsk(
      ask({ question: 'Can I deposit AAPLx?' }),
      deps({ config: LIVE, modelFetch: model.fetch }),
    );
    const list = await events(res);
    expect(list.some((e) => e.event === 'delta')).toBe(false);
    expect(JSON.stringify(list)).not.toContain('BuyButton');
  });

  it('refuses a cleartext model URL for a remote host (PR review)', () => {
    const live = { ASK_MODE: 'live', THESYS_API_KEY: 'k', MODEL_NAME: 'm' };
    expect(readAskConfig({ ...live, MODEL_BASE_URL: 'http://models.example/v1' }).mode).toBe(
      'replay',
    );
    expect(readAskConfig({ ...live, MODEL_BASE_URL: 'http://localhost:8080/v1' }).mode).toBe(
      'live',
    );
    expect(readAskConfig({ ...live, MODEL_BASE_URL: 'https://models.example/v1' }).mode).toBe(
      'live',
    );
  });

  it('falls back to the code-built program when the provider is down', async () => {
    const res = await handleAsk(
      ask({ question: 'Can I deposit AAPLx?' }),
      deps({ config: LIVE, modelFetch: provider(null).fetch }),
    );
    const done = (await events(res)).at(-1)!.data;
    expect(done['mode']).toBe('replay');
    expect(done['fallback']).toBe('provider_unavailable');
  });

  it('stays in replay mode when live is asked for but no key is configured', () => {
    expect(readAskConfig({ ASK_MODE: 'live' }).mode).toBe('replay');
    expect(readAskConfig({ ASK_MODE: 'live', THESYS_API_KEY: 'k' }).mode).toBe('replay');
    expect(LIVE.mode).toBe('live');
  });
});

describe('POST /api/ask refuses what it should', () => {
  it('refuses a cross-site request', async () => {
    const res = await handleAsk(
      ask({ question: 'Can I deposit AAPLx?' }, { origin: 'https://evil.example' }),
      deps(),
    );
    expect(res.status).toBe(403);
  });

  it('refuses an empty, oversize or malformed question', async () => {
    expect((await handleAsk(ask({ question: '' }), deps())).status).toBe(400);
    expect((await handleAsk(ask({ question: 'x'.repeat(501) }), deps())).status).toBe(400);
    expect((await handleAsk(ask('not json'), deps())).status).toBe(400);
    expect((await handleAsk(ask({ question: 'ok', assetId: '../x' }), deps())).status).toBe(400);
    expect((await handleAsk(ask({ question: 'ok', extra: 1 }), deps())).status).toBe(400);
  });

  it('refuses a large body from its declared length, before reading it', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 1_000) controller.close();
        else controller.enqueue(new Uint8Array(1_024).fill(32));
      },
    });
    const declared = new Request('http://console.test/api/ask', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://console.test',
        'content-length': '999999999',
      },
      body,
      duplex: 'half',
    } as RequestInit);
    expect((await handleAsk(declared, deps())).status).toBe(413);
    expect(pulled).toBeLessThanOrEqual(1);
  });

  it('stops reading an undeclared body once it passes the cap', async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        if (pulled > 1_000) controller.close();
        else controller.enqueue(new Uint8Array(1_024).fill(32));
      },
    });
    const streamed = new Request('http://console.test/api/ask', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://console.test' },
      body,
      duplex: 'half',
    } as RequestInit);
    expect((await handleAsk(streamed, deps())).status).toBe(413);
    expect(pulled).toBeLessThan(20);
  });

  it('refuses a malformed integrator key without echoing it', async () => {
    const res = await handleAsk(
      ask({ question: 'ok' }, { 'x-api-key': 'bad key with spaces' }),
      deps(),
    );
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain('bad key');
  });

  it('says the API is unavailable instead of showing an empty or unknown answer (PR review)', async () => {
    const down = async () => new Response('', { status: 503 });
    const res = await handleAsk(
      ask({ question: 'Any open incidents on AAPLx?' }),
      deps({ apiFetch: down }),
    );
    expect(res.status).toBe(503);
  });

  it('rate limits', async () => {
    const res = await handleAsk(ask({ question: 'ok' }), deps({ allow: () => false }));
    expect(res.status).toBe(429);
  });

  it('the rate limiter allows a fixed number per window', () => {
    let now = 0;
    const allow = createRateLimiter(2, 60_000, () => now);
    expect([allow(), allow(), allow()]).toEqual([true, true, false]);
    now = 60_001;
    expect(allow()).toBe(true);
  });
});
