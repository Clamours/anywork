import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import * as V1 from "./_generated/schema-v1.gen.ts";
import { CompatAgentRpcs } from "./rpc.ts";
import * as V2 from "./schema.ts";

const compatPromptSuccessSchema = CompatAgentRpcs.requests.get("session/prompt")?.successSchema;
const decodeCompatPromptSuccess =
  compatPromptSuccessSchema === undefined
    ? undefined
    : Schema.decodeUnknownSync(compatPromptSuccessSchema);

describe("pinned ACP wire schemas", () => {
  it("validates known content variants without accepting malformed ones as future content", () => {
    const accepts = Schema.is(V2.ContentBlock);
    expect(accepts({ type: "text", text: "hello" })).toBe(true);
    expect(accepts({ type: "text" })).toBe(false);
    expect(accepts({ type: "image", data: "aGVsbG8=" })).toBe(false);
    expect(accepts({ type: "future_content", payload: { value: 1 } })).toBe(true);
  });

  it("decodes titled multi-select form fields in v1 and v2", () => {
    const titled = (anyOf: ReadonlyArray<unknown>) => ({
      sessionId: "session-1",
      mode: "form",
      message: "Pick areas",
      requestedSchema: {
        type: "object",
        properties: { areas: { type: "array", minItems: 1, items: { anyOf } } },
        required: ["areas"],
      },
    });
    const form = titled([
      { const: "api", title: "API", description: "Server routes" },
      { const: "ui", title: "Interface" },
    ]);
    for (const request of [V1.CreateElicitationRequest, V2.CreateElicitationRequest]) {
      expect(Schema.decodeUnknownSync(request)(form)).toEqual(form);
      expect(Schema.is(request)(titled([{ const: "api" }]))).toBe(false);
    }
  });

  it("keeps v1 command inputs compatible with native agents", () => {
    const command = { name: "plan", description: "Make a plan", input: { hint: "Task" } };
    const isAvailableCommand = Schema.is(V1.AvailableCommand);

    expect(isAvailableCommand(command)).toBe(true);
    const isAvailableCommand2 = Schema.is(V2.AvailableCommand);

    expect(isAvailableCommand2({ ...command, input: { type: "text", hint: "Task" } })).toBe(true);
  });

  it("decodes fx-style lenient PromptResponse usage without totalTokens and preserves _meta", () => {
    expect(decodeCompatPromptSuccess).toBeDefined();
    const decoded = decodeCompatPromptSuccess!({
      stopReason: "end_turn",
      usage: {
        inputTokens: 1200,
        outputTokens: 350,
        reasoningTokens: 80,
        cacheReadTokens: 900,
        cacheWriteTokens: 100,
      },
      _meta: { elapsedMs: 1234 },
    });
    expect(decoded).toEqual({
      stopReason: "end_turn",
      usage: {
        inputTokens: 1200,
        outputTokens: 350,
        reasoningTokens: 80,
        cacheReadTokens: 900,
        cacheWriteTokens: 100,
      },
      _meta: { elapsedMs: 1234 },
    });
  });
});
