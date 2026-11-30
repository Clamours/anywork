import {
  OFFICE_AUTOMATION_MAX_SCRIPT_CHARS,
  OFFICE_AUTOMATION_MAX_SCRIPT_RESULT_CHARS,
  type OfficeHostApp,
} from "@t3tools/contracts";

import { OfficeAdapterError } from "./OfficeHostAdapter.ts";

const SHARED_SHADOWED_GLOBALS = [
  "window",
  "globalThis",
  "self",
  "top",
  "parent",
  "frames",
  "opener",
  "document",
  "location",
  "navigator",
  "history",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "caches",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "Worker",
  "SharedWorker",
  "ServiceWorker",
  "importScripts",
  "Function",
  "Office",
] as const;

const HOST_SCRIPT_META: Readonly<
  Record<
    OfficeHostApp,
    {
      readonly globalName: "Word" | "Excel" | "PowerPoint";
      readonly operationName: "word_execute_script" | "excel_execute_script" | "ppt_execute_script";
      readonly otherHostGlobals: ReadonlyArray<string>;
      readonly cspFallbackHint: string;
    }
  >
> = {
  word: {
    globalName: "Word",
    operationName: "word_execute_script",
    otherHostGlobals: ["Excel", "PowerPoint"],
    cspFallbackHint: "Use word_edit with format 'html' or 'ooxml' instead.",
  },
  excel: {
    globalName: "Excel",
    operationName: "excel_execute_script",
    otherHostGlobals: ["Word", "PowerPoint"],
    cspFallbackHint: "Use declarative excel_* tools instead.",
  },
  powerpoint: {
    globalName: "PowerPoint",
    operationName: "ppt_execute_script",
    otherHostGlobals: ["Word", "Excel"],
    cspFallbackHint:
      "Use declarative ppt_edit (including insert_slides_from_base64) or ppt_read tools instead.",
  },
};

const MAX_APPROVAL_SCRIPT_PREVIEW_CHARS = 2_000;
const MAX_APPROVAL_ARGS_PREVIEW_CHARS = 400;

type AsyncFunctionConstructor = new (
  ...args: Array<string>
) => (...params: Array<unknown>) => Promise<unknown>;

const AsyncFunctionCtor = Object.getPrototypeOf(async function () {})
  .constructor as AsyncFunctionConstructor;

/**
 * Strip JS string literals and comments while keeping `${...}` expressions inside
 * template literals intact so static checks do not false-positive on document text.
 */
function stripJsStringsAndComments(source: string): string {
  const out: Array<string> = [];
  const templateBraceDepths: Array<number> = [];
  let i = 0;

  const consumeTemplateChunk = () => {
    while (i < source.length) {
      const ch = source[i]!;
      if (ch === "\\") {
        out.push("  ");
        i += 2;
        continue;
      }
      if (ch === "`") {
        out.push(" ");
        i += 1;
        return;
      }
      if (ch === "$" && source[i + 1] === "{") {
        out.push("  ");
        i += 2;
        templateBraceDepths.push(1);
        return;
      }
      out.push(ch === "\n" ? "\n" : " ");
      i += 1;
    }
  };

  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (ch === "/" && next === "/") {
      out.push("  ");
      i += 2;
      while (i < source.length && source[i] !== "\n") {
        out.push(" ");
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "*") {
      out.push("  ");
      i += 2;
      while (i < source.length) {
        if (source[i] === "*" && source[i + 1] === "/") {
          out.push("  ");
          i += 2;
          break;
        }
        out.push(source[i] === "\n" ? "\n" : " ");
        i += 1;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out.push(" ");
      i += 1;
      while (i < source.length) {
        const cur = source[i]!;
        if (cur === "\\") {
          out.push("  ");
          i += 2;
          continue;
        }
        out.push(cur === "\n" ? "\n" : " ");
        i += 1;
        if (cur === quote) break;
      }
      continue;
    }
    if (ch === "`") {
      out.push(" ");
      i += 1;
      consumeTemplateChunk();
      continue;
    }
    if (templateBraceDepths.length > 0) {
      if (ch === "{") {
        templateBraceDepths[templateBraceDepths.length - 1]! += 1;
      } else if (ch === "}") {
        const nextDepth = templateBraceDepths[templateBraceDepths.length - 1]! - 1;
        if (nextDepth === 0) {
          templateBraceDepths.pop();
          out.push(" ");
          i += 1;
          consumeTemplateChunk();
          continue;
        }
        templateBraceDepths[templateBraceDepths.length - 1] = nextDepth;
      }
    }
    out.push(ch);
    i += 1;
  }

  return out.join("");
}

export function validateOfficeScript(script: string, hostApp: OfficeHostApp): void {
  const meta = HOST_SCRIPT_META[hostApp];
  const trimmed = script.trim();
  if (trimmed.length === 0) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationExecutionError",
      message: `${meta.globalName} script cannot be empty.`,
    });
  }
  if (script.length > OFFICE_AUTOMATION_MAX_SCRIPT_CHARS) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationPayloadTooLargeError",
      message: `${meta.globalName} script (${script.length} chars) exceeds the ${OFFICE_AUTOMATION_MAX_SCRIPT_CHARS}-character limit.`,
    });
  }
  const codeOnly = stripJsStringsAndComments(script);
  if (/\bimport\s*\(/.test(codeOnly)) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationExecutionError",
      message: `Dynamic import() is not permitted inside ${meta.operationName}.`,
    });
  }
  if (/\beval\s*\(/.test(codeOnly)) {
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationExecutionError",
      message: `Direct eval() is not permitted inside ${meta.operationName}.`,
    });
  }
}

export type OfficeScriptRunner<TContext> = (
  context: TContext,
  hostFacade: Readonly<Record<string, unknown>>,
  args: Readonly<Record<string, unknown>>,
) => Promise<unknown>;

export function buildOfficeScriptRunner<TContext>(
  script: string,
  hostApp: OfficeHostApp,
): OfficeScriptRunner<TContext> {
  validateOfficeScript(script, hostApp);
  const meta = HOST_SCRIPT_META[hostApp];
  const shadowedGlobals = [...SHARED_SHADOWED_GLOBALS, ...meta.otherHostGlobals];
  let compiled: (...params: Array<unknown>) => Promise<unknown>;
  try {
    compiled = new AsyncFunctionCtor(
      "context",
      meta.globalName,
      "args",
      ...shadowedGlobals,
      `"use strict";\n${script}`,
    );
  } catch (error) {
    if (error instanceof EvalError) {
      throw new OfficeAdapterError({
        errorTag: "OfficeAutomationExecutionError",
        message: `Dynamic script execution is blocked by the Office task pane Content-Security-Policy. ${meta.cspFallbackHint}`,
      });
    }
    throw new OfficeAdapterError({
      errorTag: "OfficeAutomationExecutionError",
      message: `Invalid ${meta.globalName} script syntax: ${error instanceof Error ? error.message : String(error)}`,
    });
  }

  const undefinedShadows = shadowedGlobals.map(() => undefined);
  return (context, hostFacade, args) => compiled(context, hostFacade, args, ...undefinedShadows);
}

/**
 * Expose Office.js host enums/constants to scripts while preventing nested Host.run calls.
 */
export function createOfficeScriptFacade(
  hostNamespace: object,
  hostApp: OfficeHostApp,
): Readonly<Record<string, unknown>> {
  const meta = HOST_SCRIPT_META[hostApp];
  const facade: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(hostNamespace)) {
    if (key === "run") continue;
    facade[key] = value;
  }
  facade.run = () => {
    throw new Error(
      `${meta.operationName} already executes inside ${meta.globalName}.run(context); use the provided \`context\` directly.`,
    );
  };
  return Object.freeze(facade);
}

export function serializeOfficeScriptResult(
  value: unknown,
  maxChars: number = OFFICE_AUTOMATION_MAX_SCRIPT_RESULT_CHARS,
): { readonly result: unknown; readonly truncated: boolean } {
  if (value === undefined) {
    return { result: null, truncated: false };
  }
  const seen = new WeakSet<object>();
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value, (_key, current: unknown) => {
      if (typeof current === "bigint") return current.toString();
      if (typeof current === "function" || typeof current === "symbol") return undefined;
      if (typeof current === "object" && current !== null) {
        if (seen.has(current)) return "[Circular]";
        seen.add(current);
      }
      return current;
    });
  } catch {
    const fallback = String(value);
    if (fallback.length <= maxChars) {
      return { result: fallback, truncated: false };
    }
    return {
      result: {
        preview: fallback.slice(0, maxChars),
        totalChars: fallback.length,
      },
      truncated: true,
    };
  }

  if (serialized === undefined) {
    return { result: null, truncated: false };
  }
  if (serialized.length <= maxChars) {
    return { result: JSON.parse(serialized) as unknown, truncated: false };
  }
  return {
    result: {
      preview: serialized.slice(0, maxChars),
      totalChars: serialized.length,
    },
    truncated: true,
  };
}

export function formatOfficeScriptApprovalPreview(
  script: string,
  args?: Readonly<Record<string, unknown>>,
): string {
  const trimmed = script.trim();
  const scriptBlock =
    trimmed.length <= MAX_APPROVAL_SCRIPT_PREVIEW_CHARS
      ? trimmed
      : `${trimmed.slice(0, MAX_APPROVAL_SCRIPT_PREVIEW_CHARS)}\n// … (+${trimmed.length - MAX_APPROVAL_SCRIPT_PREVIEW_CHARS} chars)`;
  if (!args || Object.keys(args).length === 0) {
    return scriptBlock;
  }
  const serializedArgs = serializeOfficeScriptResult(args, MAX_APPROVAL_ARGS_PREVIEW_CHARS);
  const argsLine =
    typeof serializedArgs.result === "object" &&
    serializedArgs.result !== null &&
    serializedArgs.truncated &&
    "preview" in serializedArgs.result
      ? `${String((serializedArgs.result as { readonly preview: unknown }).preview)}…`
      : JSON.stringify(serializedArgs.result);
  return `// args: ${argsLine}\n${scriptBlock}`;
}
