import {
  BUILT_IN_BROWSER_PROFILES,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts";
import { decodeOptions } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import type { MessageResolver } from "~/i18n/messages";

import { browserProfileDisplayName } from "./browserProfileLabel";

const fakeZhResolver = ((message: string) => {
  const decoded = decodeOptions(message);
  const source = typeof decoded?.$_source === "string" ? decoded.$_source : message;
  switch (source) {
    case "Default":
      return "默认";
    case "Incognito":
      return "无痕模式";
    default:
      return source;
  }
}) as MessageResolver;

describe("browserProfileDisplayName", () => {
  it("localizes built-in browser profile names by id", () => {
    const defaultProfile = BUILT_IN_BROWSER_PROFILES.find(
      (profile) => profile.id === DEFAULT_BROWSER_PROFILE_ID,
    )!;
    const incognitoProfile = BUILT_IN_BROWSER_PROFILES.find(
      (profile) => profile.id === INCOGNITO_BROWSER_PROFILE_ID,
    )!;

    expect(browserProfileDisplayName(defaultProfile, fakeZhResolver)).toBe("默认");
    expect(browserProfileDisplayName(incognitoProfile, fakeZhResolver)).toBe("无痕模式");
  });

  it("preserves user-defined profile names without translating them", () => {
    expect(browserProfileDisplayName({ id: "profile-work", name: "Default" }, fakeZhResolver)).toBe(
      "Default",
    );
    expect(browserProfileDisplayName({ id: "profile-work", name: "Work" }, fakeZhResolver)).toBe(
      "Work",
    );
  });
});
