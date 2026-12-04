import type {
  DebugLogger,
  DiscoveryConfig,
  ProviderConfig,
  RawGatewayModel,
} from "../types.js";
import { isObject } from "./utils.js";

function compileRegexList(
  value: unknown,
  label: string,
  debugLog: DebugLogger
): RegExp[] {
  if (value == null) return [];

  const list = Array.isArray(value) ? value : [value];
  const result: RegExp[] = [];

  for (const item of list) {
    if (item instanceof RegExp) {
      result.push(item);
      continue;
    }
    if (typeof item !== "string" || !item.length) continue;

    try {
      result.push(new RegExp(item, "i"));
    } catch (err) {
      debugLog(
        `Ignoring invalid ${label} regex '${item}': ${(err as Error).message}`
      );
    }
  }

  return result;
}

export function isAnthropicModel(model: RawGatewayModel): boolean {
  const id = String(model.id || "").toLowerCase();
  const name = String(model.name || "").toLowerCase();
  const ownedBy = String(model.owned_by || "").toLowerCase();
  return (
    id.includes("claude") ||
    id.startsWith("anthropic/") ||
    name.includes("claude") ||
    ownedBy === "anthropic"
  );
}

function getProviderPackage(providerCfg: ProviderConfig): string | undefined {
  return providerCfg.package ?? providerCfg.npm;
}

function isAnthropicPackage(pkg?: string): boolean {
  return (
    pkg === "@opencode/ai/providers/anthropic" || pkg === "@ai-sdk/anthropic"
  );
}

function isOpenAICompatiblePackage(pkg?: string): boolean {
  return (
    pkg === "@opencode/ai/providers/openai-compatible" ||
    pkg === "@ai-sdk/openai-compatible"
  );
}

function getProviderHost(providerCfg: ProviderConfig): string | null {
  const baseURL = providerCfg.settings?.baseURL ?? providerCfg.options?.baseURL;
  if (typeof baseURL !== "string") return null;
  try {
    return new URL(baseURL).hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function filterRawModels(
  rawModels: RawGatewayModel[],
  discoveryCfg: DiscoveryConfig,
  debugLog: DebugLogger,
  context: {
    providerKey?: string;
    providerCfg?: ProviderConfig;
    allProviders?: Record<string, ProviderConfig>;
  } = {}
): RawGatewayModel[] {
  const { providerKey, providerCfg, allProviders = {} } = context;
  const modelsCfg = isObject(discoveryCfg.models) ? discoveryCfg.models : {};

  const includeRegex = compileRegexList(
    modelsCfg.includeRegex ?? discoveryCfg.includeRegex,
    "include",
    debugLog
  );
  const excludeRegex = compileRegexList(
    modelsCfg.excludeRegex ?? discoveryCfg.excludeRegex,
    "exclude",
    debugLog
  );
  const includeIds = new Set(
    Array.isArray(modelsCfg.includeIds) ? modelsCfg.includeIds : []
  );
  const excludeIds = new Set(
    Array.isArray(modelsCfg.excludeIds) ? modelsCfg.excludeIds : []
  );

  const filterBySdk =
    discoveryCfg.filterBySdk !== false && modelsCfg.filterBySdk !== false;

  const currentPkg = providerCfg ? getProviderPackage(providerCfg) : undefined;
  const currentHost = providerCfg ? getProviderHost(providerCfg) : null;

  const hasSiblingAnthropic = Boolean(
    currentHost &&
      Object.entries(allProviders).some(([siblingKey, siblingCfg]) => {
        if (siblingKey === providerKey || !isObject(siblingCfg)) return false;
        if (!isAnthropicPackage(getProviderPackage(siblingCfg))) return false;
        return getProviderHost(siblingCfg) === currentHost;
      })
  );

  return rawModels.filter((model) => {
    const id = model?.id;
    if (typeof id !== "string" || !id) return false;
    if (excludeIds.has(id)) return false;
    if (includeIds.size > 0 && !includeIds.has(id)) return false;
    if (includeRegex.length > 0 && !includeRegex.some((re) => re.test(id))) {
      return false;
    }
    if (excludeRegex.some((re) => re.test(id))) return false;

    if (filterBySdk && currentPkg) {
      if (isAnthropicPackage(currentPkg) && !isAnthropicModel(model)) {
        debugLog(
          `Excluded '${id}': not an Anthropic/Claude model for provider '${providerKey}'`
        );
        return false;
      }

      if (
        isOpenAICompatiblePackage(currentPkg) &&
        hasSiblingAnthropic &&
        isAnthropicModel(model)
      ) {
        debugLog(
          `Excluded '${id}': handled by companion Anthropic provider on host '${currentHost}'`
        );
        return false;
      }
    }

    return true;
  });
}
