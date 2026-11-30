import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { PROJECT_IMPORT_FILES_MAX_FILES, type EnvironmentId } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { Atom } from "effect/reactivity";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";

// Mirrored from WorkspaceFileSystem; keep the client cap slightly tighter so
// base64 overhead never crosses the wire limit.
const MAX_IMPORT_FILE_BYTES = 36 * 1024 * 1024;
const BASE64_CHUNK = 0x8000;
const ALWAYS_DISALLOWED_ATOM = Atom.make(false);

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK));
  }
  return btoa(binary);
}

function fileName(file: File): string {
  // DataTransferItem files can carry a webkitRelativePath for folder drops.
  const relative = "webkitRelativePath" in file ? file.webkitRelativePath : "";
  const name = relative !== "" ? relative.split("/").at(-1) : file.name;
  return name === undefined || name === "" ? file.name : name;
}

export function useProjectImport(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly directoryPath: string;
  readonly onImported: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const importFiles = useAtomCommand(projectEnvironment.importFiles, { reportFailure: false });
  const canImport = useAtomValue(
    input.environmentId
      ? projectEnvironment.importFiles.permissionAtom(input.environmentId)
      : ALWAYS_DISALLOWED_ATOM,
  );
  const [importing, setImporting] = useState(false);

  const importFileList = async (files: Iterable<File>) => {
    const { environmentId, cwd, directoryPath } = input;
    if (environmentId === null || cwd === null || !canImport || importing) return;
    const all = [...files].filter((file) => fileName(file).trim().length > 0);
    if (all.length === 0) return;
    const skipped: string[] = [];
    const accepted = all.slice(0, PROJECT_IMPORT_FILES_MAX_FILES).filter((file) => {
      if (file.size > MAX_IMPORT_FILE_BYTES) {
        skipped.push(fileName(file));
        return false;
      }
      return true;
    });
    if (all.length > PROJECT_IMPORT_FILES_MAX_FILES) {
      skipped.push(
        gt("{count} files over the {max} file limit", {
          count: all.length - PROJECT_IMPORT_FILES_MAX_FILES,
          max: PROJECT_IMPORT_FILES_MAX_FILES,
        }),
      );
    }
    if (accepted.length === 0) {
      toastManager.add({
        type: "error",
        title: gt("Nothing was imported"),
        description: gt("Every dropped file is over the 36 MB limit."),
      });
      return;
    }
    setImporting(true);
    const payload: Array<{ readonly name: string; readonly contentsBase64: string }> = [];
    try {
      for (const file of accepted) {
        payload.push({
          name: fileName(file),
          contentsBase64: await fileToBase64(file),
        });
      }
    } catch (error) {
      setImporting(false);
      toastManager.add({
        type: "error",
        title: gt("Could not import files"),
        description:
          thrownErrorMessage(error, messages) ?? gt("Some dropped items could not be read."),
      });
      return;
    }
    const result = await importFiles({
      environmentId,
      input: { cwd, directoryPath, files: payload },
    });
    setImporting(false);
    if (result._tag === "Success") {
      input.onImported();
      toastManager.add({
        type: "success",
        title:
          result.value.relativePaths.length === 1
            ? gt("Imported 1 file")
            : gt("Imported {count} files", {
                count: result.value.relativePaths.length,
              }),
        ...(skipped.length > 0
          ? {
              description: gt("Skipped: {files}", { files: skipped.join(", ") }),
            }
          : {}),
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Could not import files"),
        description: thrownErrorMessage(error, messages) ?? gt("Please try again."),
      });
    }
  };

  const pickFiles = () => {
    const element = document.createElement("input");
    element.type = "file";
    element.multiple = true;
    element.onchange = () => {
      void importFileList(element.files ?? []);
      element.remove();
    };
    element.click();
  };

  return { importing, importFileList, pickFiles, canImport };
}
