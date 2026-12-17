import type { Asset, Incident, SourceHealthEntry } from '../api';

/**
 * The Query tools behind the ask screen.
 *
 * Each one is a thin HTTP call into the existing API and returns plain JSON with ids. None
 * of them computes a fact: the API's projections, reconciler and preflight rule already
 * did. This module imports no workspace package (the console may not, and the ask path must
 * never reach `@cag/domain` or `@cag/explainer`), and the only preflight it can reach is the
 * read-only `POST /v1/preflight/dry-run`, which cannot sign or write.
 */

export const ACTION_TYPES = ['DEPOSIT', 'WITHDRAW', 'TRANSFER', 'REDEEM'] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/** Asset ids as the API accepts them. Anything else never reaches a URL. */
/** Letters, digits, dot, dash, underscore; never only dots, so it cannot walk up a URL path. */
export const ASSET_ID = /^(?!\.+$)[A-Za-z0-9._-]{1,64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NONCE = /^[0-9]{1,78}$/;

/**
 * Caller and recipient for a dry run. A dry run binds nothing, so it has no real party; the
 * domain rule only refuses the zero address. The screen says plainly that the real
 * preflight binds the integrator's own addresses.
 */
export const DRY_RUN_PARTY = '0x00000000000000000000000000000000000d7e57';
/** One base unit. The amount never changes the decision, only the digest. */
export const DRY_RUN_AMOUNT = '1';

export interface DryRunResult {
  readonly dryRun: true;
  readonly receiptIssued: false;
  readonly decision: 'ALLOW' | 'BLOCK';
  readonly requestId: string;
  readonly evaluatedAt: string;
  readonly actionType: ActionType;
  readonly chainId: number;
  readonly reasonCodes: readonly string[];
  readonly reasonExplanations: readonly { code: string; explanation: string }[];
  readonly evidence: {
    readonly apiEvidenceAgeMs: number | null;
    readonly chainEvidenceAgeMs: number | null;
    readonly evidenceIds: readonly string[];
    readonly blockNumber: string | null;
    readonly blockHash: string | null;
    readonly scheduledActivation: string | null;
  };
  readonly guardWindow: { readonly opensAt: string; readonly closesAt: string } | null;
  readonly operationDigest: string;
}

export type CheckNotRunReason =
  'NO_KEY' | 'KEY_REJECTED' | 'API_UNAVAILABLE' | 'NO_TARGET' | 'INCOMPLETE_ASSET' | 'RATE_LIMITED';

export type CheckFact =
  | {
      readonly id: string;
      readonly actionType: ActionType;
      readonly status: 'EVALUATED';
      readonly result: DryRunResult;
      readonly target: string;
    }
  | {
      readonly id: string;
      readonly actionType: ActionType;
      readonly status: 'NOT_RUN';
      readonly reason: CheckNotRunReason;
    };

export interface HealthFact {
  readonly id: 'health';
  readonly sources: readonly SourceHealthEntry[];
  readonly servedAt: string;
}

/** Every fact the screen may show. The model sees ids and kinds of these, never figures. */
export interface AskFacts {
  readonly asset: Asset | null;
  readonly check: CheckFact | null;
  readonly incidents: readonly Incident[];
  readonly health: HealthFact | null;
  /** Set by code from the chain id: 1952 is the X Layer testnet fixture. */
  readonly testnetFixture: boolean;
  /** Assets that could not be resolved, for an honest "pick an xStock" screen. */
  readonly unresolved: string | null;
}

export interface FactsClient {
  readonly baseUrl: string;
  readonly fetch: typeof fetch;
  readonly timeoutMs?: number;
}

type Got<T> = { ok: true; data: T } | { ok: false; status: number };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

async function call<T>(
  client: FactsClient,
  path: string,
  validate: (raw: unknown) => raw is T,
  init: RequestInit = {},
): Promise<Got<T>> {
  let response: Response;
  try {
    response = await client.fetch(`${client.baseUrl}${path}`, {
      ...init,
      headers: { accept: 'application/json', ...(init.headers ?? {}) },
      cache: 'no-store',
      signal: AbortSignal.timeout(client.timeoutMs ?? 8_000),
    });
  } catch {
    return { ok: false, status: 0 };
  }
  if (!response.ok) return { ok: false, status: response.status };
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return { ok: false, status: 502 };
  }
  return validate(body) ? { ok: true, data: body } : { ok: false, status: 502 };
}

const isAsset = (raw: unknown): raw is Asset =>
  isRecord(raw) &&
  typeof raw['assetId'] === 'string' &&
  typeof raw['symbol'] === 'string' &&
  typeof raw['chainId'] === 'number' &&
  typeof raw['lifecycleState'] === 'string';

const isAssetPage = (raw: unknown): raw is { items: Asset[] } =>
  isRecord(raw) && Array.isArray(raw['items']) && raw['items'].every(isAsset);

const isIncidentPage = (raw: unknown): raw is { items: Incident[] } =>
  isRecord(raw) &&
  Array.isArray(raw['items']) &&
  raw['items'].every(
    (i) => isRecord(i) && typeof i['incidentId'] === 'string' && Array.isArray(i['reasonCodes']),
  );

const isHealth = (raw: unknown): raw is { sources: SourceHealthEntry[]; servedAt: string } =>
  isRecord(raw) && Array.isArray(raw['sources']) && typeof raw['servedAt'] === 'string';

/**
 * The dry-run response, checked here as well as at the API. A response carrying a receipt
 * or a signature, or claiming to have issued one, is refused rather than rendered.
 */
export function isDryRunResult(raw: unknown): raw is DryRunResult {
  if (!isRecord(raw)) return false;
  if ('receipt' in raw || JSON.stringify(raw).includes('"signature"')) return false;
  const reasons = raw['reasonCodes'];
  const evidence = raw['evidence'];
  return (
    raw['dryRun'] === true &&
    raw['receiptIssued'] === false &&
    (raw['decision'] === 'ALLOW' || raw['decision'] === 'BLOCK') &&
    Array.isArray(reasons) &&
    reasons.every((r) => typeof r === 'string') &&
    (raw['decision'] === 'ALLOW') === (reasons.length === 0) &&
    Array.isArray(raw['reasonExplanations']) &&
    isRecord(evidence) &&
    typeof raw['operationDigest'] === 'string' &&
    typeof raw['evaluatedAt'] === 'string'
  );
}

/** The API could not be read, so the ask route answers with an error, not a partial screen. */
export class FactsUnavailable extends Error {
  constructor(readonly what: string) {
    super(`The guard API could not be read (${what}).`);
    this.name = 'FactsUnavailable';
  }
}

// ---------------- the five Query tools ----------------

/** asset_state: the asset projection, exactly as GET /v1/assets/:id serves it. */
export async function assetState(client: FactsClient, assetId: string): Promise<Asset | null> {
  if (!ASSET_ID.test(assetId)) return null;
  const got = await call(client, `/v1/assets/${encodeURIComponent(assetId)}`, isAsset);
  if (got.ok) return got.data;
  if (got.status === 404) return null;
  throw new FactsUnavailable('asset');
}

/** Resolves a symbol a person typed (for example AAPLx) to one asset, by exact match only. */
export async function findAsset(client: FactsClient, symbol: string): Promise<Asset | null> {
  if (!ASSET_ID.test(symbol)) return null;
  const got = await call(
    client,
    `/v1/assets?search=${encodeURIComponent(symbol)}&limit=10`,
    isAssetPage,
  );
  if (!got.ok) throw new FactsUnavailable('asset search');
  const wanted = symbol.toLowerCase();
  return (
    got.data.items.find(
      (a) => a.symbol.toLowerCase() === wanted || a.assetId.toLowerCase() === wanted,
    ) ?? null
  );
}

/** source_comparison: the field by field comparison the reconciler stored on the asset. */
export function sourceComparison(asset: Asset) {
  return {
    assetId: asset.assetId,
    agreement: asset.sourceAgreement,
    fields: asset.comparisonFields ?? [],
    comparedAt: asset.comparedAt,
  };
}

/** open_incidents: incidents with status OPEN, for one asset or for all. */
export async function openIncidents(
  client: FactsClient,
  assetId: string | null,
): Promise<readonly Incident[]> {
  const scope = assetId === null ? '' : `&assetId=${encodeURIComponent(assetId)}`;
  const got = await call(client, `/v1/incidents?status=OPEN&limit=20${scope}`, isIncidentPage);
  // A failed read is not an empty list: the screen must not say no incident is open.
  if (!got.ok) throw new FactsUnavailable('incidents');
  return got.data.items;
}

/** source_health: whether each evidence source is reachable right now. */
export async function sourceHealth(client: FactsClient): Promise<HealthFact | null> {
  const got = await call(client, '/v1/system/source-health', isHealth);
  return got.ok ? { id: 'health', sources: got.data.sources, servedAt: got.data.servedAt } : null;
}

export interface CheckInput {
  readonly asset: Asset;
  readonly actionType: ActionType;
  /** The protected target from the verified deployment artifact, if one exists. */
  readonly target: string | undefined;
  /** The integrator key the operator typed. Forwarded to the API only, never elsewhere. */
  readonly integratorKey: string | undefined;
}

export const checkIdOf = (assetId: string, actionType: ActionType) =>
  `check-${assetId}-${actionType.toLowerCase()}`;

/**
 * preflight_check: the read-only dry run for one action on one asset.
 *
 * Every field of the operation comes from the asset projection and the deployment artifact,
 * never from the question. Without a key, the check is reported as not run rather than
 * guessed.
 */
export async function preflightCheck(client: FactsClient, input: CheckInput): Promise<CheckFact> {
  const { asset, actionType } = input;
  const id = checkIdOf(asset.assetId, actionType);
  const notRun = (reason: CheckNotRunReason): CheckFact => ({
    id,
    actionType,
    status: 'NOT_RUN',
    reason,
  });
  if (input.integratorKey === undefined) return notRun('NO_KEY');
  if (input.target === undefined || !ADDRESS.test(input.target)) return notRun('NO_TARGET');
  if (
    !ADDRESS.test(asset.tokenAddress) ||
    asset.wrapperAddress === null ||
    !ADDRESS.test(asset.wrapperAddress) ||
    asset.multiplierNonce === null ||
    !NONCE.test(asset.multiplierNonce)
  ) {
    return notRun('INCOMPLETE_ASSET');
  }

  const got = await call(client, '/v1/preflight/dry-run', isDryRunResult, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': input.integratorKey },
    body: JSON.stringify({
      chainId: asset.chainId,
      assetId: asset.assetId,
      target: input.target,
      asset: asset.tokenAddress,
      wrapper: asset.wrapperAddress,
      actionType,
      caller: DRY_RUN_PARTY,
      recipient: DRY_RUN_PARTY,
      amount: DRY_RUN_AMOUNT,
      expectedMultiplierNonce: asset.multiplierNonce,
    }),
  });
  if (got.ok)
    return { id, actionType, status: 'EVALUATED', result: got.data, target: input.target };
  if (got.status === 401 || got.status === 403) return notRun('KEY_REJECTED');
  if (got.status === 429) return notRun('RATE_LIMITED');
  return notRun('API_UNAVAILABLE');
}

/** The Query tools by their documented names. */
export const QUERY_TOOLS = {
  asset_state: assetState,
  source_comparison: sourceComparison,
  open_incidents: openIncidents,
  source_health: sourceHealth,
  preflight_check: preflightCheck,
} as const;

export interface BuildFactsInput {
  readonly assetId: string | undefined;
  /** A symbol the question names, used only when no asset id came with the request. */
  readonly symbol: string | undefined;
  readonly actionType: ActionType;
  readonly target: string | undefined;
  readonly integratorKey: string | undefined;
}

/** Runs the Query tools a question needs and gathers their results. */
export async function buildFacts(client: FactsClient, input: BuildFactsInput): Promise<AskFacts> {
  const asset =
    input.assetId !== undefined
      ? await assetState(client, input.assetId)
      : input.symbol !== undefined
        ? await findAsset(client, input.symbol)
        : null;

  const [check, incidents, health] = await Promise.all([
    asset === null
      ? Promise.resolve(null)
      : preflightCheck(client, {
          asset,
          actionType: input.actionType,
          target: input.target,
          integratorKey: input.integratorKey,
        }),
    openIncidents(client, asset?.assetId ?? null),
    sourceHealth(client),
  ]);

  return {
    asset,
    check,
    incidents,
    health,
    testnetFixture: asset?.chainId === 1952,
    unresolved: asset === null ? (input.assetId ?? input.symbol ?? null) : null,
  };
}
