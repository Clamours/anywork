import type { OfficeSystemFontFace } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildHostSystemFontIndex,
  resolveChineseBundledAlias,
  resolveHostSystemFont,
} from "./officeSystemFonts.logic";

function face(
  idChar: string,
  family: string,
  names: readonly string[],
  weight = 400,
  italic = false,
): OfficeSystemFontFace {
  return {
    fontId: idChar.repeat(24),
    family,
    names: [...names],
    weight,
    italic,
    format: "ttf",
  };
}

describe("officeSystemFonts.logic", () => {
  it("resolves exact Chinese localized names and cross-OS equivalents with bold weight selection", () => {
    const zhongsong = face("1", "STZhongsong", ["STZhongsong", "华文中宋"], 400);
    const songtiRegular = face("2", "Songti SC", ["Songti SC", "宋体-简"], 400);
    const songtiBold = face("3", "Songti SC", ["Songti SC", "宋体-简"], 700);
    const kaitiRegular = face("4", "Kaiti SC", ["Kaiti SC", "楷体-简"], 400);
    const fangsong = face("5", "STFangsong", ["STFangsong", "华文仿宋"], 400);
    const pingfangRegular = face("6", "PingFang SC", ["PingFang SC", "苹方-简"], 400);
    const pingfangSemibold = face("7", "PingFang SC", ["PingFang SC", "苹方-简"], 600);
    const index = buildHostSystemFontIndex([
      zhongsong,
      songtiRegular,
      songtiBold,
      kaitiRegular,
      fangsong,
      pingfangRegular,
      pingfangSemibold,
    ]);

    expect(resolveHostSystemFont(index, "华文中宋", true, false)).toBe(zhongsong);
    expect(resolveHostSystemFont(index, "宋体", false, false)).toBe(songtiRegular);
    expect(resolveHostSystemFont(index, "宋体", true, false)).toBe(songtiBold);
    expect(resolveHostSystemFont(index, "楷体_GB2312", false, false)).toBe(kaitiRegular);
    expect(resolveHostSystemFont(index, "仿宋_GB2312", false, false)).toBe(fangsong);
    expect(resolveHostSystemFont(index, "微软雅黑", true, false)).toBe(pingfangSemibold);
  });

  it("does not override bundled 4-style Latin faces when host lacks the requested bold/italic style", () => {
    const timesRegularOnly = face("a", "Times New Roman", ["Times New Roman"], 400, false);
    const index = buildHostSystemFontIndex([timesRegularOnly]);

    expect(resolveHostSystemFont(index, "Times New Roman", false, false)).toBe(timesRegularOnly);
    expect(resolveHostSystemFont(index, "Times New Roman", true, false)).toBeUndefined();
    expect(resolveHostSystemFont(index, "Times New Roman", false, true)).toBeUndefined();
  });

  it("maps unbundled Chinese serif/Kai/FangSong/sans names to the proper bundled CJK family", () => {
    expect(resolveChineseBundledAlias("华文中宋")).toBe("SimSun");
    expect(resolveChineseBundledAlias("楷体_GB2312")).toBe("SimSun");
    expect(resolveChineseBundledAlias("仿宋_GB2312")).toBe("SimSun");
    expect(resolveChineseBundledAlias("方正小标宋简体")).toBe("SimSun");
    expect(resolveChineseBundledAlias("STZhongsong")).toBe("SimSun");
    expect(resolveChineseBundledAlias("PingFang SC")).toBe("Microsoft YaHei");
    expect(resolveChineseBundledAlias("华文细黑")).toBe("Microsoft YaHei");
    expect(resolveChineseBundledAlias("Calibri")).toBeUndefined();
  });
});
