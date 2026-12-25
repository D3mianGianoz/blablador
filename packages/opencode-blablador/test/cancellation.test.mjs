// Effect plugin seam: cancelling an OpenCode /connect attempt interrupts the approval poll.
// The Promise plugin API gives authorize/callback no cancellation signal; the Effect API's
// scoped/interruptible Effect does.
import assert from "node:assert/strict";
import test from "node:test";
import { Effect, Exit, Fiber, Scope, Stream } from "effect";
import plugin from "../dist/index.js";

function makeCtx() {
  const integrations = new Map();
  const methods = [];
  const providers = [];
  const tools = [];
  const websearch = [];
  let websearchDefault;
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
      list: (id) => methods.filter((entry) => entry.integrationID === id).map((entry) => entry.method),
      update: (registration) => methods.push(registration),
      remove: () => {},
    },
  };
  const providerEditor = {
    list: () => providers,
    get: () => undefined,
    add: (record) => providers.push(record),
    update: () => {},
    remove: () => {},
    models: { set: () => {}, update: () => {}, remove: () => {} },
  };
  const ctx = {
    integration: {
      transform: (callback) =>
        Effect.sync(() => {
          callback(integrationEditor);
          return { dispose: Effect.void };
        }),
      connection: {
        active: () => Effect.succeed(undefined),
        resolve: () => Effect.succeed(undefined),
      },
    },
    provider: {
      transform: (callback) =>
        Effect.sync(() => {
          callback(providerEditor);
          return { dispose: Effect.void };
        }),
      reload: () => Effect.void,
    },
    websearch: {
      transform: (callback) =>
        Effect.sync(() => {
          callback({
            add: (definition) => websearch.push(definition),
            default: {
              get: () => websearchDefault,
              set: (value) => {
                websearchDefault = value;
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
    session: {
      hook: () => Effect.succeed({ dispose: Effect.void }),
      get: () => Effect.succeed(undefined),
    },
    permission: { assert: () => Effect.void },
    event: { subscribe: () => Stream.empty },
  };
  return { ctx, methods, providers, tools, websearch };
}

async function setupPlugin(ctx) {
  const scope = await Effect.runPromise(Scope.make());
  const exit = await Effect.runPromiseExit(
    plugin.effect(ctx).pipe(Effect.provideService(Scope.Scope, scope)),
  );
  assert.equal(exit._tag, "Success", `plugin effect failed: ${String(exit.cause)}`);
  return () => Effect.runPromise(Scope.close(scope, Exit.void));
}

async function waitFor(predicate, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("cancelling an oauth approval stops the poll loop", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const h = makeCtx();
  const cleanup = await setupPlugin(h.ctx);
  t.after(cleanup);

  const approval = h.methods.find((entry) => entry.method.type === "oauth");
  assert.ok(approval?.authorize, "effect plugin registers the approval oauth method");

  let polls = 0;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/api/v1/key-requests")) {
      return new Response(
        JSON.stringify({
          request_id: "r-cancel",
          user_code: "WDJB-MJHT",
          approve_url: "https://token.example/approve",
          expires_in: 60,
          interval: 1,
        }),
        { status: 201 },
      );
    }
    polls += 1;
    return new Response('{"status":"pending"}', { status: 200 });
  };

  const auth = await Effect.runPromise(approval.authorize({}));
  assert.equal(auth.mode, "auto");
  const fiber = Effect.runFork(auth.callback);
  await waitFor(() => polls === 1, 2_500);
  await Effect.runPromise(Fiber.interrupt(fiber));
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  assert.equal(polls, 1, "interrupted callback must not poll again");
});
