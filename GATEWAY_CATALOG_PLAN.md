# Plan: `feat/gateway-catalog` — gateway-as-source-of-truth catalog

Status: proposal, not started. Branch `feat/gateway-catalog` does not exist yet.
This file is the full spec for a remote delegate; it is self-contained on purpose.
Read `AGENTS.md` at the repo root first: it is the rulebook, this file is the work order.

## 1. Why

On 2026-12-14 three rows of the 22-row offline catalog were verified dead against the live
`/v1/models` and pruned (PR #57, merged as `8c4cd4b`, shipped in 0.2.3):

- `Swift-Qwen3.8-27b` (descriptive id; the deployment lives on as `alias-qwen38-quick`)
- `90 - Qwen 3.8-Flash-Next-125B-AWQ-W4A16 on Juwels Booster - An excellent model from September 2026` (descriptive id)
- `alias-qwen3.8-27b` (an experimental alias that silently stopped being served)

Root cause: the offline seed hardcodes 15 experimental aliases that JSC's own docs say
"come and go without notice", plus descriptive ids that were never contracts. Every gateway
drift then needs a release to fix the pickers. The docs (JSC guides, verified Dec 2026) state:

- Aliases are contracts; only five are declared stable: `alias-fast`, `alias-large`,
  `alias-huge`, `alias-code`, `alias-embeddings` (embeddings is not a chat model).
- Experimental aliases: "They come and go without notice — do not hardcode them in production
  code. If one stops responding, check https://api.blablador.fz-juelich.de/v1/models for the
  current list."
- "Models come and go, so treat `/v1/models` as the source of truth."
- Rate limits are looked up by the exact `model` string. Only the aliases with their own row in
  the APISIX policy get their own limit; every other name, descriptive ids and experimental
  aliases alike, falls into the `default` bucket (20/min for external users).

The redesign makes the seed obey those rules instead of fighting them.

## 2. Goals and non-goals

Goals:

1. Shrink the offline seed (`FALLBACK_MODELS`) to ids with a durable property: declared stable
   in the docs, or a named rate-limit row. Everything else becomes live-discovery-only.
2. Track deployment properties by root, so a new alias pointing at a known deployment inherits
   window/vision/family without a catalog change or release.
3. Make rate-limit bucket membership visible (core export plus docs at minimum).
4. Add drift detection so the next gateway drift surfaces as a diff, not a bug report.

Non-goals:

- No host-policy changes. Caches, refresh TTLs, `force`/`allowNetwork`, last-good retention,
  variants, auth trimming and the credential watcher stay in the hosts.
- No new dependencies, no build step. Core stays plain ESM JS, `index.js` as authored.
- No runtime seed mutation from the network. The seed is the offline floor; the only network
  catalog path remains `fetchLiveModels`.
- Descriptive ids never come back. They are not contracts (see #57).

## 3. Hard constraints (do not violate)

Condensed from `AGENTS.md`; the file wins on any conflict:

- Core is plain ESM, zero dependencies, no build. `index.d.ts` is hand-written and must stay in
  sync; `test/logic.test.mjs` fails on drift, so a missed export turns the suite red.
- Version discipline: a core version bump and both hosts' `blablador-core` pins move in the same
  commit (exact pins; a mismatch makes `npm install` 404). Hosts' own versions move in a separate
  release commit. Tags of the form `blablador-core@X` on main publish all three via OIDC;
  `publish.yml` skips versions already on the registry, so a tag only ships what has a new version.
- Host test suites deliberately do not re-test core rules. A rule tested in a host belongs in core.
- Offline suites stay network-free. Live suites cost real gateway calls and run weekly or manually.
- Effort vocabulary follows the alias, not the weights: `alias-code` and `alias-qwen38-27b` shared
  `Qwen/Qwen3.8-27B-FP8` yet accepted different words. A wrong family sends a rejected
  `reasoning_effort` and the backend answers HTTP 400.
- Roots and windows in the catalog were measured against the gateway, never copied from the guide.
- Bad-token answers are not assertable (edge-cache behavior). `resolveToken` trims every path.
  `MAX_OUTPUT` is 16,384; `outputCap` shrinks it for small windows; do not simplify it.
- `MIN_CATALOG = 5` is the glitch floor for a live answer, not a seed size target.
- Comments encode measured facts and past 400s/401s. Keep their shape when editing nearby code.

## 4. Current state

### Core surface (`packages/blablador-core/index.js`)

| Export | Role | Consumed by |
|---|---|---|
| `BASE_URL`, `TOKEN_ENV`, `DEFAULT_CONTEXT`, `MAX_OUTPUT`, `MIN_CATALOG` | constants | both hosts |
| `NOT_CHAT` | regex dropping embeds/rerank/media/room-mapper/bio ids from the catalog | `mergeLiveModels` |
| `EXTRA_CHAT` | allowlist of verified unaliased chat ids (currently only `deepseek-v4.1-flash-at-hzdr`) | `mergeLiveModels` |
| `VISION` | ids allowed to receive image parts | both hosts |
| `FALLBACK_MODELS` | offline seed: id + root + measured window (19 rows since #57) | both hosts, `KNOWN` map in the merge |
| `EFFORT` | per-family `reasoning_effort` vocabularies; `null` = level hidden | both hosts |
| `familyOf(id, root)` | root-first family match over `FAMILY` patterns | both hosts |
| `displayName(model, rootFirst)` | picker label; `rootFirst` is host policy | both hosts |
| `outputCap(window)` | output ceiling leaving prompt room | both hosts |
| `resolveToken(credential, envToken)` | trimmed token or undefined | both hosts |
| `mergeLiveModels(data)` | live-driven filter/merge; keeps only `alias-*` or EXTRA_CHAT ids | `fetchLiveModels` |
| `fetchLiveModels(token, signal)` | GET /v1/models once; throws on unhealthy answers | both hosts |
| `tokenize`, `rerank`, `DEFAULT_RERANK_MODEL` | gateway I/O helpers | both hosts |

### Pipeline behavior that must survive the redesign

- `mergeLiveModels` is live-driven: a descriptive or unknown id can never survive a live merge.
  The seed matters offline (cold start) and as the source of known roots/windows.
- pi resolves `--model` against the static list before any refresh on one-shots
  (`allowModelNetwork: false`), then restores and publishes the live catalog for later processes.
  A cold `pi -p --model <non-seed-alias>` resolves to nothing after the seed shrinks. That is the
  accepted trade of workstream A and must be documented in the pi README.
- The live merge currently answers 27 chat ids (measured 2026-12-14; the raw payload had 79 rows
  before the `NOT_CHAT`/alias filter). The offline seed is 19.

### Tests that pin current behavior

- `packages/blablador-core/test/logic.test.mjs`: offline, 24 tests. Fallback-membership
  assertions, "VISION and the measured context groups stay put", effort-pairing and
  catalog↔EFFORT tests, d.ts drift test.
- `packages/blablador-core/test/api.mjs`: live. Required-alias list is currently
  `alias-code`, `alias-fast`, `alias-eve`, `alias-huge`.
- `packages/pi-blablador/test/behaviour.mjs`: live. "catalog ids" check compares the runner's
  catalog against the seed (rows=19 at the time of writing) and asserts the same four required ids.
- `packages/opencode-blablador/test/plugin.test.mjs`: offline, 15 tests, with merge fixtures.
- `packages/opencode-blablador/test/live.mjs`: live, real-CLI checks.

## 5. Design

### Workstream A — shrink the seed (gateway as source of truth)

Seed criterion: an id stays in `FALLBACK_MODELS` only if it is declared stable in JSC's docs
**or** has its own row in the rate-limit policy. Recommended seed, 6 rows:

| id | root | contextWindow | why it is durable |
|---|---|---:|---|
| `alias-code` | `Qwen/Qwen3.8-27B-FP8` | 262,144 | docs-stable + named rate row |
| `alias-fast` | `openai/gpt-oss-120b` | 131,072 | docs-stable + named rate row |
| `alias-large` | `nvidia/Qwen3.8-Flash-Next-NVFP4` | 262,144 | docs-stable + named rate row |
| `alias-huge` | `null` | 1,048,576 | docs-stable + named rate row; root stays null offline (measurement rule) |
| `alias-eve` | `eve-esa/EVE-Instruct` | 131,072 | named rate row; the only non-qwen effort-family pin in the test suites |
| `deepseek-v4.1-flash-at-hzdr` | `null` | 1,048,576 | named rate row; the only EXTRA_CHAT member |

Leaves the seed (13 rows, all live-discovery-only): `alias-qwen3.8-flash-next`,
`alias-qwen38-27b`, `alias-qwen38-quick`, `alias-kimi-k3-1m`, `alias-glm-5.3-flash`,
`alias-deepseek-v41-flash-booster`, `alias-mimo-v2.6-flash`, `alias-mimo-v2.6-pro`,
`alias-muse-spark`, `alias-aleph-kolibri-1`, `alias-apertus`, `alias-apertus-70b`, `alias-ocr`.

Accepted consequences (document them, do not paper over):

- Cold-start one-shot resolution (`pi -p --model alias-kimi-k3-1m` before any live refresh) stops
  working for non-seed ids. Warm processes are unaffected: pi persists the live catalog
  (`context.stored` + `publish`), matching how CI runs.
- Swift-1.5 (`alias-qwen38-quick`) and every other experimental alias become live-only. That is
  exactly what the docs' "do not hardcode" warning asks for.
- `MIN_CATALOG` stays 5; the seed (6) clears it, and the live floor is unchanged.

Open decision: add `alias-ocr` as a 7th row (it has a named rate row and the `ocr` effort
family). Recommendation: no; live discovery covers it and it is the least-used chat alias.

Tests and docs to follow: the fallback-membership and context-group assertions in
`logic.test.mjs`, the pi live "catalog ids" row-count check (compare against
`FALLBACK_MODELS.length` dynamically instead of a literal), both READMEs' catalog/context tables.

### Workstream B — root-based tracking

Add a `ROOTS` export: an object keyed by confirmed root string, e.g.

```js
export const ROOTS = {
  "Qwen/Qwen3.8-27B-FP8": { contextWindow: 262_144, vision: true },
  "nvidia/Qwen3.8-Flash-Next-NVFP4": { contextWindow: 262_144, vision: true },
  "openai/gpt-oss-120b": { contextWindow: 131_072 },
  "eve-esa/EVE-Instruct": { contextWindow: 131_072 },
};
```

Rules:

- Only roots confirmed by `/v1/models` go in (measurement rule). Seed the map with the roots the
  current catalog already confirms; do not transcribe root names from the guide. The Swift
  deployment's live root is a `/p/scratch/...` path; if it is ever added, key it by the path the
  gateway actually reports.
- `mergeLiveModels`: a live entry whose root matches `ROOTS` inherits window/vision when the live
  answer omits them, and a brand-new alias on a known root inherits root-derived fields with no
  code change. This is the drift-resistance win: JSC adding `alias-anything` on a known deployment
  gets a correct picker row without a release.
- Seed rows keep their shape (id + root + window); explicit row values win over `ROOTS`, so
  measured per-alias exceptions (none today, but the shape must allow them) keep working.
- `VISION` behavior must be identical on day one (same id set the current tests assert). Derive it
  from `ROOTS` plus explicit id exceptions; the existing VISION test is the guard.
- `FAMILY` patterns stay as they are. The effort vocabulary follows the alias, so `ROOTS` must not
  override alias-specific families (`alias-code` vs `qwen` is the measured trap). `ROOTS` may
  carry a `family` hint used only when no id/root pattern matches, defaulting to today's
  `generic`.
- `displayName` is unchanged.

Migration is behavior-preserving by construction: replay the saved 2026-12-14 live payload
(27 chat ids) through `mergeLiveModels` before and after and assert identical output. Save that
fixture into `logic.test.mjs` as part of this workstream (the payload itself is ephemeral in
`/tmp`; regenerate from the live suite if it is gone, or rebuild from the pi/opencode fixtures).

### Workstream C — rate-limit bucket awareness

The named rows of the December 2026 APISIX policy, chat subset (requests per 60s, external tier):

| model | external |
|---|---:|
| `alias-fast` | 60 |
| `alias-code` | 40 |
| `alias-large` | 40 |
| `alias-huge` | 30 |
| `alias-eve` | 60 |
| `alias-ocr` | 10 |
| `deepseek-v4.1-flash-at-hzdr` | 60 |
| everything else (`default` bucket) | 20 |

(Non-chat named rows exist too: `alias-clef`, `alias-embeddings`,
`alias-qwen3-8b-embeddings`, `faster-whisper-large-v3`. Out of scope for the chat catalog; note
them in a comment so the set is not mistaken for an oversight.)

Deliverable, v1 scope:

- Export the named set (or a `rateBucket(id)` helper returning the named row or `"default"`), add
  it to `index.d.ts`, unit-test it offline.
- Comment with the verification date (Dec 2026) and a pointer to JSC's rate-limits guide. The
  policy says limits "will be tuned as we watch the load", and `/v1/models` does not expose
  buckets, so this is a manual doc-sync item the drift tool cannot verify.
- README note in both hosts: experimental aliases and descriptive names share the slow `default`
  bucket; prefer a named-row alias when throughput matters.

Open decision: host surfacing (picker note/column) is out of v1; revisit after the core piece
lands. Recommendation: none in v1.

### Workstream D — drift detection

The 2026-12-14 diagnosis was manual: save `/v1/models`, diff the 22-row seed against the live
79 rows, find the three dead ids. Automate the diff:

- Pure export `diffCatalog(seed, live)` in core, returning
  `{ seedDead, added, windowChanged, rootChanged, familyGaps }`:
  - `seedDead`: seed ids absent from the live answer (the Swift/AWQ/`alias-qwen3.8-27b` case)
  - `added`: live chat ids absent from the seed (coverage gap, informational)
  - `windowChanged` / `rootChanged`: known rows whose live fields moved
  - `familyGaps`: live ids resolving to `generic` (candidates for a `FAMILY` pattern)
- Unit-test it offline with fixtures in `logic.test.mjs`.
- Wire it into `test/api.mjs` as a NOTE report (like the existing small-window NOTE). It must not
  hard-fail on `added` or even `seedDead`: aliases legitimately come and go. The existing
  required-alias check remains the only hard failure.
- Weekly value: when the live run goes red or a NOTE appears, the diff names the drifted rows
  instead of requiring a manual sweep.

Open decision: week-over-week snapshot history (committed snapshot or CI artifact). Recommendation:
none in v1; the seed-vs-live diff carries the signal and a committed snapshot becomes a
maintenance artifact.

## 6. Release and migration mechanics

- Branch `feat/gateway-catalog`. Workstreams A+B land together (same core surface and same
  behavior-preservation proof); C and D are independent and can follow separately.
- Each core change: bump core version + both host pins in the same commit; host own-versions stay
  put until a release commit; CHANGELOG bullet under a new version section; `index.d.ts` updated
  (the drift test enforces it).
- Version choice is an open decision: this changes observable offline behavior (13 aliases stop
  resolving on cold start), which argues for `0.3.0` over `0.2.4`. Recommendation: `0.3.0`.
- Host READMEs: seed tables, context-window groups, cold-start caveat (pi), rate-bucket note.
- After merge: clean the "Known open bits" section of `AGENTS.md` if it still references this work.
- No tagging by the delegate. Tags are the maintainer's.

## 7. Acceptance criteria

1. Seed contains only ids that are docs-stable or have a named rate-limit row; a comment states
   the criterion next to `FALLBACK_MODELS`.
2. `mergeLiveModels` output on the 2026-12-14 live-payload fixture is byte-identical before and
   after workstream B (golden fixture committed in `logic.test.mjs`).
3. A new alias on a known root inherits root-derived window/vision in the merge, with a unit test
   proving it and no catalog edit.
4. `VISION` id set, `EFFORT` maps and `familyOf` outcomes are unchanged (existing tests green).
5. Rate-bucket export is in `index.d.ts`, unit-tested, documented in both READMEs.
6. `diffCatalog` is exported, unit-tested offline, and reported as a NOTE in `test/api.mjs`.
7. All offline suites green and network-free; `npm run typecheck` clean. Live suites are run by
   the maintainer with a real token (the delegate cannot).
8. Version discipline per section 3; CHANGELOG and d.ts in sync.

## 8. Open decisions (recommendations in bold)

1. Seed size: **6 rows as tabulated** vs 7 (add `alias-ocr`).
2. Next version: **0.3.0** vs 0.2.4.
3. Rate-bucket surfacing in hosts: **none in v1** vs picker note.
4. Snapshot history: **none in v1** vs committed snapshot / CI artifact.
5. `alias-huge` root offline: **keep null** vs record the live MiMo root once confirmed.

## 9. Source material (inlined, Dec 2026)

JSC stable-alias table (`blablador_models.md`):

| Alias | Points at | Context |
|---|---|---:|
| `alias-fast` | GPT-OSS-120b, high throughput slot | 131,072 |
| `alias-large` | Qwen3.8-Flash-Next (NVFP4), best accuracy/speed balance | 262,144 |
| `alias-huge` | MiMo-V2.6-Pro-RL on Juwels Booster, largest/slowest | 1,048,576 |
| `alias-code` | Qwen3.8-27B-FP8, coding, also generic multimodal | 262,144 |
| `alias-embeddings` | Qwen3-Embedding-8B, for /v1/embeddings | 8,192 |

"alias-code and alias-embeddings are the safe long-term choices in code: they keep working when
the model underneath is swapped, which happens every few months (as of November 2026, for example,
alias-huge moved from MiniMax-M2.7 to MiMo-V2.6-Pro-RL)."

Experimental-aliases section: "The aliases below point at models that are being evaluated,
fine-tuned, or staged on specific hardware. They come and go without notice — do not hardcode them
in production code." Everything outside the stable table (kimi, mimo, glm, muse, apertus,
aleph-kolibri, qwen38-quick, eve, ocr, science, medgemma, mistral-large, arete, hyperqwen,
qwen3.8-27b, qwen3.8-flash-next, deepseek-v41-flash-booster) is in that section.

Rate limits (`blablador_rate_limits.md`, APISIX policy, last verified Dec 2026): limits are per
key and per exact `model` string; only the named rows above get their own limit; "every other
name — including the long descriptive ones shown in the web interface and the experimental
aliases — falls into `default`. So `alias-fast` gets you 60/min as an external user, while sending
the descriptive name of the same model gets you 20/min. Use aliases." Over-limit answers 429 with
`Retry-After` and throttles that model for the key (60s, then 120s per further violation).

Closing rule of the models guide: "Models come and go, so treat /v1/models as the source of
truth."

Measured context: live `/v1/models` on 2026-12-14 returned 79 raw rows, 27 chat ids after the
`NOT_CHAT`/alias filter. The offline seed was 22 rows before #57, 19 after. Probe techniques for
re-measuring windows and effort vocabularies are in `AGENTS.md` ("Measured notes"): the window
probe (over-budget `max_tokens` 400 names `max_model_len`) and the effort probe (per-alias
vocabulary survey of 2026-12-09).

## 10. Verification

```sh
npm install          # workspace resolution of the new pins
npm test             # all three offline suites, network-free
npm run typecheck    # tsc --noEmit across the workspaces
```

Live suites (`npm run test:live` at the root) need `BLABLADOR_API_TOKEN` and cost real gateway
calls; the maintainer runs them, weekly or on demand, never per-push.

## Delegation notes (remote agent)

- Branch `feat/gateway-catalog`; never push to `main`; open a PR per workstream group, squash
  merge is the maintainer's call. Labels: `core`, plus `pi`/`opencode` when a host file changes.
- No tags, no `npm publish`, no version tags of any kind.
- Do not move host policy into core, do not add a dependency or a build step, do not re-add
  descriptive ids.
- Offline tests must stay network-free. You cannot run the live suites (no token); leave them.
- Every new core export goes into `index.d.ts` in the same commit.
- This file is the spec; `AGENTS.md` is the rulebook; the package READMEs cover host-specific
  behavior. When they conflict, ask before choosing.