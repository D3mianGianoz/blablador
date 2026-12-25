# Changelog

Notable changes to the blablador packages. The monorepo releases in lockstep: a bump moves
`blablador-core` and both host pins in the same commit (publish core first, then the hosts).
Earlier releases (0.1.0 – 0.1.6) are on npm; see git history for details.

## 0.6.0

### Added
- **Recommended sampling defaults from model cards.** `blablador-core` exports
  `recommendedSampling(model, thinking)` (ported from `surak/blablador-ios`
  `shared/src/lib.rs`) with the published temperature/top_p pairs for Qwen4, Qwen3, DeepSeek V4/V4.1,
  gpt-oss and Kimi K2. Both hosts apply them only when the user set no temperature/top_p: pi sets
  per-thinking-level model `samplingParams`, OpenCode fills `temperature`/`topP` in its request
  sanitizer. Explicit user settings always win, and pre-sampling pi stored rows gain the defaults on
  restore. Kimi K2 deliberately uses a stricter generation guard than upstream's substring match,
  excluding K2.x cards from the Kimi-K2-Instruct recommendation.

### Changed
- All three packages move to 0.6.0 in lockstep (core plus both host pins).

## 0.5.0

### Added
- **One-click Blablador API keys** through the Token Generator device-code handoff. Both hosts
  open the approval page, show the short user code, poll with backoff and save the approved key
  through their own credential store; when the handoff is unavailable they fall back to the
  prefilled `/tokens/new` form.
- `blablador-core` now exports the shared handoff contract: `TOKEN_GENERATOR`,
  `tokenGenerator`, `today`, `dateFromUnix`, `tokenDescription`, `newTokenUrl`,
  `startKeyRequestBody`, `pollKeyRequestBody`, `formatUserCode`, `parseKeyRequestStart`,
  `parseKeyRequestPoll`, `nextInterval`, `isFinal`, `finalMessage`, `shortHost`, `keyName`,
  `startKeyRequest` and `pollKeyRequest`.
- pi's complete provider auth adds `/login blablador` (and `auth.apiKey.login`) with a
  `device_code` notification; OpenCode registers an integration `oauth` method named
  **Approve in browser** (`approval`), which stores the key as an active OAuth credential and
  refreshes the catalog through the existing credential watcher.

### Changed
- All three packages move to 0.5.0 in lockstep (core plus both host pins).

## 0.4.0

### Added
- **Web search is back** in all three packages, restoring what 0.2.3 removed (issue #51): the
  OpenCode plugin's `blablador` websearch provider, pi's `blablador_web_search` tool, and
  `blablador-core`'s `webSearch`, `SEARCH_URL` and `SearchResult`. The shared SearXNG instance
  answers healthily again (probed 2026-12-22); the code was parked at git tag `websearch-parked`
  and is re-applied here against the current shapes. In OpenCode it registers as one websearch
  option among others, never the default: opt in with `"websearch": { "provider": "blablador" }`.

### Changed
- **Every model now takes every reasoning level.** JSC unified the gateway on 2026-12-22 (measured:
  all 33 live chat aliases answered 200 for all seven `reasoning_effort` words), so `EFFORT` is one
  identity map shared by every family. Both pickers now offer `off`/`none` plus `minimal`..`max`
  for every model, including gpt-oss (`alias-fast`), Muse, DeepSeek and Mistral 5, which hid levels
  before, and a request for a previously hidden level is sent as its own name instead of clamped.
- pi's `off` level (and the default no-flag path) now sends `reasoning_effort: "none"` on every
  model: gpt-oss and Muse previously sent no field there, so their default reasoning behaviour
  changes with this release. The gateway accepts the word everywhere (same sweep).
- The per-family vocabulary tables in both READMEs are removed; the measured history stays in
  AGENTS.md. `FAMILY` keeps its patterns for the OpenCode Harmony hint (`oss`), the retired
  `20 - EVE` guard and the live-diff family diagnostic.
- **Catalog sync against the live `/v1/models`** (measured 2026-12-22): `alias-large` moves to the
  AWQ 940k Flash-Next root (the NVFP4 root no longer serves anything), `alias-eve` moves back to
  `eve-esa/EVE-Instruct` (the 12-18 serving root no longer serves), and the two dead roots leave
  `ROOTS`. The unaliased ids (`deepseek-v4.1-flash-at-hzdr`, the prose rows) are still served and
  stay in the floor and `EXTRA_CHAT`.

### Fixed
- **Mistral aliases no longer collapse their tool-call ids.** The openai-compatible driver rewrites
  tool-call ids to nine alphanumerics for any model id containing a Mistral brand word, so every
  `chatcmpl-tool-*` id became the same string and the next request failed with HTTP 400 "Duplicate
  tool call id" (issue #74). Brand-matching aliases now register under a neutral SDK model id that
  skips the rewrite, while the wire `body.model` keeps the real gateway alias and a reverse map
  resolves the neutral ids back for the reasoning and token hooks.

## 0.3.3

### Added
- `blablador-core` exports `DEFAULT_OCR_MODEL`, `MAX_OCR_IMAGE_BYTES`, `imageDataUrl` and `ocr`,
  calling `alias-ocr` through `/v1/chat/completions` with one image part.
- Both hosts register an `ocr` tool for local image files or `data:image/...` URLs, returning the
  OCR text/Markdown. `alias-ocr` is removed from the chat catalog (`NOT_CHAT`, vision and effort
  maps): it is OCR-only and rejects OpenCode's tool payload with HTTP 400 ("auto tool choice
  requires --enable-auto-tool-choice"). Image input is capped at 20 MiB and PDFs must be rendered
  to page images first.

### Changed
- Vision support is measured across every live chat deployment (2026-12-18 probes): both pickers
  now advertise image input for Qwen3.8/4, MedGemma, Kimi-K3.1-Pro, GLM-5.3-Flash, Muse-Spark,
  HyperArete, Apertus-v1.5-70B, both DeepSeek-V4.1-Flash deployments and `NemoChonk-Nano-95B-A7B-Preview`.
  Text-only or unusable roots record `vision: false`; `alias-mistral5-flash` returned HTTP 200 but
  guessed "White" for both a red and a blue PNG, and `alias-huge`/`alias-mimo-v2.6-flash` guessed
  wrong colours, so a 200 alone does not claim vision.
- The core live contract now prints a NOTE for any live chat root without a recorded vision decision,
  so a new deployment is noticed instead of silently staying text-only.
- JSC's 2026-12-18 model-name harmonization is reflected in the catalog: the offline floor points
  `alias-code` at the Qwen4-35B-A3B deployment and `alias-eve` at `EVE-Instruct/serving`, and the
  leading numbers are gone from the descriptive ids.
- `alias-code`, `alias-qwen4-35b`, `alias-eve` and the new `alias-qwen3.8-flash-next-940k` take
  every `reasoning_effort` word (measured 2026-12-18), so the `qwen-code` and `eve` families are
  gone and those aliases join `permissive`.
- New `mistral5` family for `alias-mistral5-flash`: minimal/low/high/max answer, `none`, `medium`
  and `xhigh` return HTTP 400. The `mistral` family stays for Ergo.

## 0.3.1

### Changed
- **Breaking for alias selection:** the live merge keeps one alias per deployment (named-rate row
  first, then shortest id), so the pickers in both hosts no longer list the duplicate aliases
  (`alias-qwen3.8-flash-next`, `alias-qwen38-27b`, `alias-apertus-70b`, `alias-aleph-kolibri-1`,
  `alias-hyper-arete`, `alias-mimo-v2.6-pro`, `alias-hyperqwen-27b`, `alias-kimi-k31-pro` against
  today's gateway). A deduped-out alias reappears automatically once its twin stops being served;
  pin the alias you need in your config if a repoint would break it.
- The two `EXTRA_CHAT` prose rows show in both pickers as their deployment root
  (`Qwen3.8-Flash-Next-AWQ-W4A16`, `Qwen4-35B-A3B`): the selling text after the dash is
  description, not identity, and the id keeps the full prose for matching.
- pi's picker rows stop doubling the alias: pi's selector prints the model id itself and appends
  the name only when it adds words the id lacks, so the name pi receives is now the deployment
  root alone. Rows read `alias-code (Qwen/Qwen3.8-27B-FP8)`; OpenCode's label (`root (alias)`)
  is unchanged, and the typed id stays the leading word in both hosts.

### Added
- `EXTRA_CHAT` gains the two unaliased deployments `Qwen 3.8 Flash Next 125B - strong general
  model, ~940k context` (the AWQ 940k build) and `Qwen 4 35B - very fast everyday chat, code &
  images, 256k context` (the non-FP8 build), reachable through their descriptive ids. Descriptive
  ids are not contracts: JSC can reword them at any time, and an id then drops out of the picker
  on its own. An explicit `EXTRA_CHAT` entry now outranks the `NOT_CHAT` name heuristic, because
  the Qwen4 prose contains the word "images".
- Both prose rows are measured, not guessed: they take all seven `reasoning_effort` words (the
  `permissive` family, unlike the qwen aliases on the same deployments) and their roots answer a
  red-PNG prompt, so both pickers show image input for them.

## 0.3.0

### Changed
- The offline catalog is a six-model floor of documented stable aliases and named rate-limit rows.
  Experimental aliases are discovered live; a cold pi one-shot cannot reliably resolve them before
  an interactive refresh persists the live catalog. Confirmed roots fill missing context windows
  and propagate vision support to new aliases.
- `FAMILY` maps `alias-ergo` to the mistral vocabulary and `alias-bienenelfe-1.1` to permissive,
  both measured 2026-12-14; the live drift NOTE no longer lists them as family gaps.

### Added
- `rateBucket` identifies the named chat rate-policy rows; other model strings use `default`.
- `diffCatalog` compares the offline seed against a live catalog and reports dead seed rows, new
  live ids, moved roots/windows and ids with no family match; the live suite prints it as a NOTE.

## 0.2.3

### Removed
- **Breaking:** web search is gone from all three packages: the OpenCode plugin's `blablador`
  websearch provider, pi's `blablador_web_search` tool, and `blablador-core`'s `webSearch`,
  `SEARCH_URL` and `SearchResult`. The shared SearXNG instance has returned degraded results since
  at least 2026-12-11 (upstream engines suspended or rate-limited; only bing answers, and
  erratically), so it is not trustworthy as a search backend (issue #51). OpenCode users pick a
  built-in provider instead (exa, firecrawl and parallel answer without a key; tavily needs one);
  if you explicitly set `blablador` as the websearch provider, change the setting to another one.
  pi users install an extension such as `pi-web-access`. The removed code is parked at git tag
  `websearch-parked`; restore it with `git checkout -p websearch-parked -- packages/...` if the
  instance recovers.
- The catalog stopped tracking ids JSC has shown are not contracts: the descriptive
  `Swift-Qwen3.8-27b` row is gone (Swift-1.5 stays in the picker through its stable
  `alias-qwen38-quick`), along with the Qwen 3.8-Flash-Next AWQ 940k descriptive row and the dead
  `alias-qwen3.8-27b`. JSC's guide gives descriptive names the slow `default` rate-limit bucket and
  swaps them without notice; `/v1/models` is the source of truth. The live checks keep asserting
  the four stable aliases.

## 0.2.2

### Changed
- `EFFORT` follows the alias, not the weights. Probing every live chat model on 2026-12-09 showed
  `alias-code` and `alias-qwen38-27b` share `Qwen/Qwen3.8-27B-FP8` yet accept different words, so
  `qwen` keeps none/low/medium/xhigh and the new `qwen-code` family takes none/low/high/xhigh
  (`alias-code`, both Qwen4 deployments). `eve` is none/high, `ocr` stops at `high`; `20 - EVE`
  rejects every word, and `hyperqwen`/`apertus` take all of them.

### Fixed
- The chat catalog no longer lists the room-mapper aliases `alias-visual-geometry` and its
  `-omega` twin: they pass the `alias-*` allowlist but only answer to commands.
- pi's catalog refresh is bounded at 10s. Node fetch has no default timeout, so a gateway that
  accepted the connection and never answered used to stall the action that triggered the refresh;
  a timeout now keeps the cached catalog.

## 0.2.1

### Fixed
- pi: `pi install npm:pi-blablador` now loads. The host packages were optional peers with version
  ranges, so pi neither installed them nor mapped its own modules for them, and the adapter's
  `@earendil-works/pi-ai/api/openai-completions` import (never aliased by the loader) died with
  `Cannot find module`. They are now required peers with the `"*"` range pi's package contract
  asks for, and the code imports only aliased entrypoints: `@earendil-works/pi-ai`,
  `@earendil-works/pi-ai/compat` and `typebox` for the schema helper (pi-ai stopped exporting
  `Type` after 1.4).

## 0.2.0

### Changed
- Every `EFFORT` map now sends each word the backend accepts as itself, and hides a level the
  backend rejects (`null`): the pickers offer only the real vocabulary, and pi clamps a request for
  a hidden level to the nearest available one. Measured against the live gateway on 2026-12-09:
  qwen takes none/low/high/xhigh (medium and max now 400), the kimi alias now takes medium, and the
  five descriptive-id aliases (`alias-huge`, `alias-glm-5.3-flash`, both mimo aliases,
  `alias-aleph-kolibri-1`) take every word and share the `permissive` family.

### Added
- The 940k `Qwen3.8-Flash-Next` AWQ build as a selectable chat model under its descriptive id
  (`90 - Qwen 3.8-Flash-Next-125B-AWQ-W4A16 on Juwels Booster - …`). The aliases
  `alias-large`/`alias-qwen3.8-flash-next` route to the 262k NVFP4 deployment (measured
  2026-11-27), so the descriptive id is the only way to reach the 940k window; it drops out again
  if JSC repoints it.
- `displayName` shows the model name out of a descriptive deployment id instead of the queue number
  and prose.
- The repo goes public: `repository` and `homepage` are back in the package manifests and the
  trimmed README prose is restored. This is the first release published with provenance
  attestation.

### Fixed
- pi: a rejected PAT now surfaces as the re-login hint (`/login blablador` or
  `BLABLADOR_API_TOKEN`) instead of a raw `401: Invalid API key` at generation time; non-auth
  errors (400, …) pass through untouched.

## 0.1.6

### Added
- A `rerank` tool (pi + OpenCode) backed by `POST /v1/rerank` (default `alias-qwen3-4b-reranker`).
  Documents come back re-ordered best-first with their scores; the shared call lives in
  `blablador-core` (`rerank`). `/v1/score` stays unexposed — one document is a one-element rerank.
- `count_tokens` accepts an optional `reserve` that replaces the default output headroom, for a
  caller that knows its output/thinking budget.

### Fixed
- Bio-generator aliases are excluded from the chat catalog (`NOT_CHAT`).
- pi restores the last online catalog from pi's model store before resolving `--model`, and persists
  every live fetch. One-shot runs (`pi -p`, `--list-models`) now see live-only aliases with their real
  effort maps instead of fabricating them from the fallback's first row.
- The live `thinking off` check runs on `alias-fast` and no longer skips. The red runs since
  2026-11-16 were a synthetic fallback model inheriting qwen's `off:"none"`, not the alias being down
  (#29); the check had been testing the wrong model's map.

## 0.1.5

### Added
- A `web_search` tool (pi) and websearch provider (OpenCode) backed by Blablador's anonymous SearXNG
  instance (`search.blablador.fz-juelich.de`). No extra key needed; the search logic is shared through
  `blablador-core` (`webSearch`). OpenCode only adopts it when no websearch provider is configured.
- A `count_tokens` tool (pi + OpenCode) backed by the gateway's `POST /tokenize` endpoint. It counts
  a text against a model's context window (defaulting to the current model) before you spend a chat
  request — an over-long prompt 400s, and the 400 still costs a request. Shared through
  `blablador-core` (`tokenize`). The endpoint is implemented per backend: for a model whose backend
  has none (the 1M deployments on 2026-11-16) the tool says so instead of returning a count.

### Fixed
- Namespaced the Pi `web_search` tool as `blablador_web_search`, avoiding collisions with
  `pi-web-access` and other extensions that already register `web_search`.
- Added an OpenCode Mistral compatibility experiment that bypasses tool-ID truncation and the
  synthetic assistant bridge for `alias-mistral-large`, while preserving the real gateway alias
  in requests and reversing that neutral SDK ID for reasoning and token-count hooks.
- Dropped `alias-mistral-large` from the offline fallback catalog. The alias is no longer served by
  the gateway (it 404s), so it should not be selectable offline. It reappears automatically via the
  live `/v1/models` merge when JSC re-deploys it; the `mistral` family and effort map are kept.
- The `mistral` family now maps the `high` thinking level to `xhigh`. The measured sglang vocabulary
  is `low`/`medium`/`xhigh`/`max`; `high` is not an accepted word on that backend.
