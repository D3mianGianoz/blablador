// Network-free checks on the pi-specific mapping: how shared catalog rows become pi
// ProviderModelConfig entries (names, effort maps under pi's level names, output caps). The shared
// rules themselves — family patterns, effort vocabularies, live merge, token trimming — are pinned
// by blablador-core's own suite, so they are deliberately not re-tested here.
// No token, no network, so CI and prepublishOnly can run it. The live contract is test/behaviour.mjs.
//
//   npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import blablador, { FALLBACK_MODELS, MIN_CATALOG, NOT_CHAT, buildModels } from "../blablador.ts";

test("registration normalizes a whitespace-padded env token", () => {
	// A pasted key with spaces 401s everything, and pi interpolates the env var verbatim into the
	// Authorization header — the adapter must normalize it before pi ever expands it.
	const previous = process.env.BLABLADOR_API_TOKEN;
	process.env.BLABLADOR_API_TOKEN = "  padded-token  ";
	try {
		blablador({ registerProvider: () => {}, registerTool: () => {} });
		assert.equal(process.env.BLABLADOR_API_TOKEN, "padded-token");
	} finally {
		if (previous === undefined) delete process.env.BLABLADOR_API_TOKEN;
		else process.env.BLABLADOR_API_TOKEN = previous;
	}
});

test("registers Blablador search without colliding with another web_search tool", () => {
	const existingSearch = { name: "web_search" };
	const tools = new Map([[existingSearch.name, existingSearch]]);
	let provider;
	blablador({
		registerProvider: (name) => { provider = name; },
		registerTool: (tool) => {
			assert.ok(!tools.has(tool.name), `Tool "${tool.name}" conflicts with another extension`);
			tools.set(tool.name, tool);
		},
	});
	assert.equal(provider, "blablador");
	assert.equal(tools.get("web_search"), existingSearch);
	const search = tools.get("blablador_web_search");
	assert.ok(search);
	assert.equal(typeof search.execute, "function");
});

test("registers the count_tokens tool", () => {
	// The counting logic is pinned in blablador-core; here we only check pi wires the tool.
	const tools = [];
	blablador({ registerProvider: () => {}, registerTool: (tool) => tools.push(tool) });
	const count = tools.find((tool) => tool.name === "count_tokens");
	assert.ok(count);
	assert.equal(typeof count.execute, "function");
});

test("registers the rerank tool", () => {
	// The rerank call is pinned in blablador-core; here we only check pi wires the tool.
	const tools = [];
	blablador({ registerProvider: () => {}, registerTool: (tool) => tools.push(tool) });
	const rerank = tools.find((tool) => tool.name === "rerank");
	assert.ok(rerank);
	assert.equal(typeof rerank.execute, "function");
	assert.deepEqual(
		Object.keys(rerank.parameters.properties).sort(),
		["documents", "model", "query"],
	);
});

test("two aliases on one deployment stay distinguishable", () => {
	const twins = buildModels([
		{ id: "alias-a", root: "X/Y", contextWindow: 131_072 },
		{ id: "alias-b", root: "X/Y", contextWindow: 131_072 },
	]);
	// pi labels alias-first, so the id a user types is the leading word in the row.
	assert.deepEqual(
		twins.map((model) => model.name),
		["alias-a (X/Y)", "alias-b (X/Y)"],
	);
});

test("pi's no-thinking level is spelled off, not the shared none", () => {
	// blablador-core keys the level "none" (OpenCode sends it as reasoning_effort none). If pi ever
	// hands that map through unmapped, pi's selector loses its off option and a qwen never stops
	// thinking. alias-fast (gpt-oss) has no off switch at all — advertising one would 400.
	const byId = new Map(buildModels(FALLBACK_MODELS).map((model) => [model.id, model]));
	assert.equal(byId.get("alias-code").thinkingLevelMap?.off, "none");
	assert.equal(byId.get("alias-code").thinkingLevelMap?.none, undefined);
	assert.equal(byId.get("alias-code").reasoning, true);
	assert.equal(byId.get("alias-fast").thinkingLevelMap?.off, undefined);
	assert.equal(byId.get("alias-eve").thinkingLevelMap, undefined, "eve has no reasoning to map");
	assert.equal(byId.get("alias-eve").reasoning, false);
});

test("a family with no off level advertises none", () => {
	// sglang 400s reasoning_effort "none" and blames the tool schema (AGENTS.md "Measured notes").
	// alias-mistral-large is live-only now, so this fixture is the only place its map is pinned:
	// `off` must stay absent so pi omits the field instead of inventing the rejected word.
	const mistral = buildModels([{ id: "alias-mistral-large", root: "alias-mistral-large", contextWindow: 262_144 }])[0];
	assert.equal(mistral.thinkingLevelMap?.off, undefined);
	assert.equal(mistral.reasoning, true);
});

test("the gateway never sees the developer role", () => {
	// Measured: role "developer" is HTTP 400 ("Unknown message role: developer"). pi sends it for
	// reasoning models unless compat says otherwise, and it also does for a live-only alias that
	// --model resolves into a fabricated model — so every row has to carry the flag.
	for (const model of buildModels(FALLBACK_MODELS)) {
		assert.equal(model.compat?.supportsDeveloperRole, false, `${model.id}: developer role allowed`);
	}
});

test("the offline catalog is usable on its own", () => {
	// It is what a --model id resolves against and what /v1/models merges root/window from, so it has
	// to stand on its own: chat-only, no duplicates, an output cap under the window, and big enough for
	// the gateway-glitch threshold to mean something.
	const offline = buildModels(FALLBACK_MODELS);
	assert.ok(
		offline.length >= MIN_CATALOG,
		`the offline catalog (${offline.length}) must stay at or above MIN_CATALOG (${MIN_CATALOG}), or the gateway-glitch guard cannot work`,
	);
	assert.equal(new Set(offline.map((model) => model.id)).size, offline.length, "duplicate ids");
	for (const model of offline) {
		assert.equal(model.api, "openai-completions", `${model.id}: wrong api`);
		assert.ok(model.maxTokens < model.contextWindow, `${model.id}: output cap exceeds its context window`);
		assert.ok(!NOT_CHAT.test(model.id), `${model.id}: non-chat model in the fallback catalog`);
	}
});
