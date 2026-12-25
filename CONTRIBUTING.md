# Contributing

Thanks for helping improve Blablador support for coding agents. Bug reports, fixes, and
documentation changes are welcome.

## Where to start

- **Found a bug?** Open a [bug report](https://github.com/D3mianGianoz/blablador/issues/new?template=bug.yml)
  with the exact request and the gateway's answer. Redact tokens from logs and payloads.
- **Problem with the gateway itself?** Alias availability, effort-level errors, and token or rate-limit
  issues belong with JSC at [ai-support@fz-juelich.de](mailto:ai-support@fz-juelich.de); the issue
  config links their API guide.
- **Have an idea?** Open an issue before a large change so the shape can be agreed first.
- **Security issue?** Follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## Development

Requires Node.js 22 or later (`pi-blablador` needs 22.18 or later).

```sh
npm install        # one root lockfile; the workspace links core into both hosts
npm test           # all three offline suites: no token, no network
npm run typecheck  # the two TypeScript packages
npm run test:live  # real-gateway contracts; needs BLABLADOR_API_TOKEN
```

The offline suites must stay network-free. The live suites make real gateway calls and need a
Blablador API token from the [Token Generator](https://token.blablador.fz-juelich.de); the
opencode suite also needs the `opencode` binary on PATH and skips without it, and the pi suite
spawns the `pi` CLI (override with `PI_BIN`). See [SECURITY.md](SECURITY.md) for keeping the token
out of commits and issues.

To point a local OpenCode at the built opencode-blablador plugin, `"plugins": ["./dist"]` in
`packages/opencode-blablador/opencode.jsonc` does it: a path plugin entry must be a directory (a
`.ts` file path is ignored with a warning), and relative paths resolve against the config file's
directory.

Read [AGENTS.md](AGENTS.md) before changing catalog rules or adapter behavior. Catalog rules live in
`packages/blablador-core` only, and both hosts stay thin.

## Pull requests

- Branch from `main` and keep the change focused.
- Link the issue the change addresses, or say why there is none.
- Use a Conventional Commits title (`feat:`, `fix:`, `docs:`, and so on).
- Add or update tests for behavior changes.
- Make sure `npm test` and `npm run typecheck` pass.
- Fill in the pull request template; explain what you tested live if the change touches the gateway.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
