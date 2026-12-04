export type PricingUnit = "per-token" | "per-million";

export type DebugLogger = (message: string) => void;

export interface NormalizedCost {
  input: number;
  output: number;
  cache_read?: number;
  cache_write?: number;
}

export interface PartialCostFields {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
}

export interface RawGatewayPricing {
  unit?: string;
  pricingUnit?: string;
  pricing_unit?: string;
  input?: number | string;
  output?: number | string;
  prompt?: number | string;
  completion?: number | string;
  input_cost_per_token?: number | string;
  output_cost_per_token?: number | string;
  cached?: number | string;
  cache_read?: number | string;
  cache_write?: number | string;
  cache_creation?: number | string;
  input_cache_read?: number | string;
  input_cache_write?: number | string;
  cache_read_input_token_cost?: number | string;
  cache_creation_input_token_cost?: number | string;
  cache?: {
    read?: number | string;
    write?: number | string;
  };
  [key: string]: unknown;
}

export interface RawGatewayModel {
  id: string;
  name?: string;
  display_name?: string;
  owned_by?: string;
  context_length?: number;
  context_window?: number;
  max_context_tokens?: number;
  max_input_tokens?: number;
  max_model_len?: number;
  max_output_tokens?: number;
  max_completion_tokens?: number;
  max_tokens?: number;
  limit?: { context?: number; input?: number; output?: number };
  limits?: { context?: number; input?: number; output?: number };
  pricingUnit?: string;
  pricing_unit?: string;
  pricing?: RawGatewayPricing;
  cost?: RawGatewayPricing;
  input_modalities?: string[];
  output_modalities?: string[];
  supported_modalities?: string[];
  modalities?: { input?: string[]; output?: string[] };
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  attachment?: boolean;
  supports_image_input?: boolean;
  supports_vision?: boolean;
  supports_audio_input?: boolean;
  supports_video_input?: boolean;
  supports_pdf_input?: boolean;
  capabilities?: {
    reasoning?: boolean | { supported?: boolean; effort?: string[] };
    thinking?: boolean;
    supportsThinking?: boolean;
    tool_calling?: boolean;
    vision?: boolean;
    attachment?: boolean;
    structured_output?: boolean;
    temperature?: boolean;
    effort_tiers?: string[];
    reasoning_effort?: string[];
    effort?: {
      supported?: boolean;
      [level: string]: boolean | { supported?: boolean } | undefined;
    };
    input_modalities?: string[];
    output_modalities?: string[];
    image_input?: { supported?: boolean };
    audio_input?: { supported?: boolean };
    video_input?: { supported?: boolean };
    pdf_input?: { supported?: boolean };
    supports_image_input?: boolean;
    supports_vision?: boolean;
    supports_audio_input?: boolean;
    supports_video_input?: boolean;
    supports_pdf_input?: boolean;
    [key: string]: unknown;
  };
  reasoning?: boolean | { effort_tiers?: string[] };
  reasoning_effort?: string[];
  supported_reasoning_efforts?: string[];
  reasoning_effort_levels?: string[];
  supports_reasoning?: boolean;
  [key: string]: unknown;
}

export interface PriceCatalogConfig {
  enabled?: boolean;
  url?: string;
  timeoutMs?: number;
  budgetMs?: number;
  ttlSeconds?: number | false;
}

export interface CacheConfig {
  enabled?: boolean;
  ttlSeconds?: number;
  staleIfError?: boolean;
}

export interface ModelsFilterConfig {
  includeIds?: string[];
  excludeIds?: string[];
  includeRegex?: string | RegExp | Array<string | RegExp>;
  excludeRegex?: string | RegExp | Array<string | RegExp>;
  filterBySdk?: boolean;
}

export interface DiscoveryConfig {
  enabled?: boolean;
  endpoint?: string;
  apiKey?: string;
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  authHeader?: string;
  authScheme?: string | null;
  timeoutMs?: number;
  providerTimeoutMs?: number;
  maxContext?: number | false | null;
  safetyMargin?: number | false | null;
  pricingUnit?: string;
  modelsDevProvider?: string | string[];
  onlyOpenAICompatible?: boolean;
  filterBySdk?: boolean;
  includeRegex?: string | RegExp | Array<string | RegExp>;
  excludeRegex?: string | RegExp | Array<string | RegExp>;
  models?: ModelsFilterConfig;
  cache?: CacheConfig;
  priceCatalog?: PriceCatalogConfig;
  reasoningVariants?: boolean;
  variantOptionKey?: string;
  reasoningFromLiteLLM?: string | string[] | boolean;
  inputModalitiesFromLiteLLM?: string | string[] | boolean;
  debug?: boolean;
}

export interface DiscoveredModel {
  name: string;
  limit?: {
    context: number;
    output: number;
    input?: number;
  };
  cost?: NormalizedCost;
  modalities?: {
    input?: string[];
    output?: string[];
  };
  attachment?: boolean;
  capabilities?: {
    tool_calling?: boolean;
    vision?: boolean;
    attachment?: boolean;
    structured_output?: boolean;
    reasoning?: boolean;
  };
  reasoning?: boolean;
  variants?: Record<string, Record<string, string>>;
  [key: string]: unknown;
}

export interface ProviderConfig {
  name?: string;
  package?: string;
  npm?: string;
  key?: string;
  settings?: {
    baseURL?: string;
    apiKey?: string;
    modelsDiscovery?: DiscoveryConfig;
    [key: string]: unknown;
  };
  options?: {
    baseURL?: string;
    apiKey?: string;
    modelsDiscovery?: DiscoveryConfig;
    [key: string]: unknown;
  };
  models?: Record<string, DiscoveredModel>;
  [key: string]: unknown;
}

export interface LiteLLMCatalogEntry {
  id: string;
  litellm_provider?: string;
  mode?: string;
  input_cost_per_token?: number;
  output_cost_per_token?: number;
  cache_read_input_token_cost?: number;
  cache_creation_input_token_cost?: number;
  max_input_tokens?: number;
  max_context_tokens?: number;
  max_output_tokens?: number;
  max_completion_tokens?: number;
  max_tokens?: number;
  supported_modalities?: string[];
  supports_image_input?: boolean;
  supports_vision?: boolean;
  supports_audio_input?: boolean;
  supports_video_input?: boolean;
  supports_pdf_input?: boolean;
  supports_reasoning?: boolean;
  reasoning_effort_levels?: string[];
  supports_adaptive_thinking?: boolean;
  supports_output_config?: boolean;
  supports_low_reasoning_effort?: boolean;
  supports_xhigh_reasoning_effort?: boolean;
  supports_max_reasoning_effort?: boolean;
  [key: string]: unknown;
}

export interface ModelsDevReasoningOption {
  type?: string;
  values?: string[];
  min?: number;
  [key: string]: unknown;
}

export interface ModelsDevModel {
  id?: string;
  canonical_model_id?: string;
  attachment?: boolean;
  reasoning?: boolean;
  reasoning_options?: ModelsDevReasoningOption[];
  modalities?: {
    input?: string[];
    output?: string[];
  };
  limit?: {
    context?: number;
    input?: number;
    output?: number;
  };
  cost?: {
    input?: number;
    output?: number;
    cache_read?: number;
    cache_write?: number;
    tiers?: Array<{
      tier?: { type?: string; size?: number };
      input?: number;
      output?: number;
    }>;
  };
}

export type ModelsDevCatalog = Record<
  string,
  { models?: Record<string, ModelsDevModel> }
>;

export interface PriceResolutionResult {
  costs: Record<string, NormalizedCost>;
  tiers: Record<string, number>;
  contexts: Record<string, number>;
  outputs: Record<string, number>;
  checked: string[];
  zeroVerified: string[];
}
