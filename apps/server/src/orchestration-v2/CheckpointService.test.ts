import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  NodeId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationV2CheckpointScope,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as CheckpointService from "./CheckpointService.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";

const layerTest = CheckpointService.layer.pipe(
  Layer.provide(IdAllocator.layer),
  Layer.provideMerge(NodeCrypto.layer),
);

it.effect("records metadata-only baseline and turn checkpoints without workspace snapshots", () =>
  Effect.gen(function* () {
    const checkpoints = yield* CheckpointService.CheckpointServiceV2;
    const now = DateTime.makeUnsafe("2026-07-28T00:00:00.000Z");
    const scope: OrchestrationV2CheckpointScope = {
      id: CheckpointScopeId.make("checkpoint-scope:meta-only"),
      threadId: ThreadId.make("thread:meta-only"),
      runId: RunId.make("run:meta-only:1"),
      nodeId: NodeId.make("node:meta-only:1"),
      parentScopeId: null,
      providerThreadId: ProviderThreadId.make("provider-thread:meta-only"),
      kind: "root_run",
      ordinalWithinParent: 0,
      advancesAppRunCount: true,
      cwd: "/workspace/project",
      createdAt: now,
    };

    const baseline = yield* checkpoints.materializeBaselineCheckpoint({
      scope,
      ordinalWithinScope: 0,
      nodeId: scope.nodeId,
      capturedAt: now,
    });
    assert.strictEqual(baseline.status, "missing");
    assert.deepEqual(baseline.files, []);
    assert.strictEqual(baseline.appRunOrdinal, null);
    assert.strictEqual(baseline.ordinalWithinScope, 0);

    const turn = yield* checkpoints.capture({
      scope,
      ordinalWithinScope: 1,
      runId: scope.runId!,
      nodeId: scope.nodeId!,
      appRunOrdinal: 1,
      capturedAt: now,
    });
    assert.strictEqual(turn.status, "missing");
    assert.deepEqual(turn.files, []);
    assert.strictEqual(turn.appRunOrdinal, 1);
    assert.strictEqual(turn.ordinalWithinScope, 1);
    assert.notStrictEqual(turn.ref, baseline.ref);
    assert.isTrue(turn.ref.startsWith("checkpoint-meta/"));
  }).pipe(Effect.provide(layerTest)),
);
