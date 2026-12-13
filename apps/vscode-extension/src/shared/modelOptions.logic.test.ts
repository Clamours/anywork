import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isFavoriteModel,
  resolveCompatibleRuntimeMode,
  resolveInitialModelSelection,
  switchModelSelection,
} from "./modelOptions.logic.ts";
import type { VscodeModelOption } from "./protocol.ts";

const makeOption = (overrides: Partial<VscodeModelOption> = {}): VscodeModelOption => ({
  instanceId: ProviderInstanceId.make("codex"),
  driverKind: ProviderDriverKind.make("codex"),
  providerLabel: "Codex",
  model: "gpt-5.4",
  modelName: "GPT-5.4",
  isDefault: true,
  ...overrides,
});

describe("modelOptions.logic", () => {
  it("prefers stored selection, then server default, then first available default model", () => {
    const models: ReadonlyArray<VscodeModelOption> = [
      makeOption({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driverKind: ProviderDriverKind.make("claudeAgent"),
        providerLabel: "Claude",
        model: "claude-sonnet-4-6",
        modelName: "Claude Sonnet 4.6",
        isDefault: false,
      }),
      makeOption({
        model: "gpt-5.4",
        isDefault: true,
      }),
    ];

    const fromStored = resolveInitialModelSelection({
      availableModels: models,
      storedSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
      },
      serverDefault: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
    });
    expect(fromStored?.model).toBe("claude-sonnet-4-6");

    const fromDefault = resolveInitialModelSelection({
      availableModels: models,
      storedSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "removed-model",
      },
      serverDefault: null,
    });
    expect(fromDefault?.model).toBe("gpt-5.4");
  });

  it("caps runtime mode against managed policy and supported provider modes", () => {
    const restricted = resolveCompatibleRuntimeMode({
      runtimeMode: "full-access",
      supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
      managedPolicy: {
        organization: "Acme",
        lockedSettings: [],
        limits: {
          maxRuntimeMode: "auto-accept-edits",
        },
      },
    });
    expect(restricted.mode).toBe("auto-accept-edits");
    expect(restricted.isModeDenied("full-access")).toBe(true);
    expect(restricted.isModeDenied("auto-accept-edits")).toBe(false);
  });

  it("switches model selection cleanly across providers and detects favorites", () => {
    const option = makeOption({
      instanceId: ProviderInstanceId.make("claudeAgent"),
      driverKind: ProviderDriverKind.make("claudeAgent"),
      model: "claude-opus-4-6",
      modelName: "Claude Opus 4.6",
    });
    const switched = switchModelSelection({ option, currentSelection: null });
    expect(switched.instanceId).toBe("claudeAgent");
    expect(switched.model).toBe("claude-opus-4-6");
    expect(
      isFavoriteModel(
        [{ provider: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-4-6" }],
        ProviderInstanceId.make("claudeAgent"),
        "claude-opus-4-6",
      ),
    ).toBe(true);
  });
});
