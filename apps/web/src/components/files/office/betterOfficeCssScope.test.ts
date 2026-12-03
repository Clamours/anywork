// @effect-diagnostics nodeBuiltinImport:off -- reads the installed dependency CSS file on disk.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";

import { describe, expect, it } from "vite-plus/test";

import {
  findUnscopedBetterOfficeSelectors,
  isBetterOfficeCssId,
  scopeBetterOfficeCss,
} from "../../../../vite/betterOfficeCssScope";

const require = NodeModule.createRequire(import.meta.url);

describe("betterOfficeCssScope", () => {
  it("matches only stylesheets inside @betteroffice packages", () => {
    expect(
      isBetterOfficeCssId(
        "/repo/node_modules/.pnpm/@betteroffice+docx-react@0.5.1/node_modules/@betteroffice/docx-react/dist/styles.css",
      ),
    ).toBe(true);
    expect(
      isBetterOfficeCssId(
        "C:\\repo\\node_modules\\@betteroffice\\docx-react\\dist\\styles.css?direct&t=123",
      ),
    ).toBe(true);
    expect(
      isBetterOfficeCssId("/repo/apps/web/src/components/files/office/betterOfficeTheme.css"),
    ).toBe(false);
    expect(isBetterOfficeCssId("/repo/node_modules/@betteroffice/docx-react/dist/index.mjs")).toBe(
      false,
    );
  });

  it("scopes bare global selectors, pseudo-elements, roots, and sibling escapes without mutating already-scoped rules", () => {
    const input = [
      `[contenteditable="true"] { caret-color: #000; outline: none; }`,
      `[contenteditable="true"] ::selection, [contenteditable="true"]::selection { background: rgba(26, 115, 232, .3) !important; }`,
      `.docx-editor { display: flex; }`,
      `.oox-root .dark\\:bg-muted:is(.dark *) { background: hsl(var(--muted)); }`,
      `.oox-root + .leak { color: red; }`,
      `:root { --doc-accent: blue; }`,
      `html.dark body { color: white; }`,
      `.oox-root { & .child { color: green; } & + .sibling-leak { color: red; } }`,
      `@media (prefers-reduced-motion: reduce) { .docx-anim { animation: none; } }`,
      `@keyframes spin { from { opacity: 0; } to { opacity: 1; } }`,
    ].join("\n");

    const { code } = scopeBetterOfficeCss(input, "styles.css");

    expect(findUnscopedBetterOfficeSelectors(code, "styles.css")).toEqual([]);
    expect(code).toContain(`[contenteditable="true"]:where(.oox-root, .oox-root *)`);
    expect(code).toContain(`[contenteditable="true"] :where(.oox-root, .oox-root *)::selection`);
    expect(code).toContain(`[contenteditable="true"]:where(.oox-root, .oox-root *)::selection`);
    expect(code).toContain(`.docx-editor:where(.oox-root, .oox-root *)`);
    expect(code).toContain(`.oox-root .dark\\:bg-muted:is(.dark *)`);
    expect(code).toContain(`.oox-root + .leak:where(.oox-root, .oox-root *)`);
    expect(code).toContain(`:where(.oox-root) {\n  --doc-accent:`);
    expect(code).toContain(`html.dark :where(.oox-root)`);
    expect(code).toContain(`& .child`);
    expect(code).toContain(`& + .sibling-leak:where(.oox-root, .oox-root *)`);
    expect(code).toContain(`.docx-anim:where(.oox-root, .oox-root *)`);
    expect(code).toContain(`@keyframes spin`);
  });

  it("eliminates all unscoped selectors from the installed @betteroffice/docx-react stylesheet", () => {
    const stylesPath = require.resolve("@betteroffice/docx-react/styles.css");
    const rawCss = NodeFS.readFileSync(stylesPath, "utf8");

    const rawUnscoped = findUnscopedBetterOfficeSelectors(rawCss, stylesPath);
    expect(rawUnscoped).toContain("[contenteditable=true]");
    expect(rawUnscoped).toContain("[contenteditable=true]::selection");
    expect(rawUnscoped).toContain("[contenteditable=true] ::selection");

    const { code } = scopeBetterOfficeCss(rawCss, stylesPath);
    expect(findUnscopedBetterOfficeSelectors(code, stylesPath)).toEqual([]);
  });
});
