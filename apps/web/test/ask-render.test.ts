import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Renderer } from '@openuidev/react-lang';
import { AskFactsContext, askLibrary } from '../src/components/ask/preflight-library';
import type { AskFacts } from '../src/lib/ask/facts';
import { INTENTS, replayProgram, validateProgram, type Intent } from '../src/lib/ask/program';
import { allowResult, check, facts } from './ask-fixtures';

/**
 * The ask screen end to end, without a browser: a code-built replay program is validated
 * and rendered through the real OpenUI Renderer with the real component library. The
 * figures on screen must come from the facts, never from the program.
 */

function render(intent: Intent, f: AskFacts): string {
  const program = replayProgram(intent, f);
  expect(validateProgram(program, f).ok).toBe(true);
  return renderToStaticMarkup(
    createElement(
      AskFactsContext.Provider,
      { value: f },
      createElement(Renderer, { response: program, library: askLibrary, isStreaming: false }),
    ),
  );
}

describe('ask screen render', () => {
  it('shows the guard reason codes when the dry run blocks', () => {
    const html = render('why', facts());
    expect(html).toContain('SOURCE_MISMATCH');
    expect(html).toContain('MANUAL_REVIEW_REQUIRED');
    expect(html).toContain('BLOCK');
    expect(html).not.toContain('ALLOW');
  });

  it('shows the digest a real receipt would bind only on an allowed dry run', () => {
    const allowed = render('act', facts({ check: check(allowResult), incidents: [] }));
    expect(allowed).toContain('DRY RUN');
    expect(allowed).toContain('cdcd');

    const blocked = render('act', facts());
    expect(blocked).not.toContain('What a real receipt would bind');
  });

  it('says NOT CHECKED, not a guess, when no integrator key was given', () => {
    const html = render(
      'act',
      facts({
        check: {
          id: 'check-AAPLx-deposit',
          actionType: 'DEPOSIT',
          status: 'NOT_RUN',
          reason: 'NO_KEY',
        },
      }),
    );
    expect(html).toContain('NOT CHECKED');
    expect(html).not.toMatch(/\bALLOW\b/);
  });

  it('renders no form, input or link that could act on funds', () => {
    for (const intent of INTENTS) {
      const html = render(intent, facts({ check: check(allowResult) }));
      expect(html).not.toMatch(/<form|<input|<a\s/i);
    }
  });
});

const ASK_DIRS = ['src/lib/ask', 'src/components/ask', 'src/app/api/ask'];

function sources(dir: string): string[] {
  const root = join(__dirname, '..', dir);
  return readdirSync(root).flatMap((name) => {
    const path = join(root, name);
    return statSync(path).isDirectory() ? sources(join(dir, name)) : [path];
  });
}

describe('ask path boundaries', () => {
  const files = ASK_DIRS.flatMap(sources);

  it('imports no workspace package, so @cag/domain and @cag/explainer stay out', () => {
    for (const file of files) expect(readFileSync(file, 'utf8'), file).not.toMatch(/['"]@cag\//);
  });

  it('calls only the read-only preflight dry run, never the receipt-issuing preflight', () => {
    for (const file of files) {
      const paths = readFileSync(file, 'utf8').match(/\/v1\/preflight[\w/-]*/g) ?? [];
      for (const path of paths) expect(path, file).toBe('/v1/preflight/dry-run');
    }
  });

  it('keeps the model key out of every client file', () => {
    for (const file of sources('src/components/ask')) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/THESYS_API_KEY|MODEL_BASE_URL/);
    }
  });
});
