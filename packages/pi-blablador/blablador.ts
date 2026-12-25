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
	type ImageApi,
	type Model,
	type ProviderImages,
	type SimpleStreamOptions,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { streamSimple as streamOpenAICompletions } from "@earendil-works/pi-ai/compat";
import { defineTool, type ExtensionAPI, type ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
	BASE_URL,
	DEFAULT_IMAGE_MODEL,
	DEFAULT_OCR_MODEL,
	DEFAULT_RERANK_MODEL,
	EFFORT,
	FALLBACK_MODELS,
	IMAGE_MODELS,
	MAX_OCR_IMAGE_BYTES,
	TOKEN_ENV,
	displayName,
	familyOf,
	fetchLiveModels,
	generateImage,
	imageDataUrl,
	ocr,
	outputCap,
	rerank,
	resolveToken,
	supportsVision,
	tokenize,
	webSearch,
	type CatalogModel,
} from "blablador-core";

export { FALLBACK_MODELS, MIN_CATALOG, NOT_CHAT } from "blablador-core";

// Reuse a fetched catalog for a while: pi refreshes models on extension registration, on /model
// selector open and on credential changes, and each refresh would otherwise hit /v1/models again.
// The selector's manual refresh and `pi update` pass force:true, which bypasses this.
const REFRESH_TTL_MS = 10 * 60 * 1000;

// Same name and value as opencode-blablador's FETCH_TIMEOUT_MS; discovery bounds are host policy.
const FETCH_TIMEOUT_MS = 10_000;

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

function chatModel(model: CatalogModel): ProviderModelConfig {
	const effort = EFFORT[familyOf(model.id, model.root)];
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
	};
}

export function buildModels(catalog: readonly CatalogModel[]): ProviderModelConfig[] {
	return catalog.map(chatModel);
}

// The image-generation aliases, as pi image models. NOT_CHAT keeps them out of the chat catalog and
// /v1/models discovery, so they are registered here explicitly instead. The api string keys the
// `images` implementation below; ImageApi accepts any string, so a host-local name is fine.
const IMAGE_API = "blablador-images";

function imageModelConfig(model: { id: string; name: string }): ProviderModelConfig {
	return {
		type: "image",
		id: model.id,
		name: model.name,
		api: IMAGE_API,
		// The gateway edits endpoint takes one reference image, so the model declares image input.
		input: ["text", "image"],
		output: ["image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
}

const imageModels: ProviderModelConfig[] = IMAGE_MODELS.map(imageModelConfig);

// refreshModels returns the list that REPLACES the provider catalog, so a refresh that returned only
// chat rows would drop the image models on every refresh. The image rows are static (core's
// IMAGE_MODELS), so they are re-appended canonically here: restored image rows are filtered out
// first, which keeps them present exactly once whatever the store or the live catalog holds.
function withImageModels(list: ProviderModelConfig[]): ProviderModelConfig[] {
	return [...list.filter((model) => model.type !== "image"), ...imageModels];
}

// The image API implementation pi calls for codemode generateImages() and ctx.modelRegistry
// .generateImages(). The runtime resolves auth and hands the key in options.apiKey; the env var is a
// fallback for callers that bypass it. A reference image in the input routes the call to edits.
const blabladorImages: Partial<Record<ImageApi, ProviderImages>> = {
	[IMAGE_API]: {
		async generateImages(model, context, options) {
			const texts: string[] = [];
			let reference: { data: string; mimeType: string } | undefined;
			for (const block of context.input) {
				if (block.type === "text") texts.push(block.text);
				else if (block.type === "image" && !reference) reference = { data: block.data, mimeType: block.mimeType };
			}
			const token = (options?.apiKey ?? process.env[TOKEN_ENV] ?? "").trim();
			const image = await generateImage(
				texts.join("\n").trim(),
				token,
				model.id,
				reference ? `data:${reference.mimeType};base64,${reference.data}` : undefined,
				options?.signal,
			);
			return {
				api: IMAGE_API,
				provider: "blablador",
				model: model.id,
				output: [{ type: "image", data: image.data, mimeType: image.mimeType }],
				stopReason: "stop",
				timestamp: Date.now(),
			};
		},
	},
};

// The only 401 this gateway produces is a rejected PAT; name the key and the fix instead of the raw body.
const BLABLADOR_AUTH_ERROR =
	"Blablador rejected the API token (expired or invalid). Re-run `/login blablador` or refresh BLABLADOR_API_TOKEN; " +
	"`pi auth check --provider blablador` says which.";

function isAuthError(message: string | undefined): boolean {
	if (!message) return false;
	// pi-ai's formatProviderError renders "401: <body>"; the body carries the gateway's invalid_api_key.
	return /\b401\b/.test(message) || /invalid[_ ]api[_ ]key/i.test(message) || /unauthorized/i.test(message);
}

// pi's built-in openai-completions stream turns an expired/revoked PAT into that raw 401 and the TUI shows
// it verbatim, never naming the key or pointing at /login. We registered by name so we never own the request;
// a streamSimple in the same ProviderConfig form (the composer calls it for every model whose api matches)
// is the thin way to reword it without reimplementing the request: delegate to pi's own stream and only
// translate the auth-failure error. (createAssistantMessageEventStream is exported "for use in extensions".)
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

function streamSimpleRewordAuth(
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
): AssistantMessageEventStream {
	// Every blablador model is openai-completions; pi-ai's own stream is what the name form uses, so auth
	// (the resolved key in options) and the onPayload/onResponse hooks behave identically.
	return rewordAuthEvents(streamOpenAICompletions(model as Model<"openai-completions">, context, options));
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

// generate_image: pi has no built-in image tool and codemode is off by default, so the image models
// are reached through this tool. Returns the image as an image content block, the same shape the
// built-in read tool uses for images.
const generateImageTool = defineTool({
	name: "generate_image",
	label: "Generate image",
	description:
		`Generate an image from a text prompt with Blablador's image model (default ${DEFAULT_IMAGE_MODEL}). Optionally pass one reference image — a local file path or a data:image/... URL — to edit it; the gateway accepts a single reference only. Returns the generated image.`,
	parameters: Type.Object({
		prompt: Type.String({ description: "What to generate, or how to edit the reference image" }),
		image: Type.Optional(
			Type.String({ description: "Path to a local image file, or a data:image/... URL (edits this image)" }),
		),
		model: Type.Optional(Type.String({ description: `Image model to use (default: ${DEFAULT_IMAGE_MODEL})` })),
	}),
	async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
		const token = (await ctx.modelRegistry.getApiKeyForProvider("blablador").catch(() => undefined))?.trim();
		if (!token)
			return { content: [{ type: "text", text: "No Blablador API token configured (set BLABLADOR_API_TOKEN)." }], details: {} };
		// Same reference handling as ocr: a data URL passes through, a path is read and sniffed.
		let dataUrl: string | undefined;
		let source = "prompt";
		if (params.image !== undefined) {
			if (/^data:image\//i.test(params.image)) {
				dataUrl = params.image;
				source = "data-url";
			} else if (params.image.startsWith("data:")) {
				return { content: [{ type: "text", text: "Image edit failed: image must be a local image file or a data:image/... URL." }], details: {} };
			} else {
				const path = resolve(params.image);
				try {
					const info = await stat(path);
					if (!info.isFile())
						return { content: [{ type: "text", text: `Image edit failed: not a file: ${params.image}` }], details: {} };
					if (info.size > MAX_OCR_IMAGE_BYTES)
						return {
							content: [{ type: "text", text: `Image edit failed: image is larger than ${MAX_OCR_IMAGE_BYTES / 1024 / 1024} MiB.` }],
							details: {},
						};
					dataUrl = imageDataUrl(await readFile(path));
					source = path;
				} catch (error) {
					return {
						content: [{ type: "text", text: `Image edit failed: ${error instanceof Error ? error.message : String(error)}` }],
						details: {},
					};
				}
				if (!dataUrl)
					return {
						content: [{ type: "text", text: "Image edit failed: unsupported image format (use PNG, JPEG, WebP or GIF)." }],
						details: {},
					};
			}
		}
		try {
			const model = params.model ?? DEFAULT_IMAGE_MODEL;
			const image = await generateImage(params.prompt, token, model, dataUrl, ctx.signal);
			return {
				content: [{ type: "image", data: image.data, mimeType: image.mimeType }],
				details: { model, source },
			};
		} catch (error) {
			return {
				content: [{ type: "text", text: `Image generation failed: ${error instanceof Error ? error.message : String(error)}` }],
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
	let models = withImageModels(buildModels(FALLBACK_MODELS));

	// Registered by name with the legacy ProviderConfig form, not a complete `Provider`. The guide
	// prefers the object form for integrations that own more than static endpoint and model metadata,
	// but its own example (custom-provider-gitlab-duo) registers by name too, and the object form is
	// where pi's built-in providers live: it expects auth resolution, publish-based refresh and a
	// stream delegate to be written out, none of which this needs. The only dynamic part here is the
	// catalog, which refreshModels covers. promptCache stays unset because Blablador returns no
	// prompt_tokens_details at all, so there is no cache to keep warm.
	pi.registerProvider("blablador", {
		name: "Blablador",
		baseUrl: BASE_URL,
		apiKey: `$${TOKEN_ENV}`,
		api: "openai-completions",
		streamSimple: streamSimpleRewordAuth,
		images: blabladorImages,
		models,
		async refreshModels(context) {
			// Restore the last online catalog before the network decision. One-shot runs (pi -p,
			// --list-models) resolve --model before any network refresh, so without this they see
			// only the bundled list; the entry is our own published config list. The image rows are
			// re-appended canonically so a store from before image support still gains them.
			if (context.stored?.models.length) {
				models = withImageModels(context.stored.models as unknown as ProviderModelConfig[]);
			}
			if (fetchedAt && Date.now() - fetchedAt < REFRESH_TTL_MS && !context.force) return models;
			if (!context.allowNetwork || context.signal.aborted) return models;
			// resolveToken trims both paths: a key pasted with whitespace is exactly what the
			// gateway 401s on, and the stored credential wins over the env var, matching how pi
			// picks auth. fetchLiveModels enforces MIN_CATALOG, so a shrunken gateway answer
			// lands in the catch and the last good list survives (README "Which models appear").
			const token = resolveToken(context.credential, process.env[TOKEN_ENV]);
			if (!token) return models;
			try {
				// Node fetch has no default timeout: bound discovery so a silent gateway cannot hang the refresh.
				const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
				models = withImageModels(buildModels(await fetchLiveModels(token, AbortSignal.any([context.signal, timeout]))));
				fetchedAt = Date.now();
				// Persist for the next process: the legacy registration wrapper only publishes an
				// in-memory `update`, so without `persist` a one-shot run can never see the live
				// catalog. The store's runtime shape wants provider/baseUrl on each row.
				const persisted = models.map((model) => ({ ...model, provider: "blablador", baseUrl: BASE_URL }));
				await context.publish({ persist: { models: persisted as unknown as AnyModel[] } });
			} catch (error) {
				if (!context.signal.aborted) {
					console.error(`blablador: keeping ${models.length} cached models, /v1/models failed:`, error);
				}
			}
			return models;
		},
	});

	// Registered alongside the provider: a tool, not a model, so it shows in every blablador session.
	pi.registerTool(webSearchTool);
	pi.registerTool(countTokensTool);
	pi.registerTool(rerankTool);
	pi.registerTool(ocrTool);
	pi.registerTool(generateImageTool);
}
