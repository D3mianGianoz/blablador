// Network-free checks on the shared catalog contract: catalog invariants, family/effort maps,
// the live-payload merge, token normalization, and the output cap. This is the only place these
// rules are written; pi-blablador and opencode-blablador keep only host-specific tests on top.
//
//   npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import * as core from "../index.js";
import {
  BASE_URL,
  DEFAULT_CONTEXT,
  DEFAULT_OCR_MODEL,
  DEFAULT_RERANK_MODEL,
  EFFORT,
  EXTRA_CHAT,
  FALLBACK_MODELS,
  MAX_OCR_IMAGE_BYTES,
  MAX_OUTPUT,
  MIN_CATALOG,
  NOT_CHAT,
  ROOTS,
  SEARCH_URL,
  TOKEN_ENV,
  VISION,
  TOKEN_GENERATOR,
  dateFromUnix,
  displayName,
  familyOf,
  fetchLiveModels,
  finalMessage,
  formatUserCode,
  imageDataUrl,
  isFinal,
  keyName,
  mergeLiveModels,
  newTokenUrl,
  nextInterval,
  ocr,
  outputCap,
  parseKeyRequestPoll,
  parseKeyRequestStart,
  pollKeyRequest,
  pollKeyRequestBody,
  rateBucket,
  rerank,
  resolveToken,
  shortHost,
  startKeyRequest,
  startKeyRequestBody,
  supportsVision,
  tokenDescription,
  tokenGenerator,
  today,
  visionRecorded,
  diffCatalog,
  tokenize,
  webSearch,
} from "../index.js";

// A rename that only updates index.d.ts, or a deleted constant, breaks a host adapter at load
// time in another repo; pinning the runtime surface turns that into a red test here instead.
test("the runtime exports match the declared .d.ts surface", async () => {
  const declared = [
    "BASE_URL", "TOKEN_ENV", "DEFAULT_CONTEXT", "MAX_OUTPUT", "MIN_CATALOG", "NOT_CHAT",
    "EXTRA_CHAT", "VISION", "ROOTS", "FALLBACK_MODELS", "EFFORT", "familyOf", "recommendedSampling", "rateBucket", "supportsVision", "visionRecorded", "diffCatalog", "displayName",
    "outputCap", "resolveToken", "mergeLiveModels", "fetchLiveModels", "SEARCH_URL", "webSearch", "tokenize",
    "DEFAULT_RERANK_MODEL", "rerank", "DEFAULT_OCR_MODEL", "MAX_OCR_IMAGE_BYTES", "imageDataUrl", "ocr",
    "TOKEN_GENERATOR", "tokenGenerator", "today", "dateFromUnix", "tokenDescription", "newTokenUrl",
    "startKeyRequestBody", "pollKeyRequestBody", "formatUserCode", "parseKeyRequestStart", "parseKeyRequestPoll",
    "nextInterval", "isFinal", "finalMessage", "shortHost", "keyName", "startKeyRequest", "pollKeyRequest",
  ];
  for (const name of declared) {
    assert.ok(name in core, `${name} is declared in index.d.ts but missing from index.js`);
  }
  assert.equal(typeof fetchLiveModels, "function");
});

test("fallback catalog is unique, chat-only, and big enough for the glitch guard", () => {
  assert.deepEqual(FALLBACK_MODELS.map((m) => m.id).sort(), [
    "alias-code", "alias-eve", "alias-fast", "alias-huge", "alias-large",
    "deepseek-v4.1-flash-at-hzdr",
  ].sort());
  // Seed and ROOTS must agree on every shared root: inheritance fills new aliases from ROOTS,
  // so a divergence would silently hand them the wrong picker window.
  for (const row of FALLBACK_MODELS) {
    if (row.root != null) {
      assert.equal(ROOTS[row.root]?.contextWindow, row.contextWindow, `${row.id} (root ${row.root})`);
    }
  }
  assert.ok(
    FALLBACK_MODELS.length >= MIN_CATALOG,
    `offline catalog (${FALLBACK_MODELS.length}) must stay at or above MIN_CATALOG (${MIN_CATALOG})`,
  );
  assert.equal(new Set(FALLBACK_MODELS.map((m) => m.id)).size, FALLBACK_MODELS.length, "duplicate ids");
  for (const model of FALLBACK_MODELS) {
    const chatID = model.id.startsWith("alias-") || EXTRA_CHAT.has(model.id);
    assert.ok(chatID, `${model.id} is neither an alias nor an allowlisted chat model`);
    assert.ok(!NOT_CHAT.test(model.id), `${model.id} looks like a non-chat endpoint`);
    assert.ok(
      Number.isInteger(model.contextWindow) && model.contextWindow > MAX_OUTPUT,
      `${model.id} must have room for the ${MAX_OUTPUT}-token output cap`,
    );
  }
});

test("the live merge filters a full live catalog down to real chat models", () => {
  // Two doors, one assertion (mergeLiveModels: allowlist then NOT_CHAT): name-shims like
  // gpt-3.5-turbo fail the alias-*/EXTRA_CHAT allowlist (commit 19e9635), while the bio
  // generators start with "alias-" and can only be stopped by NOT_CHAT — chat 400s
  // "Expecting value" on all five, measured 2026-11-22.
  const ids = [
    "alias-code", "gpt-3.5-turbo", "text-davinci-003",
    "alias-bindcraft", "alias-bioemu2", "alias-esmfold2", "alias-proteina-complexa", "alias-rfdiffusion3",
    "alias-visual-geometry", "alias-visual-geometry-omega", "alias-ocr",
  ].map((id) => ({ id, max_model_len: 262144 }));
  const kept = mergeLiveModels(ids).map((m) => m.id);
  assert.deepEqual(kept, ["alias-code"]);
  // The command-driven room mapper and OCR-only model are chat-shaped shims: filtered. CellGemma
  // is a real chat model and stays.
  assert.ok(NOT_CHAT.test("alias-visual-geometry"));
  assert.ok(NOT_CHAT.test("alias-visual-geometry-omega"));
  assert.ok(!NOT_CHAT.test("alias-cellgemma"));
  assert.ok(NOT_CHAT.test("alias-ocr"));
  // An explicit EXTRA_CHAT entry outranks the name heuristic: the Qwen4 prose contains "images".
  const prose = mergeLiveModels([
    { id: "Qwen 4 35B - very fast everyday chat, code & images, 256k context", root: "Qwen/Qwen4-35B-A3B", max_model_len: 262_144 },
  ]);
  assert.equal(prose.length, 1);
  assert.equal(prose[0].id, "Qwen 4 35B - very fast everyday chat, code & images, 256k context");
});

test("the ids the hosts hard-require stay in the catalog", () => {
  const byID = new Map(FALLBACK_MODELS.map((m) => [m.id, m]));
  // These carry the effort-map and picker wiring the host suites assert on; if one disappears the
  // live catalog changed and the hosts must be re-checked, so fail loudly here.
  for (const id of ["alias-code", "alias-fast", "alias-eve", "alias-huge", "deepseek-v4.1-flash-at-hzdr"]) {
    assert.ok(byID.has(id), `${id} is required by the host tests`);
  }
  assert.equal(byID.get("alias-fast")?.contextWindow, 131_072);
  assert.equal(byID.get("alias-huge")?.contextWindow, 1_048_576);
  // JSC's 2026-12-18 name harmonization repointed alias-code to the Qwen4-35B-A3B deployment; the
  // 2026-12-22 sync moved alias-large to the AWQ 940k root and alias-eve back to eve-esa (both
  // measured against /v1/models that day); both eve and code keep their measured windows.
  assert.equal(byID.get("alias-code")?.root, "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B");
  assert.equal(byID.get("alias-eve")?.root, "eve-esa/EVE-Instruct");
});

test("VISION and the measured context groups stay put", () => {
  assert.ok(VISION.has("alias-code"), "alias-code is the vision smoke-test alias");
  assert.ok(!VISION.has("alias-fast"), "alias-fast is text-only; claiming vision hides dropped images");
  assert.deepEqual([...VISION].sort(), [
    "alias-code", "alias-large", "alias-qwen3.8-27b", "alias-qwen3.8-flash-next",
    "alias-qwen38-27b", "alias-qwen38-quick", "deepseek-v4.1-flash-at-hzdr",
  ].sort());
});

test("vision decisions follow the measured deployment roots (2026-12-18 probes)", () => {
  for (const [root, info] of Object.entries(ROOTS)) {
    assert.equal(typeof info.vision, "boolean", `${root} has no recorded vision decision`);
    assert.equal(supportsVision({ id: "alias-new", root }), info.vision, `${root} vision decision`);
    assert.equal(visionRecorded({ id: "alias-new", root }), true, `${root} recording`);
  }
  assert.equal(supportsVision({ id: "alias-new", root: "made-up/Unprobed" }), false);
  assert.equal(visionRecorded({ id: "alias-new", root: "made-up/Unprobed" }), false);
  assert.equal(supportsVision({ id: "deepseek-v4.1-flash-at-hzdr", root: null }), true);
  assert.equal(visionRecorded({ id: "alias-new", root: null }), false);
});

test("a new alias inherits window and vision from a confirmed root", () => {
  const [model] = mergeLiveModels([{ id: "alias-new", root: "Qwen/Qwen3.8-27B-FP8" }]);
  assert.deepEqual(model, { id: "alias-new", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 });
  assert.equal(supportsVision(model), true);
  assert.equal(supportsVision({ id: "alias-new", root: "openai/gpt-oss-120b" }), false);
  assert.equal(mergeLiveModels([{ id: "alias-new", root: model.root, max_model_len: 65_536 }])[0].contextWindow, 65_536);
});

test("rate buckets follow exact named chat ids rather than deployments", () => {
  for (const id of [
    "alias-fast", "alias-code", "alias-large", "alias-huge", "alias-eve", "alias-ocr",
    "deepseek-v4.1-flash-at-hzdr",
  ]) assert.equal(rateBucket(id), id);
  for (const id of ["alias-qwen38-27b", "alias-qwen38-quick", "alias-embeddings", "Alias-fast", "unknown"])
    assert.equal(rateBucket(id), "default");
});

test("diffCatalog reports seed deaths, new ids, drift and family gaps", () => {
  const seed = [
    { id: "alias-code", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 },
    { id: "alias-fast", root: "openai/gpt-oss-120b", contextWindow: 131_072 },
    { id: "alias-gone", root: null, contextWindow: 262_144 },
    { id: "alias-repoint", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 },
  ];
  const live = [
    { id: "alias-code", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 },
    { id: "alias-fast", root: "openai/gpt-oss-120b", contextWindow: 65_536 },
    { id: "alias-repoint", root: "openai/gpt-oss-120b", contextWindow: 262_144 },
    { id: "alias-new", root: "nvidia/Qwen3.8-Flash-Next-NVFP4", contextWindow: 262_144 },
    { id: "alias-weird", root: "made-up/Thing-1", contextWindow: 131_072 },
  ];
  assert.deepEqual(diffCatalog(seed, live), {
    seedDead: ["alias-gone"],
    added: ["alias-new", "alias-weird"],
    windowChanged: [{ id: "alias-fast", seed: 131_072, live: 65_536 }],
    rootChanged: [{ id: "alias-repoint", seed: "Qwen/Qwen3.8-27B-FP8", live: "openai/gpt-oss-120b" }],
    familyGaps: ["alias-weird"],
  });
});

test("the family comes from the root when a pattern can read it, and from the alias otherwise", () => {
  // Historic: the vocabulary followed the alias (alias-code and alias-qwen38-27b shared a
  // deployment on 2026-12-09 yet accepted different words); the patterns now only label the
  // family. Superseded 2026-12-22: every family takes every word.
  assert.equal(familyOf("alias-code", "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B"), "permissive");
  assert.equal(familyOf("alias-code", null), "permissive");
  assert.equal(familyOf("alias-qwen38-27b", "Qwen/Qwen3.8-27B-FP8"), "qwen");
  assert.equal(familyOf("alias-qwen4-35b", "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B"), "permissive");
  assert.equal(familyOf("alias-qwen3.8-flash-next-940k", "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16"), "permissive");
  assert.equal(familyOf("07 - Qwen4-35B - Multimodal model from Dec 2026", "Qwen/Qwen4-35B-A3B-FP8"), "permissive");
  assert.equal(familyOf("90 - Qwen 4-35B-A3B on Juwels Booster", "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B"), "permissive");
  assert.equal(familyOf("alias-large", "nvidia/Qwen3.8-Flash-Next-NVFP4"), "qwen");
  assert.equal(familyOf("alias-fast", "openai/gpt-oss-120b"), "oss");
  assert.equal(familyOf("alias-eve", "/p/scratch/chpsadm/strube1/models/EVE-Instruct/serving"), "permissive");
  assert.equal(familyOf("alias-apertus", null), "permissive");
  assert.equal(familyOf("alias-muse-spark", null), "muse");
  assert.equal(familyOf("alias-mistral-large", null), "mistral");
  // The mistral5 label names the NemoChonk deployment; the pattern must win over /mistral/.
  assert.equal(familyOf("alias-mistral5-flash", "NemoChonk-Flash-422B-A24B-Preview"), "mistral5");
  // Ergo and Bienenelfe joined measured buckets on 2026-12-14 (effort probe, AGENTS.md technique).
  assert.equal(familyOf("alias-ergo", null), "mistral");
  assert.equal(familyOf("alias-bienenelfe-1.1", null), "permissive");
  // One EVE endpoint rejects every effort word, so it never sends the field.
  assert.equal(familyOf("20 - EVE-Instruct - Expert Earth Observation and Earth Science (ES) domains", null), "none");
  // A pattern too loose mislabels: bare /oss/ would match "colossus", and OpenCode keys the
  // Harmony hint on the oss family.
  assert.equal(familyOf("alias-colossus", null), "generic");
});

test("recommendedSampling reads the Qwen4 card per thinking state through the root", () => {
  const model = { id: "alias-code", root: "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B" };
  assert.deepEqual(core.recommendedSampling(model, true), { temperature: 1, topP: 0.95 });
  assert.deepEqual(core.recommendedSampling(model, false), { temperature: 0.7, topP: 0.8 });
});

test("recommendedSampling keeps the Qwen3 card to qwen3 only", () => {
  const qwen3 = { id: "alias-qwen3", root: "Qwen/Qwen3-32B" };
  assert.deepEqual(core.recommendedSampling(qwen3, true), { temperature: 0.6, topP: 0.95 });
  assert.deepEqual(core.recommendedSampling(qwen3, false), { temperature: 0.7, topP: 0.8 });
  assert.deepEqual(
    core.recommendedSampling({ id: "qwen3-coder", root: null }, false),
    { temperature: 0.7, topP: 0.8 },
  );
  assert.equal(core.recommendedSampling({ id: "alias-qwen38", root: "Qwen/Qwen3.8-27B-FP8" }, true), null);
  assert.equal(core.recommendedSampling({ id: "qwen35", root: null }, true), null);
});

test("recommendedSampling covers DeepSeek, gpt-oss and Kimi K2, and skips non-chat ids", () => {
  assert.deepEqual(
    core.recommendedSampling({ id: "deepseek-v4.1-flash-at-hzdr", root: null }, true),
    { temperature: 1, topP: 0.95 },
  );
  assert.deepEqual(
    core.recommendedSampling({ id: "alias-ds", root: "/p/scratch/chpsadm/strube1/models/DeepSeek-V4.1-Flash-1214" }, false),
    { temperature: 1, topP: 0.95 },
  );
  assert.equal(core.recommendedSampling({ id: "deepseek-v3", root: null }, true), null);
  assert.deepEqual(
    core.recommendedSampling({ id: "alias-fast", root: "openai/gpt-oss-120b" }, false),
    { temperature: 1, topP: 1 },
  );
  assert.deepEqual(
    core.recommendedSampling({ id: "Kimi-K2-Instruct", root: null }, true),
    { temperature: 0.6, topP: null },
  );
  assert.equal(core.recommendedSampling({ id: "alias-kimi-k25", root: "Kimi-K2.5-Instruct" }, true), null);
  assert.equal(core.recommendedSampling({ id: "kimi-k20", root: null }, true), null);
  assert.equal(core.recommendedSampling({ id: "alias-kimi-k31-pro", root: "Kimi-K3.1-Pro" }, true), null);
  assert.equal(core.recommendedSampling({ id: "alias-qwen3-4b-embeddings", root: "Qwen/Qwen3-32B" }, true), null);
  // The non-chat guard reads the id only; a path segment in the root cannot suppress a chat row.
  assert.deepEqual(
    core.recommendedSampling({ id: "alias-qwen3-chat", root: "/models/image/Qwen3-8B" }, false),
    { temperature: 0.7, topP: 0.8 },
  );
});

test("every effort family maps onto a known backend vocabulary", () => {
  for (const [family, rule] of Object.entries(EFFORT)) {
    if (rule === null) continue;
    for (const [level, effort] of Object.entries(rule)) {
      assert.ok(level.length > 0, `${family} has an empty level`);
      assert.ok(effort === null || typeof effort === "string", `${family}.${level} must be a string or null`);
    }
  }
  // JSC unified the gateway on 2026-12-22 (measured: all 33 live chat aliases x all seven words
  // answer 200). Every family sends the identity map, generic included: all seven levels, no
  // hidden words, no translations. The per-family vocabularies measured until then are history.
  for (const [family, rule] of Object.entries(EFFORT)) {
    if (rule === null) continue; // the retired 20 - EVE guard never sends the field
    assert.equal(Object.keys(rule).length, 7, `${family} must offer all seven levels`);
    for (const [level, effort] of Object.entries(rule)) {
      assert.equal(effort, level, `${family}.${level} must send its own name`);
    }
  }
  assert.equal(EFFORT.none, null, "the no-reasoning guard stays silent");
  // The measured all-words models keep the permissive label, not generic.
  for (const id of [
    "alias-huge",
    // Measured 2026-12-18 after the JSC repoint: all four take every word.
    "alias-code",
    "alias-qwen4-35b",
    "alias-eve",
    "alias-qwen3.8-flash-next-940k",
    "alias-glm-5.3-flash",
    "alias-mimo-v2.6-flash",
    "alias-mimo-v2.6-pro",
    "alias-aleph-kolibri-1",
    "alias-apertus",
    "alias-arete",
    "alias-hyper-arete",
    "alias-hyperqwen",
    "alias-medgemma",
    "alias-science",
    "alias-cellgemma",
    "trustllm-v2-8b-sft",
    "alias-bienenelfe-1.1",
    // Measured 2026-12-16: the two EXTRA_CHAT prose rows take all seven words too.
    "Qwen 3.8 Flash Next 125B - strong general model, ~940k context",
    "Qwen 4 35B - very fast everyday chat, code & images, 256k context",
  ]) {
    assert.equal(familyOf(id, null), "permissive", `${id} must take the measured family`);
  }
  // The prose pattern catches the prose rows even though their names/roots name qwen builds.
  assert.equal(familyOf("Qwen 4 35B - very fast everyday chat, code & images, 256k context", "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B"), "permissive");
  assert.equal(familyOf("Qwen 3.8 Flash Next 125B - strong general model, ~940k context", "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16"), "permissive");
});

test("every fallback catalog family has an EFFORT entry", () => {
  // A FAMILY pattern without a matching EFFORT entry throws in the hosts at request time, not here.
  for (const model of FALLBACK_MODELS) {
    assert.ok(familyOf(model.id, model.root) in EFFORT, `${model.id} has no EFFORT entry for its family`);
  }
});

test("displayName leads with the root; the alias rides along only for OpenCode", () => {
  const fast = { id: "alias-fast", root: "openai/gpt-oss-120b", contextWindow: 131_072 };
  const code = { id: "alias-code", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 };
  const huge = { id: "alias-huge", root: null, contextWindow: 1_048_576 };
  // pi's row prints the id itself, so its name is the root alone: the row reads "alias (root)"
  // without doubling the id.
  assert.equal(displayName(fast), "openai/gpt-oss-120b");
  assert.equal(displayName(code), "Qwen/Qwen3.8-27B-FP8");
  assert.equal(displayName(huge), "alias-huge");
  // OpenCode never prints the id separately, so the alias rides in the name: deployment first so
  // the aliases of one model sort together, alias in parens so the typed id stays visible.
  assert.equal(displayName(fast, true), "openai/gpt-oss-120b (alias-fast)");
});

// Long absolute path roots should be shortened to their basename.
test("displayName shortens long absolute path roots", () => {
  const model = { id: "alias-kimi-k3-1m", root: "/p/scratch/chpsadm/strube1/models/Kimi-K3-NVFP4", contextWindow: 262_144 };
  assert.equal(displayName(model), "Kimi-K3-NVFP4");
  assert.equal(displayName(model, true), "Kimi-K3-NVFP4 (alias-kimi-k3-1m)");
});

// alias-mistral-large reports itself as its own root; printing it twice is the only bug there.
test("displayName drops a root that is the alias itself", () => {
  const model = { id: "alias-mistral-large", root: "alias-mistral-large", contextWindow: 262_144 };
  assert.equal(displayName(model), "alias-mistral-large");
  assert.equal(displayName(model, true), "alias-mistral-large");
});

// JSC's descriptive ids name a deployment; the picker needs the model, not the queue number and prose.
test("displayName keeps only the model name out of a descriptive id", () => {
  const model = {
    id: "90 - Qwen 3.8-Flash-Next-125B-AWQ-W4A16 on Juwels Booster - An excellent model from September 2026",
    root: "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16",
    contextWindow: 940_000,
  };
  assert.equal(displayName(model), "Qwen-3.8-Flash-Next-125B-AWQ-W4A16");
  assert.equal(displayName(model, true), "Qwen-3.8-Flash-Next-125B-AWQ-W4A16");
  assert.equal(displayName({ id: "My model on a server", root: null }), "My model on a server");
});

// The EXTRA_CHAT prose rows are identified by their deployment: the selling text is not identity.
test("displayName shows an EXTRA_CHAT prose row as its root", () => {
  const awq = {
    id: "Qwen 3.8 Flash Next 125B - strong general model, ~940k context",
    root: "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16",
    contextWindow: 940_000,
  };
  assert.equal(displayName(awq), "Qwen3.8-Flash-Next-AWQ-W4A16");
  assert.equal(displayName(awq, true), "Qwen3.8-Flash-Next-AWQ-W4A16");
  const qwen4 = {
    id: "Qwen 4 35B - very fast everyday chat, code & images, 256k context",
    root: "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B",
    contextWindow: 262_144,
  };
  // An absolute root shows its basename, the same as the live picker (measured root 2026-12-16).
  assert.equal(displayName(qwen4), "Qwen4-35B-A3B");
  // Both prose rows read images (measured 2026-12-16: red PNG answered "Red"), via their roots.
  assert.equal(supportsVision(awq), true);
  assert.equal(supportsVision(qwen4), true);
  // Rootless EXTRA_CHAT keeps its id; a rooted non-prose row follows the alias rule (pi root-only,
  // OpenCode root + id) thanks to the dash guard, which otherwise would strip the id from
  // OpenCode's label.
  assert.equal(displayName({ id: "deepseek-v4.1-flash-at-hzdr", root: null }), "deepseek-v4.1-flash-at-hzdr");
  assert.equal(displayName({ id: "deepseek-v4.1-flash-at-hzdr", root: "deepseek-ai/DeepSeek-V4.1" }), "deepseek-ai/DeepSeek-V4.1");
  assert.equal(displayName({ id: "deepseek-v4.1-flash-at-hzdr", root: "deepseek-ai/DeepSeek-V4.1" }, true), "deepseek-ai/DeepSeek-V4.1 (deepseek-v4.1-flash-at-hzdr)");
  assert.equal(displayName({ id: "alias-fast", root: "openai/gpt-oss-120b" }), "openai/gpt-oss-120b");
});

test("outputCap keeps the output limit under the window with prompt room", () => {
  assert.equal(outputCap(262_144), MAX_OUTPUT, "a normal window keeps the gateway ceiling");
  assert.equal(outputCap(1_048_576), MAX_OUTPUT);
  // A shrunken live window must leave room for the prompt, not equal the whole window (HTTP 400).
  assert.equal(outputCap(8_192), 8_192 - 1_024);
  assert.ok(outputCap(2_048) < 2_048, "output must leave room inside a tiny window");
  assert.ok(outputCap(1_024) >= 1, "never zero, or the model is unusable rather than small");
});

test("resolveToken normalizes both hosts' credential shapes", () => {
  // A key pasted with a space is what the gateway 401s on; trimming is the whole point.
  assert.equal(resolveToken({ type: "key", key: "  glpat-x  " }, undefined), "glpat-x");
  assert.equal(resolveToken({ type: "api_key", key: " glpat-y\n" }, undefined), "glpat-y");
  assert.equal(resolveToken(undefined, "  env-token "), "env-token");
  // pi's credential wins over the env var, matching how each host actually authorizes a request.
  assert.equal(resolveToken({ type: "api_key", key: "stored" }, "env"), "stored");
  assert.equal(resolveToken(undefined, undefined), undefined);
  assert.equal(resolveToken({ type: "key", key: "   " }, ""), undefined, "whitespace-only is unconfigured");
  assert.equal(resolveToken({ type: "key", key: 12345 }, "env"), "env", "a non-string key is not a token");
});

test("mergeLiveModels keeps chat aliases and fills omitted metadata from the fallback", () => {
  const merged = mergeLiveModels([
    { id: "alias-code" },
    { id: "alias-new", max_model_len: 65_536 },
    { id: "alias-new", max_model_len: 1 },
    { id: "alias-embed" },
    { id: "alias-Video-gen" },
    { id: "deepseek-v4.1-flash-at-hzdr", root: "deepseek-ai/DeepSeek-V4.1-Flash-1017", max_input_tokens: 100_000 },
    { id: "alias-unknown", max_model_len: 0 },
    { id: "alias-default" },
  ]);

  assert.deepEqual(merged, [
    { id: "alias-code", root: "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B", contextWindow: 262_144 },
    { id: "alias-new", root: null, contextWindow: 65_536 },
    { id: "deepseek-v4.1-flash-at-hzdr", root: "deepseek-ai/DeepSeek-V4.1-Flash-1017", contextWindow: 100_000 },
    { id: "alias-unknown", root: null, contextWindow: DEFAULT_CONTEXT },
  ]);
});

test("mergeLiveModels keeps one alias per deployment: named-rate row first, then shortest id", () => {
  const merged = mergeLiveModels([
    { id: "alias-ability", root: "org/Model" },
    { id: "alias-bravo", root: "org/Model" },
    { id: "alias-xxxx", root: "org/Other" },
    { id: "alias-large", root: "org/Other" },
    { id: "alias-lone", root: null },
  ]);
  // alias-bravo: the shorter id wins over alias-ability (both in the default bucket).
  // alias-large: the named-rate row wins over the shorter alias-xxxx.
  // alias-lone: a null root is its own group.
  assert.deepEqual(
    merged.map((m) => m.id),
    ["alias-bravo", "alias-large", "alias-lone"],
  );
});

test("fetchLiveModels authenticates and accepts a healthy live catalog", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(
      JSON.stringify({
        data: Array.from({ length: MIN_CATALOG }, (_, index) => ({
          id: `alias-live-${index}`,
          max_model_len: 65_536,
        })),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const models = await fetchLiveModels("  secret-token  ");

  assert.equal(seen.url, `${BASE_URL}/models`);
  // The token was passed with spaces; the wire value must not carry them.
  assert.equal(seen.init.headers.authorization, "Bearer secret-token");
  assert.equal(seen.init.headers.accept, "application/json");
  assert.equal(models.length, MIN_CATALOG);
  assert.deepEqual(models[0], { id: "alias-live-0", root: null, contextWindow: 65_536 });
});

test("fetchLiveModels rejects an unhealthy gateway response", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  globalThis.fetch = async () => new Response("unauthorized", { status: 401 });
  await assert.rejects(fetchLiveModels("bad-token"), /HTTP 401/);

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ data: [{ id: "alias-only" }] }), { status: 200 });
  await assert.rejects(fetchLiveModels("bad-token"), new RegExp(`minimum ${MIN_CATALOG}`));

  globalThis.fetch = async () => new Response(JSON.stringify({ models: [] }), { status: 200 });
  await assert.rejects(fetchLiveModels("bad-token"), /unexpected payload/);
});

test("the glitch floor counts the gateway answer before the dedupe", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  // Five chat aliases on four deployments: a healthy gateway answer that the dedupe shrinks
  // below MIN_CATALOG. If the floor moved after the dedupe, this would throw and both hosts
  // would silently keep the offline seed.
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        data: [
          { id: "alias-aaa", root: "org/Model" },
          { id: "alias-bbb", root: "org/Model" },
          { id: "alias-ccc", root: "org/Two" },
          { id: "alias-ddd" },
          { id: "alias-eee" },
        ],
      }),
      { status: 200 },
    );

  const models = await fetchLiveModels("token");
  assert.deepEqual(models.map((m) => m.id).sort(), ["alias-aaa", "alias-ccc", "alias-ddd", "alias-eee"]);
});

test("the gateway URL and env var are the ones the hosts advertise", () => {
  assert.equal(BASE_URL, "https://api.blablador.fz-juelich.de/v1");
  assert.equal(TOKEN_ENV, "BLABLADOR_API_TOKEN");
});

test("webSearch queries the SearXNG instance and normalizes results", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(
      JSON.stringify({
        results: Array.from({ length: 10 }, (_, i) => ({
          title: `Result ${i}`,
          url: `https://example.com/${i}`,
          content: `Snippet ${i}`,
          publishedDate: i === 0 ? "2026-11-01T00:00:00Z" : "",
        })),
      }),
      { status: 200 },
    );
  };

  const results = await webSearch("test query", { categories: "science" });

  assert.match(seen.url, /^https:\/\/search\.blablador\.fz-juelich\.de\/search\?/);
  assert.match(seen.url, /q=test\+query/);
  assert.match(seen.url, /categories=science/);
  // Anonymous: no Authorization header on the wire.
  assert.equal(seen.init.headers.authorization, undefined);
  assert.equal(results.length, 6, "capped at 6");
  assert.deepEqual(results[0], {
    title: "Result 0",
    url: "https://example.com/0",
    content: "Snippet 0",
    published: Date.parse("2026-11-01T00:00:00Z"),
  });
  assert.equal(results[1].published, undefined, "an empty publishedDate is undefined");
});

test("webSearch rejects an unhealthy search answer", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  globalThis.fetch = async () => new Response("nope", { status: 500 });
  await assert.rejects(webSearch("q"), /HTTP 500/);

  globalThis.fetch = async () => new Response(JSON.stringify({ no_results: true }), { status: 200 });
  await assert.rejects(webSearch("q"), /unexpected payload/);
});

test("tokenize counts a prompt and returns the model ceiling", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(JSON.stringify({ count: 8, max_model_len: 131072, tokens: [1, 2, 3] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const result = await tokenize("alias-fast", "hello world", "  tok  ");

  assert.equal(seen.url, `${BASE_URL.replace(/\/v1$/, "")}/tokenize`);
  assert.equal(seen.init.method, "POST");
  // The token is trimmed before it goes to the wire (a pasted key with spaces 401s).
  assert.equal(seen.init.headers.authorization, "Bearer tok");
  assert.deepEqual(JSON.parse(seen.init.body), { model: "alias-fast", prompt: "hello world" });
  assert.deepEqual(result, { count: 8, maxModelLen: 131072 });
});

test("tokenize rejects an unhealthy answer", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  globalThis.fetch = async () => new Response("nope", { status: 404 });
  await assert.rejects(tokenize("alias-fast", "x", "tok"), /HTTP 404/);
});

test("tokenize names a backend that has no tokenizer endpoint", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  // Measured: the 1M deployments answer /tokenize with 200 and their HTML landing page.
  globalThis.fetch = async () =>
    new Response("<html><title>Synapse Server</title></html>", {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  await assert.rejects(tokenize("alias-huge", "x", "tok"), /not available for "alias-huge"/);
});

test("rerank posts to /v1/rerank and normalizes the results", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(
      JSON.stringify({
        model: "alias-qwen3-4b-reranker",
        results: [
          { index: 1, relevance_score: 0.91 },
          { index: 0, relevance_score: 0.34 },
        ],
        usage: { total_tokens: 12 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const result = await rerank("What is the capital of France?", ["Berlin", "Paris"], "  tok  ");

  // Under /v1 (the gateway root hosts /tokenize, not this).
  assert.equal(seen.url, `${BASE_URL}/rerank`);
  assert.equal(seen.init.method, "POST");
  // The token is trimmed before it goes to the wire (a pasted key with spaces 401s).
  assert.equal(seen.init.headers.authorization, "Bearer tok");
  assert.deepEqual(JSON.parse(seen.init.body), {
    model: DEFAULT_RERANK_MODEL, // the default, on the wire
    query: "What is the capital of France?",
    documents: ["Berlin", "Paris"],
  });
  // relevance_score -> score; everything else in the answer is dropped.
  assert.deepEqual(result, { results: [{ index: 1, score: 0.91 }, { index: 0, score: 0.34 }] });
});

test("rerank rejects an unhealthy answer", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  globalThis.fetch = async () => new Response("nope", { status: 404 });
  await assert.rejects(rerank("q", ["a"], "tok"), /HTTP 404/);

  globalThis.fetch = async () => new Response(JSON.stringify({ no_results: true }), { status: 200 });
  await assert.rejects(rerank("q", ["a"], "tok"), /unexpected payload/);
});

test("the rerank aliases are not chat models", () => {
  // A gateway rename that drops "rerank" from the alias would leak these into the picker.
  assert.ok(NOT_CHAT.test("alias-qwen3-4b-reranker"));
  assert.ok(NOT_CHAT.test("alias-qwen3-8b-reranking"));
});

test("imageDataUrl recognizes supported image bytes and rejects others", () => {
  assert.equal(imageDataUrl(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), "data:image/png;base64,iVBORw0KGgo=");
  assert.equal(imageDataUrl(Buffer.from([0xff, 0xd8, 0xff, 0x00])), "data:image/jpeg;base64,/9j/AA==");
  assert.equal(imageDataUrl(Buffer.from("GIF89a", "ascii")), "data:image/gif;base64,R0lGODlh");
  assert.equal(imageDataUrl(Buffer.from("RIFF\0\0\0\0WEBP", "ascii")), "data:image/webp;base64,UklGRgAAAABXRUJQ");
  assert.equal(imageDataUrl(Buffer.from("%PDF-1.7", "ascii")), undefined);
  assert.equal(imageDataUrl(Buffer.alloc(0)), undefined);
});

test("ocr posts one image part to chat completions", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(JSON.stringify({ choices: [{ message: { content: "# HELLO OCR 123" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const image = "data:image/png;base64,AAAA";
  const result = await ocr(image, "  tok  ");

  assert.equal(result, "# HELLO OCR 123");
  assert.equal(seen.url, `${BASE_URL}/chat/completions`);
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers.authorization, "Bearer tok");
  assert.deepEqual(JSON.parse(seen.init.body), {
    model: DEFAULT_OCR_MODEL,
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: image } }] }],
    max_tokens: 4096,
    temperature: 0,
  });
  assert.equal(DEFAULT_OCR_MODEL, "alias-ocr");
  assert.equal(MAX_OCR_IMAGE_BYTES, 20 * 1024 * 1024);
});

test("ocr rejects unhealthy or malformed answers", async (t) => {
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });

  globalThis.fetch = async () => new Response("nope", { status: 400 });
  await assert.rejects(ocr("data:image/png;base64,AAAA", "tok"), /HTTP 400/);

  globalThis.fetch = async () => new Response(JSON.stringify({ choices: [] }), { status: 200 });
  await assert.rejects(ocr("data:image/png;base64,AAAA", "tok"), /unexpected payload/);
});

// Top-level merge fields from the saved 2026-12-14 /v1/models answer; expected is the deduped
// merge: one alias per deployment (named-rate row first, then shortest id), plus the two
// EXTRA_CHAT descriptive ids, in payload order.
test("the 2026-12-14 gateway payload merges to one entry per deployment", () => {
  const payload = [
    {"id":"70 - EVE-Instruct - Expert Earth Observation and Earth Science (ES) domains","root":"eve-esa/EVE-Instruct","max_model_len":131072},
    {"id":"alias-eve","root":"eve-esa/EVE-Instruct","max_model_len":131072},
    {"id":"01 - GPT-OSS-120b - an open model released by OpenAI in August 2025","root":"openai/gpt-oss-120b","max_model_len":131072},
    {"id":"alias-fast","root":"openai/gpt-oss-120b","max_model_len":131072},
    {"id":"02 - Qwen3.8-Flash-Next-NVFP4, general purpose large model","root":"nvidia/Qwen3.8-Flash-Next-NVFP4","max_model_len":262144},
    {"id":"alias-large","root":"nvidia/Qwen3.8-Flash-Next-NVFP4","max_model_len":262144},
    {"id":"alias-qwen3.8-flash-next","root":"nvidia/Qwen3.8-Flash-Next-NVFP4","max_model_len":262144},
    {"id":"alias-embeddings","root":"Qwen/Qwen3-Embedding-8B","max_model_len":8192},
    {"id":"gpt-3.5-turbo","root":"Qwen/Qwen3-Embedding-8B","max_model_len":8192},
    {"id":"text-davinci-003","root":"Qwen/Qwen3-Embedding-8B","max_model_len":8192},
    {"id":"text-embedding-ada-002","root":"Qwen/Qwen3-Embedding-8B","max_model_len":8192},
    {"id":"alias-qwen3-8b-embeddings","root":"Qwen/Qwen3-Embedding-8B","max_model_len":8192},
    {"id":"07 - Qwen3.8-27B-FP8 - Multimodal model from Aug 2026","root":"Qwen/Qwen3.8-27B-FP8","max_model_len":262144},
    {"id":"alias-qwen38-27b","root":"Qwen/Qwen3.8-27B-FP8","max_model_len":262144},
    {"id":"alias-code","root":"Qwen/Qwen3.8-27B-FP8","max_model_len":262144},
    {"id":"07 - Qwen4-35B - Multimodal model from Dec 2026","root":"Qwen/Qwen4-35B-A3B-FP8","max_model_len":1048576},
    {"id":"alias-qwen4-35b","root":"Qwen/Qwen4-35B-A3B-FP8","max_model_len":1048576},
    {"id":"999 - FLUX.2-dev - An image generator (Black Forest Labs)","root":"/p/scratch/chpsadm/strube1/models/FLUX.2-dev","max_model_len":null},
    {"id":"999 - Qwen-Image-2.1 on JUWELS Booster (generation + editing)","root":"/p/scratch/chpsadm/strube1/models/Qwen-Image-2.1"},
    {"id":"Anonymizer: M-size ShinrAI PII 1.3","root":null},
    {"id":"Apertus 1.5 70B (Swiss AI) - fully open, many European languages, 256k context","root":"/p/scratch/chpsadm/strube1/models/Apertus-v1.5-70B","max_model_len":262144},
    {"id":"Bienenelfe 1.1 (Aleph Alpha) - German-made model, 256k context","root":"/p/scratch/chpsadm/strube1/models/Kolibri-1.1","max_model_len":262144},
    {"id":"CellGemma E4B - single-cell perturbation response (Google DeepMind)","root":"/p/scratch/chpsadm/strube1/models/cellgemma-e4b","max_model_len":16384},
    {"id":"DeepSeek V4.1 Flash 1214 - fast reasoning & coding, 1M context","root":"/p/scratch/chpsadm/strube1/models/DeepSeek-V4.1-Flash-1214","max_model_len":1048576},
    {"id":"EVE - Earth observation & Earth science expert, 128k context","root":"/p/scratch/chpsadm/strube1/models/EVE-Instruct/serving","max_model_len":131072},
    {"id":"Ergo (Amazon) - coding & agentic tool use, 512k context","root":"/p/scratch/chpsadm/strube1/models/Ergo","max_model_len":524288},
    {"id":"GLM-5.3 Flash - very fast general chat & coding, 1M context","root":"/p/scratch/chpsadm/strube1/models/GLM-5.3-Flash-AWQ-W4A16","max_model_len":1048576},
    {"id":"Hydrogen 1.0 - science: chemistry, materials, life sciences, 256k context","root":"/p/scratch/chpsadm/strube1/models/Hydrogen-1.0-NVFP4","max_model_len":262144},
    {"id":"Kimi K3.1 Pro - strongest all-rounder: reasoning, code, images, 1M context","root":"/p/scratch/chpsadm/strube1/models/Kimi-K3.1-Pro","max_model_len":1048576},
    {"id":"MedGemma 2 - medical text & image questions, 128k context","root":"/p/scratch/chpsadm/strube1/models/medgemma-2-26b-a4b-it","max_model_len":131072},
    {"id":"MiMo V2.6 Flash - fastest reasoning model, 512k context","root":"/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Flash-RL","max_model_len":524288},
    {"id":"MiMo V2.6 Pro - deep reasoning & math, 1M context","root":"/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Pro-RL","max_model_len":1048576},
    {"id":"Mistral 4 Large - European model, multilingual, 256k context","root":"alias-mistral-large","max_model_len":262144},
    {"id":"Muse Spark Open 816B - large general model, 1M context","root":"/p/scratch/chpsadm/strube1/models/Muse-Spark-Open-816B-A42B","max_model_len":1048576},
    {"id":"Qwen 3.8 Flash Next 125B - strong general model, ~940k context","root":"/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16","max_model_len":940000},
    {"id":"Qwen 4 35B - very fast everyday chat, code & images, 256k context","root":"/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B","max_model_len":262144},
    {"id":"Swift Qwen 3.8 27B - quick answers & code, 256k context","root":"/p/scratch/chpsadm/strube1/models/Swift-1.5-Qwen3.8-27b","max_model_len":262144},
    {"id":"alias-aleph-kolibri-1","root":"/p/scratch/chpsadm/strube1/models/Kolibri-1.1","max_model_len":262144},
    {"id":"alias-anonymizer","root":null},
    {"id":"alias-apertus","root":"/p/scratch/chpsadm/strube1/models/Apertus-v1.5-70B","max_model_len":262144},
    {"id":"alias-apertus-70b","root":"/p/scratch/chpsadm/strube1/models/Apertus-v1.5-70B","max_model_len":262144},
    {"id":"alias-arete","root":"/p/haicluster/llama/FastChat/models/HyperArete-27B-W4A16","max_model_len":150000},
    {"id":"alias-bienenelfe-1.1","root":"/p/scratch/chpsadm/strube1/models/Kolibri-1.1","max_model_len":262144},
    {"id":"alias-bindcraft","root":"/p/scratch/chpsadm/strube1/molecular/src/bindcraft","max_model_len":null},
    {"id":"alias-bioemu2","root":"/p/scratch/chpsadm/strube1/molecular/src/bioemu2","max_model_len":null},
    {"id":"alias-cellgemma","root":"/p/scratch/chpsadm/strube1/models/cellgemma-e4b","max_model_len":16384},
    {"id":"alias-clef","root":"/p/scratch/chpsadm/strube1/models/clef-flash","max_model_len":16384},
    {"id":"alias-deepseek-v41-flash-booster","root":"/p/scratch/chpsadm/strube1/models/DeepSeek-V4.1-Flash-1214","max_model_len":1048576},
    {"id":"alias-ergo","root":"/p/scratch/chpsadm/strube1/models/Ergo","max_model_len":524288},
    {"id":"alias-esmfold2","root":"/p/scratch/chpsadm/strube1/molecular/src/esmfold2","max_model_len":null},
    {"id":"alias-flux2","root":"/p/scratch/chpsadm/strube1/models/FLUX.2-dev","max_model_len":null},
    {"id":"alias-glm-5.3-flash","root":"/p/scratch/chpsadm/strube1/models/GLM-5.3-Flash-AWQ-W4A16","max_model_len":1048576},
    {"id":"alias-huge","root":"/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Pro-RL","max_model_len":1048576},
    {"id":"alias-hyper-arete","root":"/p/haicluster/llama/FastChat/models/HyperArete-27B-W4A16","max_model_len":150000},
    {"id":"alias-hyperqwen","root":"/p/haicluster/llama/FastChat/models/HyperQwen/models/Qwen3.8-27B-W4A16-AutoRound","max_model_len":150000},
    {"id":"alias-hyperqwen-27b","root":"/p/haicluster/llama/FastChat/models/HyperQwen/models/Qwen3.8-27B-W4A16-AutoRound","max_model_len":150000},
    {"id":"alias-image","root":"/p/scratch/chpsadm/strube1/models/Qwen-Image-2.1"},
    {"id":"alias-kimi-k3-1m","root":"/p/scratch/chpsadm/strube1/models/Kimi-K3.1-Pro","max_model_len":1048576},
    {"id":"alias-kimi-k31-pro","root":"/p/scratch/chpsadm/strube1/models/Kimi-K3.1-Pro","max_model_len":1048576},
    {"id":"alias-medgemma","root":"/p/scratch/chpsadm/strube1/models/medgemma-2-26b-a4b-it","max_model_len":131072},
    {"id":"alias-mimo-v2.6-flash","root":"/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Flash-RL","max_model_len":524288},
    {"id":"alias-mimo-v2.6-pro","root":"/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Pro-RL","max_model_len":1048576},
    {"id":"alias-mistral-large","root":"alias-mistral-large","max_model_len":262144},
    {"id":"alias-muse-spark","root":"/p/scratch/chpsadm/strube1/models/Muse-Spark-Open-816B-A42B","max_model_len":1048576},
    {"id":"alias-ocr","root":null,"max_model_len":262144},
    {"id":"alias-proteina-complexa","root":"/p/scratch/chpsadm/strube1/molecular/src/proteina-complexa","max_model_len":null},
    {"id":"alias-qwen3-4b-embeddings","root":"/p/scratch/chpsadm/strube1/models/Qwen3-Embedding-4B","max_model_len":32768},
    {"id":"alias-qwen3-4b-reranker","root":"/p/scratch/chpsadm/strube1/models/Qwen3-Reranker-4B","max_model_len":32768},
    {"id":"alias-qwen3-4b-reranking","root":"/p/scratch/chpsadm/strube1/models/Qwen3-Reranker-4B","max_model_len":32768},
    {"id":"alias-qwen3-8b-reranking","root":"/p/scratch/chpsadm/strube1/models/Qwen3-Reranker-8B","max_model_len":131072},
    {"id":"alias-qwen38-quick","root":"/p/scratch/chpsadm/strube1/models/Swift-1.5-Qwen3.8-27b","max_model_len":262144},
    {"id":"alias-rfdiffusion3","root":"/p/scratch/chpsadm/strube1/molecular/src/rfdiffusion3","max_model_len":null},
    {"id":"alias-science","root":"/p/scratch/chpsadm/strube1/models/Hydrogen-1.0-NVFP4","max_model_len":262144},
    {"id":"alias-video","root":null},
    {"id":"alias-visual-geometry","root":"alias-visual-geometry","max_model_len":32768},
    {"id":"alias-voice-drama3","root":"/p/scratch/chpsadm/strube1/drama3-a100-20261014/models/drama-3","max_model_len":262144},
    {"id":"deepseek-v4.1-flash-at-hzdr","root":null,"max_input_tokens":1048576},
    {"id":"faster-whisper-large-v3","root":null},
    {"id":"vggt-omega-1b","root":"vggt-omega-1b","max_model_len":32768},
  ];
  const expected = [
    {"id":"alias-eve","root":"eve-esa/EVE-Instruct","contextWindow":131072},
    {"id":"alias-fast","root":"openai/gpt-oss-120b","contextWindow":131072},
    {"id":"alias-large","root":"nvidia/Qwen3.8-Flash-Next-NVFP4","contextWindow":262144},
    {"id":"alias-code","root":"Qwen/Qwen3.8-27B-FP8","contextWindow":262144},
    {"id":"alias-qwen4-35b","root":"Qwen/Qwen4-35B-A3B-FP8","contextWindow":1048576},
    {"id":"Qwen 3.8 Flash Next 125B - strong general model, ~940k context","root":"/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16","contextWindow":940000},
    {"id":"Qwen 4 35B - very fast everyday chat, code & images, 256k context","root":"/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B","contextWindow":262144},
    {"id":"alias-bienenelfe-1.1","root":"/p/scratch/chpsadm/strube1/models/Kolibri-1.1","contextWindow":262144},
    {"id":"alias-apertus","root":"/p/scratch/chpsadm/strube1/models/Apertus-v1.5-70B","contextWindow":262144},
    {"id":"alias-arete","root":"/p/haicluster/llama/FastChat/models/HyperArete-27B-W4A16","contextWindow":150000},
    {"id":"alias-cellgemma","root":"/p/scratch/chpsadm/strube1/models/cellgemma-e4b","contextWindow":16384},
    {"id":"alias-deepseek-v41-flash-booster","root":"/p/scratch/chpsadm/strube1/models/DeepSeek-V4.1-Flash-1214","contextWindow":1048576},
    {"id":"alias-ergo","root":"/p/scratch/chpsadm/strube1/models/Ergo","contextWindow":524288},
    {"id":"alias-glm-5.3-flash","root":"/p/scratch/chpsadm/strube1/models/GLM-5.3-Flash-AWQ-W4A16","contextWindow":1048576},
    {"id":"alias-huge","root":"/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Pro-RL","contextWindow":1048576},
    {"id":"alias-hyperqwen","root":"/p/haicluster/llama/FastChat/models/HyperQwen/models/Qwen3.8-27B-W4A16-AutoRound","contextWindow":150000},
    {"id":"alias-kimi-k3-1m","root":"/p/scratch/chpsadm/strube1/models/Kimi-K3.1-Pro","contextWindow":1048576},
    {"id":"alias-medgemma","root":"/p/scratch/chpsadm/strube1/models/medgemma-2-26b-a4b-it","contextWindow":131072},
    {"id":"alias-mimo-v2.6-flash","root":"/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Flash-RL","contextWindow":524288},
    {"id":"alias-mistral-large","root":"alias-mistral-large","contextWindow":262144},
    {"id":"alias-muse-spark","root":"/p/scratch/chpsadm/strube1/models/Muse-Spark-Open-816B-A42B","contextWindow":1048576},
    {"id":"alias-qwen38-quick","root":"/p/scratch/chpsadm/strube1/models/Swift-1.5-Qwen3.8-27b","contextWindow":262144},
    {"id":"alias-science","root":"/p/scratch/chpsadm/strube1/models/Hydrogen-1.0-NVFP4","contextWindow":262144},
    {"id":"deepseek-v4.1-flash-at-hzdr","root":null,"contextWindow":1048576},
  ];
  assert.equal(payload.length, 79);
  assert.equal(expected.length, 24);
  assert.equal(JSON.stringify(mergeLiveModels(payload)), JSON.stringify(expected));
});

test("token generator URL, dates and prefilled form follow upstream", (t) => {
  const previous = process.env.BLABLADOR_TOKEN_GENERATOR;
  t.after(() => {
    if (previous === undefined) delete process.env.BLABLADOR_TOKEN_GENERATOR;
    else process.env.BLABLADOR_TOKEN_GENERATOR = previous;
  });
  delete process.env.BLABLADOR_TOKEN_GENERATOR;
  assert.equal(TOKEN_GENERATOR, "https://token.blablador.fz-juelich.de");
  assert.equal(tokenGenerator(), TOKEN_GENERATOR);
  assert.equal(dateFromUnix(0), "1970-01-01");
  assert.equal(dateFromUnix(1_796_083_200), "2026-12-01");
  assert.equal(dateFromUnix(951_782_400), "2000-02-29");
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
  const name = "Blablador desktop (Linux)";
  const description = tokenDescription(name, "2026-12-01");
  assert.equal(description, "API key for Blablador desktop (Linux), made 2026-12-01");
  assert.equal(
    newTokenUrl(name, description, 365),
    "https://token.blablador.fz-juelich.de/tokens/new?name=Blablador%20desktop%20%28Linux%29" +
      "&description=API%20key%20for%20Blablador%20desktop%20%28Linux%29%2C%20made%202026-12-01&days=365",
  );
  // The env override is read at call time and applies to both the handoff endpoints and the form.
  process.env.BLABLADOR_TOKEN_GENERATOR = "  http://127.0.0.1:9999///  ";
  assert.equal(tokenGenerator(), "http://127.0.0.1:9999");
  assert.match(newTokenUrl(name, description, 365), /^http:\/\/127\.0\.0\.1:9999\/tokens\/new\?/);
  process.env.BLABLADOR_TOKEN_GENERATOR = "   ";
  assert.equal(tokenGenerator(), TOKEN_GENERATOR);
});

test("key request bodies and user codes match upstream", () => {
  const body = JSON.parse(startKeyRequestBody("Blablador for Android (Pixel 8)", "2026-12-01", 365, "blablador://key"));
  assert.deepEqual(body, {
    name: "Blablador for Android (Pixel 8)",
    description: "API key for Blablador for Android (Pixel 8), made 2026-12-01",
    days: 365,
    return_url: "blablador://key",
  });
  const withoutReturn = JSON.parse(startKeyRequestBody("x", "2026-12-01", 365));
  assert.equal("return_url" in withoutReturn, false);
  assert.equal(pollKeyRequestBody("abc"), '{"request_id":"abc"}');
  assert.equal(formatUserCode("WDJB-MJHT"), "WDJB-MJHT");
  assert.equal(formatUserCode("wdjbmjht"), "WDJB-MJHT");
  assert.equal(formatUserCode("ABC"), "ABC");
  assert.equal(formatUserCode("wdjb mjht"), "WDJB-MJHT");
  assert.equal(shortHost("pool-252-52.vpn.kfa-juelich.de\n"), "pool-252-52");
  assert.equal(shortHost("raspberrypi"), "raspberrypi");
  assert.equal(keyName("pi", "lab-mac.example.org"), "pi on lab-mac");
  assert.equal(keyName("OpenCode", "  "), "OpenCode");
});

test("start parser accepts a live answer and falls back on every other answer", () => {
  const live = JSON.stringify({
    request_id: "r-123",
    user_code: "wdjbmjht",
    approve_url: "https://token.blablador.fz-juelich.de/key-requests/WDJB-MJHT",
    expires_in: 600,
    interval: 2,
  });
  assert.deepEqual(parseKeyRequestStart(201, live), {
    requestId: "r-123",
    userCode: "WDJB-MJHT",
    approveUrl: "https://token.blablador.fz-juelich.de/key-requests/WDJB-MJHT",
    expiresIn: 600,
    interval: 2,
  });
  // Defaults and clamping.
  const defaults = parseKeyRequestStart(
    200,
    JSON.stringify({ request_id: "r", user_code: "A", approve_url: "http://x/approve", interval: 999 }),
  );
  assert.equal(defaults?.expiresIn, 600);
  assert.equal(defaults?.interval, 60);
  assert.equal(parseKeyRequestStart(201, JSON.stringify({ request_id: "r", user_code: "A", approve_url: "http://x", interval: 0 }))?.interval, 1);
  assert.equal(parseKeyRequestStart(404, "Not Found"), null);
  assert.equal(parseKeyRequestStart(405, ""), null);
  assert.equal(parseKeyRequestStart(500, "{}"), null);
  assert.equal(parseKeyRequestStart(201, "{}"), null);
  assert.equal(parseKeyRequestStart(201, JSON.stringify({ request_id: "r", user_code: "A", approve_url: "javascript:x" })), null);
  assert.equal(parseKeyRequestStart(201, "<html>"), null);
  assert.equal(parseKeyRequestStart(201, ""), null);
  assert.equal(parseKeyRequestStart(201, "null"), null);
});

test("poll parser covers statuses, 429 and malformed answers", () => {
  assert.deepEqual(parseKeyRequestPoll(200, '{"status":"pending"}'), { status: "pending" });
  assert.deepEqual(parseKeyRequestPoll(200, '{"status":"denied"}'), { status: "denied" });
  assert.deepEqual(parseKeyRequestPoll(200, '{"status":"expired"}'), { status: "expired" });
  assert.deepEqual(parseKeyRequestPoll(429, ""), { status: "slow_down" });
  assert.deepEqual(
    parseKeyRequestPoll(200, '{"status":"approved","token":"blablador-abc","name":"n","expires_at":"2027-12-01T00:00:00+00:00"}'),
    { status: "approved", token: "blablador-abc", name: "n", expiresAt: "2027-12-01T00:00:00+00:00" },
  );
  assert.equal(parseKeyRequestPoll(200, '{"status":"approved"}').status, "failed");
  assert.equal(parseKeyRequestPoll(502, "").status, "failed");
  assert.equal(parseKeyRequestPoll(200, "<html>").status, "failed");
  assert.deepEqual(parseKeyRequestPoll(200, "null"), { status: "failed", message: "not a JSON object" });
  assert.equal(parseKeyRequestPoll(200, '{"status":"weird"}').status, "failed");
  assert.equal(nextInterval(2, { status: "pending" }), 2);
  assert.equal(nextInterval(2, { status: "slow_down" }), 4);
  assert.equal(nextInterval(40, { status: "slow_down" }), 60);
  assert.equal(nextInterval(0, { status: "failed", message: "x" }), 1);
  assert.equal(isFinal({ status: "pending" }), false);
  assert.equal(isFinal({ status: "slow_down" }), false);
  assert.equal(isFinal({ status: "failed", message: "x" }), false);
  assert.equal(isFinal({ status: "denied" }), true);
  assert.equal(isFinal({ status: "expired" }), true);
  assert.equal(isFinal({ status: "approved", token: "k", name: "", expiresAt: "" }), true);
  assert.match(finalMessage({ status: "denied" }), /denied/);
  assert.match(finalMessage({ status: "expired" }), /expired/);
  assert.equal(finalMessage({ status: "pending" }), undefined);
});

test("handoff I/O posts to the generator and maps failures like upstream", async (t) => {
  const previous = process.env.BLABLADOR_TOKEN_GENERATOR;
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.BLABLADOR_TOKEN_GENERATOR;
    else process.env.BLABLADOR_TOKEN_GENERATOR = previous;
  });
  process.env.BLABLADOR_TOKEN_GENERATOR = "http://127.0.0.1:9/";
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/api/v1/key-requests")) {
      return new Response(
        JSON.stringify({
          request_id: "r-1",
          user_code: "wdjbmjht",
          approve_url: "https://example.test/approve",
          expires_in: 60,
          interval: 1,
        }),
        { status: 201 },
      );
    }
    return new Response('{"status":"pending"}', { status: 200 });
  };
  const started = await startKeyRequest("pi on test", { date: "2026-12-01", days: 30, signal: new AbortController().signal });
  assert.equal(started?.requestId, "r-1");
  assert.equal(calls[0].url, "http://127.0.0.1:9/api/v1/key-requests");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    name: "pi on test",
    description: "API key for pi on test, made 2026-12-01",
    days: 30,
  });
  assert.deepEqual(await pollKeyRequest("r-1"), { status: "pending" });
  assert.equal(calls[1].url, "http://127.0.0.1:9/api/v1/key-requests/poll");
  assert.deepEqual(JSON.parse(calls[1].init.body), { request_id: "r-1" });

  globalThis.fetch = async () => new Response("nope", { status: 405 });
  assert.equal(await startKeyRequest("pi on test"), null);
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  assert.equal(await startKeyRequest("pi on test"), null);
  assert.deepEqual(await pollKeyRequest("r-1"), { status: "failed", message: "offline" });
  globalThis.fetch = async () => new Response("nope", { status: 500 });
  assert.deepEqual(await pollKeyRequest("r-1"), { status: "failed", message: "HTTP 500" });
});
