// Host-specific logic for the OpenCode plugin: how a model's effort map becomes OpenCode
// `variants`, and that the built dist still re-exports the shared core. Catalog invariants,
// family/effort maps and the live-merge rules are pinned by blablador-core's own suite, so they
// are deliberately not re-tested here (one source of truth, one place to fix a red test).
//
//   npm test
import assert from "node:assert/strict";
import test from "node:test";
import * as catalog from "../dist/catalog.js";
import { EFFORT, IMAGE_MODELS, variantsFor } from "../dist/catalog.js";

test("dist re-exports the shared core surface", () => {
  for (const name of [
    "BASE_URL",
    "DEFAULT_OCR_MODEL",
    "EFFORT",
    "FALLBACK_MODELS",
    "MAX_OCR_IMAGE_BYTES",
    "MAX_OUTPUT",
    "MIN_CATALOG",
    "VISION",
    "displayName",
    "familyOf",
    "fetchLiveModels",
    "imageDataUrl",
    "ocr",
    "outputCap",
    "resolveToken",
    "variantsFor",
  ]) {
    assert.ok(name in catalog, `dist/catalog.js must export ${name}`);
  }
});

test("dist exports the OpenCode-only image model catalog", () => {
  assert.deepEqual(IMAGE_MODELS.map((model) => model.id), ["alias-flux2", "alias-image"]);
});

test("variantsFor publishes only the levels each family's backend accepts", () => {
  const model = (id, root = null) => ({ id, root, contextWindow: 262_144 });

  // Measured 2026-12-09, re-measured 2026-12-18: every family is identity; a rejected level (null)
  // gets no variant. alias-code, Qwen4 and alias-eve take every word since the repoint; the other
  // Qwen 3.8 builds take medium.
  const code = variantsFor(model("alias-code", "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B"));
  assert.deepEqual(code.map((variant) => variant.id).sort(), ["high", "low", "max", "medium", "minimal", "none", "xhigh"]);
  assert.deepEqual(code.find((variant) => variant.id === "high"), {
    id: "high",
    reasoningEffort: "high",
  });

  const qwen = variantsFor(model("alias-large", "nvidia/Qwen3.8-Flash-Next-NVFP4"));
  assert.deepEqual(qwen.map((variant) => variant.id).sort(), ["low", "medium", "none", "xhigh"]);

  const qwen4 = variantsFor(model("alias-qwen4-35b", "/p/scratch/chpsadm/strube1/models/Qwen4-35B-A3B"));
  assert.deepEqual(qwen4.map((variant) => variant.id).sort(), ["high", "low", "max", "medium", "minimal", "none", "xhigh"]);

  const oss = variantsFor(model("alias-fast", "openai/gpt-oss-120b"));
  assert.deepEqual(oss.map((variant) => variant.id).sort(), ["high", "low", "medium"]);

  const kimi = variantsFor(model("alias-kimi-k3-1m"));
  assert.deepEqual(kimi.map((variant) => variant.id).sort(), ["high", "low", "max", "medium", "none"]);

  const deepseek = variantsFor(model("alias-deepseek-v41-flash-booster"));
  assert.deepEqual(deepseek.map((variant) => variant.id).sort(), ["high", "low", "max", "none", "xhigh"]);

  const muse = variantsFor(model("alias-muse-spark"));
  assert.deepEqual(muse.map((variant) => variant.id).sort(), ["high", "low", "medium", "xhigh"]);

  const mistral = variantsFor(model("alias-ergo"));
  assert.deepEqual(mistral.map((variant) => variant.id).sort(), ["high", "low", "max", "medium", "minimal", "xhigh"]);

  // Mistral 5 rejects none/medium/xhigh (measured 2026-12-18). Apertus is permissive.
  const mistral5 = variantsFor(model("alias-mistral5-flash", "NemoChonk-Flash-422B-A24B-Preview"));
  assert.deepEqual(mistral5.map((variant) => variant.id).sort(), ["high", "low", "max", "minimal"]);

  const eve = variantsFor(model("alias-eve", "/p/scratch/chpsadm/strube1/models/EVE-Instruct/serving"));
  assert.deepEqual(eve.map((variant) => variant.id).sort(), ["high", "low", "max", "medium", "minimal", "none", "xhigh"]);

  const apertus = variantsFor(model("alias-apertus"));
  assert.deepEqual(apertus.map((variant) => variant.id).sort(), [
    "high",
    "low",
    "max",
    "medium",
    "minimal",
    "none",
    "xhigh",
  ]);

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
  for (const variant of [
    ...code, ...qwen, ...qwen4, ...oss, ...kimi, ...deepseek, ...muse, ...mistral, ...mistral5, ...eve, ...apertus, ...permissive,
  ]) {
    assert.equal(variant.reasoningEffort, variant.id);
  }

  // The one family with no reasoning: the 20 - EVE endpoint rejects every effort word.
  assert.deepEqual(
    variantsFor(model("20 - EVE-Instruct - Expert Earth Observation and Earth Science (ES) domains")),
    [],
    "the 20 - EVE endpoint rejects every word; no variants",
  );
});

test("the none level OpenCode advertises sends reasoning_effort none where allowed", () => {
  // OpenCode's picker has an explicit "none" variant (pi calls the same level "off" and never
  // sends the field). A family that accepts it must map it to the word the backend takes.
  assert.equal(EFFORT.qwen.none, "none");
  assert.equal(EFFORT.kimi.none, "none");
  assert.equal(EFFORT.oss.none, undefined, "gpt-oss has no off switch; advertising one 400s");
});
