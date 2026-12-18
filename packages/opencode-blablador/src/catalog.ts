/**
 * OpenCode adapter over blablador-core.
 *
 * The catalog, family/effort maps, live merge, token normalization and output cap all live in the
 * shared core so pi-blablador and this plugin cannot drift. This file re-exports that surface and
 * adds the OpenCode-specific pieces: turning a model's effort map into `variants`, and the image
 * models OpenCode exposes outside the session picker.
 */

export {
  BASE_URL,
  DEFAULT_OCR_MODEL,
  DEFAULT_RERANK_MODEL,
  EFFORT,
  FALLBACK_MODELS,
  MAX_OCR_IMAGE_BYTES,
  MAX_OUTPUT,
  MIN_CATALOG,
  NOT_CHAT,
  TOKEN_ENV,
  VISION,
  displayName,
  familyOf,
  fetchLiveModels,
  imageDataUrl,
  ocr,
  outputCap,
  rerank,
  resolveToken,
  webSearch,
  supportsVision,
  tokenize,
  type CatalogModel,
  type EffortMap,
  type Level,
  type RemoteModel,
  type SearchResult,
  type TokenCount,
} from "blablador-core";

import { EFFORT, familyOf, type CatalogModel, type Level, type EffortMap } from "blablador-core";

export interface ModelVariant {
  readonly id: Level;
  readonly reasoningEffort: string;
}

/**
 * Non-chat image models OpenCode exposes through its image-model API, not the session picker.
 * shortcut: static list, because /v1/models carries no capability metadata and NOT_CHAT filters
 * these ids out of discovery; reconcile against a live images probe when an alias appears or drops.
 */
export const IMAGE_MODELS = [
  { id: "alias-flux2", name: "FLUX.2-dev (alias-flux2)" },
  { id: "alias-image", name: "Qwen-Image-2.1 (alias-image)" },
] as const;

/**
 * OpenCode variants for a model. IDs are the user-facing levels; settings carry the value the
 * family's backend accepts, which the native OpenAI-compatible driver lowers to `reasoning_effort`.
 * A family with no reasoning (`EFFORT[family] === null`) advertises no variants.
 */
export function variantsFor(model: Pick<CatalogModel, "id" | "root">): ModelVariant[] {
  const effort: EffortMap | null | undefined = EFFORT[familyOf(model.id, model.root)];
  if (!effort) return [];
  // A null level means the backend rejects that word; offering it would 400 on selection.
  return (Object.entries(effort) as Array<[Level, string | null]>)
    .filter((entry): entry is [Level, string] => typeof entry[1] === "string")
    .map(([id, reasoningEffort]) => ({
      id,
      reasoningEffort,
    }));
}
