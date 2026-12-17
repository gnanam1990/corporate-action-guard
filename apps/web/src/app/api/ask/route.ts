import { resolveApiBaseUrl } from '@/lib/api';
import { createRateLimiter, handleAsk, readAskConfig } from '@/lib/ask/handler';
import { readDeployment } from '@/lib/deployment';

/**
 * POST /api/ask — the OpenUI ask screen's only server route.
 *
 * It reads evidence from the API over HTTP and calls only the read-only preflight dry run.
 * The model key (THESYS_API_KEY) is read here, on the server, and never reaches the browser.
 * See lib/ask/handler.ts for the contract.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Per process: at most this many questions a minute, so a loop cannot spend the model budget. */
const ASKS_PER_MINUTE = 30;
const allow = createRateLimiter(ASKS_PER_MINUTE, 60_000);

export async function POST(request: Request): Promise<Response> {
  return handleAsk(request, {
    apiBaseUrl: resolveApiBaseUrl(process.env),
    apiFetch: fetch,
    modelFetch: fetch,
    target: readDeployment()?.protectedVault,
    config: readAskConfig(process.env),
    allow,
  });
}
