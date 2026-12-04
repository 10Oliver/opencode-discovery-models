import path from "node:path";
import type {
  DiscoveryConfig,
  ModelsDevCatalog,
  ModelsDevModel,
  NormalizedCost,
} from "../../types.js";
import {
  XDG_CACHE_HOME,
  asNonNegativeNumber,
  asPositiveNumber,
  isObject,
  readJsonFile,
} from "../utils.js";

export function getCatalogCachePath(): string {
  return path.join(XDG_CACHE_HOME, "opencode", "models.json");
}

export function readModelsDevCatalog(): ModelsDevCatalog | null {
  const catalog = readJsonFile<ModelsDevCatalog>(getCatalogCachePath());
  return isObject(catalog) ? catalog : null;
}

export function normalizeModelCatalogId(modelId: unknown): string {
  if (typeof modelId !== "string") return "";

  const leaf = modelId
    .split("/")
    .filter(Boolean)
    .pop()
    ?.replace(/@default$/i, "")
    .replace(/(\d+)-(\d+)(?=-|$)/g, "$1.$2");

  return (leaf ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function inferModelsDevProvider(baseURL: string): string | undefined {
  try {
    const url = new URL(baseURL);
    if (
      /(^|\.)opencode\.ai$/i.test(url.hostname) &&
      /\/inference\/go(?:\/|$)/i.test(url.pathname)
    ) {
      return "opencode-go";
    }
  } catch {
    // URL inválida no debe interrumpir el resto del discovery.
  }
  return undefined;
}

function modelsDevProviderIds(
  catalog: ModelsDevCatalog,
  providerKey: string,
  modelId: string,
  discoveryCfg: DiscoveryConfig
): string[] {
  const providers = Object.keys(catalog);
  const configured = discoveryCfg.modelsDevProvider;
  const requested = Array.isArray(configured)
    ? configured.filter((v): v is string => typeof v === "string")
    : typeof configured === "string"
      ? [configured]
      : [];

  if (requested.length > 0) {
    return requested.filter((id) => providers.includes(id));
  }

  const normalizeProviderId = (id: string) =>
    id.toLowerCase().replace(/[^a-z0-9]/g, "");
  const providerKeyNorm = normalizeProviderId(providerKey);
  const exact = providers.filter(
    (id) => normalizeProviderId(id) === providerKeyNorm
  );
  if (exact.length > 0) return exact;

  const modelParts = String(modelId).split("/").filter(Boolean);
  for (let end = modelParts.length - 1; end > 0; end--) {
    const routePrefix = modelParts.slice(0, end).join("/");
    const routeMatches = providers.filter(
      (id) => normalizeProviderId(id) === normalizeProviderId(routePrefix)
    );
    if (routeMatches.length > 0) return routeMatches;
  }

  const routePrefix = modelParts.slice(0, -1).join("/");
  if (/vertex/i.test(`${providerKey}/${routePrefix}`)) {
    const isAnthropic = /claude/i.test(modelId);
    return providers
      .filter((id) => id.startsWith("google-vertex"))
      .sort((a, b) => {
        if (isAnthropic) {
          const aAnth = a.includes("anthropic");
          const bAnth = b.includes("anthropic");
          if (aAnth !== bAnth) return aAnth ? -1 : 1;
        }
        return a.localeCompare(b);
      });
  }

  return [];
}

export function findModelsDevEntry(
  catalog: ModelsDevCatalog | null,
  providerKey: string,
  modelId: string,
  discoveryCfg: DiscoveryConfig = {}
): { providerId: string; id: string; model: ModelsDevModel } | null {
  if (!catalog) return null;
  const normalizedId = normalizeModelCatalogId(modelId);
  if (!normalizedId) return null;

  for (const providerId of modelsDevProviderIds(
    catalog,
    providerKey,
    modelId,
    discoveryCfg
  )) {
    const models = catalog[providerId]?.models;
    if (!isObject(models)) continue;

    for (const [id, model] of Object.entries(models)) {
      if (!isObject(model)) continue;

      const candidates = [id, model.id, model.canonical_model_id];
      if (
        candidates.some(
          (candidate) => normalizeModelCatalogId(candidate) === normalizedId
        )
      ) {
        return { providerId, id, model };
      }
    }
  }

  return null;
}

const CANONICAL_CAPABILITY_PROVIDERS = [
  "anthropic",
  "openai",
  "google",
  "xai",
  "deepseek",
  "mistral",
  "meta",
  "cohere",
  "qwen",
  "amazon-bedrock",
  "opencode",
];

function matchModelsDevProviderModel(
  models: Record<string, ModelsDevModel>,
  modelId: string,
  baseId: string,
  normalizedId: string
): { id: string; model: ModelsDevModel } | null {
  let normalizedMatch: { id: string; model: ModelsDevModel } | null = null;

  for (const [id, model] of Object.entries(models)) {
    if (!isObject(model)) continue;

    const candidates = [id, model.id, model.canonical_model_id];
    if (
      candidates.some(
        (candidate) =>
          typeof candidate === "string" &&
          (candidate === modelId || candidate === baseId)
      )
    ) {
      return { id, model };
    }

    if (
      normalizedMatch === null &&
      candidates.some(
        (candidate) => normalizeModelCatalogId(candidate) === normalizedId
      )
    ) {
      normalizedMatch = { id, model };
    }
  }

  return normalizedMatch;
}

/**
 * Busca una entrada en models.dev para completar capacidades (modalidades de
 * entrada y niveles de esfuerzo) cuando el gateway no las publica.
 *
 * Primero intenta el proveedor específico (`findModelsDevEntry`); si el gateway
 * agrega múltiples proveedores bajo un solo nombre (p. ej. OmniRoute), busca en
 * proveedores canónicos y luego en el resto del catálogo por ID exacto o
 * normalizado.
 */
export function findModelsDevCapabilityEntry(
  catalog: ModelsDevCatalog | null,
  providerKey: string,
  modelId: string,
  discoveryCfg: DiscoveryConfig = {}
): { providerId: string; id: string; model: ModelsDevModel } | null {
  if (!catalog) return null;

  const direct = findModelsDevEntry(catalog, providerKey, modelId, discoveryCfg);
  if (direct) return direct;

  const normalizedId = normalizeModelCatalogId(modelId);
  if (!normalizedId) return null;

  const baseId = modelId.split("/").filter(Boolean).pop() ?? modelId;
  const allProviders = Object.keys(catalog);
  const canonicalSet = new Set(CANONICAL_CAPABILITY_PROVIDERS);
  const orderedProviders = [
    ...CANONICAL_CAPABILITY_PROVIDERS.filter((id) => allProviders.includes(id)),
    ...allProviders.filter((id) => !canonicalSet.has(id)).sort(),
  ];

  for (const providerId of orderedProviders) {
    const models = catalog[providerId]?.models;
    if (!isObject(models)) continue;

    const match = matchModelsDevProviderModel(
      models,
      modelId,
      baseId,
      normalizedId
    );
    if (match) {
      return { providerId, id: match.id, model: match.model };
    }
  }

  return null;
}

export function modelsDevEntryToCost(
  entry: { model: ModelsDevModel } | null
): NormalizedCost | null {
  const source = entry?.model?.cost;
  if (!isObject(source)) return null;

  const input = asNonNegativeNumber(source.input);
  const output = asNonNegativeNumber(source.output);
  if (input === undefined || output === undefined) return null;

  const cost: NormalizedCost = { input, output };
  const cacheRead = asNonNegativeNumber(source.cache_read);
  if (cacheRead !== undefined) cost.cache_read = cacheRead;

  const cacheWrite = asNonNegativeNumber(source.cache_write);
  if (cacheWrite !== undefined) cost.cache_write = cacheWrite;

  return cost;
}

export function extractModelsDevTierThreshold(
  model: ModelsDevModel | undefined
): number | undefined {
  const tiers = isObject(model?.cost) ? model!.cost!.tiers : null;
  if (!Array.isArray(tiers)) return undefined;

  const baseInput = asNonNegativeNumber(model?.cost?.input);
  if (baseInput === undefined) return undefined;

  let threshold: number | undefined;
  for (const tier of tiers) {
    if (!isObject(tier?.tier) || tier.tier.type !== "context") continue;
    const size = asPositiveNumber(tier.tier.size);
    if (size === undefined) continue;

    const tierInput = asNonNegativeNumber(tier.input);
    if (tierInput === undefined || tierInput <= baseInput) continue;

    if (threshold === undefined || size < threshold) {
      threshold = size;
    }
  }

  return threshold;
}
