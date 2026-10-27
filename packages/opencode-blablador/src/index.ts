import { Integration, Model, Plugin, Provider } from "@opencode/plugin";
import type { SessionHttpRequest, SessionRequest } from "@opencode/plugin/promise/session";
import type { Credential } from "@opencode/plugin";
import {
  BASE_URL,
  EFFORT,
  FALLBACK_MODELS,
  TOKEN_ENV,
  VISION,
  displayName,
  familyOf,
  fetchLiveModels,
  outputCap,
  resolveToken,
  variantsFor,
  type CatalogModel,
  type Level,
} from "./catalog.js";

const PACKAGE = "@opencode/ai/providers/openai-compatible";
const PROVIDER_ID = Provider.ID.make("blablador");
const INTEGRATION_ID = Integration.ID.make("blablador");
const FETCH_TIMEOUT_MS = 10_000;

function modelInfo(model: CatalogModel, all: readonly CatalogModel[]): Model.Info {
  const base = Model.Info.default(PROVIDER_ID, Model.ID.make(model.id));
  return {
    ...base,
    name: displayName(model, all),
    capabilities: {
      ...base.capabilities,
      input: VISION.has(model.id) ? ["text", "image"] : ["text"],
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
  async setup(ctx) {
    // Auth entry points: /connect stores a key, or the integration reads the env var directly.
    await ctx.integration.transform((integrations) => {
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
    });

    // The active catalog. The provider transform reads it on every rebuild, so a refresh plus
    // ctx.provider.reload() republishes models without a restart.
    const catalog: { models: readonly CatalogModel[]; roots: Map<string, string | null> } = {
      models: FALLBACK_MODELS,
      roots: new Map(FALLBACK_MODELS.map((model) => [model.id, model.root])),
    };

    // Discovery must use the same credential the model resolver uses for inference: the active
    // connection first (a stored /connect key wins over the env var), env as the fallback.
    // resolveToken trims: a pasted key with surrounding whitespace is what the gateway 401s on.
    async function currentToken(): Promise<string | undefined> {
      const connection = await ctx.integration.connection
        .active(INTEGRATION_ID)
        .catch(() => undefined);
      const credential: Credential.Value | undefined = connection
        ? await ctx.integration.connection.resolve(connection).catch(() => undefined)
        : undefined;
      return resolveToken(
        credential as { type: string; key?: string } | undefined,
        process.env[TOKEN_ENV],
      );
    }

    async function discover(): Promise<void> {
      const token = await currentToken();
      if (!token) return;
      try {
        const models = await fetchLiveModels(token, AbortSignal.timeout(FETCH_TIMEOUT_MS));
        catalog.models = models;
        catalog.roots = new Map(models.map((model) => [model.id, model.root]));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(
          `blablador: keeping the ${catalog.models.length}-model catalog; ${message}`,
        );
      }
    }

    await discover();

    await ctx.provider.transform((providers) => {
      providers.add({
        info: {
          ...Provider.Info.empty(PROVIDER_ID),
          name: "Blablador",
          activation: "auto",
          package: PACKAGE,
          settings: { baseURL: BASE_URL },
          integrationID: INTEGRATION_ID,
        },
        models: catalog.models.map((model) => modelInfo(model, catalog.models)),
      });
    });

    // V2 has no chat.params. These hooks build every request shape, so mapping here covers the
    // agent loop plus compaction, title generation, and synthetic requests.
    const sanitize = (event: SessionRequest) => {
      const options = event.options;
      const requested = options.reasoningEffort ?? options.reasoning_effort;
      delete options.reasoningEffort;
      delete options.reasoning_effort;
      if (requested === undefined) return;

      const rule = EFFORT[familyOf(event.model.id, catalog.roots.get(event.model.id) ?? null)];
      if (!rule) return;
      const mapped = typeof requested === "string" ? rule[requested as Level] : undefined;
      options.reasoningEffort = mapped ?? "low";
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

    const registrations = await Promise.all([
      ctx.session.hook("context", sanitize, { providerID: PROVIDER_ID }),
      ctx.session.hook("compaction", sanitize, { providerID: PROVIDER_ID }),
      ctx.session.hook("generate", sanitize, { providerID: PROVIDER_ID }),
      ctx.session.hook("title", sanitize, { providerID: PROVIDER_ID }),
      ctx.session.hook("http.request", trimAuth, { providerID: PROVIDER_ID }),
    ]);

    // /connect or a credential switch changes the key and the reachable aliases: re-discover and
    // reload instead of telling the user to restart. Switched is what `credential create` emits
    // when a new key becomes active; a bad key just keeps the fallback with a warning.
    const watch = new AbortController();
    let refreshing = false;
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: watch.signal })) {
          if (event.type !== "credential.switched") continue;
          if (event.data.integrationID !== INTEGRATION_ID) continue;
          if (refreshing) continue;
          refreshing = true;
          try {
            await discover();
            await ctx.provider.reload();
          } finally {
            refreshing = false;
          }
        }
      } catch (error) {
        if (!watch.signal.aborted) console.warn("blablador: credential watch stopped", error);
      }
    })();

    return async () => {
      watch.abort();
      await Promise.all(registrations.map((registration) => registration.dispose()));
    };
  },
});
