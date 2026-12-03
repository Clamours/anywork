import * as NodeServices from "@effect/platform-node/NodeServices";
import { ChatAttachmentId, ChatFileAttachment } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { createAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import {
  sanitizeWorkspaceAttachmentFilename,
  stageWorkspaceInputAttachments,
} from "./stageWorkspaceAttachments.ts";

describe("stageWorkspaceInputAttachments", () => {
  it("sanitizes traversal and forbidden characters while preserving CJK filenames", () => {
    assert.strictEqual(
      sanitizeWorkspaceAttachmentFilename("../../../2024研究生学位论文开题报告_v4.pdf", ".pdf"),
      "2024研究生学位论文开题报告_v4.pdf",
    );
    assert.strictEqual(
      sanitizeWorkspaceAttachmentFilename('bad:name*with?"chars', ".docx"),
      "bad_name_with_chars.docx",
    );
    assert.strictEqual(
      sanitizeWorkspaceAttachmentFilename("..\\.manifest.json", ".pdf"),
      "manifest.json.pdf",
    );
  });

  it.effect(
    "stages attachments into <workspace>/.anywork/inputs for non-Git workspaces idempotently",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "stage-workspace-attachments-" });
        const attachmentsDir = path.join(root, "attachments");
        const workspaceDir = path.join(root, "scratch-thread");
        yield* fs.makeDirectory(attachmentsDir, { recursive: true });
        yield* fs.makeDirectory(workspaceDir, { recursive: true });

        const id1 = ChatAttachmentId.make(createAttachmentId("thread-1", ".pdf")!);
        const id2 = ChatAttachmentId.make(createAttachmentId("thread-1", ".pdf")!);
        const att1 = ChatFileAttachment.make({
          id: id1,
          type: "file",
          name: "2024研究生学位论文开题报告_v4.pdf",
          mimeType: "application/pdf",
          sizeBytes: 11,
        });
        const att2 = ChatFileAttachment.make({
          id: id2,
          type: "file",
          name: "2024研究生学位论文开题报告_v4.pdf",
          mimeType: "application/pdf",
          sizeBytes: 11,
        });

        const stored1 = resolveAttachmentPath({ attachmentsDir, attachment: att1 })!;
        const stored2 = resolveAttachmentPath({ attachmentsDir, attachment: att2 })!;
        yield* fs.writeFileString(stored1, "pdf-bytes-1");
        yield* fs.writeFileString(stored2, "pdf-bytes-2");

        // Skips Git repositories so repo working trees stay clean.
        const gitResult = yield* stageWorkspaceInputAttachments({
          workspaceRoot: workspaceDir,
          isGitRepository: true,
          attachmentsDir,
          attachments: [att1],
        });
        assert.deepStrictEqual(gitResult, {});

        // Stages both attachments in a non-Git scratch workspace, preserving CJK name and disambiguating collision.
        const first = yield* stageWorkspaceInputAttachments({
          workspaceRoot: workspaceDir,
          isGitRepository: false,
          attachmentsDir,
          attachments: [att1, att2],
        });

        const staged1 = first[att1.id];
        const staged2 = first[att2.id];
        assert.isDefined(staged1);
        assert.isDefined(staged2);
        assert.notStrictEqual(staged1, staged2);
        assert.strictEqual(path.basename(staged1!), "2024研究生学位论文开题报告_v4.pdf");
        assert.isTrue(path.basename(staged2!).startsWith("2024研究生学位论文开题报告_v4-"));
        assert.isTrue(path.basename(staged2!).endsWith(".pdf"));
        assert.strictEqual(yield* fs.readFileString(staged1!), "pdf-bytes-1");
        assert.strictEqual(yield* fs.readFileString(staged2!), "pdf-bytes-2");

        // Repeating the call reuses the exact same staged paths via .manifest.json.
        const second = yield* stageWorkspaceInputAttachments({
          workspaceRoot: workspaceDir,
          isGitRepository: false,
          attachmentsDir,
          attachments: [att1, att2],
        });
        assert.deepStrictEqual(second, first);
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
