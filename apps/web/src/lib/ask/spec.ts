import { action, createLibrary, defineAction, defineComponent } from '@openuidev/lang-core';
import { z } from 'zod';

/**
 * The "Can I act on this xStock today?" vocabulary, without renderers.
 *
 * The ask route (prompt, parser, validator) and the browser (React renderers in
 * components/ask/preflight-library.tsx) both import this one file, so the model, the
 * validator and the screen share one contract.
 *
 * A generated program carries references only: an asset id, a check id, incident ids. Every
 * figure, every reason code and the ALLOW or BLOCK verdict itself are looked up by the host
 * from facts the API computed. The model chooses which panels to show and in what order. It
 * cannot decide a verdict, and no action here signs, trades, approves or writes: actions
 * only open a fixed console page that already exists.
 */

export const openAssetAction = defineAction({
  name: 'OpenAsset',
  description: 'Open the fixed asset page with its evidence timeline. Changes nothing.',
  params: z.object({ assetId: z.string().describe('The asset reference from the request') }),
});

export const openPreflightLabAction = defineAction({
  name: 'OpenPreflightLab',
  description:
    'Open the fixed Preflight Lab, where an integrator runs the real preflight themselves. Never requests a receipt by itself.',
  params: z.object({ checkId: z.string().describe('The check reference from the request') }),
});

export const openIncidentsAction = defineAction({
  name: 'OpenIncidents',
  description: 'Open the fixed incidents page. Never resolves an incident.',
  params: z.object({ assetId: z.string().describe('The asset reference from the request') }),
});

export const ASK_ACTIONS = [openAssetAction, openPreflightLabAction, openIncidentsAction];
export const ACTION_NAMES = ['OpenAsset', 'OpenPreflightLab', 'OpenIncidents'] as const;
export type AskActionName = (typeof ACTION_NAMES)[number];

/**
 * Headings are a fixed list, not free text. A free heading would let the model write
 * "You can deposit" above a BLOCK; a fixed neutral heading cannot contradict the verdict.
 */
export const HEADINGS = [
  'Dry-run verdict',
  'Reasons behind the verdict',
  'Next corporate action',
  'Open incidents',
  'Source agreement',
  'Asset state',
  'Pick an xStock',
] as const;
export type Heading = (typeof HEADINGS)[number];

export const NOTE_TONES = ['info', 'warn', 'ok'] as const;
export type NoteTone = (typeof NOTE_TONES)[number];

export const MAX_NOTE_CHARS = 160;
export const MAX_BLOCKS = 5;

export const noteProps = z.object({
  text: z
    .string()
    .describe(
      'One plain sentence, at most 160 characters, no digits, no links, no verdict and no advice',
    ),
  tone: z.enum(NOTE_TONES).optional().describe('info, warn or ok'),
});

export const preflightVerdictProps = z.object({
  checkId: z.string().describe('The check reference from the request'),
});

export const receiptBindingProps = z.object({
  checkId: z.string().describe('The check reference from the request, only when it is ALLOW'),
  onOpen: action().optional().describe('@OpenPreflightLab with the check reference'),
});

export const assetStateProps = z.object({
  assetId: z.string().describe('The asset reference from the request'),
  onOpen: action().optional().describe('@OpenAsset with the asset reference'),
});

export const activationWindowProps = z.object({
  assetId: z.string().describe('The asset reference from the request'),
});

export const sourceMatrixProps = z.object({
  assetId: z.string().describe('The asset reference from the request'),
});

export const sourceHealthProps = z.object({
  healthId: z.string().describe('The source health reference from the request'),
});

export const incidentListProps = z.object({
  incidentIds: z.array(z.string()).describe('Open incident references from the request'),
  onOpen: action().optional().describe('@OpenIncidents with the asset reference'),
});

export const DESCRIPTIONS = {
  Answer: 'The single root. A fixed heading and one to five panels, the most useful first.',
  Note: 'One short plain sentence of context. Never a verdict, a figure or advice.',
  PreflightVerdict:
    'The ALLOW or BLOCK verdict of the read-only dry run, with reason codes. The host supplies the verdict.',
  ReceiptBinding:
    'For an ALLOW only: the operation a real receipt would bind to. States that no receipt was issued.',
  AssetState: 'Lifecycle, multiplier, nonce, canonicality and evidence freshness for one asset.',
  ActivationWindow: 'The next scheduled corporate action and its guard window, if any.',
  SourceMatrix: 'Field by field agreement between the xStocks API and the chain.',
  SourceHealth: 'Whether each evidence source is currently reachable.',
  IncidentList: 'Open incidents with their reason codes and severity.',
} as const;

export type ComponentName = keyof typeof DESCRIPTIONS;
export const COMPONENT_NAMES = Object.keys(DESCRIPTIONS) as ComponentName[];

const spec = <P extends z.ZodObject>(name: ComponentName, props: P) =>
  defineComponent({ name, description: DESCRIPTIONS[name], props, component: null });

const NoteSpec = spec('Note', noteProps);
const VerdictSpec = spec('PreflightVerdict', preflightVerdictProps);
const ReceiptSpec = spec('ReceiptBinding', receiptBindingProps);
const AssetSpec = spec('AssetState', assetStateProps);
const WindowSpec = spec('ActivationWindow', activationWindowProps);
const MatrixSpec = spec('SourceMatrix', sourceMatrixProps);
const HealthSpec = spec('SourceHealth', sourceHealthProps);
const IncidentSpec = spec('IncidentList', incidentListProps);

export const answerProps = z.object({
  heading: z.enum(HEADINGS).describe('One heading from the fixed list'),
  blocks: z
    .array(
      z.union([
        NoteSpec.ref,
        VerdictSpec.ref,
        ReceiptSpec.ref,
        AssetSpec.ref,
        WindowSpec.ref,
        MatrixSpec.ref,
        HealthSpec.ref,
        IncidentSpec.ref,
      ]),
    )
    .describe('One to five panels in reading order, the most useful first'),
});

const AnswerSpec = spec('Answer', answerProps);

/** Renderer-free library: prompt generation and the JSON schema for the parser. */
export const askSpec = createLibrary({
  root: 'Answer',
  components: [
    AnswerSpec,
    NoteSpec,
    VerdictSpec,
    ReceiptSpec,
    AssetSpec,
    WindowSpec,
    MatrixSpec,
    HealthSpec,
    IncidentSpec,
  ],
  actions: ASK_ACTIONS,
});
