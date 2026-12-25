import type { RelayGatewayCapabilities } from "@t3tools/contracts/relay";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

export const SidecarReadyEvent = Schema.Struct({
  event: Schema.Literal("ready"),
  mode: Schema.Literal("host"),
  endpointId: Schema.String,
  relayUrl: Schema.NullOr(Schema.String),
  directAddrs: Schema.Array(Schema.String),
  adminAddr: Schema.String,
});
export type SidecarReadyEvent = typeof SidecarReadyEvent.Type;

export const decodeSidecarReady = Schema.decodeUnknownOption(
  Schema.fromJsonString(SidecarReadyEvent),
);

export const SidecarHealthResponse = Schema.Struct({
  endpointId: Schema.String,
  relayUrl: Schema.NullOr(Schema.String),
  directAddrs: Schema.Array(Schema.String),
  activeConnections: Schema.optional(Schema.Number),
  activeStreams: Schema.optional(Schema.Number),
  devicePeerCount: Schema.optional(Schema.Number),
  gatewayPeerCount: Schema.optional(Schema.Number),
  gatewayEnabled: Schema.optional(Schema.Boolean),
});
export type SidecarHealthResponse = typeof SidecarHealthResponse.Type;

const SidecarStderrLogLine = Schema.Struct({
  level: Schema.optional(Schema.String),
});
const decodeSidecarStderrLogLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(SidecarStderrLogLine),
);

export interface IrohTunnelRuntimeInfo {
  readonly pid: number;
  readonly endpointId: string;
  readonly relayUrl: string | null;
  readonly directAddrs: ReadonlyArray<string>;
  readonly adminAddr: string;
  readonly deviceProxyAddr: string;
  readonly gatewayProxyAddr: string;
}

export interface IrohPolicySyncInput {
  readonly devicePeers: ReadonlyArray<string>;
  readonly gatewayPeers: ReadonlyArray<string>;
  readonly capabilities: RelayGatewayCapabilities;
}

export class IrohSidecarAdminError extends Schema.TaggedError<IrohSidecarAdminError>()(
  "IrohSidecarAdminError",
  {
    operation: Schema.Literals(["health", "update-policy", "network-change", "shutdown"]),
    status: Schema.optional(Schema.Number),
    timedOut: Schema.optional(Schema.Boolean),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    if (this.timedOut) {
      return `Iroh sidecar admin ${this.operation} request timed out.`;
    }
    if (this.status !== undefined) {
      return `Iroh sidecar admin ${this.operation} request failed with status ${this.status}.`;
    }
    return `Iroh sidecar admin ${this.operation} request failed.`;
  }
}

const LOOPBACK_IPV4_ADMIN_ADDR = /^127\.0\.0\.1:(\d{1,5})$/u;
const LOOPBACK_IPV6_ADMIN_ADDR = /^\[::1\]:(\d{1,5})$/u;

export function isLoopbackAdminAddr(addr: string): boolean {
  const match = LOOPBACK_IPV4_ADMIN_ADDR.exec(addr) ?? LOOPBACK_IPV6_ADMIN_ADDR.exec(addr);
  if (!match?.[1]) return false;
  const port = Number.parseInt(match[1], 10);
  return Number.isInteger(port) && port >= 1 && port <= 65_535;
}

export function buildIrohHostArgs(input: {
  readonly keyFilePath: string;
  readonly deviceProxyAddr: string;
  readonly gatewayProxyAddr: string;
  readonly relayUrls: ReadonlyArray<string>;
  readonly initialDevicePeers?: ReadonlyArray<string>;
  readonly initialGatewayPeers?: ReadonlyArray<string>;
  readonly gatewayEnabled: boolean;
}): ReadonlyArray<string> {
  const args: Array<string> = [
    "host",
    "--key-file",
    input.keyFilePath,
    "--device-target",
    input.deviceProxyAddr,
    "--gateway-target",
    input.gatewayProxyAddr,
    "--admin-addr",
    "127.0.0.1:0",
  ];
  for (const url of input.relayUrls) {
    const trimmed = url.trim();
    if (trimmed) args.push("--relay-url", trimmed);
  }
  for (const peer of input.initialDevicePeers ?? []) {
    const trimmed = peer.trim();
    if (trimmed) args.push("--allow-device", trimmed);
  }
  for (const peer of input.initialGatewayPeers ?? []) {
    const trimmed = peer.trim();
    if (trimmed) args.push("--allow-gateway", trimmed);
  }
  if (input.gatewayEnabled) {
    args.push("--gateway-enabled");
  }
  return args;
}

export function classifyIrohSidecarStderrLine(line: string): "warning" | "info" | "debug" {
  const parsed = decodeSidecarStderrLogLine(line);
  const level = Option.isSome(parsed) ? parsed.value.level?.trim().toUpperCase() : undefined;
  if (level === "ERROR" || level === "WARN") return "warning";
  if (level === "INFO") return "info";
  if (level === "DEBUG" || level === "TRACE") return "debug";
  if (/\b(?:ERROR|WARN|PANIC|FATAL)\b/u.test(line)) return "warning";
  return "debug";
}

export function redactIrohSidecarOutput(
  line: string,
  secrets: ReadonlyArray<string | null | undefined>,
): string {
  let redacted = line;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      redacted = redacted.replaceAll(secret, "<redacted>");
    }
  }
  return redacted;
}

export function isIrohHealthReady(health: SidecarHealthResponse): boolean {
  return health.relayUrl !== null || health.directAddrs.length > 0;
}

const runAdminRequest = <A>(input: {
  readonly httpClient: HttpClient.HttpClient;
  readonly operation: IrohSidecarAdminError["operation"];
  readonly request: HttpClientRequest.HttpClientRequest;
  readonly token: string;
  readonly timeout: Duration.Duration;
  readonly handleResponse: (
    response: HttpClientResponse.HttpClientResponse,
  ) => Effect.Effect<A, IrohSidecarAdminError>;
}): Effect.Effect<A, IrohSidecarAdminError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const scopedClient = HttpClient.withScope(input.httpClient);
      const authorized = HttpClientRequest.bearerToken(input.request, input.token);
      const response = yield* scopedClient.execute(authorized).pipe(
        Effect.withTracerEnabled(false),
        Effect.mapError(
          (cause) => new IrohSidecarAdminError({ operation: input.operation, cause }),
        ),
      );
      if (response.status < 200 || response.status >= 300) {
        yield* response.text.pipe(Effect.ignore);
        return yield* new IrohSidecarAdminError({
          operation: input.operation,
          status: response.status,
        });
      }
      return yield* input.handleResponse(response);
    }),
  ).pipe(
    Effect.timeoutOption(input.timeout),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.fail(new IrohSidecarAdminError({ operation: input.operation, timedOut: true })),
        onSome: Effect.succeed,
      }),
    ),
  );

export const readIrohSidecarHealth = Effect.fn("IrohTunnelSidecar.readHealth")(function* (input: {
  readonly httpClient: HttpClient.HttpClient;
  readonly adminAddr: string;
  readonly adminToken: string;
  readonly timeout: Duration.Duration;
}) {
  return yield* runAdminRequest({
    httpClient: input.httpClient,
    operation: "health",
    request: HttpClientRequest.get(`http://${input.adminAddr}/health`),
    token: input.adminToken,
    timeout: input.timeout,
    handleResponse: (response) =>
      HttpClientResponse.schemaBodyJson(SidecarHealthResponse)(response).pipe(
        Effect.withTracerEnabled(false),
        Effect.mapError((cause) => new IrohSidecarAdminError({ operation: "health", cause })),
      ),
  });
});

export const updateIrohSidecarPolicy = Effect.fn("IrohTunnelSidecar.updatePolicy")(
  function* (input: {
    readonly httpClient: HttpClient.HttpClient;
    readonly adminAddr: string;
    readonly adminToken: string;
    readonly policy: IrohPolicySyncInput;
    readonly timeout: Duration.Duration;
  }) {
    const gatewayEnabled =
      input.policy.capabilities.webhooks ||
      input.policy.capabilities.guestLinks ||
      input.policy.capabilities.hostedWeb;
    const request = yield* HttpClientRequest.put(`http://${input.adminAddr}/policy`).pipe(
      HttpClientRequest.bodyJson({
        devicePeers: [...input.policy.devicePeers],
        gatewayPeers: [...input.policy.gatewayPeers],
        gatewayEnabled,
      }),
      Effect.mapError((cause) => new IrohSidecarAdminError({ operation: "update-policy", cause })),
    );
    yield* runAdminRequest({
      httpClient: input.httpClient,
      operation: "update-policy",
      request,
      token: input.adminToken,
      timeout: input.timeout,
      handleResponse: (response) => response.text.pipe(Effect.ignore),
    });
  },
);

export const notifyIrohSidecarNetworkChange = Effect.fn("IrohTunnelSidecar.notifyNetworkChange")(
  function* (input: {
    readonly httpClient: HttpClient.HttpClient;
    readonly adminAddr: string;
    readonly adminToken: string;
    readonly timeout: Duration.Duration;
  }) {
    yield* runAdminRequest({
      httpClient: input.httpClient,
      operation: "network-change",
      request: HttpClientRequest.post(`http://${input.adminAddr}/network-change`),
      token: input.adminToken,
      timeout: input.timeout,
      handleResponse: (response) => response.text.pipe(Effect.ignore),
    });
  },
);

export const requestIrohSidecarShutdown = Effect.fn("IrohTunnelSidecar.requestShutdown")(
  function* (input: {
    readonly httpClient: HttpClient.HttpClient;
    readonly adminAddr: string;
    readonly adminToken: string;
    readonly timeout: Duration.Duration;
  }) {
    yield* runAdminRequest({
      httpClient: input.httpClient,
      operation: "shutdown",
      request: HttpClientRequest.post(`http://${input.adminAddr}/shutdown`),
      token: input.adminToken,
      timeout: input.timeout,
      handleResponse: (response) => response.text.pipe(Effect.ignore),
    });
  },
);
