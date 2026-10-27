# AGENTS.md — blablador-core

You are working in the shared catalog contract for the two Blablador (Helmholtz / JSC) host
plugins: [pi-blablador](https://github.com/D3mianGianoz/pi-blablador) and
[opencode-blablador](https://github.com/D3mianGianoz/opencode-blablador). Read this before
touching anything. The whole point of this repo is: **one source of truth, two thin adapters.**

## What this is

`index.js` is everything both hosts agree on about the Blablador gateway: the fallback catalog,
family patterns, per-family `reasoning_effort` vocabularies, the live `/v1/models` merge, token
trimming, output caps. Pure functions and frozen data. No I/O beyond `fetchLiveModels` (one
`GET /v1/models`, throws on anything unhealthy).

## What this is NOT — the line that must not move

Host policy stays in the hosts, on purpose. Do not move any of it in here, and do not let it leak:

- caches, refresh TTLs, `force` / `allowNetwork`, last-good retention, fallback-on-failure
- OpenCode's variants/`http.request` auth trim/credential watcher
- pi's refresh wiring, its `off` level name (core spells the same level `none`; the pi adapter
  remaps the key — do not "unify" the spelling)

One host inheriting the other's behaviour is the bug this layout exists to prevent.

## Hard constraints

- **Plain ESM JS, no build step, zero dependencies.** Pi loads it through `jiti`, OpenCode's
  plugin loader imports it directly; both want `index.js` as authored. Never add TypeScript
  source, a bundler, or a dependency for a few lines.
- **`index.d.ts` is hand-written and must stay in sync** with the runtime exports.
  `test/logic.test.mjs` fails the drift, so you can rename freely — the test tells you.
- Hosts pin an **exact version**. Publish order when rules change: core first, then the hosts.
  Local dev against an unpublished checkout: `ln -sfn ../blablador-core node_modules/blablador-core`
  in the host repo.

## Tests

- `npm test` — offline, no token, no network. CI and `prepublishOnly` run only this. It must
  stay network-free.
- `npm run test:live` — the only test that proves the real gateway still behaves the way both
  hosts assume. Needs `BLABLADOR_API_TOKEN` (a Helmholtz Codebase GitLab PAT, `read_user`);
  skips with exit 0 without it. CI runs it weekly + on demand (`live.yml`), never per-push:
  it costs real calls.

## Gateway facts (measured, not from the docs — trust these over guesses)

- `/v1/models` carries no capability metadata and JSC says the alias set comes and goes without
  notice. Roots identify families: `alias-code` is a Qwen its id never admits; a wrong family
  sends a wrong `reasoning_effort` and the backend answers HTTP 400. That is why `EFFORT` exists
  per family and `FAMILY` matches root-first.
- **Bad-token answers are not assertable.** The edge cache keys on the Authorization header and
  has served HTTP 200 (full catalog, even completions) for garbage tokens while 401-ing other
  strings. Never write a test that requires a bad token to fail; `test/api.mjs` keeps that path
  as a NOTE for a reason.
- Whitespace in a token is exactly what the gateway 401s on — `resolveToken` trims every path in
  both hosts. Keep it that way.
- The real output ceiling is 16,384 (`MAX_OUTPUT`); larger requests 400. `outputCap` shrinks the
  cap for windows smaller than the ceiling so the prompt keeps room. Do not "simplify" it back
  to a constant.
- Windows and roots in `FALLBACK_MODELS` were measured against the gateway (pi-blablador README
  has the probe trick), never copied from the guide — the guide is unverified against the live
  gateway.

## Editing rules

- Change catalog rules **here**, once; then bump and republish, then bump the hosts. A fix that
  lands in one host adapter and not the other is how this repo was born — do not re-forget that.
- New family? Add a `FAMILY` pattern + an `EFFORT` entry. New unaliased chat model? `EXTRA_CHAT`
  + a `FALLBACK_MODELS` row (it's an allowlist; the shortcut comment there says when to flip).
- Host test suites deliberately do NOT re-test this package's rules. If you feel the urge to
  duplicate an assertion into a host, that means the rule belongs here — write it here.
- Keep comments to the one line that says *why* the code cannot show it. The existing comments
  encode measured facts and past 400s/401s; they are context, not decoration — keep their shape
  when you edit nearby code.

## Known open bits

- Versioned `0.1.0` and **not yet published** (needs `npm login` on the owner's account). Until
  it is on the registry, the hosts resolve it via a `node_modules/blablador-core` symlink and
  their `npm ci` fails on the missing lockfile entry. Publish here, then `npm install` in each
  host and commit the refreshed locks — that is the whole unblock.
- Nothing else is waiting on a clever idea; if you find one, it probably belongs in a host.
