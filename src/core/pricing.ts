import type {
  DebugLogger,
  DiscoveryConfig,
  NormalizedCost,
  PartialCostFields,
  PricingUnit,
  RawGatewayModel,
  RawGatewayPricing,
} from "../types.js";
import { asNonNegativeNumber, isObject } from "./utils.js";

export const TOKENS_PER_MILLION = 1_000_000;

const PER_TOKEN_KEYS = new Set([
  "prompt",
  "completion",
  "input_cache_read",
  "input_cache_write",
]);

export function toPerMillion(value: number): number {
  const scaled = value * TOKENS_PER_MILLION;
  return Math.round(scaled * 1e8) / 1e8;
}

export function normalizePricingUnit(value: unknown): PricingUnit | null {
  if (typeof value !== "string") return null;

  const unit = value.toLowerCase().replace(/[\s_-]/g, "");
  if (["token", "pertoken", "usdpertoken", "usd/token"].includes(unit)) {
    return "per-token";
  }
  if (
    [
      "million",
      "permillion",
      "per1m",
      "per1mtokens",
      "usdpermillion",
      "usdpermilliontokens",
      "permilliontokens",
      "usdper1mtokens",
      "usd/1mtokens",
    ].includes(unit)
  ) {
    return "per-million";
  }

  return null;
}

export function resolveExplicitPricingUnit(
  model: RawGatewayModel,
  pricing: RawGatewayPricing,
  discoveryCfg: DiscoveryConfig
): PricingUnit | null {
  return (
    normalizePricingUnit(discoveryCfg.pricingUnit) ??
    normalizePricingUnit(model.pricingUnit) ??
    normalizePricingUnit(model.pricing_unit) ??
    normalizePricingUnit(pricing.unit) ??
    normalizePricingUnit(pricing.pricingUnit) ??
    normalizePricingUnit(pricing.pricing_unit)
  );
}

/**
 * Determina si un campo específico del payload viene expresado en USD por token.
 *
 * Regla clave: la unidad se decide **por el campo leído**, nunca por la presencia
 * de otros campos hermanos en el mismo objeto. Gateways como OmniRoute devuelven
 * tanto `prompt`/`completion` (por token) como `input`/`output` (por 1M) en el
 * mismo objeto `pricing`.
 */
export function isPerTokenField(key: string): boolean {
  return (
    /per[_-]?token/i.test(key) ||
    /_token_cost$/i.test(key) ||
    PER_TOKEN_KEYS.has(key)
  );
}

/**
 * Detecta automáticamente si un valor numérico viene por token o por 1M de tokens
 * cuando no hay override explícito (`pricingUnit`):
 * - `0 < value < 0.001` → por token (ningún modelo real cuesta < $0.001 / 1M).
 * - `value >= 0.01`     → por 1M (ningún modelo real cuesta >= $10,000 / 1M).
 * - Zona intermedia     → usa la convención del nombre del campo.
 */
export function resolveIsPerToken(
  key: string,
  value: number,
  explicitUnit: PricingUnit | null
): boolean {
  if (explicitUnit === "per-token") return true;
  if (explicitUnit === "per-million") return false;

  if (value > 0 && value < 0.001) return true;
  if (value >= 0.01) return false;

  return isPerTokenField(key);
}

export function pricesConcord(a: unknown, b: unknown): boolean {
  const left = asNonNegativeNumber(a);
  const right = asNonNegativeNumber(b);

  if (left === undefined || right === undefined) return false;
  if (left === 0 || right === 0) return left === right;

  return Math.abs(left - right) <= 0.01 * Math.max(left, right);
}

export function extractCostFields(
  model: RawGatewayModel,
  discoveryCfg: DiscoveryConfig = {},
  debugLog?: DebugLogger
): PartialCostFields {
  const pricing = isObject(model.pricing)
    ? (model.pricing as RawGatewayPricing)
    : isObject(model.cost)
      ? (model.cost as RawGatewayPricing)
      : null;

  if (!pricing) return {};

  const explicitUnit = resolveExplicitPricingUnit(model, pricing, discoveryCfg);

  // Validación cruzada cuando un gateway publica ambos formatos (ej. OmniRoute).
  if (debugLog && explicitUnit === null) {
    const rawInput = asNonNegativeNumber(pricing.input);
    const rawPrompt = asNonNegativeNumber(pricing.prompt);
    if (
      rawInput !== undefined &&
      rawPrompt !== undefined &&
      !pricesConcord(rawInput, toPerMillion(rawPrompt))
    ) {
      debugLog(
        `Pricing mismatch for '${model.id}': input=${rawInput}/1M vs prompt=${toPerMillion(rawPrompt)}/1M`
      );
    }
  }

  const readPrice = (
    candidates: Array<{ key: string; get: () => unknown }>
  ): number | undefined => {
    for (const candidate of candidates) {
      const value = asNonNegativeNumber(candidate.get());
      if (value === undefined) continue;

      const perToken = resolveIsPerToken(candidate.key, value, explicitUnit);

      return perToken ? toPerMillion(value) : value;
    }
    return undefined;
  };

  const fields: PartialCostFields = {};

  const input = readPrice([
    { key: "input", get: () => pricing.input },
    { key: "prompt", get: () => pricing.prompt },
    { key: "input_cost_per_token", get: () => pricing.input_cost_per_token },
  ]);
  if (input !== undefined) fields.input = input;

  const output = readPrice([
    { key: "output", get: () => pricing.output },
    { key: "completion", get: () => pricing.completion },
    { key: "output_cost_per_token", get: () => pricing.output_cost_per_token },
  ]);
  if (output !== undefined) fields.output = output;

  const cacheRead = readPrice([
    { key: "cached", get: () => pricing.cached },
    { key: "cache_read", get: () => pricing.cache_read },
    { key: "input_cache_read", get: () => pricing.input_cache_read },
    { key: "cache.read", get: () => pricing.cache?.read },
    {
      key: "cache_read_input_token_cost",
      get: () => pricing.cache_read_input_token_cost,
    },
  ]);
  if (cacheRead !== undefined) fields.cache_read = cacheRead;

  const cacheWrite = readPrice([
    { key: "cache_creation", get: () => pricing.cache_creation },
    { key: "cache_write", get: () => pricing.cache_write },
    { key: "input_cache_write", get: () => pricing.input_cache_write },
    { key: "cache.write", get: () => pricing.cache?.write },
    {
      key: "cache_creation_input_token_cost",
      get: () => pricing.cache_creation_input_token_cost,
    },
  ]);
  if (cacheWrite !== undefined) fields.cache_write = cacheWrite;

  return fields;
}

export function extractCost(
  model: RawGatewayModel,
  discoveryCfg: DiscoveryConfig = {},
  debugLog?: DebugLogger
): NormalizedCost | undefined {
  const fields = extractCostFields(model, discoveryCfg, debugLog);
  if (fields.input === undefined || fields.output === undefined) {
    return undefined;
  }
  return fields as NormalizedCost;
}

export function hasZeroBasePrice(
  model: RawGatewayModel,
  discoveryCfg: DiscoveryConfig = {}
): boolean {
  const fields = extractCostFields(model, discoveryCfg);
  return fields.input === 0 || fields.output === 0;
}
