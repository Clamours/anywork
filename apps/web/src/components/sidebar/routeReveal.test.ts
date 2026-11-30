import { describe, expect, it } from "vite-plus/test";

import {
  completeSidebarRouteReveal,
  resolveSidebarRouteReveal,
  resolveSidebarRouteRevealKey,
  type SidebarRouteReveal,
} from "./routeReveal";

const EMPTY_SET = new Set<string>();

function newReveal(): SidebarRouteReveal {
  return { observedKey: null, pendingKey: null };
}

describe("sidebar project route reveal", () => {
  it("expands and reveals the project once when entering a project page, without fighting manual collapse", () => {
    const reveal = newReveal();

    // Entering /projects/lab2-uber triggers reveal + one-shot expand.
    const routeKey = resolveSidebarRouteRevealKey({
      routeRowThreadKey: null,
      routeProjectRowKey: "folder:lab2-uber",
      pathname: "/projects/lab2-uber",
    });
    expect(routeKey).toBe("folder:lab2-uber");

    const enter = resolveSidebarRouteReveal({
      reveal,
      routeKey,
      routeKeyInPlace: false,
      isSearching: false,
      scopedProjectKeys: null,
      delegatedUnderParent: EMPTY_SET,
      findThread: () => undefined,
      activeProjectRowKey: "folder:lab2-uber",
      activeProjectGroupKey: "lab2-uber",
      scopedProjectGroupKeys: null,
    });
    expect(enter).toEqual({
      pendingKey: "folder:lab2-uber",
      widensScope: false,
      expandsProject: true,
    });

    // After the active row ref completes the reveal, staying on the same project does not force-expand.
    completeSidebarRouteReveal(reveal);
    const steady = resolveSidebarRouteReveal({
      reveal,
      routeKey,
      routeKeyInPlace: false,
      isSearching: false,
      scopedProjectKeys: null,
      delegatedUnderParent: EMPTY_SET,
      findThread: () => undefined,
      activeProjectRowKey: "folder:lab2-uber",
      activeProjectGroupKey: "lab2-uber",
      scopedProjectGroupKeys: null,
    });
    expect(steady).toEqual({
      pendingKey: null,
      widensScope: false,
      expandsProject: false,
    });

    // Visiting Settings (null routeKey) and returning does not re-trigger auto-expand.
    const settingsKey = resolveSidebarRouteRevealKey({
      routeRowThreadKey: null,
      routeProjectRowKey: null,
      pathname: "/settings/general",
    });
    expect(settingsKey).toBeNull();
    resolveSidebarRouteReveal({
      reveal,
      routeKey: settingsKey,
      routeKeyInPlace: false,
      isSearching: false,
      scopedProjectKeys: null,
      delegatedUnderParent: EMPTY_SET,
      findThread: () => undefined,
    });
    const backFromSettings = resolveSidebarRouteReveal({
      reveal,
      routeKey,
      routeKeyInPlace: false,
      isSearching: false,
      scopedProjectKeys: null,
      delegatedUnderParent: EMPTY_SET,
      findThread: () => undefined,
      activeProjectRowKey: "folder:lab2-uber",
      activeProjectGroupKey: "lab2-uber",
      scopedProjectGroupKeys: null,
    });
    expect(backFromSettings.expandsProject).toBe(false);

    // Navigating to a top-level Work page (/spaces) and back into the same project re-triggers reveal + expand.
    const spacesKey = resolveSidebarRouteRevealKey({
      routeRowThreadKey: null,
      routeProjectRowKey: null,
      pathname: "/spaces",
    });
    expect(spacesKey).toBe("work:/spaces");
    resolveSidebarRouteReveal({
      reveal,
      routeKey: spacesKey,
      routeKeyInPlace: false,
      isSearching: false,
      scopedProjectKeys: null,
      delegatedUnderParent: EMPTY_SET,
      findThread: () => undefined,
    });
    const backFromSpaces = resolveSidebarRouteReveal({
      reveal,
      routeKey,
      routeKeyInPlace: false,
      isSearching: false,
      scopedProjectKeys: null,
      delegatedUnderParent: EMPTY_SET,
      findThread: () => undefined,
      activeProjectRowKey: "folder:lab2-uber",
      activeProjectGroupKey: "lab2-uber",
      scopedProjectGroupKeys: null,
    });
    expect(backFromSpaces).toEqual({
      pendingKey: "folder:lab2-uber",
      widensScope: false,
      expandsProject: true,
    });
  });

  it("widens the sidebar project filter when navigating to a project outside the chosen scope", () => {
    const reveal = newReveal();
    const result = resolveSidebarRouteReveal({
      reveal,
      routeKey: "folder:test2",
      routeKeyInPlace: false,
      isSearching: false,
      scopedProjectKeys: new Set(["local:project-server"]),
      delegatedUnderParent: EMPTY_SET,
      findThread: () => undefined,
      activeProjectRowKey: "folder:test2",
      activeProjectGroupKey: "test2",
      scopedProjectGroupKeys: new Set(["server"]),
    });
    expect(result).toEqual({
      pendingKey: "folder:test2",
      widensScope: true,
      expandsProject: true,
    });
  });
});
