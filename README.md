# blablador

[Blablador](https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_api_access/) (Helmholtz /
JSC) gateway support for coding agents: one shared catalog contract and the two host adapters
that use it, in one npm-workspaces monorepo.

Blablador itself is a service operated by JSC; these packages are client adapters. For service
issues, see [What Blablador is (and is not)](https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_about)
and contact [ai-support@fz-juelich.de](mailto:ai-support@fz-juelich.de).

| package | what it is |
|---|---|
| [`blablador-core`](packages/blablador-core) | the catalog contract — pure ESM, zero deps, the single source of truth |
| [`pi-blablador`](packages/pi-blablador) | Pi provider adapter |
| [`opencode-blablador`](packages/opencode-blablador) | OpenCode plugin adapter |

Users install the host packages (`pi install npm:pi-blablador`, OpenCode's `opencode-blablador`);
published hosts resolve `blablador-core` from the npm registry.

## Development

```sh
npm install        # one root lockfile; the workspace links core into both hosts
npm test           # all three offline suites — no token, no network
npm run typecheck  # the two TypeScript packages
npm run test:live  # real-gateway contracts; needs BLABLADOR_API_TOKEN, CI gates on the secret
```

Catalog rules change in `blablador-core` only — see [AGENTS.md](AGENTS.md).

## Releasing

`npm publish -w blablador-core` first, then the hosts that want the change: consumers resolve the
core from the registry, so it must be there before a host that depends on it is installed. Each
package ships its own README, license, and `prepublishOnly` gate.

## Community

- [Contributing](CONTRIBUTING.md)
- [Accessibility](ACCESSIBILITY.md)
- [Security policy](SECURITY.md)
- [License](LICENSE)
