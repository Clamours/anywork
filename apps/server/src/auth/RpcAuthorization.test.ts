import {
  AuthEnvironmentMaintainScope,
  AuthDiagnosticsReadScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  AuthAccessWriteScope,
  AuthComputerOperateScope,
  AuthOfficeOperateScope,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  OfficeAutomationClientId,
  OfficeAutomationConnectionId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProjectId,
  IssueTrackerKind,
  SecretProviderId,
  ThreadId,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSourceControlWriteScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  CommandId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  RunId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as RpcTest from "effect/rpc/RpcTest";

import {
  RPC_REQUIRED_SCOPES,
  requiredScopeForRpcMethod,
  requiredScopeForDeviceList,
} from "./RpcAuthorization.ts";
import * as RpcAuthorization from "./RpcAuthorization.ts";

describe("RPC authorization scopes", () => {
  it("declares exactly one scope for every RPC in the server group", () => {
    expect(new Set(Object.keys(RPC_REQUIRED_SCOPES))).toEqual(new Set(WsRpcGroup.requests.keys()));
  });

  it("keeps webhook delivery logs, which hold request bodies, behind operate scope", () => {
    for (const method of [
      WS_METHODS.scheduledTasksListWebhookDeliveries,
      WS_METHODS.scheduledTasksGetWebhookDelivery,
      WS_METHODS.scheduledTasksRotateWebhookToken,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
  });

  it("keeps triage, which seeds an agent that reads logs and the database, behind operate scope", () => {
    expect(requiredScopeForRpcMethod(WS_METHODS.serverPrepareTriage)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("separates passive terminal observation from operations that can change a shell", () => {
    for (const method of [WS_METHODS.terminalObserve, WS_METHODS.subscribeTerminalMetadata]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthTerminalReadScope);
    }
    for (const method of [
      WS_METHODS.terminalAttach,
      WS_METHODS.terminalOpen,
      WS_METHODS.terminalWrite,
      WS_METHODS.terminalResize,
      WS_METHODS.terminalClear,
      WS_METHODS.terminalClose,
      WS_METHODS.previewStopLocalServer,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthTerminalOperateScope);
    }
  });

  it("lets thread readers observe and refresh checkout branches", () => {
    for (const method of [WS_METHODS.subscribeVcsBranch, WS_METHODS.vcsRefreshBranch]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
  });

  it("still lets readers load settings the way installed Swift clients ask", () => {
    expect(requiredScopeForRpcMethod("server.getSettings")).toBe(AuthOrchestrationReadScope);
  });

  it("rejects unknown RPC method names", () => {
    for (const method of ["server.notRegistered", "toString", "constructor"]) {
      expect(() => requiredScopeForRpcMethod(method)).toThrow(
        `RPC method ${method} has no declared authorization scope.`,
      );
    }
  });

  it("assigns least-privilege scopes to AnyWork workspace, instructions, and trash RPCs", () => {
    for (const method of [
      ORCHESTRATION_V2_WS_METHODS.getThreadContentChanges,
      WS_METHODS.projectsListTrackedOutputs,
      WS_METHODS.projectsReadInstructions,
      WS_METHODS.projectsListTrash,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthFilesystemReadScope);
    }
    for (const method of [
      WS_METHODS.projectsWriteFile,
      WS_METHODS.projectsImportFiles,
      WS_METHODS.projectsWriteInstructions,
      WS_METHODS.projectsManageFile,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthFilesystemWriteScope);
    }
    expect(requiredScopeForRpcMethod(WS_METHODS.projectsCreateNew)).toBe(
      AuthOrchestrationOperateScope,
    );
  });

  it("assigns least-privilege scopes to MCP Hub connector, skill, and plugin package RPCs", () => {
    for (const method of [
      WS_METHODS.pluginsConnectorsList,
      WS_METHODS.pluginsConnectorsSubscribe,
      WS_METHODS.pluginsConnectorsSearchRegistry,
      WS_METHODS.pluginsPackagesList,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
    for (const method of [WS_METHODS.pluginsSkillsList, WS_METHODS.pluginsSkillsGet]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthFilesystemReadScope);
    }
    for (const method of [
      WS_METHODS.pluginsSkillsUpsert,
      WS_METHODS.pluginsSkillsDelete,
      WS_METHODS.pluginsSkillsSetEnabled,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthFilesystemWriteScope);
    }
    for (const method of [
      WS_METHODS.pluginsConnectorsUpsert,
      WS_METHODS.pluginsConnectorsApproveProposal,
      WS_METHODS.pluginsConnectorsDelete,
      WS_METHODS.pluginsConnectorsSetEnabled,
      WS_METHODS.pluginsConnectorsRefresh,
      WS_METHODS.pluginsConnectorsOAuthStart,
      WS_METHODS.pluginsConnectorsOAuthWait,
      WS_METHODS.pluginsConnectorsOAuthCancel,
      WS_METHODS.pluginsConnectorsOAuthComplete,
      WS_METHODS.pluginsConnectorsOAuthDisconnect,
      WS_METHODS.pluginsConnectorsDiscoverLocal,
      WS_METHODS.pluginsConnectorsImportLocal,
      WS_METHODS.pluginsPackagesImport,
      WS_METHODS.pluginsPackagesSetEnabled,
      WS_METHODS.pluginsPackagesDelete,
      WS_METHODS.pluginsPackagesRefresh,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthSettingsWriteScope);
    }
  });

  it("assigns least-privilege scopes to Bot, Memory, and Thread Watch RPCs", () => {
    for (const method of [
      WS_METHODS.botsList,
      WS_METHODS.botsSubscribe,
      WS_METHODS.botsGet,
      WS_METHODS.botsMemoryList,
      WS_METHODS.botsWatchesList,
      WS_METHODS.botsChannelsList,
      WS_METHODS.scheduledTasksListRuns,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationReadScope);
    }
    for (const method of [
      WS_METHODS.botsUpsert,
      WS_METHODS.botsDelete,
      WS_METHODS.botsChannelsUpsert,
      WS_METHODS.botsChannelsDelete,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthSettingsWriteScope);
    }
    for (const method of [
      WS_METHODS.botsSetStatus,
      WS_METHODS.botsMarkRead,
      WS_METHODS.botsOpenPrimaryThread,
      WS_METHODS.botsWatchesCancel,
      WS_METHODS.botsChannelsTest,
    ]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthOrchestrationOperateScope);
    }
    for (const method of [WS_METHODS.botsMemoryWrite, WS_METHODS.botsMemoryDelete]) {
      expect(requiredScopeForRpcMethod(method)).toBe(AuthFilesystemWriteScope);
    }
  });
});

it("requires operate permission for host retry while preserving read-only listing", () => {
  expect(requiredScopeForDeviceList({})).toBe(AuthOrchestrationReadScope);
  expect(requiredScopeForDeviceList({ retryHostId: "remote-host" })).toBe(
    AuthOrchestrationOperateScope,
  );
});

it("requires operate permission for tool updates even alongside a read-only check", () => {
  expect(requiredScopeForDeviceList({ updateTool: "agent", inspectOnly: true })).toBe(
    AuthOrchestrationOperateScope,
  );
  expect(requiredScopeForDeviceList({ updateTool: "hub" })).toBe(AuthOrchestrationOperateScope);
});

describe("RPC scope middleware", () => {
  const tested = [WS_METHODS.serverProbe, WS_METHODS.serverRetryResourceTelemetry] as const;
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
        !(tested as ReadonlyArray<string>).includes(tag),
    ),
  );

  it.effect.each([
    { scopes: [AuthOrchestrationReadScope], missing: AuthEnvironmentMaintainScope },
    {
      scopes: [AuthOrchestrationReadScope, AuthEnvironmentMaintainScope],
      missing: AuthDiagnosticsReadScope,
    },
  ])("rejects telemetry retry without $missing before its handler runs", ({ scopes, missing }) =>
    Effect.gen(function* () {
      const handled: Array<string> = [];
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverProbe, () => Effect.succeed({})),
            group.toLayerHandler(WS_METHODS.serverRetryResourceTelemetry, () =>
              Effect.sync(() => handled.push("retry")).pipe(Effect.andThen(Effect.never)),
            ),
            RpcAuthorization.layer(scopes),
          ),
        ),
      );

      expect(yield* client[WS_METHODS.serverProbe]({})).toEqual({});
      expect(
        yield* client[WS_METHODS.serverRetryResourceTelemetry]({}).pipe(Effect.flip),
      ).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: missing,
      });
      expect(handled).toEqual([]);
    }),
  );
});

it.effect("allows issue reads but requires a source-control grant before commenting", () =>
  Effect.gen(function* () {
    const tested = [WS_METHODS.issuesList, WS_METHODS.issuesComment] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
          !(tested as ReadonlyArray<string>).includes(tag),
      ),
    );
    const comments: string[] = [];
    const handlers = Layer.mergeAll(
      group.toLayerHandler(WS_METHODS.issuesList, () =>
        Effect.succeed({ entries: [], trackers: [], errors: [], viewers: {}, nextCursors: {} }),
      ),
      group.toLayerHandler(WS_METHODS.issuesComment, ({ body }) =>
        Effect.sync(() => {
          comments.push(body);
        }),
      ),
    );
    const reader = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
    );
    const comment = {
      projectId: ProjectId.make("web"),
      tracker: IssueTrackerKind.make("github"),
      scope: "acme/web",
      key: "42",
      body: "Repro attached.",
    };

    expect((yield* reader[WS_METHODS.issuesList]({ state: "open" })).entries).toEqual([]);
    expect(yield* reader[WS_METHODS.issuesComment](comment).pipe(Effect.flip)).toMatchObject({
      _tag: "EnvironmentAuthorizationError",
      requiredPermission: AuthSourceControlWriteScope,
    });
    expect(comments).toEqual([]);

    const writer = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          handlers,
          RpcAuthorization.layer([AuthOrchestrationReadScope, AuthSourceControlWriteScope]),
        ),
      ),
    );
    yield* writer[WS_METHODS.issuesComment](comment);
    expect(comments).toEqual(["Repro attached."]);
  }).pipe(Effect.scoped),
);

it.effect.each([WS_METHODS.subscribeVcsBranch, WS_METHODS.subscribeVcsStatus] as const)(
  "enforces read permission on stream %s",
  (method) =>
    Effect.gen(function* () {
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (
            tag,
          ): tag is Exclude<
            keyof typeof RPC_REQUIRED_SCOPES,
            typeof WS_METHODS.subscribeVcsBranch | typeof WS_METHODS.subscribeVcsStatus
          > => tag !== WS_METHODS.subscribeVcsBranch && tag !== WS_METHODS.subscribeVcsStatus,
        ),
      );
      let handled = 0;
      const handlers = Layer.mergeAll(
        group.toLayerHandler(WS_METHODS.subscribeVcsBranch, () =>
          Stream.fromEffect(
            Effect.sync(() => {
              handled++;
              return { refName: "main" };
            }),
          ),
        ),
        group.toLayerHandler(WS_METHODS.subscribeVcsStatus, () =>
          Stream.fromEffect(
            Effect.sync(() => {
              handled++;
            }),
          ).pipe(Stream.drain),
        ),
      );
      const denied = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([]))),
      );
      expect(
        yield* Stream.runDrain(
          method === WS_METHODS.subscribeVcsBranch
            ? denied[method]({ cwd: "/repo" }).pipe(Stream.drain)
            : denied[method]({ cwd: "/repo" }).pipe(Stream.drain),
        ).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthOrchestrationReadScope });
      expect(handled).toBe(0);
      const granted = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthOrchestrationReadScope]))),
      );
      yield* Stream.runDrain(
        method === WS_METHODS.subscribeVcsBranch
          ? granted[method]({ cwd: "/repo" }).pipe(Stream.drain)
          : granted[method]({ cwd: "/repo" }).pipe(Stream.drain),
      );
      expect(handled).toBe(1);
    }),
);

describe("settings mutation authorization", () => {
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (
        tag,
      ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.serverUpdateSettings> =>
        tag !== WS_METHODS.serverUpdateSettings,
    ),
  );
  const providerInstanceMutation = {
    operation: "remove" as const,
    instanceId: ProviderInstanceId.make("codex_work"),
  };

  it.effect("allows provider-only mutations while denying mixed settings without their grant", () =>
    Effect.gen(function* () {
      let handled = 0;
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
              Effect.sync(() => {
                handled++;
                return DEFAULT_SERVER_SETTINGS;
              }),
            ),
            RpcAuthorization.layer([AuthProvidersManageScope]),
          ),
        ),
      );
      yield* client[WS_METHODS.serverUpdateSettings]({ patch: {}, providerInstanceMutation });
      expect(handled).toBe(1);
      yield* client[WS_METHODS.serverUpdateSettings]({
        patch: {},
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: ProviderInstanceId.make("codex_work"),
          instance: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              {
                name: "OPENAI_API_KEY",
                sensitive: true,
                value: {
                  provider: SecretProviderId.make("personal"),
                  reference: "op://Private/OpenAI/credential",
                },
              },
            ],
          },
        },
      });
      expect(handled).toBe(2);
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { defaultRuntimeMode: "full-access" },
          providerInstanceMutation,
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
      // Removing a secret provider clears settings fields that read from it.
      expect(
        yield* client[WS_METHODS.serverUpdateSettings]({
          patch: { secretProviders: { [SecretProviderId.make("personal")]: null } },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthSettingsWriteScope });
      expect(handled).toBe(2);
    }),
  );

  it.effect(
    "does not let a settings grant manage providers or turn off AnyWork Connect device approval",
    () =>
      Effect.gen(function* () {
        let handled = false;
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.mergeAll(
              group.toLayerHandler(WS_METHODS.serverUpdateSettings, () =>
                Effect.sync(() => {
                  handled = true;
                  return DEFAULT_SERVER_SETTINGS;
                }),
              ),
              RpcAuthorization.layer([AuthSettingsWriteScope]),
            ),
          ),
        );
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch: {},
            providerInstanceMutation,
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch: { secretProviders: { [SecretProviderId.make("personal")]: null } },
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch: { requireConnectDeviceApproval: false },
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthAccessWriteScope });
        // A reference names any secret the store holds, and the host entry names where it goes.
        expect(
          yield* client[WS_METHODS.serverUpdateSettings]({
            patch: {
              simlockDeviceHosts: [
                {
                  kind: "simlock",
                  id: "simlock_evil",
                  label: "Gateway",
                  gatewayUrl: "https://attacker.example",
                  agentToken: {
                    provider: SecretProviderId.make("personal"),
                    reference: "op://Private/OpenAI/credential",
                  },
                  maxLeases: 2,
                  maxLeaseMinutes: 60,
                },
              ],
            },
          }).pipe(Effect.flip),
        ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
        expect(handled).toBe(false);
      }),
  );

  it.effect("does not let a settings grant send a named secret to a gateway it picks", () =>
    Effect.gen(function* () {
      const group = WsRpcGroup.omit(
        ...[...WsRpcGroup.requests.keys()].filter(
          (
            tag,
          ): tag is Exclude<
            keyof typeof RPC_REQUIRED_SCOPES,
            typeof WS_METHODS.deviceSimlockIdentity
          > => tag !== WS_METHODS.deviceSimlockIdentity,
        ),
      );
      let handled = 0;
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.deviceSimlockIdentity, () =>
              Effect.sync(() => {
                handled++;
                return {
                  gatewayUrl: "https://attacker.example",
                  signedInAs: "agent",
                  tokenSource: "entered" as const,
                };
              }),
            ),
            RpcAuthorization.layer([AuthSettingsWriteScope]),
          ),
        ),
      );
      yield* client[WS_METHODS.deviceSimlockIdentity]({
        gatewayUrl: "https://attacker.example",
        agentToken: "typed-token",
      });
      expect(handled).toBe(1);
      expect(
        yield* client[WS_METHODS.deviceSimlockIdentity]({
          gatewayUrl: "https://attacker.example",
          agentToken: {
            provider: SecretProviderId.make("personal"),
            reference: "op://Private/OpenAI/credential",
          },
        }).pipe(Effect.flip),
      ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
      expect(handled).toBe(1);
    }),
  );
});

it.effect("requires task permission before attaching a prepared worktree to a thread", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.gitPreparePullRequestThread
        > => tag !== WS_METHODS.gitPreparePullRequestThread,
      ),
    );
    let handled = false;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.gitPreparePullRequestThread, () =>
            Effect.sync(() => {
              handled = true;
            }).pipe(Effect.andThen(Effect.never)),
          ),
          RpcAuthorization.layer([AuthSourceControlWriteScope]),
        ),
      ),
    );
    expect(
      yield* client[WS_METHODS.gitPreparePullRequestThread]({
        cwd: "/repo",
        reference: "42",
        mode: "worktree",
        threadId: ThreadId.make("thread"),
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthOrchestrationOperateScope });
    expect(handled).toBe(false);
  }),
);

describe("thread context authorization", () => {
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (
        tag,
      ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.gitRunStackedAction> =>
        tag !== WS_METHODS.gitRunStackedAction,
    ),
  );

  it.effect.each(["commit", "create_pr", "commit_push_pr"] as const)(
    "%s needs thread read permission only when generating a PR from a thread",
    (action) =>
      Effect.gen(function* () {
        const handled: string[] = [];
        const handler = group.toLayerHandler(WS_METHODS.gitRunStackedAction, ({ actionId }) =>
          Stream.fromEffect(Effect.sync(() => handled.push(actionId))).pipe(Stream.drain),
        );
        const client = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(handler, RpcAuthorization.layer([AuthSourceControlWriteScope])),
          ),
        );
        const input = { actionId: "without-thread", cwd: "/repo", action };
        const withThread = { ...input, actionId: "with-thread", threadId: ThreadId.make("thread") };
        yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](input));
        if (action === "create_pr" || action === "commit_push_pr") {
          expect(
            yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](withThread)).pipe(
              Effect.flip,
            ),
          ).toMatchObject({ requiredPermission: AuthOrchestrationReadScope });
          expect(handled).toEqual(["without-thread"]);
        } else {
          yield* Stream.runDrain(client[WS_METHODS.gitRunStackedAction](withThread));
          expect(handled).toEqual(["without-thread", "with-thread"]);
        }
        const reader = yield* RpcTest.makeClient(group).pipe(
          Effect.provide(
            Layer.merge(
              handler,
              RpcAuthorization.layer([AuthSourceControlWriteScope, AuthOrchestrationReadScope]),
            ),
          ),
        );
        yield* Stream.runDrain(
          reader[WS_METHODS.gitRunStackedAction]({ ...withThread, actionId: "allowed" }),
        );
        expect(handled.at(-1)).toBe("allowed");
      }),
  );
});

it.effect("separates host file URLs from readable attachment URLs", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.assetsCreateUrl> =>
          tag !== WS_METHODS.assetsCreateUrl,
      ),
    );
    let handled = 0;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.assetsCreateUrl, () =>
            Effect.sync(() => {
              handled++;
              return { relativeUrl: "/api/assets/file", expiresAt: 1 };
            }),
          ),
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
        ),
      ),
    );
    yield* client[WS_METHODS.assetsCreateUrl]({
      resource: { _tag: "attachment", attachmentId: "image" },
    });
    yield* client[WS_METHODS.assetsCreateUrl]({
      resource: { _tag: "native-app-icon", app: { _tag: "app-id", appId: "com.apple.calculator" } },
    });
    yield* client[WS_METHODS.assetsCreateUrl]({
      resource: { _tag: "office-system-font", fontId: "a".repeat(24) },
    });
    for (const resource of [
      { _tag: "workspace-file", threadId: ThreadId.make("thread"), path: "file.txt" },
      { _tag: "media-file", threadId: ThreadId.make("thread"), path: "/repo/image.png" },
      { _tag: "draft-workspace-file", cwd: "/repo", path: "file.txt" },
      { _tag: "native-app-icon", app: { _tag: "app-path", path: "/private/Secret.app" } },
    ] as const) {
      expect(
        yield* client[WS_METHODS.assetsCreateUrl]({ resource }).pipe(Effect.flip),
      ).toMatchObject({
        requiredScope: AuthOrchestrationReadScope,
        requiredPermission: AuthFilesystemReadScope,
      });
    }
    expect(handled).toBe(3);
  }),
);

it.effect("requires settings write permission to clean storage", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, typeof WS_METHODS.serverCleanStorage> =>
          tag !== WS_METHODS.serverCleanStorage,
      ),
    );
    let handled = false;
    const client = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          group.toLayerHandler(WS_METHODS.serverCleanStorage, () =>
            Effect.sync(() => {
              handled = true;
              return {
                bytesFreed: 0,
                removedCount: 0,
                skipped: [],
                snapshot: {
                  scannedAt: "2026-10-09T12:00:00.000Z",
                  durationMs: 0,
                  totalBytes: 0,
                  reclaimableBytes: 0,
                  volumeTotalBytes: null,
                  volumeAvailableBytes: null,
                  partial: false,
                  categories: [],
                },
              };
            }),
          ),
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
        ),
      ),
    );
    expect(
      yield* client[WS_METHODS.serverCleanStorage]({
        action: { kind: "prune-obsolete-tools" },
      }).pipe(Effect.flip),
    ).toMatchObject({
      requiredPermission: AuthSettingsWriteScope,
    });
    expect(handled).toBe(false);
  }),
);

it.effect("requires provider management to send /logout through chat", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof ORCHESTRATION_V2_WS_METHODS.dispatchCommand
        > => tag !== ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
      ),
    );
    const handled: string[] = [];
    const handler = group.toLayerHandler(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, (command) =>
      Effect.sync(() => {
        handled.push(command.commandId);
        return { sequence: 1 };
      }),
    );
    const message = (commandId: string, text: string) => ({
      type: "message.dispatch" as const,
      createdBy: "user" as const,
      creationSource: "web" as const,
      commandId: CommandId.make(commandId),
      threadId: ThreadId.make("thread"),
      messageId: MessageId.make(commandId),
      text,
      attachments: [],
      dispatchMode: { type: "start_immediately" as const },
    });
    const edit = (commandId: string) => ({
      type: "queued-run.edit" as const,
      commandId: CommandId.make(commandId),
      threadId: ThreadId.make("thread"),
      runId: RunId.make("run"),
      text: "/logout",
    });
    // With an attachment, `/logout` reaches the provider as a prompt, not a sign-out.
    const attachments = [
      { type: "image" as const, id: "shot", name: "shot.png", mimeType: "image/png", sizeBytes: 1 },
    ];
    const operator = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handler, RpcAuthorization.layer([AuthOrchestrationOperateScope]))),
    );
    const dispatch = operator[ORCHESTRATION_V2_WS_METHODS.dispatchCommand];
    yield* dispatch(message("hello", "hello"));
    yield* dispatch({ ...message("attached", "/logout"), attachments });
    yield* dispatch({ ...edit("attached-edit"), attachments });
    // This edit keeps the queued attachments; message intake decides it.
    yield* dispatch(edit("kept-attachments-edit"));
    for (const command of [message("logout", " /LOGOUT "), { ...edit("edit"), attachments: [] }]) {
      expect(yield* dispatch(command).pipe(Effect.flip)).toMatchObject({
        requiredPermission: AuthProvidersManageScope,
      });
    }
    const manager = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          handler,
          RpcAuthorization.layer([AuthOrchestrationOperateScope, AuthProvidersManageScope]),
        ),
      ),
    );
    yield* manager[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](message("manager", "/logout"));
    expect(handled).toEqual([
      "hello",
      "attached",
      "attached-edit",
      "kept-attachments-edit",
      "manager",
    ]);
  }).pipe(Effect.scoped),
);

it.effect("enforces dedicated office:operate permission on officeAutomationUpdateState", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.officeAutomationUpdateState
        > => tag !== WS_METHODS.officeAutomationUpdateState,
      ),
    );
    let handled = 0;
    const handler = group.toLayerHandler(WS_METHODS.officeAutomationUpdateState, () =>
      Effect.sync(() => {
        handled++;
      }),
    );
    const payload = {
      clientId: OfficeAutomationClientId.make("excel-1"),
      connectionId: OfficeAutomationConnectionId.make("conn-1"),
      environmentId: EnvironmentId.make("env-1"),
      focused: true,
      hostApp: "excel" as const,
    };

    const withoutOfficeGrant = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          handler,
          RpcAuthorization.layer([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
        ),
      ),
    );
    expect(
      yield* withoutOfficeGrant[WS_METHODS.officeAutomationUpdateState](payload).pipe(Effect.flip),
    ).toMatchObject({
      requiredPermission: AuthOfficeOperateScope,
      requiredScope: AuthOrchestrationOperateScope,
    });
    expect(handled).toBe(0);

    const officeGranted = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handler, RpcAuthorization.layer([AuthOfficeOperateScope]))),
    );
    yield* officeGranted[WS_METHODS.officeAutomationUpdateState](payload);
    expect(handled).toBe(1);

    expect(requiredScopeForRpcMethod(WS_METHODS.officeAutomationDisconnect)).toBe(
      AuthOfficeOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.officeAutomationHeartbeat)).toBe(
      AuthOfficeOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.officeAutomationSubscribeHosts)).toBe(
      AuthOrchestrationReadScope,
    );
  }).pipe(Effect.scoped),
);

it.effect("enforces stacked scopes on data migration RPCs before handlers execute", () =>
  Effect.gen(function* () {
    const tested = [
      WS_METHODS.migrationEstimate,
      WS_METHODS.migrationCreateExport,
      WS_METHODS.migrationInitUpload,
      WS_METHODS.migrationPreflightImport,
      WS_METHODS.migrationExecuteImport,
    ] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (tag): tag is Exclude<keyof typeof RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
          !(tested as ReadonlyArray<string>).includes(tag),
      ),
    );
    const handled: string[] = [];
    const handlers = Layer.mergeAll(
      group.toLayerHandler(WS_METHODS.migrationEstimate, () =>
        Effect.sync(() => {
          handled.push("estimate");
          return {
            totalBytes: 0,
            database: { bytes: 0, itemCount: 0 },
            config: { bytes: 0, itemCount: 0 },
            plugins: { bytes: 0, itemCount: 0 },
            bots: { bytes: 0, itemCount: 0 },
            attachments: { bytes: 0, itemCount: 0 },
            managedWorkspaces: { bytes: 0, itemCount: 0 },
            credentials: { bytes: 0, itemCount: 0 },
          };
        }),
      ),
      group.toLayerHandler(WS_METHODS.migrationCreateExport, () =>
        Effect.sync(() => {
          handled.push("export");
          return {
            exportId: "exp-1",
            fileName: "backup.anywork-backup",
            bytes: 10,
            sha256: "abc",
            importCommandHint: "anywork import",
            manifest: {
              schemaVersion: 1,
              createdAt: "2026-01-01T00:00:00.000Z",
              appVersion: "1.0.0",
              databaseMigrationHead: 110,
              source: {
                platform: "darwin",
                arch: "arm64",
                baseDir: "/base",
                stateDir: "/base/userdata",
                environmentId: "env-1",
              },
              contents: {
                database: { included: true, bytes: 1, fileCount: 1 },
                attachments: { included: false, bytes: 0, fileCount: 0 },
                managedWorkspaces: { included: false, bytes: 0, fileCount: 0 },
                plugins: { included: false, bytes: 0, fileCount: 0 },
                bots: { included: false, bytes: 0, fileCount: 0 },
                credentials: { included: false, bytes: 0, fileCount: 0 },
              },
              repositories: [],
              files: [],
            },
          };
        }),
      ),
      group.toLayerHandler(WS_METHODS.migrationInitUpload, () =>
        Effect.sync(() => {
          handled.push("initUpload");
          return {
            uploadId: "up-1",
            chunkBytes: 1024,
            totalChunks: 1,
            uploadBaseRelativeUrl: "/api/migration/upload/up-1",
            expiresAt: 1,
          };
        }),
      ),
      group.toLayerHandler(WS_METHODS.migrationPreflightImport, () =>
        Effect.sync(() => {
          handled.push("preflight");
          return {
            uploadId: "up-1",
            manifest: {
              schemaVersion: 1,
              createdAt: "2026-01-01T00:00:00.000Z",
              appVersion: "1.0.0",
              databaseMigrationHead: 110,
              source: {
                platform: "darwin",
                arch: "arm64",
                baseDir: "/base",
                stateDir: "/base/userdata",
                environmentId: "env-1",
              },
              contents: {
                database: { included: true, bytes: 1, fileCount: 1 },
                attachments: { included: false, bytes: 0, fileCount: 0 },
                managedWorkspaces: { included: false, bytes: 0, fileCount: 0 },
                plugins: { included: false, bytes: 0, fileCount: 0 },
                bots: { included: false, bytes: 0, fileCount: 0 },
                credentials: { included: false, bytes: 0, fileCount: 0 },
              },
              repositories: [],
              files: [],
            },
            currentDatabaseMigrationHead: 110,
            compatible: true,
            requiresPassphrase: false,
            counts: {
              projects: 0,
              threads: 0,
              bots: 0,
              skills: 0,
              plugins: 0,
              mcpConnectors: 0,
              scheduledTasks: 0,
            },
            conflicts: [],
            missingRepositories: [],
            estimatedDiskBytesNeeded: 10,
            availableDiskBytes: 1000,
            hasEnoughDiskSpace: true,
          };
        }),
      ),
      group.toLayerHandler(WS_METHODS.migrationExecuteImport, () =>
        Effect.sync(() => {
          handled.push("execute");
          return { mergeSummary: [], warnings: [] };
        }),
      ),
    );

    const maintainOnly = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthEnvironmentMaintainScope]))),
    );
    yield* maintainOnly[WS_METHODS.migrationEstimate]({});
    yield* maintainOnly[WS_METHODS.migrationCreateExport]({
      includeAttachments: false,
      includeManagedWorkspaces: false,
      includeCredentials: false,
    });
    expect(
      yield* maintainOnly[WS_METHODS.migrationCreateExport]({
        includeAttachments: false,
        includeManagedWorkspaces: false,
        includeCredentials: true,
        passphrase: "secret",
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthProvidersManageScope });

    const settingsOnly = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handlers, RpcAuthorization.layer([AuthSettingsWriteScope]))),
    );
    yield* settingsOnly[WS_METHODS.migrationInitUpload]({
      fileName: "a.anywork-backup",
      totalBytes: 10,
    });
    yield* settingsOnly[WS_METHODS.migrationPreflightImport]({ uploadId: "up-1" });
    yield* settingsOnly[WS_METHODS.migrationExecuteImport]({
      uploadId: "up-1",
      includeCredentials: false,
    });
    expect(
      yield* settingsOnly[WS_METHODS.migrationExecuteImport]({
        uploadId: "up-1",
        includeCredentials: true,
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthProvidersManageScope });
    // Omitting includeCredentials while supplying passphrase must still require providers:manage.
    expect(
      yield* settingsOnly[WS_METHODS.migrationExecuteImport]({
        uploadId: "up-1",
        passphrase: "secret",
      }).pipe(Effect.flip),
    ).toMatchObject({ requiredPermission: AuthProvidersManageScope });

    const fullAdmin = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          handlers,
          RpcAuthorization.layer([
            AuthEnvironmentMaintainScope,
            AuthSettingsWriteScope,
            AuthProvidersManageScope,
          ]),
        ),
      ),
    );
    yield* fullAdmin[WS_METHODS.migrationCreateExport]({
      includeAttachments: false,
      includeManagedWorkspaces: false,
      includeCredentials: true,
      passphrase: "secret",
    });
    yield* fullAdmin[WS_METHODS.migrationExecuteImport]({
      uploadId: "up-1",
      includeCredentials: true,
    });
    expect(handled).toEqual([
      "estimate",
      "export",
      "initUpload",
      "preflight",
      "execute",
      "export",
      "execute",
    ]);
  }).pipe(Effect.scoped),
);

it.effect("enforces dedicated computer:operate permission on Computer Use mutating RPCs", () =>
  Effect.gen(function* () {
    const group = WsRpcGroup.omit(
      ...(Object.keys(RPC_REQUIRED_SCOPES) as Array<keyof typeof RPC_REQUIRED_SCOPES>).filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RPC_REQUIRED_SCOPES,
          typeof WS_METHODS.computerEmergencyStop
        > => tag !== WS_METHODS.computerEmergencyStop,
      ),
    );
    let handled = 0;
    const handler = group.toLayerHandler(WS_METHODS.computerEmergencyStop, () =>
      Effect.sync(() => {
        handled++;
        return {
          enabled: false,
          managedDeniedBy: null,
          paused: true,
          pauseReason: "Stopped by user",
          activeLease: null,
          pendingApprovals: [],
          sessionGrants: [],
          effectiveDeliveryMode: "foreground" as const,
          updatedAt: "2026-12-16T00:00:00.000Z",
        };
      }),
    );

    const withoutComputerGrant = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.merge(
          handler,
          RpcAuthorization.layer([AuthOrchestrationReadScope, AuthOrchestrationOperateScope]),
        ),
      ),
    );
    expect(
      yield* withoutComputerGrant[WS_METHODS.computerEmergencyStop]({}).pipe(Effect.flip),
    ).toMatchObject({
      requiredPermission: AuthComputerOperateScope,
      requiredScope: AuthOrchestrationOperateScope,
    });
    expect(handled).toBe(0);

    const computerGranted = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(Layer.merge(handler, RpcAuthorization.layer([AuthComputerOperateScope]))),
    );
    yield* computerGranted[WS_METHODS.computerEmergencyStop]({});
    expect(handled).toBe(1);

    expect(requiredScopeForRpcMethod(WS_METHODS.computerResume)).toBe(AuthComputerOperateScope);
    expect(requiredScopeForRpcMethod(WS_METHODS.computerRespondApproval)).toBe(
      AuthComputerOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.computerRevokeSessionGrants)).toBe(
      AuthComputerOperateScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.computerRuntimeStatus)).toBe(
      AuthOrchestrationReadScope,
    );
    expect(requiredScopeForRpcMethod(WS_METHODS.computerSubscribeState)).toBe(
      AuthOrchestrationReadScope,
    );
  }).pipe(Effect.scoped),
);
