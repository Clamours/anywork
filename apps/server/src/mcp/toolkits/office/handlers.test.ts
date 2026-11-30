import {
  EnvironmentId,
  OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS,
  OFFICE_AUTOMATION_PPT_V1_OPERATIONS,
  OFFICE_AUTOMATION_WORD_V1_OPERATIONS,
  OfficeAutomationClientId,
  OfficeAutomationPayloadTooLargeError,
  OfficeAutomationUnavailableError,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as OfficeAutomationBroker from "../../OfficeAutomationBroker.ts";
import * as OfficeHandlers from "./handlers.ts";
import { OfficeToolkit } from "./tools.ts";

const makeScope = (
  capabilities: ReadonlySet<McpInvocationContext.McpCapability>,
): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: EnvironmentId.make("env-1"),
  capabilities,
  issuedAt: 0,
  requestNamespace: "provider-session-1",
  thread: {
    threadId: ThreadId.make("thread-1"),
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
});

const baseLayer = Layer.mergeAll(
  OfficeAutomationBroker.layer.pipe(
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
  ),
  liveThreadsLayer,
  McpToolAccess.HandlersLayer.layer(OfficeHandlers.layer),
);

const unwrapTool = <A, E, R>(effect: Effect.Effect<Stream.Stream<A, E, R>, E, R>) =>
  effect.pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption));

describe("OfficeToolkit handlers", () => {
  it.effect("rejects office_status when the office MCP capability is disabled", () =>
    Effect.gen(function* () {
      const built = yield* OfficeToolkit;
      const error = yield* Effect.flip(
        unwrapTool(built.handle("office_status", {})).pipe(
          Effect.provideService(
            McpInvocationContext.McpInvocationContext,
            makeScope(new Set(["orchestration"])),
          ),
        ),
      );
      assert.instanceOf(error, OfficeAutomationUnavailableError);
    }).pipe(Effect.provide(baseLayer)),
  );

  it.effect("returns connected=false cleanly when no Office add-in is attached", () =>
    Effect.gen(function* () {
      const built = yield* OfficeToolkit;
      const response = yield* unwrapTool(built.handle("office_status", {})).pipe(
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          makeScope(new Set(["office"])),
        ),
      );
      assert.isFalse(response.isFailure);
      assert.deepEqual(response.result, {
        connected: false,
        activeHost: null,
        hosts: [],
      });
    }).pipe(Effect.provide(baseLayer)),
  );

  it.effect(
    "validates Excel read, batch edit cell caps, review params, and delete approval flags",
    () =>
      Effect.gen(function* () {
        const built = yield* OfficeToolkit;
        const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
        const scope = makeScope(new Set(["office"]));

        // Search mode without query rejected before hitting broker
        const missingQueryErr = yield* Effect.flip(
          unwrapTool(built.handle("excel_read", { mode: "search" })).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          ),
        );
        assert.instanceOf(missingQueryErr, OrchestratorMcpFailure);

        // Empty write_range payload rejected before hitting broker
        const invalidErr = yield* Effect.flip(
          unwrapTool(
            built.handle("excel_edit", {
              operations: [{ op: "write_range", address: "A1" }],
            }),
          ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope)),
        );
        assert.instanceOf(invalidErr, OrchestratorMcpFailure);

        // Oversized batch (>5,000 cells) rejected
        const tooBig = Array.from({ length: 501 }, () => Array.from({ length: 10 }, () => 1));
        const sizeErr = yield* Effect.flip(
          unwrapTool(
            built.handle("excel_edit", {
              operations: [{ op: "write_range", address: "A1:J501", values: tooBig }],
            }),
          ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope)),
        );
        assert.instanceOf(sizeErr, OfficeAutomationPayloadTooLargeError);

        // add_comment without cellAddress rejected
        const missingCellErr = yield* Effect.flip(
          unwrapTool(
            built.handle("excel_review", { action: "add_comment", content: "Check formula" }),
          ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope)),
        );
        assert.instanceOf(missingCellErr, OrchestratorMcpFailure);

        // Delete sheet & delete comment force requiresApproval=true on the wire request
        const seenRequests: Array<{ readonly op: string; readonly approval: boolean | undefined }> =
          [];
        const stream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("excel-1"),
          environmentId: EnvironmentId.make("env-1"),
          hostApp: "excel",
          supportedOperations: [...OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS],
        });
        const hostFiber = yield* Effect.forkChild(
          Stream.runForEach(stream, (event) => {
            if (event.type !== "request") return Effect.void;
            seenRequests.push({
              op: event.request.operation,
              approval: event.request.requiresApproval,
            });
            return broker.respond({
              clientId: OfficeAutomationClientId.make("excel-1"),
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result:
                event.request.operation === "excel_review"
                  ? { action: "delete_comment", commentId: "cmt-1" }
                  : {
                      appliedOperations: 1,
                      activeSheetName: "Sheet1",
                      overwroteNonEmptyCells: 0,
                      results: [{ op: "manage_sheet", applied: true, sheetName: "OldData" }],
                    },
            });
          }),
        );

        const deleteResult = yield* unwrapTool(
          built.handle("excel_edit", {
            operations: [{ op: "manage_sheet", action: "delete", sheetName: "OldData" }],
          }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(deleteResult.isFailure);

        const delCommentRes = yield* unwrapTool(
          built.handle("excel_review", { action: "delete_comment", commentId: "cmt-1" }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(delCommentRes.isFailure);

        assert.deepEqual(seenRequests, [
          { op: "excel_edit", approval: true },
          { op: "excel_review", approval: true },
        ]);

        yield* Fiber.interrupt(hostFiber);
      }).pipe(Effect.provide(baseLayer)),
  );

  it.effect(
    "validates Word batch edits and gates replace_body, scripts, and PowerPoint slide deletion",
    () =>
      Effect.gen(function* () {
        const built = yield* OfficeToolkit;
        const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
        const scope = makeScope(new Set(["office"]));

        const missingAnchorErr = yield* Effect.flip(
          unwrapTool(
            built.handle("word_edit", {
              operations: [
                {
                  op: "insert_paragraph",
                  position: "after",
                  text: "Inserted line",
                },
              ],
            }),
          ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope)),
        );
        assert.instanceOf(missingAnchorErr, OrchestratorMcpFailure);

        const missingTableAnchorErr = yield* Effect.flip(
          unwrapTool(
            built.handle("word_edit", {
              operations: [
                {
                  op: "insert_paragraph",
                  position: "after_table",
                  text: "After table note",
                },
              ],
            }),
          ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope)),
        );
        assert.instanceOf(missingTableAnchorErr, OrchestratorMcpFailure);

        const seenWordApprovals: Array<{
          readonly operation: string;
          readonly requiresApproval: boolean | undefined;
        }> = [];
        const wordStream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("word-1"),
          environmentId: EnvironmentId.make("env-1"),
          hostApp: "word",
          supportedOperations: [...OFFICE_AUTOMATION_WORD_V1_OPERATIONS],
        });
        const wordFiber = yield* Effect.forkChild(
          Stream.runForEach(wordStream, (event) => {
            if (event.type !== "request") return Effect.void;
            seenWordApprovals.push({
              operation: event.request.operation,
              requiresApproval: event.request.requiresApproval,
            });
            return broker.respond({
              clientId: OfficeAutomationClientId.make("word-1"),
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result:
                event.request.operation === "word_execute_script"
                  ? { result: { tables: 2 }, trackChangesApplied: false }
                  : {
                      appliedOperations: 1,
                      trackChangesApplied: true,
                      documentChecksum: "wd_new",
                      results: [{ op: "replace_body", applied: true, affectedParagraphs: 1 }],
                    },
            });
          }),
        );

        const replaceBodyRes = yield* unwrapTool(
          built.handle("word_edit", {
            operations: [{ op: "replace_body", format: "html", text: "<h1>New Report</h1>" }],
          }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(replaceBodyRes.isFailure);

        const scriptRes = yield* unwrapTool(
          built.handle("word_execute_script", {
            summary: "Count document tables",
            readOnly: true,
            script:
              "context.document.body.tables.load('items'); await context.sync(); return { tables: 2 };",
          }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(scriptRes.isFailure);
        assert.deepEqual(seenWordApprovals, [
          { operation: "word_edit", requiresApproval: true },
          { operation: "word_execute_script", requiresApproval: true },
        ]);
        yield* Fiber.interrupt(wordFiber);

        // ppt_read search validation
        const pptMissingQuery = yield* Effect.flip(
          unwrapTool(built.handle("ppt_read", { mode: "search" })).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          ),
        );
        assert.instanceOf(pptMissingQuery, OrchestratorMcpFailure);

        const seenRequiresApproval: Array<boolean | undefined> = [];
        const stream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("ppt-1"),
          environmentId: EnvironmentId.make("env-1"),
          hostApp: "powerpoint",
          supportedOperations: [...OFFICE_AUTOMATION_PPT_V1_OPERATIONS],
        });
        const hostFiber = yield* Effect.forkChild(
          Stream.runForEach(stream, (event) => {
            if (event.type !== "request") return Effect.void;
            seenRequiresApproval.push(event.request.requiresApproval);
            return broker.respond({
              clientId: OfficeAutomationClientId.make("ppt-1"),
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result: {
                appliedOperations: 1,
                slideCount: 4,
                activeSlideIndex: 1,
                results: [{ op: "delete_slide", applied: true, slideIndex: 2 }],
              },
            });
          }),
        );

        const pptDelete = yield* unwrapTool(
          built.handle("ppt_edit", {
            operations: [{ op: "delete_slide", slideIndex: 2 }],
          }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(pptDelete.isFailure);
        assert.deepEqual(seenRequiresApproval, [true]);

        yield* Fiber.interrupt(hostFiber);
      }).pipe(Effect.provide(baseLayer)),
  );

  it.effect(
    "gates excel_execute_script and ppt_execute_script behind approval and resolves workspace-contained pptxFilePath inside ppt_edit",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const pathApi = yield* Path.Path;
        const workspaceDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-pptx-" });
        const outsideDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-office-outside-" });

        const validPptxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);
        const validPptxPath = pathApi.join(workspaceDir, "deck.pptx");
        const badMagicPath = pathApi.join(workspaceDir, "fake.pptx");
        const outsidePptxPath = pathApi.join(outsideDir, "secret.pptx");
        yield* fs.writeFile(validPptxPath, validPptxBytes);
        yield* fs.writeFile(badMagicPath, new TextEncoder().encode("not-a-zip"));
        yield* fs.writeFile(outsidePptxPath, validPptxBytes);

        const projectLayer = Layer.mock(ProjectService.ProjectService)({
          getById: (id) =>
            Effect.succeed(
              id === ProjectId.make("project:mcp-test")
                ? Option.some({
                    id,
                    workspaceRoot: workspaceDir,
                  } as never)
                : Option.none(),
            ),
        });

        const built = yield* OfficeToolkit;
        const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
        const scope = makeScope(new Set(["office"]));

        const seenExcel: Array<{ readonly op: string; readonly approval: boolean | undefined }> =
          [];
        const excelStream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("excel-script-1"),
          environmentId: EnvironmentId.make("env-1"),
          hostApp: "excel",
          supportedOperations: [...OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS],
        });
        const excelFiber = yield* Effect.forkChild(
          Stream.runForEach(excelStream, (event) => {
            if (event.type !== "request") return Effect.void;
            seenExcel.push({
              op: event.request.operation,
              approval: event.request.requiresApproval,
            });
            return broker.respond({
              clientId: OfficeAutomationClientId.make("excel-script-1"),
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result: { result: { rows: 10 } },
            });
          }),
        );

        const xlScriptRes = yield* unwrapTool(
          built.handle("excel_execute_script", {
            summary: "Inspect used rows",
            readOnly: true,
            script: "return { rows: 10 };",
          }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(xlScriptRes.isFailure);
        assert.deepEqual(seenExcel, [{ op: "excel_execute_script", approval: true }]);
        yield* Fiber.interrupt(excelFiber);

        const seenPpt: Array<{
          readonly op: string;
          readonly approval: boolean | undefined;
          readonly payload: Record<string, unknown>;
        }> = [];
        const pptStream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("ppt-high-1"),
          environmentId: EnvironmentId.make("env-1"),
          hostApp: "powerpoint",
          supportedOperations: [...OFFICE_AUTOMATION_PPT_V1_OPERATIONS],
        });
        const pptFiber = yield* Effect.forkChild(
          Stream.runForEach(pptStream, (event) => {
            if (event.type !== "request") return Effect.void;
            seenPpt.push({
              op: event.request.operation,
              approval: event.request.requiresApproval,
              payload: event.request.input as Record<string, unknown>,
            });
            return broker.respond({
              clientId: OfficeAutomationClientId.make("ppt-high-1"),
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result:
                event.request.operation === "ppt_execute_script"
                  ? { result: { ok: true } }
                  : {
                      appliedOperations: 1,
                      slideCount: 3,
                      activeSlideIndex: 1,
                      results: [
                        {
                          op: "insert_slides_from_base64",
                          applied: true,
                          slideIndex: 1,
                          slideId: "s-new",
                          affectedCount: 1,
                        },
                      ],
                    },
            });
          }),
        );

        // Reject out-of-workspace path traversal cleanly.
        const traversalErr = yield* Effect.flip(
          unwrapTool(
            built.handle("ppt_edit", {
              operations: [
                {
                  op: "insert_slides_from_base64",
                  pptxFilePath: outsidePptxPath,
                },
              ],
            }),
          ).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provide(projectLayer),
          ),
        );
        assert.instanceOf(traversalErr, OrchestratorMcpFailure);
        assert.equal(traversalErr.code, "capability_denied");

        // Reject non-ZIP fake .pptx file.
        const invalidZipErr = yield* Effect.flip(
          unwrapTool(
            built.handle("ppt_edit", {
              operations: [
                {
                  op: "insert_slides_from_base64",
                  pptxFilePath: "fake.pptx",
                },
              ],
            }),
          ).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provide(projectLayer),
          ),
        );
        assert.instanceOf(invalidZipErr, OrchestratorMcpFailure);

        // Valid workspace .pptx is encoded server-side and sent as base64File without pptxFilePath.
        const injectRes = yield* unwrapTool(
          built.handle("ppt_edit", {
            operations: [
              {
                op: "insert_slides_from_base64",
                pptxFilePath: "deck.pptx",
                targetSlideIndex: 0,
                replaceTargetSlide: true,
              },
            ],
          }),
        ).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.provide(projectLayer),
        );
        assert.isFalse(injectRes.isFailure);

        const pptScriptRes = yield* unwrapTool(
          built.handle("ppt_execute_script", {
            summary: "Inspect layouts",
            readOnly: true,
            script: "return { ok: true };",
          }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(pptScriptRes.isFailure);

        assert.equal(seenPpt.length, 2);
        assert.equal(seenPpt[0]?.op, "ppt_edit");
        assert.equal(seenPpt[0]?.approval, true);
        const sentOps = seenPpt[0]?.payload.operations as Array<Record<string, unknown>>;
        assert.equal(sentOps[0]?.base64File, Buffer.from(validPptxBytes).toString("base64"));
        assert.isUndefined(sentOps[0]?.pptxFilePath);
        assert.equal(seenPpt[1]?.op, "ppt_execute_script");
        assert.equal(seenPpt[1]?.approval, true);

        yield* Fiber.interrupt(pptFiber);
      }).pipe(Effect.provide(Layer.mergeAll(baseLayer, NodeServices.layer))),
  );

  it.effect(
    "validates Word read, batch edit, and review parameters and gates destructive review actions",
    () =>
      Effect.gen(function* () {
        const built = yield* OfficeToolkit;
        const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
        const scope = makeScope(new Set(["office"]));

        const missingQueryErr = yield* Effect.flip(
          unwrapTool(built.handle("word_read", { mode: "search" })).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          ),
        );
        assert.instanceOf(missingQueryErr, OrchestratorMcpFailure);

        const missingRowIdxErr = yield* Effect.flip(
          unwrapTool(
            built.handle("word_edit", {
              operations: [
                {
                  op: "add_table_rows",
                  tableIndex: 0,
                  insertLocation: "after_row",
                  values: [["A", "B"]],
                },
              ],
            }),
          ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope)),
        );
        assert.instanceOf(missingRowIdxErr, OrchestratorMcpFailure);

        const missingReplyContentErr = yield* Effect.flip(
          unwrapTool(
            built.handle("word_review", {
              action: "reply_comment",
              commentId: "cmt-1",
            }),
          ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope)),
        );
        assert.instanceOf(missingReplyContentErr, OrchestratorMcpFailure);

        const missingChangeIndexErr = yield* Effect.flip(
          unwrapTool(built.handle("word_review", { action: "accept_change" })).pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          ),
        );
        assert.instanceOf(missingChangeIndexErr, OrchestratorMcpFailure);

        const seen: Array<{ readonly op: string; readonly approval: boolean | undefined }> = [];
        const wordStream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("word-review-1"),
          environmentId: EnvironmentId.make("env-1"),
          hostApp: "word",
          supportedOperations: [...OFFICE_AUTOMATION_WORD_V1_OPERATIONS],
        });
        const wordFiber = yield* Effect.forkChild(
          Stream.runForEach(wordStream, (event) => {
            if (event.type !== "request") return Effect.void;
            seen.push({
              op: event.request.operation,
              approval: event.request.requiresApproval,
            });
            const reqInput = event.request.input as {
              readonly mode?: string;
              readonly action?: string;
            };
            const result =
              event.request.operation === "word_read"
                ? {
                    mode: reqInput.mode ?? "selection",
                    documentTitle: "Doc.docx",
                    irSource: "ooxml",
                    totalBlocks: 2,
                    totalParagraphs: 2,
                    totalTables: 0,
                    totalChars: 20,
                    trackChangesSupported: true,
                    trackChangesMode: "TrackAll",
                    documentChecksum: "wd_chk",
                    selection: null,
                    selectionLocation: null,
                  }
                : {
                    action: reqInput.action ?? "reply_comment",
                    commentId: null,
                    affectedChanges: 0,
                  };
            return broker.respond({
              clientId: OfficeAutomationClientId.make("word-review-1"),
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result,
            });
          }),
        );

        const searchRes = yield* unwrapTool(
          built.handle("word_read", { mode: "search", query: "马锡五" }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(searchRes.isFailure);

        const readTableRes = yield* unwrapTool(built.handle("word_read", { mode: "table" })).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        );
        assert.isFalse(readTableRes.isFailure);

        const readReviewRes = yield* unwrapTool(
          built.handle("word_read", { mode: "review", includeReview: "all" }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(readReviewRes.isFailure);

        const replyRes = yield* unwrapTool(
          built.handle("word_review", {
            action: "reply_comment",
            commentId: "cmt-1",
            content: "Fixed in section 2.",
          }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(replyRes.isFailure);

        const deleteCommentRes = yield* unwrapTool(
          built.handle("word_review", {
            action: "delete_comment",
            commentId: "cmt-1",
          }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(deleteCommentRes.isFailure);

        const acceptAllRes = yield* unwrapTool(
          built.handle("word_review", { action: "accept_all_changes" }),
        ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, scope));
        assert.isFalse(acceptAllRes.isFailure);

        assert.deepEqual(seen, [
          { op: "word_read", approval: undefined },
          { op: "word_read", approval: undefined },
          { op: "word_read", approval: undefined },
          { op: "word_review", approval: undefined },
          { op: "word_review", approval: true },
          { op: "word_review", approval: true },
        ]);

        yield* Fiber.interrupt(wordFiber);
      }).pipe(Effect.provide(baseLayer)),
  );
});
