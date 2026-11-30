import { describe, expect, it } from "vite-plus/test";

import {
  buildMcpHubProxyToolName,
  extractMcpHubProxyToolName,
  humanizeConnectorLabel,
  matchesMcpHubToolItem,
  mcpHubServerId,
  parseMcpHubServerId,
} from "./mcpHub.ts";

describe("mcpHub helpers", () => {
  it("round-trips hub server ids", () => {
    expect(mcpHubServerId("notion")).toBe("t3-hub:notion");
    expect(parseMcpHubServerId("t3-hub:notion")).toBe("notion");
    expect(parseMcpHubServerId("notion")).toBeUndefined();
    expect(parseMcpHubServerId("t3-hub:")).toBeUndefined();
  });

  it("builds deterministic <=64 char ASCII proxy tool names", () => {
    expect(buildMcpHubProxyToolName("github", "list_issues")).toBe("ext__github__list_issues");

    const sanitized = buildMcpHubProxyToolName("my.connector", "search/pages");
    expect(sanitized.startsWith("ext__my_connector__search_pages_")).toBe(true);
    expect(sanitized.length).toBeLessThanOrEqual(64);
    expect(sanitized).toBe(buildMcpHubProxyToolName("my.connector", "search/pages"));

    const longA = buildMcpHubProxyToolName(
      "enterprise_connector_with_a_very_long_identifier",
      "create_detailed_quarterly_financial_report_with_charts_and_tables_v1",
    );
    const longB = buildMcpHubProxyToolName(
      "enterprise_connector_with_a_very_long_identifier",
      "create_detailed_quarterly_financial_report_with_charts_and_tables_v2",
    );
    expect(longA.length).toBeLessThanOrEqual(64);
    expect(longB.length).toBeLessThanOrEqual(64);
    expect(longA).not.toBe(longB);
  });

  it("extracts and matches hub proxy tool names across all provider formats", () => {
    const proxy = buildMcpHubProxyToolName("notion", "search_pages");
    expect(extractMcpHubProxyToolName(proxy)).toBe(proxy);
    expect(extractMcpHubProxyToolName(`mcp__t3-code__${proxy}`)).toBe(proxy);
    expect(extractMcpHubProxyToolName(`mcp__t3-work__${proxy}`)).toBe(proxy);
    expect(extractMcpHubProxyToolName(`t3-code.${proxy}`)).toBe(proxy);
    expect(extractMcpHubProxyToolName(`t3-code-direct.${proxy}`)).toBe(proxy);
    expect(extractMcpHubProxyToolName(`t3-code-thread123_${proxy}`)).toBe(proxy);
    expect(extractMcpHubProxyToolName("mcp__other__ext__notion__search_pages")).toBeNull();

    expect(matchesMcpHubToolItem(`mcp__t3-code__${proxy}`, "notion", "search_pages")).toBe(true);
    expect(matchesMcpHubToolItem(`mcp__t3-code__${proxy}`, "github", "search_pages")).toBe(false);
  });

  it("humanizes hub server ids for display", () => {
    expect(humanizeConnectorLabel("t3-hub:google-drive")).toBe("Google Drive");
    expect(humanizeConnectorLabel("custom-server")).toBe("custom-server");
  });
});
