import { useCloudAuth } from "../../cloud/betterAuthClient";

export function useT3ConnectAuthPrompt() {
  const { status, openSignIn, retry } = useCloudAuth();
  const openAuthPrompt = () => {
    if (status === "error") {
      retry();
      return;
    }
    openSignIn({ returnUrl: window.location.href });
  };
  return { openAuthPrompt };
}
