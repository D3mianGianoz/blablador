// Host-specific logic for the OpenCode plugin: how a model's effort map becomes OpenCode
// `variants`, and that the built dist still re-exports the shared core. Catalog invariants,
// family/effort maps and the live-merge rules are pinned by blablador-core's own suite, so they
// are deliberately not re-tested here (one source of truth, one place to fix a red test).
//
//   npm test
import assert from "node:assert/strict";
import test from "node:test";
import * as catalog from "../dist/catalog.js";
import { EFFORT, variantsFor } from "../dist/catalog.js";

test("dist re-exports the shared core surface", () => {
  for (const name of [
    "BASE_URL",
    "EFFORT",
    "FALLBACK_MODELS",
    "MAX_OUTPUT",
    "MIN_CATALOG",
    "VISION",
    "displayName",
    "familyOf",
    "fetchLiveModels",
    "outputCap",
    "resolveToken",
    "variantsFor",
  ]) {
    assert.ok(name in catalog, `dist/catalog.js must export ${name}`);
  }
});

test("variantsFor maps each user level to the family vocabulary", () => {
  const model = (id, root = null) => ({ id, root, contextWindow: 262_144 });

  const qwen = variantsFor(model("alias-code", "Qwen/Qwen3.8-27B-FP8"));
  assert.deepEqual(qwen.find((variant) => variant.id === "minimal"), {
    id: "minimal",
    reasoningEffort: "low",
  });
  assert.deepEqual(qwen.find((variant) => variant.id === "high"), {
    id: "high",
    reasoningEffort: "xhigh",
  });
  assert.deepEqual(qwen.find((variant) => variant.id === "max"), {
    id: "max",
    reasoningEffort: "xhigh",
  });

  const oss = variantsFor(model("alias-fast", "openai/gpt-oss-120b"));
  assert.equal(oss.some((variant) => variant.id === "none"), false);
  assert.deepEqual(oss.find((variant) => variant.id === "xhigh"), {
    id: "xhigh",
    reasoningEffort: "high",
  });

  const kimi = variantsFor(model("alias-kimi-k3-1m"));
  assert.deepEqual(kimi.find((variant) => variant.id === "xhigh"), {
    id: "xhigh",
    reasoningEffort: "max",
  });

  const deepseek = variantsFor(model("alias-deepseek-v41-flash-booster"));
  assert.deepEqual(deepseek.find((variant) => variant.id === "medium"), {
    id: "medium",
    reasoningEffort: "high",
  });

  const muse = variantsFor(model("alias-muse-spark"));
  assert.deepEqual(muse.find((variant) => variant.id === "max"), {
    id: "max",
    reasoningEffort: "xhigh",
  });

  for (const id of ["alias-apertus", "alias-apertus-70b", "alias-eve", "alias-ocr"]) {
    assert.deepEqual(variantsFor(model(id)), [], `${id} must not advertise reasoning levels`);
  }
});

test("the none level OpenCode advertises sends reasoning_effort none where allowed", () => {
  // OpenCode's picker has an explicit "none" variant (pi calls the same level "off" and never
  // sends the field). A family that accepts it must map it to the word the backend takes.
  assert.equal(EFFORT.qwen.none, "none");
  assert.equal(EFFORT.kimi.none, "none");
  assert.equal(EFFORT.oss.none, undefined, "gpt-oss has no off switch; advertising one 400s");
});
