import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type {
  DebugLogger,
  DiscoveredModel,
  DiscoveryConfig,
  LiteLLMCatalogEntry,
  ModelsDevCatalog,
  NormalizedCost,
  PriceResolutionResult,
  ProviderConfig,
  RawGatewayModel,
} from "../types.js";
import {
  CACHE_DIR,
  asNonNegativeNumber,
  asPositiveNumber,
  firstPositiveNumber,
  isObject,
  makeDebugLogger,
  readJsonFile,
  resolveEnvReference,
} from "./utils.js";
import { DEFAULT_TIMEOUT_MS, buildModelsUrl, requestJson } from "./http.js";
import { filterRawModels } from "./filter.js";
import {
  TOKENS_PER_MILLION,
  extractCostFields,
  hasZeroBasePrice,
  pricesConcord,
} from "./pricing.js";
import {
  extractModelsDevTierThreshold,
  findModelsDevEntry,
  inferModelsDevProvider,
  modelsDevEntryToCost,
  readModelsDevCatalog,
} from "./catalogs/models-dev.js";
import {
  getPriceCatalogSettings,
  loadLiteLLMCatalog,
  pickLiteLLMEntry,
} from "./catalogs/litellm.js";
import {
  mapRawModelsToDefinitions,
  mergeDiscoveredWithManual,
} from "./model-mapper.js";
import { applyCatalogTierWindows } from "./tiers.js";

const CACHE_VERSION = 2;
const DEFAULT_CACHE_TTL_SECONDS = 0;

interface ProviderCachePayload {
  version: number;
  provider: string;
  baseURL: string;
  fetchedAt: number;
  models: RawGatewayModel[];
}

export interface DiscoveryPluginOptions {
  timeoutMs?: number;
  cacheTTLSeconds?: number;
  debug?: boolean;
  apiKeys?: Record<string, string>;
  tierWindows?: { enabled?: boolean };
}

export interface ProviderDiscoveryReport {
  providerKey: string;
  source: "network" | "fresh-cache" | "stale-cache";
  models: Record<string, DiscoveredModel>;
}

function getCachePath(providerKey: string, baseURL: string): string {
  const safeKey = String(providerKey).replace(/[^a-zA-Z0-9._-]/g, "_");
  const hash = crypto
    .createHash("sha256")
    .update(`${providerKey}:${baseURL}`)
    .digest("hex")
    .slice(0, 12);
  return path.join(CACHE_DIR, `models-${safeKey}-${hash}.json`);
}

function readProviderCache(cachePath: string): ProviderCachePayload | null {
  const cached = readJsonFile<ProviderCachePayload>(cachePath);
  if (!isObject(cached)) return null;
  if (cached.version !== CACHE_VERSION) return null;
  if (!Array.isArray(cached.models)) return null;
  if (!Number.isFinite(cached.fetchedAt)) return null;
  return cached;
}

function writeProviderCache(
  cachePath: string,
  providerKey: string,
  baseURL: string,
  rawModels: RawGatewayModel[]
): void {
  try {
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    const payload: ProviderCachePayload = {
      version: CACHE_VERSION,
      provider: providerKey,
      baseURL,
      fetchedAt: Date.now(),
      models: rawModels,
    };
    const tempPath = `${cachePath}.${process.pid}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tempPath, cachePath);
  } catch {
    // La caché nunca debe impedir que OpenCode inicie.
  }
}

export function extractRawModels(response: unknown): RawGatewayModel[] {
  if (Array.isArray(response)) return response as RawGatewayModel[];
  if (!isObject(response)) return [];

  const res = response as Record<string, unknown>;
  if (Array.isArray(res.data)) return res.data as RawGatewayModel[];
  if (Array.isArray(res.models)) return res.models as RawGatewayModel[];

  if (isObject(res.result)) {
    if (Array.isArray(res.result.data))
      return res.result.data as RawGatewayModel[];
    if (Array.isArray(res.result.models))
      return res.result.models as RawGatewayModel[];
  }

  if (isObject(res.models)) {
    return Object.entries(res.models).map(([id, value]) =>
      isObject(value) ? ({ id, ...value } as RawGatewayModel) : { id }
    );
  }

  return [];
}

function resolveApiKey(
  providerKey: string,
  providerCfg: ProviderConfig,
  discoveryCfg: DiscoveryConfig,
  pluginOptions: DiscoveryPluginOptions
): string | null {
  const settings = providerCfg.settings ?? providerCfg.options;
  return (
    resolveEnvReference(discoveryCfg.apiKey) ??
    resolveEnvReference(settings?.apiKey) ??
    resolveEnvReference(providerCfg.key) ??
    (typeof discoveryCfg.apiKeyEnv === "string" && discoveryCfg.apiKeyEnv
      ? process.env[discoveryCfg.apiKeyEnv] || null
      : null) ??
    resolveEnvReference(pluginOptions.apiKeys?.[providerKey])
  );
}

function resolveMissingPrices(
  rawModels: RawGatewayModel[],
  params: {
    providerKey: string;
    discoveryCfg: DiscoveryConfig;
    debugLog: DebugLogger;
    catalogEntries: LiteLLMCatalogEntry[] | null;
    modelCatalog: ModelsDevCatalog | null;
  }
): PriceResolutionResult {
  const { providerKey, discoveryCfg, debugLog, catalogEntries, modelCatalog } =
    params;

  const settings = getPriceCatalogSettings(discoveryCfg);
  if (!settings.enabled) {
    return {
      costs: {},
      tiers: {},
      contexts: {},
      outputs: {},
      checked: [],
      zeroVerified: [],
    };
  }

  const lookupIds = new Set<string>();
  const zeroPriceIds = new Set<string>();
  const pricedInputs: Record<string, number> = {};

  for (const model of rawModels) {
    const id = model?.id;
    if (typeof id !== "string" || !id) continue;

    const fields = extractCostFields(model, discoveryCfg);
    const hasCompletePrice =
      fields.input !== undefined && fields.output !== undefined;
    const hasZeroPrice = hasZeroBasePrice(model, discoveryCfg);

    if (!hasCompletePrice || hasZeroPrice) lookupIds.add(id);
    if (hasZeroPrice) zeroPriceIds.add(id);
    if (hasCompletePrice && !hasZeroPrice && fields.input !== undefined) {
      pricedInputs[id] = fields.input / TOKENS_PER_MILLION;
    }
  }

  const costs: Record<string, NormalizedCost> = {};
  const tiers: Record<string, number> = {};
  const contexts: Record<string, number> = {};
  const outputs: Record<string, number> = {};
  const checkedIds = new Set<string>();
  const zeroVerifiedIds = new Set<string>();
  const locallyResolvedIds = new Set<string>();

  for (const model of rawModels) {
    const id = model?.id;
    if (typeof id !== "string" || !id) continue;

    const entry = findModelsDevEntry(
      modelCatalog,
      providerKey,
      id,
      discoveryCfg
    );
    if (!entry) continue;

    const cost = modelsDevEntryToCost(entry);
    if (!cost) continue;

    const fields = extractCostFields(model, discoveryCfg);
    const needsPrice = lookupIds.has(id);
    const hasZeroPrice = zeroPriceIds.has(id);
    const priceMatches =
      fields.input !== undefined &&
      pricesConcord(
        fields.input / TOKENS_PER_MILLION,
        cost.input / TOKENS_PER_MILLION
      );

    if (!needsPrice && !priceMatches) continue;

    if (needsPrice) costs[id] = cost;
    if (hasZeroPrice) zeroVerifiedIds.add(id);

    const tier = extractModelsDevTierThreshold(entry.model);
    if (tier !== undefined) tiers[id] = tier;

    const ctx = firstPositiveNumber(
      entry.model.limit?.context,
      entry.model.limit?.input
    );
    if (ctx !== undefined) contexts[id] = ctx;

    const out = firstPositiveNumber(entry.model.limit?.output);
    if (out !== undefined) outputs[id] = out;

    checkedIds.add(id);
    locallyResolvedIds.add(id);
  }

  const pending = [...lookupIds].filter((id) => !locallyResolvedIds.has(id));
  if (pending.length > 0 && Array.isArray(catalogEntries)) {
    for (const id of pending) {
      const match = pickLiteLLMEntry(catalogEntries, id, {
        minimumScore: zeroPriceIds.has(id) ? 700 : undefined,
      });
      if (match?.cost) {
        costs[id] = match.cost;
        checkedIds.add(id);
        if (zeroPriceIds.has(id)) zeroVerifiedIds.add(id);
      }
      if (match?.tier !== undefined) tiers[id] = match.tier;
      if (match?.context !== undefined) contexts[id] = match.context;
      if (match?.output !== undefined) outputs[id] = match.output;
    }
  }

  if (Array.isArray(catalogEntries)) {
    for (const id of Object.keys(pricedInputs)) {
      if (locallyResolvedIds.has(id)) continue;
      const match = pickLiteLLMEntry(catalogEntries, id, {
        gatewayInput: pricedInputs[id],
      });
      if (match?.tier !== undefined) tiers[id] = match.tier;
      if (match?.context !== undefined) contexts[id] = match.context;
      if (match?.output !== undefined) outputs[id] = match.output;
      if (match?.cost) checkedIds.add(id);
    }
  }

  debugLog(
    `Resolved ${Object.keys(costs).length}/${lookupIds.size} missing prices; ${Object.keys(tiers).length} long-context tiers`
  );

  return {
    costs,
    tiers,
    contexts,
    outputs,
    checked: [...checkedIds],
    zeroVerified: [...zeroVerifiedIds],
  };
}

export async function runDiscoveryForProviders(
  providers: Record<string, ProviderConfig>,
  pluginOptions: DiscoveryPluginOptions = {}
): Promise<ProviderDiscoveryReport[]> {
  const globalTimeoutMs =
    asPositiveNumber(pluginOptions.timeoutMs) ?? DEFAULT_TIMEOUT_MS;
  const globalCacheTTLSeconds =
    asNonNegativeNumber(pluginOptions.cacheTTLSeconds) ??
    DEFAULT_CACHE_TTL_SECONDS;
  const globalDebug = pluginOptions.debug === true;
  const tierWindowsEnabled = pluginOptions.tierWindows?.enabled !== false;

  const modelCatalog = readModelsDevCatalog();
  if (tierWindowsEnabled && modelCatalog) {
    applyCatalogTierWindows(
      providers,
      modelCatalog,
      makeDebugLogger(globalDebug, "tier-windows")
    );
  }

  interface ProviderWork {
    providerKey: string;
    providerCfg: ProviderConfig;
    discoveryCfg: DiscoveryConfig;
    debugLog: DebugLogger;
    source: "network" | "fresh-cache" | "stale-cache";
    filteredRawModels: RawGatewayModel[];
  }

  const workList: ProviderWork[] = [];

  for (const [providerKey, providerCfg] of Object.entries(providers)) {
    if (!isObject(providerCfg)) continue;

    const settings = providerCfg.settings ?? providerCfg.options;
    const baseURL = settings?.baseURL;
    if (typeof baseURL !== "string" || !baseURL) continue;

    const rawDiscoveryCfg = isObject(settings?.modelsDiscovery)
      ? (settings!.modelsDiscovery as DiscoveryConfig)
      : {};
    if (rawDiscoveryCfg.enabled === false) continue;

    const inferred = inferModelsDevProvider(baseURL);
    const discoveryCfg: DiscoveryConfig =
      rawDiscoveryCfg.modelsDevProvider == null && inferred
        ? { ...rawDiscoveryCfg, modelsDevProvider: inferred }
        : rawDiscoveryCfg;

    const debug =
      discoveryCfg.debug === true ||
      (discoveryCfg.debug !== false && globalDebug);
    const debugLog = makeDebugLogger(debug, providerKey);

    const cacheCfg = isObject(discoveryCfg.cache) ? discoveryCfg.cache : {};
    const cacheEnabled = cacheCfg.enabled !== false;
    const ttlSeconds =
      asNonNegativeNumber(cacheCfg.ttlSeconds) ?? globalCacheTTLSeconds;
    const staleIfError =
      typeof cacheCfg.staleIfError === "boolean" ? cacheCfg.staleIfError : true;

    const cachePath = getCachePath(providerKey, baseURL);
    const cached = cacheEnabled ? readProviderCache(cachePath) : null;

    let rawModels: RawGatewayModel[] | null = null;
    let source: "network" | "fresh-cache" | "stale-cache" = "network";

    const isFresh =
      cached !== null &&
      ttlSeconds > 0 &&
      Date.now() - cached.fetchedAt <= ttlSeconds * 1000;

    if (cacheEnabled && isFresh) {
      rawModels = cached.models;
      source = "fresh-cache";
    } else {
      const apiKey = resolveApiKey(
        providerKey,
        providerCfg,
        discoveryCfg,
        pluginOptions
      );
      const modelsUrl = buildModelsUrl(baseURL, discoveryCfg.endpoint);
      const timeoutMs =
        asPositiveNumber(discoveryCfg.providerTimeoutMs) ??
        asPositiveNumber(discoveryCfg.timeoutMs) ??
        globalTimeoutMs;

      try {
        debugLog(`Fetching ${modelsUrl}`);
        const response = await requestJson(modelsUrl, {
          apiKey,
          timeoutMs,
          headers: isObject(discoveryCfg.headers) ? discoveryCfg.headers : {},
          authHeader: discoveryCfg.authHeader ?? "Authorization",
          authScheme:
            discoveryCfg.authScheme === null
              ? ""
              : (discoveryCfg.authScheme ?? "Bearer"),
        });

        const fetched = extractRawModels(response);
        if (fetched.length === 0) {
          throw new Error("Models endpoint returned no usable models");
        }
        rawModels = fetched;
        source = "network";
        if (cacheEnabled) {
          writeProviderCache(cachePath, providerKey, baseURL, rawModels);
        }
      } catch (err) {
        debugLog(`Discovery failed: ${(err as Error).message}`);
        if (cacheEnabled && staleIfError && cached && cached.models.length > 0) {
          rawModels = cached.models;
          source = "stale-cache";
        }
      }
    }

    if (!rawModels || rawModels.length === 0) continue;

    const filteredRawModels = filterRawModels(
      rawModels,
      discoveryCfg,
      debugLog,
      { providerKey, providerCfg, allProviders: providers }
    );
    if (filteredRawModels.length === 0) continue;

    workList.push({
      providerKey,
      providerCfg,
      discoveryCfg,
      debugLog,
      source,
      filteredRawModels,
    });
  }

  // Cargar catálogo LiteLLM una sola vez por configuración compartida.
  const catalogCache = new Map<string, LiteLLMCatalogEntry[] | null>();
  for (const work of workList) {
    const settings = getPriceCatalogSettings(work.discoveryCfg);
    if (!settings.enabled) continue;
    const key = JSON.stringify(settings);
    if (!catalogCache.has(key)) {
      catalogCache.set(
        key,
        await loadLiteLLMCatalog(settings, work.debugLog)
      );
    }
  }

  const reports: ProviderDiscoveryReport[] = [];

  for (const work of workList) {
    const settings = getPriceCatalogSettings(work.discoveryCfg);
    const catalogEntries = settings.enabled
      ? (catalogCache.get(JSON.stringify(settings)) ?? null)
      : null;

    const resolution = resolveMissingPrices(work.filteredRawModels, {
      providerKey: work.providerKey,
      discoveryCfg: work.discoveryCfg,
      debugLog: work.debugLog,
      catalogEntries,
      modelCatalog,
    });

    const discovered = mapRawModelsToDefinitions(
      work.filteredRawModels,
      work.discoveryCfg,
      resolution,
      work.debugLog,
      {
        providerKey: work.providerKey,
        catalogEntries,
        modelCatalog,
        manualModels: work.providerCfg.models,
      }
    );

    if (Object.keys(discovered).length === 0) continue;

    work.providerCfg.models = mergeDiscoveredWithManual(
      discovered,
      work.providerCfg.models
    );

    reports.push({
      providerKey: work.providerKey,
      source: work.source,
      models: work.providerCfg.models,
    });
  }

  return reports;
}
