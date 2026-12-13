import {
  EnvironmentId,
  OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS,
  OFFICE_AUTOMATION_PPT_V1_OPERATIONS,
  OFFICE_AUTOMATION_WORD_V1_OPERATIONS,
  OfficeAutomationClientId,
  OfficeAutomationConflictError,
  OfficeAutomationHostDisconnectedError,
  OfficeAutomationNoAvailableHostError,
  OfficeAutomationTimeoutError,
  OfficeAutomationUnsupportedOperationError,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";
import * as OfficeAutomationBroker from "./OfficeAutomationBroker.ts";

const makeScope = (
  overrides?: Partial<{
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  }>,
): McpInvocationContext.McpThreadInvocationScope => ({
  environmentId: overrides?.environmentId ?? EnvironmentId.make("env-1"),
  capabilities: new Set(["office"] as const),
  issuedAt: 0,
  requestNamespace: "session-1",
  thread: {
    threadId: overrides?.threadId ?? ThreadId.make("thread-1"),
    providerSessionId: "session-1",
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  },
  client: undefined,
});

const makeLayer = (projects: ReadonlyArray<{ id: ProjectId; workspaceRoot: string }> = []) =>
  OfficeAutomationBroker.layer.pipe(
    Layer.provide(NodeCrypto.layer),
    Layer.provide(NodeServices.layer),
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        snapshot: Effect.succeed({
          updatedAt: "2026-01-01T00:00:00.000Z",
          projects: projects.map((project) => ({
            id: project.id,
            title: "Space",
            workspaceRoot: project.workspaceRoot,
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            deletedAt: null,
          })),
        }),
      }),
    ),
  );

describe("OfficeAutomationBroker", () => {
  it.effect(
    "routes requests to the bound Excel host, resolves contained Space paths, and settles responses",
    () =>
      Effect.gen(function* () {
        const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
        const stream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("excel-client-1"),
          environmentId: EnvironmentId.make("env-1"),
          hostApp: "excel",
          hostPlatform: "macos",
          documentTitle: "Budget.xlsx",
          documentUrl: "file:///workspaces/q4/Budget.xlsx",
          boundThreadId: ThreadId.make("thread-1"),
          supportedOperations: [...OFFICE_AUTOMATION_EXCEL_V1_OPERATIONS],
        });

        const hostFiber = yield* Effect.forkChild(
          Stream.runForEach(stream, (event) =>
            event.type === "request"
              ? broker.respond({
                  clientId: OfficeAutomationClientId.make("excel-client-1"),
                  connectionId: event.connectionId,
                  requestId: event.request.requestId,
                  ok: true,
                  result: { sheetName: "Summary", address: "A1:B2", values: [["Q4", 100]] },
                })
              : Effect.void,
          ),
        );

        const hosts = yield* broker.listHosts(EnvironmentId.make("env-1"));
        assert.equal(hosts.length, 1);
        assert.equal(hosts[0]?.matchedProjectId, ProjectId.make("space-q4"));

        const response = yield* broker.invoke<{ sheetName: string; address: string }>({
          scope: makeScope(),
          operation: "excel_read",
          hostApp: "excel",
          input: { mode: "range", address: "A1:B2" },
        });
        assert.equal(response.sheetName, "Summary");
        assert.equal(response.address, "A1:B2");

        yield* Fiber.interrupt(hostFiber);
      }).pipe(
        Effect.provide(
          makeLayer([
            { id: ProjectId.make("space-q4"), workspaceRoot: "/workspaces/q4" },
            { id: ProjectId.make("space-other"), workspaceRoot: "/workspaces/other" },
          ]),
        ),
      ),
  );

  it.effect("never matches documents outside registered Space roots", () =>
    Effect.gen(function* () {
      const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
      const stream = yield* broker.connect({
        clientId: OfficeAutomationClientId.make("excel-outside"),
        environmentId: EnvironmentId.make("env-1"),
        hostApp: "excel",
        documentUrl: "file:///workspaces/q4-evil/secret.xlsx",
      });
      const hostFiber = yield* Effect.forkChild(Stream.runDrain(stream));
      const hosts = yield* broker.listHosts(EnvironmentId.make("env-1"));
      assert.isNull(hosts[0]?.matchedProjectId);
      yield* Fiber.interrupt(hostFiber);
    }).pipe(
      Effect.provide(
        makeLayer([{ id: ProjectId.make("space-q4"), workspaceRoot: "/workspaces/q4" }]),
      ),
    ),
  );

  it.effect("classifies remote OfficeAutomationConflictError accurately", () =>
    Effect.gen(function* () {
      const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
      const stream = yield* broker.connect({
        clientId: OfficeAutomationClientId.make("excel-conflict"),
        environmentId: EnvironmentId.make("env-1"),
        hostApp: "excel",
      });
      const hostFiber = yield* Effect.forkChild(
        Stream.runForEach(stream, (event) =>
          event.type === "request"
            ? broker.respond({
                clientId: OfficeAutomationClientId.make("excel-conflict"),
                connectionId: event.connectionId,
                requestId: event.request.requestId,
                ok: false,
                error: {
                  _tag: "OfficeAutomationConflictError",
                  message: "Range B2:C4 was modified by the user",
                  detail: {
                    address: "Sheet1!B2:C4",
                    expectedChecksum: "old",
                    actualChecksum: "new",
                  },
                },
              })
            : Effect.void,
        ),
      );

      const error = yield* Effect.flip(
        broker.invoke<Record<string, unknown>>({
          scope: makeScope(),
          operation: "excel_edit",
          hostApp: "excel",
          input: { operations: [{ op: "write_range", address: "B2:C4", values: [[1, 2]] }] },
        }),
      );
      assert.instanceOf(error, OfficeAutomationConflictError);
      assert.equal(error.address, "Sheet1!B2:C4");
      assert.equal(error.expectedChecksum, "old");
      assert.equal(error.actualChecksum, "new");

      yield* Fiber.interrupt(hostFiber);

      // Remote OfficeAutomationUnsupportedOperationError must preserve the host's actionable detail.
      const pptStream = yield* broker.connect({
        clientId: OfficeAutomationClientId.make("ppt-unsupported"),
        environmentId: EnvironmentId.make("env-1"),
        hostApp: "powerpoint",
      });
      const pptFiber = yield* Effect.forkChild(
        Stream.runForEach(pptStream, (event) =>
          event.type === "request"
            ? broker.respond({
                clientId: OfficeAutomationClientId.make("ppt-unsupported"),
                connectionId: event.connectionId,
                requestId: event.request.requestId,
                ok: false,
                error: {
                  _tag: "OfficeAutomationUnsupportedOperationError",
                  message:
                    "Microsoft PowerPoint Office.js does not expose speaker notes (notesSlide).",
                },
              })
            : Effect.void,
        ),
      );
      const unsupportedErr = yield* Effect.flip(
        broker.invoke<Record<string, unknown>>({
          scope: makeScope(),
          operation: "ppt_edit",
          hostApp: "powerpoint",
          input: { operations: [{ op: "edit_notes", slideIndex: 0, notes: "hello" }] },
        }),
      );
      assert.instanceOf(unsupportedErr, OfficeAutomationUnsupportedOperationError);
      assert.equal(
        unsupportedErr.detail,
        "Microsoft PowerPoint Office.js does not expose speaker notes (notesSlide).",
      );
      assert.include(unsupportedErr.message, "notesSlide");

      yield* Fiber.interrupt(pptFiber);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("fails pending requests cleanly when the Office host disconnects or times out", () =>
    Effect.gen(function* () {
      const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;

      const missingErr = yield* Effect.flip(
        broker.invoke<Record<string, unknown>>({
          scope: makeScope(),
          operation: "excel_read",
          hostApp: "excel",
          input: {},
        }),
      );
      assert.instanceOf(missingErr, OfficeAutomationNoAvailableHostError);

      // Disconnect test
      const stream1 = yield* broker.connect({
        clientId: OfficeAutomationClientId.make("excel-drop"),
        environmentId: EnvironmentId.make("env-1"),
        hostApp: "excel",
      });
      const consumer1 = yield* Effect.forkChild(Stream.runDrain(stream1));
      const invokeFiber1 = yield* Effect.forkChild(
        Effect.flip(
          broker.invoke<Record<string, unknown>>({
            scope: makeScope(),
            operation: "excel_read",
            hostApp: "excel",
            input: {},
          }),
        ),
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(consumer1);
      const disconnectErr = yield* Fiber.join(invokeFiber1);
      assert.instanceOf(disconnectErr, OfficeAutomationHostDisconnectedError);

      // Timeout test via TestClock — broker must emit a protocol-level `cancel` event to the host.
      const stream2 = yield* broker.connect({
        clientId: OfficeAutomationClientId.make("excel-slow"),
        environmentId: EnvironmentId.make("env-1"),
        hostApp: "excel",
      });
      const cancelEvents = yield* Queue.unbounded<{
        readonly requestId: string;
        readonly reason: "timeout" | "interrupted";
      }>();
      const consumer2 = yield* Effect.forkChild(
        Stream.runForEach(stream2, (event) =>
          event.type === "cancel"
            ? Queue.offer(cancelEvents, {
                requestId: event.requestId,
                reason: event.reason,
              }).pipe(Effect.asVoid)
            : Effect.void,
        ),
      );
      const invokeFiber2 = yield* Effect.forkChild(
        Effect.flip(
          broker.invoke<Record<string, unknown>>({
            scope: makeScope(),
            operation: "excel_read",
            hostApp: "excel",
            input: {},
            timeoutMs: 2_000,
          }),
        ),
      );
      yield* Effect.yieldNow;
      yield* TestClock.adjust(Duration.millis(3_500));
      const timeoutErr = yield* Fiber.join(invokeFiber2);
      assert.instanceOf(timeoutErr, OfficeAutomationTimeoutError);
      const timeoutCancel = yield* Queue.take(cancelEvents);
      assert.equal(timeoutCancel.reason, "timeout");

      // Interruption (e.g. user clicked Stop) must also emit `cancel` with reason `"interrupted"`.
      const invokeFiber3 = yield* Effect.forkChild(
        broker.invoke<Record<string, unknown>>({
          scope: makeScope(),
          operation: "excel_execute_script",
          hostApp: "excel",
          input: {},
          timeoutMs: 120_000,
        }),
      );
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(invokeFiber3);
      const interruptCancel = yield* Queue.take(cancelEvents);
      assert.equal(interruptCancel.reason, "interrupted");
      assert.notEqual(interruptCancel.requestId, timeoutCancel.requestId);

      yield* Fiber.interrupt(consumer2);

      // Client-side timeout error response is classified as OfficeAutomationTimeoutError.
      const stream3 = yield* broker.connect({
        clientId: OfficeAutomationClientId.make("excel-client-timeout"),
        environmentId: EnvironmentId.make("env-1"),
        hostApp: "excel",
      });
      const consumer3 = yield* Effect.forkChild(
        Stream.runForEach(stream3, (event) =>
          event.type === "request"
            ? broker.respond({
                clientId: OfficeAutomationClientId.make("excel-client-timeout"),
                connectionId: event.connectionId,
                requestId: event.request.requestId,
                ok: false,
                error: {
                  _tag: "OfficeAutomationTimeoutError",
                  message: "Office request timed out after 5000ms.",
                  detail: { timeoutMs: 5_000 },
                },
              })
            : Effect.void,
        ),
      );
      const remoteTimeoutErr = yield* Effect.flip(
        broker.invoke<Record<string, unknown>>({
          scope: makeScope(),
          operation: "excel_execute_script",
          hostApp: "excel",
          input: {},
        }),
      );
      assert.instanceOf(remoteTimeoutErr, OfficeAutomationTimeoutError);
      assert.equal(remoteTimeoutErr.timeoutMs, 5_000);
      yield* Fiber.interrupt(consumer3);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect(
    "uses host-specific default operations, authoritative environmentId, and server-side prompt context",
    () =>
      Effect.gen(function* () {
        const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
        const wordStream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("word-client-1"),
          environmentId: EnvironmentId.make("spoofed-env"),
          hostApp: "word",
          documentTitle: "Q4 Memo.docx",
          boundThreadId: ThreadId.make("thread-word"),
        });
        const pptStream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("ppt-client-1"),
          environmentId: EnvironmentId.make("spoofed-env"),
          hostApp: "powerpoint",
          documentTitle: "Board Deck.pptx",
          hostCapabilities: ["PowerPointApi:1.8", "duplicate_slide", "unsupported:edit_notes"],
        });
        const wordFiber = yield* Effect.forkChild(Stream.runDrain(wordStream));
        const pptFiber = yield* Effect.forkChild(Stream.runDrain(pptStream));

        const hosts = yield* broker.listHosts(EnvironmentId.make("server-env-1"));
        assert.equal(hosts.length, 2);
        const wordHost = hosts.find(
          (h) => h.clientId === OfficeAutomationClientId.make("word-client-1"),
        );
        const pptHost = hosts.find(
          (h) => h.clientId === OfficeAutomationClientId.make("ppt-client-1"),
        );
        assert.deepEqual(wordHost?.supportedOperations, [...OFFICE_AUTOMATION_WORD_V1_OPERATIONS]);
        assert.deepEqual(pptHost?.supportedOperations, [...OFFICE_AUTOMATION_PPT_V1_OPERATIONS]);
        assert.deepEqual(pptHost?.hostCapabilities, [
          "PowerPointApi:1.8",
          "duplicate_slide",
          "unsupported:edit_notes",
        ]);

        // Unbound thread receives no injected Office context.
        assert.isNull(yield* broker.promptContextForThread(ThreadId.make("thread-unrelated")));

        // Update selection on bound Word host and verify <office_context> carries dynamic state without static boilerplate.
        yield* broker.updateState({
          clientId: OfficeAutomationClientId.make("word-client-1"),
          connectionId: wordHost!.connectionId,
          environmentId: EnvironmentId.make("spoofed-env"),
          focused: true,
          hostApp: "word",
          selection: {
            hostApp: "word",
            textPreview: "",
            paragraphCount: 3,
            hasTable: true,
            tableRowCount: 5,
            tableColumnCount: 1,
            tableRowIndex: 1,
            tableRowEndIndex: 3,
            tableCellIndex: 0,
            tableEmptyRowCount: 3,
            tableHeaderPreview: "记录关键词、材料出处和组内分歧：",
          },
          shareSelection: true,
        });
        const ctxWithSelection = yield* broker.promptContextForThread(ThreadId.make("thread-word"));
        assert.isNotNull(ctxWithSelection);
        assert.include(ctxWithSelection!, "Microsoft Word");
        assert.include(ctxWithSelection!, "Q4 Memo.docx");
        assert.include(ctxWithSelection!, "inside table (5×1; rows 2-4, col 1; 3 empty row(s)");
        assert.include(ctxWithSelection!, "记录关键词、材料出处和组内分歧：");
        assert.include(ctxWithSelection!, "Track Changes preference: ON\n");
        assert.notInclude(ctxWithSelection!, "Table editing rule:");
        assert.notInclude(ctxWithSelection!, "NOT a reading boundary");
        assert.notInclude(ctxWithSelection!, "Use T3's live");

        // Disabling trackChangesDefault updates host summary and <office_context>.
        yield* broker.updateState({
          clientId: OfficeAutomationClientId.make("word-client-1"),
          connectionId: wordHost!.connectionId,
          environmentId: EnvironmentId.make("server-env-1"),
          focused: true,
          hostApp: "word",
          trackChangesDefault: false,
        });
        const updatedHosts = yield* broker.listHosts(EnvironmentId.make("server-env-1"));
        const updatedWordHost = updatedHosts.find(
          (h) => h.clientId === OfficeAutomationClientId.make("word-client-1"),
        );
        assert.equal(updatedWordHost?.trackChangesDefault, false);
        const ctxTrackOff = yield* broker.promptContextForThread(ThreadId.make("thread-word"));
        assert.isNotNull(ctxTrackOff);
        assert.include(ctxTrackOff!, "Track Changes preference: OFF\n");
        assert.notInclude(ctxTrackOff!, "user disabled Track Changes");

        // Pausing shareSelection omits active selection while retaining host context.
        yield* broker.updateState({
          clientId: OfficeAutomationClientId.make("word-client-1"),
          connectionId: wordHost!.connectionId,
          environmentId: EnvironmentId.make("server-env-1"),
          focused: true,
          hostApp: "word",
          shareSelection: false,
        });
        const ctxWithoutSelection = yield* broker.promptContextForThread(
          ThreadId.make("thread-word"),
        );
        assert.isNotNull(ctxWithoutSelection);
        assert.notInclude(ctxWithoutSelection!, "Executive summary draft");

        // Explicit boundThreadId: null unbinds the thread cleanly.
        yield* broker.updateState({
          clientId: OfficeAutomationClientId.make("word-client-1"),
          connectionId: wordHost!.connectionId,
          environmentId: EnvironmentId.make("server-env-1"),
          focused: true,
          hostApp: "word",
          boundThreadId: null,
        });
        assert.isNull(yield* broker.promptContextForThread(ThreadId.make("thread-word")));

        // Bind PowerPoint host with rich slide title & selected shapes and verify <office_context>.
        yield* broker.updateState({
          clientId: OfficeAutomationClientId.make("ppt-client-1"),
          connectionId: pptHost!.connectionId,
          environmentId: EnvironmentId.make("server-env-1"),
          focused: true,
          hostApp: "powerpoint",
          boundThreadId: ThreadId.make("thread-ppt"),
          selection: {
            hostApp: "powerpoint",
            slideIndex: 1,
            slideId: "slide-2",
            slideTitle: "Q4 Revenue Bridge",
            selectedShapeCount: 1,
            selectedShapeIds: ["sh-callout"],
            selectedShapeNames: ["Callout Box"],
          },
          shareSelection: true,
        });
        const pptCtx = yield* broker.promptContextForThread(ThreadId.make("thread-ppt"));
        assert.isNotNull(pptCtx);
        assert.include(pptCtx!, "Board Deck.pptx");
        assert.include(
          pptCtx!,
          "Host capabilities: PowerPointApi:1.8, duplicate_slide, unsupported:edit_notes",
        );
        assert.include(pptCtx!, 'Slide 2 ("Q4 Revenue Bridge")');
        assert.include(pptCtx!, "sh-callout (Callout Box)");

        // Connect Excel host with rich header/formula/merged metadata and verify <office_context>.
        const excelStream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("excel-rich-1"),
          environmentId: EnvironmentId.make("server-env-1"),
          hostApp: "excel",
          documentTitle: "Model.xlsx",
          boundThreadId: ThreadId.make("thread-excel"),
        });
        const excelFiber = yield* Effect.forkChild(Stream.runDrain(excelStream));
        const allHosts = yield* broker.listHosts(EnvironmentId.make("server-env-1"));
        const excelHost = allHosts.find(
          (h) => h.clientId === OfficeAutomationClientId.make("excel-rich-1"),
        );
        yield* broker.updateState({
          clientId: OfficeAutomationClientId.make("excel-rich-1"),
          connectionId: excelHost!.connectionId,
          environmentId: EnvironmentId.make("server-env-1"),
          focused: true,
          hostApp: "excel",
          selection: {
            hostApp: "excel",
            sheetName: "Forecast",
            address: "A1:C4",
            rowCount: 4,
            columnCount: 3,
            headerPreview: "Metric | Q1 | Q2",
            hasFormulas: true,
            formulaCount: 2,
            hasMergedCells: true,
            preview: "Revenue | 100 | 120",
          },
          shareSelection: true,
        });
        const excelCtx = yield* broker.promptContextForThread(ThreadId.make("thread-excel"));
        assert.isNotNull(excelCtx);
        assert.include(excelCtx!, "Forecast!A1:C4");
        assert.include(excelCtx!, "2 formula(s)");
        assert.include(excelCtx!, "has merged cells");
        assert.include(excelCtx!, "Column headers: Metric | Q1 | Q2");
        // Cross-host awareness: Excel thread sees sibling PowerPoint & Word hosts in the same environment.
        assert.include(excelCtx!, "Other connected Office hosts in this environment:\n");
        assert.include(
          excelCtx!,
          'Microsoft PowerPoint (clientId: ppt-client-1): "Board Deck.pptx"',
        );

        // Conversely, PowerPoint thread sees sibling Excel workbook and its active range!
        const pptCrossCtx = yield* broker.promptContextForThread(ThreadId.make("thread-ppt"));
        assert.isNotNull(pptCrossCtx);
        assert.include(
          pptCrossCtx!,
          'Microsoft Excel (clientId: excel-rich-1): "Model.xlsx", active: Forecast!A1:C4',
        );

        yield* Fiber.interrupt(excelFiber);
        yield* Fiber.interrupt(wordFiber);
        yield* Fiber.interrupt(pptFiber);
      }).pipe(
        Effect.provide(
          makeLayer().pipe(
            Layer.provide(
              Layer.mock(ServerEnvironment.ServerEnvironment)({
                getEnvironmentId: Effect.succeed(EnvironmentId.make("server-env-1")),
              }),
            ),
          ),
        ),
      ),
  );

  it.effect(
    "fires onDispatched with the same globally unique requestId sent to the host stream",
    () =>
      Effect.gen(function* () {
        const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
        const seenStreamIds: Array<string> = [];
        const seenHookIds: Array<{ requestId: string; documentTitle: string | null }> = [];

        const stream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("word-hook"),
          environmentId: EnvironmentId.make("env-1"),
          hostApp: "word",
          documentTitle: "Contract.docx",
        });
        const hostFiber = yield* Effect.forkChild(
          Stream.runForEach(stream, (event) =>
            event.type === "request"
              ? Effect.sync(() => {
                  seenStreamIds.push(event.request.requestId);
                }).pipe(
                  Effect.andThen(
                    broker.respond({
                      clientId: OfficeAutomationClientId.make("word-hook"),
                      connectionId: event.connectionId,
                      requestId: event.request.requestId,
                      ok: true,
                      result: { appliedOperations: 1 },
                    }),
                  ),
                )
              : Effect.void,
          ),
        );

        const response = yield* broker.invoke<{ appliedOperations: number }>({
          scope: makeScope(),
          operation: "word_edit",
          hostApp: "word",
          input: { operations: [] },
          onDispatched: ({ requestId, host }) =>
            Effect.sync(() => {
              seenHookIds.push({ requestId, documentTitle: host.documentTitle });
            }),
        });

        assert.equal(response.appliedOperations, 1);
        assert.equal(seenHookIds.length, 1);
        assert.equal(seenStreamIds.length, 1);
        assert.equal(seenHookIds[0]?.requestId, seenStreamIds[0]);
        assert.match(seenHookIds[0]!.requestId, /^office-req-[0-9a-f]{8}-\d+$/);
        assert.equal(seenHookIds[0]?.documentTitle, "Contract.docx");

        yield* Fiber.interrupt(hostFiber);
      }).pipe(Effect.provide(makeLayer())),
  );

  it.effect(
    "pushes live host snapshots to subscribers on connect, updateState, and explicit disconnectHost",
    () =>
      Effect.gen(function* () {
        const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
        const envId = EnvironmentId.make("env-1");
        const received = yield* Queue.unbounded<number>();
        const hostsStream = yield* broker.subscribeHosts(envId);
        const subFiber = yield* Effect.forkChild(
          Stream.runForEach(hostsStream, (hosts) =>
            Queue.offer(received, hosts.length).pipe(Effect.asVoid),
          ),
        );

        // Initial empty snapshot.
        assert.equal(yield* Queue.take(received), 0);

        const wordStream = yield* broker.connect({
          clientId: OfficeAutomationClientId.make("word-push-1"),
          environmentId: envId,
          hostApp: "word",
          documentTitle: "Draft.docx",
        });
        const wordFiber = yield* Effect.forkChild(Stream.runDrain(wordStream));
        assert.equal(yield* Queue.take(received), 1);

        const [connected] = yield* broker.listHosts(envId);
        assert.isDefined(connected);

        yield* broker.updateState({
          clientId: connected!.clientId,
          connectionId: connected!.connectionId,
          environmentId: envId,
          focused: true,
          hostApp: "word",
          boundThreadId: ThreadId.make("thread-push"),
        });
        assert.equal(yield* Queue.take(received), 1);

        // Explicit disconnectHost removes the host immediately and notifies subscribers.
        yield* broker.disconnectHost({
          clientId: connected!.clientId,
          connectionId: connected!.connectionId,
        });
        assert.equal(yield* Queue.take(received), 0);
        assert.deepEqual(yield* broker.listHosts(envId), []);

        yield* Fiber.await(wordFiber);
        yield* Fiber.interrupt(subFiber);
      }).pipe(Effect.provide(makeLayer())),
  );

  it.effect("evicts a host after missed heartbeats and notifies subscribeHosts subscribers", () =>
    Effect.gen(function* () {
      const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
      const envId = EnvironmentId.make("env-1");
      const counts = yield* Queue.unbounded<number>();
      const hostsStream = yield* broker.subscribeHosts(envId);
      const subFiber = yield* Effect.forkChild(
        Stream.runForEach(hostsStream, (hosts) =>
          Queue.offer(counts, hosts.length).pipe(Effect.asVoid),
        ),
      );
      assert.equal(yield* Queue.take(counts), 0);

      const wordStream = yield* broker.connect({
        clientId: OfficeAutomationClientId.make("word-stale-1"),
        environmentId: envId,
        hostApp: "word",
        documentTitle: "Stale.docx",
      });
      const wordFiber = yield* Effect.forkChild(Stream.runDrain(wordStream));
      assert.equal(yield* Queue.take(counts), 1);

      const [host] = yield* broker.listHosts(envId);
      assert.isDefined(host);

      // Initial heartbeat arms liveness watchdog; refreshing before timeout keeps host alive.
      yield* broker.heartbeat({
        clientId: host!.clientId,
        connectionId: host!.connectionId,
      });
      yield* TestClock.adjust(Duration.seconds(30));
      yield* broker.heartbeat({
        clientId: host!.clientId,
        connectionId: host!.connectionId,
      });
      yield* TestClock.adjust(Duration.seconds(30));
      assert.equal((yield* broker.listHosts(envId)).length, 1);

      // Advancing past 45s without another heartbeat evicts the host and broadcasts [].
      yield* TestClock.adjust(Duration.seconds(30));
      assert.equal(yield* Queue.take(counts), 0);
      assert.deepEqual(yield* broker.listHosts(envId), []);

      yield* Fiber.await(wordFiber);
      yield* Fiber.interrupt(subFiber);
    }).pipe(Effect.provide(makeLayer())),
  );

  it.effect(
    "saveHost dispatches save to Word/Excel hosts and rejects PowerPoint with unsupported error",
    () =>
      Effect.gen(function* () {
        const broker = yield* OfficeAutomationBroker.OfficeAutomationBroker;
        const envId = EnvironmentId.make("server-env-1");
        const wordId = OfficeAutomationClientId.make("word-save-1");
        const pptId = OfficeAutomationClientId.make("ppt-save-1");

        const wordStream = yield* broker.connect({
          clientId: wordId,
          environmentId: envId,
          hostApp: "word",
          documentTitle: "Brief.docx",
          documentUrl: "/tmp/Brief.docx",
        });
        const pptStream = yield* broker.connect({
          clientId: pptId,
          environmentId: envId,
          hostApp: "powerpoint",
          documentTitle: "Deck.pptx",
          documentUrl: "/tmp/Deck.pptx",
        });

        const wordFiber = yield* Effect.forkChild(
          Stream.runForEach(wordStream, (event) => {
            if (event.type !== "request") return Effect.void;
            return broker.respond({
              clientId: wordId,
              connectionId: event.connectionId,
              requestId: event.request.requestId,
              ok: true,
              result: {
                saved: true,
                hostApp: "word",
                documentTitle: "Brief.docx",
                documentUrl: "/tmp/Brief.docx",
              },
            });
          }),
        );
        const pptFiber = yield* Effect.forkChild(Stream.runDrain(pptStream));

        const saved = yield* broker.saveHost({ environmentId: envId, clientId: wordId });
        assert.deepEqual(saved, {
          saved: true,
          hostApp: "word",
          documentTitle: "Brief.docx",
          documentUrl: "/tmp/Brief.docx",
        });

        const pptErr = yield* Effect.flip(
          broker.saveHost({ environmentId: envId, clientId: pptId }),
        );
        assert.equal(pptErr._tag, "OfficeAutomationUnsupportedOperationError");

        yield* Fiber.interrupt(wordFiber);
        yield* Fiber.interrupt(pptFiber);
      }).pipe(Effect.provide(makeLayer())),
  );
});
