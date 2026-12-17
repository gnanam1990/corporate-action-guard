import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ACTION_TYPES, ASSET_ID, buildFacts, type AskFacts } from './facts';
import { streamCompletion } from './live';
import {
  classifyIntent,
  extractProgram,
  modelInput,
  parseQuestion,
  replayProgram,
  systemPrompt,
  validateProgram,
  type Intent,
} from './program';

/**
 * POST /api/ask — "Can I act on this xStock today?"
 *
 * Streams server-sent events:
 *   facts  { facts, digest, mode }   every figure the answer may show, from the API
 *   delta  { text }                  pieces of the OpenUI Lang program as they arrive
 *   done   { mode, intent, program, fallback?, errors? }   the validated program to render
 *
 * Live mode asks the model to pick and order panels. Replay mode (no model key) streams the
 * code-built program. A provider failure or an invalid program falls back to the code-built
 * program, labelled. Nothing here signs, trades, approves or writes: the only preflight the
 * facts can reach is the read-only dry run.
 */

export type AskMode = 'live' | 'replay';
export type AskFallback = 'provider_unavailable' | 'invalid_output';

export interface AskConfig {
  readonly mode: AskMode;
  readonly apiKey: string | undefined;
  readonly modelName: string | undefined;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  /** Pause between replay lines, so the code-built screen streams in like a live one. */
  readonly delayMs: number;
}

const DEFAULT_MODEL_BASE_URL = 'https://api.thesys.dev/v1';
const MAX_BODY_BYTES = 4_096;
const MAX_QUESTION_CHARS = 500;
/** Key ids and secrets as the API issues them: no spaces, no control characters. */
const INTEGRATOR_KEY = /^[A-Za-z0-9_.-]{8,200}$/;

const numberOr = (raw: string | undefined, fallback: number, max: number) => {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(n) && n >= 0
    ? Math.min(n, max)
    : fallback;
};

/** The model key travels only over HTTPS, or plain HTTP to this machine. */
function sendsKeySafely(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

/** Live mode only when it is asked for, a key and a model are configured, and the URL is safe. */
export function readAskConfig(env: Readonly<Record<string, string | undefined>>): AskConfig {
  const apiKey = env['THESYS_API_KEY']?.trim() || undefined;
  const modelName = env['MODEL_NAME']?.trim() || undefined;
  const baseUrl = env['MODEL_BASE_URL']?.trim() || DEFAULT_MODEL_BASE_URL;
  const live =
    env['ASK_MODE'] === 'live' &&
    apiKey !== undefined &&
    modelName !== undefined &&
    sendsKeySafely(baseUrl);
  return {
    mode: live ? 'live' : 'replay',
    apiKey,
    modelName,
    baseUrl,
    timeoutMs: numberOr(env['ASK_MODEL_TIMEOUT_MS'], 20_000, 60_000),
    delayMs: numberOr(env['ASK_DELAY_MS'], 60, 1_000),
  };
}

/** A sliding-window limiter for this process: the ask route can spend model tokens. */
export function createRateLimiter(max: number, windowMs: number, now: () => number = Date.now) {
  let hits: number[] = [];
  return (): boolean => {
    const t = now();
    hits = hits.filter((h) => t - h < windowMs);
    if (hits.length >= max) return false;
    hits = [...hits, t];
    return true;
  };
}

export interface AskDeps {
  readonly apiBaseUrl: string;
  readonly apiFetch: typeof fetch;
  readonly modelFetch: typeof fetch;
  /** The protected target from the verified deployment artifact. */
  readonly target: string | undefined;
  readonly config: AskConfig;
  readonly allow: () => boolean;
}

const AskBody = z
  .object({
    question: z.string().trim().min(1).max(MAX_QUESTION_CHARS),
    assetId: z.string().regex(ASSET_ID).optional(),
    actionType: z.enum(ACTION_TYPES).optional(),
  })
  .strict();

const problem = (status: number, title: string) =>
  new Response(JSON.stringify({ title, status }), {
    status,
    headers: { 'content-type': 'application/problem+json', 'cache-control': 'no-store' },
  });

/** Same-origin only: a page on another site must not spend this console's model budget. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (origin === null) return request.headers.get('sec-fetch-site') !== 'cross-site';
  try {
    const host = new URL(origin).host;
    return origin === new URL(request.url).origin || host === request.headers.get('host');
  } catch {
    return false;
  }
}

const TOO_LARGE = Symbol('too large');

/**
 * Reads at most MAX_BODY_BYTES. A declared length over the cap is refused before any byte is
 * read, and an undeclared body is cancelled as soon as it passes the cap, so a large POST is
 * never buffered into memory.
 */
async function readBody(request: Request): Promise<unknown> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return TOO_LARGE;
  if (request.body === null) return undefined;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return TOO_LARGE;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return undefined;
  }
}

const digestOf = (facts: AskFacts) =>
  createHash('sha256').update(JSON.stringify(facts)).digest('hex');

interface Done {
  readonly mode: AskMode;
  readonly intent: Intent;
  readonly program: string;
  readonly fallback?: AskFallback;
  readonly errors?: readonly string[];
}

const sse = (event: string, data: unknown) =>
  new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function handleAsk(request: Request, deps: AskDeps): Promise<Response> {
  if (!sameOrigin(request)) return problem(403, 'Cross-site requests are refused.');
  if (!(request.headers.get('content-type') ?? '').startsWith('application/json')) {
    return problem(415, 'Send the question as JSON.');
  }

  const rawKey = request.headers.get('x-api-key')?.trim();
  if (rawKey !== undefined && rawKey !== '' && !INTEGRATOR_KEY.test(rawKey)) {
    return problem(400, 'The integrator key is malformed.');
  }
  const integratorKey = rawKey === undefined || rawKey === '' ? undefined : rawKey;

  const input = await readBody(request);
  if (input === TOO_LARGE) return problem(413, 'The request body is too large.');
  const parsed = AskBody.safeParse(input);
  if (!parsed.success) return problem(400, 'Ask one question of at most 500 characters.');
  if (!deps.allow()) return problem(429, 'Too many questions. Wait a minute and ask again.');

  const { question } = parsed.data;
  const read = parseQuestion(question);
  const intent = classifyIntent(question);
  let facts: AskFacts;
  try {
    facts = await buildFacts(
      { baseUrl: deps.apiBaseUrl, fetch: deps.apiFetch },
      {
        assetId: parsed.data.assetId,
        symbol: parsed.data.assetId === undefined ? read.symbol : undefined,
        actionType: parsed.data.actionType ?? read.actionType,
        target: deps.target,
        integratorKey,
      },
    );
  } catch {
    return problem(503, 'The guard API could not be read, so no answer is shown. Try again.');
  }

  const mode = deps.config.mode;
  const digest = digestOf(facts);
  const upstream = new AbortController();
  request.signal?.addEventListener('abort', () => upstream.abort());

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (!upstream.signal.aborted) controller.enqueue(sse(event, data));
      };
      const emit = (text: string) => send('delta', { text });
      send('facts', { facts, digest, mode });
      const done =
        mode === 'live'
          ? await streamLive(deps, question, intent, facts, upstream.signal)
          : await streamReplay(deps, intent, facts, upstream.signal, emit);
      send('done', done);
      controller.close();
    },
    cancel() {
      upstream.abort();
    },
  });

  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      'x-mode': mode,
      'x-facts-digest': digest,
      'x-content-type-options': 'nosniff',
    },
  });
}

async function streamReplay(
  deps: AskDeps,
  intent: Intent,
  facts: AskFacts,
  signal: AbortSignal,
  emit: (text: string) => void,
): Promise<Done> {
  const program = replayProgram(intent, facts);
  for (const text of program.split(/(?<=\n)/)) {
    if (signal.aborted) break;
    emit(text);
    if (deps.config.delayMs > 0) await sleep(deps.config.delayMs);
  }
  return { mode: 'replay', intent, program };
}

/** Collects the model's program, validates it against the facts, and only then sends it. */
async function streamLive(
  deps: AskDeps,
  question: string,
  intent: Intent,
  facts: AskFacts,
  signal: AbortSignal,
): Promise<Done> {
  const fallback = replayProgram(intent, facts);
  const { config } = deps;
  let text = '';
  try {
    const live = streamCompletion(
      {
        baseUrl: config.baseUrl,
        model: config.modelName ?? '',
        apiKey: config.apiKey ?? '',
        timeoutMs: config.timeoutMs,
        fetch: deps.modelFetch,
        signal,
      },
      systemPrompt(),
      modelInput(question, intent, facts),
    );
    for await (const piece of live) {
      if (signal.aborted) break;
      // Model text stays on the server until the whole program has been validated.
      text += piece;
    }
  } catch {
    // The reason stays generic: provider error bodies are not shown to the operator.
    return { mode: 'replay', intent, program: fallback, fallback: 'provider_unavailable' };
  }
  const program = extractProgram(text);
  const check = validateProgram(program, facts, intent);
  return check.ok
    ? { mode: 'live', intent, program }
    : {
        mode: 'replay',
        intent,
        program: fallback,
        fallback: 'invalid_output',
        errors: [...check.errors],
      };
}
