# Changelog

Notable changes to the blablador packages. The monorepo releases in lockstep: a bump moves
`blablador-core` and both host pins in the same commit (publish core first, then the hosts).
Earlier releases (0.1.0 – 0.1.3) are on npm; see git history for details.

## 0.1.4 (unreleased)

### Added
- A `web_search` tool (pi) and websearch provider (OpenCode) backed by Blablador's anonymous SearXNG
  instance (`search.blablador.fz-juelich.de`). No extra key needed; the search logic is shared through
  `blablador-core` (`webSearch`). OpenCode only adopts it when no websearch provider is configured.

### Fixed
- Dropped `alias-mistral-large` from the offline fallback catalog. The alias is no longer served by
  the gateway (it 404s), so it should not be selectable offline. It reappears automatically via the
  live `/v1/models` merge when JSC re-deploys it; the `mistral` family and effort map are kept.
- The `mistral` family now maps the `high` thinking level to `xhigh`. The measured sglang vocabulary
  is `low`/`medium`/`xhigh`/`max`; `high` is not an accepted word on that backend.
