import { makeSourceControlDefinitionRegistry } from "@t3tools/source-control-core/shared/definition";

export function canonicalizeGitCafePullRequestUrl(url: string | URL): string {
  return typeof url === "string" ? url : url.toString();
}

export const builtInSourceControlDefinitions = makeSourceControlDefinitionRegistry([], {
  claimChangeRequestUrlsFirst: [],
  recognizeRemotesIn: [],
});
