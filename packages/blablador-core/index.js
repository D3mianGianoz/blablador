/**
 * blablador-core: the shared Blablador (Helmholtz / JSC) catalog contract.
 *
 * One source of truth for pi-blablador and opencode-blablador: the fallback catalog, family and
 * effort maps, live /v1/models merge, and token normalization. Pure functions only — caches,
 * TTLs, fallback policy and `allowNetwork` stay in each host adapter, because they differ on
 * purpose. index.d.ts must stay in sync with these exports (test/logic.test.mjs checks the names).
 *
 * Guide: https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_api_access/
 */

export const BASE_URL = "https://api.blablador.fz-juelich.de/v1";
export const TOKEN_ENV = "BLABLADOR_API_TOKEN";
/** Context used for a discovered alias that reports no window and is not in the table below. */
export const DEFAULT_CONTEXT = 131_072;
/** Blablador's real gateway ceiling. Larger requests return HTTP 400. */
export const MAX_OUTPUT = 16_384;
/** A live catalog smaller than this means the gateway answered badly, not that aliases vanished. */
export const MIN_CATALOG = 5;

// Other endpoints, base64 media payloads, command-driven shims, 404s: never selectable as chat
// models. The bio words are the protein/bio generators: /v1/chat/completions 400s "Expecting
// value" on all five (2026-11-22). The room-map aliases answer /v1/chat/completions, but the text
// must be a command ("unknown command 'say'" otherwise, measured 2026-12-09).
export const NOT_CHAT = /embed|rerank|image|flux|video|voice|whisper|anonymizer|default|clef|bindcraft|bioemu2|esmfold2|proteina|rfdiffusion|visual-geometry|vggt/;

// Verified unaliased chat models; kept in FALLBACK_MODELS so `--model` resolves them.
// shortcut: a new unaliased chat model needs a line here plus a release, because this is an
// allowlist; switch to a blocklist if JSC adds unaliased chat models faster than that.
export const EXTRA_CHAT = new Set([
  "deepseek-v4.1-flash-at-hzdr",
  "Swift-Qwen3.8-27b",
  "90 - Qwen 3.8-Flash-Next-125B-AWQ-W4A16 on Juwels Booster - An excellent model from September 2026",
]);

// Only these claim image input: the gateway silently drops image parts on text backends.
export const VISION = new Set([
  "alias-code",
  "alias-large",
  "alias-qwen38-27b",
  "alias-qwen3.8-27b",
  "alias-qwen3.8-flash-next",
  "alias-qwen38-quick",
  "alias-ocr",
]);

// Offline catalog and merge source: what a picker shows until /v1/models is reachable, and the
// only place that knows root/windows the live catalog omits. Roots are confirmed by /v1/models,
// never the guide (an invented name would stick in the picker forever); windows are measured
// against the gateway, not read off the docs.
export const FALLBACK_MODELS = [
  { id: "alias-code", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 },
  { id: "alias-large", root: "nvidia/Qwen3.8-Flash-Next-NVFP4", contextWindow: 262_144 },
  { id: "alias-qwen3.8-27b", root: null, contextWindow: 262_144 },
  { id: "alias-qwen3.8-flash-next", root: "nvidia/Qwen3.8-Flash-Next-NVFP4", contextWindow: 262_144 },
  { id: "alias-qwen38-27b", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 },
  { id: "alias-qwen38-quick", root: null, contextWindow: 262_144 },
  { id: "alias-fast", root: "openai/gpt-oss-120b", contextWindow: 131_072 },
  { id: "alias-huge", root: null, contextWindow: 1_048_576 },
  { id: "alias-kimi-k3-1m", root: null, contextWindow: 1_048_576 },
  { id: "alias-glm-5.3-flash", root: null, contextWindow: 1_048_576 },
  { id: "alias-deepseek-v41-flash-booster", root: null, contextWindow: 1_048_576 },
  { id: "alias-mimo-v2.6-flash", root: null, contextWindow: 1_048_576 },
  { id: "alias-mimo-v2.6-pro", root: null, contextWindow: 1_048_576 },
  { id: "alias-muse-spark", root: null, contextWindow: 1_048_576 },
  { id: "alias-aleph-kolibri-1", root: null, contextWindow: 262_144 },
  { id: "alias-apertus", root: null, contextWindow: 262_144 },
  { id: "alias-apertus-70b", root: null, contextWindow: 262_144 },
  { id: "alias-eve", root: "eve-esa/EVE-Instruct", contextWindow: 131_072 },
  { id: "alias-ocr", root: null, contextWindow: 262_144 },
  { id: "deepseek-v4.1-flash-at-hzdr", root: null, contextWindow: 1_048_576 },
  { id: "Swift-Qwen3.8-27b", root: null, contextWindow: 262_144 },
  // The 940k build: alias-large/alias-qwen3.8-flash-next route to the NVFP4 262k deployment (measured
  // 2026-11-27); the id is JSC's descriptive name and can 404 after a repoint. Delete this row and
  // the EXTRA_CHAT entry when JSC fixes the alias routing or ships a real alias for the AWQ build.
  { id: "90 - Qwen 3.8-Flash-Next-125B-AWQ-W4A16 on Juwels Booster - An excellent model from September 2026", root: "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16", contextWindow: 940_000 },
];

// Per-family reasoning_effort maps: backends 400 on values outside their own vocabulary, so no
// single map works. Keys are the user-facing level names; a level maps to itself, and a level the
// backend rejects is null, which both hosts hide (pi clamps a request to the nearest available).
// The "none" level is pi's `off`: pi never sends the field, OpenCode sends "none". Measured
// 2026-12-09 against every live chat model: the vocabulary follows the alias, not the weights
// (alias-code and alias-qwen38-27b both point at Qwen3.8-27B-FP8 but accept different words).
// What each family accepts: pi-blablador README "Thinking levels".
export const EFFORT = {
  // The majority of the Qwen 3.8/4 builds; alias-code and Qwen4 take high instead (see qwen-code).
  qwen: { none: "none", low: "low", medium: "medium", xhigh: "xhigh", minimal: null, high: null, max: null },
  "qwen-code": { none: "none", low: "low", high: "high", xhigh: "xhigh", minimal: null, medium: null, max: null },
  oss: { low: "low", medium: "medium", high: "high", minimal: null, xhigh: null, max: null },
  kimi: { none: "none", low: "low", medium: "medium", high: "high", max: "max", minimal: null, xhigh: null },
  deepseek: { none: "none", low: "low", high: "high", xhigh: "xhigh", max: "max", minimal: null, medium: null },
  muse: { low: "low", medium: "medium", high: "high", xhigh: "xhigh", minimal: null, max: null },
  // sglang 400s "none" and its error text lists only low|medium|high, but minimal/xhigh/max answer
  // too (AGENTS.md "Measured notes").
  mistral: { minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  // alias-eve and 70 - EVE take none|high; the 20 - EVE endpoint rejects every word (see FAMILY).
  eve: { none: "none", high: "high", minimal: null, low: null, medium: null, xhigh: null, max: null },
  // The API reference serves OCR through /v1/chat/completions with an image; xhigh/max 400.
  ocr: { none: "none", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: null, max: null },
  // alias-huge, alias-glm-5.3-flash, both mimo aliases and aleph-kolibri-1 take every word
  // (measured 2026-12-09), as do the Hydrogen, TrustLLM, Arete, HyperQwen, MedGemma, Science and
  // CellGemma deployments.
  permissive: { none: "none", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  // Fallback for unlisted families; if one ever 400s, give it a FAMILY pattern. Guesses, not measured.
  generic: { none: "none", minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "xhigh" },
  // No reasoning, and the field risks a 400: never send it.
  none: null,
};

// Matched against "<root> <id>" lowercased; root is what identifies a family when the alias name doesn't.
const FAMILY = [
  // One EVE endpoint rejects every effort word; the others take none|high (measured 2026-12-09).
  [/20 - eve/, "none"],
  [/(^|[-/])eve(-|d|\/|$)/, "eve"],
  [/(^|[-])ocr(-|$)/, "ocr"],
  [/apertus/, "permissive"],
  // HyperQwen is a quantized Qwen3.8 build but permissive, and its name contains "qwen".
  [/hyperqwen/, "permissive"],
  // The alias decides, not the root: alias-code and Qwen4 share a vocabulary the other Qwen builds
  // reject (AGENTS.md "Measured notes").
  [/alias-code|qwen4/, "qwen-code"],
  [/qwen/, "qwen"],
  [/kimi/, "kimi"],
  [/deepseek/, "deepseek"],
  // Not bare /oss/: any id containing those three letters (a future "colossus") would take gpt-oss's
  // low|medium|high and 400.
  [/gpt-oss|(^|[-/])oss($|[-.])/, "oss"],
  [/muse/, "muse"],
  [/mistral/, "mistral"],
  // The permissive family: the rootless aliases plus every deployment measured to take all seven.
  [/alias-huge|alias-glm-5\.3-flash|alias-mimo-v2\.6-(flash|pro)|alias-aleph-kolibri-1|hydrogen|trustllm|arete|medgemma|science|cellgemma/, "permissive"],
];

const KNOWN = new Map(FALLBACK_MODELS.map((model) => [model.id, model]));

export function familyOf(id, root = null) {
  const haystack = `${root ?? ""} ${id}`.toLowerCase();
  return FAMILY.find(([pattern]) => pattern.test(haystack))?.[1] ?? "generic";
}

/**
 * The alias must stay in the label: pickers search by name, and a bare deployment row hides the
 * id users actually type (blablador/alias-fast). JSC's numbered descriptive ids are the exception:
 * show the model name because the full id is deployment prose. `rootFirst` is host policy: pi
 * searches by the alias, OpenCode groups the aliases of one deployment together.
 */
export function displayName(model, rootFirst = false) {
  // "90 - Qwen ... on Juwels Booster - <flavour text>" names a deployment, not a model: the queue
  // number, host and prose bury the name in a picker.
  const descriptive = descriptiveLabel(model.id);
  if (descriptive) return descriptive;
  // A root that is the alias itself (alias-mistral-large) would print the id twice.
  const root = rootLabel(model.root);
  if (!root || root === model.id) return model.id;
  return rootFirst ? `${root} (${model.id})` : `${model.id} (${root})`;
}

// An absolute path is a filesystem location, not a model name: show only its basename.
function rootLabel(root) {
  if (typeof root !== "string" || root === "") return null;
  if (!root.startsWith("/")) return root;
  const parts = root.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? null;
}

// Keeps the model name out of JSC's descriptive id: drop the queue number and everything from " on ".
// " on " is JSC's separator (no model name in the catalog carries it), so this fires only on these.
function descriptiveLabel(id) {
  if (!/^\d+\s*-\s/.test(id) || !id.includes(" on ")) return null;
  const name = id.replace(/^\d+\s*-\s*/, "").split(" on ")[0].trim();
  return name ? name.replace(/\s+/g, "-") : null;
}

/**
 * Output cap that leaves the prompt room inside the window: a live entry whose window shrank below
 * the gateway ceiling must not get an output limit equal to the whole window (prompt + max_tokens
 * over the window is an HTTP 400). The reserve is 10% of the window with a 1k floor.
 */
export function outputCap(contextWindow) {
  const reserve = Math.max(1024, Math.floor(contextWindow * 0.1));
  return Math.max(1, Math.min(MAX_OUTPUT, contextWindow - reserve));
}

/**
 * The token to act on, normalized the same way in both hosts. A key pasted with surrounding
 * whitespace is rejected by the gateway, so trim before use; empty means unconfigured.
 * `credential` is pi's stored credential ({type:"api_key", key}) or OpenCode's ({type:"key", key}).
 */
export function resolveToken(credential, envToken) {
  const stored =
    credential &&
    (credential.type === "key" || credential.type === "api_key") &&
    typeof credential.key === "string"
      ? credential.key
      : undefined;
  const token = (stored || envToken || "").trim();
  return token === "" ? undefined : token;
}

function positiveWindow(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.floor(value);
}

/**
 * Filters a live /v1/models payload to chat aliases, drops duplicates and noise, and merges known
 * roots/windows. The live catalog wins when it reports a field; known entries fill gaps.
 */
export function mergeLiveModels(data) {
  const seen = new Set();
  const models = [];
  for (const entry of data) {
    if (typeof entry?.id !== "string") continue;
    const id = entry.id;
    if (!id || seen.has(id)) continue;
    if (!(id.startsWith("alias-") || EXTRA_CHAT.has(id))) continue;
    if (NOT_CHAT.test(id.toLowerCase())) continue;
    seen.add(id);
    const known = KNOWN.get(id);
    const liveRoot = typeof entry.root === "string" && entry.root.length > 0 ? entry.root : undefined;
    const liveWindow = positiveWindow(entry.max_model_len) ?? positiveWindow(entry.max_input_tokens);
    models.push({
      id,
      root: liveRoot ?? known?.root ?? null,
      contextWindow: liveWindow ?? known?.contextWindow ?? DEFAULT_CONTEXT,
    });
  }
  return models;
}

/**
 * Queries /v1/models once with the given token. Throws on transport errors, a rejected key, or a
 * suspiciously small list — keeping the previous catalog on failure is each host adapter's job.
 */
export async function fetchLiveModels(token, signal) {
  const response = await fetch(`${BASE_URL}/models`, {
    headers: { authorization: `Bearer ${(token ?? "").trim()}`, accept: "application/json" },
    signal,
  });
  if (!response.ok) throw new Error(`GET /v1/models failed with HTTP ${response.status}`);
  const body = await response.json();
  if (!Array.isArray(body?.data)) throw new Error("GET /v1/models returned an unexpected payload");
  const models = mergeLiveModels(body.data);
  if (models.length < MIN_CATALOG) {
    throw new Error(`GET /v1/models returned ${models.length} chat models (minimum ${MIN_CATALOG})`);
  }
  return models;
}

// The Blablador SearXNG metasearch instance. Anonymous (no auth header) as of Nov 2026; JSC can
// move it, so the URL lives in one place. format=json is required for a structured answer.
export const SEARCH_URL = "https://search.blablador.fz-juelich.de";

// One web search against Blablador's SearXNG instance. Anonymous, so no token — like
// fetchLiveModels it throws on a non-2xx answer and an unexpected payload. Returns the top results
// as { title, url, content, published? } for the hosts to lower into their tool/websearch shapes.
export async function webSearch(query, { categories, signal } = {}) {
  const params = new URLSearchParams({ q: query, format: "json" });
  if (categories) params.set("categories", categories);
  const response = await fetch(`${SEARCH_URL}/search?${params.toString()}`, {
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) throw new Error(`GET /search failed with HTTP ${response.status}`);
  const body = await response.json();
  if (!Array.isArray(body?.results)) throw new Error("GET /search returned an unexpected payload");
  // Cap like the native clients: a search tool feeds a model, not a browser tab.
  return body.results.slice(0, 6).map((entry) => ({
    title: typeof entry.title === "string" ? entry.title : "",
    url: typeof entry.url === "string" ? entry.url : "",
    content: typeof entry.content === "string" ? entry.content : "",
    published: parsePublished(entry.publishedDate),
  }));
}

// SearXNG's publishedDate is an ISO string or empty; OpenCode wants a number (ms) for time.published.
function parsePublished(value) {
  if (typeof value !== "string" || value === "") return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

// The tokenizer endpoint lives on the gateway ROOT, not under /v1 — POST /v1/tokenize is 404
// (measured; the API reference's "/v1/tokenize" is wrong). It runs the model's real tokenizer (no
// inference) and returns the count plus max_model_len in the same answer, so a caller can check a
// prompt fits before spending a chat request (an over-long prompt 400s, and the 400 still costs one).
export async function tokenize(model, prompt, token, signal) {
  const root = BASE_URL.replace(/\/v1$/, "");
  const response = await fetch(`${root}/tokenize`, {
    method: "POST",
    headers: { authorization: `Bearer ${(token ?? "").trim()}`, "content-type": "application/json" },
    body: JSON.stringify({ model, prompt }),
    signal,
  });
  if (!response.ok) throw new Error(`POST /tokenize failed with HTTP ${response.status}`);
  // /tokenize is proxied to the model's own backend; one that does not implement it answers 200 with
  // its HTML landing page (measured 2026-11-16: every 1M deployment). Say unsupported, not a JSON error.
  if (!(response.headers.get("content-type") ?? "").includes("application/json")) {
    throw new Error(`POST /tokenize is not available for "${model}" (that backend has no tokenizer endpoint)`);
  }
  const body = await response.json();
  return {
    count: typeof body.count === "number" ? body.count : undefined,
    maxModelLen: positiveWindow(body.max_model_len),
  };
}

// The guide's default reranker; alias-qwen3-8b-reranking exists for callers who want it.
export const DEFAULT_RERANK_MODEL = "alias-qwen3-4b-reranker";

// POST /v1/rerank (under /v1, unlike /tokenize which lives on the gateway root). Reranks the
// documents against the query; each result carries its input-array index and the relevance score.
export async function rerank(query, documents, token, model = DEFAULT_RERANK_MODEL, signal) {
  const response = await fetch(`${BASE_URL}/rerank`, {
    method: "POST",
    headers: { authorization: `Bearer ${(token ?? "").trim()}`, "content-type": "application/json" },
    body: JSON.stringify({ model, query, documents }),
    signal,
  });
  if (!response.ok) throw new Error(`POST /v1/rerank failed with HTTP ${response.status}`);
  const body = await response.json();
  if (!Array.isArray(body?.results)) throw new Error("POST /v1/rerank returned an unexpected payload");
  // relevance_score -> score; hosts re-attach the originals via index.
  return { results: body.results.map((entry) => ({ index: entry.index, score: entry.relevance_score })) };
}
