import { describe, it, expect } from "vitest";
import { mapRawModelsToDefinitions } from "../src/core/model-mapper.js";
import type {
  LiteLLMCatalogEntry,
  ModelsDevCatalog,
  RawGatewayModel,
} from "../src/types.js";

describe("model mapper", () => {
  it("maps effort_tiers to variants, capabilities, modalities, and clean display name", () => {
    const raw: RawGatewayModel[] = [
      {
        id: "openai/gpt-6-luna",
        name: "openai/GPT-6 Luna",
        context_length: 272_000,
        max_output_tokens: 128_000,
        input_modalities: ["text", "image"],
        output_modalities: ["text"],
        capabilities: {
          tool_calling: true,
          reasoning: true,
          vision: true,
          attachment: true,
          structured_output: true,
          effort_tiers: ["low", "medium", "high", "xhigh", "max"],
        },
        pricing: {
          prompt: "0.0000001",
          completion: "0.0000005",
          input: 0.1,
          output: 0.5,
        },
      },
    ];

    const mapped = mapRawModelsToDefinitions(raw, { maxContext: false });
    const model = mapped["openai/gpt-6-luna"];

    expect(model.name).toBe("GPT-6 Luna");
    expect(model.cost).toEqual({ input: 0.1, output: 0.5 });
    expect(model.reasoning).toBe(true);
    expect(model.capabilities).toEqual({
      tool_calling: true,
      vision: true,
      attachment: true,
      structured_output: true,
      reasoning: true,
    });
    expect(model.modalities).toEqual({
      input: ["text", "image"],
      output: ["text"],
    });
    expect(model.variants).toEqual({
      low: { reasoningEffort: "low" },
      medium: { reasoningEffort: "medium" },
      high: { reasoningEffort: "high" },
      xhigh: { reasoningEffort: "xhigh" },
      max: { reasoningEffort: "max" },
    });
  });

  it("extracts Anthropic-style object effort capabilities and supported_modalities from gateway", () => {
    const raw: RawGatewayModel[] = [
      {
        id: "claude-opus-4-6",
        supported_modalities: ["text", "image", "pdf"],
        capabilities: {
          reasoning: { supported: true },
          effort: {
            supported: true,
            low: { supported: true },
            medium: { supported: true },
            high: { supported: true },
            max: { supported: false },
          },
        },
      },
    ];

    const mapped = mapRawModelsToDefinitions(raw);
    const model = mapped["claude-opus-4-6"];

    expect(model.modalities).toEqual({ input: ["text", "image", "pdf"] });
    expect(model.reasoning).toBe(true);
    expect(model.variants).toEqual({
      low: { reasoningEffort: "low" },
      medium: { reasoningEffort: "medium" },
      high: { reasoningEffort: "high" },
    });
  });

  it("automatically falls back to models.dev for missing input modalities and effort tiers on multi-provider gateways", () => {
    const raw: RawGatewayModel[] = [
      {
        id: "gemini-3.8-flash",
        capabilities: {
          tool_calling: true,
          reasoning: true,
          pdf_input: { supported: false },
        },
      },
      {
        id: "claude-opus-5-5",
        input_modalities: ["text", "image"],
        capabilities: {
          tool_calling: true,
          reasoning: true,
        },
      },
    ];

    const modelCatalog: ModelsDevCatalog = {
      google: {
        models: {
          "gemini-3.8-flash": {
            id: "gemini-3.8-flash",
            reasoning: true,
            modalities: {
              input: ["text", "image", "video", "audio", "pdf"],
              output: ["text"],
            },
            reasoning_options: [
              { type: "effort", values: ["low", "medium", "high"] },
            ],
          },
        },
      },
      anthropic: {
        models: {
          "claude-opus-5-5": {
            id: "claude-opus-5-5",
            reasoning: true,
            modalities: {
              input: ["text", "image", "pdf"],
              output: ["text"],
            },
            reasoning_options: [
              {
                type: "effort",
                values: ["low", "medium", "high", "xhigh", "max"],
              },
            ],
          },
        },
      },
    };

    const mapped = mapRawModelsToDefinitions(raw, {}, undefined, () => {}, {
      providerKey: "omniroute",
      modelCatalog,
    });

    // pdf was explicitly disabled by gateway boolean override
    expect(mapped["gemini-3.8-flash"].modalities).toEqual({
      input: ["text", "image", "video", "audio"],
    });
    expect(mapped["gemini-3.8-flash"].attachment).toBe(true);
    expect(mapped["gemini-3.8-flash"].variants).toEqual({
      low: { reasoningEffort: "low" },
      medium: { reasoningEffort: "medium" },
      high: { reasoningEffort: "high" },
    });

    // Gateway input_modalities win over catalog, while effort tiers come from catalog
    expect(mapped["claude-opus-5-5"].modalities).toEqual({
      input: ["text", "image"],
    });
    expect(mapped["claude-opus-5-5"].variants).toEqual({
      low: { reasoningEffort: "low" },
      medium: { reasoningEffort: "medium" },
      high: { reasoningEffort: "high" },
      xhigh: { reasoningEffort: "xhigh" },
      max: { reasoningEffort: "max" },
    });
  });

  it("falls back to LiteLLM for input modalities, reasoning_effort_levels, and Anthropic adaptive thinking", () => {
    const raw: RawGatewayModel[] = [
      {
        id: "claude-adaptive-test",
        capabilities: {
          tool_calling: true,
          pdf_input: { supported: false },
        },
      },
      {
        id: "o3-pro",
      },
    ];

    const catalogEntries: LiteLLMCatalogEntry[] = [
      {
        id: "claude-adaptive-test",
        litellm_provider: "anthropic",
        mode: "chat",
        supports_vision: true,
        supports_pdf_input: true,
        supports_reasoning: true,
        supports_adaptive_thinking: true,
        supports_output_config: true,
        supports_low_reasoning_effort: true,
        supports_max_reasoning_effort: true,
      },
      {
        id: "o3-pro",
        litellm_provider: "openai",
        mode: "responses",
        supported_modalities: ["text", "image", "pdf"],
        supports_reasoning: true,
        reasoning_effort_levels: ["default", "low", "medium", "high"],
      },
    ];

    const mapped = mapRawModelsToDefinitions(raw, {}, undefined, () => {}, {
      catalogEntries,
    });

    expect(mapped["claude-adaptive-test"].modalities).toEqual({
      input: ["text", "image"],
    });
    expect(mapped["claude-adaptive-test"].attachment).toBe(true);
    expect(mapped["claude-adaptive-test"].variants).toEqual({
      low: { reasoningEffort: "low" },
      medium: { reasoningEffort: "medium" },
      high: { reasoningEffort: "high" },
      max: { reasoningEffort: "max" },
    });

    expect(mapped["o3-pro"].modalities).toEqual({
      input: ["text", "image", "pdf"],
    });
    expect(mapped["o3-pro"].variants).toEqual({
      low: { reasoningEffort: "low" },
      medium: { reasoningEffort: "medium" },
      high: { reasoningEffort: "high" },
    });
  });

  it("does not fall back to catalog when gateway explicitly disables reasoning or effort", () => {
    const raw: RawGatewayModel[] = [
      {
        id: "gpt-no-effort",
        reasoning: false,
      },
      {
        id: "claude-no-effort",
        capabilities: {
          effort: { supported: false },
        },
      },
    ];

    const catalogEntries: LiteLLMCatalogEntry[] = [
      {
        id: "gpt-no-effort",
        litellm_provider: "openai",
        supports_reasoning: true,
        reasoning_effort_levels: ["low", "medium", "high"],
      },
      {
        id: "claude-no-effort",
        litellm_provider: "anthropic",
        supports_reasoning: true,
        reasoning_effort_levels: ["low", "medium", "high"],
      },
    ];

    const mapped = mapRawModelsToDefinitions(raw, {}, undefined, () => {}, {
      catalogEntries,
    });

    expect(mapped["gpt-no-effort"].variants).toBeUndefined();
    expect(mapped["claude-no-effort"].variants).toBeUndefined();
  });

  it("supports strict v1 reasoningFromLiteLLM / inputModalitiesFromLiteLLM and false opt-out", () => {
    const raw: RawGatewayModel[] = [
      { id: "claude-sonnet-4-6" },
      { id: "gpt-5" },
    ];

    const catalogEntries: LiteLLMCatalogEntry[] = [
      {
        id: "claude-sonnet-4-6",
        litellm_provider: "anthropic",
        mode: "chat",
        supports_image_input: true,
        supports_reasoning: true,
        reasoning_effort_levels: ["low", "high"],
      },
      {
        id: "gpt-5",
        litellm_provider: "openai",
        mode: "chat",
        supports_image_input: true,
        supports_reasoning: true,
        reasoning_effort_levels: ["medium", "high"],
      },
    ];

    const strictMapped = mapRawModelsToDefinitions(
      raw,
      {
        reasoningFromLiteLLM: "anthropic",
        inputModalitiesFromLiteLLM: "anthropic",
      },
      undefined,
      () => {},
      { catalogEntries }
    );

    expect(strictMapped["claude-sonnet-4-6"].modalities).toEqual({
      input: ["text", "image"],
    });
    expect(strictMapped["claude-sonnet-4-6"].variants).toEqual({
      low: { reasoningEffort: "low" },
      high: { reasoningEffort: "high" },
    });
    // Non-matching litellm_provider is ignored in strict mode
    expect(strictMapped["gpt-5"].modalities).toBeUndefined();
    expect(strictMapped["gpt-5"].variants).toBeUndefined();

    // Explicit false disables fallback completely
    const disabledMapped = mapRawModelsToDefinitions(
      raw,
      {
        reasoningFromLiteLLM: false,
        inputModalitiesFromLiteLLM: false,
      },
      undefined,
      () => {},
      { catalogEntries }
    );
    expect(disabledMapped["claude-sonnet-4-6"].modalities).toBeUndefined();
    expect(disabledMapped["claude-sonnet-4-6"].variants).toBeUndefined();
  });

  it("respects manual modalities.input overrides without synthesizing catalog modalities or attachment", () => {
    const raw: RawGatewayModel[] = [{ id: "gemini-3.8-flash" }];
    const catalogEntries: LiteLLMCatalogEntry[] = [
      {
        id: "gemini-3.8-flash",
        litellm_provider: "gemini",
        mode: "chat",
        supports_image_input: true,
        supports_audio_input: true,
      },
    ];

    const mapped = mapRawModelsToDefinitions(raw, {}, undefined, () => {}, {
      catalogEntries,
      manualModels: {
        "gemini-3.8-flash": {
          name: "Gemini Manual",
          modalities: { input: ["text"] },
        },
      },
    });

    expect(mapped["gemini-3.8-flash"].modalities).toBeUndefined();
    expect(mapped["gemini-3.8-flash"].attachment).toBeUndefined();
  });
});
