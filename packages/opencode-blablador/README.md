# opencode-blablador

Blablador provider plugin for [OpenCode](https://opencode.ai) v2: it registers the Helmholtz / JSC
[Blablador](https://blablador.fz-juelich.de) gateway, a rotating set of open models behind an
OpenAI-compatible API, with the models, context ceilings and reasoning levels the service actually
supports.

- **All chat aliases**, with a six-model fallback catalog and live `/v1/models` discovery.
- **Measured context windows**: the fallback floor spans 131,072 up to 1,048,576 tokens,
  measured against the gateway, instead of a blanket 98k cap.
- **16,384-token output ceiling**, matching the gateway limit that otherwise causes HTTP 400s.
- **Reasoning variants for every level**: the gateway unified its effort vocabularies on
  2026-12-22, so every model offers none plus minimal..max.
- **Tools beyond chat**: `count_tokens`, `rerank` and `ocr`, plus web search through Blablador's
  anonymous SearXNG instance with no extra key.
- **Env or `/connect` authentication**, with no plaintext token in the config file.

Uses OpenCode's native `@opencode/ai/providers/openai-compatible` driver for streaming and tools.

## Requirements

OpenCode v2 with `@opencode/plugin` 2.1.4 or newer, Node.js 22 or newer.

## Install

```bash
opencode plugin add opencode-blablador
```

Or add it to `opencode.jsonc`:

```jsonc
{
  "plugins": ["opencode-blablador"]
}
```

## Authenticate

Either store a token through OpenCode (`/connect` -> Blablador -> API key), or export it before
starting OpenCode:

```bash
export BLABLADOR_API_TOKEN="blablador-..."
```

Create a key at the [Blablador Token Generator](https://token.blablador.fz-juelich.de); old
Helmholtz Codebase tokens still work until October 2027.

The provider is auto-activated once OpenCode can see a credential. Discovery and requests use the
stored `/connect` key when one exists and the env var otherwise; keys are trimmed, because a
pasted token with surrounding whitespace is what the gateway 401s on. On first load the plugin
queries `/v1/models` with that credential; if discovery fails or returns fewer than five chat
models, the bundled catalog is used and a warning is logged. A later failure keeps the current
catalog. Switching the credential re-runs discovery without a restart.

## Use

Select **Blablador** in the model picker. Rows read `<deployment> (<alias>)`, and the live merge
keeps one alias per deployment (the named-rate row wins a collision), so the list matches what the
gateway serves right now. Every model exposes the full variant ladder, none plus minimal..max;
picking no variant leaves the field unset, so the backend default applies. The output cap is
at most 16,384 tokens, including reasoning tokens.

## Tools

- **Web search** — Blablador's anonymous SearXNG instance, registered as one websearch option
  among others, never the default: opt in with `"websearch": { "provider": "blablador" }` in
  `opencode.jsonc`. Results are capped at six, with title, URL and snippet.
- **`count_tokens`** — sends a text to the gateway's `/tokenize` endpoint and returns the token
  count plus the model's context ceiling, defaulting to the current model. Check a prompt fits
  before spending a chat request: an over-long prompt 400s, and that request is still charged. An
  optional `reserve` (tokens) checks against a specific output/thinking budget. `/tokenize` is
  implemented per backend, so some aliases answer and the rest report it is not available.
- **`rerank`** — scores candidate passages against a query (`alias-qwen3-4b-reranker` by default,
  pass `model` to name another) and returns them re-ordered best-first with relevance scores. Use
  it when you already have candidate texts and need to know which ones actually answer the query.
  Rerankers are not chat models, so they never appear in the picker.
- **`ocr`** — reads one image with `alias-ocr` (LightOnOCR-3-4B) and returns the text/Markdown it
  finds. Pass a local PNG, JPEG, WebP or GIF file path (up to 20 MiB) or a `data:image/...` URL;
  local reads ask for `read` permission. For PDFs, render pages to images first. `alias-ocr` is
  OCR-only and not in the chat catalog: the gateway rejects the chat tool payload with HTTP 400,
  so the tool is the only path.

## Context ceilings

These numbers were measured against the gateway, not copied from the guide:

| Context | Models |
| --- | --- |
| **1,048,576** | `alias-huge`, `deepseek-v4.1-flash-at-hzdr` |
| **940,000** | `alias-large` |
| **262,144** | `alias-code` |
| **131,072** | `alias-fast`, `alias-eve` |

These are the offline floor; experimental aliases are live-only. Live windows take precedence,
known roots fill missing windows and an unknown root defaults to 131,072.

## Gateway facts

Facts from JSC's access guide that change how you should use this plugin:

- A reply with empty `content` and `finish_reason: "length"` means the reasoning budget was
  exhausted (reasoning counts against the output cap); raise max output tokens or lower the
  effort level. It is not an empty answer.
- There is no batch API: `/v1/batches` 500s. Fan out parallel work with bounded concurrency.
- A 429 starts at 60 seconds and doubles on every violation, up to one hour, and is keyed on the
  exact model string; retrying inside the window makes the block longer.
- Most experimental aliases and descriptive names use the shared `default` rate (20
  requests/minute for external users). Prefer a named-row alias when throughput matters;
  `alias-eve` and `alias-ocr` are named exceptions. See the
  [rate-limit guide](https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_rate_limits/).

## Live catalog

`GET /v1/models` carries no capability metadata and JSC says aliases come and go without notice.
Discovery runs at startup, whenever the Blablador credential changes, and on a ten-minute timer:
the plugin keeps `alias-*` chat models plus the verified unaliased ids, drops embeddings,
rerankers, image/video/voice and other non-chat models, fills missing roots and context windows
from the bundled floor, and replaces the fallback list only when the gateway answer carries at
least five chat models, counted before the per-deployment dedupe.
The provider is republished only when the ids, roots or windows actually changed, and the output
cap shrinks below 16,384 for any model whose live window is smaller than the gateway ceiling, so
the prompt always keeps room inside the window.

## Limitations

- The live catalog is refreshed every ten minutes, not on every model-picker open.
- Vision support uses confirmed roots and id exceptions because `/v1/models` does not report modalities.
- Blablador returns no prompt-cache accounting, so the plugin does not configure caching.
- Blablador is a shared research service; rate limits and alias availability are controlled by JSC.

## Development

The catalog rules (fallback list, effort maps, live merge, token trimming) live in
[blablador-core](https://github.com/D3mianGianoz/blablador/tree/main/packages/blablador-core); this
package is the OpenCode adapter around them. Setup, test commands and local plugin loading are in
[CONTRIBUTING.md](https://github.com/D3mianGianoz/blablador/blob/main/CONTRIBUTING.md).

MIT licensed.
