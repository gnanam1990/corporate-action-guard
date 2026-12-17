'use client';

import './private-renderer';
import { createContext, useContext } from 'react';
import { createLibrary, defineComponent, useTriggerAction } from '@openuidev/react-lang';
import {
  ASK_ACTIONS,
  DESCRIPTIONS,
  activationWindowProps,
  answerProps,
  assetStateProps,
  incidentListProps,
  noteProps,
  preflightVerdictProps,
  receiptBindingProps,
  sourceHealthProps,
  sourceMatrixProps,
  type NoteTone,
} from '../../lib/ask/spec';
import { DRY_RUN_PARTY, type AskFacts, type CheckNotRunReason } from '../../lib/ask/facts';
import { formatMultiplier, lifecycleTone } from '../../lib/api';
import { truncateAddress } from '../format';
import { InlineAlert } from '../primitives';
import { EvidenceAge, ReasonCode, StatusBadge, outcomeTone } from '../status';
import { ComparisonMatrix } from '../timeline';

/**
 * React renderers for the ask spec (lib/ask/spec.ts).
 *
 * A generated program carries ids only. Every component looks its figures up in
 * AskFactsContext, which the ask route filled from the API: the asset projection, the
 * reconciler's comparison, open incidents, source health and the read-only dry run. The
 * verdict shown is the API's, verbatim. Nothing here signs, trades, approves or writes.
 */

export const AskFactsContext = createContext<AskFacts | null>(null);
const useFacts = () => useContext(AskFactsContext);

type TriggerPlan = Parameters<ReturnType<typeof useTriggerAction>>[2];

/** The parsed action prop, narrowed to what trigger() takes under exactOptionalPropertyTypes. */
const actionPlan = (onOpen: unknown): TriggerPlan => onOpen as TriggerPlan;

/** Staleness limits for display only; the API's rule is what decides. */
const API_STALE_MS = 300_000;
const CHAIN_STALE_MS = 120_000;

const TONE: Record<NoteTone, 'info' | 'warning' | 'success'> = {
  info: 'info',
  warn: 'warning',
  ok: 'success',
};

const NOT_RUN_TEXT: Record<CheckNotRunReason, string> = {
  NO_KEY: 'Not checked: no integrator key was given. Paste one above to run the dry run.',
  KEY_REJECTED: 'Not checked: the API refused the integrator key.',
  API_UNAVAILABLE: 'Not checked: the API could not be reached.',
  NO_TARGET: 'Not checked: no verified testnet deployment names a protected target.',
  INCOMPLETE_ASSET: 'Not checked: the asset has no complete wrapper and nonce evidence yet.',
  RATE_LIMITED: 'Not checked: the API rate limit was reached. Wait a minute.',
};

const Answer = defineComponent({
  name: 'Answer',
  description: DESCRIPTIONS.Answer,
  props: answerProps,
  component: function AnswerView({ props, renderNode }) {
    return (
      <section className="ask-answer" aria-label={props.heading}>
        <h3 className="section-title">{props.heading}</h3>
        {renderNode(props.blocks)}
      </section>
    );
  },
});

const Note = defineComponent({
  name: 'Note',
  description: DESCRIPTIONS.Note,
  props: noteProps,
  component: function NoteView({ props }) {
    return <InlineAlert tone={TONE[props.tone ?? 'info']} title={props.text} />;
  },
});

const PreflightVerdict = defineComponent({
  name: 'PreflightVerdict',
  description: DESCRIPTIONS.PreflightVerdict,
  props: preflightVerdictProps,
  component: function VerdictView({ props }) {
    const facts = useFacts();
    const check = facts?.check;
    if (!check || check.id !== props.checkId) return null;
    const asset = facts?.asset;
    const what = `${check.actionType} · ${asset?.symbol ?? 'asset'} · chain ${asset?.chainId ?? '—'}`;
    if (check.status === 'NOT_RUN') {
      return (
        <div className="ask-panel" aria-label="Dry-run verdict">
          <p className="ask-panel__label">Dry-run verdict · {what}</p>
          <StatusBadge tone="unknown" label="NOT CHECKED" />
          <p className="detail-note">{NOT_RUN_TEXT[check.reason]}</p>
        </div>
      );
    }
    const r = check.result;
    return (
      <div className="ask-panel" aria-label="Dry-run verdict">
        <p className="ask-panel__label">Dry-run verdict · {what}</p>
        <p className="ask-verdict">
          <StatusBadge
            tone={r.decision === 'ALLOW' ? 'verified' : 'blocked'}
            label={r.decision === 'ALLOW' ? 'ALLOW · DRY RUN' : 'BLOCK'}
          />{' '}
          <span className="detail-note">
            Evaluated {r.evaluatedAt} by the guard rule. No receipt was issued.
          </span>
        </p>
        {r.reasonExplanations.length > 0 && (
          <ul className="reason-list">
            {r.reasonExplanations.map((reason) => (
              <li key={reason.code}>
                <ReasonCode code={reason.code} explanation={reason.explanation} />{' '}
                {reason.explanation}
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  },
});

const ReceiptBinding = defineComponent({
  name: 'ReceiptBinding',
  description: DESCRIPTIONS.ReceiptBinding,
  props: receiptBindingProps,
  component: function ReceiptBindingView({ props }) {
    const trigger = useTriggerAction();
    const check = useFacts()?.check;
    if (!check || check.id !== props.checkId || check.status !== 'EVALUATED') return null;
    if (check.result.decision !== 'ALLOW') return null;
    return (
      <div className="ask-panel" aria-label="Receipt binding">
        <p className="ask-panel__label">What a real receipt would bind</p>
        <dl className="detail-grid">
          <div className="detail-row">
            <dt>Operation digest (dry run)</dt>
            <dd className="mono">{truncateAddress(check.result.operationDigest)}</dd>
          </div>
          <div className="detail-row">
            <dt>Target</dt>
            <dd className="mono">{truncateAddress(check.target)}</dd>
          </div>
          <div className="detail-row">
            <dt>Caller and recipient</dt>
            <dd className="mono">{truncateAddress(DRY_RUN_PARTY)} (placeholder)</dd>
          </div>
        </dl>
        <p className="detail-note">
          A dry run issues no receipt and binds no wallet. The real preflight in the Preflight Lab
          binds your own caller, recipient and amount, and only an integrator can request it.
        </p>
        {props.onOpen && (
          <button
            type="button"
            className="filters__submit"
            onClick={() => trigger('OpenPreflightLab', undefined, actionPlan(props.onOpen))}
          >
            Open the Preflight Lab
          </button>
        )}
      </div>
    );
  },
});

const AssetState = defineComponent({
  name: 'AssetState',
  description: DESCRIPTIONS.AssetState,
  props: assetStateProps,
  component: function AssetStateView({ props }) {
    const trigger = useTriggerAction();
    const facts = useFacts();
    const asset = facts?.asset;
    if (!asset || asset.assetId !== props.assetId) return null;
    // Ages are measured against the API's own served-at time, not this browser's clock.
    const now = Date.parse(facts?.health?.servedAt ?? '') || Date.now();
    const age = (iso: string | null) => (iso === null ? undefined : now - Date.parse(iso));
    return (
      <div className="ask-panel" aria-label="Asset state">
        <p className="ask-panel__label">
          {asset.symbol} · chain {asset.chainId}
        </p>
        <dl className="detail-grid">
          <div className="detail-row">
            <dt>Lifecycle</dt>
            <dd>
              <StatusBadge
                tone={lifecycleTone(asset.lifecycleState)}
                label={asset.lifecycleState}
              />
            </dd>
          </div>
          <div className="detail-row">
            <dt>Canonicality</dt>
            <dd>
              <StatusBadge tone={outcomeTone(asset.canonicality)} label={asset.canonicality} />
            </dd>
          </div>
          <div className="detail-row">
            <dt>Multiplier</dt>
            <dd className="mono">{formatMultiplier(asset.multiplier)}</dd>
          </div>
          <div className="detail-row">
            <dt>Multiplier nonce</dt>
            <dd className="mono">{asset.multiplierNonce ?? '—'}</dd>
          </div>
          <div className="detail-row">
            <dt>API evidence</dt>
            <dd>
              <EvidenceAge
                ageMs={age(asset.apiObservedAt)}
                staleAfterMs={API_STALE_MS}
                observedAtIso={asset.apiObservedAt ?? undefined}
              />
            </dd>
          </div>
          <div className="detail-row">
            <dt>Chain evidence</dt>
            <dd>
              <EvidenceAge
                ageMs={age(asset.chainObservedAt)}
                staleAfterMs={CHAIN_STALE_MS}
                observedAtIso={asset.chainObservedAt ?? undefined}
              />
            </dd>
          </div>
        </dl>
        {props.onOpen && (
          <button
            type="button"
            className="filters__submit"
            onClick={() => trigger('OpenAsset', undefined, actionPlan(props.onOpen))}
          >
            Open the {asset.symbol} evidence page
          </button>
        )}
      </div>
    );
  },
});

const ActivationWindow = defineComponent({
  name: 'ActivationWindow',
  description: DESCRIPTIONS.ActivationWindow,
  props: activationWindowProps,
  component: function ActivationWindowView({ props }) {
    const facts = useFacts();
    const asset = facts?.asset;
    if (!asset || asset.assetId !== props.assetId) return null;
    const evaluated = facts?.check?.status === 'EVALUATED' ? facts.check.result : null;
    const guard = evaluated?.guardWindow ?? null;
    // The dry run read the evidence last, so its activation and window belong together.
    const activation = evaluated
      ? evaluated.evidence.scheduledActivation
      : asset.scheduledActivation;
    return (
      <div className="ask-panel" aria-label="Activation window">
        <p className="ask-panel__label">Next corporate action</p>
        {activation === null ? (
          <p className="detail-note">No corporate action is scheduled in the evidence.</p>
        ) : (
          <dl className="detail-grid">
            <div className="detail-row">
              <dt>Scheduled activation (UTC)</dt>
              <dd className="mono">{activation}</dd>
            </div>
            {guard !== null && (
              <div className="detail-row">
                <dt>Guard window (UTC)</dt>
                <dd className="mono">
                  {guard.opensAt} → {guard.closesAt}
                </dd>
              </div>
            )}
            <div className="detail-row">
              <dt>Nonce now</dt>
              <dd className="mono">{asset.multiplierNonce ?? '—'}</dd>
            </div>
          </dl>
        )}
        {guard === null && activation !== null && (
          <p className="detail-note">
            The guard window bounds come from the dry run. Run it with a key to see them.
          </p>
        )}
      </div>
    );
  },
});

const SourceMatrix = defineComponent({
  name: 'SourceMatrix',
  description: DESCRIPTIONS.SourceMatrix,
  props: sourceMatrixProps,
  component: function SourceMatrixView({ props }) {
    const asset = useFacts()?.asset;
    if (!asset || asset.assetId !== props.assetId) return null;
    const tone =
      asset.sourceAgreement === 'MATCH'
        ? 'verified'
        : asset.sourceAgreement === null
          ? 'unknown'
          : 'blocked';
    return (
      <div className="ask-panel" aria-label="Source agreement">
        <p className="ask-panel__label">
          Source agreement{' '}
          <StatusBadge tone={tone} label={asset.sourceAgreement ?? 'NEVER COMPARED'} />
        </p>
        {asset.comparisonFields === null ? (
          <p className="detail-note">These sources have never been compared.</p>
        ) : (
          <ComparisonMatrix fields={[...asset.comparisonFields]} />
        )}
      </div>
    );
  },
});

const SourceHealth = defineComponent({
  name: 'SourceHealth',
  description: DESCRIPTIONS.SourceHealth,
  props: sourceHealthProps,
  component: function SourceHealthView({ props }) {
    const health = useFacts()?.health;
    if (!health || health.id !== props.healthId) return null;
    return (
      <div className="ask-panel" aria-label="Source health">
        <p className="ask-panel__label">Evidence sources</p>
        {health.sources.length === 0 ? (
          <p className="detail-note">No source has reported yet.</p>
        ) : (
          <ul className="reason-list">
            {health.sources.map((s) => (
              <li key={s.sourceKind}>
                <StatusBadge
                  tone={s.healthy ? 'verified' : 'blocked'}
                  label={s.healthy ? 'REACHABLE' : 'UNREACHABLE'}
                />{' '}
                <span className="mono">{s.sourceKind}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  },
});

const IncidentList = defineComponent({
  name: 'IncidentList',
  description: DESCRIPTIONS.IncidentList,
  props: incidentListProps,
  component: function IncidentListView({ props }) {
    const trigger = useTriggerAction();
    const incidents = useFacts()?.incidents ?? [];
    const shown = props.incidentIds
      .map((id) => incidents.find((i) => i.incidentId === id))
      .filter((i): i is NonNullable<typeof i> => i !== undefined);
    if (shown.length === 0) return null;
    return (
      <div className="ask-panel" aria-label="Open incidents">
        <p className="ask-panel__label">Open incidents</p>
        <ul className="reason-list">
          {shown.map((i) => (
            <li key={i.incidentId}>
              <StatusBadge
                tone={i.severity === 'SAFETY_CRITICAL' ? 'blocked' : 'pending'}
                label={i.severity}
              />{' '}
              <span className="mono">{i.assetId}</span>{' '}
              {i.reasonCodes.map((code) => (
                <ReasonCode key={code} code={code} />
              ))}{' '}
              <span className="detail-note">since {i.firstDetectedAt}</span>
            </li>
          ))}
        </ul>
        {props.onOpen && (
          <button
            type="button"
            className="filters__submit"
            onClick={() => trigger('OpenIncidents', undefined, actionPlan(props.onOpen))}
          >
            Open the incidents page
          </button>
        )}
      </div>
    );
  },
});

export const askLibrary = createLibrary({
  root: 'Answer',
  components: [
    Answer,
    Note,
    PreflightVerdict,
    ReceiptBinding,
    AssetState,
    ActivationWindow,
    SourceMatrix,
    SourceHealth,
    IncidentList,
  ],
  actions: ASK_ACTIONS,
});
