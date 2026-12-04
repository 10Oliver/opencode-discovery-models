import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import type {
  DebugLogger,
  DiscoveryConfig,
  LiteLLMCatalogEntry,
  NormalizedCost,
} from "../../types.js";
import {
  asNonNegativeNumber,
  asPositiveNumber,
  firstPositiveNumber,
  isObject,
  readJsonFile,
} from "../utils.js";
import { requestJson } from "../http.js";
import { pricesConcord, toPerMillion } from "../pricing.js";
import { normalizeModelCatalogId } from "./models-dev.js";

export const DEFAULT_PRICE_CATALOG_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
export const MAX_PRICE_CATALOG_TIMEOUT_MS = 20_000;
export const DEFAULT_PRICE_TTL_SECONDS = 60 * 60 * 24;
const PRICE_CACHE_VERSION = 5;
const MIN_VALID_ENTRIES = 100;

const PRICE_TIER_KEY_PATTERN =
  /^input_cost_per_token_above_([0-9]+(?:\.[0-9]+)?)k_tokens$/;

const PRICE_MODEL_SUFFIXES = [
  "-thinking",
  "-tiered",
  "-high",
  "-medium",
  "-low",
];

const PRICE_REGIONAL_PREFIXES = new Set([
  "bedrock",
  "aws",
  "azure",
  "azure_ai",
  "vertex_ai",
  "vertex",
  "databricks",
  "snowflake",
  "global",
  "us",
  "eu",
  "au",
  "jp",
  "ap",
  "apac",
]);

interface CachedPriceCatalog {
  version: number;
  platform: string;
  source: string;
  updatedAt: number;
  catalog: Record<string, unknown>;
}

export interface PriceCatalogSettings {
  enabled: boolean;
  url: string;
  timeoutMs: number;
  budgetMs: number;
  ttlSeconds: number;
}

export function getPriceCatalogSettings(
  discoveryCfg: DiscoveryConfig
): PriceCatalogSettings {
  const priceCfg = isObject(discoveryCfg.priceCatalog)
    ? discoveryCfg.priceCatalog
    : {};
  const configuredTtl =
    priceCfg.ttlSeconds == null
      ? DEFAULT_PRICE_TTL_SECONDS
      : priceCfg.ttlSeconds === false || priceCfg.ttlSeconds === 0
        ? 0
        : (asNonNegativeNumber(priceCfg.ttlSeconds) ??
          DEFAULT_PRICE_TTL_SECONDS);

  return {
    enabled: priceCfg.enabled !== false,
    url:
      typeof priceCfg.url === "string" && priceCfg.url.trim()
        ? priceCfg.url.trim()
        : DEFAULT_PRICE_CATALOG_URL,
    timeoutMs: Math.min(
      asPositiveNumber(priceCfg.timeoutMs) ?? MAX_PRICE_CATALOG_TIMEOUT_MS,
      MAX_PRICE_CATALOG_TIMEOUT_MS
    ),
    budgetMs: Math.min(
      asPositiveNumber(priceCfg.budgetMs) ?? MAX_PRICE_CATALOG_TIMEOUT_MS,
      MAX_PRICE_CATALOG_TIMEOUT_MS
    ),
    ttlSeconds: Math.min(configuredTtl, DEFAULT_PRICE_TTL_SECONDS),
  };
}

function getPriceCachePath(): string {
  return path.join(
    os.tmpdir(),
    "opencode-model-discovery",
    `litellm-prices-${process.platform}.json`
  );
}

function isRawPriceCatalog(
  catalog: unknown
): catalog is Record<string, Record<string, unknown>> {
  if (!isObject(catalog)) return false;

  let entries = 0;
  for (const value of Object.values(catalog)) {
    if (!isObject(value)) continue;
    if (
      Object.hasOwn(value, "input_cost_per_token") ||
      Object.hasOwn(value, "output_cost_per_token") ||
      Object.hasOwn(value, "max_input_tokens") ||
      Object.hasOwn(value, "max_output_tokens")
    ) {
      entries += 1;
    }
  }
  return entries >= MIN_VALID_ENTRIES;
}

function readPriceCache(cachePath: string): CachedPriceCatalog | null {
  const cached = readJsonFile<CachedPriceCatalog>(cachePath);
  if (!isObject(cached)) return null;
  if (cached.version !== PRICE_CACHE_VERSION) return null;
  if (cached.platform !== process.platform) return null;
  if (!Number.isFinite(cached.updatedAt)) return null;
  if (!isRawPriceCatalog(cached.catalog)) return null;
  return cached;
}

function writePriceCache(
  cachePath: string,
  catalog: Record<string, unknown>,
  source: string
): boolean {
  let tempPath: string | undefined;
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const payload: CachedPriceCatalog = {
      version: PRICE_CACHE_VERSION,
      platform: process.platform,
      source,
      updatedAt: Date.now(),
      catalog,
    };

    tempPath = `${cachePath}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(payload), "utf8");
    fs.renameSync(tempPath, cachePath);
    return true;
  } catch {
    if (tempPath) {
      try {
        fs.unlinkSync(tempPath);
      } catch {
        // Ignorar errores de limpieza.
      }
    }
    return false;
  }
}

function isPriceFresh(
  cached: CachedPriceCatalog,
  ttlSeconds: number
): boolean {
  if (ttlSeconds <= 0) return false;
  const ageMs = Date.now() - cached.updatedAt;
  return ageMs >= 0 && ageMs <= ttlSeconds * 1000;
}

function rawCatalogToEntries(
  catalog: Record<string, unknown>
): LiteLLMCatalogEntry[] {
  if (!isRawPriceCatalog(catalog)) return [];
  return Object.entries(catalog)
    .filter(([id, value]) => id !== "sample_spec" && isObject(value))
    .map(([id, value]) => ({ ...(value as Record<string, unknown>), id }));
}

export async function loadLiteLLMCatalog(
  settings: PriceCatalogSettings,
  debugLog: DebugLogger
): Promise<LiteLLMCatalogEntry[] | null> {
  if (!settings.enabled) return null;

  const cachePath = getPriceCachePath();
  const cached = readPriceCache(cachePath);

  if (cached && isPriceFresh(cached, settings.ttlSeconds)) {
    const entries = rawCatalogToEntries(cached.catalog);
    debugLog(`Using fresh LiteLLM cache (${entries.length} entries)`);
    return entries;
  }

  debugLog(`Refreshing LiteLLM price catalog from ${settings.url}`);
  try {
    const catalog = await requestJson<Record<string, unknown>>(settings.url, {
      timeoutMs: Math.min(settings.timeoutMs, settings.budgetMs),
    });

    if (!isRawPriceCatalog(catalog)) {
      throw new Error("Downloaded JSON is not a valid LiteLLM price catalog");
    }

    const entries = rawCatalogToEntries(catalog);
    const saved = writePriceCache(cachePath, catalog, settings.url);
    debugLog(
      `Downloaded ${entries.length} LiteLLM entries (cache ${saved ? "updated" : "not written"})`
    );
    return entries;
  } catch (err) {
    if (cached) {
      const entries = rawCatalogToEntries(cached.catalog);
      debugLog(
        `LiteLLM refresh failed; using stale cache (${entries.length} entries): ${(err as Error).message}`
      );
      return entries;
    }
    debugLog(
      `LiteLLM catalog unavailable and no valid cache exists: ${(err as Error).message}`
    );
    return null;
  }
}

function stripModelSuffix(baseId: string): string | null {
  for (const suffix of PRICE_MODEL_SUFFIXES) {
    if (baseId.length > suffix.length && baseId.endsWith(suffix)) {
      return baseId.slice(0, -suffix.length);
    }
  }
  return null;
}

export function scoreCatalogId(
  catalogId: string,
  modelId: string,
  baseId: string
): number | null {
  const stripped = stripModelSuffix(baseId);
  const normCatalog = normalizeModelCatalogId(catalogId);
  const normModel = normalizeModelCatalogId(modelId);
  const normBase = normalizeModelCatalogId(baseId);

  let score: number | null = null;
  if (catalogId === modelId) score = 1000;
  else if (catalogId === baseId) score = 900;
  else if (normCatalog && normCatalog === normModel) score = 850;
  else if (catalogId.endsWith(`/${baseId}`)) score = 800;
  else if (stripped && catalogId === stripped) score = 750;
  else if (stripped && catalogId.endsWith(`/${stripped}`)) score = 700;
  else if (stripped && catalogId.includes(stripped)) score = 600;
  else if (normCatalog && normCatalog === normBase) score = 500;
  else if (catalogId.includes(baseId)) score = 500;

  if (score === null) return null;

  const parts = catalogId.split("/");
  const leaf = parts[parts.length - 1];

  if (parts.length > 2) score -= 60;
  if (PRICE_REGIONAL_PREFIXES.has(parts[0])) score -= 60;
  if (/\d{4}-\d{2}-\d{2}/.test(catalogId)) score -= 40;
  if (leaf.includes(".") && !baseId.includes(".")) score -= 20;

  return score;
}

function catalogEntryToCost(entry: LiteLLMCatalogEntry): NormalizedCost | null {
  const input = asNonNegativeNumber(entry.input_cost_per_token);
  const output = asNonNegativeNumber(entry.output_cost_per_token);
  if (input === undefined || output === undefined) return null;

  const cost: NormalizedCost = {
    input: toPerMillion(input),
    output: toPerMillion(output),
  };

  const cacheRead = asNonNegativeNumber(entry.cache_read_input_token_cost);
  if (cacheRead !== undefined) cost.cache_read = toPerMillion(cacheRead);

  const cacheWrite = asNonNegativeNumber(entry.cache_creation_input_token_cost);
  if (cacheWrite !== undefined) cost.cache_write = toPerMillion(cacheWrite);

  return cost;
}

function extractTierThreshold(entry: LiteLLMCatalogEntry): number | undefined {
  const baseInput = asNonNegativeNumber(entry.input_cost_per_token);
  if (baseInput === undefined) return undefined;

  let threshold: number | undefined;
  for (const [key, value] of Object.entries(entry)) {
    const match = PRICE_TIER_KEY_PATTERN.exec(key);
    if (!match) continue;

    const tokens = asPositiveNumber(Number(match[1]) * 1000);
    if (tokens === undefined) continue;

    const tierInput = asNonNegativeNumber(value);
    if (tierInput === undefined || tierInput <= baseInput) continue;

    if (threshold === undefined || tokens < threshold) {
      threshold = tokens;
    }
  }
  return threshold;
}

export interface LiteLLMMatch {
  id: string;
  cost: NormalizedCost;
  tier?: number;
  context?: number;
  output?: number;
  baseInput?: number;
}

export function pickLiteLLMEntry(
  entries: LiteLLMCatalogEntry[],
  modelId: string,
  options: { gatewayInput?: number; minimumScore?: number } = {}
): LiteLLMMatch | null {
  const baseId = modelId.split("/").pop() ?? modelId;
  const gatewayInput = asNonNegativeNumber(options.gatewayInput);
  const minimumScore = asNonNegativeNumber(options.minimumScore);

  let best: LiteLLMMatch | null = null;
  let bestKey: [number, number, string] | null = null;

  for (const entry of entries) {
    if (!isObject(entry) || typeof entry.id !== "string") continue;

    const score = scoreCatalogId(entry.id, modelId, baseId);
    if (score === null) continue;
    if (minimumScore !== undefined && score < minimumScore) continue;

    const cost = catalogEntryToCost(entry);
    if (!cost) continue;

    if (gatewayInput !== undefined) {
      const entryInput = asNonNegativeNumber(entry.input_cost_per_token);
      if (!pricesConcord(entryInput, gatewayInput)) continue;
    }

    const key: [number, number, string] = [-score, entry.id.length, entry.id];
    const isBetter =
      bestKey === null ||
      key[0] < bestKey[0] ||
      (key[0] === bestKey[0] &&
        (key[1] < bestKey[1] || (key[1] === bestKey[1] && key[2] < bestKey[2])));

    if (isBetter) {
      best = {
        id: entry.id,
        cost,
        tier: extractTierThreshold(entry),
        context: firstPositiveNumber(
          entry.max_input_tokens,
          entry.max_context_tokens
        ),
        output: firstPositiveNumber(
          entry.max_output_tokens,
          entry.max_completion_tokens,
          entry.max_tokens
        ),
        baseInput: asNonNegativeNumber(entry.input_cost_per_token),
      };
      bestKey = key;
    }
  }

  return best;
}

function hasCapabilityMetadata(entry: LiteLLMCatalogEntry): boolean {
  return (
    Array.isArray(entry.supported_modalities) ||
    Array.isArray(entry.reasoning_effort_levels) ||
    entry.supports_image_input === true ||
    entry.supports_vision === true ||
    entry.supports_audio_input === true ||
    entry.supports_video_input === true ||
    entry.supports_pdf_input === true ||
    entry.supports_reasoning !== undefined ||
    entry.supports_adaptive_thinking === true
  );
}

/**
 * Selecciona una entrada de LiteLLM para completar capacidades (modalidades de
 * entrada y niveles de esfuerzo) sin exigir que la entrada publique precios.
 *
 * Si se indica `allowedProviders` (comportamiento estricto compatible con v1),
 * solo acepta coincidencia exacta de `litellm_provider` + `id`.
 */
export function pickLiteLLMCapabilityEntry(
  entries: LiteLLMCatalogEntry[] | null | undefined,
  modelId: string,
  options: { allowedProviders?: string[]; minimumScore?: number } = {}
): LiteLLMCatalogEntry | null {
  if (!Array.isArray(entries) || entries.length === 0) return null;

  const allowedProviders = options.allowedProviders;
  if (Array.isArray(allowedProviders) && allowedProviders.length > 0) {
    const allowedSet = new Set(allowedProviders);
    for (const entry of entries) {
      if (
        isObject(entry) &&
        entry.id === modelId &&
        typeof entry.litellm_provider === "string" &&
        allowedSet.has(entry.litellm_provider)
      ) {
        return entry;
      }
    }
    return null;
  }

  const baseId = modelId.split("/").pop() ?? modelId;
  const minimumScore = asNonNegativeNumber(options.minimumScore) ?? 700;

  let best: LiteLLMCatalogEntry | null = null;
  let bestKey: [number, number, number, string] | null = null;

  for (const entry of entries) {
    if (!isObject(entry) || typeof entry.id !== "string") continue;

    let score = scoreCatalogId(entry.id, modelId, baseId);
    if (score === null) continue;

    if (
      typeof entry.litellm_provider === "string" &&
      PRICE_REGIONAL_PREFIXES.has(entry.litellm_provider) &&
      !PRICE_REGIONAL_PREFIXES.has(entry.id.split("/")[0])
    ) {
      score -= 60;
    }

    if (score < minimumScore) continue;

    const capabilityRank = hasCapabilityMetadata(entry) ? 0 : 1;
    const key: [number, number, number, string] = [
      -score,
      capabilityRank,
      entry.id.length,
      entry.id,
    ];

    const isBetter =
      bestKey === null ||
      key[0] < bestKey[0] ||
      (key[0] === bestKey[0] &&
        (key[1] < bestKey[1] ||
          (key[1] === bestKey[1] &&
            (key[2] < bestKey[2] ||
              (key[2] === bestKey[2] && key[3] < bestKey[3])))));

    if (isBetter) {
      best = entry;
      bestKey = key;
    }
  }

  return best;
}
