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
  displayName,
  familyOf,
  fetchLiveModels,
  imageDataUrl,
  mergeLiveModels,
  ocr,
  outputCap,
  rateBucket,
  rerank,
  resolveToken,
  supportsVision,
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
    "EXTRA_CHAT", "VISION", "ROOTS", "FALLBACK_MODELS", "EFFORT", "familyOf", "rateBucket", "supportsVision", "visionRecorded", "diffCatalog", "displayName",
    "outputCap", "resolveToken", "mergeLiveModels", "fetchLiveModels", "SEARCH_URL", "webSearch", "tokenize",
    "DEFAULT_RERANK_MODEL", "rerank", "DEFAULT_OCR_MODEL", "MAX_OCR_IMAGE_BYTES", "imageDataUrl", "ocr",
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
  assert.deepEqual(
    FALLBACK_MODELS.map((model) => model.id),
    ["deepseek-v4.1-flash-at-hzdr", "alias-eve", "alias-fast", "alias-huge", "alias-large", "alias-code"],
  );
  // Every route root agrees with ROOTS, and a multi-route row advertises the minimum route window.
  for (const row of FALLBACK_MODELS) {
    const routes = row.routes ?? [{ root: row.root, contextWindow: row.contextWindow }];
    for (const route of routes) {
      if (route.root != null) {
        assert.equal(ROOTS[route.root]?.contextWindow, route.contextWindow, `${row.id} (root ${route.root})`);
      }
    }
    assert.equal(row.contextWindow, Math.min(...routes.map((route) => route.contextWindow)), row.id);
  }
  assert.deepEqual([...EXTRA_CHAT], ["deepseek-v4.1-flash-at-hzdr"]);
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
  // The removed prose row is no longer an allowlisted chat id.
  const prose = mergeLiveModels([
    { id: "Qwen 4 35B - very fast everyday chat, code & images, 256k context", root: "Qwen/Qwen4-35B-A3B", max_model_len: 262_144 },
  ]);
  assert.deepEqual(prose, []);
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
  assert.equal(byID.get("alias-huge")?.root, "/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Pro-RL");
  // Mixed-route rows carry the measured floor routes and advertise the minimum window.
  assert.equal(byID.get("alias-large")?.contextWindow, 262_144);
  assert.deepEqual(byID.get("alias-large")?.routes?.map((route) => route.contextWindow), [940_000, 262_144]);
  assert.equal(byID.get("alias-eve")?.contextWindow, 131_072);
  assert.equal(byID.get("alias-eve")?.routes?.length, 2);
  // JSC's 2026-12-18 name harmonization repointed alias-code to the Qwen4-35B-A3B deployment; the
  // 2026-12-22 sync moved alias-large to AWQ and alias-eve back to eve-esa; alias-code now spans
  // both Qwen4 roots at 262k.
  assert.equal(byID.get("alias-code")?.root, "Qwen/Qwen4-35B-A3B-FP8");
  assert.equal(byID.get("alias-code")?.routes?.length, 2);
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

test("displayName leads with the cleaned model name and route window", () => {
  const fast = { id: "alias-fast", root: "openai/gpt-oss-120b", contextWindow: 131_072 };
  const code = { id: "alias-code", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 };
  const huge = { id: "alias-huge", root: null, contextWindow: 1_048_576 };
  assert.equal(displayName(fast), "GPT-OSS-120B (131k)");
  assert.equal(displayName(code), "Qwen/Qwen3.8-27B-FP8 (262k)");
  assert.equal(displayName(huge), "alias-huge (1M)");
  const cell = { id: "alias-cellgemma", root: "/p/scratch/chpsadm/strube1/models/cellgemma-e4b", contextWindow: 16_384 };
  assert.equal(displayName(cell), "CellGemma-E4B (16k)");
});

test("displayName keeps same-basename roots distinct for single-route profiles", () => {
  const a = { id: "alias-a", root: "org-a/Model", contextWindow: 262_144 };
  const b = { id: "alias-b", root: "org-b/Model", contextWindow: 262_144 };
  assert.equal(displayName(a), "org-a/Model (262k)");
  assert.equal(displayName(b), "org-b/Model (262k)");
  assert.notEqual(displayName(a), displayName(b));
  const fp8 = { id: "alias-fp8", root: "/p/a/Model-FP8", contextWindow: 262_144 };
  const nvfp4 = { id: "alias-nvfp4", root: "/p/b/Model-NVFP4", contextWindow: 262_144 };
  assert.equal(displayName(fp8), "Model (FP8 262k)");
  assert.equal(displayName(nvfp4), "Model (NVFP4 262k)");
  assert.notEqual(displayName(fp8), displayName(nvfp4));
  assert.equal(
    displayName({ id: "alias-a2", root: "/p/a/Model", contextWindow: 262_144 }),
    "Model (a 262k)",
  );
  assert.equal(
    displayName({ id: "alias-b2", root: "/p/b/Model", contextWindow: 262_144 }),
    "Model (b 262k)",
  );
});

test("displayName strips quant/precision/preview suffixes from root basenames", () => {
  const model = { id: "alias-kimi-k3-1m", root: "/p/scratch/chpsadm/strube1/models/Kimi-K3-NVFP4", contextWindow: 262_144 };
  assert.equal(displayName(model), "Kimi-K3 (NVFP4 262k)");
  assert.equal(
    displayName({ id: "alias-mistral5-flash", root: "NemoChonk-Flash-422B-A24B-Preview", contextWindow: 1_048_576 }),
    "NemoChonk-Flash-422B-A24B (Preview 1M)",
  );
  assert.equal(
    displayName({ id: "alias-glm-5.3-flash", root: "/p/scratch/chpsadm/strube1/models/GLM-5.3-Flash-AWQ-W4A16", contextWindow: 1_048_576 }),
    "GLM-5.3-Flash (AWQ 1M)",
  );
});

test("displayName uses the alias as the model name when the root is the alias", () => {
  const model = { id: "alias-mistral-large", root: "alias-mistral-large", contextWindow: 262_144 };
  assert.equal(displayName(model), "alias-mistral-large (262k)");
  const deepseek = { id: "deepseek-v4.1-flash-at-hzdr", root: null, contextWindow: 1_048_576 };
  assert.equal(displayName(deepseek), "DeepSeek-V4.1-Flash-At-HZDR (1M)");
});

test("displayName formats mixed route profiles with short root descriptors", () => {
  const large = {
    id: "alias-large",
    root: "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16",
    contextWindow: 262_144,
    routes: [
      { root: "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16", contextWindow: 940_000 },
      { root: "nvidia/Qwen3.8-Flash-Next-NVFP4", contextWindow: 262_144 },
    ],
  };
  assert.equal(displayName(large), "Qwen3.8-Flash-Next (AWQ 940k+NVFP4 262k)");
  const code = {
    id: "alias-code",
    root: "Qwen/Qwen4-35B-A3B-FP8",
    contextWindow: 262_144,
    routes: [
      { root: "Qwen/Qwen4-35B-A3B-FP8", contextWindow: 262_144 },
      { root: "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B", contextWindow: 262_144 },
    ],
  };
  assert.equal(displayName(code), "Qwen4-35B-A3B (FP8 262k+base 262k)");
  const eve = {
    id: "alias-eve",
    root: "eve-esa/EVE-Instruct",
    contextWindow: 131_072,
    routes: [
      { root: "eve-esa/EVE-Instruct", contextWindow: 131_072 },
      { root: "/p/scratch/chpsadm/strube1/models/EVE-Instruct/serving", contextWindow: 131_072 },
    ],
  };
  assert.equal(displayName(eve), "EVE-Instruct (eve-esa 131k+serving 131k)");
  assert.equal(displayName({ ...eve, root: eve.routes[1].root }), displayName(eve));
  assert.equal(displayName({ ...eve, root: eve.routes[1].root, routes: [...eve.routes].reverse() }),
    "EVE-Instruct (serving 131k+eve-esa 131k)");
  // Vision still follows the top-level root decision.
  assert.equal(supportsVision(large), true);
  assert.equal(supportsVision(code), true);
});

test("fallback picker labels fit the 42-column OpenCode title budget", () => {
  for (const model of FALLBACK_MODELS) {
    assert.ok(displayName(model).length <= 42, `${model.id}: ${displayName(model)} (${displayName(model).length})`);
  }
});

// JSC's descriptive ids name a deployment; the picker needs the model, not the queue number and prose.
test("displayName ignores a numbered descriptive id and uses the route root", () => {
  const model = {
    id: "90 - Qwen 3.8-Flash-Next-125B-AWQ-W4A16 on Juwels Booster - An excellent model from September 2026",
    root: "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16",
    contextWindow: 940_000,
  };
  assert.equal(displayName(model), "Qwen3.8-Flash-Next (AWQ 940k)");
  assert.equal(displayName({ id: "My model on a server", root: null, contextWindow: 131_072 }), "My model on a server (131k)");
});

test("route profiles require vision on every route", () => {
  const qwen = "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16";
  const eva = "/p/scratch/chpsadm/strube1/models/EVE-Instruct/serving";
  const mixed = {
    id: "alias-mixed",
    root: qwen,
    contextWindow: 131_072,
    routes: [
      { root: qwen, contextWindow: 131_072 },
      { root: eva, contextWindow: 131_072 },
    ],
  };
  assert.equal(supportsVision(mixed), false);
  assert.equal(visionRecorded(mixed), true);
  const unprobed = {
    id: "alias-unprobed",
    root: qwen,
    contextWindow: 131_072,
    routes: [
      { root: qwen, contextWindow: 131_072 },
      { root: "made-up/Root", contextWindow: 131_072 },
    ],
  };
  assert.equal(supportsVision(unprobed), false);
  assert.equal(visionRecorded(unprobed), false);
  const rootless = {
    id: "deepseek-v4.1-flash-at-hzdr",
    root: null,
    contextWindow: 131_072,
    routes: [{ root: "made-up/Root", contextWindow: 131_072 }],
  };
  assert.equal(supportsVision(rootless), false);
  assert.equal(visionRecorded(rootless), false);
  assert.equal(supportsVision({ ...rootless, routes: undefined }), true);
  assert.equal(visionRecorded({ ...rootless, routes: undefined }), true);
  const historicalAlias = { ...rootless, id: "alias-qwen3.8-flash-next", routes: [
    { root: "openai/gpt-oss-120b", contextWindow: 131_072 },
  ] };
  assert.equal(supportsVision(historicalAlias), false);
  assert.equal(visionRecorded(historicalAlias), true);
  assert.equal(supportsVision({ ...historicalAlias, routes: undefined }), false);
  assert.equal(visionRecorded({ ...historicalAlias, routes: undefined }), false);
  const knownAlias = {
    id: "alias-large",
    root: qwen,
    contextWindow: 131_072,
    routes: [{ root: "made-up/Root", contextWindow: 131_072 }],
  };
  assert.equal(supportsVision(knownAlias), false);
  assert.equal(visionRecorded(knownAlias), false);
});

test("a rooted model's vision follows its current root, not its id history", () => {
  const gpt = "openai/gpt-oss-120b"; // recorded vision-false
  const awq = "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16"; // recorded vision-true
  // alias-large is in VISION. Repointed onto a vision-false root it must not claim image input, and
  // the answer must not hinge on whether the gateway echoed a top-level window (routes set or not).
  const repointed = { id: "alias-large", root: gpt, contextWindow: 131_072 };
  const repointedSparse = { id: "alias-large", root: gpt, contextWindow: 131_072, routes: [{ root: gpt, contextWindow: 131_072 }] };
  assert.equal(supportsVision(repointed), false);
  assert.equal(supportsVision(repointedSparse), false);
  assert.equal(supportsVision(repointed), supportsVision(repointedSparse), "no metadata-shape flip");
  // On a vision-true root the same id still claims image input.
  assert.equal(supportsVision({ id: "alias-large", root: awq, contextWindow: 131_072 }), true);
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
    { id: "alias-new", root: null, contextWindow: 65_536 },
    { id: "alias-unknown", root: null, contextWindow: DEFAULT_CONTEXT },
    { id: "deepseek-v4.1-flash-at-hzdr", root: "deepseek-ai/DeepSeek-V4.1-Flash-1017", contextWindow: 100_000 },
    { ...FALLBACK_MODELS.find((model) => model.id === "alias-code") },
  ]);
});

test("mergeLiveModels keeps one alias per deployment: named-rate row first, then shortest id", () => {
  const merged = mergeLiveModels([
    { id: "alias-ability", root: "org/Model", max_model_len: 131_072 },
    { id: "alias-bravo", root: "org/Model", max_model_len: 131_072 },
    { id: "alias-xxxx", root: "org/Other", max_model_len: 131_072 },
    { id: "alias-large", root: "org/Other", max_model_len: 131_072 },
    { id: "alias-lone", root: null },
  ]);
  // alias-bravo: the shorter id wins over alias-ability (both in the default bucket).
  // alias-large: the named-rate row wins over the shorter alias-xxxx.
  // alias-lone: a null root is its own group. Rows sort by model name.
  assert.deepEqual(
    merged.map((m) => m.id),
    ["alias-lone", "alias-bravo", "alias-large"],
  );
});

test("mergeLiveModels keys dedupe on the full router route set, not the top-level root", () => {
  const awq = { root: "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16", max_model_len: 940_000 };
  const nvfp4 = { root: "nvidia/Qwen3.8-Flash-Next-NVFP4", max_model_len: 262_144 };
  const mixed = (id) => ({
    id,
    root: awq.root,
    max_model_len: awq.max_model_len,
    router_instances: [
      { endpoint_id: "ep-awq", metadata: awq },
      { endpoint_id: "ep-nvfp4", metadata: nvfp4 },
    ],
  });
  const pinned = {
    id: "alias-qwen3.8-flash-next-940k",
    root: awq.root,
    max_model_len: awq.max_model_len,
    router_instances: [{ endpoint_id: "ep-awq", metadata: awq }],
  };
  const merged = mergeLiveModels([
    mixed("alias-large"),
    mixed("alias-qwen3.8-flash-next"),
    pinned,
  ]);
  // alias-large wins the identical mixed-route group; -940k has its own route set and survives.
  assert.deepEqual(
    merged.map((m) => m.id),
    ["alias-large", "alias-qwen3.8-flash-next-940k"],
  );
  // Mixed routes keep the distinct roots and advertise the minimum route window.
  assert.equal(merged[0].contextWindow, 262_144);
  assert.deepEqual(merged[0].routes, [
    { root: awq.root, contextWindow: 940_000 },
    { root: nvfp4.root, contextWindow: 262_144 },
  ]);
  assert.equal(merged[1].contextWindow, 940_000);
  assert.equal(merged[1].routes, undefined);
});

test("mergeLiveModels dedupes on normalized routes, not endpoint IDs or replicas", () => {
  const awq = { root: "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16", max_model_len: 940_000 };
  const nvfp4 = { root: "nvidia/Qwen3.8-Flash-Next-NVFP4", max_model_len: 262_144 };
  const variant = (id, suffix, replicas) => ({
    id,
    root: awq.root,
    max_model_len: awq.max_model_len,
    router_instances: [
      {
        endpoint_id: `ep-awq-${suffix}`,
        metadata: {
          ...awq,
          backend_instances: Array.from({ length: replicas }, (_, index) => ({
            client_id: `client-${suffix}-${index}`,
            metadata: { root: awq.root, max_model_len: awq.max_model_len },
          })),
        },
      },
      { endpoint_id: `ep-nvfp4-${suffix}`, metadata: nvfp4 },
    ],
  });
  const merged = mergeLiveModels([
    variant("alias-large", "a", 2),
    variant("alias-qwen3.8-flash-next", "b", 1),
  ]);
  assert.deepEqual(merged.map((m) => m.id), ["alias-large"]);
  assert.equal(merged[0].contextWindow, 262_144);
});

test("mergeLiveModels reads backend-only router windows", () => {
  const [model] = mergeLiveModels([
    {
      id: "alias-new",
      root: null,
      router_instances: [
        {
          metadata: {
            backend_instances: [
              { client_id: "c1", metadata: { root: "org/Backend", max_model_len: 99_999 } },
            ],
          },
        },
      ],
    },
  ]);
  assert.equal(model.contextWindow, 99_999);
  assert.deepEqual(model.routes, [{ root: "org/Backend", contextWindow: 99_999 }]);
});

test("mergeLiveModels keeps nested backend routes when a parent root exists", () => {
  const awq = { root: "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16", max_model_len: 940_000 };
  const nvfp4 = { root: "nvidia/Qwen3.8-Flash-Next-NVFP4", max_model_len: 262_144 };
  const [model] = mergeLiveModels([
    {
      id: "alias-large",
      root: awq.root,
      max_model_len: awq.max_model_len,
      router_instances: [
        {
          metadata: {
            ...awq,
            backend_instances: [{ client_id: "c1", metadata: nvfp4 }],
          },
        },
      ],
    },
  ]);
  assert.equal(model.contextWindow, 262_144);
  assert.deepEqual(model.routes, [
    { root: awq.root, contextWindow: 940_000 },
    { root: nvfp4.root, contextWindow: 262_144 },
  ]);
});

test("mergeLiveModels retains unidentified backends and does not dedupe incomplete profiles", () => {
  const awq = "/p/scratch/chpsadm/strube1/models/Qwen3.8-Flash-Next-AWQ-W4A16";
  const router = (backend) => [{ metadata: {
    root: awq, max_model_len: 940_000, backend_instances: [backend],
  } }];
  const models = mergeLiveModels([
    { id: "alias-large", root: awq, max_model_len: 940_000, router_instances: router({ metadata: { max_model_len: 262_144 } }) },
    { id: "alias-other", root: awq, max_model_len: 940_000, router_instances: router({ metadata: { max_model_len: 262_144 } }) },
    { id: "alias-pinned", root: awq, max_model_len: 940_000, router_instances: [{ metadata: { root: awq, max_model_len: 940_000 } }] },
  ]);
  assert.equal(models.length, 3);
  for (const id of ["alias-large", "alias-other"]) {
    const model = models.find((entry) => entry.id === id);
    assert.equal(model.contextWindow, 262_144);
    assert.deepEqual(model.routes, [
      { root: awq, contextWindow: 940_000 },
      { root: null, contextWindow: 262_144 },
    ]);
    assert.equal(supportsVision(model), false);
    assert.equal(visionRecorded(model), false);
  }
});

test("mergeLiveModels retains matching fallback routes when live routes are omitted", () => {
  const known = FALLBACK_MODELS.find((model) => model.id === "alias-large");
  const [model] = mergeLiveModels([{ id: known.id, root: known.root, max_model_len: 800_000 }]);
  assert.deepEqual(model.routes, [
    { ...known.routes[0], contextWindow: 800_000 },
    known.routes[1],
  ]);
  assert.equal(model.contextWindow, 262_144);
  assert.equal(model.topLevelContextWindow, 800_000);
  const [repointed] = mergeLiveModels([{ id: known.id, root: "openai/gpt-oss-120b", max_model_len: 131_072 }]);
  assert.equal(repointed.routes, undefined);
  assert.equal(supportsVision(repointed), false);
});

test("mergeLiveModels prefers reported windows over ROOTS and defaults for sparse metadata", () => {
  const [topReported] = mergeLiveModels([
    {
      id: "alias-sparse",
      root: "org/NewModel",
      max_model_len: 65_536,
      router_instances: [{ metadata: { root: "org/NewModel" } }],
    },
  ]);
  assert.equal(topReported.contextWindow, 65_536);
  const [replicaWindow] = mergeLiveModels([
    {
      id: "alias-replica",
      root: "org/NewModel",
      router_instances: [
        { metadata: { root: "org/NewModel", max_model_len: 262_144 } },
        { metadata: { root: "org/NewModel" } },
      ],
    },
  ]);
  assert.equal(replicaWindow.contextWindow, 262_144);
  assert.deepEqual(replicaWindow.routes, [{ root: "org/NewModel", contextWindow: 262_144 }]);
  const [conflicting] = mergeLiveModels([
    {
      id: "alias-conflict",
      root: "org/NewModel",
      router_instances: [
        { metadata: { root: "org/NewModel", max_model_len: 262_144 } },
        { metadata: { root: "org/NewModel", max_model_len: 131_072 } },
      ],
    },
  ]);
  assert.equal(conflicting.contextWindow, 131_072);
  assert.deepEqual(conflicting.routes, [{ root: "org/NewModel", contextWindow: 131_072 }]);
});

test("mergeLiveModels records a single-route top-level window mismatch", () => {
  const [model] = mergeLiveModels([
    {
      id: "alias-drift",
      root: "org/Model",
      max_model_len: 940_000,
      router_instances: [{ metadata: { root: "org/Model", max_model_len: 262_144 } }],
    },
  ]);
  assert.equal(model.contextWindow, 262_144);
  assert.equal(model.topLevelContextWindow, 940_000);
  assert.deepEqual(model.routes, [{ root: "org/Model", contextWindow: 262_144 }]);
});

test("mergeLiveModels no longer publishes removed EXTRA_CHAT prose rows", () => {
  const prose = "Qwen 4 35B - very fast everyday chat, code & images, 256k context";
  const routes = {
    root: "Qwen/Qwen4-35B-A3B-FP8",
    max_model_len: 262_144,
    router_instances: [{ endpoint_id: "ep-qwen4", metadata: { root: "Qwen/Qwen4-35B-A3B-FP8", max_model_len: 262_144 } }],
  };
  const merged = mergeLiveModels([
    { id: "alias-code", ...routes },
    { id: prose, ...routes },
  ]);
  assert.deepEqual(merged.map((m) => m.id), ["alias-code"]);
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
// merge: one alias per route set (named-rate row first, then shortest id), prose rows gone, sorted
// by model name.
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
    {"id":"alias-mistral-large","root":"alias-mistral-large","contextWindow":262144},
    {"id":"alias-apertus","root":"/p/scratch/chpsadm/strube1/models/Apertus-v1.5-70B","contextWindow":262144},
    {"id":"alias-cellgemma","root":"/p/scratch/chpsadm/strube1/models/cellgemma-e4b","contextWindow":16384},
    {"id":"alias-deepseek-v41-flash-booster","root":"/p/scratch/chpsadm/strube1/models/DeepSeek-V4.1-Flash-1214","contextWindow":1048576},
    {"id":"deepseek-v4.1-flash-at-hzdr","root":null,"contextWindow":1048576},
    {"id":"alias-ergo","root":"/p/scratch/chpsadm/strube1/models/Ergo","contextWindow":524288},
    {...FALLBACK_MODELS.find((model) => model.id === "alias-eve")},
    {"id":"alias-glm-5.3-flash","root":"/p/scratch/chpsadm/strube1/models/GLM-5.3-Flash-AWQ-W4A16","contextWindow":1048576},
    {"id":"alias-fast","root":"openai/gpt-oss-120b","contextWindow":131072},
    {"id":"alias-science","root":"/p/scratch/chpsadm/strube1/models/Hydrogen-1.0-NVFP4","contextWindow":262144},
    {"id":"alias-arete","root":"/p/haicluster/llama/FastChat/models/HyperArete-27B-W4A16","contextWindow":150000},
    {"id":"alias-kimi-k3-1m","root":"/p/scratch/chpsadm/strube1/models/Kimi-K3.1-Pro","contextWindow":1048576},
    {"id":"alias-bienenelfe-1.1","root":"/p/scratch/chpsadm/strube1/models/Kolibri-1.1","contextWindow":262144},
    {"id":"alias-medgemma","root":"/p/scratch/chpsadm/strube1/models/medgemma-2-26b-a4b-it","contextWindow":131072},
    {"id":"alias-mimo-v2.6-flash","root":"/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Flash-RL","contextWindow":524288},
    {"id":"alias-huge","root":"/p/scratch/chpsadm/strube1/models/MiMo-V2.6-Pro-RL","contextWindow":1048576},
    {"id":"alias-muse-spark","root":"/p/scratch/chpsadm/strube1/models/Muse-Spark-Open-816B-A42B","contextWindow":1048576},
    {"id":"alias-qwen3.8-flash-next","root":"nvidia/Qwen3.8-Flash-Next-NVFP4","contextWindow":262144},
    {"id":"alias-code","root":"Qwen/Qwen3.8-27B-FP8","contextWindow":262144},
    {"id":"alias-qwen4-35b","root":"Qwen/Qwen4-35B-A3B-FP8","contextWindow":1048576},
    {"id":"alias-hyperqwen","root":"/p/haicluster/llama/FastChat/models/HyperQwen/models/Qwen3.8-27B-W4A16-AutoRound","contextWindow":150000},
    {...FALLBACK_MODELS.find((model) => model.id === "alias-large"), "root":"nvidia/Qwen3.8-Flash-Next-NVFP4"},
    {"id":"alias-qwen38-quick","root":"/p/scratch/chpsadm/strube1/models/Swift-1.5-Qwen3.8-27b","contextWindow":262144},
  ];
  assert.equal(payload.length, 79);
  assert.equal(expected.length, 23);
  assert.equal(JSON.stringify(mergeLiveModels(payload)), JSON.stringify(expected));
});

// Live shape on 2026-12-25: the rootless hzdr entry's router metadata is openai-style (max_input_tokens,
// no root, no max_model_len); it must not grow a null-root route at DEFAULT_CONTEXT.
test("a rootless entry with openai-style router metadata keeps its reported window and vision", () => {
  const [model] = mergeLiveModels([
    {
      id: "deepseek-v4.1-flash-at-hzdr",
      root: null,
      max_input_tokens: 1_048_576,
      router_instances: [
        {
          endpoint_id: "e",
          metadata: {
            id: "deepseek-v4.1-flash-at-hzdr",
            root: null,
            backend_instances: [
              { client_id: "c", metadata: { id: "deepseek-v4.1-flash-at-hzdr", max_input_tokens: 1_048_576, max_output_tokens: 1_048_576, mode: "chat" } },
            ],
          },
        },
      ],
    },
  ]);
  assert.equal(model.contextWindow, 1_048_576);
  assert.equal(model.routes, undefined);
  assert.equal(supportsVision(model), true);
  assert.equal(displayName(model), "DeepSeek-V4.1-Flash-At-HZDR (1M)");
});
