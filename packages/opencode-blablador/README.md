# opencode-blablador

Blablador provider for [OpenCode](https://opencode.ai) v2. It registers the Helmholtz / JSC
Blablador gateway with the models, context ceilings, and reasoning levels the service actually
supports.

- **All chat aliases**, with a six-model fallback catalog and live `/v1/models` discovery.
- **Measured context windows**: 1,048,576 / 262,144 / 131,072 tokens instead of a blanket 98k cap.
- **16,384-token output ceiling**, matching the gateway limit that otherwise causes HTTP 400s.
- **Per-family reasoning variants** that offer only the levels each backend accepts.
- **Token pre-flight** (`count_tokens`) to check a prompt fits before spending a request, where the
  backend supports it.
- **Passage reranking** (`rerank`) to rank candidate passages or snippets by relevance before
  spending a chat request on all of them.
- **OCR** (`ocr`) to read text from a local image or data URL with `alias-ocr`.
- **Image generation** (`generate_image`) through `alias-flux2` and `alias-image`, outside the
  session model picker.
- **Env or `/connect` authentication**, with no plaintext token in the config file.
- Uses OpenCode's native `@opencode/ai/providers/openai-compatible` driver for streaming and tools.

## Requirements

- OpenCode v2 with `@opencode/plugin` 2.2.1 or newer.
- Node.js 22 or newer.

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

Either store a token through OpenCode:

```text
/connect -> Blablador -> API key
```

Or export it before starting OpenCode:

```bash
export BLABLADOR_API_TOKEN="blablador-..."
```

Create a key at the [Blablador Token Generator](https://token.blablador.fz-juelich.de). Old
Helmholtz Codebase tokens still work until October 2027.

The provider is `auto`-activated: it appears once OpenCode can see an env or `/connect`
connection. Discovery and requests use the stored `/connect` key when one exists and the env var
otherwise; keys are trimmed, because a pasted token with surrounding whitespace is what the gateway
401s on. On first load the plugin queries `/v1/models` with that credential. If discovery fails or
returns fewer than five chat models, the bundled catalog is used and a warning is logged. Switching
the credential with `/connect` re-runs discovery without a restart.

## Use

Select **Blablador** in the model picker. Rows read `<deployment> (<alias>)` so the aliases of one
model sort together: `alias-large` and `alias-qwen3.8-flash-next` both serve
`nvidia/Qwen3.8-Flash-Next-NVFP4` and show up side by side. Models that reason expose variants such
as `low`, `medium`, `high`, and `xhigh`. Picking no variant leaves the field unset, so the backend
default applies.

The output cap is 16,384 tokens, including reasoning tokens.

## Count tokens

The plugin registers a `count_tokens` tool: it sends a text to the gateway's `/tokenize` endpoint and
returns the token count plus the model's context ceiling, defaulting to the current model. Use it to
check a prompt fits before spending a chat request — an over-long prompt 400s, and that request is
still charged.

`/tokenize` is implemented per backend, so it works for some aliases and not others (measured
2026-11-16: `alias-fast`, `alias-code`, `alias-large`, `alias-eve` and the Qwen 3.8 aliases answer;
the 1M deployments do not). For the rest the tool says the endpoint is not available instead of
returning a count.

An optional `reserve` parameter (in tokens) checks against a specific output/thinking budget instead
of the model's output cap.

## Rerank

The plugin registers a `rerank` tool: it sends a query and a list of passages to the gateway's
`/v1/rerank` endpoint (default `alias-qwen3-4b-reranker`, pass `model` to name another) and returns
the passages re-ordered best-first, each with a relevance score. Use it when you already have
candidate texts — web search results, file excerpts — and need to know which ones actually answer the
query before reading or quoting them; taking the top few is just taking the first few lines.
Rerankers are not chat models, so the tool has its own default model and the reranker aliases never
appear in the picker.

## OCR

The plugin registers an `ocr` tool that sends one image to `alias-ocr` (LightOnOCR-3-4B) through
`/v1/chat/completions` and returns the text/Markdown it reads. Pass a local PNG, JPEG, WebP or GIF
file path (up to 20 MiB) or a `data:image/...` URL; local reads ask for `read` permission. For PDFs,
render pages to images first. `alias-ocr` is OCR-only and is not in the chat catalog: the gateway
rejects OpenCode's tool payload with HTTP 400 ("auto tool choice requires
--enable-auto-tool-choice"), so the tool is the only path.

## Token budget and throttling

Facts from JSC's access guide that change how you should use this plugin:

- A reply with empty `content` and `finish_reason: "length"` means the reasoning budget was exhausted
  (reasoning counts against the output cap) — raise max output tokens or lower the effort level; it
  is not an empty answer.
- There is no batch API: `/v1/batches` 500s. Fan out parallel work with bounded concurrency instead.
- A 429 starts at 60 seconds and doubles on every violation, up to one hour, and is keyed on the
  exact model string — retrying inside the window makes the block longer.
- Most experimental aliases and descriptive names use the shared `default` rate (20 requests/minute
  for external users). Prefer a named-row alias when throughput matters; `alias-eve` and `alias-ocr`
  are named exceptions. See the [rate-limit guide](https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_rate_limits/).

## Context ceilings

These numbers were measured against the gateway, not copied from the guide.

| Context | Models |
| --- | --- |
| **1,048,576** | `alias-huge`, `deepseek-v4.1-flash-at-hzdr` |
| **262,144** | `alias-code`, `alias-large` |
| **131,072** | `alias-fast`, `alias-eve` |

These are the offline floor; experimental aliases are live-only. Live windows take precedence;
known roots fill missing windows and an unknown root defaults to 131,072.

## Reasoning levels

Blablador backends accept different `reasoning_effort` values. Sending a value a backend does not
know returns HTTP 400, so the plugin publishes only the variants each family accepts:

| Family | Models | Levels offered |
| --- | --- | --- |
| Qwen | `alias-large`, `alias-qwen3.8-flash-next` | `none`, `low`, `medium`, `xhigh` |
| gpt-oss | `alias-fast` | `low`, `medium`, `high` |
| Kimi | `alias-kimi-k3-1m` | `none`, `low`, `medium`, `high`, `max` |
| DeepSeek | `alias-deepseek-*`, `deepseek-v4.1-flash-at-hzdr` | `none`, `low`, `high`, `xhigh`, `max` |
| Muse | `alias-muse-spark` | `low`, `medium`, `high`, `xhigh` |
| Mistral | `alias-ergo` | `minimal`, `low`, `medium`, `high`, `xhigh`, `max` |
| Mistral 5 | `alias-mistral5-flash` | `minimal`, `low`, `high`, `max` |
| Permissive | `alias-code`, `alias-qwen4-35b`, `alias-qwen3.8-flash-next-940k`, `alias-eve`, `alias-huge`, `alias-glm-5.3-flash`, `alias-mimo-v2.6-flash`, `alias-mimo-v2.6-pro`, `alias-aleph-kolibri-1` | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` |
| Generic | unlisted aliases | fallback guesses |
| None | `20 - EVE-Instruct` (guard; left the catalog 2026-12-18) | the field is never sent |

A level the backend does not accept is not offered as a variant, so a request never carries a
rejected word for a measured family (the generic row still guesses).

If JSC adds a family with its own vocabulary, add a pattern to `FAMILY` and an entry to `EFFORT`
in [blablador-core](https://github.com/D3mianGianoz/blablador/tree/main/packages/blablador-core), the shared catalog this
plugin depends on; until then it uses the generic map.

## Live catalog

`GET /v1/models` carries no capability metadata and JSC says aliases come and go without notice.
At startup the plugin:

1. Keeps `alias-*` chat models plus the verified unaliased chat models.
2. Drops embeddings, rerankers, image/video/voice endpoints, and other non-chat models from the chat catalog. `alias-flux2` and `alias-image` are published separately as OpenCode `type: "image"` models.
3. Fills missing roots and context windows from the bundled floor and known deployment roots.
4. Replaces the fallback list only if at least five chat models remain.

Discovery runs at startup, whenever the Blablador credential changes, and on a ten-minute timer;
the provider is republished only when the alias list actually moved. The output cap
shrinks below 16,384 for any model whose live window is smaller than the gateway ceiling, so the
prompt always keeps room inside the window.

## Image generation

`alias-flux2` (FLUX.2-dev) and `alias-image` (Qwen-Image-2.1) are published as OpenCode
`type: "image"` models so the built-in `generate_image` tool can use them. They are not offered in
the session model picker. Prompts go to Blablador `/v1/images/generations`, and one reference image
goes to `/v1/images/edits` (measured 2026-12-18: both endpoints return JPEG bytes with
`output_format: "jpeg"`). Blablador rejects multiple reference images with HTTP 400
("Only a single image is supported by this model"), so edits are single-reference. The image models
are static and require the aliases to be live on the gateway. The stock OpenCode image driver lowers
`aspect`/`resolution` to `size: WIDTHxHEIGHT` multiples of 16; only gateway-supported sizes should
be requested.

## Limitations

- The live catalog is refreshed every ten minutes, not on every model-picker open.
- Vision support uses confirmed roots and id exceptions because `/v1/models` does not report modalities.
- Blablador returns no prompt-cache accounting, so the plugin does not configure caching.
- Blablador is a shared research service; rate limits and alias availability are controlled by JSC.

## Development

The catalog rules (fallback list, family/effort maps, live merge, token trimming) live in
[blablador-core](https://github.com/D3mianGianoz/blablador/tree/main/packages/blablador-core);
this package is the OpenCode adapter around them. It lives in a monorepo, so install from the
repo root — the workspace links the core, no symlinks:

```bash
npm install       # at the monorepo root
npm run typecheck
npm test          # builds dist/ and runs the host tests (catalog rules are tested in the core)
npm run test:live # loads dist/ in an isolated real OpenCode and checks its catalog against /v1/models,
                  # runs one #high completion (the effort word end-to-end) and one red-PNG image via -f;
                  # needs BLABLADOR_API_TOKEN and the opencode binary, skips without them
```

To point a local OpenCode at the built plugin, `"plugins": ["./dist"]` in this repo's
`opencode.jsonc` does it — a path plugin entry must be a **directory** (a `.ts` file path is
ignored with a warning), and relative paths resolve against the config file's directory.

## License

MIT
