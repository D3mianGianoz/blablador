import assert from "node:assert/strict";
import test from "node:test";
import { Effect } from "effect";
import { LLMRequest, Message } from "@opencode/ai";
import { OpenAIChat } from "@opencode/ai/protocols/openai-chat";
import { OpenAICompatible } from "@opencode/ai/providers/openai-compatible";
import plugin, { REFRESH_TTL_MS } from "../dist/index.js";
import { BASE_URL, FALLBACK_MODELS, MAX_OUTPUT, MIN_CATALOG } from "../dist/catalog.js";

const TOKEN_ENV = "BLABLADOR_API_TOKEN";

// Minimal stand-in for ctx.event: the plugin subscribes to watch for credential switches, and
// publish() lets a test deliver events. subscribe() ends when the signal aborts (plugin teardown).
function eventBus() {
  const pending = [];
  const waiters = [];
  return {
    publish(event) {
      const settle = waiters.shift();
      if (settle) settle(event);
      else pending.push(event);
    },
    async *subscribe(options = {}) {
      const signal = options.signal;
      for (;;) {
        if (signal?.aborted) return;
        if (pending.length > 0) {
          yield pending.shift();
          continue;
        }
        const next = await new Promise((resolve) => {
          const settle = (value) => {
            signal?.removeEventListener("abort", onAbort);
            resolve(value);
          };
          const onAbort = () => settle(undefined);
          waiters.push(settle);
          signal?.addEventListener("abort", onAbort, { once: true });
        });
        if (next === undefined) return;
        yield next;
      }
    },
  };
}

// Yields to the event loop until `done()` or fails; used to await fire-and-forget watcher work.
async function until(done, message) {
  for (let i = 0; i < 100 && !done(); i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(done(), message);
}

function healthyPayload(ids) {
  return JSON.stringify({ data: ids.map((id) => ({ id })) });
}

function harness(options = {}) {
  const previousToken = process.env[TOKEN_ENV];
  if (options.token === undefined) delete process.env[TOKEN_ENV];
  else process.env[TOKEN_ENV] = options.token;

  const integrations = new Map();
  const methods = [];
  const providers = new Map();
  const hooks = [];
  const disposals = [];
  const providerTransforms = [];
  let reloads = 0;

  // Mutable so a test can change the active connection mid-test, like /connect does.
  const state = {
    connection: options.connection,
    credential: options.credential,
    session: options.session,
  };

  const integrationEditor = {
    list: () => [...integrations.values()],
    get: (id) => integrations.get(id),
    update: (id, update) => {
      const integration = integrations.get(id) ?? { id, name: id };
      update(integration);
      integrations.set(id, integration);
    },
    remove: (id) => integrations.delete(id),
    method: {
      list: (id) =>
        methods.filter((entry) => entry.integrationID === id).map((entry) => entry.method),
      update: (registration) => methods.push(registration),
      remove: () => {},
    },
  };

  const providerEditor = {
    list: () => [...providers.values()],
    get: (id) => providers.get(id),
    add: ({ info, models }) =>
      providers.set(info.id, {
        provider: info,
        models: new Map(models.map((model) => [model.id, model])),
      }),
    update: (id, update) => {
      const record = providers.get(id);
      if (record) update(record.provider);
    },
    remove: (id) => providers.delete(id),
    models: {
      set: (providerID, models) => {
        const record = providers.get(providerID);
        if (record) record.models = new Map(models.map((model) => [model.id, model]));
      },
      update: () => {},
      remove: () => {},
    },
  };

  const websearchProviders = [];
  let websearchDefault = options.websearchDefault;
  const tools = [];

  const ctx = {
    integration: {
      transform: async (callback) => {
        callback(integrationEditor);
        return { dispose: async () => {} };
      },
      connection: {
        active: async () => state.connection,
        resolve: async () => state.credential,
      },
    },
    provider: {
      transform: async (callback) => {
        providerTransforms.push(callback);
        callback(providerEditor);
        return { dispose: async () => {} };
      },
      reload: async () => {
        reloads += 1;
        for (const callback of providerTransforms) callback(providerEditor);
      },
    },
    session: {
      hook: async (name, callback, hookOptions) => {
        hooks.push({ name, callback, options: hookOptions });
        const registration = { dispose: async () => {} };
        disposals.push(registration);
        return registration;
      },
      get: async () => state.session,
    },
    websearch: {
      transform: async (callback) => {
        callback({
          add: (definition) => websearchProviders.push(definition),
          default: {
            get: () => websearchDefault,
            set: (selection) => {
              websearchDefault = selection;
            },
          },
        });
        return { dispose: async () => {} };
      },
      reload: async () => {},
    },
    tool: {
      transform: async (callback) => {
        callback({ add: (tool) => tools.push(tool) });
        return { dispose: async () => {} };
      },
      reload: async () => {},
    },
    event: eventBus(),
  };

  return {
    ctx,
    state,
    integrations,
    methods,
    providers,
    hooks,
    disposals,
    websearchProviders,
    websearchDefault: () => websearchDefault,
    tools,
    reloads: () => reloads,
    restore: () => {
      if (previousToken === undefined) delete process.env[TOKEN_ENV];
      else process.env[TOKEN_ENV] = previousToken;
    },
  };
}

test("registers the integration, provider, models, and hooks", async (t) => {
  const h = harness();
  t.after(h.restore);

  const cleanup = await plugin.setup(h.ctx);
  assert.equal(typeof cleanup, "function");

  const integration = h.integrations.get("blablador");
  assert.ok(integration);
  assert.equal(integration.name, "Blablador");

  const envMethod = h.methods.find((entry) => entry.method.type === "env");
  assert.deepEqual(envMethod?.method.names, [TOKEN_ENV]);
  assert.ok(h.methods.some((entry) => entry.method.type === "key"));

  const record = h.providers.get("blablador");
  assert.ok(record);
  assert.equal(record.provider.name, "Blablador");
  assert.equal(record.provider.activation, "auto");
  assert.equal(record.provider.package, "@opencode/ai/providers/openai-compatible");
  assert.equal(record.provider.settings.baseURL, BASE_URL);
  assert.equal(record.provider.integrationID, "blablador");
  assert.equal(record.models.size, FALLBACK_MODELS.length);

  const huge = record.models.get("alias-huge");
  assert.equal(huge.limit.context, 1_048_576);
  assert.equal(huge.limit.output, MAX_OUTPUT);

  assert.equal(record.models.get("alias-fast").name, "openai/gpt-oss-120b (alias-fast)");
  assert.deepEqual([...record.models.get("alias-code").capabilities.input], ["text", "image"]);
  assert.deepEqual([...record.models.get("alias-fast").capabilities.input], ["text"]);
  assert.equal(record.models.get("alias-apertus").variants.length, 7, "Apertus takes every word");

  const qwenHigh = record.models
    .get("alias-code")
    .variants.find((variant) => variant.id === "high");
  assert.equal(qwenHigh.settings.reasoningEffort, "high");
  assert.equal(
    record.models.get("alias-fast").variants.some((variant) => variant.id === "xhigh"),
    false,
  );

  assert.deepEqual(
    h.hooks.map((hook) => hook.name),
    ["context", "compaction", "generate", "title", "http.request"],
  );
  for (const hook of h.hooks) assert.equal(hook.options.providerID, "blablador");

  await cleanup();
  assert.equal(h.disposals.length, 5);
});

test("maps explicit reasoning options and strips them for non-reasoning models", async (t) => {
  const h = harness();
  t.after(h.restore);
  await plugin.setup(h.ctx);

  const context = h.hooks.find((hook) => hook.name === "context").callback;
  const request = (id, options) => ({ model: { id, providerID: "blablador" }, options });

  const qwen = request("alias-code", { maxTokens: 256, reasoningEffort: "high" });
  context(qwen);
  assert.deepEqual(qwen.options, { maxTokens: 256, reasoningEffort: "high" });

  // A hidden level clamps like pi: oss has no xhigh, so the request sends its strongest word.
  const oss = request("alias-fast", { reasoning_effort: "xhigh" });
  context(oss);
  assert.deepEqual(oss.options, { reasoningEffort: "high" });

  // qwen has no max: the nearest available level (xhigh) is sent, not the weakest.
  const qwenMax = request("alias-code", { reasoning_effort: "max" });
  context(qwenMax);
  assert.deepEqual(qwenMax.options, { reasoningEffort: "xhigh" });

  // A family with no reasoning: the 20 - EVE endpoint rejects every effort word, so the field is
  // stripped instead of mapped.
  const anyEve = request("20 - EVE-Instruct - Expert Earth Observation and Earth Science (ES) domains", {
    maxTokens: 8,
    reasoningEffort: "high",
    reasoning_effort: "high",
  });
  context(anyEve);
  assert.deepEqual(anyEve.options, { maxTokens: 8 });

  // An unknown level clamps from the weakest end, mirroring pi's clamp.
  const unknown = request("alias-code", { reasoningEffort: "turbo" });
  context(unknown);
  assert.deepEqual(unknown.options, { reasoningEffort: "none" });

  const untouched = request("alias-code", {});
  context(untouched);
  assert.deepEqual(untouched.options, {});
});

test("Mistral experiment preserves tool history without changing the gateway alias", async (t) => {
  const h = harness({
    token: "offline-token",
    session: { model: { providerID: "blablador", id: "alias-blablador-large" } },
  });
  const originalFetch = globalThis.fetch;
  let tokenizeBody;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/tokenize")) {
      tokenizeBody = JSON.parse(init.body);
      return Response.json({ count: 5, max_model_len: 262144 });
    }
    return Response.json({
      data: [...FALLBACK_MODELS, { id: "alias-mistral-large" }],
    });
  };
  t.after(await plugin.setup(h.ctx));

  const ids = ["call_shared_prefix_first", "call_shared_prefix_second"];
  for (const id of ["alias-mistral-large", "alias-code"]) {
    const info = h.providers.get("blablador").models.get(id);
    const model = OpenAICompatible.configure({
      provider: "blablador",
      baseURL: BASE_URL,
      apiKey: "offline-token",
    }).model(info.modelID);
    const request = new LLMRequest({
      model,
      system: [],
      tools: [],
      messages: [
        Message.user("Check both."),
        Message.assistant(ids.map((id) => ({
          type: "tool-call", id, name: "bash", input: { command: "pwd" },
        }))),
        ...ids.map((id) => Message.tool({ id, name: "bash", result: "ok" })),
        Message.user("Continue."),
      ],
      http: { body: info.body },
    });
    const body = await Effect.runPromise(OpenAIChat.protocol.body.from(request));
    const prepared = await Effect.runPromise(model.route.prepareTransport(body, request));
    const wire = JSON.parse(new TextDecoder().decode(prepared.request.body.body));

    assert.equal(wire.model, id);
    assert.deepEqual(wire.messages[1].tool_calls.map((call) => call.id), ids);
    assert.deepEqual(wire.messages.filter((message) => message.role === "tool").map((message) => message.tool_call_id), ids);
    assert.deepEqual(wire.messages.map((message) => message.role), ["user", "assistant", "tool", "tool", "user"]);
  }

  const context = h.hooks.find((hook) => hook.name === "context").callback;
  const reasoning = {
    model: { id: "alias-blablador-large", providerID: "blablador" },
    options: { reasoningEffort: "high" },
  };
  context(reasoning);
  assert.deepEqual(reasoning.options, { reasoningEffort: "high" });

  const countTool = h.tools.find((tool) => tool.name === "count_tokens");
  await countTool.execute(
    { text: "hello" },
    { sessionID: "s1", signal: new AbortController().signal },
  );
  assert.equal(tokenizeBody.model, "alias-mistral-large");
});

test("uses the live catalog when discovery succeeds", async (t) => {
  const h = harness({ token: "live-token" });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });

  let seen;
  globalThis.fetch = async (url, init) => {
    seen = { url: String(url), init };
    return new Response(
      JSON.stringify({
        data: [
          { id: "alias-code" },
          { id: "alias-fast", max_model_len: 32_768 },
          { id: "alias-huge" },
          { id: "alias-new", root: "Qwen/Qwen3.8-27B-FP8", max_model_len: 65_536 },
          { id: "Swift-Qwen3.8-27b" },
          { id: "embed-hidden" },
        ],
      }),
      { status: 200 },
    );
  };

  await plugin.setup(h.ctx);

  assert.equal(seen.url, `${BASE_URL}/models`);
  assert.equal(seen.init.headers.authorization, "Bearer live-token");

  const record = h.providers.get("blablador");
  assert.equal(record.models.size, 5);
  assert.equal(record.models.get("alias-code").limit.context, 262_144);
  assert.equal(record.models.get("alias-fast").limit.context, 32_768);
  assert.equal(record.models.get("alias-huge").limit.context, 1_048_576);
  assert.equal(
    record.models.get("alias-new").name,
    "Qwen/Qwen3.8-27B-FP8 (alias-new)",
  );
});

test("a stored /connect key wins over the env var and is trimmed", async (t) => {
  const h = harness({
    token: "env-token",
    connection: { type: "key", integrationID: "blablador" },
    credential: { type: "key", key: "  stored-token\n" },
  });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });

  let authorization;
  globalThis.fetch = async (_url, init) => {
    authorization = init.headers.authorization;
    return new Response(healthyPayload(Array.from({ length: MIN_CATALOG }, (_, i) => `alias-live-${i}`)), {
      status: 200,
    });
  };

  await plugin.setup(h.ctx);

  // A pasted key with whitespace must not go to the wire as-is: the gateway 401s on it.
  assert.equal(authorization, "Bearer stored-token");
});

test("falls back to the bundled catalog when discovery fails", async (t) => {
  const h = harness({ token: "bad-token" });
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const warnings = [];
  t.after(() => {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    h.restore();
  });

  globalThis.fetch = async () => {
    throw new Error("network down");
  };
  console.warn = (...args) => warnings.push(args.join(" "));

  await plugin.setup(h.ctx);

  assert.equal(h.providers.get("blablador").models.size, FALLBACK_MODELS.length);
  assert.match(warnings[0], /network down/);
  // The token never appears in a warning: a leaked secret in logs cannot be unsent.
  assert.equal(warnings.join(" ").includes("bad-token"), false);
});

test("the ten-minute tick republishes only when an alias moved", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const h = harness({ token: "live-token" });
  const originalFetch = globalThis.fetch;
  let fetches = 0;
  let data = [
    { id: "alias-code" },
    { id: "alias-fast" },
    { id: "alias-huge" },
    { id: "alias-fish" },
    { id: "alias-goat" },
  ];
  globalThis.fetch = async () => {
    fetches += 1;
    return new Response(JSON.stringify({ data }), { status: 200 });
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });

  const cleanup = await plugin.setup(h.ctx);
  assert.equal(h.reloads(), 0, "startup publishes through the transform, not a reload");

  // JSC adds an alias while the TUI stays open: the tick is the only thing that notices.
  data = [...data, { id: "alias-mistral-large", root: "mistralai/Mistral-4-Large" }];
  t.mock.timers.tick(REFRESH_TTL_MS);
  await until(
    () => h.providers.get("blablador").models.has("alias-mistral-large"),
    "the tick republished the new alias",
  );
  assert.equal(h.reloads(), 1);
  assert.equal(
    h.providers.get("blablador").models.get("alias-mistral-large").name,
    "mistralai/Mistral-4-Large (alias-mistral-large)",
  );

  // An unchanged answer must not churn the provider every ten minutes.
  const before = fetches;
  t.mock.timers.tick(REFRESH_TTL_MS);
  await until(() => fetches > before, "the tick fetched again");
  assert.equal(h.reloads(), 1);

  // Teardown stops the timer, or a disposed plugin keeps querying the gateway.
  await cleanup();
  const afterCleanup = fetches;
  t.mock.timers.tick(REFRESH_TTL_MS);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetches, afterCleanup);
});

test("trims the Authorization header on inference requests", async (t) => {
  const h = harness();
  t.after(h.restore);
  await plugin.setup(h.ctx);

  const httpHook = h.hooks.find((hook) => hook.name === "http.request").callback;

  const padded = { request: { headers: new Headers({ authorization: "Bearer   secret-padded  " }) } };
  httpHook(padded);
  assert.equal(padded.request.headers.get("authorization"), "Bearer secret-padded");

  const clean = { request: { headers: new Headers({ authorization: "Bearer clean" }) } };
  httpHook(clean);
  assert.equal(clean.request.headers.get("authorization"), "Bearer clean");

  const foreign = { request: { headers: new Headers({ authorization: "Token abc" }) } };
  httpHook(foreign);
  assert.equal(foreign.request.headers.get("authorization"), "Token abc");
});

test("credential switch re-discovers and reloads the provider", async (t) => {
  const h = harness({
    connection: { type: "key", integrationID: "blablador" },
    credential: { type: "key", key: "first-key" },
  });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });

  globalThis.fetch = async (_url, init) => {
    if (init.headers.authorization === "Bearer second-key") {
      return new Response(
        healthyPayload(["alias-code", "alias-fast", "alias-huge", "alias-just-appeared", "Swift-Qwen3.8-27b"]),
        { status: 200 },
      );
    }
    return new Response(healthyPayload(Array.from({ length: MIN_CATALOG }, (_, i) => `alias-live-${i}`)), {
      status: 200,
    });
  };

  await plugin.setup(h.ctx);
  assert.equal(h.providers.get("blablador").models.has("alias-just-appeared"), false);

  // Another integration's credential switch must not trigger a blablador reload.
  h.ctx.event.publish({ type: "credential.switched", data: { integrationID: "other" } });
  h.state.credential = { type: "key", key: "second-key" };
  h.ctx.event.publish({ type: "credential.switched", data: { integrationID: "blablador" } });

  await until(() => h.reloads() > 0, "the watcher reloaded the provider");
  const record = h.providers.get("blablador");
  assert.equal(record.models.has("alias-just-appeared"), true, "the new catalog is published");
});

test("registers the Blablador websearch provider as the default", async (t) => {
  const h = harness();
  t.after(h.restore);
  await plugin.setup(h.ctx);
  assert.equal(h.websearchProviders.length, 1);
  assert.equal(h.websearchProviders[0].id, "blablador");
  assert.equal(typeof h.websearchProviders[0].execute, "function");
  // Set as the default so OpenCode's built-in websearch tool routes here without user config.
  assert.equal(h.websearchDefault(), "blablador");
});

test("keeps a websearch default the user already configured", async (t) => {
  for (const preset of ["google", false]) {
    const h = harness({ websearchDefault: preset });
    t.after(h.restore);
    await plugin.setup(h.ctx);
    assert.equal(h.websearchDefault(), preset);
  }
});

test("registers the count_tokens tool and counts via /tokenize", async (t) => {
  const h = harness({ token: "tok" });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });

  let seen;
  globalThis.fetch = async (url) => {
    // /models (discovery) and /tokenize (the tool) both hit the gateway; answer both.
    if (String(url).endsWith("/tokenize")) {
      seen = { url: String(url) };
      return new Response(JSON.stringify({ count: 5, max_model_len: 131072 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(healthyPayload(Array.from({ length: MIN_CATALOG }, (_, i) => `alias-live-${i}`)), {
      status: 200,
    });
  };

  await plugin.setup(h.ctx);

  const countTool = h.tools.find((tool) => tool.name === "count_tokens");
  assert.ok(countTool, "count_tokens tool registered");
  assert.equal(typeof countTool.execute, "function");

  const result = await countTool.execute(
    { text: "hello world", model: "alias-fast" },
    { sessionID: "s1", signal: new AbortController().signal },
  );
  assert.equal(seen.url, `${BASE_URL.replace(/\/v1$/, "")}/tokenize`);
  assert.match(result.content, /5 tokens/);
  // No output schema is declared, so the result must not carry output (the runtime rejects it).
  assert.equal(result.output, undefined);
  assert.equal(result.metadata.fits, true);

  // A user reserve replaces the outputCap headroom: 5 + 120000 fits 131072, but add-on semantics
  // (5 + 120000 + outputCap(131072)) would not — proves replace, not add.
  const replaced = await countTool.execute(
    { text: "hello world", model: "alias-fast", reserve: 120000 },
    { sessionID: "s1", signal: new AbortController().signal },
  );
  assert.equal(replaced.metadata.fits, true);
  // And a tight reserve fails where the default headroom passes.
  const tight = await countTool.execute(
    { text: "hello world", model: "alias-fast", reserve: 131068 },
    { sessionID: "s1", signal: new AbortController().signal },
  );
  assert.equal(tight.metadata.fits, false);
});

test("registers the rerank tool and ranks via /rerank", async (t) => {
  const h = harness({ token: "tok" });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });

  let seen;
  globalThis.fetch = async (url, init) => {
    // /models (discovery) and /rerank (the tool) both hit the gateway; answer both.
    if (String(url).endsWith("/rerank")) {
      seen = { url: String(url), auth: init.headers.authorization, body: JSON.parse(init.body) };
      return new Response(
        JSON.stringify({ results: [{ index: 1, relevance_score: 0.94 }, { index: 0, relevance_score: 0.01 }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(healthyPayload(Array.from({ length: MIN_CATALOG }, (_, i) => `alias-live-${i}`)), {
      status: 200,
    });
  };

  await plugin.setup(h.ctx);

  const tool = h.tools.find((t) => t.name === "rerank");
  assert.ok(tool, "rerank tool registered");
  assert.equal(typeof tool.execute, "function");

  const result = await tool.execute(
    { query: "glue for cork", documents: ["alpha", "beta"] },
    { sessionID: "s1", signal: new AbortController().signal },
  );
  assert.equal(seen.url, `${BASE_URL}/rerank`);
  assert.equal(seen.auth, "Bearer tok");
  assert.deepEqual(seen.body, {
    model: "alias-qwen3-4b-reranker", // the core default, on the wire
    query: "glue for cork",
    documents: ["alpha", "beta"],
  });
  // The content is re-ordered: the 0.94 document ("beta") prints before the 0.01 one ("alpha").
  assert.ok(result.content.indexOf("beta") < result.content.indexOf("alpha"));
  assert.match(result.content, /0\.94/);
  // No output schema is declared, so the result must not carry output (the runtime rejects it).
  assert.equal(result.output, undefined);
  assert.deepEqual(result.metadata, {
    model: "alias-qwen3-4b-reranker",
    results: [{ index: 1, score: 0.94 }, { index: 0, score: 0.01 }],
  });
});

test("websearch leaves out a publish date SearXNG did not report", async (t) => {
  const h = harness({ token: "tok" });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });

  globalThis.fetch = async (url) => {
    if (String(url).startsWith("https://search.blablador.fz-juelich.de/search")) {
      return new Response(JSON.stringify({ results: [{ title: "t", url: "https://example.com", content: "c" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(healthyPayload(Array.from({ length: MIN_CATALOG }, (_, i) => `alias-live-${i}`)), {
      status: 200,
    });
  };

  await plugin.setup(h.ctx);
  const provider = h.websearchProviders.find((entry) => entry.id === "blablador");
  const results = await provider.execute({ query: "q" }, { signal: new AbortController().signal });
  // OpenCode's Result schema rejects a present `published: undefined`; the key must be absent.
  assert.deepEqual(results[0], { url: "https://example.com", title: "t", content: "c", time: {} });
});
