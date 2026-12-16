import {
  ComputerApprovalId,
  IsoDateTime,
  ThreadId,
  type ComputerAutomationStateSnapshot,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  computerApprovalsForThread,
  computerSessionGrantsForThread,
  desktopKillSwitchShortcutLabel,
  formatComputerAppListInput,
  parseComputerAppListInput,
  totalComputerSessionGrantCount,
} from "./computer.ts";

const THREAD_A = ThreadId.make("thread-a");
const THREAD_B = ThreadId.make("thread-b");
const NOW = IsoDateTime.make("2026-12-16T00:00:00.000Z");

const SAMPLE_STATE: ComputerAutomationStateSnapshot = {
  enabled: true,
  managedDeniedBy: null,
  paused: false,
  pauseReason: null,
  activeLease: null,
  pendingApprovals: [
    {
      approvalId: ComputerApprovalId.make("approval-1"),
      threadId: THREAD_A,
      appName: "Figma",
      appKey: "com.figma.Desktop",
      windowTitle: "Landing Page",
      action: "click",
      summary: "Click Export button",
      createdAt: NOW,
    },
    {
      approvalId: ComputerApprovalId.make("approval-2"),
      threadId: THREAD_B,
      appName: "Notes",
      appKey: "com.apple.Notes",
      windowTitle: null,
      action: "type",
      summary: "Type meeting notes",
      createdAt: NOW,
    },
  ],
  sessionGrants: [
    { threadId: THREAD_A, appKeys: ["com.figma.Desktop", "com.apple.Notes"] },
    { threadId: THREAD_B, appKeys: ["com.apple.Calculator"] },
  ],
  effectiveDeliveryMode: "background",
  updatedAt: NOW,
};

describe("computer state helpers", () => {
  it("filters pending approvals by thread", () => {
    expect(computerApprovalsForThread(null, THREAD_A)).toEqual([]);
    expect(computerApprovalsForThread(SAMPLE_STATE, THREAD_A).map((a) => a.appName)).toEqual([
      "Figma",
    ]);
    expect(computerApprovalsForThread(SAMPLE_STATE, THREAD_B).map((a) => a.appName)).toEqual([
      "Notes",
    ]);
    expect(computerApprovalsForThread(SAMPLE_STATE, null)).toHaveLength(2);
  });

  it("extracts per-thread and total session app grants", () => {
    expect(computerSessionGrantsForThread(SAMPLE_STATE, THREAD_A)).toEqual([
      "com.figma.Desktop",
      "com.apple.Notes",
    ]);
    expect(computerSessionGrantsForThread(SAMPLE_STATE, ThreadId.make("thread-c"))).toEqual([]);
    expect(computerSessionGrantsForThread(SAMPLE_STATE, null)).toEqual([]);
    expect(totalComputerSessionGrantCount(SAMPLE_STATE)).toBe(3);
    expect(totalComputerSessionGrantCount(null)).toBe(0);
  });

  it("parses and formats app lists with case-insensitive deduplication", () => {
    const parsed = parseComputerAppListInput(
      "  com.apple.Notes,\nFigma\n\nfigma, com.apple.NOTES , Slack  ",
    );
    expect(parsed).toEqual(["com.apple.Notes", "Figma", "Slack"]);
    expect(formatComputerAppListInput(parsed)).toBe("com.apple.Notes\nFigma\nSlack");
  });

  it("formats platform-specific kill switch shortcut labels", () => {
    expect(desktopKillSwitchShortcutLabel("darwin")).toBe("⌘⇧Esc");
    expect(desktopKillSwitchShortcutLabel("win32")).toBe("Ctrl+Alt+Shift+Esc");
    expect(desktopKillSwitchShortcutLabel("linux")).toBe("Ctrl+Alt+Shift+Esc");
    expect(desktopKillSwitchShortcutLabel(null)).toBe("Ctrl+Alt+Shift+Esc");
  });
});
