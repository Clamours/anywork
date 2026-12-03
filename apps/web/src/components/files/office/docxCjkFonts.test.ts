// @effect-diagnostics nodeBuiltinImport:off -- reads bundled font assets from installed packages in unit test.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { parseDocx } from "@betteroffice/docx";
import {
  applyFrameDelta,
  decodeFrameDelta,
  drawGlyphRunPrimitive,
  type GlyphCache,
  type GlyphRunPrimitive,
} from "@betteroffice/docx/layout/render";
import { createYrsSession } from "@betteroffice/docx/yrs";
import JSZip from "jszip";
import { describe, expect, it, vi } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);

function loadBundledFont(pkgName: string, fileName: string): Uint8Array {
  const pkgDir = NodePath.dirname(require.resolve(`${pkgName}/package.json`));
  return new Uint8Array(NodeFS.readFileSync(NodePath.join(pkgDir, "assets", fileName)));
}

async function buildMixedCjkDocx(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  <Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
</Relationships>`,
  );
  zip.file(
    "word/theme/theme1.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">
  <a:themeElements>
    <a:clrScheme name="Office"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont><a:latin typeface="Calibri Light"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Jpan" typeface="Yu Gothic"/><a:font script="Hans" typeface="等线 Light"/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/><a:font script="Jpan" typeface="Yu Mincho"/><a:font script="Hans" typeface="宋体"/></a:minorFont>
    </a:fontScheme>
  </a:themeElements>
</a:theme>`,
  );
  zip.file(
    "word/settings.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>`,
  );
  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:asciiTheme="minorHAnsi" w:eastAsiaTheme="minorEastAsia" w:hAnsiTheme="minorHAnsi" w:cstheme="minorBidi"/>
        <w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:sz w:val="21"/></w:rPr>
  </w:style>
</w:styles>`,
  );
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:jc w:val="center"/></w:pPr>
      <w:r>
        <w:rPr>
          <w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="华文中宋"/>
          <w:b/>
          <w:sz w:val="32"/>
        </w:rPr>
        <w:t>复旦大学2024开题报告</w:t>
      </w:r>
    </w:p>
    <w:p>
      <w:r>
        <w:t>主题宋体正文ABC</w:t>
      </w:r>
    </w:p>
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}

describe("@betteroffice/docx CJK script-slot & syntheticBold fixes", () => {
  it("routes eastAsia font slots, resolves theme Hans from docDefaults, flags syntheticBold, and reports slot font in selectionContext", async () => {
    const docxBytes = await buildMixedCjkDocx();

    const parsed = await parseDocx(docxBytes);
    expect(parsed.package.styles?.docDefaults?.rPr?.fontFamily).toMatchObject({
      ascii: "Calibri",
      hAnsi: "Calibri",
      eastAsia: "宋体",
    });
    expect(parsed.package.styles?.docDefaults?.rPr?.fontFamily?.cs).toBeUndefined();

    const session = await createYrsSession();
    try {
      session.openDocx(docxBytes, true);
      const layoutInput = {
        bodyStory: "body",
        renderEnv: {},
        measurement: {
          fontChains: {} as Record<string, number[]>,
          defaults: { fontSize: 11, fontFamily: "Calibri" },
          compat: { noLeading: false, doNotExpandShiftReturn: false },
          authoritativeShaping: true,
        },
        options: {
          pageWidth: 794,
          pageHeight: 1123,
          margins: { top: 96, right: 96, bottom: 96, left: 96 },
        },
      };

      const requirements = JSON.parse(
        session.layoutFontRequirementsJson(JSON.stringify(layoutInput)),
      ) as Array<{ key: string; family: string }>;
      expect(requirements.length).toBeGreaterThan(0);
      expect(requirements.some((req) => req.family === "")).toBe(false);
      expect(requirements.some((req) => req.key === "华文中宋|1|0")).toBe(true);
      expect(requirements.some((req) => req.key === "宋体|0|0")).toBe(true);

      const tnrReg = session.registerFont(
        loadBundledFont("@betteroffice/fonts", "LiberationSerif-Regular.ttf"),
      );
      const tnrBold = session.registerFont(
        loadBundledFont("@betteroffice/fonts", "LiberationSerif-Bold.ttf"),
      );
      const calibriReg = session.registerFont(
        loadBundledFont("@betteroffice/fonts", "Carlito-Regular.ttf"),
      );
      const zhongsongReg = session.registerFont(
        loadBundledFont("@betteroffice/fonts-cjk", "NotoSerifSC-Regular.otf"),
      );
      const songReg = session.registerFont(
        loadBundledFont("@betteroffice/fonts-cjk", "NotoSerifSC-Regular.otf"),
      );
      const sansFallback = session.registerFont(
        loadBundledFont("@betteroffice/fonts-cjk", "NotoSansSC-Regular.otf"),
      );

      const chains: Record<string, number[]> = {
        "times new roman|0|0": [tnrReg, sansFallback],
        "times new roman|1|0": [tnrBold, sansFallback],
        "华文中宋|0|0": [zhongsongReg, sansFallback],
        "华文中宋|1|0": [zhongsongReg, sansFallback],
        "calibri|0|0": [calibriReg, sansFallback],
        "宋体|0|0": [songReg, sansFallback],
      };

      layoutInput.measurement.fontChains = chains;
      session.layoutDocumentWithRegionsRetainedJson(JSON.stringify(layoutInput));
      const frame = applyFrameDelta(
        null,
        decodeFrameDelta(
          session.buildDisplayListFrame(JSON.stringify({ fontChains: chains, options: {} }), 0),
        ),
      );

      const glyphRuns = frame.pages.flatMap((entry) =>
        entry.page.primitives.filter(
          (primitive): primitive is GlyphRunPrimitive => primitive.kind === "glyphRun",
        ),
      );
      const p0Runs = glyphRuns.filter((run) => run.blockKey === "body:p0");
      const p1Runs = glyphRuns.filter((run) => run.blockKey === "body:p1");

      for (const ch of ["复", "旦", "大", "学", "开", "题", "报", "告"]) {
        const run = p0Runs.find((entry) => entry.text.includes(ch));
        expect(run?.fontId).toBe(zhongsongReg);
        expect(run?.syntheticBold).toBe(true);
      }
      for (const ch of ["2", "0", "4"]) {
        const run = p0Runs.find((entry) => entry.text.includes(ch));
        expect(run?.fontId).toBe(tnrBold);
        expect(Boolean(run?.syntheticBold)).toBe(false);
      }
      for (const ch of ["主", "题", "宋", "体", "正", "文"]) {
        const run = p1Runs.find((entry) => entry.text.includes(ch));
        expect(run?.fontId).toBe(songReg);
        expect(Boolean(run?.syntheticBold)).toBe(false);
      }
      for (const ch of ["A", "B", "C"]) {
        const run = p1Runs.find((entry) => entry.text.includes(ch));
        expect(run?.fontId).toBe(calibriReg);
        expect(Boolean(run?.syntheticBold)).toBe(false);
      }

      const bodyParaIds = session
        .paragraphIdentities()
        .paragraphs.flatMap((entry) =>
          entry.session?.story === "body" ? [entry.session.paraId] : [],
        );
      const [p0, p1] = bodyParaIds;
      expect(p0).toBeDefined();
      expect(p1).toBeDefined();

      expect(
        session.selectionContext({
          story: "body",
          start: { paraId: p0!, offset: 1 },
          end: { paraId: p0!, offset: 1 },
        }).fontFamily,
      ).toBe("华文中宋");
      expect(
        session.selectionContext({
          story: "body",
          start: { paraId: p0!, offset: 5 },
          end: { paraId: p0!, offset: 5 },
        }).fontFamily,
      ).toBe("Times New Roman");
      expect(
        session.selectionContext({
          story: "body",
          start: { paraId: p0!, offset: 0 },
          end: { paraId: p0!, offset: 8 },
        }).fontFamily,
      ).toBeNull();
      expect(
        session.selectionContext({
          story: "body",
          start: { paraId: p1!, offset: 1 },
          end: { paraId: p1!, offset: 1 },
        }).fontFamily,
      ).toBe("宋体");
    } finally {
      session.destroy();
    }
  });

  it("strokes glyph paths with rounded joins only when syntheticBold is set", () => {
    const fakePath = {} as Path2D;
    const glyphCache = {
      get: vi.fn(() => ({ path: fakePath, upem: 1000 })),
    } as unknown as GlyphCache;

    const runDraw = (syntheticBold?: boolean) => {
      const fill = vi.fn();
      const stroke = vi.fn();
      const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        fill,
        stroke,
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 0,
        lineJoin: "miter",
      } as unknown as CanvasRenderingContext2D;

      const primitive: GlyphRunPrimitive = {
        kind: "glyphRun",
        fontId: 0,
        size: 21.333,
        color: "#000000",
        text: "复",
        glyphs: [{ id: 1, x: 10, y: 20, cluster: 0, advance: 21.333 }],
        ...(syntheticBold ? { syntheticBold: true } : {}),
      };
      drawGlyphRunPrimitive(ctx, primitive, { glyphCache });
      return { ctx, fill, stroke };
    };

    const regular = runDraw(false);
    expect(regular.fill).toHaveBeenCalledTimes(1);
    expect(regular.stroke).not.toHaveBeenCalled();

    const bold = runDraw(true);
    expect(bold.fill).toHaveBeenCalledTimes(1);
    expect(bold.stroke).toHaveBeenCalledTimes(1);
    expect(bold.ctx.lineJoin).toBe("round");
    expect(bold.ctx.lineWidth).toBeGreaterThan(0);
  });
});
