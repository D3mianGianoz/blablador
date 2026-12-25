# pi-blablador

Blablador provider for [Pi](https://pi.dev): it registers the Helmholtz / JSC
[Blablador](https://blablador.fz-juelich.de) gateway, a rotating set of open models behind an
OpenAI-compatible API, with live `alias-*` discovery, the full reasoning-level ladder every
model accepts, and the context windows the gateway actually enforces. A `models.json` entry
cannot do any of those three, because the alias set changes without notice and `/v1/models` only
has the data at runtime.

## Install

```bash
pi install npm:pi-blablador
```

Then `/reload`: `pi --list-models blablador` should list the 6 fallback chat models; the live
catalog can vary. Needs Pi 1.4.0 or newer. Development happens in the
[blablador monorepo](https://github.com/D3mianGianoz/blablador/tree/main/packages/pi-blablador).

## Auth

Blablador takes an API key from the [Blablador Token Generator](https://token.blablador.fz-juelich.de):

```bash
export BLABLADOR_API_TOKEN=blablador-...
```

Sign in with JSC Login and create a token there. `/login` works too: pick **Blablador**, paste
the key, and it is stored in `~/.pi/agent/auth.json`, where it takes precedence over the
environment variable. The provider id stays lowercase: `blablador` is what `--model blablador/…`
and the settings resolve against; `Blablador` is only the label. **Tokens expire after at most
365 days**, so a sudden 401 is usually an expired key; old Helmholtz Codebase tokens still work
until October 2027. Check the key with a tiny request, `pi -p "hi" --model blablador/alias-fast`:
401 means a missing or expired key, 429 a throttle. `pi --list-models blablador` confirms the
provider loaded but never touches the key; pi's standalone `auth` commands run before extensions
load and cannot see an extension-registered provider.

## Tools

- **`blablador_web_search`** — searches through Blablador's anonymous SearXNG instance, so it
  needs no extra key. Takes a `query` and an optional `category` (`general`, `news`, `science`,
  `it`), returns six results with title, URL and snippet. Namespaced so it coexists with
  extensions such as `pi-web-access`, which registers `web_search`; prompts or tool allowlists
  using the old `web_search` name must use `blablador_web_search` instead.
- **`count_tokens`** — sends a text to the gateway's `/tokenize` endpoint and returns the token
  count plus the model's context ceiling, defaulting to the current model. Check a prompt fits
  before spending a chat request: an over-long prompt 400s, and that request is still charged.
  An optional `reserve` (tokens) checks against a specific output/thinking budget. `/tokenize`
  is implemented per backend, so some aliases answer and the rest report it is not available.
- **`rerank`** — scores candidate passages against a query (`alias-qwen3-4b-reranker` by default,
  pass `model` to name another) and returns them re-ordered best-first with relevance scores.
  Use it when you already hold the candidates, for example web-search snippets. The reranker is
  not a chat model, so it never appears in `--list-models`.
- **`ocr`** — reads one image with `alias-ocr` (LightOnOCR-3-4B) and returns the text/Markdown it
  finds. Pass a local PNG, JPEG, WebP or GIF file path (up to 20 MiB) or a `data:image/...` URL;
  for PDFs, render pages to images first. `alias-ocr` is OCR-only and not in the chat catalog:
  the gateway rejects the chat tool payload with HTTP 400, so the tool is the only path.

## Thinking levels

Every model takes every `reasoning_effort` level: `off`, `minimal`, `low`, `medium`, `high`,
`xhigh`, `max` (JSC unified the gateway on 2026-12-22). `minimal`..`max` are sent as their own
names; Pi spells the no-thinking level `off` and sends `none` on the wire. The retired `20 - EVE`
deployment is the one exception: the field is never sent to it.

## Which models appear

`alias-*` ids, one per deployment, plus the three verified unaliased ids:
`deepseek-v4.1-flash-at-hzdr` and two descriptive prose rows, shown as their deployment root.
The one-row-per-deployment rule covers all of them: a named alias wins a shared root, so a prose
row appears only while no alias serves its deployment. Rows read `alias (deployment)`, alias
first, so what you type leads the row. The catalog is an allowlist, not a blocklist: most
non-alias entries the API returns are noise (embedding shims,
rerankers, image/video/voice, an anonymizer, tool-broken rows), so a new unaliased chat model
stays invisible until it is added in a release. Only four chat aliases are documented stable;
experimental aliases can disappear without notice.

One cold-start caveat: a network refresh persists the live catalog into pi's model store, and
every later process restores it before resolving `--model`, so `pi -p` and `--list-models` see
live-only aliases. On a cold start with no store, a live-only alias is not in the bundled list;
refresh interactively first.

## Context windows

Measured, not guessed: ask the gateway for more output than it allows and the 400 states its real
ceiling. The six-row floor carries 1,048,576 (`alias-huge`, `deepseek-v4.1-flash-at-hzdr`),
940,000 (`alias-large`), 262,144 (`alias-code`) and 131,072 (`alias-fast`, `alias-eve`). The live
report wins if it differs; known roots fill missing windows and an unknown root defaults to
131,072. Output is capped at 16k tokens so the request never exceeds the gateway's ceiling.

## Gateway facts

- A reply with empty `content` and `finish_reason: "length"` means the reasoning budget ran out,
  not an error: raise max tokens or lower the thinking level.
- There is no batch API: fan out with bounded concurrency instead.
- 429 penalties start at 60 s and double per violation up to one hour, keyed on the exact model
  string; retrying inside the window makes the block longer. Pi retries on its own.
- Most experimental aliases and descriptive names use the shared `default` rate (20
  requests/minute for external users). Prefer a named-row alias when throughput matters;
  `alias-eve` and `alias-ocr` are named exceptions. See the
  [rate-limit guide](https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_rate_limits/).

A live answer that carries fewer than five chat models, counted before the per-deployment
dedupe, is treated as a gateway glitch and ignored; the last good list is kept. Do not hardcode
aliases in your own code; JSC says they come and go.

MIT licensed.
