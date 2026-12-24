/**
 * Type surface of blablador-core. Keep in sync with index.js; test/logic.test.mjs checks that
 * every declared value export exists at runtime.
 */

export declare const BASE_URL: string;
export declare const TOKEN_ENV: string;
export declare const SEARCH_URL: string;
export declare const DEFAULT_CONTEXT: number;
export declare const MAX_OUTPUT: number;
export declare const MIN_CATALOG: number;
export declare const NOT_CHAT: RegExp;
export declare const EXTRA_CHAT: ReadonlySet<string>;
export declare const VISION: ReadonlySet<string>;
export declare const ROOTS: Readonly<Record<string, { readonly contextWindow: number; readonly vision?: boolean }>>;

/** One deployment route behind an alias, from the gateway's `router_instances`. */
export interface CatalogRoute {
  readonly root: string | null;
  readonly contextWindow: number;
}

/** One catalog row: what both hosts map into their own model shapes. */
export interface CatalogModel {
  readonly id: string;
  readonly root: string | null;
  readonly contextWindow: number;
  /** Distinct deployment routes when the alias spans more than one (or diverges from `root`). */
  readonly routes?: readonly CatalogRoute[];
  /** Raw top-level max_model_len when it differs from the effective route window. */
  readonly topLevelContextWindow?: number;
}

/** One backend route in a gateway model entry's `router_instances`. */
export interface RemoteRouterInstance {
  readonly endpoint_id?: string;
  readonly metadata?: {
    readonly root?: string | null;
    readonly max_model_len?: number | null;
    readonly backend_instances?: readonly {
      readonly client_id?: string;
      readonly metadata?: { readonly root?: string | null; readonly max_model_len?: number | null };
    }[];
  };
}

/** A /v1/models entry as the gateway reports it (sparse: most fields are missing). */
export interface RemoteModel {
  readonly id: string;
  readonly root?: string | null;
  readonly max_model_len?: number | null;
  readonly max_input_tokens?: number | null;
  readonly router_instances?: readonly RemoteRouterInstance[];
}

/** User-facing reasoning level. OpenCode labels "off" as "none"; pi's own name for it is "off". */
export type Level = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type EffortMap = Partial<Record<Level, string | null>>;

export declare const FALLBACK_MODELS: readonly CatalogModel[];
export declare const EFFORT: Record<string, EffortMap | null>;

export declare function familyOf(id: string, root?: string | null): string;
/** Seed-vs-live drift: dead seed ids, new live ids, moved roots/windows, ids with no family match. */
export declare function diffCatalog(
  seed: readonly CatalogModel[],
  live: readonly CatalogModel[],
): {
  seedDead: string[];
  added: string[];
  windowChanged: { id: string; seed: number; live: number }[];
  rootChanged: { id: string; seed: string | null; live: string | null }[];
  familyGaps: string[];
};
/** Named chat policy row, or "default"; rate policy is maintained manually. */
export declare function rateBucket(id: string): string;
export declare function supportsVision(model: Pick<CatalogModel, "id" | "root" | "routes">): boolean;
/** True when this deployment (or rootless id) has a recorded true-or-false vision decision. */
export declare function visionRecorded(model: Pick<CatalogModel, "id" | "root" | "routes">): boolean;
export declare function displayName(model: CatalogModel): string;
export declare function outputCap(contextWindow: number): number;

/** pi's stored credential, OpenCode's connection credential, or undefined. */
export type ResolvedCredential =
  | { type: "key"; key: string }
  | { type: "api_key"; key?: string }
  | { type: string }
  | undefined;

export declare function resolveToken(
  credential: ResolvedCredential,
  envToken?: string,
): string | undefined;

export declare function mergeLiveModels(data: readonly RemoteModel[]): CatalogModel[];
export declare function fetchLiveModels(token: string, signal?: AbortSignal): Promise<CatalogModel[]>;

/** One SearXNG result, normalized for the host tool/websearch shapes. */
export interface SearchResult {
  readonly title: string;
  readonly url: string;
  readonly content: string;
  /** Publication time in ms, when SearXNG reports one. */
  readonly published?: number;
}

export declare function webSearch(
  query: string,
  options?: { categories?: string; signal?: AbortSignal },
): Promise<readonly SearchResult[]>;
/** The result of a /tokenize call: how many tokens, and the model's context ceiling. */
export interface TokenCount {
  readonly count?: number;
  readonly maxModelLen?: number;
}

export declare function tokenize(
  model: string,
  prompt: string,
  token: string,
  signal?: AbortSignal,
): Promise<TokenCount>;

/** The gateway's default reranker alias (the guide's model); a second alias, alias-qwen3-8b-reranking, exists. */
export declare const DEFAULT_RERANK_MODEL: string;

/** One reranked document: its position in the input array and the gateway's relevance score. */
export interface RerankResult {
  readonly index: number;
  readonly score: number;
}

/** The answer of a /v1/rerank call, in the order the gateway returns it. */
export interface RerankResponse {
  readonly results: readonly RerankResult[];
}

export declare function rerank(
  query: string,
  documents: readonly string[],
  token: string,
  model?: string,
  signal?: AbortSignal,
): Promise<RerankResponse>;

/** The gateway's OCR alias (LightOnOCR-3-4B), reached through chat completions with an image. */
export declare const DEFAULT_OCR_MODEL: string;
/** Maximum image size accepted by the OCR tool: 20 MiB. */
export declare const MAX_OCR_IMAGE_BYTES: number;
/** Wrap PNG, JPEG, GIF or WebP bytes as a data URL; undefined for other bytes. */
export declare function imageDataUrl(bytes: Uint8Array): string | undefined;
/** Extract text from an image data URL with Blablador OCR; returns Markdown/text. */
export declare function ocr(image: string, token: string, signal?: AbortSignal): Promise<string>;
