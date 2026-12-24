// Network-free checks on the pi-specific mapping: how shared catalog rows become pi
// ProviderModelConfig entries (names, effort maps under pi's level names, output caps). The shared
// rules themselves — family patterns, effort vocabularies, live merge, token trimming — are pinned
// by blablador-core's own suite, so they are deliberately not re-tested here.
// No token, no network, so CI and prepublishOnly can run it. The live contract is test/behaviour.mjs.
//
//   npm test
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import blablador, { FALLBACK_MODELS, MIN_CATALOG, NOT_CHAT, STORED_CATALOG_VERSION, buildModels, rewordAuthEvents } from "../blablador.ts";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";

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

test("registers the ocr tool and transcribes a local image", async () => {
	const dir = mkdtempSync(join(tmpdir(), "blablador-ocr-"));
	const png = join(dir, "page.png");
	writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]));
	const tools = [];
	blablador({ registerProvider: () => {}, registerTool: (tool) => tools.push(tool) });
	const ocrTool = tools.find((tool) => tool.name === "ocr");
	assert.ok(ocrTool);
	assert.deepEqual(Object.keys(ocrTool.parameters.properties), ["image"]);
	const previousFetch = globalThis.fetch;
	let seen;
	globalThis.fetch = async (url, init) => {
		seen = { url: String(url), body: JSON.parse(init.body) };
		return new Response(JSON.stringify({ choices: [{ message: { content: "HELLO OCR 123" } }] }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	};
	try {
		const result = await ocrTool.execute(
			"call",
			{ image: png },
			new AbortController().signal,
			() => {},
			{ modelRegistry: { getApiKeyForProvider: async () => "tok" }, signal: new AbortController().signal },
		);
		assert.equal(seen.url, "https://api.blablador.fz-juelich.de/v1/chat/completions");
		assert.equal(seen.body.model, "alias-ocr");
		assert.match(seen.body.messages[0].content[0].image_url.url, /^data:image\/png;base64,/);
		assert.equal(result.content[0].text, "HELLO OCR 123");
		assert.equal(result.details.model, "alias-ocr");
		assert.equal(result.details.source, png);
	} finally {
		globalThis.fetch = previousFetch;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("two aliases on one deployment stay distinguishable", () => {
	const twins = buildModels([
		{ id: "alias-a", root: "X/Y", contextWindow: 131_072 },
		{ id: "alias-b", root: "X/Y", contextWindow: 131_072 },
	]);
	// Pi's name is the cleaned model + route window; id stays the leading token.
	assert.deepEqual(
		twins.map((model) => model.name),
		["X/Y (131k)", "X/Y (131k)"],
	);
	// Rows stay distinguishable because pi leads with the id; a live catalog cannot hold both
	// twins at all when they share the same backend route set.
	// shortcut: the row format is hand-built, pi's exports map hides getDistinctModelName; swap
	// in the real helper when pi exports it.
	assert.deepEqual(
		twins.map((model) => `${model.id} (${model.name})`),
		["alias-a (X/Y (131k))", "alias-b (X/Y (131k))"],
	);
});

test("pi's no-thinking level is spelled off, not the shared none", () => {
	// blablador-core keys the level "none" (OpenCode sends it as reasoning_effort none). If pi ever
	// hands that map through unmapped, pi's selector loses its off option and a qwen never stops
	// thinking. Since the 2026-12-22 unification every family, gpt-oss included, accepts the level.
	const byId = new Map(buildModels(FALLBACK_MODELS).map((model) => [model.id, model]));
	assert.equal(byId.get("alias-code").thinkingLevelMap?.off, "none");
	assert.equal(byId.get("alias-code").thinkingLevelMap?.none, undefined);
	assert.equal(byId.get("alias-code").reasoning, true);
	assert.equal(byId.get("alias-fast").thinkingLevelMap?.off, "none");
	// alias-eve takes every word since the 2026-12-18 repoint; the 20 - EVE endpoint rejects every word, so it carries no map.
	assert.equal(byId.get("alias-eve").thinkingLevelMap?.off, "none");
	assert.equal(byId.get("alias-eve").thinkingLevelMap?.high, "high");
	const anyEve = buildModels([
		{ id: "20 - EVE-Instruct - Expert Earth Observation and Earth Science (ES) domains", root: null, contextWindow: 131_072 },
	])[0];
	assert.equal(anyEve.thinkingLevelMap, undefined, "the 20 - EVE endpoint rejects every effort word");
	assert.equal(anyEve.reasoning, false);
});

test("the off level the old mistral5 vocabulary hid is offered now", () => {
	// sglang 400s reasoning_effort "none" and blames the tool schema, and Mistral 5 400ed it too
	// (both measured 2026-12-18); the 2026-12-22 gateway unification made every word answer
	// everywhere, so mistral5's off maps to "none" like every other family's.
	const mistral = buildModels([{ id: "alias-mistral5-flash", root: "NemoChonk-Flash-422B-A24B-Preview", contextWindow: 1_048_576 }])[0];
	assert.equal(mistral.thinkingLevelMap?.off, "none");
	assert.equal(mistral.reasoning, true);
});

// The store contract: refreshModels restores context.stored and publishes the live list, because
// pi's one-shot runs resolve --model before any network refresh. Fake contexts, no network.
function registeredProvider() {
	let config;
	blablador({
		registerProvider: (_name, value) => {
			config = value;
		},
		registerTool: () => {},
	});
	return config;
}

const LIVE_ROWS = [
	{ id: "alias-code", root: "qwen", max_model_len: 131_072 },
	{ id: "alias-fast", max_model_len: 131_072 },
	{ id: "alias-large", max_model_len: 262_144 },
	{ id: "alias-huge", max_model_len: 1_048_576 },
	{ id: "alias-new", max_model_len: 262_144 },
];

function refreshContext(overrides) {
	return {
		allowNetwork: false,
		signal: new AbortController().signal,
		publish: async () => true,
		...overrides,
	};
}

function withGateway(rows, token, body) {
	const previousFetch = globalThis.fetch;
	const previousToken = process.env.BLABLADOR_API_TOKEN;
	const previousError = console.error;
	globalThis.fetch = async () => new Response(JSON.stringify({ data: rows }), { status: 200 });
	process.env.BLABLADOR_API_TOKEN = token;
	console.error = () => {};
	return body().finally(() => {
		globalThis.fetch = previousFetch;
		console.error = previousError;
		if (previousToken === undefined) delete process.env.BLABLADOR_API_TOKEN;
		else process.env.BLABLADOR_API_TOKEN = previousToken;
	});
}

test("restores the persisted catalog before any network call", async () => {
	const provider = registeredProvider();
	const stored = buildModels([{ id: "alias-mistral-large", root: "alias-mistral-large", contextWindow: 262_144 }]);
	const got = await provider.refreshModels(
		refreshContext({ stored: { catalogVersion: STORED_CATALOG_VERSION, models: stored } }),
	);
	assert.deepEqual(
		got.map((model) => model.id),
		["alias-mistral-large"],
		"a stored catalog must replace the bundled one even offline",
	);
});

test("ignores a pre-version persisted catalog", async () => {
	const provider = registeredProvider();
	const stored = buildModels([{ id: "alias-mistral-large", root: "alias-mistral-large", contextWindow: 262_144 }]);
	const got = await provider.refreshModels(refreshContext({ stored: { models: stored } }));
	assert.deepEqual(
		got.map((model) => model.id),
		buildModels(FALLBACK_MODELS).map((model) => model.id),
		"an old unversioned store must not leak stale labels or rows",
	);
});

test("publishes the live catalog for the next process", async () => {
	const provider = registeredProvider();
	await withGateway(LIVE_ROWS, "test-token", async () => {
		const published = [];
		const got = await provider.refreshModels(
			refreshContext({
				allowNetwork: true,
				force: true,
				publish: async (publication) => {
					published.push(publication);
					return true;
				},
			}),
		);
		assert.ok(got.some((model) => model.id === "alias-new"), "the fetched list replaces the bundled one");
		assert.equal(published.length, 1, "one live fetch publishes once");
		assert.equal(published[0].persist.catalogVersion, STORED_CATALOG_VERSION);
		assert.deepEqual(
			published[0].persist.models.map((model) => model.id),
			got.map((model) => model.id),
		);
	});
});

test("keeps the persisted catalog when the live answer is a glitch", async () => {
	const provider = registeredProvider();
	const stored = buildModels([{ id: "alias-mistral-large", root: "alias-mistral-large", contextWindow: 262_144 }]);
	await withGateway([{ id: "alias-code", max_model_len: 131_072 }], "test-token", async () => {
		const published = [];
		const got = await provider.refreshModels(
			refreshContext({
				stored: { catalogVersion: STORED_CATALOG_VERSION, models: stored },
				allowNetwork: true,
				force: true,
				publish: async (publication) => {
					published.push(publication);
					return true;
				},
			}),
		);
		assert.deepEqual(
			got.map((model) => model.id),
			["alias-mistral-large"],
			"a shrunken answer must keep the restored list",
		);
		assert.equal(published.length, 0, "a glitch must not overwrite the store");
	});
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

test("an expired-key 401 is reworded to the re-login hint, other errors are not", async () => {
	// An expired PAT fails at generation, not at selection, with pi-ai's raw "401: {...}" that a user
	// must already have guessed is the token. Only that is translated; a 400 (tool schema, mistral effort)
	// and a success stream must pass through raw, or we would mask real gateway errors.
	const message = (stopReason, errorMessage) => ({
		role: "assistant",
		content: [],
		api: "openai-completions",
		provider: "blablador",
		model: "alias-code",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		stopReason,
		errorMessage,
		timestamp: Date.now(),
	});
	const fake = (event) => {
		const stream = createAssistantMessageEventStream();
		stream.push(event);
		stream.end();
		return stream;
	};

	const rejected = await rewordAuthEvents(fake({ type: "error", reason: "error", error: message("error", '401: {"error":{"type":"invalid_api_key"}}') })).result();
	assert.match(rejected.errorMessage, /\/login blablador/);
	assert.ok(!rejected.errorMessage.includes("401"), "the raw status must not leak into the reworded message");

	const schema = await rewordAuthEvents(fake({ type: "error", reason: "error", error: message("error", '400: {"error":{"type":"invalid_request_error"}}') })).result();
	assert.equal(schema.errorMessage, '400: {"error":{"type":"invalid_request_error"}}');

	const done = await rewordAuthEvents(fake({ type: "done", reason: "stop", message: message("stop") })).result();
	assert.equal(done.errorMessage, undefined);
});
