import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProjectId, ThreadId, type ThreadOfficeDocument } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  normalizeOfficeDocumentForWorkspace,
  persistOfficeDocumentForThread,
  resolveWorkspaceRelativeOfficeDocumentPath,
} from "./OfficeThreadBinding.ts";

describe("OfficeThreadBinding", () => {
  it.effect(
    "resolves only canonical workspace-contained paths and blocks traversal, sibling prefixes, symlinks, and URLs",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-office-binding-" });
        const workspaceRoot = path.join(base, "space");
        const siblingRoot = path.join(base, "space-evil");
        const nestedDir = path.join(workspaceRoot, "docs");
        yield* fileSystem.makeDirectory(nestedDir, { recursive: true });
        yield* fileSystem.makeDirectory(siblingRoot, { recursive: true });

        const insideFile = path.join(nestedDir, "Brief.docx");
        const outsideFile = path.join(siblingRoot, "Secret.docx");
        const escapingLink = path.join(nestedDir, "Escape.docx");
        yield* fileSystem.writeFileString(insideFile, "inside");
        yield* fileSystem.writeFileString(outsideFile, "outside");
        yield* fileSystem.symlink(outsideFile, escapingLink);

        const insideRel = yield* resolveWorkspaceRelativeOfficeDocumentPath({
          workspaceRoot,
          documentUrl: `file://${insideFile}`,
          fileSystem,
          path,
        });
        assert.equal(insideRel, "docs/Brief.docx");

        const siblingRel = yield* resolveWorkspaceRelativeOfficeDocumentPath({
          workspaceRoot,
          documentUrl: `file://${outsideFile}`,
          fileSystem,
          path,
        });
        assert.isNull(siblingRel);

        const traversalRel = yield* resolveWorkspaceRelativeOfficeDocumentPath({
          workspaceRoot,
          documentUrl: `file://${path.join(workspaceRoot, "..", "space-evil", "Secret.docx")}`,
          fileSystem,
          path,
        });
        assert.isNull(traversalRel);

        const symlinkRel = yield* resolveWorkspaceRelativeOfficeDocumentPath({
          workspaceRoot,
          documentUrl: escapingLink,
          fileSystem,
          path,
        });
        assert.isNull(symlinkRel);

        const cloudRel = yield* resolveWorkspaceRelativeOfficeDocumentPath({
          workspaceRoot,
          documentUrl: "https://contoso.sharepoint.com/Brief.docx",
          fileSystem,
          path,
        });
        assert.isNull(cloudRel);

        // Client-supplied workspaceRelativePath is never trusted.
        const sanitizedOutside = yield* normalizeOfficeDocumentForWorkspace({
          workspaceRoot,
          fileSystem,
          path,
          officeDocument: {
            hostApp: "word",
            documentTitle: "Secret.docx",
            documentUrl: outsideFile,
            workspaceRelativePath: "../space-evil/Secret.docx",
          },
        });
        assert.isNull(sanitizedOutside.workspaceRelativePath);

        const sanitizedInside = yield* normalizeOfficeDocumentForWorkspace({
          workspaceRoot,
          fileSystem,
          path,
          officeDocument: {
            hostApp: "word",
            documentTitle: "Brief.docx",
            documentUrl: insideFile,
            workspaceRelativePath: "spoofed/other.docx",
          },
        });
        assert.equal(sanitizedInside.workspaceRelativePath, "docs/Brief.docx");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("persists office document binding once and skips unchanged repeat updates", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspaceRoot = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-office-persist-",
      });
      const docPath = path.join(workspaceRoot, "Report.docx");
      yield* fileSystem.writeFileString(docPath, "content");

      const dispatched: Array<unknown> = [];
      let persistedDocs: ReadonlyArray<ThreadOfficeDocument> = [];

      const deps = {
        threads: {
          getThreadShell: () =>
            Effect.succeed({
              id: ThreadId.make("thread-1"),
              projectId: ProjectId.make("project-1"),
              worktreePath: null,
              deletedAt: null,
              officeDocuments: persistedDocs,
            }),
          dispatch: (command: {
            readonly type: string;
            readonly officeDocument?: ThreadOfficeDocument;
          }) =>
            Effect.sync(() => {
              dispatched.push(command);
              if (command.officeDocument) {
                persistedDocs = [command.officeDocument];
              }
            }),
        } as never,
        projects: {
          getById: () => Effect.succeedSome({ workspaceRoot }),
        } as never,
        fileSystem,
        path,
        random: undefined,
      };

      const first = yield* persistOfficeDocumentForThread(
        {
          threadId: ThreadId.make("thread-1"),
          hostApp: "word",
          documentTitle: "Report.docx",
          documentUrl: `file://${docPath}`,
        },
        deps,
      );
      assert.isTrue(first);
      assert.equal(dispatched.length, 1);
      assert.equal(persistedDocs[0]?.workspaceRelativePath, "Report.docx");

      const second = yield* persistOfficeDocumentForThread(
        {
          threadId: ThreadId.make("thread-1"),
          hostApp: "word",
          documentTitle: "Report.docx",
          documentUrl: `file://${docPath}`,
        },
        deps,
      );
      assert.isFalse(second);
      assert.equal(dispatched.length, 1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
