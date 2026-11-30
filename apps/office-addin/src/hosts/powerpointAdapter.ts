import {
  OFFICE_AUTOMATION_PPT_V1_OPERATIONS,
  OfficeNavigateInput,
  PptEditInput,
  PptExecuteScriptInput,
  PptReadInput,
  type OfficeAutomationOperation,
  type OfficeHostPlatform,
  type OfficeNavigateResult,
  type OfficeSelectionContext,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  OfficeAdapterError,
  deriveDocumentTitle,
  highestSupportedRequirementVersion,
  isOfficeRequirementSetSupported,
  mapOfficePlatform,
  type OfficeApprovalRequester,
  type OfficeHostAdapter,
  type OfficeHostDocumentInfo,
} from "./OfficeHostAdapter.ts";
import type { OfficeNamespace, PowerPointNamespace } from "./officeGlobal.d.ts";
import { executePptRead, loadPptSelectionContext, resolveActiveSlideIndex } from "./ppt/pptRead.ts";
import { executePptScript } from "./ppt/pptScript.ts";
import { executePptEdit } from "./ppt/pptWrite.ts";

const decodeNavigateInput = Schema.decodeUnknownSync(OfficeNavigateInput);
const decodePptReadInput = Schema.decodeUnknownSync(PptReadInput);
const decodePptEditInput = Schema.decodeUnknownSync(PptEditInput);
const decodePptExecuteScriptInput = Schema.decodeUnknownSync(PptExecuteScriptInput);

const POWERPOINT_API_VERSIONS = [
  "1.10",
  "1.9",
  "1.8",
  "1.7",
  "1.6",
  "1.5",
  "1.4",
  "1.3",
  "1.2",
  "1.1",
] as const;

function probePowerPointCapabilities(office: OfficeNamespace | undefined): ReadonlyArray<string> {
  const requirements = office?.context?.requirements;
  if (!requirements || typeof requirements.isSetSupported !== "function") {
    return ["unsupported:edit_notes", "unsupported:save"];
  }
  const caps: Array<string> = [];
  const highest = highestSupportedRequirementVersion(
    requirements,
    "PowerPointApi",
    POWERPOINT_API_VERSIONS,
  );
  if (highest) {
    caps.push(`PowerPointApi:${highest}`);
  }
  const supports18 = isOfficeRequirementSetSupported(requirements, "PowerPointApi", "1.8");
  const supports14 = isOfficeRequirementSetSupported(requirements, "PowerPointApi", "1.4");
  const supports12 = isOfficeRequirementSetSupported(requirements, "PowerPointApi", "1.2");

  if (supports18) {
    caps.push(
      "duplicate_slide",
      "move_slide",
      "add_slide:targetIndex",
      "add_table",
      "update_table_cells",
    );
  }
  if (supports14) {
    caps.push("add_shape", "add_line");
  }
  if (supports12) {
    caps.push("insert_slides_from_base64");
  }
  if (!supports18) {
    caps.push(
      "unsupported:duplicate_slide",
      "unsupported:move_slide",
      "unsupported:add_table",
      "unsupported:update_table_cells",
    );
  }
  if (!supports14) {
    caps.push("unsupported:add_shape");
  }
  if (!supports12) {
    caps.push("unsupported:insert_slides_from_base64");
  }
  // PowerPoint Office.js never exposes speaker notes or programmatic save.
  caps.push("unsupported:edit_notes", "unsupported:save");
  return caps;
}

export function createPowerPointHostAdapter(deps?: {
  readonly powerPoint?: PowerPointNamespace;
  readonly office?: OfficeNamespace;
  readonly platformOverride?: OfficeHostPlatform;
}): OfficeHostAdapter {
  const getPowerPoint = (): PowerPointNamespace => {
    const instance =
      deps?.powerPoint ?? (typeof window !== "undefined" ? window.PowerPoint : undefined);
    if (!instance) {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationExecutionError",
        message: "Microsoft PowerPoint runtime (PowerPoint.run) is not available in this window.",
      });
    }
    return instance;
  };

  const getOffice = (): OfficeNamespace | undefined =>
    deps?.office ?? (typeof window !== "undefined" ? window.Office : undefined);

  const hostPlatform =
    deps?.platformOverride ?? mapOfficePlatform(getOffice()?.context?.platform ?? undefined);

  const getSelection = async (): Promise<OfficeSelectionContext | null> => {
    const ppt = getPowerPoint();
    return ppt.run((context) => loadPptSelectionContext(context));
  };

  const getDocumentInfo = async (): Promise<OfficeHostDocumentInfo> => {
    const office = getOffice();
    const documentUrl = office?.context?.document?.url?.trim() || undefined;
    const ppt = getPowerPoint();
    return ppt.run(async (context) => {
      let titleFromPresentation: string | undefined;
      try {
        context.presentation.load("title");
        await context.sync();
        titleFromPresentation = context.presentation.title?.trim() || undefined;
      } catch {
        titleFromPresentation = undefined;
      }
      const selection = await loadPptSelectionContext(context).catch(() => null);
      const documentTitle = deriveDocumentTitle(documentUrl, titleFromPresentation);
      return {
        ...(documentTitle ? { documentTitle } : {}),
        ...(documentUrl ? { documentUrl } : {}),
        selection,
      };
    });
  };

  const navigate = async (input: {
    readonly slideIndex?: number;
    readonly shapeId?: string;
  }): Promise<OfficeNavigateResult> => {
    const ppt = getPowerPoint();
    return ppt.run(async (context) => {
      const { slides, activeIndex } = await resolveActiveSlideIndex(context);
      const idx = input.slideIndex ?? activeIndex;
      const target = slides[idx];
      if (!target) {
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationExecutionError",
          message: `Slide ${idx + 1} is out of bounds (${slides.length} slides in presentation).`,
        });
      }
      context.presentation.setSelectedSlides?.([target.id]);
      if (input.shapeId) {
        target.setSelectedShapes?.([input.shapeId]);
      }
      await context.sync();
      const selection = await loadPptSelectionContext(context).catch(
        (): OfficeSelectionContext => ({
          hostApp: "powerpoint",
          slideIndex: idx,
          slideId: target.id,
          selectedShapeCount: input.shapeId ? 1 : 0,
          ...(input.shapeId ? { selectedShapeIds: [input.shapeId] } : {}),
        }),
      );
      return {
        navigated: true,
        selection,
      };
    });
  };

  const subscribeSelectionChanged = async (
    listener: (selection: OfficeSelectionContext | null) => void,
  ): Promise<() => void> => {
    const office = getOffice();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const triggerRefresh = () => {
      if (disposed) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (disposed) return;
        void getSelection()
          .then((selection) => {
            if (!disposed) listener(selection);
          })
          .catch(() => {});
      }, 200);
    };

    const doc = office?.context?.document;
    const eventType = office?.EventType?.DocumentSelectionChanged;
    if (doc?.addHandlerAsync && eventType !== undefined) {
      await new Promise<void>((resolve) => {
        doc.addHandlerAsync!(eventType, triggerRefresh, () => resolve());
      });
    }
    const onFocus = () => triggerRefresh();
    if (typeof window !== "undefined") {
      window.addEventListener("focus", onFocus);
    }

    return () => {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", onFocus);
      }
      if (doc?.removeHandlerAsync && eventType !== undefined) {
        doc.removeHandlerAsync(eventType, { handler: triggerRefresh });
      }
    };
  };

  const executeOperation = async (
    operation: OfficeAutomationOperation,
    rawInput: unknown,
    options: {
      readonly requiresApproval?: boolean;
      readonly requestApproval: OfficeApprovalRequester;
      readonly signal?: AbortSignal;
    },
  ): Promise<unknown> => {
    const ppt = getPowerPoint();

    switch (operation) {
      case "status":
        return getDocumentInfo();

      case "navigate": {
        const input = decodeNavigateInput(rawInput ?? {});
        return navigate({
          ...(input.slideIndex !== undefined ? { slideIndex: input.slideIndex } : {}),
          ...(input.shapeId !== undefined ? { shapeId: input.shapeId } : {}),
        });
      }

      case "save":
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationUnsupportedOperationError",
          message:
            "Microsoft PowerPoint Office.js does not support programmatic save. Press Cmd+S / Ctrl+S in PowerPoint to save to disk.",
        });

      case "ppt_read": {
        const input = decodePptReadInput(rawInput ?? {});
        const documentUrl = getOffice()?.context?.document?.url?.trim() || undefined;
        return executePptRead(ppt, input, documentUrl ? { documentUrl } : {});
      }

      case "ppt_edit": {
        const input = decodePptEditInput(rawInput ?? {});
        return executePptEdit(ppt, input, options);
      }

      case "ppt_execute_script": {
        const input = decodePptExecuteScriptInput(rawInput ?? {});
        return executePptScript(ppt, input, {
          requestApproval: options.requestApproval,
          ...(options.signal ? { signal: options.signal } : {}),
        });
      }

      default:
        throw new OfficeAdapterError({
          errorTag: "OfficeAutomationUnsupportedOperationError",
          message: `PowerPoint host adapter does not support operation "${operation}".`,
        });
    }
  };

  return {
    hostApp: "powerpoint",
    hostPlatform,
    supportedOperations: OFFICE_AUTOMATION_PPT_V1_OPERATIONS,
    get hostCapabilities() {
      return probePowerPointCapabilities(getOffice());
    },
    isLiveHost: true,
    getDocumentInfo,
    getSelection,
    navigate,
    subscribeSelectionChanged,
    executeOperation,
  };
}
