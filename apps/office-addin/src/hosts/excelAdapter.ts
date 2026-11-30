import {
  ExcelEditInput,
  ExcelExecuteScriptInput,
  ExcelReadInput,
  ExcelReviewInput,
  OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS,
  OFFICE_AUTOMATION_PPT_V1_OPERATIONS,
  OFFICE_AUTOMATION_WORD_V1_OPERATIONS,
  OfficeNavigateInput,
  type OfficeAutomationOperation,
  type OfficeHostApp,
  type OfficeHostPlatform,
  type OfficeNavigateResult,
  type OfficeSaveResult,
  type OfficeSelectionContext,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  OfficeAdapterError,
  deriveDocumentTitle,
  highestSupportedRequirementVersion,
  isOfficeRequirementSetSupported,
  mapOfficePlatform,
  type OfficeApprovalRequester,
  type OfficeHostAdapter,
  type OfficeHostDocumentInfo,
} from "./OfficeHostAdapter.ts";
import { normalizeSheetAndAddress } from "./officeChecksum.logic.ts";
import type { ExcelNamespace, OfficeNamespace } from "./officeGlobal.d.ts";
import { createExcelReadCache } from "./excel/excelIr.logic.ts";
import { executeExcelRead, loadExcelSelectionContext } from "./excel/excelRead.ts";
import { executeExcelReview } from "./excel/excelReview.ts";
import { executeExcelScript } from "./excel/excelScript.ts";
import { executeExcelEdit } from "./excel/excelWrite.ts";

const decodeNavigateInput = Schema.decodeUnknownSync(OfficeNavigateInput);
const decodeExcelReadInput = Schema.decodeUnknownSync(ExcelReadInput);
const decodeExcelEditInput = Schema.decodeUnknownSync(ExcelEditInput);
const decodeExcelReviewInput = Schema.decodeUnknownSync(ExcelReviewInput);
const decodeExcelExecuteScriptInput = Schema.decodeUnknownSync(ExcelExecuteScriptInput);

const EXCEL_API_VERSIONS = [
  "1.18",
  "1.17",
  "1.16",
  "1.15",
  "1.14",
  "1.13",
  "1.12",
  "1.11",
  "1.10",
  "1.9",
  "1.8",
  "1.7",
  "1.6",
  "1.5",
  "1.4",
  "1.3",
  "1.2",
  "1.1",
] as const;

function probeExcelCapabilities(office: OfficeNamespace | undefined): ReadonlyArray<string> {
  const requirements = office?.context?.requirements;
  if (!requirements || typeof requirements.isSetSupported !== "function") {
    return [];
  }
  const caps: Array<string> = [];
  const highest = highestSupportedRequirementVersion(requirements, "ExcelApi", EXCEL_API_VERSIONS);
  if (highest) {
    caps.push(`ExcelApi:${highest}`);
  }
  if (isOfficeRequirementSetSupported(requirements, "ExcelApi", "1.10")) {
    caps.push("comments");
  } else {
    caps.push("unsupported:comments");
  }
  if (isOfficeRequirementSetSupported(requirements, "ExcelApi", "1.8")) {
    caps.push("data_validation");
  }
  if (isOfficeRequirementSetSupported(requirements, "ExcelApi", "1.6")) {
    caps.push("conditional_formatting");
  }
  return caps;
}

export function createExcelHostAdapter(deps?: {
  readonly excel?: ExcelNamespace;
  readonly office?: OfficeNamespace;
  readonly platformOverride?: OfficeHostPlatform;
}): OfficeHostAdapter {
  const getExcel = (): ExcelNamespace => {
    const instance = deps?.excel ?? (typeof window !== "undefined" ? window.Excel : undefined);
    if (!instance) {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationExecutionError",
        message: "Microsoft Excel runtime (Excel.run) is not available in this window.",
      });
    }
    return instance;
  };

  const getOffice = (): OfficeNamespace | undefined =>
    deps?.office ?? (typeof window !== "undefined" ? window.Office : undefined);

  const hostPlatform =
    deps?.platformOverride ?? mapOfficePlatform(getOffice()?.context?.platform ?? undefined);

  const readCache = createExcelReadCache();

  const getSelection = async (): Promise<OfficeSelectionContext | null> => {
    const excel = getExcel();
    return excel.run((context) => loadExcelSelectionContext(context));
  };

  const getDocumentInfo = async (): Promise<OfficeHostDocumentInfo> => {
    const office = getOffice();
    const documentUrl = office?.context?.document?.url?.trim() || undefined;
    const excel = getExcel();
    return excel.run(async (context) => {
      context.workbook.load("name");
      const selection = await loadExcelSelectionContext(context);
      const documentTitle = deriveDocumentTitle(documentUrl, context.workbook.name);
      return {
        ...(documentTitle ? { documentTitle } : {}),
        ...(documentUrl ? { documentUrl } : {}),
        selection,
      };
    });
  };

  const navigate = async (input: {
    readonly sheetName?: string;
    readonly address?: string;
    readonly namedRange?: string;
    readonly tableName?: string;
  }): Promise<OfficeNavigateResult> => {
    const excel = getExcel();
    return excel.run(async (context) => {
      const activeSheet = context.workbook.worksheets.getActiveWorksheet();
      activeSheet.load("name");
      await context.sync();

      if (input.namedRange) {
        const named = context.workbook.names.getItemOrNullObject?.(input.namedRange);
        if (named && typeof named.getRangeOrNullObject === "function") {
          named.load("isNullObject");
          await context.sync();
          if (!named.isNullObject) {
            const range = named.getRangeOrNullObject();
            range.load(["isNullObject", "address"]);
            await context.sync();
            if (!range.isNullObject) {
              const norm = normalizeSheetAndAddress(range.address, activeSheet.name);
              const sheet = context.workbook.worksheets.getItem(norm.sheetName);
              sheet.activate();
              range.select();
              await context.sync();
              return { navigated: true, selection: await loadExcelSelectionContext(context) };
            }
          }
        }
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: `Named range "${input.namedRange}" was not found.`,
        });
      }

      if (input.tableName) {
        const sheet = input.sheetName
          ? context.workbook.worksheets.getItem(input.sheetName)
          : activeSheet;
        sheet.activate();
        const tbl = sheet.tables.getItem(input.tableName);
        tbl.getRange().select();
        await context.sync();
        return { navigated: true, selection: await loadExcelSelectionContext(context) };
      }

      const normalized = input.address
        ? normalizeSheetAndAddress(input.address, activeSheet.name, input.sheetName)
        : undefined;
      const targetSheetName = normalized?.sheetName ?? input.sheetName ?? activeSheet.name;
      const sheet = context.workbook.worksheets.getItem(targetSheetName);
      sheet.activate();
      if (normalized?.rangeAddress) {
        const range = sheet.getRange(normalized.rangeAddress);
        range.select();
        await context.sync();
        return { navigated: true, selection: await loadExcelSelectionContext(context) };
      }
      await context.sync();
      return {
        navigated: true,
        selection: {
          hostApp: "excel",
          sheetName: targetSheetName,
          address: "A1",
          rowCount: 1,
          columnCount: 1,
        },
      };
    });
  };

  const subscribeSelectionChanged = async (
    listener: (selection: OfficeSelectionContext | null) => void,
  ): Promise<() => void> => {
    const excel = getExcel();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const triggerRefresh = () => {
      if (disposed) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (disposed) return;
        void getSelection()
          .then((selection) => {
            if (!disposed) listener(selection);
          })
          .catch(() => {});
      }, 180);
    };

    let removeSheetSelection: (() => Promise<void>) | null = null;

    const bindActiveSheetSelection = async () => {
      if (removeSheetSelection) {
        await removeSheetSelection().catch(() => {});
        removeSheetSelection = null;
      }
      if (disposed) return;
      await excel.run(async (context) => {
        const sheet = context.workbook.worksheets.getActiveWorksheet();
        const result = sheet.onSelectionChanged.add(async () => {
          triggerRefresh();
        });
        await context.sync();
        removeSheetSelection = async () => {
          await excel.run(async () => {
            result.remove();
          });
        };
      });
    };

    const removePrimaryHandlers = await excel.run(async (context) => {
      const removers: Array<() => Promise<void>> = [];

      if (context.workbook.onSelectionChanged) {
        const result = context.workbook.onSelectionChanged.add(async () => {
          triggerRefresh();
        });
        removers.push(async () => {
          await excel.run(async () => {
            result.remove();
          });
        });
      }

      if (context.workbook.worksheets.onActivated) {
        const activatedResult = context.workbook.worksheets.onActivated.add(async () => {
          if (!context.workbook.onSelectionChanged) {
            void bindActiveSheetSelection().catch(() => {});
          }
          triggerRefresh();
        });
        removers.push(async () => {
          await excel.run(async () => {
            activatedResult.remove();
          });
        });
      }

      if (!context.workbook.onSelectionChanged) {
        const sheet = context.workbook.worksheets.getActiveWorksheet();
        const result = sheet.onSelectionChanged.add(async () => {
          triggerRefresh();
        });
        removeSheetSelection = async () => {
          await excel.run(async () => {
            result.remove();
          });
        };
      }

      await context.sync();
      return async () => {
        await Promise.all(removers.map((fn) => fn().catch(() => {})));
      };
    });

    const onWindowFocus = () => triggerRefresh();
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onWindowFocus);
    }

    return () => {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onWindowFocus);
      }
      void removePrimaryHandlers().catch(() => {});
      if (removeSheetSelection) {
        void removeSheetSelection().catch(() => {});
        removeSheetSelection = null;
      }
    };
  };

  const executeOperation = async (
    operation: OfficeAutomationOperation,
    rawInput: unknown,
    options: {
      readonly requiresApproval?: boolean;
      readonly requestApproval: OfficeApprovalRequester;
      readonly signal?: AbortSignal;
    },
  ): Promise<unknown> => {
    const excel = getExcel();
    const documentUrl = getOffice()?.context?.document?.url?.trim() || undefined;
    switch (operation) {
      case "status":
        return getDocumentInfo();
      case "navigate": {
        const input = decodeNavigateInput(rawInput ?? {});
        return navigate({
          ...(input.sheetName ? { sheetName: input.sheetName } : {}),
          ...(input.address ? { address: input.address } : {}),
          ...(input.namedRange ? { namedRange: input.namedRange } : {}),
          ...(input.tableName ? { tableName: input.tableName } : {}),
        });
      }
      case "save":
        return excel.run(async (context): Promise<OfficeSaveResult> => {
          if (typeof context.workbook.save !== "function") {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message: "This version of Microsoft Excel does not support programmatic save.",
            });
          }
          if (!documentUrl) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message:
                "This Excel workbook has not been saved to a file location yet. Save it once in Excel (Cmd+S / Ctrl+S) first.",
            });
          }
          context.workbook.load("name");
          await context.sync();
          context.workbook.save("Save");
          await context.sync();
          return {
            saved: true,
            hostApp: "excel",
            documentTitle: deriveDocumentTitle(documentUrl, context.workbook.name) ?? null,
            documentUrl,
          };
        });
      case "excel_read":
        return executeExcelRead(
          excel,
          decodeExcelReadInput(rawInput ?? {}),
          readCache,
          documentUrl ? { documentUrl } : undefined,
        );
      case "excel_edit":
        return executeExcelEdit(excel, decodeExcelEditInput(rawInput ?? {}), readCache, options);
      case "excel_review":
        return executeExcelReview(excel, decodeExcelReviewInput(rawInput ?? {}), options);
      case "excel_execute_script":
        return executeExcelScript(
          excel,
          decodeExcelExecuteScriptInput(rawInput ?? {}),
          readCache,
          options,
        );
      default:
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationUnsupportedOperationError",
          message: `Excel host adapter does not support operation "${operation}".`,
        });
    }
  };

  return {
    hostApp: "excel",
    hostPlatform,
    supportedOperations: [...OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS],
    get hostCapabilities() {
      return probeExcelCapabilities(getOffice());
    },
    isLiveHost: true,
    getDocumentInfo,
    getSelection,
    navigate,
    subscribeSelectionChanged,
    executeOperation,
  };
}

/** Standalone preview adapter when the Task Pane is opened in a regular browser outside Office. */
export function createStandalonePreviewAdapter(
  hostApp: OfficeHostApp = "excel",
): OfficeHostAdapter {
  let activeSelection: OfficeSelectionContext =
    hostApp === "word"
      ? {
          hostApp: "word",
          textPreview: "Executive Summary",
          paragraphCount: 1,
          hasTable: false,
        }
      : hostApp === "powerpoint"
        ? {
            hostApp: "powerpoint",
            slideIndex: 0,
            selectedShapeCount: 0,
          }
        : {
            hostApp: "excel",
            sheetName: "Forecast",
            address: "B2:E6",
            rowCount: 5,
            columnCount: 4,
          };
  const supportedOperations =
    hostApp === "word"
      ? [...OFFICE_AUTOMATION_WORD_V1_OPERATIONS]
      : hostApp === "powerpoint"
        ? [...OFFICE_AUTOMATION_PPT_V1_OPERATIONS]
        : [...OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS];
  const hostTitle =
    hostApp === "word"
      ? "Product Brief.docx"
      : hostApp === "powerpoint"
        ? "Strategy Deck.pptx"
        : "Q4 Forecast.xlsx";
  return {
    hostApp,
    hostPlatform: "web",
    supportedOperations,
    isLiveHost: false,
    async getDocumentInfo() {
      return {
        documentTitle: hostTitle,
        selection: activeSelection,
      };
    },
    async getSelection() {
      return activeSelection;
    },
    async navigate(input) {
      if (hostApp === "powerpoint" && input.slideIndex !== undefined) {
        activeSelection = {
          hostApp: "powerpoint",
          slideIndex: input.slideIndex,
          selectedShapeCount: 0,
        };
      } else if (hostApp === "excel") {
        activeSelection = {
          hostApp: "excel",
          sheetName:
            input.sheetName ??
            (activeSelection.hostApp === "excel" ? activeSelection.sheetName : "Forecast"),
          address:
            input.address ?? (activeSelection.hostApp === "excel" ? activeSelection.address : "A1"),
          rowCount: 1,
          columnCount: 1,
        };
      }
      return {
        navigated: true,
        selection: activeSelection,
      };
    },
    async subscribeSelectionChanged() {
      return () => {};
    },
    async executeOperation() {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationExecutionError",
        message: "Task Pane is running in browser preview mode outside Microsoft Office.",
      });
    },
  };
}
