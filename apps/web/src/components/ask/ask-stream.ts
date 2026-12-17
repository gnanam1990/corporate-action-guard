import type { AskFacts } from '../../lib/ask/facts';

/**
 * Reads POST /api/ask: server-sent events over a POST, so EventSource cannot be used. The
 * integrator key, when given, travels in a header to this same-origin route only.
 */

export type AskMode = 'live' | 'replay';

export type AskEvent =
  | { event: 'facts'; data: { facts: AskFacts; digest: string; mode: AskMode } }
  | { event: 'delta'; data: { text: string } }
  | {
      event: 'done';
      data: {
        mode: AskMode;
        intent: string;
        program: string;
        fallback?: 'provider_unavailable' | 'invalid_output';
        errors?: string[];
      };
    };

export class AskError extends Error {
  constructor(readonly status: number) {
    super(`ask failed with ${status}`);
  }
}

function parseBlock(block: string): AskEvent | null {
  let event = 'message';
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  if (data.length === 0 || !['facts', 'delta', 'done'].includes(event)) return null;
  return { event, data: JSON.parse(data.join('\n')) } as AskEvent;
}

export interface AskRequest {
  readonly question: string;
  readonly assetId?: string | undefined;
  readonly integratorKey?: string | undefined;
}

export async function askStream(
  req: AskRequest,
  onEvent: (e: AskEvent) => void,
  signal: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (req.integratorKey) headers['x-api-key'] = req.integratorKey;
  const res = await fetch('/api/ask', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      question: req.question,
      ...(req.assetId === undefined ? {} : { assetId: req.assetId }),
    }),
    cache: 'no-store',
    signal,
  });
  if (!res.ok || !res.body) throw new AskError(res.status);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, '\n');
    const blocks = buffer.split('\n\n');
    buffer = done ? '' : (blocks.pop() ?? '');
    for (const block of blocks) {
      const ev = parseBlock(block);
      if (ev) onEvent(ev);
    }
    if (done) return;
  }
}
