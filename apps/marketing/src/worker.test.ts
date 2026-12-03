import { describe, expect, it, vi } from "vite-plus/test";
import { ANDROID_PLAY_STORE_URL, IOS_APP_STORE_URL } from "./lib/site";
import worker, { resolveMobileRedirect } from "./worker";

describe("Cloudflare marketing worker", () => {
  it("routes /mobile requests by User-Agent with Vary header", async () => {
    expect(resolveMobileRedirect("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe(
      IOS_APP_STORE_URL,
    );
    expect(resolveMobileRedirect("Mozilla/5.0 (Linux; Android 15; Pixel 9)")).toBe(
      ANDROID_PLAY_STORE_URL,
    );
    expect(resolveMobileRedirect("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe(
      "/download",
    );

    const assetsFetch = vi.fn(async () => new Response("ok"));
    const iosRes = await worker.fetch(
      new Request("https://anywork.im/mobile", {
        headers: { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" },
      }),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(iosRes.status).toBe(302);
    expect(iosRes.headers.get("location")).toBe(IOS_APP_STORE_URL);
    expect(iosRes.headers.get("vary")).toBe("User-Agent");
    expect(assetsFetch).not.toHaveBeenCalled();

    const desktopRes = await worker.fetch(
      new Request("https://anywork.im/mobile/", {
        headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
      }),
      { ASSETS: { fetch: assetsFetch } },
    );
    expect(desktopRes.status).toBe(302);
    expect(desktopRes.headers.get("location")).toBe("https://anywork.im/download");
  });

  it("delegates non-/mobile requests directly to ASSETS", async () => {
    const assetsFetch = vi.fn(async () => new Response("asset-body", { status: 200 }));
    const request = new Request("https://anywork.im/zh");
    const response = await worker.fetch(request, { ASSETS: { fetch: assetsFetch } });

    expect(assetsFetch).toHaveBeenCalledWith(request);
    expect(await response.text()).toBe("asset-body");
  });
});
