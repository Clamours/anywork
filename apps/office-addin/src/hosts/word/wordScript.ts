import type { WordExecuteScriptInput, WordExecuteScriptResult } from "@t3tools/contracts";

import {
  OfficeAdapterError,
  throwIfOfficeAborted,
  type OfficeApprovalRequester,
} from "../OfficeHostAdapter.ts";
import type { WordNamespace, WordRequestContext } from "../officeGlobal.d.ts";
import {
  buildOfficeScriptRunner,
  createOfficeScriptFacade,
  formatOfficeScriptApprovalPreview,
  serializeOfficeScriptResult,
} from "../officeScript.logic.ts";
import { withOptionalTrackChanges } from "./wordCommon.ts";
import { loadWordDocumentSnapshot } from "./wordSnapshot.ts";

async function verifyWordScriptChecksum(
  context: WordRequestContext,
  expectedChecksum: string | undefined,
  documentUrl: string | undefined,
): Promise<void> {
  if (!expectedChecksum) return;
  const snapshot = await loadWordDocumentSnapshot(
    context,
    documentUrl ? { documentUrl } : undefined,
  );
  const matchesTable = snapshot.ir.blocks.some(
    (block) => block.kind === "table" && block.tableChecksum === expectedChecksum,
  );
  if (snapshot.ir.documentChecksum !== expectedChecksum && !matchesTable) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationConflictError",
      message: `Document changed since your last read (expected ${expectedChecksum}, found ${snapshot.ir.documentChecksum}).`,
      detail: {
        expectedChecksum,
        actualChecksum: snapshot.ir.documentChecksum,
      },
    });
  }
}

export async function executeWordScript(
  word: WordNamespace,
  input: WordExecuteScriptInput,
  options: {
    readonly documentUrl?: string;
    readonly defaultTrackChanges: boolean;
    readonly requestApproval: OfficeApprovalRequester;
    readonly signal?: AbortSignal;
  },
): Promise<WordExecuteScriptResult> {
  const runner = buildOfficeScriptRunner(input.script, "word");
  const readOnly = input.readOnly === true;
  const useTrackChanges = input.useTrackChanges ?? (readOnly ? false : options.defaultTrackChanges);

  // Phase 1: Preflight checksum check in a short batch before prompting the user.
  if (input.expectedChecksum) {
    throwIfOfficeAborted(options.signal);
    await word.run((context) =>
      verifyWordScriptChecksum(context, input.expectedChecksum, options.documentUrl),
    );
  }

  // Phase 2: Await human approval outside Word.run() so no RequestContext is held open.
  throwIfOfficeAborted(options.signal);
  const approved = await options.requestApproval(
    {
      operation: "word_execute_script",
      summary: input.summary,
      target: readOnly ? "Word.run (read-only)" : "Word.run script",
      reason:
        input.reason ??
        "Running a custom Office.js script in Word always requires your confirmation.",
      codePreview: formatOfficeScriptApprovalPreview(input.script, input.args),
    },
    options.signal ? { signal: options.signal } : undefined,
  );
  throwIfOfficeAborted(options.signal);
  if (!approved) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationApprovalRejectedError",
      message: `User declined Word script: ${input.summary}`,
    });
  }

  // Phase 3: Fresh Word.run() — re-verify checksum (if set) and run the script.
  return word.run(async (context): Promise<WordExecuteScriptResult> => {
    await verifyWordScriptChecksum(context, input.expectedChecksum, options.documentUrl);

    const wordFacade = createOfficeScriptFacade(word, "word");
    const { result: rawResult, trackChangesApplied } = await withOptionalTrackChanges(
      context.document,
      () => context.sync(),
      useTrackChanges,
      async () => {
        const output = await runner(context, wordFacade, input.args ?? {});
        await context.sync();
        return output;
      },
    );

    const serialized = serializeOfficeScriptResult(rawResult);
    return {
      result: serialized.result,
      trackChangesApplied,
      ...(serialized.truncated ? { resultTruncated: true } : {}),
    };
  });
}
