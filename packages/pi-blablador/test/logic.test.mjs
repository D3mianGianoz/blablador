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
import blablador, { FALLBACK_MODELS, MIN_CATALOG, NOT_CHAT, buildModels, rewordAuthEvents, withUserSampling } from "../blablador.ts";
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
		registerProvider: (value) => { provider = value; },
		registerTool: (tool) => {
			assert.ok(!tools.has(tool.name), `Tool "${tool.name}" conflicts with another extension`);
			tools.set(tool.name, tool);
		},
	});
	assert.equal(provider.id, "blablador");
	assert.equal(provider.name, "Blablador");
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
	// The name is the root alone: pi's selector appends " (name)" only when the name adds words
	// the id lacks (getDistinctModelName), so an id inside the name doubled it in the row.
	assert.deepEqual(
		twins.map((model) => model.name),
		["X/Y", "X/Y"],
	);
	// Rows stay distinguishable because pi leads with the id; a live catalog cannot hold both
	// twins at all: the merge keeps one alias per deployment.
	// shortcut: the row format is hand-built, pi's exports map hides getDistinctModelName; swap
	// in the real helper when pi exports it.
	assert.deepEqual(
		twins.map((model) => `${model.id} (${model.name})`),
		["alias-a (X/Y)", "alias-b (X/Y)"],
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

test("buildModels attaches model-card sampling to each pi thinking level", () => {
	const byId = new Map(buildModels(FALLBACK_MODELS).map((model) => [model.id, model]));
	const code = byId.get("alias-code");
	assert.deepEqual(code.samplingParamsByThinkingLevel?.off, { temperature: 0.7, top_p: 0.8 });
	assert.deepEqual(code.samplingParamsByThinkingLevel?.medium, { temperature: 1, top_p: 0.95 });
	assert.deepEqual(code.samplingParamsByThinkingLevel?.high, { temperature: 1, top_p: 0.95 });
	const fast = byId.get("alias-fast");
	assert.deepEqual(fast.samplingParamsByThinkingLevel?.off, { temperature: 1, top_p: 1 });
	assert.equal(byId.get("alias-eve").samplingParamsByThinkingLevel, undefined);
	const kimi = buildModels([{ id: "Kimi-K2-Instruct", root: null, contextWindow: 131_072 }])[0];
	assert.deepEqual(kimi.samplingParamsByThinkingLevel?.high, { temperature: 0.6 });
});

test("user sampling beats model defaults without dropping top_p", () => {
	const untouched = { reasoning: "high" };
	assert.equal(withUserSampling({}, untouched), untouched);
	assert.deepEqual(
		withUserSampling({}, { temperature: 0.2, samplingParams: { top_p: 0.5 } }),
		{ temperature: 0.2, samplingParams: { top_p: 0.5, temperature: 0.2 } },
	);
	// models.json modelOverrides.samplingParams lands on model.samplingParams, which pi merges
	// below per-level defaults; folding it into requestParams restores the user's precedence.
	assert.deepEqual(
		withUserSampling({ samplingParams: { top_p: 0.25, temperature: 0.4 } }, { temperature: 0.2 }),
		{ temperature: 0.2, samplingParams: { top_p: 0.25, temperature: 0.2 } },
	);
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
	let provider;
	blablador({
		registerProvider: (value) => {
			provider = value;
		},
		registerTool: () => {},
	});
	return provider;
}

function storedModels(catalog) {
	return buildModels(catalog).map((model) => ({ ...model, provider: "blablador", baseUrl: "https://api.blablador.fz-juelich.de/v1" }));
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
	const stored = storedModels([{ id: "alias-mistral-large", root: "alias-mistral-large", contextWindow: 262_144 }]);
	const published = [];
	await provider.refreshModels(
		refreshContext({
			stored: { models: stored },
			publish: async (publication) => {
				published.push(publication);
				publication.update?.();
				return true;
			},
		}),
	);
	assert.deepEqual(
		provider.getModels().map((model) => model.id),
		["alias-mistral-large"],
		"a stored catalog must replace the bundled one even offline",
	);
	assert.equal(published.filter((entry) => entry.persist).length, 0, "restore does not persist");
});

test("restores pre-sampling rows and adds their model-card defaults", async () => {
	const provider = registeredProvider();
	const rows = storedModels([
		{ id: "alias-fast", root: "openai/gpt-oss-120b", contextWindow: 131_072 },
		{ id: "alias-mistral-large", root: "alias-mistral-large", contextWindow: 262_144 },
	]).map(({ samplingParamsByThinkingLevel: _sampling, ...model }) => model);
	await provider.refreshModels(
		refreshContext({
			stored: { models: rows },
			publish: async (publication) => {
				publication.update?.();
				return true;
			},
		}),
	);
	const restored = new Map(provider.getModels().map((model) => [model.id, model]));
	assert.ok(restored.has("alias-mistral-large"), "old stored live aliases stay available");
	assert.deepEqual(restored.get("alias-fast").samplingParamsByThinkingLevel?.high, { temperature: 1, top_p: 1 });
});

test("publishes the live catalog for the next process", async () => {
	const provider = registeredProvider();
	await withGateway(LIVE_ROWS, "test-token", async () => {
		const published = [];
		await provider.refreshModels(
			refreshContext({
				allowNetwork: true,
				force: true,
				publish: async (publication) => {
					published.push(publication);
					publication.update?.();
					return true;
				},
			}),
		);
		const got = provider.getModels();
		assert.ok(got.some((model) => model.id === "alias-new"), "the fetched list replaces the bundled one");
		assert.equal(published.length, 1, "one live fetch publishes once");
		assert.deepEqual(
			published[0].persist.models.map((model) => model.id),
			got.map((model) => model.id),
		);
		assert.ok(got.every((model) => model.provider === "blablador" && model.baseUrl.endsWith("/v1")));
	});
});

test("keeps the persisted catalog when the live answer is a glitch", async () => {
	const provider = registeredProvider();
	const stored = storedModels([{ id: "alias-mistral-large", root: "alias-mistral-large", contextWindow: 262_144 }]);
	await withGateway([{ id: "alias-code", max_model_len: 131_072 }], "test-token", async () => {
		const published = [];
		await provider.refreshModels(
			refreshContext({
				stored: { models: stored },
				allowNetwork: true,
				force: true,
				publish: async (publication) => {
					published.push(publication);
					publication.update?.();
					return true;
				},
			}),
		);
		assert.deepEqual(
			provider.getModels().map((model) => model.id),
			["alias-mistral-large"],
			"a shrunken answer must keep the restored list",
		);
		assert.equal(published.filter((entry) => entry.persist).length, 0, "a glitch must not overwrite the store");
	});
});

test("native pi auth resolves the stored or env key and runs the handoff on login", async (t) => {
	const provider = registeredProvider();
	assert.equal(typeof provider.auth.apiKey.login, "function");
	const envOnly = await provider.auth.apiKey.resolve({
		ctx: { env: async (name) => (name === "BLABLADOR_API_TOKEN" ? "  env-key  " : undefined) },
		credential: undefined,
		signal: new AbortController().signal,
	});
	assert.equal(envOnly.auth.apiKey, "env-key");
	const stored = await provider.auth.apiKey.resolve({
		ctx: { env: async () => "env-key" },
		credential: { type: "api_key", key: " stored-key " },
		signal: new AbortController().signal,
	});
	assert.equal(stored.auth.apiKey, "stored-key");
	assert.equal(stored.source, "stored credential");

	const originalFetch = globalThis.fetch;
	t.after(() => {
		globalThis.fetch = originalFetch;
	});
	const notifications = [];
	const waitingInteraction = () => ({
		signal: new AbortController().signal,
		notify: (event) => notifications.push(event),
		prompt: (prompt) =>
			new Promise((_resolve, reject) => {
				prompt.signal?.addEventListener("abort", () => reject(new Error("Login cancelled")), { once: true });
			}),
	});
	const healthyModels = () =>
		JSON.stringify({
			data: Array.from({ length: MIN_CATALOG }, (_, i) => ({ id: `alias-test-${i}`, max_model_len: 131_072 })),
		});

	// A 405 means the generator is older or unreachable: notify the prefilled form and ask for a key.
	globalThis.fetch = async () => new Response("Method Not Allowed", { status: 405 });
	notifications.length = 0;
	const pasted = await provider.auth.apiKey.login({
		signal: new AbortController().signal,
		notify: (event) => notifications.push(event),
		prompt: async () => "  pasted-key  ",
	});
	assert.deepEqual(pasted, { type: "api_key", key: "pasted-key" });
	assert.equal(notifications[0].type, "auth_url");
	const prefilled = new URL(notifications[0].url);
	assert.equal(prefilled.pathname, "/tokens/new");
	assert.match(prefilled.searchParams.get("name"), /^pi on /);
	assert.equal(prefilled.searchParams.get("days"), "365");
	assert.match(notifications[0].instructions, /paste/i);
	assert.ok(notifications.some((event) => event.type === "info" && /not confirmed/.test(event.message)));

	// The device flow reports the device code and returns the approved key.
	let polls = 0;
	globalThis.fetch = async (url, init) => {
		if (String(url).endsWith("/api/v1/key-requests")) {
			const body = JSON.parse(init.body);
			assert.match(body.name, /^pi on /);
			assert.equal(body.days, 365);
			return new Response(
				JSON.stringify({
					request_id: "r-1",
					user_code: "WDJB-MJHT",
					approve_url: "https://token.example/approve",
					expires_in: 60,
					interval: 1,
				}),
				{ status: 201 },
			);
		}
		if (String(url).endsWith("/v1/models")) return new Response(healthyModels(), { status: 200 });
		polls += 1;
		return new Response(JSON.stringify({ status: "approved", token: "approved-key", name: "n", expires_at: "" }), {
			status: 200,
		});
	};
	notifications.length = 0;
	const handed = await provider.auth.apiKey.login(waitingInteraction());
	assert.deepEqual(handed, { type: "api_key", key: "approved-key" });
	assert.equal(polls, 1);
	assert.equal(notifications[0].type, "device_code");
	assert.equal(notifications[0].userCode, "WDJB-MJHT");
	assert.equal(notifications[0].verificationUri, "https://token.example/approve");

	// Typing a key while the poll is waiting wins at once and stops the poll.
	let typedPolls = 0;
	globalThis.fetch = async (url, init) => {
		if (String(url).endsWith("/api/v1/key-requests")) {
			return new Response(
				JSON.stringify({
					request_id: "r-typed",
					user_code: "WDJB-MJHT",
					approve_url: "https://token.example/approve",
					expires_in: 600,
					interval: 60,
				}),
				{ status: 201 },
			);
		}
		if (String(url).endsWith("/v1/models")) return new Response(healthyModels(), { status: 200 });
		typedPolls += 1;
		return new Response('{"status":"pending"}', { status: 200 });
	};
	notifications.length = 0;
	const typed = await provider.auth.apiKey.login({
		signal: new AbortController().signal,
		notify: (event) => notifications.push(event),
		prompt: async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			return "  typed-key  ";
		},
	});
	assert.deepEqual(typed, { type: "api_key", key: "typed-key" });
	assert.equal(typedPolls, 0, "the paste wins before the 60s poll wait");

	// Cancelling while the start request is in flight must not fall back to the paste prompt.
	const controller = new AbortController();
	globalThis.fetch = (_url, init) =>
		new Promise((_resolve, reject) => {
			init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
			setTimeout(() => controller.abort(), 0);
		});
	notifications.length = 0;
	await assert.rejects(
		provider.auth.apiKey.login({
			signal: controller.signal,
			notify: (event) => notifications.push(event),
			prompt: async () => {
				throw new Error("prompt must not run after cancel");
			},
		}),
		/Login cancelled/,
	);
	assert.equal(notifications.length, 0, "no auth_url or prompt after cancel");

	// An expired request fails with the final message instead of polling forever.
	let expiredPolls = 0;
	globalThis.fetch = async (url) => {
		if (String(url).endsWith("/api/v1/key-requests")) {
			return new Response(
				JSON.stringify({
					request_id: "r-2",
					user_code: "WDJB-MJHT",
					approve_url: "https://token.example/approve",
					expires_in: 60,
					interval: 1,
				}),
				{ status: 201 },
			);
		}
		expiredPolls += 1;
		return new Response('{"status":"expired"}', { status: 200 });
	};
	await assert.rejects(provider.auth.apiKey.login(waitingInteraction()), /expired before it was approved/);
	assert.equal(expiredPolls, 1, "stops after the final answer");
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
