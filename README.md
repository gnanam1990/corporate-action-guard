# Corporate Action Guard

**Status: application-ready prototype; implementation v2 is deployed and proven on X Layer
testnet. Not production-ready or externally audited.**

The live monitoring path runs against the production xStocks API and read-only X Layer
mainnet. The current implementation-v2 adapter passed **8/8 adversarial scenarios** on X
Layer testnet. A separate end-to-end proof also exercised authenticated preflight, fresh
same-chain evidence, signed receipt issuance, SDK encoding, adapter verification, and the
protected vault in one path.

The testnet prototype is ready to demonstrate and apply with. Production startup requires
AWS KMS custody and the repository exercises a verified backup/restore drill, but it still
cannot be called audited or production-ready: production scheduling semantics are
unpublished, monitoring/retention are not deployed, and no external party has reviewed it.

A second product line, the **B20 Equity Integrity Layer**, extends the same engine to
Coinbase Tokenized Stocks on Base. It is under construction: the provenance gate is built and
its findings are recorded, and no Base product code exists yet. Nothing about Base is claimed
beyond what [`docs/base-b20/sources.md`](docs/base-b20/sources.md) shows was measured.

- [`docs/build-readiness.md`](docs/build-readiness.md) — module-by-module inventory
- [`docs/final-audit.md`](docs/final-audit.md) — claim-to-evidence matrix, PROVEN vs NOT PROVEN
- [`docs/base-b20/`](docs/base-b20/) — the Base B20 extension: contract, invariants, provenance

---

## The problem

When a tokenized equity goes through a corporate action — a split, a reverse split, a
dividend adjustment — the on-chain multiplier changes at a scheduled activation time. An
integration that formed its assumptions a few seconds earlier is now acting on stale
state. Balances, conversions, collateral values, and liquidation thresholds computed
against the old multiplier are wrong, and the transaction that carries them still settles.

Corporate Action Guard makes that failure _refuse to execute_ rather than settle quietly.

## What it does

An integrator asks the guard to preflight an exact operation. The guard answers `ALLOW` or
`BLOCK` from evidence, and an `ALLOW` comes with a short-lived EIP-712 receipt bound to
that one operation. An on-chain adapter re-verifies every bound field itself before the
action can touch funds.

```text
ALLOW(action) only if
  token and wrapper are canonical
  AND wrapper.asset() is the expected xStock
  AND the wrapper version is current
  AND action.multiplierNonce == onchain.multiplierNonce
  AND now is outside [activation - guardWindow, activation + guardWindow]
  AND required sources agree
  AND receipt.operationDigest binds chain, target, asset, amount, recipient
  AND the receipt is not expired or consumed
```

Anything missing, stale, unknown, or contradictory **fails closed**. Missing evidence never
becomes an implicit match.

```text
NORMAL -> PENDING -> GUARD_WINDOW -> APPLIED -> RECONCILED
                   \-> MISMATCH -> MANUAL_REVIEW -> RECOVERED
```

## Honest boundary — read this before believing anything else

- **This is not a universal X Layer firewall.** The guard is enforceable only for
  applications that route protected actions through `ActionGuardAdapter`. A holder can
  transfer an xStock ERC-20 directly and bypass an optional adapter entirely.
- **X Layer mainnet is read-only.** Chain `196` is observed, never written. No mainnet
  signing code path exists, and deployment scripts refuse chain 196.
- **Evidence is chain-bound.** Live chain-196 observations cannot authorize a chain-1952
  receipt. They produce an explicit `EVIDENCE_CHAIN_MISMATCH` instead of an unusable ALLOW.
- **Signer custody does not remove signer trust.** Production rejects raw private keys and
  signs through an AWS KMS `ECC_SECG_P256K1` key; readiness verifies its public key and
  Ethereum address. The adapter still cannot independently prove off-chain source
  agreement, so a compromised signer/IAM path remains security-critical. Rotation and
  revocation are documented and must be operated.
- **A testnet fixture is used because real corporate actions cannot be scheduled on
  demand.** It is labelled `TESTNET FIXTURE` on chain, in metadata, and in the UI. It
  proves the guard rejects stale, mutated, replayed, expired, and unsafe-window
  operations. It does not prove production xStocks interface compatibility.
- **Fixture agreement is not fabricated from one read.** A separately scoped API key and
  EIP-191 fixture-admin signature journal the intended chain-1952 state; the worker then
  compares it with an independent confirmation-safe RPC observation. Either side missing,
  partial, stale, or mismatched blocks.
- **AI is never in the money path.** The optional explainer summarizes evidence for humans
  and is structurally excluded from the preflight decision, receipt issuance, and the
  contracts. An architecture test enforces that.

Full reasoning: [ADR 0002 — trust and enforcement boundary](docs/architecture/decisions/0002-trust-and-enforcement-boundary.md).

## Architecture

```text
apps/web      Next.js App Router operational console
apps/api      Fastify HTTP API
apps/worker   polling, reconciliation, projections

packages/config          typed environment and shared config
packages/domain          pure types, invariants, safety predicate, state machine
packages/db              SQL migrations, append-only journal, projections
packages/xstocks-client  xStocks production API boundary
packages/xlayer-reader   viem RPC reads, adapter log decoding, reorg detection
packages/reconciler      canonicality, source comparison, transitions
packages/receipts        EIP-712 operation digest, signer, verifier
packages/sdk             integrator SDK and CLI
packages/observability   logs, metrics, health

contracts/    Foundry: TESTNET FIXTURE, ActionGuardAdapter, ProtectedVault
docs/         architecture, ADRs, runbooks, threat model, evidence
infra/        local compose
```

Packages sit in strict layers and may import only downward; `pnpm arch:check` enforces it.
See [`docs/architecture/component-map.md`](docs/architecture/component-map.md).

## Getting started

```bash
git clone --recurse-submodules https://github.com/gnanam1990/corporate-action-guard.git
cd corporate-action-guard
pnpm install --frozen-lockfile
cp .env.example .env
docker compose -f infra/docker-compose.yml up -d
pnpm db:migrate
pnpm verify
```

Full instructions, ports, and toolchain notes: [`docs/development.md`](docs/development.md).

## Documentation

| Document                                                                     | What it covers                                                    |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| [`docs/architecture/system-context.md`](docs/architecture/system-context.md) | Actors, trust zones, per-boundary timeout/retry/fail direction    |
| [`docs/architecture/component-map.md`](docs/architecture/component-map.md)   | Layers, ownership, frozen contracts                               |
| [`docs/architecture/data-flow.md`](docs/architecture/data-flow.md)           | Six traced flows from discovery to replay                         |
| [`docs/architecture/decisions/`](docs/architecture/decisions/)               | ADRs 0001–0008                                                    |
| [`docs/base-b20/product-contract.md`](docs/base-b20/product-contract.md)     | B20 semantics, outcomes, guarantee boundary                       |
| [`docs/base-b20/invariants.md`](docs/base-b20/invariants.md)                 | Every B20 invariant with its reason code                          |
| [`docs/base-b20/sources.md`](docs/base-b20/sources.md)                       | Where every Base address and capability came from                 |
| [`docs/base-b20/application-draft.md`](docs/base-b20/application-draft.md)   | Base Batches 004 draft, with the claims boundary to check against |
| [`docs/build-readiness.md`](docs/build-readiness.md)                         | What exists, what is absent, what is blocked                      |
| [`docs/module-ownership.md`](docs/module-ownership.md)                       | Lane assignment and change control                                |

## What is actually verified

Every claim below is backed by a named, runnable check.

| Claim                                                        | Evidence                                                                                   |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| The catalog comes from the live xStocks API                  | 4 live contract tests against `api.xstocks.fi/api/v2`                                      |
| Chain state comes from live mainnet reads at recorded blocks | 11 live read-only tests against chain 196                                                  |
| The two sources agree, exactly                               | Chain `1003269012539818700` @18dp = API `1.0032690125398187`                               |
| Mainnet is never written                                     | No signing method exists on the reader; adapter and deploy script both revert on chain 196 |
| Missing evidence never becomes an implicit match             | 400-run property test; three bugs of this exact shape found and fixed during the build     |
| Every guard in the safety predicate is tested                | **27/27 mutation kills**                                                                   |
| TypeScript and Solidity agree on the operation digest        | Shared golden vectors read by both suites; CI fails on drift                               |
| A receipt is never issued for a BLOCK                        | Discriminated union makes it unrepresentable; reason-path and HTTP tests                   |
| The journal cannot be rewritten                              | Database trigger; integration-tested                                                       |
| Direct ERC-20 transfers bypass the guard                     | Asserted as a **passing test**, not just documented                                        |

```text
696 passing tests — 538 unit, 92 database-backed integration, 66 Solidity
27/27 mutants killed on the safety predicate
28 WCAG contrast pairs verified in CI
```

## Try it

```bash
docker compose -f infra/docker-compose.yml up -d
pnpm db:migrate

# Observe the live catalog and live X Layer mainnet
XLAYER_MAINNET_RPC_URL=https://rpc.xlayer.tech WORKER_MAX_ASSETS=8 \
  node apps/worker/dist/index.js --once

node apps/api/dist/index.js &          # http://localhost:4000
pnpm --filter @cag/web dev             # http://localhost:3000

GUARD_API_URL=http://localhost:4000 node packages/sdk/dist/cli.js assets list
```

### Current v2 proof — X Layer testnet, chain 1952

| Scenario                                                    | Result                                    |
| ----------------------------------------------------------- | ----------------------------------------- |
| Valid receipt accepted exactly once                         | executed, replay `ReceiptAlreadyConsumed` |
| Recipient changed after issuance                            | `OperationDigestMismatch`                 |
| Amount changed after issuance                               | `OperationDigestMismatch`                 |
| Receipt expired                                             | `ReceiptExpired`                          |
| **Scheduled corporate action kills an outstanding receipt** | `MultiplierNonceMismatch`                 |
| Inside the guard window                                     | `InsideGuardWindow`                       |
| Unauthorized signer                                         | `UnauthorizedSigner`                      |
| Direct ERC-20 transfer                                      | **succeeds** — the documented bypass      |

Current v2 adapter `0xdF956baCC769d11fEb9eee9ee026b620E7dF4533`, deployed at block
`40163577`. Transaction hashes and explorer links are in
[`docs/evidence/release-candidate.md`](docs/evidence/release-candidate.md). The separately
generated [`docs/evidence/end-to-end-preflight.md`](docs/evidence/end-to-end-preflight.md)
binds a live API ALLOW to a successful protected-vault transaction.

**Still not verified:** production xStocks scheduling compatibility, production KMS/IAM,
a deployed public console and operations stack, and any external audit.

## Ask the guard — "Can I act on this xStock today?" (OpenUI)

The Preflight Lab and every asset page have an ask bar. An operator asks in plain words, and
OpenUI (`@openuidev/react-lang`) picks the panels that answer that question:

| Question                        | Panels on screen                                               |
| ------------------------------- | -------------------------------------------------------------- |
| "Can I deposit 10 AAPLx today?" | dry-run verdict, asset state, receipt binding (only on ALLOW)  |
| "Why is it blocked?"            | dry-run verdict with reason codes, source agreement, incidents |
| "When is the next split?"       | next corporate action and guard window, asset state            |
| "Any open incidents?"           | open incidents, evidence sources                               |

**What OpenUI does here:** it chooses and orders the panels for each question, and picks one
short note from a fixed list of sentences that are true for the facts. **What it never does:** decide ALLOW or BLOCK, write a figure, sign, trade, place
an order, approve, or request a receipt.

How it works:

- `POST /api/ask` (Next.js, server only) reads the facts from the API over HTTP: the asset,
  source comparison, open incidents, source health, and the new **read-only
  `POST /v1/preflight/dry-run`**. The dry run runs the same guard as `/v1/preflight` but signs
  nothing, issues no receipt, and writes nothing to the database. It still needs an
  `integrator:preflight` key. Paste one into the ask bar (kept in that browser tab only) or
  the verdict shows **NOT CHECKED** instead of a guess.
- The dry run uses a placeholder caller and recipient and an amount of one base unit. The real
  receipt in the Preflight Lab binds your own caller, recipient and amount.
- The model sees the panels it may use with their ids, the note sentences it may copy and the
  actions on offer. It never sees the decision, reason codes, figures or keys. The question
  is fenced as untrusted text. Its program is checked with OpenUI's `createParser` plus our
  own rules (known components and ids only, fixed headings, notes copied exactly from the
  approved list, and the verdict panel required on "can I" and "why" questions). Model text
  is not sent to the browser until it passes. Every component looks its figures up in the
  facts the route fetched.
- If the API cannot be read, the ask route answers with an error, never with an empty or
  partial screen.
- **Replay mode works with no model key.** It is the default (`ASK_MODE=replay`): the layout
  is built in code from the same facts. Live mode falls back to replay if the provider fails
  or its output is rejected, and the screen says which one you are seeing.
- Panel buttons only open existing console pages (asset, Preflight Lab, incidents).
- The ask path imports no workspace package, so `@cag/domain` and `@cag/explainer` stay out.
  A unit test checks this, and that `/v1/preflight/dry-run` is the only preflight path it
  calls.

Run it:

```bash
# API and console as in "Try it" above, then open http://localhost:3000/preflight
# Optional live mode (server env only; the key never reaches the browser):
ASK_MODE=live THESYS_API_KEY=... MODEL_NAME=... pnpm --filter @cag/web dev
```

Limits: results are labelled **TESTNET FIXTURE** for chain 1952 and **NOT AUDITED**. This is
not advice. The live mode was not exercised against a paid provider in CI; CI covers replay,
validation and the fallback.

## Licence

MIT. See [`LICENSE`](LICENSE).
