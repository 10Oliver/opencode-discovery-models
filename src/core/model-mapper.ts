import type {
  DebugLogger,
  DiscoveredModel,
  DiscoveryConfig,
  LiteLLMCatalogEntry,
  ModelsDevCatalog,
  ModelsDevModel,
  NormalizedCost,
  PriceResolutionResult,
  RawGatewayModel,
} from "../types.js";
import {
  asPositiveNumber,
  deepMerge,
  firstPositiveNumber,
  isObject,
} from "./utils.js";
import { extractCost, extractCostFields } from "./pricing.js";
import { resolveMaxContext, resolveSafetyMargin } from "./tiers.js";
import { findModelsDevCapabilityEntry } from "./catalogs/models-dev.js";
import { pickLiteLLMCapabilityEntry } from "./catalogs/litellm.js";

export interface MapRawModelsContext {
  providerKey?: string;
  catalogEntries?: LiteLLMCatalogEntry[] | null;
  modelCatalog?: ModelsDevCatalog | null;
  manualModels?: Record<string, DiscoveredModel>;
}

const INPUT_MODALITY_FLAGS: Record<string, string[]> = {
  image: ["supports_image_input", "supports_vision"],
  audio: ["supports_audio_input"],
  video: ["supports_video_input"],
  pdf: ["supports_pdf_input"],
};

type CatalogFallbackMode =
  | { kind: "disabled" }
  | { kind: "litellm-strict"; providers: string[] }
  | { kind: "auto" };

function parseCatalogFallbackOption(
  value: string | string[] | boolean | undefined
): CatalogFallbackMode {
  if (value === false) return { kind: "disabled" };
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed
      ? { kind: "litellm-strict", providers: [trimmed] }
      : { kind: "auto" };
  }
  if (Array.isArray(value)) {
    const providers = value
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim());
    return providers.length > 0
      ? { kind: "litellm-strict", providers }
      : { kind: "auto" };
  }
  return { kind: "auto" };
}

function normalizeModalities(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const result = [
    ...new Set(
      value
        .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        .map((v) => v.trim().toLowerCase())
    ),
  ];
  return result.length > 0 ? result : undefined;
}

function getGatewayInputModalitySupport(
  model: RawGatewayModel,
  type: string,
  flags: string[]
): boolean | undefined {
  const inputCapability = model.capabilities?.[`${type}_input`];
  const candidates: unknown[] = [
    isObject(inputCapability) ? inputCapability.supported : undefined,
    ...flags.flatMap((flag) => [model[flag], model.capabilities?.[flag]]),
    type === "image" ? model.capabilities?.vision : undefined,
  ];
  return candidates.find((value): value is boolean => typeof value === "boolean");
}

export function getCatalogInputModalities(
  model: RawGatewayModel,
  entry: LiteLLMCatalogEntry
): string[] | undefined {
  const declared = normalizeModalities(entry.supported_modalities);
  const inputs = new Set<string>(
    declared?.filter(
      (type) => type === "text" || Object.hasOwn(INPUT_MODALITY_FLAGS, type)
    )
  );

  for (const [type, flags] of Object.entries(INPUT_MODALITY_FLAGS)) {
    const gatewaySupport = getGatewayInputModalitySupport(model, type, flags);
    if (gatewaySupport === false) {
      inputs.delete(type);
    } else if (
      gatewaySupport === true ||
      flags.some((flag) => entry[flag] === true)
    ) {
      inputs.add(type);
    }
  }

  if (inputs.size === 0) return undefined;
  if (!declared && (entry.mode === "chat" || entry.mode === "responses")) {
    return ["text", ...inputs];
  }

  return [...inputs];
}

function getModelsDevInputModalities(
  model: RawGatewayModel,
  modelsDevModel: ModelsDevModel
): string[] | undefined {
  const declared = normalizeModalities(modelsDevModel.modalities?.input);
  const inputs = new Set<string>(
    declared?.filter(
      (type) => type === "text" || Object.hasOwn(INPUT_MODALITY_FLAGS, type)
    )
  );

  for (const [type, flags] of Object.entries(INPUT_MODALITY_FLAGS)) {
    const gatewaySupport = getGatewayInputModalitySupport(model, type, flags);
    if (gatewaySupport === false) {
      inputs.delete(type);
    } else if (gatewaySupport === true) {
      inputs.add(type);
    }
  }

  if (inputs.size === 0) return undefined;
  return [...inputs];
}

function getGatewayFlagInputModalities(
  model: RawGatewayModel
): string[] | undefined {
  const supported: string[] = [];
  for (const [type, flags] of Object.entries(INPUT_MODALITY_FLAGS)) {
    if (getGatewayInputModalitySupport(model, type, flags) === true) {
      supported.push(type);
    }
  }
  return supported.length > 0 ? ["text", ...supported] : undefined;
}

export function normalizeEffortTiers(values: unknown): string[] {
  if (!Array.isArray(values)) return [];

  return [
    ...new Set(
      values
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter((value) => value.length > 0 && value !== "default")
    ),
  ];
}

/**
 * Extrae los niveles de esfuerzo publicados directamente por el gateway.
 *
 * - `string[]` (vacío): el gateway indicó explícitamente que no soporta
 *   esfuerzo/razonamiento (no se debe usar respaldo de catálogo).
 * - `string[]` (no vacío): niveles publicados por el gateway.
 * - `undefined`: el gateway no publicó niveles y admite respaldo de catálogo.
 */
export function getGatewayEffortTiers(
  model: RawGatewayModel
): string[] | undefined {
  const effort = model.capabilities?.effort;
  const reasoningCap = model.capabilities?.reasoning;

  if (
    (isObject(effort) && effort.supported === false) ||
    reasoningCap === false ||
    (isObject(reasoningCap) && reasoningCap.supported === false) ||
    model.supports_reasoning === false ||
    model.reasoning === false
  ) {
    return [];
  }

  const candidates: unknown[] = [
    model.capabilities?.effort_tiers,
    model.capabilities?.reasoning_effort,
    isObject(reasoningCap) ? reasoningCap.effort : undefined,
    isObject(model.reasoning) ? model.reasoning.effort_tiers : undefined,
    model.reasoning_effort,
    model.supported_reasoning_efforts,
    model.reasoning_effort_levels,
  ];

  for (const candidate of candidates) {
    const tiers = normalizeEffortTiers(candidate);
    if (tiers.length > 0) return tiers;
  }

  if (isObject(effort)) {
    return normalizeEffortTiers(
      Object.keys(effort).filter((level) => {
        const entry = effort[level];
        return isObject(entry) && entry.supported === true;
      })
    );
  }

  return undefined;
}

export function getEffortTiers(model: RawGatewayModel): string[] {
  return getGatewayEffortTiers(model) ?? [];
}

export function getCatalogEffortTiers(
  entry: LiteLLMCatalogEntry | null | undefined
): string[] {
  if (!entry || entry.supports_reasoning === false) return [];

  const tiers = normalizeEffortTiers(entry.reasoning_effort_levels);
  if (tiers.length > 0) return tiers;

  // LiteLLM registra los niveles de Claude adaptativo por capacidades
  // individuales y presupone medium/high cuando admite output_config.
  if (
    entry.litellm_provider === "anthropic" &&
    entry.supports_reasoning === true &&
    entry.supports_adaptive_thinking === true &&
    entry.supports_output_config === true
  ) {
    return [
      ...(entry.supports_low_reasoning_effort === true ? ["low"] : []),
      "medium",
      "high",
      ...(entry.supports_xhigh_reasoning_effort === true ? ["xhigh"] : []),
      ...(entry.supports_max_reasoning_effort === true ? ["max"] : []),
    ];
  }

  return [];
}

function getModelsDevEffortTiers(
  model: ModelsDevModel | null | undefined
): string[] | undefined {
  if (!model) return undefined;
  if (model.reasoning === false) return [];

  if (Array.isArray(model.reasoning_options)) {
    const effortOpt = model.reasoning_options.find(
      (opt) => isObject(opt) && opt.type === "effort" && Array.isArray(opt.values)
    );
    if (effortOpt) {
      return normalizeEffortTiers(effortOpt.values);
    }
  }

  return undefined;
}

function hasExplicitReasoning(model: RawGatewayModel): boolean {
  const reasoningCap = model.capabilities?.reasoning;
  return (
    reasoningCap === true ||
    (isObject(reasoningCap) && reasoningCap.supported === true) ||
    model.capabilities?.thinking === true ||
    model.capabilities?.supportsThinking === true ||
    model.supports_reasoning === true ||
    model.reasoning === true
  );
}

export function displayModelName(model: RawGatewayModel): string {
  const idParts = model.id.split("/").filter(Boolean);
  const fallback = idParts[idParts.length - 1] || model.id;
  let name =
    (typeof model.name === "string" && model.name) ||
    (typeof model.display_name === "string" && model.display_name) ||
    fallback;

  for (let end = idParts.length - 1; end > 0; end--) {
    const routePrefix = idParts.slice(0, end).join("/");
    if (
      name.length > routePrefix.length &&
      name.slice(0, routePrefix.length).toLowerCase() ===
        routePrefix.toLowerCase() &&
      name[routePrefix.length] === "/"
    ) {
      name = name.slice(routePrefix.length + 1).trim();
      break;
    }
  }

  return name || fallback;
}

export function mapRawModelsToDefinitions(
  rawModels: RawGatewayModel[],
  discoveryCfg: DiscoveryConfig = {},
  resolution: PriceResolutionResult = {
    costs: {},
    tiers: {},
    contexts: {},
    outputs: {},
    checked: [],
    zeroVerified: [],
  },
  debugLog: DebugLogger = () => {},
  context: MapRawModelsContext = {}
): Record<string, DiscoveredModel> {
  const models: Record<string, DiscoveredModel> = {};
  const flatIds = new Set(resolution.checked);
  const zeroVerifiedIds = new Set(resolution.zeroVerified);
  const providerKey = context.providerKey ?? "";

  const variantOptionKey =
    typeof discoveryCfg.variantOptionKey === "string" &&
    discoveryCfg.variantOptionKey.length > 0
      ? discoveryCfg.variantOptionKey
      : "reasoningEffort";

  const createReasoningVariants = discoveryCfg.reasoningVariants !== false;
  const inputFallbackMode = parseCatalogFallbackOption(
    discoveryCfg.inputModalitiesFromLiteLLM
  );
  const reasoningFallbackMode = createReasoningVariants
    ? parseCatalogFallbackOption(discoveryCfg.reasoningFromLiteLLM)
    : ({ kind: "disabled" } as const);
  const maxContext = resolveMaxContext(discoveryCfg);
  const safetyMargin = resolveSafetyMargin(discoveryCfg);

  for (const m of rawModels) {
    const id = m?.id;
    if (!id || typeof id !== "string") continue;

    const modelDef: DiscoveredModel = {
      name: displayModelName(m),
    };

    const discoveredContext = firstPositiveNumber(
      m.context_length,
      m.context_window,
      m.max_context_tokens,
      m.max_input_tokens,
      m.max_model_len,
      m.limit?.context,
      m.limits?.context
    );

    const catalogTier = asPositiveNumber(resolution.tiers[id]);
    const catalogContext = asPositiveNumber(resolution.contexts[id]);
    const isFlatConfirmed = flatIds.has(id) && catalogTier === undefined;

    const outputLimit = firstPositiveNumber(
      m.max_output_tokens,
      m.max_completion_tokens,
      m.max_tokens,
      m.limit?.output,
      m.limits?.output,
      resolution.outputs[id]
    );

    let contextLimit: number | undefined;
    let inputLimit: number | undefined;

    if (catalogTier !== undefined || isFlatConfirmed) {
      if (discoveredContext !== undefined && catalogContext !== undefined) {
        contextLimit = Math.min(discoveredContext, catalogContext);
      } else {
        contextLimit =
          discoveredContext ?? catalogContext ?? maxContext ?? catalogTier;
      }
    } else {
      contextLimit =
        discoveredContext === undefined
          ? maxContext
          : maxContext === undefined
            ? discoveredContext
            : Math.min(discoveredContext, maxContext);
    }

    if (catalogTier !== undefined) {
      const tierWithMargin = Math.floor(catalogTier * (1 - safetyMargin));
      inputLimit =
        contextLimit === undefined
          ? tierWithMargin
          : Math.min(tierWithMargin, contextLimit);
    } else if (contextLimit !== undefined) {
      contextLimit = Math.floor(contextLimit * (1 - safetyMargin));
      inputLimit = contextLimit;
    }

    if (contextLimit !== undefined && outputLimit !== undefined) {
      modelDef.limit = {
        context: contextLimit,
        output: outputLimit,
        ...(inputLimit === undefined ? {} : { input: inputLimit }),
      };
    }

    // Precio: manda el gateway, completado con catálogo si faltan campos o hay 0 verificado.
    const providerFields = extractCostFields(m, discoveryCfg, debugLog);
    const providerCost = extractCost(m, discoveryCfg);
    const catalogCost = resolution.costs[id];

    let cost: NormalizedCost | undefined;
    if (catalogCost) {
      cost = {
        ...catalogCost,
        ...providerFields,
      };
      if (zeroVerifiedIds.has(id)) {
        if (providerFields.input === 0) cost.input = catalogCost.input;
        if (providerFields.output === 0) cost.output = catalogCost.output;
      }
    } else {
      cost = providerCost;
    }

    if (cost !== undefined) {
      modelDef.cost = cost;
    }

    let cachedModelsDevEntry:
      | ReturnType<typeof findModelsDevCapabilityEntry>
      | undefined;
    const getModelsDevEntry = () => {
      if (cachedModelsDevEntry === undefined) {
        cachedModelsDevEntry = findModelsDevCapabilityEntry(
          context.modelCatalog ?? null,
          providerKey,
          id,
          discoveryCfg
        );
      }
      return cachedModelsDevEntry;
    };

    let cachedAutoLiteLLMEntry: LiteLLMCatalogEntry | null | undefined;
    const getAutoLiteLLMEntry = () => {
      if (cachedAutoLiteLLMEntry === undefined) {
        cachedAutoLiteLLMEntry = pickLiteLLMCapabilityEntry(
          context.catalogEntries,
          id
        );
      }
      return cachedAutoLiteLLMEntry;
    };

    const gatewayInput = [
      m.input_modalities,
      m.modalities?.input,
      m.architecture?.input_modalities,
      m.capabilities?.input_modalities,
      m.supported_modalities,
    ].find(Array.isArray);

    const manualInput = context.manualModels?.[id]?.modalities?.input;
    let catalogInput: string[] | undefined;

    if (gatewayInput === undefined && !Array.isArray(manualInput)) {
      if (inputFallbackMode.kind === "litellm-strict") {
        const entry = pickLiteLLMCapabilityEntry(context.catalogEntries, id, {
          allowedProviders: inputFallbackMode.providers,
        });
        if (entry) {
          catalogInput = getCatalogInputModalities(m, entry);
        }
      } else if (inputFallbackMode.kind === "auto") {
        const modelsDevEntry = getModelsDevEntry();
        if (modelsDevEntry) {
          catalogInput = getModelsDevInputModalities(m, modelsDevEntry.model);
        }
        if (!catalogInput) {
          const litellmEntry = getAutoLiteLLMEntry();
          if (litellmEntry) {
            catalogInput = getCatalogInputModalities(m, litellmEntry);
          }
        }
        if (!catalogInput) {
          catalogInput = getGatewayFlagInputModalities(m);
        }
      }

      if (catalogInput) {
        debugLog(
          `Inferred input modalities for '${id}': [${catalogInput.join(", ")}]`
        );
      }
    }

    const inputModalities = normalizeModalities(gatewayInput) ?? catalogInput;
    const outputModalities = normalizeModalities(
      m.output_modalities ??
        m.modalities?.output ??
        m.architecture?.output_modalities ??
        m.capabilities?.output_modalities
    );

    if (inputModalities || outputModalities) {
      modelDef.modalities = {
        ...(inputModalities ? { input: inputModalities } : {}),
        ...(outputModalities ? { output: outputModalities } : {}),
      };
    }

    // Mapeo completo de capabilities del gateway + respaldo de catálogo.
    const caps: NonNullable<DiscoveredModel["capabilities"]> = {};
    if (m.capabilities?.tool_calling === true) caps.tool_calling = true;
    if (m.capabilities?.vision === true) caps.vision = true;
    if (m.capabilities?.attachment === true) caps.attachment = true;
    if (m.capabilities?.structured_output === true) {
      caps.structured_output = true;
    }

    if (catalogInput?.some((type) => type !== "text")) {
      const attachment = m.attachment ?? m.capabilities?.attachment;
      modelDef.attachment = attachment !== false;
      if (attachment !== false) {
        caps.attachment = true;
      }
    }

    if (hasExplicitReasoning(m)) {
      caps.reasoning = true;
      modelDef.reasoning = true;
    }

    // Variantes de esfuerzo: manda el gateway; si no publica niveles y no
    // deshabilita explícitamente razonamiento/esfuerzo, se completa con catálogo.
    const gatewayEffortTiers = getGatewayEffortTiers(m);
    let effortTiers: string[] = [];

    if (createReasoningVariants) {
      if (gatewayEffortTiers !== undefined) {
        effortTiers = gatewayEffortTiers;
      } else if (reasoningFallbackMode.kind === "litellm-strict") {
        const entry = pickLiteLLMCapabilityEntry(context.catalogEntries, id, {
          allowedProviders: reasoningFallbackMode.providers,
        });
        effortTiers = getCatalogEffortTiers(entry);
      } else if (reasoningFallbackMode.kind === "auto") {
        const modelsDevEntry = getModelsDevEntry();
        const modelsDevTiers = getModelsDevEffortTiers(modelsDevEntry?.model);
        if (modelsDevTiers !== undefined) {
          effortTiers = modelsDevTiers;
        } else {
          const litellmEntry = getAutoLiteLLMEntry();
          effortTiers = getCatalogEffortTiers(litellmEntry);
        }
      }

      if (gatewayEffortTiers === undefined && effortTiers.length > 0) {
        debugLog(
          `Inferred effort tiers for '${id}': [${effortTiers.join(", ")}]`
        );
      }
    }

    if (createReasoningVariants && effortTiers.length > 0) {
      caps.reasoning = true;
      modelDef.reasoning = true;
      modelDef.variants = {};
      for (const tier of effortTiers) {
        modelDef.variants[tier] = { [variantOptionKey]: tier };
      }
    }

    if (Object.keys(caps).length > 0) {
      modelDef.capabilities = caps;
    }

    models[id] = modelDef;
  }

  return models;
}

export function mergeDiscoveredWithManual(
  discovered: Record<string, DiscoveredModel>,
  manual?: Record<string, DiscoveredModel>
): Record<string, DiscoveredModel> {
  const result: Record<string, DiscoveredModel> = { ...discovered };
  if (!isObject(manual)) return result;

  for (const [id, manualDef] of Object.entries(manual)) {
    if (isObject(result[id]) && isObject(manualDef)) {
      result[id] = deepMerge(result[id], manualDef);
      const manualContext = asPositiveNumber(manualDef.limit?.context);
      if (
        manualContext !== undefined &&
        manualDef.limit?.input === undefined &&
        asPositiveNumber(result[id].limit?.input) !== undefined
      ) {
        result[id].limit!.input = Math.min(
          result[id].limit!.input!,
          manualContext
        );
      }
    } else {
      result[id] = manualDef;
    }
  }

  return result;
}
