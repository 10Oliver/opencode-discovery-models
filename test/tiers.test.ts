import { describe, it, expect } from "vitest";
import { applyCatalogTierWindows } from "../src/core/tiers.js";
import type { ModelsDevCatalog, ProviderConfig } from "../src/types.js";

describe("long-context tier window protection", () => {
  it("caps limit.input to the first higher-cost tier minus 5% safety margin", () => {
    const providers: Record<string, ProviderConfig> = {
      anthropic: {
        name: "Anthropic",
      },
    };

    const catalog: ModelsDevCatalog = {
      anthropic: {
        models: {
          "claude-sonnet": {
            limit: { context: 1_000_000, output: 64_000 },
            cost: {
              input: 3,
              output: 15,
              tiers: [
                {
                  tier: { type: "context", size: 200_000 },
                  input: 6,
                  output: 22.5,
                },
              ],
            },
          },
        },
      },
    };

    const result = applyCatalogTierWindows(providers, catalog, () => {});
    expect(result.capped).toBe(1);
    expect(providers.anthropic.models?.["claude-sonnet"]?.limit).toEqual({
      context: 1_000_000,
      input: 190_000,
      output: 64_000,
    });
  });

  it("preserves manual limit.input overrides", () => {
    const providers: Record<string, ProviderConfig> = {
      anthropic: {
        models: {
          "claude-sonnet": {
            name: "Claude Sonnet",
            limit: { context: 1_000_000, input: 500_000, output: 64_000 },
          },
        },
      },
    };

    const catalog: ModelsDevCatalog = {
      anthropic: {
        models: {
          "claude-sonnet": {
            limit: { context: 1_000_000, output: 64_000 },
            cost: {
              input: 3,
              output: 15,
              tiers: [{ tier: { type: "context", size: 200_000 }, input: 6 }],
            },
          },
        },
      },
    };

    const result = applyCatalogTierWindows(providers, catalog, () => {});
    expect(result.capped).toBe(0);
    expect(result.skippedManual).toBe(1);
    expect(providers.anthropic.models?.["claude-sonnet"]?.limit?.input).toBe(
      500_000
    );
  });
});
