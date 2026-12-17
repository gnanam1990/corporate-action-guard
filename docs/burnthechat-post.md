# Burn The Chat — post draft

Status: **draft, not posted.** Posting needs the owner's OK. Record the video with the
synthetic testnet fixture only.

## Post

**Can I act on this xStock today?** — Corporate Action Guard

Track: Application

Tokenized stocks change under you: splits, multiplier updates, guard windows around a
corporate action. Corporate Action Guard refuses a deposit or withdrawal when the evidence
disagrees, and says why.

Now you can just ask. Type "Can I deposit 10 AAPLx today?" or "Why is it blocked?" and
OpenUI builds the screen that answers it: the dry-run verdict and its reason codes, the next
corporate action, source agreement, or open incidents.

OpenUI does: it picks and orders the panels for each question and writes one short note.
The guard does: every verdict, reason code and figure, through a read-only dry run that signs
nothing and writes nothing.

The model never decides ALLOW or BLOCK, never signs, never trades, and never suggests a way
around a block. Replay mode works with no model key.

Repo: https://github.com/gnanam1990/corporate-action-guard

Video: _(link after recording)_

## Video plan (about 1 minute)

| Time    | On screen                                                                               |
| ------- | --------------------------------------------------------------------------------------- |
| 0–5 s   | "Corporate actions change tokenized stocks under you. Should this deposit go through?"  |
| 5–45 s  | Three questions on the Preflight Lab, each streaming in a different screen (see below). |
| 45–55 s | A guardrail: NOT CHECKED without a key, or the "Replay layout, built in code" badge.    |
| 55–60 s | Repo link and "OpenUI picks the panels. The guard decides."                             |

Questions for 5–45 s: "Can I deposit 10 AAPLx today?", "Why is it blocked?", "When is the
next split?"

## Before posting

- [ ] Screens differ per question (not one fixed layout).
- [ ] Replay mode shown working without a model key.
- [ ] Every figure on screen traces to an API fact.
- [ ] `pnpm scan:bundle` and `pnpm scan:secrets` pass.
- [ ] TESTNET FIXTURE and NOT AUDITED labels visible in the video.
- [ ] Synthetic data only; no real wallets or personal data.
- [ ] Owner OK for the post.

## Honest limits

- The dry run uses a placeholder caller and recipient and one base unit. A real receipt still
  comes only from the Preflight Lab with your own values.
- Without an integrator key the verdict says NOT CHECKED. That is on purpose.
- Live mode was not exercised against a paid provider in CI. CI covers replay, validation and
  the fallback.
- Not audited. Not advice.
