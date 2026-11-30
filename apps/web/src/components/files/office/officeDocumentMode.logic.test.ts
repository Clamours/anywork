import {
  EnvironmentId,
  OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS,
  OFFICE_AUTOMATION_PPT_V1_OPERATIONS,
  OFFICE_AUTOMATION_WORD_V1_OPERATIONS,
  OfficeAutomationClientId,
  OfficeAutomationConnectionId,
  type OfficeAutomationConnectedHostSummary,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  findMatchingLiveOfficeHost,
  liveOfficeHostSupportsSave,
  OFFICE_AUTO_SAVE_MAX_BYTES,
  resolveOfficeDocumentMode,
} from "./officeDocumentMode.logic";

function makeHost(
  overrides: Partial<OfficeAutomationConnectedHostSummary> & {
    readonly hostApp: "word" | "excel" | "powerpoint";
  },
): OfficeAutomationConnectedHostSummary {
  const defaultOps =
    overrides.hostApp === "word"
      ? OFFICE_AUTOMATION_WORD_V1_OPERATIONS
      : overrides.hostApp === "excel"
        ? OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS
        : OFFICE_AUTOMATION_PPT_V1_OPERATIONS;
  return {
    clientId: OfficeAutomationClientId.make(`client-${overrides.hostApp}`),
    connectionId: OfficeAutomationConnectionId.make("conn-1"),
    environmentId: EnvironmentId.make("env-1"),
    hostPlatform: "macos",
    hostVersion: null,
    documentId: null,
    documentTitle: "Deck.pptx",
    documentUrl: null,
    matchedProjectId: null,
    boundThreadId: null,
    focused: true,
    selection: null,
    supportedOperations: [...defaultOps],
    connectedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("officeDocumentMode.logic", () => {
  it("matches connected Office hosts by normalized file:// URL, raw path, and macOS Unicode NFC", () => {
    const nfdPath = "/Users/alice/Downloads/e\u0301tude deck.pptx";
    const nfcPath = "/Users/alice/Downloads/\u00e9tude deck.pptx";
    const pptHost = makeHost({
      hostApp: "powerpoint",
      documentUrl: `file://${encodeURI(nfdPath)}`,
    });
    const wordHost = makeHost({
      hostApp: "word",
      documentUrl: "/Users/alice/Docs/Brief.docx",
    });

    expect(findMatchingLiveOfficeHost([wordHost, pptHost], nfcPath)).toBe(pptHost);
    expect(findMatchingLiveOfficeHost([wordHost, pptHost], "/Users/alice/Docs/brief.docx")).toBe(
      wordHost,
    );
    expect(findMatchingLiveOfficeHost([wordHost, pptHost], "/Users/alice/Other.pptx")).toBeNull();
  });

  it("reports programmatic save support for Word/Excel and not PowerPoint", () => {
    expect(liveOfficeHostSupportsSave(makeHost({ hostApp: "word" }))).toBe(true);
    expect(liveOfficeHostSupportsSave(makeHost({ hostApp: "excel" }))).toBe(true);
    expect(liveOfficeHostSupportsSave(makeHost({ hostApp: "powerpoint" }))).toBe(false);
  });

  it("resolves mode precedence cleanly and disables auto-save above 15 MiB", () => {
    const pptHost = makeHost({ hostApp: "powerpoint", documentUrl: "/tmp/a.pptx" });

    expect(
      resolveOfficeDocumentMode({
        canWriteFiles: true,
        isTruncated: false,
        isPreviewOnly: true,
        byteLength: 1024,
        liveOfficeHost: pptHost,
      }),
    ).toEqual({ kind: "readonly-preview" });

    expect(
      resolveOfficeDocumentMode({
        canWriteFiles: true,
        isTruncated: true,
        isPreviewOnly: false,
        byteLength: 1024,
        liveOfficeHost: null,
      }),
    ).toEqual({ kind: "readonly-truncated" });

    expect(
      resolveOfficeDocumentMode({
        canWriteFiles: true,
        isTruncated: false,
        isPreviewOnly: false,
        byteLength: 1024,
        liveOfficeHost: pptHost,
      }),
    ).toEqual({ kind: "readonly-live-office", host: pptHost });

    expect(
      resolveOfficeDocumentMode({
        canWriteFiles: false,
        isTruncated: false,
        isPreviewOnly: false,
        byteLength: 1024,
        liveOfficeHost: null,
      }),
    ).toEqual({ kind: "readonly-permission" });

    expect(
      resolveOfficeDocumentMode({
        canWriteFiles: true,
        isTruncated: false,
        isPreviewOnly: false,
        byteLength: OFFICE_AUTO_SAVE_MAX_BYTES,
        liveOfficeHost: null,
      }),
    ).toEqual({ kind: "editable", autoSave: true });

    expect(
      resolveOfficeDocumentMode({
        canWriteFiles: true,
        isTruncated: false,
        isPreviewOnly: false,
        byteLength: OFFICE_AUTO_SAVE_MAX_BYTES + 1,
        liveOfficeHost: null,
      }),
    ).toEqual({ kind: "editable", autoSave: false });
  });
});
