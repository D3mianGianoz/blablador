import { readFile, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { resolve } from "node:path";
import { Cause, Effect, Stream } from "effect";
import { Integration, Model, Plugin, Provider, type Credential } from "@opencode/plugin/effect";
import type { SessionHttpRequest, SessionRequest } from "@opencode/plugin/effect/session";
import type { IntegrationOAuthAuthorization } from "@opencode/plugin/effect/integration";
import {
  BASE_URL,
  DEFAULT_OCR_MODEL,
  DEFAULT_RERANK_MODEL,
  EFFORT,
  FALLBACK_MODELS,
  MAX_OCR_IMAGE_BYTES,
  TOKEN_ENV,
  displayName,
  familyOf,
  fetchLiveModels,
  finalMessage,
  imageDataUrl,
  isFinal,
  keyName,
  newTokenUrl,
  nextInterval,
  ocr,
  outputCap,
  pollKeyRequest,
  rerank,
  resolveToken,
  startKeyRequest,
  supportsVision,
  tokenDescription,
  today,
  tokenize,
  variantsFor,
  webSearch,
  type CatalogModel,
  type EffortMap,
  type KeyRequestPoll,
  type KeyRequestStarted,
  type Level,
} from "./catalog.js";

const PACKAGE = "@opencode/ai/providers/openai-compatible";
const PROVIDER_ID = Provider.ID.make("blablador");
const INTEGRATION_ID = Integration.ID.make("blablador");
const APPROVAL_METHOD_ID = Integration.MethodID.make("approval");
const KEY_LIFETIME_DAYS = 365;
const KEY_FETCH_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 10_000;
const MISTRAL_NEUTRAL_ID = "alias-blablador-large";
const MISTRAL_GATEWAY_ID = "alias-mistral-large";
// OpenCode's openai-compatible driver rewrites tool-call IDs to 9 alphanumerics when the model id
// contains one of these brand words, collapsing every `chatcmpl-tool-*` id to `chatcmplt`. A
// neutral SDK id skips the rewrite; the gateway body keeps the real alias.
export const MISTRAL_HISTORY_REWRITE = /mistral|devstral|codestral|pixtral|mixtral/i;
const MISTRAL_NEUTRAL_PREFIX = "alias-blablador-";

// gpt-oss can omit the `functions.` prefix (and occasionally use a `comment` channel) in Harmony
// tool-call headers; a gateway that requires the prefix drops the whole call, so the turn stalls
// with reasoning only. Keep the recipient prefixed. Remove once the gateway accepts bare names
// (vLLM >= 0.22.0, PR #42454).
const HARMONY_TOOL_HINT =
  "When you call a tool, address it as `functions.<tool_name>` and pass JSON arguments.";

function neutralModelId(id: string): string | undefined {
  if (!MISTRAL_HISTORY_REWRITE.test(id)) return undefined;
  // alias-mistral-large still yields alias-blablador-large, the neutral id persisted by older
  // sessions; newer aliases get the same readable form without the brand word that triggers it.
  const stem = id
    .replace(/^alias-/i, "")
    .replace(new RegExp(MISTRAL_HISTORY_REWRITE.source, "gi"), "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return `${MISTRAL_NEUTRAL_PREFIX}${stem}`;
}

const LEVELS: readonly Level[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

function keyCredential(access: string, expiresAt?: string): Credential.OAuth {
  const parsed = expiresAt ? Date.parse(expiresAt) : Number.NaN;
  return {
    type: "oauth",
    methodID: APPROVAL_METHOD_ID,
    access,
    refresh: "",
    expires: Number.isFinite(parsed) ? parsed : Date.now() + KEY_LIFETIME_DAYS * 24 * 60 * 60 * 1000,
  };
}

async function confirmKey(key: string, signal?: AbortSignal): Promise<void> {
  try {
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    await fetchLiveModels(key, signal ? AbortSignal.any([signal, timeout]) : timeout);
  } catch (error) {
    if (signal?.aborted) return;
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`blablador: could not confirm the new API key (${message}); saving it anyway.`);
  }
}

function attempt<A>(run: (signal: AbortSignal) => Promise<A>) {
  return Effect.tryPromise({
    try: (signal) => run(signal),
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  }).pipe(
    Effect.matchEffect({
      onSuccess: (value) => Effect.succeed({ ok: true as const, value }),
      onFailure: (error) => Effect.succeed({ ok: false as const, error }),
    }),
  );
}

function waitForApproval(started: KeyRequestStarted): Effect.Effect<Credential.OAuth, Error> {
  return Effect.gen(function* () {
    let interval = started.interval;
    const deadline = Date.now() + (started.expiresIn + 30) * 1000;
    while (Date.now() < deadline) {
      // Effect.sleep/Effect.tryPromise are interruptible: a cancelled /connect stops the loop
      // (and aborts an in-flight poll fetch) instead of waiting for the deadline.
      yield* Effect.sleep(interval * 1000);
      if (Date.now() > deadline) break;
      const answer = yield* attempt((signal) =>
        pollKeyRequest(started.requestId, { signal }) as Promise<KeyRequestPoll>,
      );
      if (!answer.ok) return yield* Effect.fail(answer.error);
      interval = nextInterval(interval, answer.value);
      if (answer.value.status === "approved") {
        const approved = answer.value;
        yield* Effect.promise((signal) => confirmKey(approved.token, signal));
        return keyCredential(approved.token, approved.expiresAt);
      }
      if (isFinal(answer.value)) {
        return yield* Effect.fail(new Error(finalMessage(answer.value) ?? "The key request ended without a key."));
      }
    }
    return yield* Effect.fail(new Error(finalMessage({ status: "expired" }) ?? "The key request expired before it was approved."));
  });
}

function authorizeKeyRequest(): Effect.Effect<IntegrationOAuthAuthorization, never, never> {
  return Effect.gen(function* () {
    const device = keyName("OpenCode", hostname());
    const started = yield* Effect.promise((signal) =>
      startKeyRequest(device, { days: KEY_LIFETIME_DAYS, signal }),
    );
    if (!started) {
      const url = newTokenUrl(device, tokenDescription(device, today()), KEY_LIFETIME_DAYS);
      return {
        mode: "code" as const,
        url,
        instructions: "Create a token in the browser, then paste the key here.",
        callback: (code: string) =>
          Effect.gen(function* () {
            const trimmed = String(code ?? "").trim();
            if (!trimmed) return yield* Effect.fail(new Error("No API key given."));
            yield* Effect.promise((signal) => confirmKey(trimmed, signal));
            return keyCredential(trimmed);
          }),
      };
    }
    return {
      mode: "auto" as const,
      url: started.approveUrl,
      instructions: `Approve the request in your browser. Check the code: ${started.userCode}`,
      expiresAt: Date.now() + started.expiresIn * 1000,
      callback: waitForApproval(started),
    };
  });
}

// pi clamps a request for a level the backend rejects to the nearest available one; mirror that, or
// a stored variant silently drops to the weakest word.
function clampEffort(rule: EffortMap, requested: string): string {
  const from = Math.max(LEVELS.indexOf(requested as Level), 0);
  for (const level of LEVELS.slice(from)) {
    const word = rule[level];
    if (typeof word === "string") return word;
  }
  for (let i = from - 1; i >= 0; i--) {
    const level = LEVELS[i];
    if (!level) continue;
    const word = rule[level];
    if (typeof word === "string") return word;
  }
  return "low";
}

// Re-discovery TTL. A TUI outlives its startup conditions: the alias set moves, a failed fetch has to
// heal, and a token exported after launch has to start working. Matches pi's REFRESH_TTL_MS.
export const REFRESH_TTL_MS = 10 * 60 * 1000;

/** Order-insensitive identity of a catalog: what a republish would actually change. */
function catalogSignature(models: readonly CatalogModel[]): string {
  return models
    .map((model) => `${model.id}|${model.root ?? ""}|${model.contextWindow}`)
    .sort()
    .join("\n");
}

function modelInfo(
  model: CatalogModel,
  neutralGatewayIds: Map<string, string>,
): Model.Info {
  const base = Model.Info.default(PROVIDER_ID, Model.ID.make(model.id));
  const neutralId = neutralModelId(model.id);
  if (neutralId) neutralGatewayIds.set(neutralId, model.id);
  return {
    ...base,
    ...(neutralId ? {
      modelID: Model.ID.make(neutralId),
      body: { model: model.id },
    } : {}),
    // Root first: the aliases of one deployment (alias-large, alias-qwen3.8-flash-next) sort together.
    name: displayName(model, true),
    capabilities: {
      ...base.capabilities,
      input: supportsVision(model) ? ["text", "image"] : ["text"],
    },
    // outputCap keeps room for the prompt when a live window is smaller than the gateway ceiling.
    limit: { context: model.contextWindow, output: outputCap(model.contextWindow) },
    variants: variantsFor(model).map((variant) => ({
      id: Model.VariantID.make(variant.id),
      settings: { reasoningEffort: variant.reasoningEffort },
    })),
  };
}

export default Plugin.define({
  id: "opencode-blablador",
  effect: (ctx) =>
    Effect.gen(function* () {
      // Auth entry points: /connect stores a key, or the integration reads the env var directly.
      yield* ctx.integration.transform((integrations) => {
        integrations.update(INTEGRATION_ID, (integration) => {
          integration.name = "Blablador";
        });
        integrations.method.update({
          integrationID: INTEGRATION_ID,
          method: { type: "env", names: [TOKEN_ENV] },
        });
        integrations.method.update({
          integrationID: INTEGRATION_ID,
          method: { type: "key", label: "Blablador API token" },
        });
        integrations.method.update({
          integrationID: INTEGRATION_ID,
          method: { id: APPROVAL_METHOD_ID, type: "oauth", label: "Approve in browser" },
          authorize: authorizeKeyRequest,
        });
      });

      // The active catalog. The provider transform reads it on every rebuild, so a refresh plus
      // ctx.provider.reload() republishes models without a restart.
      const catalog: { models: readonly CatalogModel[]; roots: Map<string, string | null> } = {
        models: FALLBACK_MODELS,
        roots: new Map(FALLBACK_MODELS.map((model) => [model.id, model.root])),
      };
      // Keep the old neutral id mapping even when alias-mistral-large is absent from the live catalog,
      // so sessions persisted by the original experiment still resolve their reasoning and tokens.
      const neutralGatewayIds = new Map<string, string>([[MISTRAL_NEUTRAL_ID, MISTRAL_GATEWAY_ID]]);
      const gatewayModelId = (id: string): string => neutralGatewayIds.get(id) ?? id;

      // Discovery must use the same credential the model resolver uses for inference: the active
      // connection first (a stored /connect key wins over the env var), env as the fallback.
      // resolveToken trims: a pasted key with surrounding whitespace is what the gateway 401s on.
      function currentToken(): Effect.Effect<string | undefined> {
        return Effect.gen(function* () {
          const connection = yield* ctx.integration.connection
            .active(INTEGRATION_ID)
            .pipe(Effect.orElseSucceed(() => undefined));
          const credential: Credential.Value | undefined = connection
            ? yield* ctx.integration.connection
                .resolve(connection)
                .pipe(Effect.orElseSucceed(() => undefined))
            : undefined;
          // The handoff stores the Blablador key as an OAuth access token (the device flow is an
          // oauth integration method); core's resolver accepts the key shape both hosts use.
          const forCore =
            credential?.type === "oauth" ? { type: "key", key: credential.access } : credential;
          return resolveToken(
            forCore as { type: string; key?: string } | undefined,
            process.env[TOKEN_ENV],
          );
        });
      }

      let lastError = "";

      function discover(): Effect.Effect<boolean> {
        return Effect.gen(function* () {
          const token = yield* currentToken();
          if (!token) return false;
          const result = yield* Effect.matchEffect(
            Effect.tryPromise({
              try: (signal) =>
                fetchLiveModels(
                  token,
                  AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
                ),
              catch: (error) => (error instanceof Error ? error : new Error(String(error))),
            }),
            {
              onSuccess: (models) => Effect.succeed({ ok: true as const, models }),
              onFailure: (error) => Effect.succeed({ ok: false as const, error }),
            },
          );
          if (result.ok) {
            lastError = "";
            if (catalogSignature(result.models) === catalogSignature(catalog.models)) return false;
            catalog.models = result.models;
            catalog.roots = new Map(result.models.map((model) => [model.id, model.root]));
            return true;
          }
          const message = result.error.message;
          // One line per distinct failure: an offline TUI would otherwise log the same error every tick.
          if (message !== lastError) {
            lastError = message;
            console.warn(
              `blablador: keeping the ${catalog.models.length}-model catalog; ${message}`,
            );
          }
          return false;
        });
      }

      yield* discover();

      yield* ctx.provider.transform((providers) => {
        providers.add({
          info: {
            ...Provider.Info.empty(PROVIDER_ID),
            name: "Blablador",
            activation: "auto",
            package: PACKAGE,
            settings: { baseURL: BASE_URL },
            integrationID: INTEGRATION_ID,
          },
          models: catalog.models.map((model) => modelInfo(model, neutralGatewayIds)),
        });
      });

      // Blablador ships an anonymous SearXNG instance, so web search needs no extra key. Registered as
      // a first-class websearch provider (not a generic tool) so OpenCode's built-in websearch tool can
      // use it; the search logic is shared with pi-blablador through blablador-core. One option among
      // others, never the default: users opt in with the `websearch` setting in their config.
      yield* ctx.websearch.transform((editor) => {
        editor.add({
          id: "blablador",
          name: "Blablador (SearXNG)",
          execute: ({ query }) =>
            attempt((signal) => webSearch(query, { signal })).pipe(
              Effect.flatMap((result) =>
                result.ok
                  ? Effect.succeed(
                      result.value.map((entry) => ({
                        url: entry.url,
                        title: entry.title,
                        content: entry.content,
                        time: entry.published === undefined ? {} : { published: entry.published },
                      })),
                    )
                  : Effect.fail(result.error),
              ),
            ),
        });
      });

      // count_tokens: check a text fits a model's window before processing it. The current model comes
      // from the session (the tool context only carries sessionID); the token from the active connection.
      yield* ctx.tool.transform((editor) => {
        editor.add({
          name: "count_tokens",
          description:
            "Count how many tokens a text uses against a Blablador model's context window. Use it to check a large input fits before processing it. By default it checks against the model's output cap; pass reserve (in tokens) to check against a specific output/thinking budget instead. Returns the token count and the model's max context length.",
          input: {
            type: "object",
            properties: {
              text: { type: "string", description: "The text to count" },
              model: { type: "string", description: "Blablador alias to check against (default: the current model)" },
              reserve: {
                type: "integer",
                minimum: 0,
                description: "Tokens to reserve for the model's output (replaces the default output cap when set)",
              },
            },
            required: ["text"],
          },
          execute: (input, context) =>
            Effect.gen(function* () {
              const { text, model, reserve } = input as { text: string; model?: string; reserve?: number };
              const token = yield* currentToken();
              if (!token) return { content: "No Blablador API token configured (set BLABLADOR_API_TOKEN)." };
              const session = yield* ctx.session
                .get({ sessionID: context.sessionID })
                .pipe(Effect.orElseSucceed(() => undefined));
              const modelId = model ?? (
                session?.model?.providerID === "blablador"
                  ? gatewayModelId(session.model.id)
                  : undefined
              );
              if (!modelId) return { content: "No model to count against; pass a model." };
              const result = yield* attempt((signal) => tokenize(modelId, text, token, signal));
              if (!result.ok) return { content: `Token count failed: ${result.error.message}` };
              const { count, maxModelLen } = result.value;
              // A prompt that fills the window still 400s once output is asked for; an explicit reserve
              // replaces the default headroom — the caller asked for a specific output/thinking budget.
              const headroom = maxModelLen != null ? (reserve ?? outputCap(maxModelLen)) : null;
              const fits =
                count != null && maxModelLen != null && headroom != null ? count + headroom <= maxModelLen : null;
              return {
                content: `Counted ${count ?? "?"} tokens for "${modelId}" (max context ${maxModelLen ?? "?"}, reserving ${headroom ?? "?"}).${fits === false ? " Does NOT fit." : fits ? " Fits." : ""}`,
                // metadata, not output: a Result.output requires a declared output schema, which this
                // tool does not have (OpenCode rejects it with "declared output without an output schema").
                metadata: { model: modelId, count, maxModelLen, reserve: headroom, fits },
              };
            }),
        });

        // ocr: read one image with LightOnOCR. JSC calls alias-ocr an OCR model, not a general chat
        // model, so expose it as a tool instead of making callers switch the session model.
        editor.add({
          name: "ocr",
          description:
            `Extract text from an image as Markdown using Blablador's OCR model (${DEFAULT_OCR_MODEL}). Use it for scanned pages, screenshots, handwriting or photographed documents. Pass a local image file path (PNG, JPEG, WebP or GIF) or a data:image/... URL. For PDFs, render pages to images first.`,
          input: {
            type: "object",
            properties: {
              image: {
                type: "string",
                description: "Path to a local image file, or a data:image/... URL",
              },
            },
            required: ["image"],
          },
          execute: (input, context) =>
            Effect.gen(function* () {
              const { image } = input as { image: string };
              const token = yield* currentToken();
              if (!token) return { content: "No Blablador API token configured (set BLABLADOR_API_TOKEN)." };
              let dataUrl: string | undefined;
              let source = "data-url";
              if (/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(image)) {
                dataUrl = image;
              } else if (image.startsWith("data:")) {
                return { content: "OCR failed: image must be a local image file or a data:image/... URL." };
              } else {
                const session = yield* ctx.session
                  .get({ sessionID: context.sessionID })
                  .pipe(Effect.orElseSucceed(() => undefined));
                const base = session?.location?.directory ?? process.cwd();
                const path = resolve(base, image);
                yield* ctx.permission.assert({
                  sessionID: context.sessionID,
                  agent: context.agent,
                  action: "read",
                  resources: [path],
                });
                const file = yield* attempt(async () => {
                  const info = await stat(path);
                  if (!info.isFile()) return { error: `OCR failed: not a file: ${image}` as const };
                  if (info.size > MAX_OCR_IMAGE_BYTES) {
                    return {
                      error: `OCR failed: image is larger than ${MAX_OCR_IMAGE_BYTES / 1024 / 1024} MiB.` as const,
                    };
                  }
                  return { dataUrl: imageDataUrl(await readFile(path)) };
                });
                if (!file.ok) return { content: `OCR failed: ${file.error.message}` };
                if ("error" in file.value) return { content: file.value.error };
                dataUrl = file.value.dataUrl;
                source = path;
                if (!dataUrl) {
                  return { content: "OCR failed: unsupported image format (use PNG, JPEG, WebP or GIF)." };
                }
              }
              const result = yield* attempt((signal) => ocr(dataUrl ?? "", token, signal));
              if (!result.ok) return { content: `OCR failed: ${result.error.message}` };
              const text = result.value;
              if (!text.trim()) {
                return { content: "OCR returned no text.", metadata: { model: DEFAULT_OCR_MODEL, source } };
              }
              return { content: text, metadata: { model: DEFAULT_OCR_MODEL, source } };
            }),
        });

        // rerank: order the caller's own candidates with the gateway's reranker (shared call through
        // blablador-core). Rerankers are not chat models, so the session model is no default here.
        editor.add({
          name: "rerank",
          description:
            `Rank candidate passages or snippets by relevance to a query, using the gateway's reranker (default ${DEFAULT_RERANK_MODEL}). Use it when you already have candidate texts — web search results, file excerpts — and need them ordered by relevance before reading or quoting them. Returns the documents re-ordered best-first, each with a relevance score. No extra key needed.`,
          input: {
            type: "object",
            properties: {
              query: { type: "string", description: "The question or topic to rank against" },
              documents: {
                type: "array",
                items: { type: "string" },
                description: "The candidate passages or snippets, in any order",
              },
              model: { type: "string", description: `Reranker alias to use (default: ${DEFAULT_RERANK_MODEL})` },
            },
            required: ["query", "documents"],
          },
          execute: (input, _context) =>
            Effect.gen(function* () {
              const { query, documents, model } = input as { query: string; documents: string[]; model?: string };
              const token = yield* currentToken();
              if (!token) return { content: "No Blablador API token configured (set BLABLADOR_API_TOKEN)." };
              const modelId = model ?? DEFAULT_RERANK_MODEL;
              const result = yield* attempt((signal) => rerank(query, documents, token, model, signal));
              if (!result.ok) return { content: `Rerank failed: ${result.error.message}` };
              const { results } = result.value;
              // The model already holds the documents; what it needs is the order, so print them
              // re-ordered best-first — taking the top N is then just taking the first N.
              const ranked = [...results]
                .sort((a, b) => b.score - a.score)
                .map((entry, position) => `${position + 1}. (score ${entry.score})\n${documents[entry.index]}`)
                .join("\n\n");
              return {
                content: `Ranked ${results.length} documents for "${query}" (${modelId}), best first.\n\n${ranked}`,
                // metadata, not output: a Result.output requires a declared output schema, which this
                // tool does not have (OpenCode rejects it with "declared output without an output schema").
                metadata: { model: modelId, results },
              };
            }),
        });
      });

      // V2 has no chat.params. These hooks build every request shape, so mapping here covers the
      // agent loop plus compaction, title generation, and synthetic requests.
      const sanitize = (event: SessionRequest) => {
        const modelId = gatewayModelId(event.model.id);

        // See HARMONY_TOOL_HINT: only gpt-oss speaks Harmony, and the hint is idempotent because the
        // hook can fire more than once per request shape.
        if (
          familyOf(modelId, catalog.roots.get(modelId) ?? null) === "oss" &&
          !event.system.some((part) => part.text === HARMONY_TOOL_HINT)
        ) {
          event.system.push({ type: "text", text: HARMONY_TOOL_HINT });
        }

        const options = event.options;
        const requested = options.reasoningEffort ?? options.reasoning_effort;
        delete options.reasoningEffort;
        delete options.reasoning_effort;
        if (requested === undefined) return;

        const rule = EFFORT[familyOf(modelId, catalog.roots.get(modelId) ?? null)];
        if (!rule) return;
        const mapped = typeof requested === "string" ? rule[requested as Level] : undefined;
        options.reasoningEffort = typeof mapped === "string" ? mapped : clampEffort(rule, String(requested));
      };

      // A stored key with stray whitespace 401s every chat even when discovery is fine, because
      // inference auth is OpenCode's own. Trim it on the wire: the clean-key path only reads a
      // header, and the value is rewritten only when trimming actually changes it.
      const trimAuth = (event: SessionHttpRequest) => {
        const value = event.request.headers.get("authorization");
        if (!value) return;
        const bearer = /^Bearer (.*)$/.exec(value);
        const raw = bearer?.[1];
        if (raw === undefined) return;
        const token = raw.trim();
        if (token === raw) return;
        event.request.headers.set("authorization", `Bearer ${token}`);
      };

      yield* ctx.session.hook("context", (event) => Effect.sync(() => sanitize(event)), { providerID: PROVIDER_ID });
      yield* ctx.session.hook("compaction", (event) => Effect.sync(() => sanitize(event)), { providerID: PROVIDER_ID });
      yield* ctx.session.hook("generate", (event) => Effect.sync(() => sanitize(event)), { providerID: PROVIDER_ID });
      yield* ctx.session.hook("title", (event) => Effect.sync(() => sanitize(event)), { providerID: PROVIDER_ID });
      yield* ctx.session.hook("http.request", (event) => Effect.sync(() => trimAuth(event)), { providerID: PROVIDER_ID });

      // /connect or a credential switch changes the key and the reachable aliases, and the alias set
      // moves under a long-running TUI anyway: re-discover on either and reload only if the catalog
      // actually moved. Switched is what `credential create` emits when a new key becomes active; a
      // bad key just keeps the last good catalog with a warning.
      let refreshing = false;
      const refreshCatalog = (): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (refreshing) return;
          refreshing = true;
          yield* discover().pipe(
            Effect.flatMap((changed) => (changed ? ctx.provider.reload() : Effect.void)),
            Effect.ensuring(Effect.sync(() => { refreshing = false; })),
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              if (!Cause.hasInterruptsOnly(cause)) {
                console.warn("blablador: catalog refresh failed", Cause.squash(cause));
              }
            }),
          ),
        );

      yield* ctx.event
        .subscribe({ types: ["credential.switched"] })
        .pipe(
          Stream.filter((event) => event.data.integrationID === INTEGRATION_ID),
          Stream.runForEach(() => refreshCatalog()),
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              if (!Cause.hasInterruptsOnly(cause)) {
                console.warn("blablador: credential watch stopped", Cause.squash(cause));
              }
            }),
          ),
          Effect.forkScoped,
        );

      // Poll-less TTL refresh: scoped fibers stop when the plugin unloads.
      yield* Effect.forkScoped(
        Effect.gen(function* () {
          while (true) {
            yield* Effect.sleep(REFRESH_TTL_MS);
            yield* refreshCatalog();
          }
        }),
      );
    }),
});
