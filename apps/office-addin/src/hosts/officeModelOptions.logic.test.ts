import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ManagedPolicySummary,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  applyOfficeModelOption,
  applyOfficeReasoningOption,
  deriveOfficeProviderEntries,
  describeOfficeModelTrigger,
  parseStoredOfficeFavorites,
  parseStoredOfficeModelSelection,
  parseStoredOfficeRuntimeMode,
  resolveCompatibleOfficeRuntimeMode,
  resolveInitialOfficeModelSelection,
  resolveOfficeModelOptionControls,
  resolveOfficeReasoningControl,
  serializeStoredOfficeFavorites,
  serializeStoredOfficeModelSelection,
  switchOfficeModelSelection,
  type OfficeModelOption,
} from "./officeModelOptions.logic.ts";

const CODEX_LUNA: OfficeModelOption = {
  instanceId: ProviderInstanceId.make("codex"),
  providerLabel: "Codex",
  model: "gpt-6-luna",
  modelName: "GPT-6 Luna",
  shortName: "GPT-6-Luna",
  isDefault: true,
  capabilities: {
    optionDescriptors: [
      {
        id: "reasoningEffort",
        label: "Reasoning",
        type: "select",
        currentValue: "medium",
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium", isDefault: true },
          { id: "high", label: "High", description: "Deeper planning" },
          { id: "xhigh", label: "Extra High" },
        ],
      },
      {
        id: "serviceTier",
        label: "Service Tier",
        type: "select",
        currentValue: "default",
        options: [
          { id: "default", label: "Standard", isDefault: true },
          { id: "fast", label: "Fast" },
        ],
      },
    ],
  },
};

const CLAUDE_OPUS: OfficeModelOption = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  providerLabel: "Claude",
  model: "claude-opus-5-5",
  modelName: "Claude Opus 5.5",
  capabilities: {
    optionDescriptors: [
      {
        id: "effort",
        label: "Effort",
        type: "select",
        currentValue: "high",
        promptInjectedValues: ["ultrathink"],
        options: [
          { id: "low", label: "Low" },
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
          { id: "max", label: "Max" },
          { id: "ultrathink", label: "Ultrathink" },
        ],
      },
    ],
  },
};

const CLAUDE_THINKING_BOOL: OfficeModelOption = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  providerLabel: "Claude",
  model: "claude-sonnet-4-6",
  modelName: "Claude Sonnet 4.6",
  capabilities: {
    optionDescriptors: [
      {
        id: "thinking",
        label: "Thinking",
        type: "boolean",
        currentValue: true,
      },
    ],
  },
};

describe("officeModelOptions.logic", () => {
  it("inherits serverDefault model and reasoning effort when no stored selection exists", () => {
    const serverDefault: ModelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-luna",
      options: [
        { id: "reasoningEffort", value: "xhigh" },
        { id: "serviceTier", value: "fast" },
      ],
    };

    const resolved = resolveInitialOfficeModelSelection({
      availableModels: [CLAUDE_OPUS, CODEX_LUNA],
      storedSelection: null,
      serverDefault,
    });

    expect(resolved).toEqual({
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-luna",
      options: [
        { id: "reasoningEffort", value: "xhigh" },
        { id: "serviceTier", value: "fast" },
      ],
    });
  });

  it("upgrades legacy stored selections without options by inheriting matching serverDefault options", () => {
    const legacyStored: ModelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-luna",
    };
    const serverDefault: ModelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-luna",
      options: [{ id: "reasoningEffort", value: "high" }],
    };

    const resolved = resolveInitialOfficeModelSelection({
      availableModels: [CODEX_LUNA, CLAUDE_OPUS],
      storedSelection: legacyStored,
      serverDefault,
    });

    expect(resolved?.options).toEqual([{ id: "reasoningEffort", value: "high" }]);
  });

  it("carries matching reasoning effort across providers when switching models and filters prompt-injected values", () => {
    const current: ModelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-luna",
      options: [{ id: "reasoningEffort", value: "high" }],
    };

    const switched = switchOfficeModelSelection({
      current,
      currentOption: CODEX_LUNA,
      nextOption: CLAUDE_OPUS,
      serverDefault: null,
    });

    expect(switched).toEqual({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-5-5",
      options: [{ id: "effort", value: "high" }],
    });

    const control = resolveOfficeReasoningControl(CLAUDE_OPUS, switched);
    expect(control?.kind).toBe("select");
    if (control?.kind === "select") {
      expect(control.currentValue).toBe("high");
      expect(control.choices.map((c) => c.id)).toEqual(["low", "medium", "high", "max"]);
    }
  });

  it("updates reasoning select and boolean thinking options while preserving sibling options", () => {
    const base: ModelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-luna",
      options: [
        { id: "reasoningEffort", value: "medium" },
        { id: "serviceTier", value: "fast" },
      ],
    };
    const updated = applyOfficeReasoningOption({
      selection: base,
      option: CODEX_LUNA,
      value: "xhigh",
    });
    expect(updated.options).toEqual([
      { id: "serviceTier", value: "fast" },
      { id: "reasoningEffort", value: "xhigh" },
    ]);

    const boolBase: ModelSelection = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-6",
      options: [{ id: "thinking", value: true }],
    };
    const toggled = applyOfficeReasoningOption({
      selection: boolBase,
      option: CLAUDE_THINKING_BOOL,
      value: false,
    });
    expect(toggled.options).toEqual([{ id: "thinking", value: false }]);
    const boolControl = resolveOfficeReasoningControl(CLAUDE_THINKING_BOOL, toggled);
    expect(boolControl).toEqual({
      kind: "boolean",
      id: "thinking",
      label: "Thinking",
      currentValue: false,
    });
  });

  it("round-trips ModelSelection with options through localStorage serialization", () => {
    const selection: ModelSelection = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-6-luna",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ],
    };
    const raw = serializeStoredOfficeModelSelection(selection);
    expect(parseStoredOfficeModelSelection(raw)).toEqual(selection);
    expect(parseStoredOfficeModelSelection("{bad-json")).toBeNull();
  });

  it("splits effort, extra options, speed, and ultracode controls and applies updates without losing siblings", () => {
    const caps = {
      optionDescriptors: [
        {
          id: "thinking",
          label: "Thinking",
          role: "reasoning" as const,
          type: "select" as const,
          currentValue: "max",
          options: [
            { id: "low", label: "Low" },
            { id: "max", label: "Max", isDefault: true },
          ],
        },
        {
          id: "sessionMode",
          label: "Session Mode",
          type: "select" as const,
          currentValue: "bypass",
          options: [
            { id: "default", label: "Default" },
            { id: "bypass", label: "Bypass Permissions", isDefault: true },
          ],
        },
        {
          id: "serviceTier",
          label: "Speed",
          type: "select" as const,
          currentValue: "default",
          options: [
            { id: "default", label: "Standard", isDefault: true },
            { id: "fast", label: "Fast" },
            { id: "ultrafast", label: "Ultrafast" },
          ],
        },
        {
          id: "ultracode",
          label: "Ultracode",
          type: "boolean" as const,
          currentValue: false,
        },
      ],
    };

    const base: ModelSelection = {
      instanceId: ProviderInstanceId.make("antigravity"),
      model: "swe-2.1",
      options: [
        { id: "thinking", value: "max" },
        { id: "sessionMode", value: "bypass" },
        { id: "serviceTier", value: "default" },
      ],
    };

    const controls = resolveOfficeModelOptionControls(caps, base);
    expect(controls.effort?.descriptor.id).toBe("thinking");
    expect(controls.others.map((c) => c.descriptor.id)).toEqual(["sessionMode"]);
    expect(controls.speedSelect?.id).toBe("serviceTier");
    expect(controls.ultracodeToggle?.id).toBe("ultracode");

    const updated = applyOfficeModelOption({
      selection: base,
      capabilities: caps,
      descriptorId: "serviceTier",
      value: "fast",
    });
    expect(updated.options).toContainEqual({ id: "serviceTier", value: "fast" });
    expect(updated.options).toContainEqual({ id: "sessionMode", value: "bypass" });
    expect(updated.options).toContainEqual({ id: "thinking", value: "max" });

    const summary = describeOfficeModelTrigger({
      entry: null,
      model: {
        slug: "swe-2.1",
        name: "SWE-2.1",
        isCustom: false,
        isDefault: true,
        capabilities: caps,
      },
      option: null,
      selection: updated,
      fallbackLabel: "Select model",
      onLabel: "On",
      offLabel: "Off",
    });
    expect(summary.modelTitle).toBe("SWE-2.1");
    expect(summary.effortWord).toBe("Max");
    expect(summary.fastSpeed).toBe("Fast");
    expect(summary.ultracode).toBe(false);
  });

  it("enforces supported runtime modes and managed policy ceiling", () => {
    const policy: ManagedPolicySummary = {
      organization: "Acme Corp",
      lockedSettings: [],
      limits: {
        maxRuntimeMode: "auto-accept-edits",
      },
    };
    const resolved = resolveCompatibleOfficeRuntimeMode({
      runtimeMode: "full-access",
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
      managedPolicy: policy,
    });
    expect(resolved.modes).toEqual(["approval-required", "auto-accept-edits", "full-access"]);
    expect(resolved.mode).toBe("approval-required");
    expect(resolved.isModeDenied("full-access")).toBe(true);
    expect(resolved.isModeDenied("auto-accept-edits")).toBe(false);
  });

  it("derives provider entries sorted with default instances first and round-trips favorites and runtime modes", () => {
    const providers: ReadonlyArray<ServerProvider> = [
      {
        instanceId: ProviderInstanceId.make("codex-work"),
        driver: ProviderDriverKind.make("codex"),
        displayName: "Codex Work",
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "",
        slashCommands: [],
        skills: [],
        models: [],
      },
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "",
        slashCommands: [],
        skills: [],
        models: [],
      },
    ];
    const entries = deriveOfficeProviderEntries(providers);
    expect(entries.map((e) => e.instanceId)).toEqual(["codex", "codex-work"]);

    const favs = [
      { provider: ProviderInstanceId.make("codex"), model: "gpt-6-luna" },
      { provider: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" },
    ];
    expect(parseStoredOfficeFavorites(serializeStoredOfficeFavorites(favs))).toEqual(favs);
    expect(parseStoredOfficeRuntimeMode("full-access")).toBe("full-access");
    expect(parseStoredOfficeRuntimeMode("invalid-mode")).toBeNull();
  });
});
