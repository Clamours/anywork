import type { PptExecuteScriptInput, PptExecuteScriptResult } from "@t3tools/contracts";

import {
  OfficeAdapterError,
  throwIfOfficeAborted,
  type OfficeApprovalRequester,
} from "../OfficeHostAdapter.ts";
import type { PowerPointNamespace, PptRequestContext } from "../officeGlobal.d.ts";
import {
  buildOfficeScriptRunner,
  createOfficeScriptFacade,
  formatOfficeScriptApprovalPreview,
  serializeOfficeScriptResult,
} from "../officeScript.logic.ts";
import { readSlideDetails, resolveActiveSlideIndex } from "./pptRead.ts";

async function verifyPptScriptChecksum(
  context: PptRequestContext,
  input: PptExecuteScriptInput,
): Promise<void> {
  if (!input.expectedChecksum) return;
  const { slides, activeIndex } = await resolveActiveSlideIndex(context);
  const checkIdx = input.slideIndex ?? activeIndex;
  const checkSlide = slides[checkIdx];
  if (!checkSlide) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationConflictError",
      message: `Slide ${checkIdx + 1} does not exist (${slides.length} total).`,
      detail: { expectedChecksum: input.expectedChecksum },
    });
  }
  const before = await readSlideDetails(context, checkSlide, checkIdx, {
    includeFormatting: false,
  });
  if (before.slideChecksum !== input.expectedChecksum) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationConflictError",
      message: `Slide ${checkIdx + 1} changed since your last read (expected ${input.expectedChecksum}, found ${before.slideChecksum}).`,
      detail: {
        expectedChecksum: input.expectedChecksum,
        actualChecksum: before.slideChecksum,
      },
    });
  }
}

export async function executePptScript(
  ppt: PowerPointNamespace,
  input: PptExecuteScriptInput,
  options: {
    readonly requestApproval: OfficeApprovalRequester;
    readonly signal?: AbortSignal;
  },
): Promise<PptExecuteScriptResult> {
  const runner = buildOfficeScriptRunner<PptRequestContext>(input.script, "powerpoint");
  const readOnly = input.readOnly === true;

  // Phase 1: Preflight checksum check in a short batch before prompting the user.
  if (input.expectedChecksum) {
    throwIfOfficeAborted(options.signal);
    await ppt.run((context) => verifyPptScriptChecksum(context, input));
  }

  // Phase 2: Await human approval strictly outside PowerPoint.run() so no RequestContext is held open.
  throwIfOfficeAborted(options.signal);
  const approved = await options.requestApproval(
    {
      operation: "ppt_execute_script",
      summary: input.summary,
      target: readOnly ? "PowerPoint.run (read-only)" : "PowerPoint.run script",
      reason:
        input.reason ??
        "Running a custom Office.js script in PowerPoint always requires your confirmation.",
      codePreview: formatOfficeScriptApprovalPreview(input.script, input.args),
    },
    options.signal ? { signal: options.signal } : undefined,
  );
  throwIfOfficeAborted(options.signal);
  if (!approved) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationApprovalRejectedError",
      message: `User declined PowerPoint script: ${input.summary}`,
    });
  }

  // Phase 3: Fresh PowerPoint.run() — re-verify checksum (if set) before running the script.
  return ppt.run(async (context): Promise<PptExecuteScriptResult> => {
    await verifyPptScriptChecksum(context, input);
    const pptFacade = createOfficeScriptFacade(ppt, "powerpoint");
    const rawResult = await runner(context, pptFacade, input.args ?? {});
    await context.sync();

    const serialized = serializeOfficeScriptResult(rawResult);
    return {
      result: serialized.result,
      ...(serialized.truncated ? { resultTruncated: true } : {}),
    };
  });
}
