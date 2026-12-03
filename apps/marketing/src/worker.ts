import { ANDROID_PLAY_STORE_URL, IOS_APP_STORE_URL } from "./lib/site";

interface AssetsFetcher {
  fetch(input: Request | URL | string): Promise<Response>;
}

interface WorkerEnv {
  readonly ASSETS: AssetsFetcher;
}

export function resolveMobileRedirect(userAgent: string): string {
  if (/(iPhone|iPad|iPod)/i.test(userAgent)) return IOS_APP_STORE_URL;
  if (/Android/i.test(userAgent)) return ANDROID_PLAY_STORE_URL;
  return "/download";
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mobile" || url.pathname === "/mobile/") {
      const destination = resolveMobileRedirect(request.headers.get("user-agent") ?? "");
      const location = destination.startsWith("/")
        ? new URL(destination, url.origin).href
        : destination;
      return new Response(null, {
        status: 302,
        headers: {
          Location: location,
          Vary: "User-Agent",
          "Cache-Control": "no-store",
        },
      });
    }
    return env.ASSETS.fetch(request);
  },
};
