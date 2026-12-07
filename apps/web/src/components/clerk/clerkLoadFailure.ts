import { useCloudAuth } from "../../cloud/betterAuthClient";

export function useClerkLoadFailed(): boolean {
  return useCloudAuth().status === "error";
}

export function retryClerkLoad(): void {
  window.location.reload();
}
