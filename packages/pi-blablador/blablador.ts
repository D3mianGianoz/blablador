/**
 * Blablador (Helmholtz / JSC): live `alias-*` discovery + per-family thinking effort.
 *
 * Why an extension and not only models.json: /v1/models carries no capability metadata and the
 * JSC guide says the alias set "comes and goes without notice", so the list is fetched live.
 * The catalog itself (fallback list, family/effort maps, live merge, token trimming) is shared
 * with opencode-blablador through blablador-core; this file is the pi-side adapter and keeps the
 * policy that is pi-specific: refresh TTL, force/allowNetwork handling, last-good retention and
 * persistence through pi's model store.
 * Guide: https://sdlaml.pages.jsc.fz-juelich.de/ai/guides/blablador_api_access/
 *
 * Auth: BLABLADOR_API_TOKEN (or /login blablador once a credential is stored for the provider).
 */
import {
	createAssistantMessageEventStream,
	type AnyModel,
	type AssistantMessage,
	type AssistantMessageEventStream,
	type Api,
	type ApiKeyCredential,
	type AuthInteraction,
	type Model,
	type ModelsStoreEntry,
	type Provider as PiProvider,
	type SimpleStreamOptions,
	type StreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/compat";
import { defineTool, type ExtensionAPI, type ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readFile, stat } from "node:fs/promises";
import { hostname } from "node:os";
import { resolve } from "node:path";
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
	recommendedSampling,
	rerank,
	resolveToken,
	startKeyRequest,
	supportsVision,
	tokenDescription,
	today,
	tokenize,
	webSearch,
	type CatalogModel,
} from "blablador-core";

export { FALLBACK_MODELS, MIN_CATALOG, NOT_CHAT } from "blablador-core";

// Bump when persisted model rows gain or change derived fields; old stores fall back to the bundled list.
export const STORED_CATALOG_VERSION = 2;
type StoredCatalog = ModelsStoreEntry & { catalogVersion?: number };

// Reuse a fetched catalog for a while: pi refreshes models on extension registration, on /model
// selector open and on credential changes, and each refresh would otherwise hit /v1/models again.
// The selector's manual refresh and `pi update` pass force:true, which bypasses this.
const REFRESH_TTL_MS = 10 * 60 * 1000;

// Same name and value as opencode-blablador's FETCH_TIMEOUT_MS; discovery bounds are host policy.
const FETCH_TIMEOUT_MS = 10_000;
const KEY_FETCH_TIMEOUT_MS = 15_000;
const KEY_LIFETIME_DAYS = 365;

// pi's own level names. blablador-core spells the no-reasoning level "none" (OpenCode sends it as
// reasoning_effort "none"); pi calls the same level "off", so the key is remapped on the way in.
type Level = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

function thinkingLevelMap(id: string, root: string | null): Partial<Record<Level, string | null>> | undefined {
	const effort = EFFORT[familyOf(id, root)];
	if (!effort) return undefined; // no reasoning, and the field risks a 400 (README "Thinking levels")
	const map: Partial<Record<Level, string | null>> = {};
	for (const [level, value] of Object.entries(effort) as Array<[string, string | null]>) {
		if (level === "none") map.off = value;
		else map[level as Level] = value;
	}
	return map;
}

const SAMPLING_LEVELS: readonly Level[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

function samplingParamsByThinkingLevel(
	model: CatalogModel,
): Partial<Record<Level, Record<string, unknown>>> | undefined {
	let byLevel: Partial<Record<Level, Record<string, unknown>>> | undefined;
	for (const level of SAMPLING_LEVELS) {
		const sampling = recommendedSampling(model, level !== "off");
		if (!sampling) continue;
		byLevel ??= {};
		byLevel[level] = {
			temperature: sampling.temperature,
			...(sampling.topP == null ? {} : { top_p: sampling.topP }),
		};
	}
	return byLevel;
}

function chatModel(model: CatalogModel): ProviderModelConfig {
	const effort = EFFORT[familyOf(model.id, model.root)];
	const sampling = samplingParamsByThinkingLevel(model);
	return {
		id: model.id,
		name: displayName(model),
		api: "openai-completions",
		reasoning: effort !== null,
		input: supportsVision(model) ? ["text", "image"] : ["text"],
		// Free research API; a real rate card would make /usage meaningful.
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: model.contextWindow,
		// The gateway answers HTTP 400 ("Unknown message role: developer") to anything but
		// system/user/assistant/tool, so pi must never use the newer role here.
		compat: { supportsDeveloperRole: false },
		// Reasoning shares the output budget; outputCap keeps the prompt room inside the window
		// even if the gateway ever reports one smaller than the ceiling (README "Context windows").
		maxTokens: outputCap(model.contextWindow),
		thinkingLevelMap: thinkingLevelMap(model.id, model.root),
		...(sampling ? { samplingParamsByThinkingLevel: sampling } : {}),
	};
}

export function buildModels(catalog: readonly CatalogModel[]): ProviderModelConfig[] {
	return catalog.map(chatModel);
}

function providerModels(catalog: readonly CatalogModel[]): Model<Api>[] {
	return buildModels(catalog).map((model) => ({
		...model,
		type: "chat" as const,
		provider: "blablador",
		baseUrl: BASE_URL,
	})) as Model<Api>[];
}

function withTimeout(signal?: AbortSignal): AbortSignal {
	const timeout = AbortSignal.timeout(KEY_FETCH_TIMEOUT_MS);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolveWait, rejectWait) => {
		if (signal?.aborted) {
			rejectWait(new Error("Login cancelled"));
			return;
		}
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolveWait();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			rejectWait(new Error("Login cancelled"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

async function confirmKey(key: string, interaction: AuthInteraction, signal?: AbortSignal): Promise<void> {
	try {
		const timeout = AbortSignal.timeout(KEY_FETCH_TIMEOUT_MS);
		await fetchLiveModels(key, signal ? AbortSignal.any([signal, timeout]) : timeout);
	} catch (error) {
		if (signal?.aborted) throw new Error("Login cancelled");
		const message = error instanceof Error ? error.message : String(error);
		interaction.notify({
			type: "info",
			message: `Note: the key was not confirmed (${message}); saving it anyway.`,
		});
	}
}

async function loginWithHandoff(interaction: AuthInteraction): Promise<ApiKeyCredential> {
	const signal = interaction.signal;
	if (signal?.aborted) throw new Error("Login cancelled");
	const device = keyName("pi", hostname());
	const started = await startKeyRequest(device, { days: KEY_LIFETIME_DAYS, signal: withTimeout(signal) });
	if (signal?.aborted) throw new Error("Login cancelled");
	if (!started) {
		const url = newTokenUrl(device, tokenDescription(device, today()), KEY_LIFETIME_DAYS);
		interaction.notify({
			type: "auth_url",
			url,
			instructions: "Create a token in the browser, then paste it here.",
		});
		const pasted = (await interaction.prompt({ type: "secret", message: "Paste the Blablador API key" })).trim();
		if (!pasted) throw new Error("No API key given.");
		await confirmKey(pasted, interaction, signal);
		return { type: "api_key", key: pasted };
	}
	interaction.notify({
		type: "device_code",
		userCode: started.userCode,
		verificationUri: started.approveUrl,
		intervalSeconds: started.interval,
		expiresInSeconds: started.expiresIn,
	});
	const promptAbort = new AbortController();
	const stopPolling = new AbortController();
	const pollSignal = signal ? AbortSignal.any([signal, stopPolling.signal]) : stopPolling.signal;
	const promptPromise = interaction
		.prompt({
			type: "secret",
			message: "Paste a Blablador API key, or wait for approval",
			signal: promptAbort.signal,
		})
		.then((key) => ({ kind: "pasted" as const, key: key.trim() }));
	const pollPromise = (async () => {
		let interval = started.interval;
		const deadline = Date.now() + (started.expiresIn + 30) * 1000;
		while (Date.now() < deadline) {
			await wait(interval * 1000, pollSignal);
			if (Date.now() > deadline) break;
			const answer = await pollKeyRequest(started.requestId, { signal: withTimeout(pollSignal) });
			interval = nextInterval(interval, answer);
			if (answer.status === "approved") return { kind: "approved" as const, key: answer.token };
			if (isFinal(answer)) throw new Error(finalMessage(answer) ?? "The key request ended without a key.");
		}
		throw new Error(finalMessage({ status: "expired" }) ?? "The key request expired before it was approved.");
	})();
	try {
		const outcome = await Promise.race([promptPromise, pollPromise]);
		promptAbort.abort();
		stopPolling.abort();
		void promptPromise.catch(() => {});
		void pollPromise.catch(() => {});
		if (outcome.kind === "pasted" && !outcome.key) throw new Error("No API key given.");
		await confirmKey(outcome.key, interaction, signal);
		return { type: "api_key", key: outcome.key };
	} catch (error) {
		promptAbort.abort();
		stopPolling.abort();
		void promptPromise.catch(() => {});
		void pollPromise.catch(() => {});
		throw error;
	}
}

// The only 401 this gateway produces is a rejected PAT; name the key and the fix instead of the raw body.
const BLABLADOR_AUTH_ERROR =
	"Blablador rejected the API token (expired or invalid). Re-run `/login blablador` or refresh BLABLADOR_API_TOKEN.";

function isAuthError(message: string | undefined): boolean {
	if (!message) return false;
	// pi-ai's formatProviderError renders "401: <body>"; the body carries the gateway's invalid_api_key.
	return /\b401\b/.test(message) || /invalid[_ ]api[_ ]key/i.test(message) || /unauthorized/i.test(message);
}

// pi's built-in openai-completions stream turns an expired/revoked PAT into that raw 401 and the TUI shows
// it verbatim, never naming the key or pointing at /login. The complete Provider delegates streaming to
// pi-ai's own openai-completions API and only translates the auth-failure error, so pi keeps owning the
// request conversion and stream behavior. (createAssistantMessageEventStream is exported "for use in extensions".)
// Kept as its own exported function so the transform is testable offline without a live /v1/chat/completions.
export function rewordAuthEvents(upstream: AssistantMessageEventStream): AssistantMessageEventStream {
	const out = createAssistantMessageEventStream();
	(async () => {
		let result: AssistantMessage | undefined;
		for await (let event of upstream) {
			if (event.type === "error" && event.reason === "error" && isAuthError(event.error.errorMessage)) {
				event = { ...event, error: { ...event.error, errorMessage: BLABLADOR_AUTH_ERROR } };
			}
			out.push(event);
			if (event.type === "done") result = event.message;
			else if (event.type === "error") result = event.error;
		}
		out.end(result);
	})();
	return out;
}

const openAICompletions = openAICompletionsApi();

// pi-ai merges samplingParams into the request body after named request fields, and merges
// per-level model defaults after model.samplingParams. Fold user model overrides, request
// samplingParams and explicit temperature into requestParams so they beat the model defaults.
export function withUserSampling<T extends { temperature?: number; samplingParams?: Record<string, unknown> }>(
	model: Pick<Model<Api>, "samplingParams">,
	options: T | undefined,
): T | undefined {
	const overrides = {
		...model.samplingParams,
		...options?.samplingParams,
		...(options?.temperature === undefined ? {} : { temperature: options.temperature }),
	};
	if (Object.keys(overrides).length === 0) return options;
	return { ...options, samplingParams: overrides } as T;
}

function streamSimpleRewordAuth(
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	// Every blablador model is openai-completions; pi-ai's own stream is what the name form used, so auth
	// (the resolved key in options) and the onPayload/onResponse hooks behave identically.
	return rewordAuthEvents(openAICompletions.streamSimple(model, context, withUserSampling(model, options)));
}

function streamRewordAuth(
	model: Model<Api>,
	context: TranscriptContext,
	options?: StreamOptions,
): AssistantMessageEventStream {
	return rewordAuthEvents(openAICompletions.stream(model, context, withUserSampling(model, options)));
}

// Blablador ships an anonymous SearXNG instance, so a search tool needs no extra key. The search
// logic is shared with opencode-blablador through blablador-core; this is the pi-side registration.
const webSearchTool = defineTool({
	name: "blablador_web_search",
	label: "Web search",
	description:
		"Search the web via Blablador's SearXNG instance. Returns titles, URLs, and snippets. Use it for current information the model does not already know.",
	parameters: Type.Object({
		query: Type.String({ description: "The search query" }),
		category: Type.Optional(
			Type.Union(
				[Type.Literal("general"), Type.Literal("news"), Type.Literal("science"), Type.Literal("it")],
				{ description: "Result category (default: general)" },
			),
		),
	}),
	async execute(_toolCallId, params, signal) {
		const results = await webSearch(params.query, { categories: params.category, signal });
		const text =
			results
				.map((result, index) => `${index + 1}. ${result.title}\n   ${result.url}\n   ${result.content}`)
				.join("\n\n") || "No results.";
		return { content: [{ type: "text", text }], details: results };
	},
});

// count_tokens: check a text fits a model's window before processing it. The current model comes
// from ctx (pi exposes it); the token from pi's auth resolution, the same source the provider uses.
const countTokensTool = defineTool({
	name: "count_tokens",
	label: "Count tokens",
	description:
		"Count how many tokens a text uses against a Blablador model's context window. Use it to check a large input fits before processing it. By default it checks against the model's output cap; pass reserve (in tokens) to check against a specific output/thinking budget instead. Returns the token count and the model's max context length.",
	parameters: Type.Object({
		text: Type.String({ description: "The text to count" }),
		model: Type.Optional(Type.String({ description: "Blablador alias to check against (default: the current model)" })),
		reserve: Type.Optional(
			Type.Integer({ minimum: 0, description: "Tokens to reserve for the model's output (replaces the default output cap when set)" }),
		),
	}),
	async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
		// Resolve the token the same way the provider does: pi's auth store first, then the env var;
		// getApiKeyForProvider already does that fallback. Trim, because the gateway 401s on whitespace.
		const token = (await ctx.modelRegistry.getApiKeyForProvider("blablador").catch(() => undefined))?.trim();
		if (!token)
			return { content: [{ type: "text", text: "No Blablador API token configured (set BLABLADOR_API_TOKEN)." }], details: {} };
		const modelId = params.model ?? ctx.model?.id;
		if (!modelId) return { content: [{ type: "text", text: "No model to count against; pass a model." }], details: {} };
		try {
			const { count, maxModelLen } = await tokenize(modelId, params.text, token, ctx.signal);
			// A prompt that fills the window still 400s once output is asked for; an explicit reserve
			// replaces the default headroom — the caller asked for a specific output/thinking budget.
			const headroom = maxModelLen !== undefined ? params.reserve ?? outputCap(maxModelLen) : undefined;
			const fits =
				count !== undefined && maxModelLen !== undefined && headroom !== undefined
					? count + headroom <= maxModelLen
					: undefined;
			const text = `Counted ${count ?? "?"} tokens for "${modelId}" (max context ${maxModelLen ?? "?"}, reserving ${headroom ?? "?"}).${fits === false ? " Does NOT fit." : fits ? " Fits." : ""}`;
			return { content: [{ type: "text", text }], details: { model: modelId, count, maxModelLen, reserve: headroom, fits } };
		} catch (error) {
			return { content: [{ type: "text", text: `Token count failed: ${error instanceof Error ? error.message : String(error)}` }], details: {} };
		}
	},
});

// rerank: order the caller's own candidates with the gateway's reranker (shared call through
// blablador-core). Rerankers are not chat models, so ctx.model is no default here.
const rerankTool = defineTool({
	name: "rerank",
	label: "Rerank documents",
	description:
		`Rank a list of candidate passages or snippets by relevance to a query, using Blablador's reranker model (default ${DEFAULT_RERANK_MODEL}). Use it when you already have the candidates (for example from web search results) and need them ordered by relevance. Returns the documents re-ordered best-first, each with a relevance score.`,
	parameters: Type.Object({
		query: Type.String({ description: "The query to rank documents against" }),
		documents: Type.Array(Type.String({ description: "A document to rank" }), {
			description: "The candidate passages to rank",
		}),
		model: Type.Optional(
			Type.String({ description: `Reranker model to use (default: ${DEFAULT_RERANK_MODEL})` }),
		),
	}),
	async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
		// Same token resolution as count_tokens: auth store, then env; trimmed, the gateway 401s on whitespace.
		const token = (await ctx.modelRegistry.getApiKeyForProvider("blablador").catch(() => undefined))?.trim();
		if (!token)
			return { content: [{ type: "text", text: "No Blablador API token configured (set BLABLADOR_API_TOKEN)." }], details: {} };
		try {
			const modelId = params.model ?? DEFAULT_RERANK_MODEL;
			const { results } = await rerank(params.query, params.documents, token, params.model, ctx.signal);
			// The model already holds the documents; what it needs is the order, so print them
			// re-ordered best-first — taking the top N is then just taking the first N.
			const ranked = [...results]
				.sort((a, b) => b.score - a.score)
				.map((result, position) => `${position + 1}. (score ${result.score})\n${params.documents[result.index]}`)
				.join("\n\n");
			return {
				content: [{ type: "text", text: `Ranked ${results.length} documents for "${params.query}" (${modelId}), best first.\n\n${ranked}` }],
				details: { model: modelId, results },
			};
		} catch (error) {
			return { content: [{ type: "text", text: `Rerank failed: ${error instanceof Error ? error.message : String(error)}` }], details: {} };
		}
	},
});

// ocr: read one image with Blablador's LightOnOCR model (alias-ocr); JSC calls it an OCR model,
// not a general chat model, so expose it as a tool instead of only through the model picker.
const ocrTool = defineTool({
	name: "ocr",
	label: "OCR image",
	description:
		`Extract text from an image as Markdown using Blablador's OCR model (${DEFAULT_OCR_MODEL}). Use it for scanned pages, screenshots, handwriting or photographed documents. Pass a local image file path (PNG, JPEG, WebP or GIF) or a data:image/... URL. For PDFs, render pages to images first.`,
	parameters: Type.Object({
		image: Type.String({
			description: "Path to a local image file, or a data:image/... URL",
		}),
	}),
	async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
		const token = (await ctx.modelRegistry.getApiKeyForProvider("blablador").catch(() => undefined))?.trim();
		if (!token)
			return { content: [{ type: "text", text: "No Blablador API token configured (set BLABLADOR_API_TOKEN)." }], details: {} };
		let dataUrl;
		let source = "data-url";
		if (/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(params.image)) {
			dataUrl = params.image;
		} else if (params.image.startsWith("data:")) {
			return { content: [{ type: "text", text: "OCR failed: image must be a local image file or a data:image/... URL." }], details: {} };
		} else {
			const path = resolve(params.image);
			try {
				const info = await stat(path);
				if (!info.isFile())
					return { content: [{ type: "text", text: `OCR failed: not a file: ${params.image}` }], details: {} };
				if (info.size > MAX_OCR_IMAGE_BYTES)
					return {
						content: [{ type: "text", text: `OCR failed: image is larger than ${MAX_OCR_IMAGE_BYTES / 1024 / 1024} MiB.` }],
						details: {},
					};
				dataUrl = imageDataUrl(await readFile(path));
				source = path;
			} catch (error) {
				return {
					content: [{ type: "text", text: `OCR failed: ${error instanceof Error ? error.message : String(error)}` }],
					details: {},
				};
			}
			if (!dataUrl)
				return {
					content: [{ type: "text", text: "OCR failed: unsupported image format (use PNG, JPEG, WebP or GIF)." }],
					details: {},
				};
		}
		try {
			const text = await ocr(dataUrl, token, ctx.signal);
			if (!text.trim())
				return {
					content: [{ type: "text", text: "OCR returned no text." }],
					details: { model: DEFAULT_OCR_MODEL, source },
				};
			return {
				content: [{ type: "text", text }],
				details: { model: DEFAULT_OCR_MODEL, source },
			};
		} catch (error) {
			return {
				content: [{ type: "text", text: `OCR failed: ${error instanceof Error ? error.message : String(error)}` }],
				details: {},
			};
		}
	},
});

export default function blablador(pi: ExtensionAPI): void {
	// pi interpolates "$BLABLADOR_API_TOKEN" into the Authorization header verbatim, so a key
	// pasted with surrounding whitespace 401s every request. The extension shares the CLI process,
	// so normalizing the variable once here covers inference; resolveToken covers discovery.
	const rawEnvToken = process.env[TOKEN_ENV];
	if (rawEnvToken) process.env[TOKEN_ENV] = rawEnvToken.trim();

	let fetchedAt = 0;
	let models = providerModels(FALLBACK_MODELS);

	// A complete Provider (not the legacy ProviderConfig wrapper): native auth is what puts
	// Blablador in /login and lets the key handoff store the approved key in auth.json. The only
	// dynamic part here is the catalog, which refreshModels covers; promptCache stays unset because
	// Blablador returns no prompt_tokens_details at all, so there is no cache to keep warm.
	const provider: PiProvider = {
		id: "blablador",
		name: "Blablador",
		baseUrl: BASE_URL,
		auth: {
			apiKey: {
				name: "Blablador API key",
				login: loginWithHandoff,
				async resolve({ ctx, credential }) {
					const envToken = await ctx.env(TOKEN_ENV);
					const token = resolveToken(credential, envToken ?? process.env[TOKEN_ENV]);
					if (!token) return undefined;
					return {
						auth: { apiKey: token },
						source: credential?.key ? "stored credential" : TOKEN_ENV,
					};
				},
			},
		},
		getModels: () => models,
		stream: streamRewordAuth,
		streamSimple: streamSimpleRewordAuth,
		async refreshModels(context) {
			// Restore the last online catalog before the network decision. One-shot runs (pi -p,
			// --list-models) resolve --model before any network refresh, so without this they see
			// only the bundled list; the entry is our own published config list.
			const storedCatalog = context.stored as StoredCatalog | undefined;
			if (storedCatalog?.catalogVersion === STORED_CATALOG_VERSION && storedCatalog.models.length) {
				const stored = storedCatalog.models.filter((model) => model.provider === "blablador");
				if (stored.length) {
					await context.publish({
						update: () => {
							models = stored as unknown as Model<Api>[];
						},
					});
				}
			}
			if (fetchedAt && Date.now() - fetchedAt < REFRESH_TTL_MS && !context.force) return;
			if (!context.allowNetwork || context.signal.aborted) return;
			// resolveToken trims both paths: a key pasted with whitespace is exactly what the
			// gateway 401s on, and the stored credential wins over the env var, matching how pi
			// picks auth. fetchLiveModels enforces MIN_CATALOG, so a shrunken gateway answer
			// lands in the catch and the last good list survives (README "Which models appear").
			const token = resolveToken(context.credential, process.env[TOKEN_ENV]);
			if (!token) return;
			try {
				// Node fetch has no default timeout: bound discovery so a silent gateway cannot hang the refresh.
				const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
				const fetched = providerModels(await fetchLiveModels(token, AbortSignal.any([context.signal, timeout])));
				// Persist for the next process: without `persist` a one-shot run can never see the
				// live catalog. The store's runtime shape wants provider/baseUrl on each row.
				await context.publish({
					persist: { catalogVersion: STORED_CATALOG_VERSION, models: fetched as unknown as AnyModel[] } as unknown as ModelsStoreEntry,
					update: () => {
						models = fetched;
						fetchedAt = Date.now();
					},
				});
			} catch (error) {
				if (!context.signal.aborted) {
					console.error(`blablador: keeping ${models.length} cached models, /v1/models failed:`, error);
				}
			}
		},
	};
	pi.registerProvider(provider);

	// Registered alongside the provider: a tool, not a model, so it shows in every blablador session.
	pi.registerTool(webSearchTool);
	pi.registerTool(countTokensTool);
	pi.registerTool(rerankTool);
	pi.registerTool(ocrTool);
}
