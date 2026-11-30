import type { ExcelExecuteScriptInput, ExcelExecuteScriptResult } from "@t3tools/contracts";

import {
  OfficeAdapterError,
  throwIfOfficeAborted,
  type OfficeApprovalRequester,
} from "../OfficeHostAdapter.ts";
import { computeRangeChecksum, normalizeExcelMatrix } from "../officeChecksum.logic.ts";
import type { ExcelNamespace, ExcelRequestContext } from "../officeGlobal.d.ts";
import {
  buildOfficeScriptRunner,
  createOfficeScriptFacade,
  formatOfficeScriptApprovalPreview,
  serializeOfficeScriptResult,
} from "../officeScript.logic.ts";
import { extractFormulaMatrix, type ExcelReadCache } from "./excelIr.logic.ts";

async function verifyExcelScriptChecksum(
  context: ExcelRequestContext,
  expectedChecksum: string | undefined,
  cache: ExcelReadCache,
): Promise<void> {
  if (!expectedChecksum) return;
  const recorded = cache.get(expectedChecksum);
  if (!recorded) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationConflictError",
      message: `Checksum ${expectedChecksum} is stale or unknown. Re-read the target range with excel_read before retrying.`,
      detail: { expectedChecksum },
    });
  }
  const sheet = context.workbook.worksheets.getItem(recorded.sheetName);
  const range = sheet.getRange(recorded.rangeAddress);
  range.load(["values", "formulas"]);
  await context.sync();
  const currentChecksum = computeRangeChecksum({
    sheetName: recorded.sheetName,
    address: recorded.rangeAddress,
    values: normalizeExcelMatrix(range.values),
    formulas: extractFormulaMatrix(range.formulas),
  });
  if (currentChecksum !== expectedChecksum) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationConflictError",
      message: `Range ${recorded.sheetName}!${recorded.rangeAddress} changed since your last read (expected ${expectedChecksum}, found ${currentChecksum}).`,
      detail: {
        address: `${recorded.sheetName}!${recorded.rangeAddress}`,
        expectedChecksum,
        actualChecksum: currentChecksum,
      },
    });
  }
}

export async function executeExcelScript(
  excel: ExcelNamespace,
  input: ExcelExecuteScriptInput,
  cache: ExcelReadCache,
  options: {
    readonly requestApproval: OfficeApprovalRequester;
    readonly signal?: AbortSignal;
  },
): Promise<ExcelExecuteScriptResult> {
  const runner = buildOfficeScriptRunner<ExcelRequestContext>(input.script, "excel");
  const readOnly = input.readOnly === true;

  // Phase 1: Preflight checksum check in a short batch before prompting the user.
  if (input.expectedChecksum) {
    throwIfOfficeAborted(options.signal);
    await excel.run((context) => verifyExcelScriptChecksum(context, input.expectedChecksum, cache));
  }

  // Phase 2: Await human approval strictly outside Excel.run() so no RequestContext is held open.
  throwIfOfficeAborted(options.signal);
  const approved = await options.requestApproval(
    {
      operation: "excel_execute_script",
      summary: input.summary,
      target: readOnly ? "Excel.run (read-only)" : "Excel.run script",
      reason:
        input.reason ??
        "Running a custom Office.js script in Excel always requires your confirmation.",
      codePreview: formatOfficeScriptApprovalPreview(input.script, input.args),
    },
    options.signal ? { signal: options.signal } : undefined,
  );
  throwIfOfficeAborted(options.signal);
  if (!approved) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationApprovalRejectedError",
      message: `User declined Excel script: ${input.summary}`,
    });
  }

  // Phase 3: Fresh Excel.run() — re-verify checksum (if set) and execute the script.
  return excel.run(async (context): Promise<ExcelExecuteScriptResult> => {
    await verifyExcelScriptChecksum(context, input.expectedChecksum, cache);

    const excelFacade = createOfficeScriptFacade(excel, "excel");
    const rawResult = await runner(context, excelFacade, input.args ?? {});
    await context.sync();

    const serialized = serializeOfficeScriptResult(rawResult);
    return {
      result: serialized.result,
      ...(serialized.truncated ? { resultTruncated: true } : {}),
    };
  });
}
