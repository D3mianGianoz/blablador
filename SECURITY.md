# Security Policy

## Reporting a vulnerability

Report security vulnerabilities privately through
[GitHub's private vulnerability reporting](https://github.com/D3mianGianoz/blablador/security/advisories/new),
not in a public issue. Include the affected package and version, reproduction steps, and impact.

Never paste a real `BLABLADOR_API_TOKEN`, Authorization header, or other credential into an issue,
report, or log. If a token is exposed, rotate or revoke it in the
[Blablador Token Generator](https://token.blablador.fz-juelich.de) and replace it.

## Scope

This policy covers the code and workflows in this repository and the published `blablador-core`,
`pi-blablador`, and `opencode-blablador` packages. For Blablador service issues, such as
availability, tokens, aliases, or rate limits, contact JSC at
[ai-support@fz-juelich.de](mailto:ai-support@fz-juelich.de).

## Supported versions

Security fixes go into the latest published release of each package.
