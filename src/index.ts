import path from "node:path";
import os from "node:os";
import type { ProviderConfig } from "./types.js";
import {
  type DiscoveryPluginOptions,
  runDiscoveryForProviders,
} from "./core/discovery.js";
import { isObject, readJsonFile, resolveEnvReference } from "./core/utils.js";

/**
 * Definición mínima del contrato de `@opencode/plugin` v2 para compilar
 * sin acoplamiento rígido cuando el paquete se inyecta desde el runtime
 * de OpenCode 2.
 */
interface ProviderListEntry {
  provider: ProviderConfig & { id: string };
  models?: Record<string, unknown>;
}

interface ProviderTransformApi {
  list: () => ProviderListEntry[];
  get: (id: string) => ProviderListEntry | undefined;
  add: (provider: ProviderConfig & { id: string }) => void;
  update: (id: string, patch: Partial<ProviderConfig>) => void;
  remove: (id: string) => void;
  models: {
    set?: (providerId: string, modelId: string, model: unknown) => void;
    update?: (providerId: string, modelId: string, patch: unknown) => void;
    remove?: (providerId: string, modelId: string) => void;
    [key: string]: unknown;
  };
}

interface OpenCodeV2PluginContext {
  provider?: {
    transform?: (
      fn: (api: ProviderTransformApi) => Promise<void> | void
    ) => Promise<void> | void;
  };
  model?: {
    list?: () => Promise<unknown[]> | unknown[];
    transform?: (fn: (api: any) => Promise<void> | void) => Promise<void> | void;
  };
  options?: DiscoveryPluginOptions;
}

interface OpenCodeV2PluginDefinition {
  id: string;
  setup: (ctx: OpenCodeV2PluginContext) => Promise<void | (() => void)>;
}

const pluginDefinition: OpenCodeV2PluginDefinition = {
  id: "opencode-model-discovery",
  async setup(ctx) {
    const pluginOptions: DiscoveryPluginOptions = isObject(ctx?.options)
      ? (ctx.options as DiscoveryPluginOptions)
      : {};

    if (ctx?.provider?.transform) {
      // Cargar proveedores custom con modelsDiscovery.enabled=true desde opencode.json
      // y ejecutar el discovery de forma asíncrona ANTES del transform síncrono de Immer.
      const globalCfg = readJsonFile<Record<string, unknown>>(
        path.join(os.homedir(), ".config", "opencode", "opencode.json")
      );
      const cfgProviders = isObject(globalCfg?.providers)
        ? (globalCfg.providers as Record<string, ProviderConfig>)
        : {};

      const providersMap: Record<string, ProviderConfig> = {};
      for (const [id, cfg] of Object.entries(cfgProviders)) {
        if (!isObject(cfg)) continue;
        const settings = cfg.settings ?? cfg.options;
        const discoveryCfg = settings?.modelsDiscovery;
        if (!isObject(discoveryCfg) || discoveryCfg.enabled !== true) {
          continue;
        }
        providersMap[id] = {
          ...cfg,
          models: isObject(cfg.models) ? { ...cfg.models } : {},
        };
      }

      const reports =
        Object.keys(providersMap).length > 0
          ? await runDiscoveryForProviders(providersMap, pluginOptions)
          : [];

      if (reports.length === 0) return;

      await ctx.provider.transform((api: ProviderTransformApi) => {
        const existingIds = new Set(
          api
            .list()
            .map((entry) => entry?.provider?.id)
            .filter((id): id is string => typeof id === "string" && id.length > 0)
        );

        for (const report of reports) {
          const providerCfg = providersMap[report.providerKey];
          const providerPackage =
            providerCfg.package ??
            providerCfg.npm ??
            "@opencode/ai/providers/openai-compatible";
          const providerSettings = structuredClone(
            providerCfg.settings ?? providerCfg.options ?? {}
          );
          if (typeof providerSettings.apiKey === "string") {
            const resolvedKey = resolveEnvReference(providerSettings.apiKey);
            if (resolvedKey) providerSettings.apiKey = resolvedKey;
          }

          const modelsArray = Object.entries(report.models).map(
            ([modelId, model]) => {
              const variants = model.variants
                ? Object.entries(model.variants).map(([id, settings]) => ({
                    id,
                    settings,
                  }))
                : [];

              const cost = model.cost
                ? [
                    {
                      input: model.cost.input,
                      output: model.cost.output,
                      cache: {
                        read: model.cost.cache_read ?? 0,
                        write: model.cost.cache_write ?? 0,
                      },
                    },
                  ]
                : [];

              const capabilities = {
                tools: model.capabilities?.tool_calling ?? true,
                input: model.modalities?.input ?? ["text"],
                output: model.modalities?.output ?? ["text"],
                temperature: true,
                ...(model.reasoning ? { reasoning: true } : {}),
              };

              return {
                id: modelId,
                modelID: modelId,
                providerID: report.providerKey,
                type: "chat",
                name: model.name,
                package: providerPackage,
                settings: structuredClone(providerSettings),
                capabilities,
                variants,
                time: { released: Date.now() },
                cost,
                status: "active",
                enabled: true,
                ...(model.limit ? { limit: model.limit } : {}),
              };
            }
          );

          if (
            !existingIds.has(report.providerKey) &&
            typeof api.add === "function"
          ) {
            (api.add as Function)({
              info: {
                id: report.providerKey,
                name: providerCfg.name ?? report.providerKey,
                activation: "enabled",
                package: providerPackage,
                settings: structuredClone(providerSettings),
              },
              models: structuredClone(modelsArray),
            });
          } else if (typeof api.models?.set === "function") {
            (api.models.set as Function)(
              report.providerKey,
              structuredClone(modelsArray)
            );
          }
        }
      });
    }
  },
};

export default pluginDefinition;
export { runDiscoveryForProviders };
export * from "./types.js";
