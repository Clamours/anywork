import { describe, expect, it } from "@effect/vitest";
import {
  mcpToolPresentation,
  unwrapT3McpToolCall,
  unwrapT3ToolCallProxyInput,
} from "./mcpToolPresentation.ts";

describe("mcpToolPresentation", () => {
  it.each([
    "javascript:alert(1)",
    "file:///tmp/logo.png",
    "not a URL",
    "https://example.com/" + "x".repeat(4096),
  ])("ignores an invalid logo %s", (iconUrl) => {
    expect(
      mcpToolPresentation({
        serverName: "weather",
        toolName: "get_weather",
        iconUrl,
        title: "x".repeat(161),
      }),
    ).toEqual({
      title: "get weather",
      toolSource: { key: "mcp:weather", name: "weather", kind: "integration" },
    });
  });

  it("unwraps AnyWork deferred-proxy tool_call payloads across provider naming schemes", () => {
    for (const name of [
      "mcp__t3-code__tool_call",
      "t3-code.tool_call",
      "t3-code_tool_call",
      "t3-code::tool_call",
      "t3-code-thread_abc_tool_call",
    ]) {
      expect(
        unwrapT3McpToolCall(name, { name: "html_render", arguments: { title: "Chart" } }),
      ).toEqual({ tool: "html_render", input: { title: "Chart" } });
    }
    expect(
      unwrapT3ToolCallProxyInput({
        arguments: { name: "ext__notion__search", arguments: { query: "roadmap" } },
      }),
    ).toEqual({ tool: "ext__notion__search", input: { query: "roadmap" } });
    expect(unwrapT3McpToolCall("mcp__github__tool_call", { name: "html_render" })).toBeUndefined();
    expect(unwrapT3ToolCallProxyInput({ name: "tool_call" })).toBeUndefined();
    expect(unwrapT3ToolCallProxyInput({ name: "tool_search" })).toBeUndefined();
  });
});
