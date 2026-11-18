# Changelog

Notable changes to the blablador packages. The monorepo releases in lockstep: a bump moves
`blablador-core` and both host pins in the same commit (publish core first, then the hosts).
Earlier releases (0.1.0 – 0.1.3) are on npm; see git history for details.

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
