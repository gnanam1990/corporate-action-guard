import { summarizeCanonicality, type CanonicalityCheck, type SourceComparison } from '@cag/domain';
import { ReceiptSigner } from '@cag/receipts';
import { describe, expect, it } from 'vitest';
import {
  runPreflight,
  runPreflightDryRun,
  type EvidenceBundle,
  type PreflightPolicy,
} from '../src/preflight-service.js';
import { preflightDryRunResponseSchema, type PreflightRequest } from '../src/schemas.js';

/**
 * The read-only dry run.
 *
 * It must reach exactly the same decision as the real preflight, and it must never sign,
 * never return a receipt, and never need a signer at all. The OpenUI ask screen in the web
 * console uses this and only this.
 */

const KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const ADAPTER = '0x1111111111111111111111111111111111111111';
const NOW = 1_788_000_000_000;

const request = (over: Partial<PreflightRequest> = {}): PreflightRequest => ({
  chainId: 1952,
  assetId: 'AAPLx',
  target: '0x3333333333333333333333333333333333333333',
  asset: '0x9d275685dc284c8eb1c79f6aba7a63dc75ec890a',
  wrapper: '0x943bf64d566c32a2bcd41ac92fb63c111cc9de8f',
  actionType: 'DEPOSIT',
  caller: '0x2222222222222222222222222222222222222222',
  recipient: '0x4444444444444444444444444444444444444444',
  amount: '1000000000000000000',
  expectedMultiplierNonce: '5',
  ...over,
});

const allPass: CanonicalityCheck[] = [
  { name: 'TOKEN_MATCHES_REGISTRY', outcome: 'PASS', detail: 'ok' },
  { name: 'WRAPPER_MATCHES_REGISTRY', outcome: 'PASS', detail: 'ok' },
  { name: 'TOKEN_HAS_BYTECODE', outcome: 'PASS', detail: 'ok' },
  { name: 'WRAPPER_HAS_BYTECODE', outcome: 'PASS', detail: 'ok' },
  { name: 'WRAPPER_ASSET_RELATION', outcome: 'PASS', detail: 'ok' },
  { name: 'WRAPPER_VERSION_CURRENT', outcome: 'PASS', detail: 'ok' },
];

const matching: SourceComparison = {
  agreement: 'MATCH',
  fields: [
    {
      field: 'multiplier',
      agreement: 'MATCH',
      apiValue: '1.0',
      chainValue: '1.0',
      requiredForAgreement: true,
    },
  ],
};

const evidence = (over: Partial<EvidenceBundle> = {}): EvidenceBundle => ({
  assetKnown: true,
  chainId: 1952,
  registryTokenAddress: '0x9d275685dc284c8eb1c79f6aba7a63dc75ec890a',
  registryWrapperAddress: '0x943bf64d566c32a2bcd41ac92fb63c111cc9de8f',
  registryWrapperIsCurrent: true,
  observedWrapperAsset: '0x9d275685dc284c8eb1c79f6aba7a63dc75ec890a',
  canonicality: summarizeCanonicality(allPass),
  sourceComparison: matching,
  onChainMultiplierNonce: 5n,
  apiObservedAtMs: NOW - 5_000,
  chainObservedAtMs: NOW - 3_000,
  manualReviewOpen: false,
  evidenceIds: ['evt-api-1', 'evt-chain-1'],
  blockNumber: 69_686_711n,
  blockHash: `0x${'ab'.repeat(32)}`,
  ...over,
});

const policy: PreflightPolicy = {
  supportedChainIds: [1952],
  supportedTargets: ['0x3333333333333333333333333333333333333333'],
  supportedActionTypes: ['DEPOSIT', 'WITHDRAW'],
  guardBeforeMs: 900_000,
  guardAfterMs: 900_000,
  apiMaxAgeMs: 300_000,
  chainMaxAgeMs: 120_000,
  receiptLifetimeMs: 300_000,
  verifyingContract: ADAPTER,
};

const dryDeps = { policy, nowMs: NOW, requestId: 'req-dry-1' };
const realDeps = {
  signer: new ReceiptSigner(() => KEY, 1952, ADAPTER),
  policy,
  nowMs: NOW,
  requestId: 'req-real-1',
  receiptId: `0x${'11'.repeat(32)}`,
};

describe('preflight dry run', () => {
  it('reaches ALLOW without a signer and returns no receipt', () => {
    const response = runPreflightDryRun(request(), evidence(), dryDeps);
    expect(response.decision).toBe('ALLOW');
    expect(response.dryRun).toBe(true);
    expect(response.receiptIssued).toBe(false);
    expect('receipt' in response).toBe(false);
    expect(JSON.stringify(response)).not.toContain('signature');
  });

  it('conforms to the published dry-run schema for ALLOW and BLOCK', () => {
    const allow = runPreflightDryRun(request(), evidence(), dryDeps);
    const block = runPreflightDryRun(request(), evidence({ manualReviewOpen: true }), dryDeps);
    expect(preflightDryRunResponseSchema.safeParse(allow).success).toBe(true);
    expect(preflightDryRunResponseSchema.safeParse(block).success).toBe(true);
  });

  it('the dry-run schema rejects any receipt or signature', () => {
    const allow = runPreflightDryRun(request(), evidence(), dryDeps);
    const smuggled = { ...allow, receipt: { signature: `0x${'00'.repeat(65)}` } };
    expect(preflightDryRunResponseSchema.safeParse(smuggled).success).toBe(false);
  });

  const cases: Array<[string, Partial<EvidenceBundle>, Partial<PreflightRequest>]> = [
    ['allow', {}, {}],
    ['unknown asset', { assetKnown: false }, {}],
    ['source mismatch', { sourceComparison: { ...matching, agreement: 'MISMATCH' } }, {}],
    ['nonce mismatch', { onChainMultiplierNonce: 6n }, {}],
    ['inside guard window', { scheduledActivationMs: NOW + 60_000 }, {}],
    ['manual review open', { manualReviewOpen: true }, {}],
    ['stale chain evidence', { chainObservedAtMs: NOW - 999_999 }, {}],
    ['unsupported chain', {}, { chainId: 196 }],
    ['unsupported action', {}, { actionType: 'REDEEM' }],
  ];

  for (const [name, evidenceOverride, requestOverride] of cases) {
    it(`reaches the same decision and reasons as the real preflight: ${name}`, async () => {
      const real = await runPreflight(
        request(requestOverride),
        evidence(evidenceOverride),
        realDeps,
      );
      const dry = runPreflightDryRun(request(requestOverride), evidence(evidenceOverride), dryDeps);
      expect(dry.decision).toBe(real.decision);
      expect(dry.reasonCodes).toEqual(real.reasonCodes);
      expect(dry.operationDigest).toBe(real.operationDigest);
    });
  }

  it('every BLOCK reason carries its deterministic explanation', () => {
    const response = runPreflightDryRun(request(), evidence({ manualReviewOpen: true }), dryDeps);
    expect(response.decision).toBe('BLOCK');
    expect(response.reasonExplanations.map((r) => r.code)).toEqual(response.reasonCodes);
    for (const item of response.reasonExplanations) {
      expect(item.explanation.length).toBeGreaterThan(20);
    }
  });

  it('carries the next scheduled activation so a screen never recomputes it', () => {
    const at = NOW + 3_600_000;
    const response = runPreflightDryRun(
      request(),
      evidence({ scheduledActivationMs: at }),
      dryDeps,
    );
    expect(response.evidence.scheduledActivation).toBe(new Date(at).toISOString());
    expect(response.guardWindow).toEqual({
      opensAt: new Date(at - policy.guardBeforeMs).toISOString(),
      closesAt: new Date(at + policy.guardAfterMs).toISOString(),
    });
  });

  it('reports no guard window when nothing is scheduled', () => {
    const response = runPreflightDryRun(request(), evidence(), dryDeps);
    expect(response.evidence.scheduledActivation).toBeNull();
    expect(response.guardWindow).toBeNull();
  });
});
