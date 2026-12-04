import type {
  DebugLogger,
  DiscoveryConfig,
  ModelsDevCatalog,
  ProviderConfig,
} from "../types.js";
import {
  asNonNegativeNumber,
  asPositiveNumber,
  firstPositiveNumber,
  isObject,
} from "./utils.js";
import { extractModelsDevTierThreshold } from "./catalogs/models-dev.js";

export const DEFAULT_MAX_CONTEXT = 200_000;
export const DEFAULT_SAFETY_MARGIN = 0.05;

export function resolveMaxContext(
  discoveryCfg: DiscoveryConfig
): number | undefined {
  const raw = discoveryCfg.maxContext;
  if (raw === false || raw === null) return undefined;
  return asPositiveNumber(raw) ?? DEFAULT_MAX_CONTEXT;
}

export function resolveSafetyMargin(discoveryCfg: DiscoveryConfig): number {
  const raw = discoveryCfg.safetyMargin;
  if (raw === false || raw === null) return 0;
  const margin =
    asNonNegativeNumber(raw ?? DEFAULT_SAFETY_MARGIN) ?? DEFAULT_SAFETY_MARGIN;
  return Math.min(margin, 0.5);
}

/**
 * Recorta `limit.input` al umbral del primer tramo de long-context en
 * proveedores declarados en la configuración, respetando overrides manuales.
 */
export function applyCatalogTierWindows(
  providers: Record<string, ProviderConfig>,
  catalog: ModelsDevCatalog,
  debugLog: DebugLogger
): { capped: number; skippedManual: number } {
  let capped = 0;
  let skippedManual = 0;

  for (const [providerKey, providerCatalog] of Object.entries(catalog)) {
    const models = isObject(providerCatalog) ? providerCatalog.models : null;
    if (!isObject(models)) continue;

    const providerCfg = providers[providerKey];
    if (!isObject(providerCfg)) continue;

    const discoveryCfg =
      providerCfg.settings?.modelsDiscovery ??
      providerCfg.options?.modelsDiscovery ??
      {};

    for (const [modelId, model] of Object.entries(models)) {
      const threshold = extractModelsDevTierThreshold(model);
      if (threshold === undefined) continue;

      const existing = isObject(providerCfg.models?.[modelId])
        ? providerCfg.models![modelId]
        : null;
      const window = firstPositiveNumber(
        existing?.limit?.context,
        model?.limit?.context
      );
      if (window === undefined) continue;

      if (existing && firstPositiveNumber(existing.limit?.input) !== undefined) {
        skippedManual++;
        continue;
      }

      const margin = resolveSafetyMargin(discoveryCfg);
      const cap = Math.min(window, Math.floor(threshold * (1 - margin)));
      const output = firstPositiveNumber(
        existing?.limit?.output,
        model?.limit?.output
      );
      if (output === undefined) continue;

      if (!isObject(providerCfg.models)) {
        providerCfg.models = {};
      }

      providerCfg.models[modelId] = {
        name: existing?.name ?? modelId,
        ...(existing ?? {}),
        limit: {
          ...(isObject(existing?.limit) ? existing!.limit : {}),
          context: window,
          input: cap,
          output,
        },
      };

      capped++;
      debugLog(
        `Capped '${providerKey}/${modelId}' input to ${cap} (tier above ${threshold}, window ${window})`
      );
    }
  }

  return { capped, skippedManual };
}
