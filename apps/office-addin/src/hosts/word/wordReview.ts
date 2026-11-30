import type {
  WordCommentItem,
  WordCommentReplyItem,
  WordReviewInput,
  WordReviewResult,
  WordReviewSummary,
  WordTrackedChangeItem,
} from "@t3tools/contracts";

import {
  OfficeAdapterError,
  throwIfOfficeAborted,
  type OfficeApprovalPrompt,
  type OfficeApprovalRequester,
} from "../OfficeHostAdapter.ts";
import type { WordNamespace, WordRange, WordRequestContext } from "../officeGlobal.d.ts";
import { formatOfficeDateIso, type WordDocumentIr } from "./wordOoxmlIr.logic.ts";

const MAX_REVIEW_ANCHOR_CHARS = 200;
const MAX_TRACKED_CHANGE_PREVIEW_CHARS = 400;

export async function readWordReviewSummary(
  context: WordRequestContext,
  ir: WordDocumentIr,
  options: {
    readonly include: "all" | "comments" | "tracked_changes";
    readonly includeResolvedComments: boolean;
    readonly maxItems: number;
  },
): Promise<WordReviewSummary> {
  const body = context.document.body;
  const maxItems = Math.max(1, Math.min(options.maxItems, 200));

  let commentsSupported = false;
  let totalComments = 0;
  let commentsTruncated = false;
  const comments: Array<WordCommentItem> = [];

  if (options.include === "all" || options.include === "comments") {
    if (typeof body.getComments === "function") {
      try {
        const commentsCol = body.getComments();
        commentsCol.load("items");
        await context.sync();
        commentsSupported = true;

        const scanLimit = 200;
        const inspected = commentsCol.items.slice(0, scanLimit);
        const anchorRanges = inspected.map((comment) => {
          comment.load(["id", "authorName", "authorEmail", "creationDate", "resolved", "content"]);
          comment.replies?.load("items");
          const range = comment.getRange?.();
          range?.load("text");
          return range ?? null;
        });
        if (inspected.length > 0) {
          await context.sync();
        }

        const filteredEntries = inspected
          .map((comment, idx) => ({ comment, anchorRange: anchorRanges[idx] ?? null }))
          .filter(({ comment }) => options.includeResolvedComments || comment.resolved !== true);

        totalComments = filteredEntries.length;
        commentsTruncated =
          filteredEntries.length > maxItems || commentsCol.items.length > scanLimit;
        const kept = filteredEntries.slice(0, maxItems);

        let hasReplies = false;
        for (const { comment } of kept) {
          const replyItems = comment.replies?.items ?? [];
          for (const reply of replyItems) {
            hasReplies = true;
            reply.load(["id", "authorName", "authorEmail", "creationDate", "content"]);
          }
        }
        if (hasReplies) {
          await context.sync();
        }

        for (let idx = 0; idx < kept.length; idx += 1) {
          const { comment, anchorRange } = kept[idx]!;
          const replies: Array<WordCommentReplyItem> = (comment.replies?.items ?? []).map(
            (reply, replyIdx) => ({
              id: reply.id ?? `reply-${idx}-${replyIdx}`,
              authorName: reply.authorName?.trim() || "Unknown",
              authorEmail: reply.authorEmail?.trim() || null,
              creationDate: formatOfficeDateIso(reply.creationDate),
              content: reply.content ?? "",
            }),
          );
          const rawAnchor = (anchorRange?.text ?? "").trim();
          comments.push({
            id: comment.id ?? `comment-${idx}`,
            authorName: comment.authorName?.trim() || "Unknown",
            authorEmail: comment.authorEmail?.trim() || null,
            creationDate: formatOfficeDateIso(comment.creationDate),
            resolved: comment.resolved === true,
            anchoredText:
              rawAnchor.length > MAX_REVIEW_ANCHOR_CHARS
                ? `${rawAnchor.slice(0, MAX_REVIEW_ANCHOR_CHARS)}…`
                : rawAnchor,
            content: comment.content ?? "",
            replies,
          });
        }
      } catch {
        commentsSupported = false;
      }
    }
  }

  let trackedChangesSupported = false;
  let trackedChangesSource: "native" | "ooxml_fallback" | "unavailable" = "unavailable";
  let canAcceptRejectTrackedChanges = false;
  let totalTrackedChanges = 0;
  let trackedChangesTruncated = false;
  let trackedChanges: Array<WordTrackedChangeItem> = [];

  if (options.include === "all" || options.include === "tracked_changes") {
    let nativeLoaded = false;
    if (typeof body.getTrackedChanges === "function") {
      try {
        const tcCol = body.getTrackedChanges();
        tcCol.load("items");
        await context.sync();
        nativeLoaded = true;
        trackedChangesSupported = true;
        trackedChangesSource = "native";
        canAcceptRejectTrackedChanges = true;
        totalTrackedChanges = tcCol.items.length;
        trackedChangesTruncated = totalTrackedChanges > maxItems;

        const slice = tcCol.items.slice(0, maxItems);
        for (const item of slice) {
          item.load(["author", "date", "text", "type"]);
        }
        if (slice.length > 0) {
          await context.sync();
        }

        trackedChanges = slice.map((item, idx) => {
          const rawType = item.type ?? "None";
          const type: WordTrackedChangeItem["type"] =
            rawType === "Added" || rawType === "Deleted" ? rawType : "None";
          const rawText = item.text ?? "";
          return {
            index: idx,
            type,
            author: item.author?.trim() || "Unknown",
            date: formatOfficeDateIso(item.date),
            text:
              rawText.length > MAX_TRACKED_CHANGE_PREVIEW_CHARS
                ? `${rawText.slice(0, MAX_TRACKED_CHANGE_PREVIEW_CHARS)}…`
                : rawText,
          };
        });
      } catch {
        nativeLoaded = false;
      }
    }

    if (!nativeLoaded && ir.irSource === "ooxml") {
      trackedChangesSupported = true;
      trackedChangesSource = "ooxml_fallback";
      canAcceptRejectTrackedChanges = false;
      totalTrackedChanges = ir.ooxmlTrackedChanges.length;
      trackedChangesTruncated = ir.ooxmlTrackedChanges.length > maxItems;
      trackedChanges = ir.ooxmlTrackedChanges.slice(0, maxItems);
    }
  }

  return {
    commentsSupported,
    trackedChangesSupported,
    trackedChangesSource,
    canAcceptRejectTrackedChanges,
    totalComments,
    totalTrackedChanges,
    commentsTruncated,
    trackedChangesTruncated,
    comments,
    trackedChanges,
  };
}

export async function executeWordReview(
  word: WordNamespace,
  input: WordReviewInput,
  options: {
    readonly requiresApproval?: boolean;
    readonly requestApproval: OfficeApprovalRequester;
    readonly signal?: AbortSignal;
  },
): Promise<WordReviewResult> {
  const runReviewAction = (
    skipApproval: boolean,
  ): Promise<
    | { readonly kind: "done"; readonly result: WordReviewResult }
    | {
        readonly kind: "needs_approval";
        readonly prompt: OfficeApprovalPrompt;
        readonly declineMessage: string;
      }
  > =>
    word.run(async (context) => {
      const body = context.document.body;

      if (input.action === "add_comment") {
        if (!input.content) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: "`content` is required when action is `add_comment`.",
          });
        }

        let anchorRange: WordRange;
        if (input.searchText) {
          let matches;
          if (input.paragraphIndex !== undefined) {
            body.paragraphs.load("text");
            await context.sync();
            const paragraph = body.paragraphs.items[input.paragraphIndex];
            if (!paragraph) {
              throw new OfficeAdapterError({
                errorTag: "OfficeAutomationExecutionError",
                message: `Paragraph index ${input.paragraphIndex} is out of bounds.`,
              });
            }
            matches = paragraph.search(input.searchText, { matchCase: false });
          } else {
            matches = body.search(input.searchText, { matchCase: false });
          }
          matches.load("text");
          await context.sync();
          const found = matches.items[0];
          if (!found) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Could not find "${input.searchText}" to anchor the review comment.`,
            });
          }
          anchorRange = found;
        } else if (input.paragraphIndex !== undefined) {
          body.paragraphs.load("text");
          await context.sync();
          const paragraph = body.paragraphs.items[input.paragraphIndex];
          if (!paragraph) {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationExecutionError",
              message: `Paragraph index ${input.paragraphIndex} is out of bounds.`,
            });
          }
          anchorRange = paragraph.getRange("Whole");
          anchorRange.load("text");
          await context.sync();
        } else {
          anchorRange = context.document.getSelection();
          anchorRange.load("text");
          await context.sync();
        }

        if (typeof anchorRange.insertComment !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message:
              "This version of Microsoft Word does not support inserting comments via Office.js (requires WordApi 1.4+).",
          });
        }
        const comment = anchorRange.insertComment(input.content);
        comment.load("id");
        await context.sync();

        return {
          kind: "done" as const,
          result: {
            action: "add_comment" as const,
            commentId: comment.id ?? null,
            anchoredText: (anchorRange.text ?? "").trim().slice(0, MAX_REVIEW_ANCHOR_CHARS),
          },
        };
      }

      if (
        input.action === "reply_comment" ||
        input.action === "resolve_comment" ||
        input.action === "reopen_comment" ||
        input.action === "delete_comment"
      ) {
        if (!input.commentId) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `\`commentId\` is required when action is \`${input.action}\`.`,
          });
        }
        if (input.action === "reply_comment" && !input.content) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: "`content` is required when action is `reply_comment`.",
          });
        }
        if (typeof body.getComments !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message:
              "This version of Microsoft Word does not support managing comments via Office.js (requires WordApi 1.4+).",
          });
        }

        const commentsCol = body.getComments();
        commentsCol.load("items");
        await context.sync();
        for (const c of commentsCol.items) {
          c.load(["id", "authorName", "content", "resolved"]);
        }
        if (commentsCol.items.length > 0) {
          await context.sync();
        }

        const target = commentsCol.items.find((c) => c.id === input.commentId);
        if (!target) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Comment "${input.commentId}" was not found. Call word_read(mode: "review") to refresh comment IDs.`,
          });
        }

        if (
          !skipApproval &&
          (input.action === "delete_comment" || options.requiresApproval === true)
        ) {
          return {
            kind: "needs_approval" as const,
            declineMessage: `User declined ${input.action} on comment "${input.commentId}".`,
            prompt: {
              operation: "word_review" as const,
              summary:
                input.action === "delete_comment"
                  ? "Delete Word comment thread"
                  : `Update Word comment (${input.action})`,
              target: `Comment ${input.commentId}`,
              reason:
                input.reason ??
                (input.action === "delete_comment"
                  ? "Deleting a review comment permanently removes the comment thread."
                  : `Confirm ${input.action} on comment ${input.commentId}.`),
              previewRows: [
                {
                  label: target.authorName?.trim() || "Comment",
                  before: (target.content ?? "").slice(0, 120) || "∅",
                  after:
                    input.action === "delete_comment"
                      ? "∅"
                      : input.action === "reply_comment"
                        ? (input.content ?? "").slice(0, 120)
                        : input.action === "resolve_comment"
                          ? "Resolved"
                          : "Open",
                },
              ],
            },
          };
        }

        if (input.action === "reply_comment") {
          if (typeof target.reply !== "function") {
            throw new OfficeAdapterError({
              errorTag: "OfficeAutomationUnsupportedOperationError",
              message:
                "This version of Microsoft Word does not support replying to comments via Office.js.",
            });
          }
          const reply = target.reply(input.content!);
          reply.load("id");
          await context.sync();
          return {
            kind: "done" as const,
            result: {
              action: "reply_comment" as const,
              commentId: input.commentId,
              replyId: reply.id ?? null,
              affectedChanges: 0,
            },
          };
        }

        if (input.action === "resolve_comment" || input.action === "reopen_comment") {
          const nextResolved = input.action === "resolve_comment";
          target.resolved = nextResolved;
          await context.sync();
          return {
            kind: "done" as const,
            result: {
              action: input.action,
              commentId: input.commentId,
              resolved: nextResolved,
              affectedChanges: 0,
            },
          };
        }

        if (typeof target.delete !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message:
              "This version of Microsoft Word does not support deleting comments via Office.js.",
          });
        }
        target.delete();
        await context.sync();
        return {
          kind: "done" as const,
          result: {
            action: "delete_comment" as const,
            commentId: input.commentId,
            affectedChanges: 0,
          },
        };
      }

      // Tracked-change actions: accept_change, reject_change, accept_all_changes, reject_all_changes
      if (typeof body.getTrackedChanges !== "function") {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationUnsupportedOperationError",
          message:
            "This version of Microsoft Word does not support accepting or rejecting tracked changes via Office.js (requires WordApi 1.6+).",
        });
      }

      const tcCol = body.getTrackedChanges();
      tcCol.load("items");
      await context.sync();
      const initialCount = tcCol.items.length;

      if (input.action === "accept_change" || input.action === "reject_change") {
        if (input.changeIndex === undefined) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `\`changeIndex\` is required when action is \`${input.action}\`.`,
          });
        }
        const target = tcCol.items[input.changeIndex];
        if (!target) {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationExecutionError",
            message: `Tracked change index ${input.changeIndex} does not exist (${initialCount} tracked changes total).`,
          });
        }
        target.load(["author", "type", "text"]);
        await context.sync();

        if (!skipApproval && options.requiresApproval === true) {
          return {
            kind: "needs_approval" as const,
            declineMessage: `User declined ${input.action} on tracked change #${input.changeIndex + 1}.`,
            prompt: {
              operation: "word_review" as const,
              summary: `${input.action === "accept_change" ? "Accept" : "Reject"} tracked change #${input.changeIndex + 1}`,
              target: `Tracked change #${input.changeIndex + 1}`,
              reason:
                input.reason ??
                `Confirm ${input.action === "accept_change" ? "accepting" : "rejecting"} tracked change #${input.changeIndex + 1}.`,
              previewRows: [
                {
                  label: `${target.type ?? "Change"} (${target.author?.trim() || "Unknown"})`,
                  before: (target.text ?? "").slice(0, 120) || "∅",
                  after: input.action === "accept_change" ? "Accept" : "Reject",
                },
              ],
            },
          };
        }

        const mutator = input.action === "accept_change" ? target.accept : target.reject;
        if (typeof mutator !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message: `This version of Microsoft Word does not support trackedChange.${input.action === "accept_change" ? "accept" : "reject"}() via Office.js.`,
          });
        }
        mutator.call(target);
        await context.sync();

        return {
          kind: "done" as const,
          result: {
            action: input.action,
            commentId: null,
            affectedChanges: 1,
            remainingTrackedChanges: Math.max(0, initialCount - 1),
          },
        };
      }

      // accept_all_changes | reject_all_changes
      if (initialCount === 0) {
        return {
          kind: "done" as const,
          result: {
            action: input.action,
            commentId: null,
            affectedChanges: 0,
            remainingTrackedChanges: 0,
          },
        };
      }

      const isAcceptAll = input.action === "accept_all_changes";
      if (!skipApproval) {
        const previewSlice = tcCol.items.slice(0, 5);
        for (const item of previewSlice) {
          item.load(["author", "type", "text"]);
        }
        await context.sync();
        return {
          kind: "needs_approval" as const,
          declineMessage: `User declined ${input.action} for ${initialCount} tracked changes.`,
          prompt: {
            operation: "word_review" as const,
            summary: `${isAcceptAll ? "Accept" : "Reject"} all ${initialCount} tracked changes in Word`,
            target: `${initialCount} tracked change(s)`,
            reason:
              input.reason ??
              `${isAcceptAll ? "Accepting" : "Rejecting"} every tracked change in the document requires confirmation in the Office task pane.`,
            previewRows: previewSlice.map((item, idx) => ({
              label: `#${idx + 1} ${item.type ?? "Change"}`,
              before: (item.text ?? "").slice(0, 120) || "∅",
              after: isAcceptAll ? "Accept" : "Reject",
            })),
          },
        };
      }

      for (let i = tcCol.items.length - 1; i >= 0; i -= 1) {
        const item = tcCol.items[i]!;
        const mutator = isAcceptAll ? item.accept : item.reject;
        if (typeof mutator !== "function") {
          throw new OfficeAdapterError({
            errorTag: "OfficeAutomationUnsupportedOperationError",
            message: `This version of Microsoft Word does not support trackedChange.${isAcceptAll ? "accept" : "reject"}() via Office.js.`,
          });
        }
        mutator.call(item);
      }
      await context.sync();

      return {
        kind: "done" as const,
        result: {
          action: input.action,
          commentId: null,
          affectedChanges: initialCount,
          remainingTrackedChanges: 0,
        },
      };
    });

  // Phase 1: Preflight (or execute immediately if no approval is needed).
  throwIfOfficeAborted(options.signal);
  const phase1 = await runReviewAction(false);
  if (phase1.kind === "done") {
    return phase1.result;
  }

  // Phase 2: Await human approval strictly outside Word.run().
  throwIfOfficeAborted(options.signal);
  const approved = await options.requestApproval(
    phase1.prompt,
    options.signal ? { signal: options.signal } : undefined,
  );
  throwIfOfficeAborted(options.signal);
  if (!approved) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationApprovalRejectedError",
      message: phase1.declineMessage,
    });
  }

  // Phase 3: Fresh Word.run() to re-locate targets and commit the approved action.
  const phase3 = await runReviewAction(true);
  if (phase3.kind !== "done") {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationExecutionError",
      message: `Unexpected approval state after confirming ${input.action}.`,
    });
  }
  return phase3.result;
}
