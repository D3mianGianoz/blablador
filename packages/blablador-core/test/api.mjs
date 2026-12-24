// Live contract check against the real Blablador gateway. This is the one test that proves
// discovery and auth actually work end to end: the host suites (pi-blablador test/behaviour.mjs,
// opencode-blablador test/live.mjs) can pass on the bundled fallback when /v1/models is broken,
// so the direct API assertions live here and nowhere else.
//
// Needs BLABLADOR_API_TOKEN (a Blablador API key from https://token.blablador.fz-juelich.de).
// Skips cleanly when the token is absent so CI without a secret stays green.
//
//   npm run test:live
import { fetchLiveModels, MAX_OUTPUT, MIN_CATALOG, NOT_CHAT, EXTRA_CHAT, BASE_URL, TOKEN_ENV, tokenize, rerank, diffCatalog, FALLBACK_MODELS, visionRecorded, webSearch, displayName } from "../index.js";

const token = (process.env[TOKEN_ENV] ?? "").trim();
const PICKER_TITLE_BUDGET = 42;

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
  if (!ok) failed++;
}

if (!token) {
  console.log(`SKIP  ${TOKEN_ENV} is not set; the live contract needs a real token`);
  process.exit(0);
}

const started = Date.now();

// Discovery through the shared fetch, not through either host: this is what a silent fallback hides.
let models;
try {
  models = await fetchLiveModels(token, AbortSignal.timeout(30_000));
} catch (error) {
  check("GET /v1/models succeeds", false, String(error?.message ?? error));
}

if (models) {
  check("GET /v1/models succeeds", true, `models=${models.length}`);
  check("catalog clears the glitch floor", models.length >= MIN_CATALOG, `>=${MIN_CATALOG} expected, got ${models.length}`);

  const byID = new Map(models.map((m) => [m.id, m]));
  // alias-code drives both hosts' reasoning smoke test; the others pin the picker's wiring checks.
  // Not Swift-1.5: it lives on as alias-qwen38-quick, an experimental alias that comes and goes.
  const required = ["alias-code", "alias-fast", "alias-eve", "alias-huge"];
  const missing = required.filter((id) => !byID.has(id));
  check("required aliases are live", missing.length === 0, `missing=${missing.join(",")}`);

  // EXTRA_CHAT members are verified chat even when their prose trips the heuristic ("images").
  const noise = models.filter((m) => !EXTRA_CHAT.has(m.id) && NOT_CHAT.test(m.id));
  check("no non-chat endpoints leaked in", noise.length === 0, `noise=${noise.map((m) => m.id).join(",")}`);

  const windows = models.filter((m) => m.contextWindow > 0);
  check("every model reports a window", windows.length === models.length, `ok=${windows.length}/${models.length}`);

  const longLabels = models.filter((m) => displayName(m).length > PICKER_TITLE_BUDGET);
  check(
    `picker labels fit the ${PICKER_TITLE_BUDGET}-column title budget`,
    longLabels.length === 0,
    `over=${longLabels.map((m) => `${m.id}:${displayName(m).length}`).join(",")}`,
  );

  // A window at or under the output cap means outputCap() had to shrink that model's limit. Flag it
  // (not a failure): the bundled measured windows are trusted over the live report only when the
  // live one is missing, so a smaller live window is real and the adapter follows it.
  const tight = models.filter((m) => m.contextWindow <= MAX_OUTPUT);
  if (tight.length) console.log(`NOTE  ${tight.length} model(s) have a window at or under the ${MAX_OUTPUT} output cap: ${tight.map((m) => m.id).join(",")}`);

  // Drift report, never a failure: aliases come and go on their own, so only the required-alias
  // check above is a hard gate. This names the drifted rows instead of requiring a manual sweep.
  const drift = diffCatalog(FALLBACK_MODELS, models);
  const notes = [];
  if (drift.seedDead.length) notes.push(`seed rows no longer served: ${drift.seedDead.join(", ")}`);
  if (drift.rootChanged.length) notes.push(`roots moved: ${drift.rootChanged.map((d) => `${d.id} (${d.seed} -> ${d.live})`).join(", ")}`);
  if (drift.windowChanged.length) notes.push(`windows moved: ${drift.windowChanged.map((d) => `${d.id} (${d.seed} -> ${d.live})`).join(", ")}`);
  if (drift.familyGaps.length) notes.push(`no family match: ${drift.familyGaps.join(", ")}`);
  if (drift.added.length) notes.push(`${drift.added.length} live id(s) not in the seed: ${drift.added.join(", ")}`);
  if (notes.length) console.log(`NOTE  catalog drift: ${notes.join("; ")}`);

  const disagreeing = models.filter(
    (model) =>
      model.topLevelContextWindow !== undefined ||
      (Array.isArray(model.routes) &&
        !model.routes.some(
          (route) => route.root === model.root && route.contextWindow === model.contextWindow,
        )),
  );
  if (disagreeing.length) {
    console.log(
      `NOTE  route profile disagrees with top-level root/window: ${disagreeing
        .map((model) => {
          const routes = (model.routes ?? []).map((route) => `${route.root ?? "?"} @ ${route.contextWindow}`).join(", ");
          const top = model.topLevelContextWindow !== undefined ? `top ${model.root ?? "?"} @ ${model.topLevelContextWindow} / ` : "";
          return `${model.id} (${top}${routes || model.contextWindow})`;
        })
        .join(", ")}`,
    );
  }

  // A live chat deployment with no recorded vision decision needs a red-PNG probe; absence is
  // "untested", not "text-only".
  const untestedVision = models.filter((model) => !visionRecorded(model));
  if (untestedVision.length) {
    console.log(`NOTE  vision decision missing for live chat model(s): ${untestedVision.map((model) => model.root ?? model.id).join(", ")}`);
  }
}

// web_search uses the anonymous SearXNG instance, not the model gateway: one live answer proves the
// URL and the JSON shape both hosts lower into their own search result types.
try {
  const results = await webSearch("capital of france", { signal: AbortSignal.timeout(20_000) });
  check("SearXNG answers web_search", results.length > 0, `results=${results.length}`);
  // The instance is https, but an indexed page need not be: an http:// hit is still an absolute URL
  // both hosts lower as-is. Asserting https made the suite depend on the search index's mood.
  const bad = results.filter((result) => !/^https?:\/\//.test(result.url));
  check(
    "web_search results carry an absolute URL",
    bad.length === 0,
    `bad=${bad.map((result) => JSON.stringify(result.url)).join(",")}`,
  );
} catch (error) {
  check("SearXNG answers web_search", false, String(error?.message ?? error));
}

// The counting endpoint: the gateway runs the model's real tokenizer over a prompt (no inference)
// and returns the count plus max_model_len in the same answer. Proves /tokenize is live + authed.
try {
  const { count, maxModelLen } = await tokenize("alias-fast", "The quick brown fox jumps over the lazy dog.", token);
  check(
    "POST /tokenize returns a count and ceiling",
    Number.isFinite(count) && count > 0 && Number.isFinite(maxModelLen) && maxModelLen > 0,
    `count=${count} max_model_len=${maxModelLen}`,
  );
} catch (error) {
  check("POST /tokenize succeeds", false, String(error?.message ?? error));
}

// The rerank endpoint: one call proves /v1/rerank is live + authed and answers the shape both
// hosts lower into their tool. One call is enough — the per-model rate bucket is tight, so no loop.
try {
  const { results } = await rerank(
    "What is the capital of France?",
    ["Berlin", "Paris"],
    token,
    undefined,
    AbortSignal.timeout(30_000),
  );
  check(
    "POST /v1/rerank returns indexed scores",
    results.length === 2 && results.every((r) => Number.isInteger(r.index) && Number.isFinite(r.score)),
    `results=${results.length}`,
  );
} catch (error) {
  check("POST /v1/rerank succeeds", false, String(error?.message ?? error));
}

// The gateway's bad-token answer is NOT assertable: it varies by edge-cache state. So this is a
// NOTE, not a check — the 401 *shape* matters (hosts show it verbatim), the status code is the
// gateway's mood.
try {
  const res = await fetch(`${BASE_URL}/models`, {
    headers: { authorization: "Bearer definitely-not-a-real-token", accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  const body = await res.text();
  console.log(
    `NOTE  bad token answered HTTP ${res.status}${res.status === 401 && /invalid_api_key|valid API key/.test(body) ? " (expected invalid_api_key shape)" : " (cache/edge behaviour — do not assert)"}`,
  );
} catch (error) {
  console.log(`NOTE  bad token probe failed transport-wise: ${String(error?.message ?? error)}`);
}

const seconds = Math.round((Date.now() - started) / 1000);
console.log(failed ? `\n${failed} check(s) failed in ${seconds}s` : `\nall checks passed in ${seconds}s`);
process.exit(failed ? 1 : 0);
