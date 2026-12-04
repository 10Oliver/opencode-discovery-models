import { describe, it, expect, vi } from "vitest";
import { extractCost, extractCostFields } from "../src/core/pricing.js";
import type { RawGatewayModel } from "../src/types.js";

describe("pricing extraction", () => {
  it("handles mixed OmniRoute payload (prompt per-token + input per-1M) without multiplying input by 1e6", () => {
    const model: RawGatewayModel = {
      id: "gpt-6-luna",
      pricing: {
        prompt: "0.0000001",
        completion: "0.0000005",
        input_cache_read: "0.00000001",
        input_cache_write: "0.000000125",
        input: 0.1,
        output: 0.5,
        cached: 0.01,
        cache_creation: 0.125,
      },
    };

    const cost = extractCost(model);
    expect(cost).toEqual({
      input: 0.1,
      output: 0.5,
      cache_read: 0.01,
      cache_write: 0.125,
    });
  });

  it("converts OpenRouter-style prompt/completion fields from per-token to per-1M", () => {
    const model: RawGatewayModel = {
      id: "anthropic/claude-sonnet",
      pricing: {
        prompt: "0.000003",
        completion: "0.000015",
        input_cache_read: "0.0000003",
        input_cache_write: "0.00000375",
      },
    };

    const cost = extractCost(model);
    expect(cost).toEqual({
      input: 3,
      output: 15,
      cache_read: 0.3,
      cache_write: 3.75,
    });
  });

  it("converts LiteLLM-style *_per_token fields to per-1M", () => {
    const model: RawGatewayModel = {
      id: "gpt-4o",
      pricing: {
        input_cost_per_token: 0.0000025,
        output_cost_per_token: 0.00001,
      },
    };

    expect(extractCost(model)).toEqual({ input: 2.5, output: 10 });
  });

  it("respects explicit pricingUnit override", () => {
    const model: RawGatewayModel = {
      id: "custom-model",
      pricing: {
        input: 0.000002,
        output: 0.000008,
      },
    };

    expect(extractCost(model, { pricingUnit: "per-token" })).toEqual({
      input: 2,
      output: 8,
    });
  });

  it("auto-detects per-token values even inside input/output fields", () => {
    const model: RawGatewayModel = {
      id: "per-token-in-input",
      pricing: {
        input: 0.0000001,
        output: 0.0000005,
      },
    };

    expect(extractCost(model)).toEqual({ input: 0.1, output: 0.5 });
  });

  it("auto-detects per-1M values even inside prompt/completion fields", () => {
    const model: RawGatewayModel = {
      id: "per-1m-in-prompt",
      pricing: {
        prompt: "0.1",
        completion: "0.5",
      },
    };

    expect(extractCost(model)).toEqual({ input: 0.1, output: 0.5 });
  });

  it("logs a debug warning when mixed input and prompt disagree", () => {
    const debugLog = vi.fn();
    const model: RawGatewayModel = {
      id: "inconsistent-model",
      pricing: {
        prompt: "0.000001", // $1/1M
        input: 5, // $5/1M
        output: 10,
      },
    };

    const fields = extractCostFields(model, {}, debugLog);
    expect(fields.input).toBe(5);
    expect(debugLog).toHaveBeenCalledOnce();
  });
});
