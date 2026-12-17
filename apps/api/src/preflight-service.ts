import {
  evaluatePreflight,
  instant,
  millis,
  orderReasons,
  REASON_EXPLANATION,
  type BlockReason,
  type CanonicalityResult,
  type ChainId,
  type PreflightInput,
  type PreflightResult,
  type SourceComparison,
} from '@cag/domain';
import { computeOperationDigest, type Operation, type ReceiptSigningProvider } from '@cag/receipts';
import type { PreflightDryRunResponse, PreflightRequest, PreflightResponse } from './schemas.js';

/**
 * The preflight service.
 *
 * Route handlers stay thin: this composes the pure domain decision with receipt issuance.
 * It does not re-implement the safety predicate, and it is the only place that decides
 * whether a receipt is issued.
 */

export interface EvidenceBundle {
  readonly assetKnown: boolean;
  readonly chainId?: number;
  readonly registryTokenAddress?: string;
  readonly registryWrapperAddress?: string;
  readonly registryWrapperIsCurrent?: boolean;
  readonly observedWrapperAsset?: string;
  readonly canonicality: CanonicalityResult;
  readonly sourceComparison: SourceComparison;
  readonly onChainMultiplierNonce?: bigint;
  readonly scheduledActivationMs?: number;
  readonly apiObservedAtMs?: number;
  readonly chainObservedAtMs?: number;
  readonly manualReviewOpen: boolean;
  readonly evidenceIds: readonly string[];
  readonly blockNumber?: bigint;
  readonly blockHash?: string;
}

export interface PreflightPolicy {
  readonly supportedChainIds: readonly number[];
  readonly supportedTargets: readonly string[];
  readonly supportedActionTypes: readonly PreflightRequest['actionType'][];
  readonly guardBeforeMs: number;
  readonly guardAfterMs: number;
  readonly apiMaxAgeMs: number;
  readonly chainMaxAgeMs: number;
  readonly receiptLifetimeMs: number;
  readonly verifyingContract: string;
}

export interface PreflightDeps {
  readonly signer: ReceiptSigningProvider;
  readonly policy: PreflightPolicy;
  /** Supplied by the caller; nothing here reads a clock. */
  readonly nowMs: number;
  readonly requestId: string;
  readonly receiptId: string;
}

const iso = (ms: number): string => new Date(ms).toISOString();

/** The domain input for one request. Shared by the real preflight and the dry run. */
function buildPreflightInput(
  request: PreflightRequest,
  evidence: EvidenceBundle,
  policy: PreflightPolicy,
): PreflightInput {
  return {
    action: {
      chainId: request.chainId as ChainId,
      target: request.target.toLowerCase() as never,
      assetAddress: request.asset.toLowerCase() as never,
      wrapperAddress: request.wrapper.toLowerCase() as never,
      actionType: request.actionType,
      recipient: request.recipient.toLowerCase() as never,
      amount: BigInt(request.amount),
      expectedMultiplierNonce: BigInt(request.expectedMultiplierNonce),
    },
    supportedChainIds: policy.supportedChainIds as readonly ChainId[],
    supportedTargets: policy.supportedTargets.map((target) => target.toLowerCase()) as never,
    supportedActionTypes: policy.supportedActionTypes,
    ...(evidence.chainId === undefined ? {} : { evidenceChainId: evidence.chainId as ChainId }),
    assetKnown: evidence.assetKnown,
    ...(evidence.registryTokenAddress === undefined
      ? {}
      : { registryTokenAddress: evidence.registryTokenAddress as never }),
    ...(evidence.registryWrapperAddress === undefined
      ? {}
      : { registryWrapperAddress: evidence.registryWrapperAddress as never }),
    ...(evidence.registryWrapperIsCurrent === undefined
      ? {}
      : { registryWrapperIsCurrent: evidence.registryWrapperIsCurrent }),
    ...(evidence.observedWrapperAsset === undefined
      ? {}
      : { observedWrapperAsset: evidence.observedWrapperAsset as never }),
    canonicality: evidence.canonicality,
    sourceComparison: evidence.sourceComparison,
    ...(evidence.onChainMultiplierNonce === undefined
      ? {}
      : { onChainMultiplierNonce: evidence.onChainMultiplierNonce }),
    ...(evidence.scheduledActivationMs === undefined
      ? {}
      : { scheduledActivation: instant(evidence.scheduledActivationMs) }),
    guardBefore: millis(policy.guardBeforeMs),
    guardAfter: millis(policy.guardAfterMs),
    ...(evidence.apiObservedAtMs === undefined
      ? {}
      : { apiObservedAt: instant(evidence.apiObservedAtMs) }),
    ...(evidence.chainObservedAtMs === undefined
      ? {}
      : { chainObservedAt: instant(evidence.chainObservedAtMs) }),
    freshness: {
      apiMaxAge: millis(policy.apiMaxAgeMs),
      chainMaxAge: millis(policy.chainMaxAgeMs),
    },
    manualReviewOpen: evidence.manualReviewOpen,
  };
}

function operationOf(request: PreflightRequest, policy: PreflightPolicy): Operation {
  return {
    chainId: request.chainId,
    verifyingContract: policy.verifyingContract,
    caller: request.caller,
    target: request.target,
    asset: request.asset,
    wrapper: request.wrapper,
    actionType: request.actionType,
    recipient: request.recipient,
    amount: BigInt(request.amount),
    expectedMultiplierNonce: BigInt(request.expectedMultiplierNonce),
  };
}

function evidenceBlockOf(evidence: EvidenceBundle, result: PreflightResult) {
  return {
    apiEvidenceAgeMs: result.apiEvidenceAgeMs ?? null,
    chainEvidenceAgeMs: result.chainEvidenceAgeMs ?? null,
    evidenceIds: [...evidence.evidenceIds],
    blockNumber: evidence.blockNumber?.toString() ?? null,
    blockHash: evidence.blockHash ?? null,
  };
}

export async function runPreflight(
  request: PreflightRequest,
  evidence: EvidenceBundle,
  deps: PreflightDeps,
): Promise<PreflightResponse> {
  const now = instant(deps.nowMs);
  const input = buildPreflightInput(request, evidence, deps.policy);

  const result = evaluatePreflight(input, now);

  const operation = operationOf(request, deps.policy);
  const operationDigest = computeOperationDigest(operation);
  const evidenceBlock = evidenceBlockOf(evidence, result);

  if (result.decision === 'BLOCK') {
    const reasons = orderReasons(result.reasons);
    return {
      decision: 'BLOCK',
      requestId: deps.requestId,
      evaluatedAt: iso(deps.nowMs),
      reasonCodes: [...reasons],
      reasonExplanations: reasons.map((code: BlockReason) => ({
        code,
        explanation: REASON_EXPLANATION[code],
      })),
      evidence: evidenceBlock,
      operationDigest,
    };
  }

  // ALLOW. A receipt is issued only here, and only with the evidence the decision rested
  // on. An ALLOW that somehow reached this point without evidence references is refused by
  // the signer rather than signed.
  const signed = await deps.signer.sign({
    operation,
    receiptId: deps.receiptId,
    validAfter: BigInt(Math.floor(deps.nowMs / 1_000)),
    validUntil: BigInt(Math.floor((deps.nowMs + deps.policy.receiptLifetimeMs) / 1_000)),
    decision: 'ALLOW',
    evidenceIds: evidence.evidenceIds,
  });

  return {
    decision: 'ALLOW',
    requestId: deps.requestId,
    evaluatedAt: iso(deps.nowMs),
    reasonCodes: [],
    evidence: evidenceBlock,
    operationDigest,
    receipt: {
      schemaVersion: signed.receipt.schemaVersion,
      receiptId: signed.receipt.receiptId,
      caller: signed.receipt.caller,
      target: signed.receipt.target,
      asset: signed.receipt.asset,
      wrapper: signed.receipt.wrapper,
      actionType: signed.receipt.actionType,
      recipient: signed.receipt.recipient,
      amount: signed.receipt.amount.toString(),
      expectedMultiplierNonce: signed.receipt.expectedMultiplierNonce.toString(),
      operationDigest: signed.receipt.operationDigest,
      signature: signed.signature,
      signer: signed.signer,
      validAfter: iso(Number(signed.receipt.validAfter) * 1_000),
      validUntil: iso(Number(signed.receipt.validUntil) * 1_000),
      verifyingContract: signed.verifyingContract,
      chainId: signed.chainId,
    },
  };
}

export interface PreflightDryRunDeps {
  readonly policy: PreflightPolicy;
  /** Supplied by the caller; nothing here reads a clock. */
  readonly nowMs: number;
  readonly requestId: string;
}

/**
 * The same decision as {@link runPreflight}, with no side effect at all.
 *
 * It takes no signer, so it cannot sign. It returns no receipt, so nothing it returns can
 * authorize an operation on chain. It writes no journal row and claims no idempotency key:
 * the route calls it outside any transaction. The console's OpenUI ask screen uses this and
 * only this, so a generated screen can show a verdict but can never obtain a receipt.
 */
export function runPreflightDryRun(
  request: PreflightRequest,
  evidence: EvidenceBundle,
  deps: PreflightDryRunDeps,
): PreflightDryRunResponse {
  const result = evaluatePreflight(
    buildPreflightInput(request, evidence, deps.policy),
    instant(deps.nowMs),
  );
  const reasons = result.decision === 'BLOCK' ? orderReasons(result.reasons) : [];
  const activation = evidence.scheduledActivationMs;
  return {
    dryRun: true,
    receiptIssued: false,
    decision: result.decision,
    requestId: deps.requestId,
    evaluatedAt: iso(deps.nowMs),
    actionType: request.actionType,
    chainId: request.chainId,
    reasonCodes: [...reasons],
    reasonExplanations: reasons.map((code: BlockReason) => ({
      code,
      explanation: REASON_EXPLANATION[code],
    })),
    evidence: {
      ...evidenceBlockOf(evidence, result),
      scheduledActivation: activation === undefined ? null : iso(activation),
    },
    guardWindow:
      activation === undefined
        ? null
        : {
            opensAt: iso(activation - deps.policy.guardBeforeMs),
            closesAt: iso(activation + deps.policy.guardAfterMs),
          },
    operationDigest: computeOperationDigest(operationOf(request, deps.policy)),
  };
}
