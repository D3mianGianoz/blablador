# AGENTS.md — blablador monorepo

One npm-workspaces repo holding the shared Blablador (Helmholtz / JSC) catalog contract and its
two thin host adapters:

- `packages/blablador-core` — the catalog contract. **One source of truth, two thin adapters.**
- `packages/pi-blablador` — the Pi provider adapter.
- `packages/opencode-blablador` — the OpenCode plugin adapter.

Read this before touching anything; the package READMEs cover host-specific behaviour. It is the
working guide for anyone changing this repo, human or AI. New to the project? Start with
[CONTRIBUTING.md](CONTRIBUTING.md) for setup and the pull-request flow.

## blablador-core: what it is

`packages/blablador-core/index.js` is everything both hosts agree on about the Blablador gateway:
the fallback catalog, family patterns, per-family `reasoning_effort` vocabularies, the live
`/v1/models` merge, token trimming, output caps, and the Token Generator key-handoff contract. Pure
functions and frozen data. I/O is limited to the gateway calls the hosts make, `fetchLiveModels`,
`webSearch`, `tokenize`, `rerank`, `ocr`, and the Token Generator handoff calls `startKeyRequest`
and `pollKeyRequest`; list each new one here. The gateway calls throw on anything unhealthy;
handoff `startKeyRequest` returns null and `pollKeyRequest` returns a failed result so the host falls
back or retries. The SearXNG search (`webSearch`, `SEARCH_URL`, `SearchResult`) was removed in 0.2.3
while the instance degraded (issue #51) and restored on 2026-12-22 after a health probe; the parked
copy stays at git tag `websearch-parked`.

## What core is NOT — the line that must not move

Host policy stays in the hosts, on purpose. Do not move any of it in here, and do not let it leak:

- caches, refresh TTLs, `force` / `allowNetwork`, last-good retention, fallback-on-failure
- OpenCode's variants/`http.request` auth trim/credential watcher
- pi's refresh wiring, its `off` level name (core spells the same level `none`; the pi adapter
  remaps the key — do not "unify" the spelling)

One host inheriting the other's behaviour is the bug this layout exists to prevent. The monorepo
makes that drift harder to cause; it does not make the rule optional.

## Hard constraints

- **core stays plain ESM JS, no build step, zero dependencies.** Pi loads it through `jiti`,
  OpenCode's plugin loader imports it directly; both want `index.js` as authored. Never add
  TypeScript source, a bundler, or a dependency for a few lines.
- **core's `index.d.ts` is hand-written and must stay in sync** with the runtime exports.
  `packages/blablador-core/test/logic.test.mjs` fails the drift, so you can rename freely — the
  test tells you.
- Hosts pin an **exact version** of core. In this workspace that pin resolves to the local
  package automatically (`npm install` at the root links it — no symlinks). Bumping core's
  version without bumping both host pins makes `npm install` fail with a 404 (the range can no
  longer hit the workspace and nothing is on the registry at it): move the pins in the same
  commit. Releases ship themselves: push a `blablador-core@X`-style tag on `main` and
  `.github/workflows/publish.yml` publishes core first, then the hosts (versions already on the
  registry are skipped). Auth is npm OIDC trusted publishing — the per-package `npm trust github`
  configs; never reintroduce an `NPM_TOKEN`, an `.npmrc` auth makes npm skip the OIDC exchange.

## Tests

- `npm test` at the root runs all three offline suites (`-w <pkg>` for one). They must stay
  network-free; CI and each package's `prepublishOnly` run only these.
- `npm run test:live` at the root runs the three live suites: core's `/v1/models` contract (the
  only test proving the gateway still answers the way both hosts assume), pi's behaviour
  checklist, and opencode's real-CLI plugin load. Needs `BLABLADOR_API_TOKEN` (a Blablador API
  key from <https://token.blablador.fz-juelich.de>); the CI steps are gated on the secret, so a
  green live run always means a real token was used. Runs weekly + on demand (`live.yml`), never
  per-push: it costs real calls.
- The `BLABLADOR_API_TOKEN` key expires (at most 365 days; old Helmholtz Codebase tokens stop
  working in October 2027): when the weekly live run goes red with 401s and nothing else changed,
  create a fresh one in the Token Generator and `gh secret set BLABLADOR_API_TOKEN -R
  D3mianGianoz/blablador`.

## Gateway facts (measured, not from the docs — trust these over guesses)

- `/v1/models` carries no capability metadata and JSC says the alias set comes and goes without
  notice. Since the 2026-12-22 unification every chat model takes every `reasoning_effort` word
  (measured sweep, "Measured notes" below), so `EFFORT` is one identity map shared by every family
  and a wrong family no longer 400s: `FAMILY` patterns remain for the OpenCode Harmony hint (`oss`),
  the retired `20 - EVE` guard (`none`) and the live-diff family diagnostic.
- **Bad-token answers are not assertable.** They vary by edge-cache state, so never write a test
  that requires a bad token to fail; `test/api.mjs` keeps that path as a NOTE and proves auth only
  through checks that do hold.
- Whitespace in a token is exactly what the gateway 401s on — `resolveToken` trims every path in
  both hosts. Keep it that way.
- The real output ceiling is 16,384 (`MAX_OUTPUT`); larger requests 400. `outputCap` shrinks the
  cap for windows smaller than the ceiling so the prompt keeps room. Do not "simplify" it back
  to a constant.
- Windows and roots in `FALLBACK_MODELS` were measured against the gateway (probe trick below),
  never copied from the guide. `alias-huge` was confirmed served live on 2026-10-27 (an older note
  claiming the opposite was wrong).

## Measured notes

These are facts about the gateway, not about the packages:

- Window probe: ask for more output than the gateway allows; the 400 body states the real ceiling.
  `POST /v1/chat/completions` with a tiny message and `max_tokens` above the ceiling, read
  `max_model_len` from the error. The 1M deployments are 1,048,576. `alias-fast` and
  `deepseek-v4.1-flash-at-hzdr` accept any `max_tokens` and cannot be probed this way. A
  completion's `response.model` names the deployment behind an alias — that is how you notice a
  repoint.
- Effort probe (2026-12-09, every live chat model; re-measured 2026-12-18 after the JSC
  harmonization repoints; superseded 2026-12-22 by the unification note below): the vocabulary
  follows the alias, not the weights — alias-code and
  alias-qwen38-27b both pointed at Qwen3.8-27B-FP8 on 12-09 yet accepted different words. qwen
  majority none/low/medium/xhigh; gpt-oss low/medium/high; kimi none/low/medium/high/max;
  deepseek none/low/high/xhigh/max; muse low/medium/high/xhigh; mistral
  minimal/low/medium/high/xhigh/max; alias-mistral5-flash minimal/low/high/max (none/medium/xhigh
  400; the error text lists only low/high/max, ignore it); Apertus, Hydrogen, TrustLLM, Arete,
  HyperQwen, MedGemma, Science, CellGemma and the five descriptive aliases take every word.
  2026-12-18: alias-code (repointed to Qwen4-35B-A3B), alias-qwen4-35b, alias-eve (repointed to
  EVE-Instruct/serving) and alias-qwen3.8-flash-next-940k take every word; the `20 - EVE` endpoint
  that rejected every word left the catalog with the unnumbered names (`/20 - eve/` → `none` stays
  as a guard). `EFFORT` maps each accepted word to itself and nulls the rest; only `generic`
  guesses. The two EXTRA_CHAT prose rows (2026-12-16) also take every word, so `FAMILY` maps them
  to `permissive` before the qwen lines (the Qwen4 row's root path would otherwise match
  `/qwen4/`).
- Recommended sampling (ported 2026-12-25 from `surak/blablador-ios` `shared/src/lib.rs`
  `recommended_sampling`): `blablador-core`'s `recommendedSampling(model, thinking)` matches the
  family in lowercased `<root> <id>`, rejects dotted/numeric generation suffixes so `qwen3` never
  matches Qwen3.8 or Qwen35, and deliberately narrows upstream's substring match for `kimi-k2` so
  only the Kimi-K2-Instruct generation matches (K2.x and K20 excluded), skips non-chat ids via
  `NOT_CHAT` on the id only, and returns `{ temperature, topP }` (null when the makers publish no
  recommendation; `topP` null for Kimi K2). Card sources: Qwen3-32B "Best Practices" (thinking
  0.6/0.95, non-thinking 0.7/0.8), Qwen4-35B-A3B (thinking 1.0/0.95, non-thinking 0.7/0.8),
  DeepSeek-V4.1-Flash and DeepSeek-V4-Flash-0731 (1.0/0.95), openai/gpt-oss "Recommended Sampling
  Parameters" (1.0/1.0), Kimi-K2-Instruct (0.6, no top_p). Current catalog coverage is `alias-code`
  (Qwen4), DeepSeek V4/V4.1, and `alias-fast` (gpt-oss root); Qwen3.8, Kimi K3.x, MiMo, GLM and the
  rest keep server defaults. Both hosts apply the pairs only when unset: pi via per-thinking-level
  model `samplingParams` (folding user model/request sampling overrides ahead of them; its `off`
  sends `reasoning_effort: "none"` and uses non-thinking sampling), OpenCode via
  `temperature`/`topP` in the sanitize hook (never raw `top_p`; no variant sends no reasoning field
  and uses thinking sampling, `none` uses non-thinking, and the same hook also covers title
  generation).
- 2026-12-22 effort unification (measured, JSC announced the same day): every live chat alias
  answers 200 for all seven `reasoning_effort` words — 33 aliases × 7 words, 231/231, including the
  ones that 400ed before (qwen high/max/minimal, oss none, mistral5 none/medium/xhigh, ergo's 500
  on none). `EFFORT` is now one identity map (`ALL_LEVELS`) shared by every family, `generic`
  included; the per-family vocabularies above are history. Acceptance is what is measured, not
  output quality: a 200 proves the word is accepted. If a word 400s again, re-run the sweep before
  re-restricting anything.
- 2026-12-18 JSC harmonized the served model names on Booster and JSC Cloud (no leading numbers;
  descriptive ids are prose names now). The live catalog that day: alias-code repointed from
  Qwen3.8-27B-FP8 to `/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B`; alias-eve from
  `eve-esa/EVE-Instruct` to `/p/scratch/chpsadm/strube1/models/EVE-Instruct/serving`;
  alias-mistral-large, alias-qwen38-27b and alias-qwen38-quick are gone; alias-mistral5-flash
  (root `NemoChonk-Flash-422B-A24B-Preview`) and alias-qwen3.8-flash-next-940k are new.
- 2026-12-22 catalog sync (measured against /v1/models that day): alias-large repointed to the AWQ
  940k Flash-Next root (the NVFP4 root no longer serves anything; ROOTS row dropped, and the
  VISION_ROOT_IDS entries for alias-large/alias-qwen3.8-flash-next moved with it); alias-eve is
  back on eve-esa/EVE-Instruct (the 12-18 serving root no longer serves; ROOTS row dropped). The
  unaliased ids are still served (deepseek-v4.1-flash-at-hzdr and the prose rows), so the
  "alias-only" note in draft PR #76 did not hold as of today; that PR closes with a pointer here.
- Vision probe: a 64x64 solid red PNG plus "dominant colour of this image?" works as a check, but
  give the reasoning budget room: `max_tokens: 16` came back empty because reasoning ate it all,
  which looks exactly like a dropped image. Both EXTRA_CHAT prose roots answered "Red" with
  `multimodal_tokens: {image: 64}` (2026-12-16), so both are `vision: true` in `ROOTS`.
- Vision probe 2026-12-18 (all live chat roots; `max_tokens: 2048`; red PNG plus a left-red/right-blue
  two-colour PNG): confirmed vision true for Qwen3.8-27B-FP8, Qwen3.8-Flash-Next (NVFP4 and AWQ),
  Qwen4-35B-A3B-FP8 (red probe took ~96s), MedGemma, Kimi-K3.1-Pro, GLM-5.3-Flash, Muse-Spark,
  HyperArete, Apertus-v1.5-70B, DeepSeek-V4.1-Flash-1214, `deepseek-v4.1-flash-at-hzdr` and
  `NemoChonk-Nano-95B-A7B-Preview`. Rejected with 400: EVE, CellGemma, HyperQwen, Ergo, Science (the
  Kolibri alias also 400s, misnaming `alias-bienenelfe-1.1`). `alias-fast` answers "can't see the
  image". A 200 is not proof: `alias-mistral5-flash` answered "White" for both solid red and blue,
  `alias-huge` "Black" and `alias-mimo-v2.6-flash` "Blue" for red; these stay `vision: false`. The
  API docs listed EVE as vision-capable and the Qwen/Arete descriptions implied more; the probes are
  the contract.
- OCR probe 2026-12-18: `alias-ocr` through `/v1/chat/completions` accepts one `image_url` part and
  returns Markdown/text in `choices[0].message.content`; a white PNG with "HELLO OCR 123" answered
  exactly that in 0.2-0.5 s, with or without a text instruction, and image-only is a shape real clients
  use. A blank red PNG returned empty content, so empty OCR output is not an error. `alias-ocr`
  is the named rate-limit exception but is not a chat model: OpenCode sends tools and the backend
  answers HTTP 400 "auto tool choice requires --enable-auto-tool-choice" (2026-12-18), so it is
  filtered by `NOT_CHAT` and reached through the `ocr` tool only. The live OpenCode CLI called the
  `ocr` tool on that PNG and returned `HELLO OCR 123`.
- `alias-mistral-large` was the one alias served by sglang, and its vocabulary had no off level:
  `reasoning_effort: "none"` is HTTP 400 (measured 2026-11-03, 2026-11-27 and 2026-12-09;
  `minimal`/`low`/`medium`/`high`/`xhigh`/`max` answer — the error text lists only low/medium/high,
  ignore that). It misreports itself as `1 validation error for Tool / function Field required`, so a
  400 that looks like a tool-schema bug on this alias is the effort word. That family is why
  `mistral` exists and it stays for Ergo (2026-12-14: minimal..max answer, none 500s). The alias
  flapped (404 on 2026-11-16, back on 11-22, stalled on completions once on 2026-12-09, recovered)
  and left the catalog on 2026-12-18; its successor `alias-mistral5-flash` is a different deployment
  with the `mistral5` family (minimal/low/high/max; none/medium/xhigh 400, the error lists only
  low/high/max).
- **One-shot model resolution uses the static provider list, not the live catalog.** `pi -p` and
  `--list-models` resolve `--model` before `refreshModels` runs (`main.js` creates the runtime with
  `allowModelNetwork: false`; only the interactive TUI refreshes from the network). An alias not in
  `FALLBACK_MODELS` is "not found", and pi fabricates a model by copying `providerModels[0]`
  (alias-code, qwen), including its effort map whose `off` is `"none"`. That was the 2026-11-27 red
  run (#29), not availability and not the edge cache. The adapter now restores `context.stored` and
  `publish({ persist })`es its live catalog, so after one online refresh a later process (including
  `-p`) resolves the live aliases with their real maps; a cold start still uses the static list.
- The SearXNG instance (`search.blablador.fz-juelich.de/search`) answers `q=…&format=json`
  anonymously — no auth header — as of 2026-11-16; `categories` and `time_range` are optional
  parameters. The clients were removed in 0.2.3 (issue #51) while the instance degraded and
  restored on 2026-12-22 (health probe passed); the endpoint itself was never affected by the
  removal.
- Token Generator key handoff (probed 2026-12-25, never approved): `POST /api/v1/key-requests`
  answers 201 with `request_id`, a hyphenated `user_code`, `approve_url`, `expires_in: 600` and
  `interval: 2`; `GET` on the same path answers 405; `POST /api/v1/key-requests/poll` answers 200
  `{"status":"pending"}`. Start and poll are proxied to the production generator only; the live
  suite keeps them as a NOTE, never an assertion, and never approves a request. `BLABLADOR_TOKEN_GENERATOR`
  overrides the base URL at call time (the prefilled form too, unlike upstream's fixed form URL).
- pi 1.10.0's standalone `pi auth login`, `pi auth check` and `pi auth print-api-key` run before
  extension loading (`runAuthCommand` builds a `ModelRuntime` without extension providers), so they
  cannot see the extension-registered Blablador provider. The interactive `/login blablador` inside a
  pi session uses the session runtime and is the supported route. OpenCode's integration `oauth`
  device-flow method was verified end to end on CLI v2.6.7: `opencode auth login <id> --method <id>`
  completes approval non-interactively, stores an active `oauth` credential with the key in `access`,
  and emits `credential.updated` plus `credential.switched`.

## Editing rules

- Change catalog rules once, in `packages/blablador-core`; bump its version and both hosts'
  pins in the same commit, publish core first. A fix that lands in one host adapter and not the
  other is how this repo was born — do not re-forget that.
- New family? No `EFFORT` entry is needed: since the 2026-12-22 unification every family shares
  the identity map. Add a `FAMILY` pattern only when a brand needs distinct behaviour (the Harmony
  hint, an effort guard) or to keep it out of the `generic` label; the pairing test still guards
  `FALLBACK_MODELS`. New unaliased chat model? `EXTRA_CHAT` + a `FALLBACK_MODELS` row
  (it's an allowlist; the shortcut comment there says when to flip). Descriptive prose ids join
  `EXTRA_CHAT` only, no seed row: they are not floor material, and an explicit `EXTRA_CHAT`
  entry outranks the `NOT_CHAT` name heuristic.
- The live merge keeps one alias per deployment (named-rate row first, then shortest id,
  `dedupeByRoot` in core): a deduped-out alias is unresolvable in both hosts until its twin
  drops. Do not move that rule into a host adapter.
- Host test suites deliberately do NOT re-test core's rules. If you feel the urge to duplicate
  an assertion into a host, that means the rule belongs in core — write it there.
- Keep comments to the one line that says *why* the code cannot show it. The existing comments
  encode measured facts and past 400s/401s; they are context, not decoration — keep their shape
  when you edit nearby code.

## Known open bits

- The repo stays under the personal account for now; a move to `HelmholtzAI-FZJ` was discussed with
  JSC and is not happening right now.
- The opencode live job pins the CLI from GitHub releases (`v2.5.1`); `opencode-ai` on npm tops out
  at the 1.19.x line. Bump the pin alongside `@opencode/plugin` when it drifts.
- The repo has a private past: it went public with 0.2.0 once JSC's docs were corrected, and the
  pre-monorepo `D3mianGianoz/pi-blablador` repo is archived. The full backstory is in the git log.
- Nothing else is waiting on a clever idea; if you find one, it probably belongs in a host.
