import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as McpToolExposure from "./McpToolExposure.ts";

it.effect("gates Office direct tools and search results on live Office host availability", () =>
  Effect.gen(function* () {
    let officeHostConnected = false;
    let listChangedCalls = 0;
    const exposure = McpToolExposure.make(
      () => [
        { name: "delegate_task", description: "Delegate a task." },
        {
          name: "office_document_preview",
          description: "Render an offline Office document preview to PNG.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
        {
          name: "office_document_check",
          description: "Validate an offline OOXML Office document.",
          inputSchema: {
            type: "object",
            properties: { path: { type: "string" } },
            required: ["path"],
          },
        },
        { name: "office_status", description: "Check live Office hosts." },
        { name: "ppt_edit", description: "Edit PowerPoint slides." },
        { name: "ppt_execute_script", description: "Run PowerPoint Office.js script." },
      ],
      () =>
        Effect.sync(() => {
          listChangedCalls += 1;
        }),
      (tool) =>
        Effect.succeed(
          !McpToolExposure.OFFICE_DIRECT_TOOLS.has(tool.name) && tool.name !== "ppt_execute_script"
            ? true
            : officeHostConnected,
        ),
    );

    expect(exposure.isListed("session-1", "delegate_task")).toBe(true);
    expect(exposure.isListed("session-1", "present_files")).toBe(true);
    expect(exposure.isListed("session-1", "office_document_preview")).toBe(false);
    expect(exposure.isListed("session-1", "office_document_check")).toBe(false);
    expect(exposure.isListed("session-1", "tool_call")).toBe(false);
    expect(exposure.isListed("session-1", "tool_call", { mode: "deferred-proxy" })).toBe(true);
    expect(
      exposure.isListed("session-1", "office_document_preview", { mode: "deferred-proxy" }),
    ).toBe(false);
    expect(exposure.isListed("session-1", "office_status", { officeHostConnected: false })).toBe(
      false,
    );
    expect(exposure.isListed("session-1", "ppt_edit", { officeHostConnected: false })).toBe(false);
    expect(yield* exposure.search("session-1", "PowerPoint")).toEqual([]);
    expect(listChangedCalls).toBe(0);

    // Offline document QA tools are discoverable via tool_search in proxy mode with inputSchema and without mutating tools/list.
    const proxyFound = yield* exposure.search("session-1", "office_document_preview", {
      mode: "deferred-proxy",
    });
    expect(proxyFound).toEqual([
      {
        name: "office_document_preview",
        description: "Render an offline Office document preview to PNG.",
        inputSchema: {
          type: "object",
          properties: { path: { type: "string" } },
          required: ["path"],
        },
      },
    ]);
    expect(
      exposure.isListed("session-1", "office_document_preview", { mode: "deferred-proxy" }),
    ).toBe(false);
    expect(listChangedCalls).toBe(0);

    // In dynamic deferred mode, searching loads office_document_preview and notifies list_changed.
    const deferredFound = yield* exposure.search("session-1", "office_document_preview");
    expect(deferredFound).toEqual([
      {
        name: "office_document_preview",
        description: "Render an offline Office document preview to PNG.",
      },
    ]);
    expect(exposure.isListed("session-1", "office_document_preview")).toBe(true);
    expect(listChangedCalls).toBe(1);

    officeHostConnected = true;
    expect(exposure.isListed("session-1", "office_status", { officeHostConnected: true })).toBe(
      true,
    );
    expect(exposure.isListed("session-1", "ppt_edit", { officeHostConnected: true })).toBe(true);
    expect(
      exposure.isListed("session-1", "ppt_execute_script", { officeHostConnected: true }),
    ).toBe(false);

    const found = yield* exposure.search("session-1", "PowerPoint script");
    expect(found.map((tool) => tool.name)).toContain("ppt_execute_script");
    expect(
      exposure.isListed("session-1", "ppt_execute_script", { officeHostConnected: true }),
    ).toBe(true);
    expect(listChangedCalls).toBe(2);

    // Bot sessions directly expose bot_memory_delete alongside update/recall, while regular threads hide it.
    expect(exposure.isListed("session-1", "bot_memory_delete", { isBotSession: false })).toBe(
      false,
    );
    expect(exposure.isListed("session-1", "bot_memory_delete", { isBotSession: true })).toBe(true);
  }),
);

it("selects read-only connector tools round-robin with allowlist enforcement and exposes them via directToolNames", () => {
  const descriptors: ReadonlyArray<McpToolExposure.DirectConnectorToolCandidate> = [
    { connectorId: "alpha", proxyToolName: "ext__alpha__a1", readOnlyHint: true },
    { connectorId: "alpha", proxyToolName: "ext__alpha__a2", readOnlyHint: true },
    { connectorId: "alpha", proxyToolName: "ext__alpha__a3", readOnlyHint: true },
    { connectorId: "alpha", proxyToolName: "ext__alpha__delete", readOnlyHint: false },
    { connectorId: "beta", proxyToolName: "ext__beta__b1", readOnlyHint: true },
    { connectorId: "beta", proxyToolName: "ext__beta__b2", readOnlyHint: true },
    { connectorId: "gamma", proxyToolName: "ext__gamma__g1", readOnlyHint: true },
  ];

  // Round-robin cap of 4 across alpha, beta, gamma selects 1 from each first, then alpha's second.
  const fairSelection = McpToolExposure.selectDirectReadOnlyConnectorTools(descriptors, null, 4);
  expect([...fairSelection]).toEqual([
    "ext__alpha__a1",
    "ext__beta__b1",
    "ext__gamma__g1",
    "ext__alpha__a2",
  ]);

  // Allowlist excludes disallowed connectors and write tools.
  const restricted = McpToolExposure.selectDirectReadOnlyConnectorTools(
    descriptors,
    new Set(["alpha", "gamma"]),
    10,
  );
  expect([...restricted]).toEqual([
    "ext__alpha__a1",
    "ext__gamma__g1",
    "ext__alpha__a2",
    "ext__alpha__a3",
  ]);

  const exposure = McpToolExposure.make(
    () => [],
    () => Effect.void,
  );
  expect(
    exposure.isListed("bot-session", "ext__alpha__a1", {
      isBotSession: true,
      directToolNames: fairSelection,
    }),
  ).toBe(true);
  expect(
    exposure.isListed("bot-session", "ext__alpha__delete", {
      isBotSession: true,
      directToolNames: fairSelection,
    }),
  ).toBe(false);
  expect(
    exposure.isListed("bot-session", "ext__alpha__a1", {
      isBotSession: true,
    }),
  ).toBe(false);
});
