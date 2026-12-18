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
/** A live answer smaller than this means the gateway answered badly, not that aliases vanished (counted before the per-deployment dedupe). */
export const MIN_CATALOG = 5;

// Other endpoints, base64 media payloads, command-driven shims, 404s: never selectable as chat
// models. The bio words are the protein/bio generators: /v1/chat/completions 400s "Expecting
// value" on all five (2026-11-22). The room-map aliases answer /v1/chat/completions, but the text
// must be a command ("unknown command 'say'" otherwise, measured 2026-12-09). alias-ocr is OCR-only
// and rejects OpenCode's tool payload with "auto tool choice requires --enable-auto-tool-choice".
export const NOT_CHAT = /embed|rerank|image|flux|video|voice|whisper|anonymizer|default|clef|bindcraft|bioemu2|esmfold2|proteina|rfdiffusion|visual-geometry|vggt|ocr/;

// Verified unaliased chat models; kept in FALLBACK_MODELS so `--model` resolves them.
// shortcut: a new unaliased chat model needs a line here plus a release, because this is an
// allowlist; switch to a blocklist if JSC adds unaliased chat models faster than that.
// Descriptive ids are not contracts (slow default rate bucket, swapped without notice); the two
// prose rows below are an accepted exception (2026-12-15) and drop out of the picker on their
// own the day JSC rewords them.
export const EXTRA_CHAT = new Set([
  "deepseek-v4.1-flash-at-hzdr",
  "Qwen 3.8 Flash Next 125B - strong general model, ~940k context",
  "Qwen 4 35B - very fast everyday chat, code & images, 256k context",
]);

// Dec 2026: https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_rate_limits/
// Non-chat named rows also include alias-clef, alias-embeddings, alias-qwen3-8b-embeddings and faster-whisper-large-v3.
const NAMED_RATE_BUCKETS = new Set([
  "alias-fast", "alias-code", "alias-large", "alias-huge", "alias-eve", "alias-ocr",
  "deepseek-v4.1-flash-at-hzdr",
]);

export function rateBucket(id) {
  return NAMED_RATE_BUCKETS.has(id) ? id : "default";
}

// Roots are confirmed by /v1/models; windows were measured against the gateway, not the guide.
// vision is the measured input capability per deployment (red/bicolour PNG probes, 2026-12-18).
export const ROOTS = {
  "Qwen/Qwen3.8-27B-FP8": { contextWindow: 262_144, vision: true },
  "nvidia/Qwen3.8-Flash-Next-NVFP4": { contextWindow: 262_144, vision: true },
  "Qwen/Qwen4-35B-A3B-FP8": { contextWindow: 1_048_576, vision: true },
  "openai/gpt-oss-120b": { contextWindow: 131_072, vision: false },
  "eve-esa/EVE-Instruct": { contextWindow: 131_072, vision: false },
  "/p/scratch/chpsadm/strube1/models/Swift-1.5-Qwen3.8-27b": { contextWindow: 262_144, vision: true },
  "/p/scratch/chpsadm/strube1/models/Kolibri-1.1": { contextWindow: 262_144, vision: false },
  "/p/scratch/chpsadm/strube1/models/Apertus-v1.5-70B": { contextWindow: 262_144, vision: true },
  "/p/scratch/chpsadm/strube1/models/DeepSeek-V4.1-Flash-1214": { contextWindow: 1_048_576, vision: true },
  "/p/scratch/chpsadm/strube1/models/GLM-5.3-Flash-AWQ-W4A16": { contextWindow: 1_048_576, vision: true },
  "/p/scratch/chpsadm/strube1/models/Kimi-K3.1-Pro": { contextWindow: 1_048_576, vision: true },
  "/p/scratch/chpsadm/strube1/models/medgemma-2-26b-a4b-it": { contextWindow: 131_072, vision: true },
  "/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Flash-RL": { contextWindow: 524_288, vision: false },
  "/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Pro-RL": { contextWindow: 1_048_576, vision: false },
  "/p/scratch/chpsadm/strube1/models/Muse-Spark-Open-816B-A42B": { contextWindow: 1_048_576, vision: true },
  "NemoChonk-Nano-95B-A7B-Preview": { contextWindow: 1_048_576, vision: true },
  // Returns HTTP 200 but guessed "White" for both solid red and blue PNGs; not usable for images.
  "NemoChonk-Flash-422B-A24B-Preview": { contextWindow: 1_048_576, vision: false },
  "/p/haicluster/llama/FastChat/models/HyperArete-27B-W4A16": { contextWindow: 150_000, vision: true },
  "/p/haicluster/llama/FastChat/models/HyperQwen/models/Qwen3.8-27B-W4A16-AutoRound": { contextWindow: 150_000, vision: false },
  "/p/scratch/chpsadm/strube1/models/cellgemma-e4b": { contextWindow: 16_384, vision: false },
  "/p/scratch/chpsadm/strube1/models/Hydrogen-1.0-NVFP4": { contextWindow: 262_144, vision: false },
  "/p/scratch/chpsadm/strube1/models/Ergo": { contextWindow: 524_288, vision: false },
  // The two EXTRA_CHAT prose rows: windows as /v1/models reports them; both answered a red-PNG
  // prompt with "Red" (2026-12-16), so both roots take image input.
  "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16": { contextWindow: 940_000, vision: true },
  "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B": { contextWindow: 262_144, vision: true },
  // alias-eve's deployment since the 2026-12-18 repoint; EVE rejected the red-PNG probe with 400.
  "/p/scratch/chpsadm/strube1/models/EVE-Instruct/serving": { contextWindow: 131_072, vision: false },
};

// Only confirmed vision deployments and id exceptions claim image input; text backends drop images.
const VISION_ROOT_IDS = {
  "alias-code": "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B",
  "alias-qwen38-27b": "Qwen/Qwen3.8-27B-FP8",
  "alias-large": "nvidia/Qwen3.8-Flash-Next-NVFP4",
  "alias-qwen3.8-flash-next": "nvidia/Qwen3.8-Flash-Next-NVFP4",
  "alias-qwen38-quick": "/p/scratch/chpsadm/strube1/models/Swift-1.5-Qwen3.8-27b",
};
// Rootless chat ids need an explicit true or false decision; false entries can be added here
// without joining VISION, so the live drift NOTE can tell text-only from unprobed.
const ROOTLESS_VISION = {
  "alias-qwen3.8-27b": true,
  "deepseek-v4.1-flash-at-hzdr": true,
};
export const VISION = new Set([
  ...Object.keys(VISION_ROOT_IDS).filter((id) => ROOTS[VISION_ROOT_IDS[id]]?.vision),
  ...Object.keys(ROOTLESS_VISION).filter((id) => ROOTLESS_VISION[id]),
]);

// VISION stays exported because hosts and tests pin its id set; supportsVision is the runtime
// check and is strictly stronger: it also covers new aliases on a vision root.
export function supportsVision(model) {
  return VISION.has(model.id) || ROOTS[model.root]?.vision === true;
}

// True when this deployment (or rootless id) has a recorded true-or-false vision decision.
export function visionRecorded(model) {
  return model.root == null
    ? Object.hasOwn(ROOTLESS_VISION, model.id)
    : typeof ROOTS[model.root]?.vision === "boolean";
}

// The offline floor contains only docs-stable ids or ids with a named rate-limit policy row.
export const FALLBACK_MODELS = [
  { id: "alias-code", root: "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B", contextWindow: 262_144 },
  { id: "alias-large", root: "nvidia/Qwen3.8-Flash-Next-NVFP4", contextWindow: 262_144 },
  { id: "alias-fast", root: "openai/gpt-oss-120b", contextWindow: 131_072 },
  { id: "alias-huge", root: null, contextWindow: 1_048_576 },
  { id: "alias-eve", root: "/p/scratch/chpsadm/strube1/models/EVE-Instruct/serving", contextWindow: 131_072 },
  { id: "deepseek-v4.1-flash-at-hzdr", root: null, contextWindow: 1_048_576 },
];

// Per-family reasoning_effort maps: backends 400 on values outside their own vocabulary, so no
// single map works. Keys are the user-facing level names; a level maps to itself, and a level the
// backend rejects is null, which both hosts hide (pi clamps a request to the nearest available).
// The "none" level is pi's `off`: pi never sends the field, OpenCode sends "none". Measured
// 2026-12-09 against every live chat model and re-measured 2026-12-18 for the repointed and new
// aliases: the vocabulary follows the alias, not the weights (alias-code and alias-qwen38-27b
// shared Qwen3.8-27B-FP8 on 2026-12-09 yet accepted different words).
// What each family accepts: pi-blablador README "Thinking levels".
export const EFFORT = {
  // The majority of the Qwen 3.8 builds; the Qwen4 deployments take every word (permissive).
  qwen: { none: "none", low: "low", medium: "medium", xhigh: "xhigh", minimal: null, high: null, max: null },
  oss: { low: "low", medium: "medium", high: "high", minimal: null, xhigh: null, max: null },
  kimi: { none: "none", low: "low", medium: "medium", high: "high", max: "max", minimal: null, xhigh: null },
  deepseek: { none: "none", low: "low", high: "high", xhigh: "xhigh", max: "max", minimal: null, medium: null },
  muse: { low: "low", medium: "medium", high: "high", xhigh: "xhigh", minimal: null, max: null },
  // sglang 400s "none" and its error text lists only low|medium|high, but minimal/xhigh/max answer
  // too (AGENTS.md "Measured notes").
  mistral: { minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  // Mistral 5 (2026-12-18): minimal/low/high/max answer, none/medium/xhigh 400. The error text lists
  // only low|high|max — ignore it, like the sglang mistral error.
  mistral5: { minimal: "minimal", low: "low", high: "high", max: "max", medium: null, xhigh: null },
  // alias-huge, alias-glm-5.3-flash, both mimo aliases and aleph-kolibri-1 take every word
  // (measured 2026-12-09), as do the Hydrogen, TrustLLM, Arete, HyperQwen, MedGemma, Science and
  // CellGemma deployments; Bienenelfe joined on 2026-12-14 and alias-code, alias-qwen4-35b,
  // alias-eve and alias-qwen3.8-flash-next-940k on 2026-12-18.
  permissive: { none: "none", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" },
  // Fallback for unlisted families; if one ever 400s, give it a FAMILY pattern. Guesses, not measured.
  generic: { none: "none", minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "xhigh" },
  // No reasoning, and the field risks a 400: never send it.
  none: null,
};

// Matched against "<root> <id>" lowercased; root is what identifies a family when the alias name doesn't.
const FAMILY = [
  // The numbered 20 - EVE endpoint rejected every effort word (measured 2026-12-09); it left the
  // catalog with the 2026-12-18 unnumbered names, the guard keeps the field off it if it returns.
  [/20 - eve/, "none"],
  [/apertus/, "permissive"],
  // HyperQwen is a quantized Qwen3.8 build but permissive, and its name contains "qwen".
  [/hyperqwen/, "permissive"],
  // The two EXTRA_CHAT prose rows take every effort word (measured 2026-12-16); listed explicitly
  // because their names and roots also match the qwen lines below.
  [/qwen 3\.8 flash next 125b|qwen 4 35b/, "permissive"],
  // Measured 2026-12-18, after the Qwen4-35B repoint: alias-code, alias-qwen4-35b, alias-eve and
  // the 940k Flash-Next alias take every word, unlike the qwen aliases on sibling deployments.
  // Matched before /qwen/: alias-code's root and the 940k alias's name contain "qwen".
  [/alias-code|qwen4|alias-eve|alias-qwen3\.8-flash-next-940k/, "permissive"],
  [/qwen/, "qwen"],
  [/kimi/, "kimi"],
  [/deepseek/, "deepseek"],
  // Not bare /oss/: any id containing those three letters (a future "colossus") would take gpt-oss's
  // low|medium|high and 400.
  [/gpt-oss|(^|[-/])oss($|[-.])/, "oss"],
  [/muse/, "muse"],
  // Mistral 5 Flash has a narrower vocabulary than the sglang mistral family (see EFFORT).
  [/mistral5|mistral 5/, "mistral5"],
  [/mistral/, "mistral"],
  // Ergo (Amazon) measured 2026-12-14: minimal..max answer, "none" returns HTTP 500, so it shares
  // mistral's vocabulary (no off level).
  [/ergo/, "mistral"],
  // The permissive family: the rootless aliases plus every deployment measured to take all seven.
  [/alias-huge|alias-glm-5\.3-flash|alias-mimo-v2\.6-(flash|pro)|alias-aleph-kolibri-1|hydrogen|trustllm|arete|medgemma|science|cellgemma|bienenelfe/, "permissive"],
];

const KNOWN = new Map(FALLBACK_MODELS.map((model) => [model.id, model]));

export function familyOf(id, root = null) {
  const haystack = `${root ?? ""} ${id}`.toLowerCase();
  return FAMILY.find(([pattern]) => pattern.test(haystack))?.[1] ?? "generic";
}

/**
 * Compares the offline seed against a live catalog: seed rows that vanished, live ids the seed
 * never knew, and known rows whose root or window moved. Pure so it is testable offline; the live
 * suite prints it as a NOTE, because aliases come and go on their own and only the required-alias
 * check is a hard failure. rootChanged only fires when both roots are known: a null-root seed row
 * (alias-huge) cannot report a repoint offline, its moves surface through windowChanged/familyGaps.
 */
export function diffCatalog(seed, live) {
  const liveById = new Map(live.map((model) => [model.id, model]));
  const seedIds = new Set(seed.map((model) => model.id));
  const seedDead = [];
  const windowChanged = [];
  const rootChanged = [];
  for (const row of seed) {
    const match = liveById.get(row.id);
    if (!match) {
      seedDead.push(row.id);
      continue;
    }
    if (match.root != null && row.root != null && match.root !== row.root) {
      rootChanged.push({ id: row.id, seed: row.root, live: match.root });
    }
    if (match.contextWindow !== row.contextWindow) {
      windowChanged.push({ id: row.id, seed: row.contextWindow, live: match.contextWindow });
    }
  }
  const added = live.filter((model) => !seedIds.has(model.id)).map((model) => model.id);
  const familyGaps = live.filter((model) => familyOf(model.id, model.root) === "generic").map((model) => model.id);
  return { seedDead, added, windowChanged, rootChanged, familyGaps };
}

/**
 * The label leads with the deployment root; whether the id rides along is host policy. pi's picker
 * prints the id itself and searches by it, so pi's name is root-only and the row does not double
 * the id. OpenCode never prints the id separately, so rootFirst packs "root (id)" into the name:
 * the typed id stays visible and the aliases of one deployment sort together. JSC's numbered
 * descriptive ids are the exception: the full id is deployment prose, so show the model name.
 */
export function displayName(model, rootFirst = false) {
  // "90 - Qwen ... on Juwels Booster - <flavour text>" names a deployment, not a model: the queue
  // number, host and prose bury the name in a picker.
  const descriptive = descriptiveLabel(model.id);
  if (descriptive) return descriptive;
  // A root that is the alias itself (alias-mistral-large) would print the id twice.
  const root = rootLabel(model.root);
  // An EXTRA_CHAT prose row ("Model name - selling text") shows its deployment root, while the id
  // keeps the full prose for matching. The dash test spares non-prose EXTRA_CHAT members (deepseek).
  if (EXTRA_CHAT.has(model.id) && model.id.includes(" - ") && root) return root;
  if (!root || root === model.id) return model.id;
  return rootFirst ? `${root} (${model.id})` : root;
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
 * Filters a live /v1/models payload to chat aliases, drops duplicates and noise, merges known
 * roots/windows, and keeps one entry per deployment. The live catalog wins when it reports a
 * field; known entries fill gaps.
 */
export function mergeLiveModels(data) {
  return dedupeByRoot(mergeChatEntries(data));
}

function mergeChatEntries(data) {
  const seen = new Set();
  const models = [];
  for (const entry of data) {
    if (typeof entry?.id !== "string") continue;
    const id = entry.id;
    if (!id || seen.has(id)) continue;
    if (!(id.startsWith("alias-") || EXTRA_CHAT.has(id))) continue;
    // An explicit EXTRA_CHAT entry is verified chat; the name heuristic must not override it,
    // because descriptive prose can contain "image" and friends.
    if (!EXTRA_CHAT.has(id) && NOT_CHAT.test(id.toLowerCase())) continue;
    seen.add(id);
    const known = KNOWN.get(id);
    const liveRoot = typeof entry.root === "string" && entry.root.length > 0 ? entry.root : undefined;
    const liveWindow = positiveWindow(entry.max_model_len) ?? positiveWindow(entry.max_input_tokens);
    const root = liveRoot ?? known?.root ?? null;
    models.push({
      id,
      root,
      contextWindow: liveWindow ?? known?.contextWindow ?? ROOTS[root]?.contextWindow ?? DEFAULT_CONTEXT,
    });
  }
  return models;
}

// JSC serves several aliases for one deployment and the pickers show them side by side. Keep the
// named-rate row (the stable aliases), then the shortest id. The survivor is recomputed on every
// merge, so a deduped-out alias reappears on its own once its twin stops being served; when twins
// report different windows, the survivor's wins (the picker has one row per deployment).
function dedupeByRoot(models) {
  const best = new Map();
  for (const model of models) {
    const key = model.root ?? model.id;
    const current = best.get(key);
    if (current === undefined || preferRepresentative(model, current)) best.set(key, model);
  }
  return [...best.values()];
}

function preferRepresentative(a, b) {
  const namedA = rateBucket(a.id) !== "default";
  const namedB = rateBucket(b.id) !== "default";
  if (namedA !== namedB) return namedA;
  if (a.id.length !== b.id.length) return a.id.length < b.id.length;
  return a.id < b.id;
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
  // The floor counts the gateway's answer, before the per-deployment dedupe: a small list is a
  // degraded /v1/models, not a duplicate collapse.
  const merged = mergeChatEntries(body.data);
  if (merged.length < MIN_CATALOG) {
    throw new Error(`GET /v1/models returned ${merged.length} chat models (minimum ${MIN_CATALOG})`);
  }
  return dedupeByRoot(merged);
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

// LightOnOCR-3-4B is the only OCR alias; JSC describes it as an OCR model, not a general chat model.
export const DEFAULT_OCR_MODEL = "alias-ocr";
/** Sample image cap for the OCR tool (same 20 MiB attachment limit OpenCode uses). */
export const MAX_OCR_IMAGE_BYTES = 20 * 1024 * 1024;

/** Working image bytes as a data URL, or undefined when the bytes are not a supported image. */
export function imageDataUrl(bytes) {
  const buf = ArrayBuffer.isView(bytes)
    ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : Buffer.from(bytes);
  let mime;
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) mime = "image/png";
  else if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) mime = "image/jpeg";
  else if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString("ascii"))) mime = "image/gif";
  else if (buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") mime = "image/webp";
  return mime === undefined ? undefined : `data:${mime};base64,${buf.toString("base64")}`;
}

// OCR goes through /v1/chat/completions: a single image part and no text prompt gives LightOnOCR
// its "convert this page" behavior (measured 2026-12-18; image-only and prompted calls agree).
export async function ocr(image, token, signal) {
  const response = await fetch(`${BASE_URL}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${(token ?? "").trim()}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: DEFAULT_OCR_MODEL,
      messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: image } }] }],
      max_tokens: 4096,
      temperature: 0,
    }),
    signal,
  });
  if (!response.ok) throw new Error(`POST /v1/chat/completions failed with HTTP ${response.status}`);
  const body = await response.json();
  const content = body?.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("POST /v1/chat/completions returned an unexpected payload");
  return content;
}
