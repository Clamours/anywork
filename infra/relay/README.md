# AnyWork Connect Control Plane (`t3code-relay`)

Standalone Node.js HTTP control plane for **AnyWork Connect** (Iroh 1.0 + Better Auth + PostgreSQL).

- Entry point: [`src/nodeServer.ts`](./src/nodeServer.ts)
- Auth: Better Auth (`Email + Password`, optional `Google OAuth`, `bearer()`, `jwt()`, RFC 8628 `deviceAuthorization()`, `@better-auth/expo`) in [`src/auth/BetterAuth.ts`](./src/auth/BetterAuth.ts)
- Endpoint provisioning & peer allowlists: [`src/iroh/IrohManagedEndpointProvider.ts`](./src/iroh/IrohManagedEndpointProvider.ts) and [`src/iroh/IrohRegistry.ts`](./src/iroh/IrohRegistry.ts)
- Offline webhook holding (`<= 1 MiB`, 24 h TTL): PostgreSQL queue in [`src/hooks/PostgresHookInbox.ts`](./src/hooks/PostgresHookInbox.ts)
- Mobile push (APNs / Live Activities / FCM): bounded in-process dispatcher in [`src/agentActivity/InlinePushDispatcher.ts`](./src/agentActivity/InlinePushDispatcher.ts)

## Deployment

Production runs via Docker Compose on AWS Lightsail Singapore alongside Caddy (wildcard TLS via Cloudflare DNS-01) and the Rust `anywork-edge-gateway`. See [`../connect-deploy/`](../connect-deploy/) and [`../../docs/operations/connect-lightsail.md`](../../docs/operations/connect-lightsail.md).

## Commands

```bash
vp run --filter t3code-relay typecheck
vp test run --project root infra/relay/src/
vp run --filter t3code-relay start
```
