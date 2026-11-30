import { describe, expect, it } from "vite-plus/test";

import {
  OFFICE_ADDIN_ID,
  buildOfficeAddinManifestXml,
  normalizeOfficeAddinBaseUrl,
} from "./officeAddinManifest.ts";

describe("officeAddinManifest", () => {
  it("normalizes https URLs and rejects insecure non-loopback origins", () => {
    expect(normalizeOfficeAddinBaseUrl("https://office.anywork.im/addin/")).toBe(
      "https://office.anywork.im/addin",
    );
    expect(() => normalizeOfficeAddinBaseUrl("http://example.com")).toThrow(/https:\/\//);
    expect(() => normalizeOfficeAddinBaseUrl("http://127.0.0.1:3775")).toThrow(/https:\/\//);
    expect(
      normalizeOfficeAddinBaseUrl("http://127.0.0.1:3775/", { allowInsecureLoopback: true }),
    ).toBe("http://127.0.0.1:3775");
  });

  it("renders a unified XML manifest covering Workbook, Document, and Presentation with XML escaping", () => {
    const xml = buildOfficeAddinManifestXml({
      baseUrl: "https://127.0.0.1:3775/",
      displayName: 'T3 & "Work"',
    });
    expect(xml).toContain(`<Id>${OFFICE_ADDIN_ID}</Id>`);
    expect(xml).toContain('<Host Name="Workbook" />');
    expect(xml).toContain('<Host Name="Document" />');
    expect(xml).toContain('<Host Name="Presentation" />');
    expect(xml).toContain('DefaultValue="https://127.0.0.1:3775/?host=excel"');
    expect(xml).toContain('DefaultValue="https://127.0.0.1:3775/?host=word"');
    expect(xml).toContain('DefaultValue="https://127.0.0.1:3775/?host=powerpoint"');
    expect(xml).toContain("T3 &amp; &quot;Work&quot;");
  });
});
