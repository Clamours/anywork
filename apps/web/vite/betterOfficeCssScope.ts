import { transform, type Selector, type SelectorComponent } from "lightningcss";
import type { Plugin } from "vite-plus";

const BETTER_OFFICE_SCOPE_CLASS = "oox-root";
const BETTER_OFFICE_CSS_ID_RE = /\/node_modules\/@betteroffice\/[^/]+\/.*\.css$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

type CombinatorComponent = Extract<SelectorComponent, { type: "combinator" }>;

interface CompoundSegment {
  readonly components: ReadonlyArray<SelectorComponent>;
  readonly combinatorAfter: CombinatorComponent | null;
}

// :where() contributes zero specificity so scoped selectors preserve the upstream cascade.
const SCOPE_WHERE_SELF: SelectorComponent = {
  type: "pseudo-class",
  kind: "where",
  selectors: [[{ type: "class", name: BETTER_OFFICE_SCOPE_CLASS }]],
};

const SCOPE_WHERE_SELF_OR_DESCENDANT: SelectorComponent = {
  type: "pseudo-class",
  kind: "where",
  selectors: [
    [{ type: "class", name: BETTER_OFFICE_SCOPE_CLASS }],
    [
      { type: "class", name: BETTER_OFFICE_SCOPE_CLASS },
      { type: "combinator", value: "descendant" },
      { type: "universal" },
    ],
  ],
};

function stripModuleIdQuery(id: string): string {
  return id.split(/[?#]/, 1)[0] ?? id;
}

export function isBetterOfficeCssId(id: string): boolean {
  return BETTER_OFFICE_CSS_ID_RE.test(stripModuleIdQuery(id).replaceAll("\\", "/"));
}

function splitCompoundSegments(selector: Selector): ReadonlyArray<CompoundSegment> {
  const segments: CompoundSegment[] = [];
  let current: SelectorComponent[] = [];
  for (const component of selector) {
    if (component.type === "combinator" && component.value !== "pseudo-element") {
      segments.push({ components: current, combinatorAfter: component });
      current = [];
    } else {
      current.push(component);
    }
  }
  segments.push({ components: current, combinatorAfter: null });
  return segments;
}

function hasScopeAnchor(components: ReadonlyArray<SelectorComponent>): boolean {
  for (const component of components) {
    if (component.type === "pseudo-element") break;
    // Nested rules inherit their parent rule's already-scoped selector via `&`.
    if (component.type === "nesting") return true;
    if (component.type === "class" && component.name === BETTER_OFFICE_SCOPE_CLASS) return true;
    if (
      component.type === "pseudo-class" &&
      (component.kind === "is" || component.kind === "where")
    ) {
      if (
        component.selectors.length > 0 &&
        component.selectors.every(isBetterOfficeSelectorScoped)
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Returns true only when the selector's subject element is guaranteed to be
 * `.oox-root` itself or a descendant of `.oox-root`.
 */
function isBetterOfficeSelectorScoped(selector: Selector): boolean {
  const segments = splitCompoundSegments(selector);
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment && hasScopeAnchor(segment.components)) return true;
    if (index > 0) {
      const combinator = segments[index - 1]?.combinatorAfter?.value;
      if (combinator !== "descendant" && combinator !== "child") return false;
    }
  }
  return false;
}

function isDocumentRootComponent(component: SelectorComponent): boolean {
  if (component.type === "pseudo-class" && component.kind === "root") return true;
  if (component.type === "type") {
    const tag = component.name.toLowerCase();
    return tag === "html" || tag === "body";
  }
  return false;
}

function scopeSelector(selector: Selector): Selector | undefined {
  if (isBetterOfficeSelectorScoped(selector)) return undefined;
  const segments = splitCompoundSegments(selector);
  const subject = segments.at(-1);
  if (!subject) return undefined;

  const rootIndex = subject.components.findIndex(isDocumentRootComponent);
  let scopedSubject: ReadonlyArray<SelectorComponent>;
  if (rootIndex !== -1) {
    scopedSubject = subject.components.map((component, index) =>
      index === rootIndex ? SCOPE_WHERE_SELF : component,
    );
  } else {
    const pseudoIndex = subject.components.findIndex(
      (component) =>
        component.type === "pseudo-element" ||
        (component.type === "combinator" && component.value === "pseudo-element"),
    );
    scopedSubject =
      pseudoIndex === -1
        ? [...subject.components, SCOPE_WHERE_SELF_OR_DESCENDANT]
        : [
            ...subject.components.slice(0, pseudoIndex),
            SCOPE_WHERE_SELF_OR_DESCENDANT,
            ...subject.components.slice(pseudoIndex),
          ];
  }

  const rebuilt: SelectorComponent[] = [];
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment) continue;
    rebuilt.push(...(index === segments.length - 1 ? scopedSubject : segment.components));
    if (segment.combinatorAfter) rebuilt.push(segment.combinatorAfter);
  }
  return rebuilt;
}

function formatSelector(selector: Selector): string {
  const printed = transform({
    filename: "selector.css",
    code: textEncoder.encode("*{a:0}"),
    minify: true,
    visitor: {
      Selector: () => selector,
    },
  });
  return textDecoder
    .decode(printed.code)
    .replace(/\{a:0\}$/, "")
    .trim();
}

export function findUnscopedBetterOfficeSelectors(
  css: string,
  filename: string,
): ReadonlyArray<string> {
  const unscoped: string[] = [];
  transform({
    filename,
    code: textEncoder.encode(css),
    minify: false,
    visitor: {
      Selector(selector) {
        if (!isBetterOfficeSelectorScoped(selector)) {
          unscoped.push(formatSelector(selector));
        }
      },
    },
  });
  return unscoped;
}

export function scopeBetterOfficeCss(
  css: string,
  filename: string,
  options?: { readonly sourceMap?: boolean },
): { readonly code: string; readonly map?: string } {
  const result = transform({
    filename,
    code: textEncoder.encode(css),
    minify: false,
    ...(options?.sourceMap ? { sourceMap: true } : {}),
    visitor: {
      Selector: scopeSelector,
    },
  });
  const code = textDecoder.decode(result.code);
  return result.map ? { code, map: textDecoder.decode(result.map) } : { code };
}

/**
 * Contains all `@betteroffice/*` stylesheets inside `.oox-root` (which wraps both
 * the editor root and its portaled popovers) so upstream global selectors like
 * `[contenteditable=true]` cannot leak into host editors.
 */
export function betterOfficeCssScopePlugin(): Plugin {
  let generateSourceMap = false;
  return {
    name: "t3code:betteroffice-css-scope",
    enforce: "pre",
    configResolved(config) {
      generateSourceMap = Boolean(config.css.devSourcemap || config.build.sourcemap);
    },
    transform(code, id) {
      if (!isBetterOfficeCssId(id)) return null;
      return scopeBetterOfficeCss(code, stripModuleIdQuery(id), {
        sourceMap: generateSourceMap,
      });
    },
  };
}
