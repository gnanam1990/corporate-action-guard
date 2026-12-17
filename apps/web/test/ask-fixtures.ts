import type { Asset, Incident } from '../src/lib/api';
import type { AskFacts, CheckFact, DryRunResult } from '../src/lib/ask/facts';

/**
 * Synthetic facts for the ask-screen tests. Chain 1952 is the X Layer testnet fixture; every
 * address and id here is made up and labelled as such.
 */

export const ASSET: Asset = {
  assetId: 'AAPLx',
  symbol: 'AAPLx',
  chainId: 1952,
  tokenAddress: '0x9d275685dc284c8eb1c79f6aba7a63dc75ec890a',
  wrapperAddress: '0x943bf64d566c32a2bcd41ac92fb63c111cc9de8f',
  wrapperIsCurrent: true,
  multiplier: { value: '1003269012539818700', decimals: 18 },
  multiplierNonce: '5',
  scheduledActivation: '2026-12-18T14:30:00.000Z',
  lifecycleState: 'PENDING',
  canonicality: 'PASS',
  apiObservedAt: '2026-12-17T10:00:00.000Z',
  chainObservedAt: '2026-12-17T10:00:02.000Z',
  chainBlockNumber: '69686711',
  chainBlockHash: `0x${'ab'.repeat(32)}`,
  sourceAgreement: 'MISMATCH',
  comparisonFields: [
    {
      field: 'multiplier',
      agreement: 'MATCH',
      apiValue: '1.0032690125',
      chainValue: '1.0032690125',
      requiredForAgreement: true,
    },
    {
      field: 'multiplierNonce',
      agreement: 'MISMATCH',
      apiValue: '6',
      chainValue: '5',
      requiredForAgreement: true,
    },
  ],
  comparedAt: '2026-12-17T10:00:03.000Z',
};

export const INCIDENT: Incident = {
  incidentId: '00000000-0000-4000-8000-000000000901',
  assetId: 'AAPLx',
  severity: 'SAFETY_CRITICAL',
  status: 'OPEN',
  reasonCodes: ['SOURCE_MISMATCH'],
  firstDetectedAt: '2026-12-17T09:58:00.000Z',
  lastObservedAt: '2026-12-17T10:00:03.000Z',
  resolvedAt: null,
};

export const blockResult: DryRunResult = {
  dryRun: true,
  receiptIssued: false,
  decision: 'BLOCK',
  requestId: 'req-dry-1',
  evaluatedAt: '2026-12-17T10:00:05.000Z',
  actionType: 'DEPOSIT',
  chainId: 1952,
  reasonCodes: ['SOURCE_MISMATCH', 'MANUAL_REVIEW_REQUIRED'],
  reasonExplanations: [
    {
      code: 'SOURCE_MISMATCH',
      explanation: 'The xStocks API and the chain disagree on a required field.',
    },
    {
      code: 'MANUAL_REVIEW_REQUIRED',
      explanation: 'An operator review is open for this asset and has not been resolved.',
    },
  ],
  evidence: {
    apiEvidenceAgeMs: 5_000,
    chainEvidenceAgeMs: 3_000,
    evidenceIds: ['evt-api-1', 'evt-chain-1'],
    blockNumber: '69686711',
    blockHash: `0x${'ab'.repeat(32)}`,
    scheduledActivation: '2026-12-18T14:30:00.000Z',
  },
  guardWindow: { opensAt: '2026-12-18T14:15:00.000Z', closesAt: '2026-12-18T14:45:00.000Z' },
  operationDigest: `0x${'cd'.repeat(32)}`,
};

export const allowResult: DryRunResult = {
  ...blockResult,
  decision: 'ALLOW',
  reasonCodes: [],
  reasonExplanations: [],
};

export const TARGET = '0x3333333333333333333333333333333333333333';

export const check = (result: DryRunResult): CheckFact => ({
  id: 'check-AAPLx-deposit',
  actionType: 'DEPOSIT',
  status: 'EVALUATED',
  result,
  target: TARGET,
});

export const facts = (over: Partial<AskFacts> = {}): AskFacts => ({
  asset: ASSET,
  check: check(blockResult),
  incidents: [INCIDENT],
  health: {
    id: 'health',
    sources: [
      {
        sourceKind: 'XSTOCKS_API',
        healthy: true,
        lastSuccessAt: '2026-12-17T10:00:00.000Z',
        lastFailureAt: null,
        detail: 'ok',
      },
      {
        sourceKind: 'XLAYER_RPC',
        healthy: true,
        lastSuccessAt: '2026-12-17T10:00:02.000Z',
        lastFailureAt: null,
        detail: 'ok',
      },
    ],
    servedAt: '2026-12-17T10:00:05.000Z',
  },
  testnetFixture: true,
  unresolved: null,
  ...over,
});
