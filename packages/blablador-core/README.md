# blablador-core

Shared [Blablador](https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_api_access/)
(Helmholtz / JSC) catalog contract for the two host plugins:

- **[pi-blablador](https://github.com/D3mianGianoz/blablador/tree/main/packages/pi-blablador)** — the Pi provider
- **[opencode-blablador](https://github.com/D3mianGianoz/blablador/tree/main/packages/opencode-blablador)** — the OpenCode plugin

Before this package both hosts carried their own copy of the model catalog, the family/effort
maps, the `/v1/models` merge and the fetch. One new alias or effort change meant editing two
repos, two test suites and two releases, and they could drift silently. This package is the single
place those rules live.

## What lives here (and what does not)

Pure catalog logic and the gateway calls both hosts share:

| Export | Role |
|---|---|
| `FALLBACK_MODELS`, `ROOTS`, `VISION`, `supportsVision`, `visionRecorded`, `EXTRA_CHAT`, `NOT_CHAT` | the offline floor, measured deployments, and chat/vision rules |
| `EFFORT`, `familyOf` | `reasoning_effort` maps: one identity vocabulary for every family since the 2026-12-22 unification; `familyOf` labels the brand for host behaviour |
| `recommendedSampling` | model-card temperature/top_p defaults per family and thinking state (`RecommendedSampling`); null when the card publishes none |
| `rateBucket` | named chat policy row or `default`; manually synchronized with JSC's rate-limit guide |
| `displayName` | picker row label: the deployment root by default (pi's row prints the id itself); `rootFirst` (OpenCode, which never prints the id separately) adds the alias in parens; the alias alone when there is no distinct root; the model name out of a descriptive deployment id |
| `mergeLiveModels`, `fetchLiveModels` | live `/v1/models` filtering, root/window merge, one alias per deployment |
| `SEARCH_URL`, `webSearch` | anonymous SearXNG search, normalized for the host tool/websearch shapes |
| `tokenize` | gateway `POST /tokenize` (on the root, not `/v1`): real token count plus the model's context ceiling |
| `DEFAULT_RERANK_MODEL`, `rerank` | gateway `POST /v1/rerank`: rerank documents against a query, the guide's 4B reranker by default |
| `DEFAULT_OCR_MODEL`, `MAX_OCR_IMAGE_BYTES`, `imageDataUrl`, `ocr` | gateway OCR through `/v1/chat/completions` (`alias-ocr`), plus supported-image data-URL encoding |
| `resolveToken` | normalize a stored or env token the same way in both hosts |
| `outputCap` | keep the output limit under the window so the prompt has room |
| `TOKEN_GENERATOR`, `tokenGenerator`, `today`, `dateFromUnix`, `tokenDescription`, `newTokenUrl`, `startKeyRequestBody`, `pollKeyRequestBody`, `formatUserCode`, `parseKeyRequestStart`, `parseKeyRequestPoll`, `nextInterval`, `isFinal`, `finalMessage`, `shortHost`, `keyName`, `startKeyRequest`, `pollKeyRequest` | Token Generator key handoff: pure parsers/bodies/backoff/names and the two generator calls; polling UX and credential storage stay in the hosts |

**Host policy stays in each adapter, on purpose.** Caches, TTLs, `allowNetwork`, `force`, last-good
retention and fallback-on-failure differ between Pi and OpenCode and must not be unified here —
that would make one host silently inherit the other's behaviour. Each adapter imports these pure
functions and keeps its own refresh logic on top.

## Usage

```js
import { FALLBACK_MODELS, fetchLiveModels, resolveToken, outputCap } from "blablador-core";
```

Plain ESM with no build step and no dependencies, so Pi's `jiti` extension loader and OpenCode's
plugin loader both import `index.js` directly. `index.d.ts` is the type surface for TypeScript
hosts.

## Tests

```sh
npm test          # network-free catalog contract — what CI and prepublish run
npm run test:live # direct /v1/models contract, needs BLABLADOR_API_TOKEN, skips when absent
```

The offline suite is the shared invariants. The live suite is the **only** test that proves
discovery, auth, and the shared search call work against the real service — the host suites can pass
on the bundled fallback when `/v1/models` is broken, so the direct assertions live here and nowhere
else.

## Relationship to the hosts

Both host adapters live beside this package in the
[blablador monorepo](https://github.com/D3mianGianoz/blablador) and pin an exact version of this
package, so `npm install` at the repo root links this package into them —
no symlinks. Published hosts resolve this package from the npm registry, so the publish order
when the catalog changes is: this package first, then the hosts that want the change, with both
host pins bumped in the same commit as the version bump.

## What was checked

`npm test`: offline checks — catalog invariants (unique, chat-only, window > output,
`>= MIN_CATALOG`), required ids, the `none`/`off` level spelling both hosts depend on, the merge
fixture, `resolveToken` trimming and precedence, and `outputCap` on shrunken windows. The live
contract runs weekly (and on demand) via `.github/workflows/live.yml` once a `BLABLADOR_API_TOKEN`
repo secret is set. Note the gateway's bad-token answer is not assertable (it varies by edge-cache
state), so `test/api.mjs` treats that path as a NOTE and proves auth only through checks that do hold.
