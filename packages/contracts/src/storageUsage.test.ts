import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { AuthSettingsWriteScope } from "./auth.ts";
import { CLIENT_GUARDED_RPC_SCOPES, clientRpcRequiredScopes } from "./clientRpcPermissions.ts";
import { WS_METHODS } from "./rpc.ts";
import {
  StorageCleanInput,
  StorageUsageCategoryId,
  StorageUsageInput,
  StorageUsageItem,
} from "./storageUsage.ts";

const decodeCleanInput = Schema.decodeUnknownSync(StorageCleanInput);
const decodeUsageInput = Schema.decodeUnknownSync(StorageUsageInput);
const decodeCategoryId = Schema.decodeUnknownSync(StorageUsageCategoryId);
const decodeUsageItem = Schema.decodeUnknownSync(StorageUsageItem);

describe("storageUsage contracts", () => {
  it("guards serverCleanStorage with AuthSettingsWriteScope", () => {
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.serverCleanStorage]).toBe(AuthSettingsWriteScope);
    expect(
      clientRpcRequiredScopes(WS_METHODS.serverCleanStorage, {
        action: { kind: "prune-obsolete-tools" },
      }),
    ).toEqual([AuthSettingsWriteScope]);
  });

  it("rejects path traversal segments in clean actions", () => {
    expect(() =>
      decodeCleanInput({
        action: { kind: "prune-obsolete-tools", agentId: "../devin" },
      }),
    ).toThrow();
    expect(() =>
      decodeCleanInput({
        action: { kind: "prune-obsolete-tools", version: ".." },
      }),
    ).toThrow();
    expect(() =>
      decodeCleanInput({
        action: { kind: "clear-caches", cacheKey: "nested/dir" },
      }),
    ).toThrow();
    expect(
      decodeCleanInput({
        action: { kind: "prune-obsolete-tools", agentId: "devin", version: "3000.15.14" },
      }),
    ).toEqual({
      action: { kind: "prune-obsolete-tools", agentId: "devin", version: "3000.15.14" },
    });
    expect(decodeUsageInput({})).toEqual({});
    expect(decodeUsageInput({ refresh: true })).toEqual({ refresh: true });
    expect(decodeCategoryId("chat-data")).toBe("chat-data");
    expect(
      decodeUsageItem({
        id: "chat:scratch:/tmp/scratch/notes",
        label: "Weekly notes",
        detail: "/tmp/scratch/notes",
        bytes: 1_024,
        fileCount: 2,
        modifiedAt: null,
        status: "active",
        protectedReason: "Thread files",
        cleanAction: null,
        threadId: "thread-1",
      }).threadId,
    ).toBe("thread-1");
  });
});
