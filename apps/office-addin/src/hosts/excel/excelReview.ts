import type { ExcelReviewInput, ExcelReviewResult } from "@t3tools/contracts";

import {
  OfficeAdapterError,
  throwIfOfficeAborted,
  type OfficeApprovalRequester,
} from "../OfficeHostAdapter.ts";
import { normalizeSheetAndAddress } from "../officeChecksum.logic.ts";
import type { ExcelComment, ExcelNamespace, ExcelRequestContext } from "../officeGlobal.d.ts";

async function findExcelCommentById(
  context: ExcelRequestContext,
  commentId: string,
): Promise<ExcelComment> {
  const comments = context.workbook.comments;
  if (!comments) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationUnsupportedOperationError",
      message: "This Excel version does not support threaded comments (ExcelApi 1.10+).",
    });
  }
  if (typeof comments.getItemOrNullObject === "function") {
    const found = comments.getItemOrNullObject(commentId);
    found.load(["isNullObject", "id", "resolved", "content"]);
    await context.sync();
    if (!found.isNullObject) return found;
  } else if (typeof comments.load === "function") {
    comments.load("items/id,items/resolved,items/content");
    await context.sync();
    const match = (comments.items ?? []).find((c) => c.id === commentId);
    if (match) return match;
  }
  throw new OfficeAdapterError({
    errorTag: "OfficeAutomationExecutionError",
    message: `Excel comment "${commentId}" was not found. Call excel_read(mode: "comments") to refresh comment IDs.`,
  });
}

export async function executeExcelReview(
  excel: ExcelNamespace,
  input: ExcelReviewInput,
  options: {
    readonly requiresApproval?: boolean;
    readonly requestApproval: OfficeApprovalRequester;
    readonly signal?: AbortSignal;
  },
): Promise<ExcelReviewResult> {
  if (input.action === "delete_comment" || options.requiresApproval === true) {
    throwIfOfficeAborted(options.signal);
    const approved = await options.requestApproval(
      {
        operation: "excel_review",
        summary:
          input.action === "delete_comment"
            ? `Delete Excel comment ${input.commentId ?? ""}`.trim()
            : `Apply Excel review action (${input.action})`,
        target: input.commentId ?? input.cellAddress ?? "Excel comment",
        reason:
          input.action === "delete_comment"
            ? "Deleting a threaded comment permanently removes it and all its replies."
            : `Confirm ${input.action} on Excel comment.`,
      },
      options.signal ? { signal: options.signal } : undefined,
    );
    throwIfOfficeAborted(options.signal);
    if (!approved) {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationApprovalRejectedError",
        message:
          input.action === "delete_comment"
            ? "User declined deleting Excel comment."
            : `User declined Excel review action (${input.action}).`,
      });
    }
  }

  return excel.run(async (context): Promise<ExcelReviewResult> => {
    if (!context.workbook.comments) {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationUnsupportedOperationError",
        message: "This Excel version does not support threaded comments (ExcelApi 1.10+).",
      });
    }

    switch (input.action) {
      case "add_comment": {
        if (!input.cellAddress || !input.content) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: "`cellAddress` and `content` are required for add_comment.",
          });
        }
        const active = context.workbook.worksheets.getActiveWorksheet();
        active.load("name");
        await context.sync();
        const normalized = normalizeSheetAndAddress(
          input.cellAddress,
          active.name,
          input.sheetName,
        );
        const comment = context.workbook.comments.add(normalized.fullAddress, input.content);
        comment.load("id");
        await context.sync();
        return {
          action: "add_comment",
          sheetName: normalized.sheetName,
          cellAddress: normalized.rangeAddress,
          commentId: comment.id,
        };
      }

      case "reply_comment": {
        if (!input.commentId || !input.content) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: "`commentId` and `content` are required for reply_comment.",
          });
        }
        const comment = await findExcelCommentById(context, input.commentId);
        if (!comment.replies || typeof comment.replies.add !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message: "This Excel version does not support replying to threaded comments.",
          });
        }
        const reply = comment.replies.add(input.content);
        reply.load("id");
        await context.sync();
        return {
          action: "reply_comment",
          commentId: input.commentId,
          replyId: reply.id,
        };
      }

      case "resolve_comment":
      case "reopen_comment": {
        if (!input.commentId) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `\`commentId\` is required for ${input.action}.`,
          });
        }
        const comment = await findExcelCommentById(context, input.commentId);
        const nextResolved = input.action === "resolve_comment";
        comment.resolved = nextResolved;
        await context.sync();
        return {
          action: input.action,
          commentId: input.commentId,
          resolved: nextResolved,
        };
      }

      case "delete_comment": {
        if (!input.commentId) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: "`commentId` is required for delete_comment.",
          });
        }
        const comment = await findExcelCommentById(context, input.commentId);
        if (typeof comment.delete !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message: "This Excel version does not support deleting threaded comments.",
          });
        }
        comment.delete();
        await context.sync();
        return {
          action: "delete_comment",
          commentId: input.commentId,
        };
      }
    }
  });
}
