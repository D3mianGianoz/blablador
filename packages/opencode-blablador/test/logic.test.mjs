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

test("variantsFor publishes only the levels each family's backend accepts", () => {
  const model = (id, root = null) => ({ id, root, contextWindow: 262_144 });

  // Measured 2026-12-09: every family is identity; a rejected level (null) gets no variant.
  const qwen = variantsFor(model("alias-code", "Qwen/Qwen3.8-27B-FP8"));
  assert.deepEqual(qwen.map((variant) => variant.id).sort(), ["high", "low", "none", "xhigh"]);
  assert.deepEqual(qwen.find((variant) => variant.id === "high"), {
    id: "high",
    reasoningEffort: "high",
  });

  const oss = variantsFor(model("alias-fast", "openai/gpt-oss-120b"));
  assert.deepEqual(oss.map((variant) => variant.id).sort(), ["high", "low", "medium"]);

  const kimi = variantsFor(model("alias-kimi-k3-1m"));
  assert.deepEqual(kimi.map((variant) => variant.id).sort(), ["high", "low", "max", "medium", "none"]);

  const deepseek = variantsFor(model("alias-deepseek-v41-flash-booster"));
  assert.deepEqual(deepseek.map((variant) => variant.id).sort(), ["high", "low", "max", "none", "xhigh"]);

  const muse = variantsFor(model("alias-muse-spark"));
  assert.deepEqual(muse.map((variant) => variant.id).sort(), ["high", "low", "medium", "xhigh"]);

  const mistral = variantsFor(model("alias-mistral-large"));
  assert.deepEqual(mistral.map((variant) => variant.id).sort(), ["high", "low", "max", "medium", "minimal", "xhigh"]);

  const permissive = variantsFor(model("alias-huge"));
  assert.deepEqual(permissive.map((variant) => variant.id).sort(), [
    "high",
    "low",
    "max",
    "medium",
    "minimal",
    "none",
    "xhigh",
  ]);

  // Every variant carries the word it will send; a null level is never offered.
  for (const variant of [...qwen, ...oss, ...kimi, ...deepseek, ...muse, ...mistral, ...permissive]) {
    assert.equal(variant.reasoningEffort, variant.id);
  }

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
