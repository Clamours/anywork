import {
  BearerConnectionTarget,
  RelayConnectionTarget,
  SshConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { folderDropTarget } from "./folderDrop";

const environmentId = EnvironmentId.make("saved-local");
const base = { environmentId, label: "server" };
const savedServer = (httpBaseUrl: string, connectionId = "saved-1") => ({
  target: new BearerConnectionTarget({ ...base, connectionId }),
  httpBaseUrl,
});
const baseInput = {
  environmentId,
  primaryEnvironmentId: null,
  isDesktopRenderer: true,
  primaryRunsInWsl: false,
};

describe("folderDropTarget", () => {
  it.each([
    [
      "the bundled primary",
      {
        ...baseInput,
        primaryEnvironmentId: environmentId,
        connection: null,
      },
      "local",
    ],
    [
      "the bundled primary running in WSL",
      {
        ...baseInput,
        primaryEnvironmentId: environmentId,
        primaryRunsInWsl: true,
        connection: null,
      },
      { wslBackendId: "primary" },
    ],
    [
      "a saved loopback server on desktop",
      { ...baseInput, connection: savedServer("http://127.0.0.1:3773") },
      "local",
    ],
    [
      "a saved LAN server",
      { ...baseInput, connection: savedServer("http://192.168.1.20:3773") },
      "remote",
    ],
    [
      "a saved loopback server in a browser",
      { ...baseInput, isDesktopRenderer: false, connection: savedServer("http://localhost:3773") },
      "remote",
    ],
    [
      "a desktop WSL backend",
      { ...baseInput, connection: savedServer("http://127.0.0.1:3774", "local:wsl:Ubuntu") },
      { wslBackendId: "wsl:Ubuntu" },
    ],
    [
      "an SSH forward on loopback",
      {
        ...baseInput,
        connection: {
          target: new SshConnectionTarget({ ...base, connectionId: "ssh-1" }),
          httpBaseUrl: "http://127.0.0.1:41000",
        },
      },
      "remote",
    ],
    [
      "a relay connection",
      {
        ...baseInput,
        connection: {
          target: new RelayConnectionTarget(base),
          httpBaseUrl: "https://relay.anywork.im",
        },
      },
      "remote",
    ],
    ["an unprepared connection", { ...baseInput, connection: null }, "remote"],
  ] as const)("targets %s", (_name, input, expected) => {
    expect(folderDropTarget(input)).toEqual(expected);
  });
});
