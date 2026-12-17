'use client';

import './private-renderer';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { Renderer, type ActionEvent } from '@openuidev/react-lang';
import type { AskFacts } from '../../lib/ask/facts';
import { ACTION_NAMES, type AskActionName } from '../../lib/ask/spec';
import { InlineAlert } from '../primitives';
import { StatusBadge } from '../status';
import { AskError, askStream, type AskEvent, type AskMode } from './ask-stream';
import { AskFactsContext, askLibrary } from './preflight-library';

/**
 * "Can I act on this xStock today?"
 *
 * The operator asks in plain words. The ask route gathers facts from the API, including the
 * read-only preflight dry run, and OpenUI picks which panels answer the question. The
 * verdict, every figure and every reason code come from the API. Nothing on this bar can
 * sign, trade, approve or request a receipt: its actions only open existing console pages.
 */

type Done = Extract<AskEvent, { event: 'done' }>['data'];

const FALLBACK_LABEL: Record<NonNullable<Done['fallback']>, string> = {
  provider_unavailable: 'model unavailable',
  invalid_output: 'model output rejected',
};

const unfence = (text: string) => text.replace(/^\s*```[^\n]*\n?/, '').replace(/```\s*$/, '');

function suggestions(symbol: string | undefined): readonly string[] {
  const s = symbol ?? 'AAPLx';
  return [
    `Can I deposit 10 ${s} today?`,
    'Why is it blocked?',
    'When is the next split?',
    'Any open incidents?',
  ];
}

/** Narrows a renderer event to one navigation action and its single id; anything else is dropped. */
function toAction(event: ActionEvent): { name: AskActionName; id: string } | null {
  const name = (ACTION_NAMES as readonly string[]).includes(event.type)
    ? (event.type as AskActionName)
    : null;
  const params = (event.params ?? {}) as Record<string, unknown>;
  const id = name === 'OpenPreflightLab' ? params['checkId'] : params['assetId'];
  return name !== null && typeof id === 'string' ? { name, id } : null;
}

export interface AskBarProps {
  /** Set on an asset page, so the question needs no symbol. */
  readonly assetId?: string | undefined;
  readonly symbol?: string | undefined;
}

export function AskBar({ assetId, symbol }: AskBarProps) {
  const router = useRouter();
  const [question, setQuestion] = useState('');
  const [integratorKey, setIntegratorKey] = useState('');
  const [asked, setAsked] = useState<string | null>(null);
  const [facts, setFacts] = useState<AskFacts | null>(null);
  const [mode, setMode] = useState<AskMode | null>(null);
  const [preview, setPreview] = useState('');
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  async function ask(q: string) {
    const text = q.trim();
    if (!text) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setAsked(text);
    setFacts(null);
    setMode(null);
    setPreview('');
    setDone(null);
    setError(null);
    let gotDone = false;
    try {
      await askStream(
        { question: text, assetId, integratorKey: integratorKey.trim() || undefined },
        (e) => {
          if (e.event === 'facts') {
            setFacts(e.data.facts);
            setMode(e.data.mode);
          } else if (e.event === 'delta') {
            setPreview((p) => p + e.data.text);
          } else {
            gotDone = true;
            setDone(e.data);
          }
        },
        controller.signal,
      );
      if (!gotDone && !controller.signal.aborted) setError('The answer was cut off. Ask again.');
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(
        e instanceof AskError && e.status === 429
          ? 'Too many questions. Wait a minute and ask again.'
          : 'The ask route could not answer. Check that the API is running, then ask again.',
      );
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void ask(question);
  }

  function onAction(event: ActionEvent) {
    // Actions work only on the final, validated program, and they only navigate.
    const action = done ? toAction(event) : null;
    if (!action) return;
    if (action.name === 'OpenPreflightLab') router.push('/preflight');
    else if (action.name === 'OpenIncidents') router.push('/incidents');
    else router.push(`/assets/${encodeURIComponent(action.id)}` as Route);
  }

  const streaming = asked !== null && done === null && error === null;
  // Live deltas are unvalidated model text, so only replay (code-built) deltas render early.
  const program = done ? done.program : mode === 'replay' ? unfence(preview) : '';
  const modeText = !done
    ? 'Streaming…'
    : done.mode === 'live'
      ? 'Layout generated live by the model'
      : `Replay layout, built in code${done.fallback ? ` (${FALLBACK_LABEL[done.fallback]})` : ''}`;

  return (
    <section className="detail-section ask-bar" aria-labelledby="ask-heading">
      <h2 id="ask-heading" className="section-title">
        Can I act on this xStock today?
      </h2>
      <p className="detail-note" style={{ marginTop: 0 }}>
        OpenUI picks the panels that answer your question. The API supplies every verdict, figure
        and reason code through a read-only dry run. This bar cannot sign, trade, approve or request
        a receipt, and it is not advice.
      </p>
      <form className="ask-form" onSubmit={onSubmit}>
        <label className="filters__field">
          <span className="filters__label">Your question</span>
          <input
            className="filters__input"
            maxLength={500}
            placeholder={suggestions(symbol)[0]}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
        </label>
        <label className="filters__field">
          <span className="filters__label">Integrator key (optional, kept in this tab only)</span>
          <input
            className="filters__input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={integratorKey}
            onChange={(e) => setIntegratorKey(e.target.value)}
          />
        </label>
        <button className="filters__submit" type="submit" disabled={!question.trim() || streaming}>
          Ask
        </button>
      </form>
      <div className="ask-suggestions" aria-label="Example questions">
        {suggestions(symbol).map((s) => (
          <button
            key={s}
            type="button"
            className="ask-chip"
            disabled={streaming}
            onClick={() => {
              setQuestion(s);
              void ask(s);
            }}
          >
            {s}
          </button>
        ))}
      </div>
      {error !== null && (
        <div style={{ marginTop: 'var(--space-4)' }}>
          <InlineAlert tone="danger" title={error} />
        </div>
      )}
      {asked !== null && error === null && (
        <div className="ask-result" aria-live="polite" aria-busy={streaming}>
          <p className="ask-labels">
            <span className="detail-note">You asked: “{asked}”</span>
            <StatusBadge tone={done?.mode === 'live' ? 'chain' : 'pending'} label={modeText} />
            {facts?.testnetFixture && <StatusBadge tone="pending" label="TESTNET FIXTURE" />}
            <StatusBadge tone="unknown" label="NOT AUDITED" />
          </p>
          <div data-testid="ask-answer">
            <AskFactsContext.Provider value={facts}>
              {streaming && !program && <p className="detail-note">Gathering evidence…</p>}
              {facts && program && (
                <Renderer
                  response={program}
                  library={askLibrary}
                  isStreaming={streaming}
                  onAction={onAction}
                />
              )}
            </AskFactsContext.Provider>
          </div>
          {done && (
            <details className="timeline__disclosure">
              <summary>View the OpenUI Lang program</summary>
              <pre className="timeline__payload" data-testid="openui-source">
                {done.program}
              </pre>
            </details>
          )}
        </div>
      )}
    </section>
  );
}
