# blablador-core

Shared [Blablador](https://blablador.fz-juelich.de) (Helmholtz / JSC) catalog contract for
coding-agent adapters. The two hosts that use it are
[pi-blablador](https://github.com/D3mianGianoz/blablador/tree/main/packages/pi-blablador) and
[opencode-blablador](https://github.com/D3mianGianoz/blablador/tree/main/packages/opencode-blablador);
before this package each carried its own copy of the catalog rules and they could drift silently.

Plain ESM with no build step and no dependencies, so Pi's `jiti` extension loader and OpenCode's
plugin loader both import `index.js` directly. `index.d.ts` is the hand-written type surface.

## Usage

```js
import { FALLBACK_MODELS, fetchLiveModels, resolveToken, outputCap } from "blablador-core";
```

## Exports

| Export | Role |
|---|---|
| `FALLBACK_MODELS`, `ROOTS`, `VISION`, `supportsVision`, `visionRecorded`, `EXTRA_CHAT`, `NOT_CHAT` | the offline floor, measured deployments, and chat/vision rules |
| `EFFORT`, `familyOf` | `reasoning_effort` maps: one identity vocabulary for every family since the 2026-12-22 unification; `familyOf` labels the brand for host behaviour |
| `rateBucket` | named chat policy row or `default`; manually synchronized with JSC's rate-limit guide |
| `displayName` | picker row label: the deployment root by default; `rootFirst` (OpenCode, which never prints the id separately) packs `root (id)`; the alias alone when there is no distinct root; the model name out of a descriptive deployment id |
| `mergeLiveModels`, `fetchLiveModels` | live `/v1/models` filtering, root/window merge, one alias per deployment |
| `SEARCH_URL`, `webSearch` | anonymous SearXNG search, normalized for the host tool/websearch shapes |
| `tokenize` | gateway `POST /tokenize` (on the root, not `/v1`): real token count plus the model's context ceiling |
| `DEFAULT_RERANK_MODEL`, `rerank` | gateway `POST /v1/rerank`: rerank documents against a query, the guide's 4B reranker by default |
| `DEFAULT_OCR_MODEL`, `MAX_OCR_IMAGE_BYTES`, `imageDataUrl`, `ocr` | gateway OCR through `/v1/chat/completions` (`alias-ocr`), plus supported-image data-URL encoding |
| `resolveToken` | normalize a stored or env token the same way in both hosts |
| `outputCap` | keep the output limit under the window so the prompt has room |

**Host policy stays in each adapter, on purpose.** Caches, TTLs, `allowNetwork`, `force`, last-good
retention and fallback-on-failure differ between Pi and OpenCode and must not be unified here.
Each adapter imports these pure functions and keeps its own refresh logic on top.

## Tests

```sh
npm test          # network-free catalog contract — what CI and prepublish run
npm run test:live # direct /v1/models contract, needs BLABLADOR_API_TOKEN, skips when absent
```

The live suite is the only test that proves discovery, auth and the shared search call work
against the real service; the host suites can pass on the bundled fallback when `/v1/models` is
broken, so those assertions live here and nowhere else.

## Publishing

The hosts pin an exact version of this package and move the pin in the same commit as the version
bump: publish core first, then the hosts that want the change. Releases are tag-triggered; the
flow is in the [monorepo README](https://github.com/D3mianGianoz/blablador/blob/main/README.md#releasing).

MIT licensed.
