# pi-blablador

[Blablador](https://blablador.fz-juelich.de) is the research LLM service run by JSC (Forschungszentrum
Jülich) for Helmholtz: a rotating set of open models behind an OpenAI-compatible API. This is a
[Pi](https://pi.dev) provider for it. It discovers the live `alias-*` catalog on every refresh, maps
Pi's thinking levels onto each backend's own `reasoning_effort` vocabulary, and reports the context
window the gateway actually enforces. A `models.json` entry cannot do any of those three, because the
alias set changes without notice and `/v1/models` only has the data at runtime.

## Install

```bash
pi install npm:pi-blablador
```

Development happens in the
[blablador monorepo](https://github.com/D3mianGianoz/blablador/tree/main/packages/pi-blablador).
Then `/reload`: `pi --list-models blablador` should list 6 fallback chat models; the live catalog
can vary.

## Auth

Blablador takes an API key from the [Blablador Token Generator](https://token.blablador.fz-juelich.de).
The quickest way to get one is the browser approval flow in an interactive pi session:

```text
/login blablador
```

Pi asks the Token Generator for a request, shows a short code and opens the approval page. Sign in
with JSC Login, check that the page shows the same code, and approve. Pi polls until the key arrives
and stores it in `~/.pi/agent/auth.json`; the key is saved by itself, with no copy/paste. You can also
paste an existing key while waiting; either path checks it against `/v1/models` before saving and
saves anyway with a note if the check fails. The request is named `pi on <hostname>` in the Token
Generator. If the handoff is unavailable (an older generator or no network), pi opens the prefilled
form instead and asks you to paste the created key.
Use `/login blablador` inside a session: the standalone `pi auth login`, `pi auth check` and
`pi auth print-api-key` commands build their runtime before extensions load and do not see the
extension-registered Blablador provider.

You can also export a key instead:

```bash
export BLABLADOR_API_TOKEN=blablador-...
```

**Tokens expire after at most 365 days**, so a sudden 401 is usually an expired key. Old Helmholtz
Codebase tokens still work until October 2027. A stored `/login` key takes precedence over the
environment variable. The provider id stays lowercase — `blablador` is what `--model blablador/…`
and the settings resolve against, `Blablador` is only the label.

Tested with Pi 1.10.0.

## Web search

`blablador_web_search` searches through Blablador's anonymous SearXNG instance, so it needs no extra key. It
takes a `query` and an optional `category` (`general`, `news`, `science`, `it`), and returns six
results with title, URL, and snippet.

The tool is namespaced so it can coexist with extensions such as `pi-web-access`, which registers
`web_search`. Prompts or tool allowlists using Blablador's old `web_search` name must use
`blablador_web_search` instead.

## Thinking levels

Every model takes every `reasoning_effort` level: `off`, `minimal`, `low`, `medium`, `high`,
`xhigh`, `max`, each sent as its own name. JSC unified the gateway on 2026-12-22 (measured: all 33
live chat aliases answered 200 for all seven words), so the picker offers the full ladder for every
model. Before that the vocabularies were per-family and measured (probes on 2026-10-22, 2026-11-27,
2026-12-09 and 2026-12-18); a level a backend rejected was hidden or clamped. The history lives in
AGENTS.md "Measured notes".

`EFFORT` in blablador-core still keys by family (the hosts look up `EFFORT[familyOf(...)]`), but
every family shares one identity map. A future backend that 400s on a word again gets a restricted
family map, measured first — there is no runtime detection. The retired `20 - EVE` guard stays the
one exception: the field is never sent to it.

## Sampling defaults

Models whose makers publish recommended sampling parameters get them by default: temperature and
top_p follow the model card, selected by the thinking level. The `off` level sends
`reasoning_effort: "none"` with the non-thinking pair; other levels use the thinking pair. This
applies only when you set nothing yourself; an explicit temperature or top_p always wins. Families
with no published recommendation keep the gateway defaults.

## Count tokens

`count_tokens` sends a text to the gateway's `/tokenize` endpoint and returns the token count plus the
model's context ceiling, defaulting to the current model. Use it to check a prompt fits before
spending a chat request — an over-long prompt 400s, and that request is still charged.

`/tokenize` is implemented per backend, so it works for some aliases and not others (measured
2026-11-16: `alias-fast`, `alias-code`, `alias-large`, `alias-eve` and the Qwen 3.8 aliases answer;
the 1M deployments do not). For the rest the tool says the endpoint is not available instead of
returning a count.

An optional `reserve` parameter (in tokens) checks against a specific output/thinking budget instead
of the model's output cap.

## Rerank

`rerank` scores a set of candidate passages against a query with the gateway's reranker
(`alias-qwen3-4b-reranker` by default, pass `model` to name another) and returns them re-ordered
best-first, each with a relevance score. Use it when you already hold the candidates (for example
web-search snippets) and need them ordered; the reranker is not a chat model, so it never appears in
`--list-models`.

## OCR

`ocr` reads one image with `alias-ocr` (LightOnOCR-3-4B) through `/v1/chat/completions` and returns
the text/Markdown it finds. Pass a local PNG, JPEG, WebP or GIF file path (up to 20 MiB) or a
`data:image/...` URL; for PDFs, render pages to images first. `alias-ocr` is OCR-only and is not in
the chat catalog: the gateway rejects OpenCode's tool payload with HTTP 400 ("auto tool choice
requires --enable-auto-tool-choice"), so the tool is the only path.

## Gateway facts from the JSC guide

- A reply with empty `content` and `finish_reason: "length"` means the reasoning budget ran out, not
  an error: raise max tokens or lower the thinking level.
- There is no batch API: fan out with bounded concurrency instead.
- 429 penalties start at 60 s and double per violation up to one hour, keyed on the exact model
  string — retrying inside the window makes the block longer.
- Most experimental aliases and descriptive names use the shared `default` rate (20 requests/minute
  for external users). Prefer a named-row alias when throughput matters; `alias-eve` and `alias-ocr`
  are named exceptions. See the [rate-limit guide](https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_rate_limits/).

## Context windows

Measured, not guessed: ask the gateway for more output than it allows and the 400 states its real
ceiling. That gives 1,048,576 for the 1M deployments, 262,144 for the Qwen 3.8, Apertus and
Mistral families, and 131,072 for `alias-fast` and `alias-eve`. The live report wins if it differs;
known roots fill missing windows and an unknown root defaults to 131,072. Output is capped at 16k tokens so
reasoning cannot consume the whole answer budget.

## Which models appear

`alias-*` ids, one per deployment (the named-rate row, then the shortest id), plus the three
verified unaliased ids: `deepseek-v4.1-flash-at-hzdr` and, since 2026-12-15, two descriptive
prose rows (the AWQ 940k build and the non-FP8 Qwen4-35B), shown as their deployment root. Descriptive ids are otherwise not
tracked: JSC swaps them without notice, so the `Swift-Qwen3.8-27b` row left the catalog on
2026-12-14 (its `alias-qwen38-quick` followed on 2026-12-18), and a reworded prose row drops
out of the picker on its own.
Only four chat aliases are documented stable; experimental aliases can disappear without notice.
The six-row offline floor contains those four, `alias-eve`, and `deepseek-v4.1-flash-at-hzdr`;
other aliases require live discovery. Rows
read `alias (deployment)`, alias first, so what you type leads the row:
`alias-large (Qwen3.8-Flash-Next-AWQ-W4A16)`. The rest of the catalog is either a descriptive
deployment name ("Kimi K3.1 Pro - strongest all-rounder: reasoning, code, images, 1M context"), an
OpenAI-name shim for the *embedding* endpoint (`gpt-3.5-turbo`, `text-davinci-003`), or a model that
cannot call tools (`trustllm-*`). Embeddings, rerankers, image/video/voice and the anonymizer are not
chat models and never appear.

The filter is an allowlist (`alias-*` plus those ids), not a blocklist: most non-alias entries the
API returns are noise — duplicate descriptive deployment names, 3 tool-broken `trustllm`, 3
embedding shims, an anonymizer, a whisper and two image generators. The price is that a new
unaliased chat model stays invisible until it is added here, in a release; the alternative admits
backends nobody has probed.

Where the list comes from matters for one-shot runs. A network refresh (during an interactive
session, when pi allows it) persists the live answer in pi's model store; every later process
restores it before resolving `--model`, so `pi -p` and `--list-models` see live-only aliases with
their real effort maps. Only a cold start with no store uses the bundled list — that list is also the
only catalog that exists before the first network refresh. On a cold `pi -p --model` or
`--list-models`, a live-only alias is not in the bundled list: pi may fabricate a model with the
first fallback's effort map instead of the alias's actual map. Refresh interactively first to
persist the live catalog.

JSC throttles per account tier, so a long agent loop on a busy alias spends real time in backoff. Pi
retries 429s on its own; nothing here needs configuring.

## Precedence, and keeping this honest

1. `GET /v1/models` — live catalog, `root`, `max_model_len`, `max_input_tokens`.
2. The ceiling probe — for the models the API leaves blank.
3. [The model guide](https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_models/) — prose and
   descriptions. It is a snapshot and can lag the live catalog.

A live answer that shrinks below 5 chat aliases is treated as a gateway glitch and ignored — the
last good list is kept, silently. That is the one thing to know if JSC ever serves a genuinely
smaller catalog.

Do not hardcode aliases in your own code; JSC says they come and go.

## What was actually checked

`npm run test:live` drives the real CLI against the live API and asserts on the `--mode json` event
stream: the checklist from [pi's custom-provider
guide](https://pi.dev/docs/latest/custom-provider). `--list` shows the groups without calling anything,
and a partial name runs one: `npm run test:live overflow`. `npm test` needs no token and no network —
it pins the pi-side mapping (picker names, the effort map under pi's level names, the offline catalog
shape) plus the one spawn behaviour that cannot be waited out live: `pi` ignoring the interrupt. The
shared rules (family patterns, effort vocabularies, live merge, token trimming) are pinned by
[blablador-core](https://github.com/D3mianGianoz/blablador/tree/main/packages/blablador-core), the catalog package this provider
depends on; its own live contract test (`npm run test:live` there) is the check that runs straight
against `/v1/models`. CI runs the offline suites on every push, and a weekly job runs the live ones
when the token secret is set. Before a release, `npm run test:all` runs both halves. Last full live
run: 14/14.

| | |
|---|---|
| ordinary text, usage and cost | ✅ `in=2482 out=20 cost=0` |
| thinking level on `alias-code` | ✅ `--thinking high` passes, reasoning comes back (qwen got `xhigh`) |
| tool call, empty assistant text, tool result | ✅ turn stops with `toolUse` and no text |
| image input on `alias-code` | ✅ answers "Red" for a red PNG |
| unicode round-trip | ✅ `🐍 Ω 你好 café é` |
| context overflow | ✅ recognised, `compaction_start` then `compaction_end` |
| abort | ✅ exits on SIGINT, no hard kill needed |
| abort, when the interrupt is ignored | ✅ offline against a stub: SIGINT → SIGKILL, `hard_kill=true` |
| catalog | ✅ fallback models and required ids; live count varies, `thinking` column yes for all (unified effort map) |

Deliberately not covered: malformed or partial streams (they need a mock server and live in pi-ai's
stream code, which this extension does not touch), cross-provider session handoff (needs a second
provider), and the offline/partial-catalog path — where `/v1/models` omits a `root` and the merge from
the table is the only thing that keeps a Qwen on its own effort map. The hard-kill test proves the
escalation *mechanism* with a 300ms grace; the shipped 30s value is a judgement call about 429
backoff, not a measured number. One failure mode belongs to pi rather than to this extension: when the
overflow cannot be compacted away — a single attachment larger than the window — pi exits 0 having
printed nothing.

## Maintaining it

**Re-measure a window.** `/v1/models` leaves `max_model_len` blank for most aliases, but ask for more
output than the gateway allows and the 400 states its real ceiling — cheap, generates nothing:

```bash
curl -s -X POST https://api.blablador.fz-juelich.de/v1/chat/completions \
  -H "Authorization: Bearer $BLABLADOR_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"model":"alias-code","messages":[{"role":"user","content":"hi"}],"max_tokens":2000000}' |
  grep -o 'max_model_len[^,}]*'
```

`alias-fast` and `deepseek-v4.1-flash-at-hzdr` accept any `max_tokens`, so they cannot be probed and
take what the API reports instead. A completion's `response.model` names the deployment behind an
alias — that is how you notice JSC repointed one.

**Two things look like bugs and are not.** The refresh fills missing `root`/`max_model_len` from the
offline floor and known deployment roots; live fields win. Same for the family match: it
reads `root`, because `alias-code` is a Qwen whose id never says so. blablador-core's tests pin both, and
the live `thinking` group asks `alias-code` for `--thinking high` end to end. The merge from the table
is the half neither can reach: it only happens when `/v1/models` leaves a `root` out, which needs a
mock server (see "What was actually checked"). Since the 2026-12-22 unification a missing family no
longer changes any wire word (every family sends the identity map), but when a new alias 400s on a
thinking level the gateway has split its vocabularies again: measure it (AGENTS.md "Measured notes")
and give the family a restricted map in `EFFORT` in blablador-core — there is no runtime detection.

**Shared with OpenCode.** The catalog list, family/effort maps, live `/v1/models` merge and token
trimming live in
[blablador-core](https://github.com/D3mianGianoz/blablador/tree/main/packages/blablador-core);
`blablador.ts` is the thin pi adapter over it (refresh TTL, `force`/`allowNetwork`, last-good
retention, pi's `off` level name). Change the rules there, never here — opencode-blablador reads
the same rules and must not drift. Both packages live in this monorepo, so a root `npm install`
links the core (no symlinks); publish order when the rules change: blablador-core first, then
this package, pins bumped in the same commit.

**Publishing.** `npm publish` runs `prepublishOnly` — typecheck plus `npm test` — and refuses to ship
on a failure. It ships `blablador-core` as a real dependency, so publish the core first. CI runs the
same checks without a token, on purpose: the live suite costs real API calls,
so a Blablador-side change (a new effort vocabulary, a renamed alias, a shrunken catalog) is caught by
the weekly live job (or by someone running `npm run test:live`), not by a per-push robot. Tag the
commit you publish, not an earlier one.

Publishing an unscoped name puts `blablador.ts` in a public registry: readable by anyone, cached by
mirrors, and not really withdrawn by `npm unpublish`.

MIT licensed.
