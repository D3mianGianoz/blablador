<p align="center">
  <a href="https://blablador.fz-juelich.de">
    <img src="packages/opencode-blablador/assets/blablador.svg" alt="Blablador" width="76">
  </a>
</p>

# blablador

[![OpenCode](https://img.shields.io/npm/v/opencode-blablador?label=OpenCode)](https://www.npmjs.com/package/opencode-blablador)
[![Pi](https://img.shields.io/npm/v/pi-blablador?label=Pi)](https://www.npmjs.com/package/pi-blablador)
[![core](https://img.shields.io/npm/v/blablador-core?label=core)](https://www.npmjs.com/package/blablador-core)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Blablador](https://blablador.fz-juelich.de) is a research LLM service run by JSC (Forschungszentrum
Jülich) for Helmholtz: a rotating set of open models behind an OpenAI-compatible API. These packages
register it with your coding agents, with the live model catalog, measured context windows, and
the full reasoning-level ladder.

## Install

OpenCode (v2):

```bash
opencode plugin add opencode-blablador
```

Pi:

```bash
pi install npm:pi-blablador
```

Then authenticate with a key from the [Blablador Token
Generator](https://token.blablador.fz-juelich.de), either through `/connect` (OpenCode) or `/login`
(Pi), or by exporting `BLABLADOR_API_TOKEN`. Each package's README covers setup, auth, the tool set,
and the measured context and reasoning tables:
[`opencode-blablador`](packages/opencode-blablador) · [`pi-blablador`](packages/pi-blablador).

## Check it works

- **OpenCode:** once a key is set, **Blablador** appears in the model picker.
- **Pi:** `pi --list-models blablador` lists the models (the bundled fallback on a cold start);
  a 401 on a small `pi -p` request means the key is missing or expired.

## What you get

- **A live catalog.** The `alias-*` models JSC serves change without notice, so the
  adapters refresh `/v1/models` and keep a bundled fallback for cold starts.
- **Context windows that are real.** The fallback floor spans 131,072 up to 1,048,576 tokens,
  measured against the gateway, instead of a blanket 98k cap.
- **Reasoning levels that don't 400.** Every model offers the full ladder (off/none plus
  minimal..max); JSC unified the effort vocabularies on 2026-12-22.
- **The output ceiling the gateway enforces** (16,384 tokens), shrunk per model so prompt plus
  output always fits the window.
- **Tools beyond chat**, registered by both adapters: web search through Blablador's anonymous
  SearXNG instance (a Pi tool; an opt-in OpenCode websearch provider), `count_tokens` to check a
  prompt fits, `rerank` to rank passages, and `ocr` to read text from an image.

## One repo, both adapters

Blablador lives in a single npm-workspaces monorepo so the Pi and OpenCode integrations share one
catalog contract and can't drift apart:

| package | what it is |
|---|---|
| [`blablador-core`](packages/blablador-core) | the catalog contract: pure ESM, zero deps, the single source of truth |
| [`pi-blablador`](packages/pi-blablador) | Pi provider adapter |
| [`opencode-blablador`](packages/opencode-blablador) | OpenCode plugin adapter |

Install the host packages above; published hosts resolve `blablador-core` from the npm registry.

### Build your own adapter

`blablador-core` is host-agnostic: family patterns, the shared `reasoning_effort` map, the
live `/v1/models` merge, token trimming, output caps. It is plain ESM with zero dependencies. If you
want Blablador in a coding tool or agent not covered here, build that adapter on top of it instead of
re-deriving the catalog by hand. Contributions and new adapters are welcome; start with
[CONTRIBUTING.md](CONTRIBUTING.md).

## Development

```sh
npm install        # one root lockfile; the workspace links core into both hosts
npm test           # all three offline suites, no token, no network
npm run typecheck  # the two TypeScript packages
npm run test:live  # real-gateway contracts; needs BLABLADOR_API_TOKEN, CI gates on the secret
```

Catalog rules change in `blablador-core` only; see [AGENTS.md](AGENTS.md).

## Releasing

Releases ship themselves: push a `blablador-core@X`-style tag on `main` and `publish.yml`
publishes core first, then the hosts that want the change; versions already on the registry are
skipped. Version bumps move the core version and both host pins in the same commit; see
[AGENTS.md](AGENTS.md) for the rules. Each package ships its own README, license, and
`prepublishOnly` gate.

## Community

- [Contributing](CONTRIBUTING.md)
- [Accessibility](ACCESSIBILITY.md)
- [Security policy](SECURITY.md)
- [License](LICENSE)

---

Blablador itself is a service operated by JSC; these packages are client adapters. For service
issues, see [What Blablador is (and is not)](https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_about)
and contact [ai-support@fz-juelich.de](mailto:ai-support@fz-juelich.de).
