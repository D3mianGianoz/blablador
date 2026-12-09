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
  DEFAULT_RERANK_MODEL,
  EFFORT,
  EXTRA_CHAT,
  FALLBACK_MODELS,
  MAX_OUTPUT,
  MIN_CATALOG,
  NOT_CHAT,
  SEARCH_URL,
  TOKEN_ENV,
  VISION,
  displayName,
  familyOf,
  fetchLiveModels,
  mergeLiveModels,
  outputCap,
  rerank,
  resolveToken,
  tokenize,
  webSearch,
} from "../index.js";

// A rename that only updates index.d.ts, or a deleted constant, breaks a host adapter at load
// time in another repo; pinning the runtime surface turns that into a red test here instead.
test("the runtime exports match the declared .d.ts surface", async () => {
  const declared = [
    "BASE_URL", "TOKEN_ENV", "DEFAULT_CONTEXT", "MAX_OUTPUT", "MIN_CATALOG", "NOT_CHAT",
    "EXTRA_CHAT", "VISION", "FALLBACK_MODELS", "EFFORT", "familyOf", "displayName",
    "outputCap", "resolveToken", "mergeLiveModels", "fetchLiveModels", "SEARCH_URL", "webSearch", "tokenize",
    "DEFAULT_RERANK_MODEL", "rerank",
  ];
  for (const name of declared) {
    assert.ok(name in core, `${name} is declared in index.d.ts but missing from index.js`);
  }
  assert.equal(typeof fetchLiveModels, "function");
});

test("fallback catalog is unique, chat-only, and big enough for the glitch guard", () => {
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
  // Two independent doors, one assertion (mergeLiveModels: allowlist then NOT_CHAT):
  // name-shims like gpt-3.5-turbo fail the alias-*/EXTRA_CHAT allowlist (commit 19e9635), while the
  // bio generators start with "alias-" and can only be stopped by NOT_CHAT — chat 400s
  // "Expecting value" on all five, measured 2026-11-22.
  const ids = [
    "alias-code", "gpt-3.5-turbo", "text-davinci-003",
    "alias-bindcraft", "alias-bioemu2", "alias-esmfold2", "alias-proteina-complexa", "alias-rfdiffusion3",
    "alias-visual-geometry", "alias-visual-geometry-omega",
  ].map((id) => ({ id, max_model_len: 262144 }));
  const kept = mergeLiveModels(ids).map((m) => m.id);
  assert.deepEqual(kept, ["alias-code"]);
  // The command-driven room mapper is a chat-shaped shim: filtered. CellGemma and OCR are real chat
  // models (the API reference serves OCR through chat completions with an image) and stay.
  assert.ok(NOT_CHAT.test("alias-visual-geometry"));
  assert.ok(NOT_CHAT.test("alias-visual-geometry-omega"));
  assert.ok(!NOT_CHAT.test("alias-cellgemma"));
  assert.ok(!NOT_CHAT.test("alias-ocr"));
});

test("the ids the hosts hard-require stay in the catalog", () => {
  const byID = new Map(FALLBACK_MODELS.map((m) => [m.id, m]));
  // These carry the effort-map and picker wiring the host suites assert on; if one disappears the
  // live catalog changed and the hosts must be re-checked, so fail loudly here.
  for (const id of ["alias-code", "alias-fast", "alias-eve", "alias-huge", "Swift-Qwen3.8-27b", "deepseek-v4.1-flash-at-hzdr"]) {
    assert.ok(byID.has(id), `${id} is required by the host tests`);
  }
  assert.equal(byID.get("alias-fast")?.contextWindow, 131_072);
  assert.equal(byID.get("alias-huge")?.contextWindow, 1_048_576);
});

test("VISION and the measured context groups stay put", () => {
  assert.ok(VISION.has("alias-code"), "alias-code is the vision smoke-test alias");
  assert.ok(!VISION.has("alias-fast"), "alias-fast is text-only; claiming vision hides dropped images");
  const byID = new Map(FALLBACK_MODELS.map((m) => [m.id, m]));
  assert.equal(byID.get("alias-apertus")?.contextWindow, 262_144);
});

test("the family comes from the root when a pattern can read it, and from the alias where the vocabulary demands it", () => {
  // The vocabulary follows the alias: alias-code and alias-qwen38-27b share Qwen3.8-27B-FP8, but
  // only the former accepts "high" (measured 2026-12-09).
  assert.equal(familyOf("alias-code", "Qwen/Qwen3.8-27B-FP8"), "qwen-code");
  assert.equal(familyOf("alias-code", null), "qwen-code");
  assert.equal(familyOf("alias-qwen38-27b", "Qwen/Qwen3.8-27B-FP8"), "qwen");
  assert.equal(familyOf("alias-qwen4-35b", "Qwen/Qwen4-35B-A3B-FP8"), "qwen-code");
  assert.equal(familyOf("07 - Qwen4-35B - Multimodal model from Dec 2026", "Qwen/Qwen4-35B-A3B-FP8"), "qwen-code");
  assert.equal(familyOf("90 - Qwen 4-35B-A3B on Juwels Booster", "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B"), "qwen-code");
  assert.equal(familyOf("alias-large", "nvidia/Qwen3.8-Flash-Next-NVFP4"), "qwen");
  assert.equal(familyOf("alias-fast", "openai/gpt-oss-120b"), "oss");
  assert.equal(familyOf("alias-eve", "eve-esa/EVE-Instruct"), "eve");
  assert.equal(familyOf("alias-ocr", null), "ocr");
  assert.equal(familyOf("alias-apertus", null), "permissive");
  assert.equal(familyOf("alias-muse-spark", null), "muse");
  assert.equal(familyOf("alias-mistral-large", null), "mistral");
  // One EVE endpoint rejects every effort word, so it never sends the field.
  assert.equal(familyOf("20 - EVE-Instruct - Expert Earth Observation and Earth Science (ES) domains", null), "none");
  // A pattern too loose is the same 400 a wrong family causes: bare /oss/ would match "colossus".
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
  // Measured 2026-12-09: a level the backend rejects is null (hidden), never a translation.
  assert.equal(EFFORT.qwen.medium, "medium");
  assert.equal(EFFORT.qwen.high, null);
  // alias-code and Qwen4 take high; the other Qwen builds take medium.
  assert.equal(EFFORT["qwen-code"].high, "high");
  assert.equal(EFFORT["qwen-code"].medium, null);
  // The kimi alias now routes to a kimi-k31-pro deployment that accepts "medium" as itself.
  assert.equal(EFFORT.kimi.medium, "medium");
  // The "none"/"off" level is the one both hosts spell differently; it must exist where allowed.
  assert.equal(EFFORT.qwen.none, "none");
  // Measured: the sglang backend behind alias-mistral-large 400s "none" and reports it as a Tool
  // schema error, so an absent level is what keeps pi from sending the field (as with gpt-oss).
  assert.equal("none" in EFFORT.mistral, false);
  // Its error text lists only low|medium|high, but the other words answer too (measured).
  assert.equal(EFFORT.mistral.minimal, "minimal");
  assert.equal(EFFORT.mistral.high, "high");
  // alias-eve and 70 - EVE take none|high; OCR is chat-shaped per the API reference and stops at high.
  assert.equal(EFFORT.eve.high, "high");
  assert.equal(EFFORT.eve.medium, null);
  assert.equal(EFFORT.ocr.high, "high");
  assert.equal(EFFORT.ocr.xhigh, null);
  // Every family except the generic fallback now sends identity words: no silent translations.
  for (const [family, rule] of Object.entries(EFFORT)) {
    if (rule === null || family === "generic") continue;
    for (const [level, effort] of Object.entries(rule)) {
      if (effort === null) continue;
      assert.equal(effort, level, `${family}.${level} must send its own name`);
    }
  }
  // The measured all-words models share one family instead of the generic guesses.
  for (const id of [
    "alias-huge",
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
  ]) {
    assert.equal(familyOf(id, null), "permissive", `${id} must take the measured family`);
  }
});

test("every fallback catalog family has an EFFORT entry", () => {
  // A FAMILY pattern without a matching EFFORT entry throws in the hosts at request time, not here.
  for (const model of FALLBACK_MODELS) {
    assert.ok(familyOf(model.id, model.root) in EFFORT, `${model.id} has no EFFORT entry for its family`);
  }
});

test("displayName always keeps the alias id in the label", () => {
  const fast = { id: "alias-fast", root: "openai/gpt-oss-120b", contextWindow: 131_072 };
  const code = { id: "alias-code", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 };
  const huge = { id: "alias-huge", root: null, contextWindow: 1_048_576 };
  // A unique-root model must be findable by the alias, not just the deployment name.
  assert.equal(displayName(fast), "alias-fast (openai/gpt-oss-120b)");
  assert.equal(displayName(code), "alias-code (Qwen/Qwen3.8-27B-FP8)");
  assert.equal(displayName(huge), "alias-huge");
  // OpenCode keeps the deployment first so the aliases of one model sort together.
  assert.equal(displayName(fast, true), "openai/gpt-oss-120b (alias-fast)");
});

// Long absolute path roots should be shortened to their basename.
test("displayName shortens long absolute path roots", () => {
  const model = { id: "alias-kimi-k3-1m", root: "/p/scratch/chpsadm/strube1/models/Kimi-K3-NVFP4", contextWindow: 262_144 };
  assert.equal(displayName(model), "alias-kimi-k3-1m (Kimi-K3-NVFP4)");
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
    { id: "deepseek-v4.1-flash-at-hzdr", max_input_tokens: 100_000 },
    { id: "Swift-Qwen3.8-27b", root: "Qwen/Qwen3.8-27B-FP8" },
    { id: "alias-unknown", max_model_len: 0 },
    { id: "alias-default" },
  ]);

  assert.deepEqual(merged, [
    { id: "alias-code", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 },
    { id: "alias-new", root: null, contextWindow: 65_536 },
    { id: "deepseek-v4.1-flash-at-hzdr", root: null, contextWindow: 100_000 },
    { id: "Swift-Qwen3.8-27b", root: "Qwen/Qwen3.8-27B-FP8", contextWindow: 262_144 },
    { id: "alias-unknown", root: null, contextWindow: DEFAULT_CONTEXT },
  ]);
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
