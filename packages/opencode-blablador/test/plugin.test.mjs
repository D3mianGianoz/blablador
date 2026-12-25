import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { afterEach } from "node:test";
import { Effect, Exit, Fiber, Queue, Scope, Stream } from "effect";
import { ai, Message } from "@opencode/ai";
import { OpenAICompatible } from "@opencode/ai/providers/openai-compatible";
import plugin, { MISTRAL_HISTORY_REWRITE, REFRESH_TTL_MS } from "../dist/index.js";
import { BASE_URL, FALLBACK_MODELS, MAX_OUTPUT, MIN_CATALOG } from "../dist/catalog.js";

const TOKEN_ENV = "BLABLADOR_API_TOKEN";

// Minimal stand-in for ctx.event: the plugin subscribes to watch for credential switches, and
// publish() lets a test deliver events. subscribe() returns the Effect Stream the Effect API expects.
function eventBus() {
  const queue = Effect.runSync(Queue.unbounded());
  return {
    publish(event) {
      Queue.offerUnsafe(queue, event);
    },
    subscribe() {
      return Stream.fromQueue(queue);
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
  const permissions = [];

  const ctx = {
    permission: {
      assert: (input) =>
        Effect.sync(() => {
          permissions.push(input);
        }),
    },
    integration: {
      transform: (callback) =>
        Effect.sync(() => {
          callback(integrationEditor);
          return { dispose: Effect.void };
        }),
      connection: {
        active: () => Effect.succeed(state.connection),
        resolve: () => Effect.succeed(state.credential),
      },
    },
    provider: {
      transform: (callback) =>
        Effect.sync(() => {
          providerTransforms.push(callback);
          callback(providerEditor);
          return { dispose: Effect.void };
        }),
      reload: () =>
        Effect.sync(() => {
          reloads += 1;
          for (const callback of providerTransforms) callback(providerEditor);
        }),
    },
    session: {
      hook: (name, callback, hookOptions) =>
        Effect.gen(function* () {
          hooks.push({ name, callback, options: hookOptions });
          const registration = { dispose: async () => {} };
          yield* Effect.addFinalizer(() => Effect.sync(() => disposals.push(registration)));
          return { dispose: Effect.void };
        }),
      get: () => Effect.succeed(state.session),
    },
    websearch: {
      transform: (callback) =>
        Effect.sync(() => {
          callback({
            add: (definition) => websearchProviders.push(definition),
            default: {
              get: () => websearchDefault,
              set: (selection) => {
                websearchDefault = selection;
              },
            },
          });
          return { dispose: Effect.void };
        }),
      reload: () => Effect.void,
    },
    tool: {
      transform: (callback) =>
        Effect.sync(() => {
          callback({ add: (tool) => tools.push(tool) });
          return { dispose: Effect.void };
        }),
      reload: () => Effect.void,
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
    permissions,
    reloads: () => reloads,
    restore: () => {
      if (previousToken === undefined) delete process.env[TOKEN_ENV];
      else process.env[TOKEN_ENV] = previousToken;
    },
  };
}

function exec(definition, input, context) {
  return Effect.runPromise(definition.execute(input, context));
}

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function setup(h) {
  const scope = await Effect.runPromise(Scope.make());
  const exit = await Effect.runPromiseExit(
    plugin.effect(h.ctx).pipe(Effect.provideService(Scope.Scope, scope)),
  );
  assert.equal(exit._tag, "Success", `plugin effect failed: ${String(exit.cause)}`);
  let closed = false;
  const cleanup = async () => {
    if (closed) return;
    closed = true;
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
  cleanups.push(cleanup);
  return cleanup;
}

test("registers the integration, provider, models, and hooks", async (t) => {
  const h = harness();
  t.after(h.restore);

  const cleanup = await setup(h);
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
  assert.equal(record.models.get("alias-eve").variants.length, 7, "EVE takes every word since the repoint");

  const qwenHigh = record.models
    .get("alias-code")
    .variants.find((variant) => variant.id === "high");
  assert.equal(qwenHigh.settings.reasoningEffort, "high");
  // Every family offers all seven levels since the 2026-12-22 unification, gpt-oss included.
  assert.equal(record.models.get("alias-fast").variants.length, 7);

  assert.deepEqual(
    h.hooks.map((hook) => hook.name),
    ["context", "compaction", "generate", "title", "http.request"],
  );
  for (const hook of h.hooks) assert.equal(hook.options.providerID, "blablador");

  await cleanup();
  assert.equal(h.disposals.length, 5);
});

test("registers the browser approval method and stores the approved key as an oauth credential", async (t) => {
  const h = harness({ token: undefined });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });

  let polls = 0;
  let startBody;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/api/v1/key-requests")) {
      startBody = JSON.parse(init.body);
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
    if (String(url).endsWith("/v1/models")) {
      return new Response(healthyPayload(Array.from({ length: MIN_CATALOG }, (_, i) => `alias-live-${i}`)), {
        status: 200,
      });
    }
    polls += 1;
    return new Response(
      JSON.stringify({
        status: "approved",
        token: "structured-token",
        name: "test",
        expires_at: "2027-12-01T00:00:00+00:00",
      }),
      { status: 200 },
    );
  };

  await setup(h);
  const approval = h.methods.find((entry) => entry.method.type === "oauth");
  assert.ok(approval, "approval oauth method registered");
  assert.equal(approval.method.id, "approval");
  assert.equal(approval.method.label, "Approve in browser");

  const auth = await Effect.runPromise(approval.authorize({}));
  assert.equal(auth.mode, "auto");
  assert.equal(auth.url, "https://token.example/approve");
  assert.match(auth.instructions, /WDJB-MJHT/);
  assert.ok(auth.expiresAt >= Date.now() + 59_000);
  assert.match(startBody.name, /^OpenCode on /);
  assert.equal(startBody.days, 365);
  const credential = await Effect.runPromise(auth.callback);
  assert.equal(polls, 1);
  assert.deepEqual(credential, {
    type: "oauth",
    methodID: "approval",
    access: "structured-token",
    refresh: "",
    expires: Date.parse("2027-12-01T00:00:00+00:00"),
  });
});

test("falls back to the prefilled form when the handoff cannot start", async (t) => {
  const h = harness({ token: undefined });
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  const warnings = [];
  t.after(() => {
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
    h.restore();
  });
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/api/v1/key-requests")) return new Response("Method Not Allowed", { status: 405 });
    return new Response("gateway down", { status: 500 });
  };
  console.warn = (...args) => warnings.push(args.join(" "));
  await setup(h);
  const approval = h.methods.find((entry) => entry.method.type === "oauth");
  const auth = await Effect.runPromise(approval.authorize({}));
  assert.equal(auth.mode, "code");
  const prefilled = new URL(auth.url);
  assert.equal(prefilled.pathname, "/tokens/new");
  assert.match(prefilled.searchParams.get("name"), /^OpenCode on /);
  assert.equal(prefilled.searchParams.get("days"), "365");
  assert.equal(typeof auth.callback, "function");
  const credential = await Effect.runPromise(auth.callback("  pasted-key \n"));
  assert.equal(credential.access, "pasted-key");
  assert.equal(credential.type, "oauth");
  assert.equal(credential.refresh, "");
  assert.match(warnings.join(" "), /could not confirm the new API key/);
  assert.equal(warnings.join(" ").includes("pasted-key"), false, "the key never leaks into warnings");
  await assert.rejects(Effect.runPromise(auth.callback("   ")), /No API key given/);
});

test("the handoff applies the 15s per-request timeout", async (t) => {
  const h = harness({ token: undefined });
  const originalFetch = globalThis.fetch;
  const originalTimeout = AbortSignal.timeout;
  const timeouts = [];
  let sawAborted = false;
  const expired = AbortSignal.abort(new Error("timeout"));
  t.after(() => {
    globalThis.fetch = originalFetch;
    AbortSignal.timeout = originalTimeout;
    h.restore();
  });
  AbortSignal.timeout = (ms) => {
    timeouts.push(ms);
    return expired;
  };
  globalThis.fetch = async (_url, init) => {
    sawAborted = init.signal?.aborted === true;
    throw new Error("aborted");
  };
  await setup(h);
  const approval = h.methods.find((entry) => entry.method.type === "oauth");
  const auth = await Effect.runPromise(approval.authorize({}));
  assert.equal(auth.mode, "code");
  assert.ok(timeouts.includes(15_000), `expected 15000ms timeout, got ${timeouts.join(",")}`);
  assert.equal(sawAborted, true, "the fetch signal carries the timeout");
});

test("the poll request also carries the 15s per-request timeout", async (t) => {
  const h = harness({ token: undefined });
  const originalFetch = globalThis.fetch;
  const originalTimeout = AbortSignal.timeout;
  const timeouts = [];
  let timeoutCalls = 0;
  let pollStarted = false;
  let pollSawAborted = false;
  t.after(() => {
    globalThis.fetch = originalFetch;
    AbortSignal.timeout = originalTimeout;
    h.restore();
  });
  AbortSignal.timeout = (ms) => {
    timeouts.push(ms);
    timeoutCalls += 1;
    if (timeoutCalls === 1) return new AbortController().signal;
    return AbortSignal.abort(new Error("timeout"));
  };
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/api/v1/key-requests")) {
      return new Response(
        JSON.stringify({
          request_id: "r-poll-timeout",
          user_code: "WDJB-MJHT",
          approve_url: "https://token.example/approve",
          expires_in: 60,
          interval: 1,
        }),
        { status: 201 },
      );
    }
    pollStarted = true;
    pollSawAborted = init.signal?.aborted === true;
    throw new Error("poll timeout");
  };
  await setup(h);
  const approval = h.methods.find((entry) => entry.method.type === "oauth");
  const auth = await Effect.runPromise(approval.authorize({}));
  assert.equal(auth.mode, "auto");
  const fiber = Effect.runFork(auth.callback);
  await new Promise((resolve) => setTimeout(resolve, 1_150));
  await Effect.runPromise(Fiber.interrupt(fiber));
  assert.equal(pollStarted, true, "the poll ran");
  assert.equal(pollSawAborted, true, "the poll signal carries the timeout");
  assert.equal(timeouts.filter((ms) => ms === 15_000).length >= 2, true);
});

test("a denied approval fails the oauth callback instead of polling again", async (t) => {
  const h = harness({ token: undefined });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });
  let polls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/api/v1/key-requests")) {
      return new Response(
        JSON.stringify({
          request_id: "r-denied",
          user_code: "WDJB-MJHT",
          approve_url: "https://token.example/approve",
          expires_in: 60,
          interval: 1,
        }),
        { status: 201 },
      );
    }
    polls += 1;
    return new Response('{"status":"denied"}', { status: 200 });
  };
  await setup(h);
  const approval = h.methods.find((entry) => entry.method.type === "oauth");
  const auth = await Effect.runPromise(approval.authorize({}));
  assert.equal(auth.mode, "auto");
  await assert.rejects(Effect.runPromise(auth.callback), /denied in the browser/);
  assert.equal(polls, 1, "stops after the final answer");
});

test("catalog discovery resolves an oauth access token like a key", async (t) => {
  const h = harness({
    connection: { type: "oauth", integrationID: "blablador" },
    credential: { type: "oauth", access: "  oauth-access-token  ", methodID: "approval", refresh: "", expires: Date.now() + 1000 },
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
  await setup(h);
  assert.equal(authorization, "Bearer oauth-access-token");
});

test("maps explicit reasoning options and strips them for non-reasoning models", async (t) => {
  const h = harness();
  t.after(h.restore);
  await setup(h);

  const context = h.hooks.find((hook) => hook.name === "context").callback;
  const request = (id, options) => ({ model: { id, providerID: "blablador" }, system: [], options });

  const qwen = request("alias-code", { maxTokens: 256, reasoningEffort: "high" });
  Effect.runSync(context(qwen));
  assert.deepEqual(qwen.options, { maxTokens: 256, reasoningEffort: "high" });

  // Every level is offered since the 2026-12-22 unification: oss's xhigh goes through as itself.
  const oss = request("alias-fast", { reasoning_effort: "xhigh" });
  Effect.runSync(context(oss));
  assert.deepEqual(oss.options, { reasoningEffort: "xhigh" });

  // qwen's max goes through as itself too; the clamp only fires for unknown words now.
  const qwenMax = request("alias-large", { reasoning_effort: "max" });
  Effect.runSync(context(qwenMax));
  assert.deepEqual(qwenMax.options, { reasoningEffort: "max" });

  // alias-code is permissive since the 2026-12-18 repoint, so max goes through as itself.
  const codeMax = request("alias-code", { reasoning_effort: "max" });
  Effect.runSync(context(codeMax));
  assert.deepEqual(codeMax.options, { reasoningEffort: "max" });

  // A family with no reasoning: the 20 - EVE endpoint rejects every effort word, so the field is
  // stripped instead of mapped.
  const anyEve = request("20 - EVE-Instruct - Expert Earth Observation and Earth Science (ES) domains", {
    maxTokens: 8,
    reasoningEffort: "high",
    reasoning_effort: "high",
  });
  Effect.runSync(context(anyEve));
  assert.deepEqual(anyEve.options, { maxTokens: 8 });

  // An unknown level clamps from the weakest end, mirroring pi's clamp.
  const unknown = request("alias-code", { reasoningEffort: "turbo" });
  Effect.runSync(context(unknown));
  assert.deepEqual(unknown.options, { reasoningEffort: "none" });

  const untouched = request("alias-code", {});
  Effect.runSync(context(untouched));
  assert.deepEqual(untouched.options, {});
});

test("keeps the gpt-oss Harmony recipient prefixed", async (t) => {
  const h = harness();
  t.after(h.restore);
  await setup(h);

  const context = h.hooks.find((hook) => hook.name === "context").callback;
  const request = (id) => ({ model: { id, providerID: "blablador" }, system: [], options: {} });

  // A gateway that requires the `functions.` prefix drops a bare Harmony recipient, so gpt-oss
  // gets one line that keeps the prefix.
  const oss = request("alias-fast");
  Effect.runSync(context(oss));
  assert.equal(oss.system.length, 1);
  assert.match(oss.system[0].text, /functions\.<tool_name>/);

  Effect.runSync(context(oss));
  assert.equal(oss.system.length, 1, "the hint is added once, not per hook run");

  // Other families do not speak Harmony; the server prompt stays untouched.
  const qwen = request("alias-code");
  Effect.runSync(context(qwen));
  assert.deepEqual(qwen.system, []);
});

test("Mistral history rewrite is bypassed for every alias it would truncate", async (t) => {
  const h = harness({
    token: "offline-token",
    session: { model: { providerID: "blablador", id: "alias-blablador-large" } },
  });
  const originalFetch = globalThis.fetch;
  let tokenizeBody;
  let wire;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
  });
  const mistralIds = ["alias-mistral-large", "alias-mistral5-flash", "alias-mistral5-nano"];
  const modelIds = ["alias-mistral-large", "alias-mistral5-flash", "alias-mistral5-nano", "alias-code"];
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/tokenize")) {
      tokenizeBody = JSON.parse(init.body);
      return Response.json({ count: 5, max_model_len: 262144 });
    }
    if (String(url).endsWith("/chat/completions")) {
      // The real transport applies the model's body override here, so this is the wire the gateway
      // sees; the canned chunk is the minimum the OpenAI stream parser accepts.
      wire = JSON.parse(init.body);
      return new Response(
        'data: {"id":"1","object":"chat.completion.chunk","created":0,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    }
    return Response.json({
      data: [...FALLBACK_MODELS, ...mistralIds.map((id) => ({ id }))],
    });
  };
  t.after(await setup(h));

  const toolIds = ["call_shared_prefix_first", "call_shared_prefix_second"];
  for (const id of modelIds) {
    const info = h.providers.get("blablador").models.get(id);
    if (MISTRAL_HISTORY_REWRITE.test(id)) {
      assert.notEqual(info.modelID, id);
      assert.doesNotMatch(info.modelID, MISTRAL_HISTORY_REWRITE);
      assert.deepEqual(info.body, { model: id });
    } else {
      assert.equal(info.modelID, id);
      assert.equal(info.body, undefined);
    }
    const model = OpenAICompatible.model(info.modelID, {
      provider: "blablador",
      baseURL: BASE_URL,
      apiKey: "offline-token",
      body: info.body,
    });
    await ai.text({
      model,
      messages: [
        Message.user("Check both."),
        Message.assistant(toolIds.map((toolId) => ({
          type: "tool-call", id: toolId, name: "bash", input: { command: "pwd" },
        }))),
        ...toolIds.map((toolId) => Message.tool({ id: toolId, name: "bash", result: "ok" })),
        Message.user("Continue."),
      ],
    });

    assert.equal(wire.model, id);
    assert.deepEqual(wire.messages[1].tool_calls.map((call) => call.id), toolIds);
    assert.deepEqual(
      wire.messages.filter((message) => message.role === "tool").map((message) => message.tool_call_id),
      toolIds,
    );
    assert.deepEqual(wire.messages.map((message) => message.role), ["user", "assistant", "tool", "tool", "user"]);
  }

  const models = h.providers.get("blablador").models;
  assert.equal(models.get("alias-mistral-large").modelID, "alias-blablador-large");
  assert.equal(models.get("alias-mistral5-flash").modelID, "alias-blablador-5-flash");
  assert.equal(models.get("alias-mistral5-nano").modelID, "alias-blablador-5-nano");

  // The uniform EFFORT map makes any clamp an identity, so the reverse map is proven via count_tokens.
  const countTool = h.tools.find((tool) => tool.name === "count_tokens");
  for (const [neutralId, gatewayId] of [
    ["alias-blablador-large", "alias-mistral-large"],
    ["alias-blablador-5-flash", "alias-mistral5-flash"],
  ]) {
    h.state.session = { model: { providerID: "blablador", id: neutralId } };
    await exec(countTool, 
      { text: "hello" },
      { sessionID: "s1", signal: new AbortController().signal },
    );
    assert.equal(tokenizeBody.model, gatewayId);
  }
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
          { id: "alias-eve" },
          { id: "deepseek-v4.1-flash-at-hzdr" },
          { id: "embed-hidden" },
        ],
      }),
      { status: 200 },
    );
  };

  await setup(h);

  assert.equal(seen.url, `${BASE_URL}/models`);
  assert.equal(seen.init.headers.authorization, "Bearer live-token");

  const record = h.providers.get("blablador");
  assert.equal(record.models.size, 5);
  assert.equal(record.models.get("alias-code").limit.context, 262_144);
  assert.equal(record.models.get("alias-fast").limit.context, 32_768);
  assert.equal(record.models.get("alias-huge").limit.context, 1_048_576);
  assert.equal(
    record.models.get("alias-eve").name,
    "eve-esa/EVE-Instruct (alias-eve)",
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

  await setup(h);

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

  await setup(h);

  assert.equal(h.providers.get("blablador").models.size, FALLBACK_MODELS.length);
  assert.match(warnings[0], /network down/);
  // The token never appears in a warning: a leaked secret in logs cannot be unsent.
  assert.equal(warnings.join(" ").includes("bad-token"), false);
});

test("the ten-minute tick republishes only when an alias moved", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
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

  const cleanup = await setup(h);
  await new Promise((resolve) => setImmediate(resolve));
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
  await setup(h);

  const httpHook = h.hooks.find((hook) => hook.name === "http.request").callback;

  const padded = { request: { headers: new Headers({ authorization: "Bearer   secret-padded  " }) } };
  Effect.runSync(httpHook(padded));
  assert.equal(padded.request.headers.get("authorization"), "Bearer secret-padded");

  const clean = { request: { headers: new Headers({ authorization: "Bearer clean" }) } };
  Effect.runSync(httpHook(clean));
  assert.equal(clean.request.headers.get("authorization"), "Bearer clean");

  const foreign = { request: { headers: new Headers({ authorization: "Token abc" }) } };
  Effect.runSync(httpHook(foreign));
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
        healthyPayload(["alias-code", "alias-fast", "alias-huge", "alias-just-appeared", "deepseek-v4.1-flash-at-hzdr"]),
        { status: 200 },
      );
    }
    return new Response(healthyPayload(Array.from({ length: MIN_CATALOG }, (_, i) => `alias-live-${i}`)), {
      status: 200,
    });
  };

  await setup(h);
  assert.equal(h.providers.get("blablador").models.has("alias-just-appeared"), false);

  // Another integration's credential switch must not trigger a blablador reload.
  h.ctx.event.publish({ type: "credential.switched", data: { integrationID: "other" } });
  h.state.credential = { type: "key", key: "second-key" };
  h.ctx.event.publish({ type: "credential.switched", data: { integrationID: "blablador" } });

  await until(() => h.reloads() > 0, "the watcher reloaded the provider");
  const record = h.providers.get("blablador");
  assert.equal(record.models.has("alias-just-appeared"), true, "the new catalog is published");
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

  await setup(h);

  const countTool = h.tools.find((tool) => tool.name === "count_tokens");
  assert.ok(countTool, "count_tokens tool registered");
  assert.equal(typeof countTool.execute, "function");

  const result = await exec(countTool, 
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
  const replaced = await exec(countTool, 
    { text: "hello world", model: "alias-fast", reserve: 120000 },
    { sessionID: "s1", signal: new AbortController().signal },
  );
  assert.equal(replaced.metadata.fits, true);
  // And a tight reserve fails where the default headroom passes.
  const tight = await exec(countTool, 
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

  await setup(h);

  const tool = h.tools.find((t) => t.name === "rerank");
  assert.ok(tool, "rerank tool registered");
  assert.equal(typeof tool.execute, "function");

  const result = await exec(tool, 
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

test("registers the ocr tool, reads a local image, and calls chat completions", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "blablador-ocr-"));
  const png = join(dir, "page.png");
  writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]));
  const h = harness({ token: "tok", session: { location: { directory: dir } } });
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
    h.restore();
    rmSync(dir, { recursive: true, force: true });
  });

  let seen;
  globalThis.fetch = async (url, init) => {
    if (String(url).endsWith("/chat/completions")) {
      seen = { url: String(url), auth: init.headers.authorization, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ choices: [{ message: { content: "HELLO OCR 123" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(healthyPayload(Array.from({ length: MIN_CATALOG }, (_, i) => `alias-live-${i}`)), {
      status: 200,
    });
  };

  await setup(h);

  const tool = h.tools.find((entry) => entry.name === "ocr");
  assert.ok(tool, "ocr tool registered");
  const context = { sessionID: "s1", agent: "a1", signal: new AbortController().signal };
  const result = await exec(tool, { image: "page.png" }, context);
  assert.equal(seen.url, `${BASE_URL}/chat/completions`);
  assert.equal(seen.auth, "Bearer tok");
  assert.equal(seen.body.model, "alias-ocr");
  assert.equal(seen.body.messages[0].content[0].type, "image_url");
  assert.match(seen.body.messages[0].content[0].image_url.url, /^data:image\/png;base64,/);
  assert.equal(result.content, "HELLO OCR 123");
  assert.equal(result.metadata.model, "alias-ocr");
  assert.equal(result.metadata.source, png);
  assert.deepEqual(h.permissions, [{ sessionID: "s1", agent: "a1", action: "read", resources: [png] }]);

  // Data URLs skip the filesystem read and permission assertion.
  const fromUrl = await exec(tool, { image: "data:image/png;base64,AAAA" }, context);
  assert.equal(fromUrl.content, "HELLO OCR 123");
  assert.equal(h.permissions.length, 1);

  // A PDF is rejected before any OCR request.
  writeFileSync(join(dir, "page.pdf"), "%PDF-1.7");
  const pdf = await exec(tool, { image: "page.pdf" }, context);
  assert.match(pdf.content, /unsupported image format/);
});

test("registers the Blablador websearch provider without claiming the default", async (t) => {
  const h = harness();
  t.after(h.restore);
  await setup(h);
  assert.equal(h.websearchProviders.length, 1);
  assert.equal(h.websearchProviders[0].id, "blablador");
  assert.equal(typeof h.websearchProviders[0].execute, "function");
  // One option among others: the default stays untouched so the user opts in via config.
  assert.equal(h.websearchDefault(), undefined);
});

test("keeps a websearch default the user already configured", async (t) => {
  for (const preset of ["google", false]) {
    const h = harness({ websearchDefault: preset });
    t.after(h.restore);
    await setup(h);
    assert.equal(h.websearchDefault(), preset);
  }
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

  await setup(h);
  const provider = h.websearchProviders.find((entry) => entry.id === "blablador");
  const results = await exec(provider, { query: "q" }, { signal: new AbortController().signal });
  // OpenCode's Result schema rejects a present `published: undefined`; the key must be absent.
  assert.deepEqual(results[0], { url: "https://example.com", title: "t", content: "c", time: {} });
});
