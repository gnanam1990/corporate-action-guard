import { describe, expect, it } from 'vitest';
import {
  DRY_RUN_PARTY,
  assetState,
  buildFacts,
  isDryRunResult,
  preflightCheck,
  sourceComparison,
  type FactsClient,
} from '../src/lib/ask/facts';
import { ASSET, INCIDENT, TARGET, allowResult, blockResult } from './ask-fixtures';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fake API that records every call. */
function fakeApi(routes: Record<string, () => Response>): { client: FactsClient; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input).replace('http://api.test', '');
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    calls.push({
      url,
      method: init?.method ?? 'GET',
      headers,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const key = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    return key === undefined ? new Response('{}', { status: 404 }) : routes[key]!();
  }) as typeof fetch;
  return { client: { baseUrl: 'http://api.test', fetch: fetchImpl }, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const evidenceRoutes = (dryRun: () => Response = () => json(blockResult)) => ({
  '/v1/assets/AAPLx': () => json({ ...ASSET, servedAt: 'x' }),
  '/v1/assets?search=AAPLx': () => json({ items: [ASSET], nextCursor: null, servedAt: 'x' }),
  '/v1/incidents': () => json({ items: [INCIDENT], servedAt: 'x' }),
  '/v1/system/source-health': () => json({ sources: [], servedAt: 'x' }),
  '/v1/preflight/dry-run': dryRun,
});

describe('the Query tools', () => {
  it('asset_state returns the asset exactly as the API serves it', async () => {
    const { client } = fakeApi(evidenceRoutes());
    const asset = await assetState(client, 'AAPLx');
    expect(asset?.multiplierNonce).toBe(ASSET.multiplierNonce);
    expect(asset?.scheduledActivation).toBe(ASSET.scheduledActivation);
    expect(asset?.lifecycleState).toBe(ASSET.lifecycleState);
  });

  it('asset_state never puts an unsafe id into a URL', async () => {
    const { client, calls } = fakeApi(evidenceRoutes());
    expect(await assetState(client, '../preflight')).toBeNull();
    expect(await assetState(client, '..')).toBeNull();
    expect(await assetState(client, '.')).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('source_comparison returns the stored comparison fields unchanged', () => {
    const comparison = sourceComparison(ASSET);
    expect(comparison.agreement).toBe('MISMATCH');
    expect(comparison.fields).toEqual(ASSET.comparisonFields);
  });

  it('preflight_check calls only the read-only dry run, with the operator key', async () => {
    const { client, calls } = fakeApi(evidenceRoutes());
    const result = await preflightCheck(client, {
      asset: ASSET,
      actionType: 'DEPOSIT',
      target: TARGET,
      integratorKey: 'cag_integ001_0123456789abcdef0123456789abcdef',
    });
    expect(result.status).toBe('EVALUATED');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('/v1/preflight/dry-run');
    expect(calls[0]?.method).toBe('POST');
    expect(calls[0]?.headers['x-api-key']).toBe('cag_integ001_0123456789abcdef0123456789abcdef');
    expect(calls[0]?.headers['idempotency-key']).toBeUndefined();
    // Every field of the operation comes from the asset and the deployment, not the question.
    expect(calls[0]?.body).toMatchObject({
      assetId: 'AAPLx',
      asset: ASSET.tokenAddress,
      wrapper: ASSET.wrapperAddress,
      expectedMultiplierNonce: ASSET.multiplierNonce,
      target: TARGET,
      caller: DRY_RUN_PARTY,
      recipient: DRY_RUN_PARTY,
    });
  });

  it('preflight_check reports NOT_RUN without a key, and makes no call', async () => {
    const { client, calls } = fakeApi(evidenceRoutes());
    const result = await preflightCheck(client, {
      asset: ASSET,
      actionType: 'DEPOSIT',
      target: TARGET,
      integratorKey: undefined,
    });
    expect(result).toMatchObject({ status: 'NOT_RUN', reason: 'NO_KEY' });
    expect(calls).toHaveLength(0);
  });

  it('preflight_check reports a rejected key and an unavailable API honestly', async () => {
    const rejected = fakeApi(evidenceRoutes(() => json({}, 401)));
    const down = fakeApi(evidenceRoutes(() => json({}, 503)));
    const input = {
      asset: ASSET,
      actionType: 'DEPOSIT' as const,
      target: TARGET,
      integratorKey: 'k',
    };
    expect(await preflightCheck(rejected.client, input)).toMatchObject({ reason: 'KEY_REJECTED' });
    expect(await preflightCheck(down.client, input)).toMatchObject({ reason: 'API_UNAVAILABLE' });
  });

  it('refuses a dry-run response that carries a receipt or a signature', async () => {
    expect(isDryRunResult(allowResult)).toBe(true);
    expect(isDryRunResult({ ...allowResult, receipt: {} })).toBe(false);
    expect(isDryRunResult({ ...allowResult, extra: { signature: '0x00' } })).toBe(false);
    expect(isDryRunResult({ ...allowResult, receiptIssued: true })).toBe(false);
    expect(isDryRunResult({ ...allowResult, reasonCodes: ['SOURCE_MISMATCH'] })).toBe(false);
    const smuggled = fakeApi(evidenceRoutes(() => json({ ...allowResult, receipt: {} })));
    const result = await preflightCheck(smuggled.client, {
      asset: ASSET,
      actionType: 'DEPOSIT',
      target: TARGET,
      integratorKey: 'k',
    });
    expect(result.status).toBe('NOT_RUN');
  });
});

describe('building the facts for a question', () => {
  it('resolves a typed symbol by exact match and gathers every tool', async () => {
    const { client, calls } = fakeApi(evidenceRoutes());
    const facts = await buildFacts(client, {
      assetId: undefined,
      symbol: 'AAPLx',
      actionType: 'DEPOSIT',
      target: TARGET,
      integratorKey: 'k',
    });
    expect(facts.asset?.assetId).toBe('AAPLx');
    expect(facts.check?.status).toBe('EVALUATED');
    expect(facts.incidents).toEqual([INCIDENT]);
    expect(facts.health?.id).toBe('health');
    expect(facts.testnetFixture).toBe(true);
    // Never the signing preflight, never a write.
    expect(calls.some((c) => c.url === '/v1/preflight')).toBe(false);
    expect(calls.filter((c) => c.method !== 'GET').map((c) => c.url)).toEqual([
      '/v1/preflight/dry-run',
    ]);
  });

  it('reports an unresolved symbol instead of picking a near match', async () => {
    const { client } = fakeApi({
      ...evidenceRoutes(),
      '/v1/assets?search=AAPL': () =>
        json({ items: [{ ...ASSET, assetId: 'AAPLxx', symbol: 'AAPLxx' }], servedAt: 'x' }),
    });
    const facts = await buildFacts(client, {
      assetId: undefined,
      symbol: 'AAPL',
      actionType: 'DEPOSIT',
      target: TARGET,
      integratorKey: undefined,
    });
    expect(facts.asset).toBeNull();
    expect(facts.check).toBeNull();
    expect(facts.unresolved).toBe('AAPL');
  });
});
