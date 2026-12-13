# AnyWork Connect on AWS Lightsail (Singapore)

Runbook for deploying self-hosted AnyWork Connect (`anywork.im`) on AWS Lightsail `ap-southeast-1` using Iroh 1.0, Better Auth, Caddy (Cloudflare DNS-01), and Lightsail Managed PostgreSQL.

## 1. Cloudflare DNS (`anywork.im`)

Create three static records — **all set to DNS-only (grey cloud / `proxied = false`)**:

| Record                        | Type | Target                       | Proxy              | Why DNS-only                                                                                                     |
| :---------------------------- | :--- | :--------------------------- | :----------------- | :--------------------------------------------------------------------------------------------------------------- |
| `api.connect.anywork.im`      | `A`  | `anywork-sg-app` Static IP   | Off                | Avoids proxy buffering & 100 s idle timeouts on webhooks/auth                                                    |
| `*.connect.anywork.im`        | `A`  | `anywork-sg-app` Static IP   | **Off (required)** | Free Universal SSL does not cover 2nd-level wildcards; Caddy DNS-01 issues Let's Encrypt wildcard certs for free |
| `relay-sg.connect.anywork.im` | `A`  | `anywork-sg-relay` Static IP | **Off (required)** | Cloudflare HTTP proxy does not forward UDP `7842` (QUIC Address Discovery)                                       |

Create a scoped Cloudflare API Token (`CLOUDFLARE_DNS_API_TOKEN`) limited to **Zone → DNS → Edit** on `anywork.im` only.

## 2. Lightsail Resources (`ap-southeast-1`)

Singapore receives full baseline transfer allowances that pool across instances in the region; intra-region private IP traffic is free. Overage egress is `\$0.12/GB`.

1. **`anywork-sg-app`** — 2 vCPU / 4 GB RAM (`\$20/mo`, 4 TB) + attached Static IP.
   - Firewall inbound: TCP `80`, TCP `443`, UDP `443` (HTTP/3 optional), UDP `11204` (Gateway Iroh direct hole-punching), TCP `22` (restricted to admin IP).
2. **`anywork-sg-relay`** — 1 vCPU / 1 GB RAM (`\$5/mo`, 2 TB) + attached Static IP. **Do not put behind a Lightsail Load Balancer** (Lightsail LB does not support UDP).
   - Firewall inbound: TCP `80`, TCP `443`, **UDP `7842`**, TCP `22` (restricted to admin IP).
3. **`anywork-sg-db`** — Lightsail Managed PostgreSQL 1 GB / 40 GB SSD (`\$15/mo`).
   - Keep **Public mode disabled**; connect via private endpoint from `anywork-sg-app`.

## 3. Google OAuth App Setup

In Google Cloud Console → Credentials → OAuth 2.0 Client ID (Web application):

- Authorized JavaScript origins: `https://api.connect.anywork.im`, `https://app.anywork.im`
- Authorized redirect URI: `https://api.connect.anywork.im/api/auth/callback/google`

Copy the Client ID and Client Secret into `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.

## 4. Deploy `anywork-sg-app`

```bash
cd infra/connect-deploy
cp .env.example .env
# Populate secrets:
#   openssl rand -hex 32   (for BETTER_AUTH_SECRET, CONTROL_PLANE_INTERNAL_TOKEN, RELAY_ACCESS_WEBHOOK_SECRET)
#   node -e 'const c=require("node:crypto"); const {privateKey,publicKey}=c.generateKeyPairSync("ed25519"); console.log("CLOUD_MINT_PRIVATE_KEY="+JSON.stringify(privateKey.export({type:"pkcs8",format:"pem"}).toString().replace(/\n/g,"\\n"))); console.log("CLOUD_MINT_PUBLIC_KEY="+JSON.stringify(publicKey.export({type:"spki",format:"pem"}).toString().replace(/\n/g,"\\n")));'

docker compose up -d --build
```

Read the generated Edge Gateway `endpointId` from startup logs and add it to `EDGE_GATEWAY_PUBLIC_KEYS` in `.env`, then restart `control-plane`:

```bash
docker compose logs edge-gateway | grep '"event":"ready"'
docker compose up -d control-plane
```

## 5. Deploy `anywork-sg-relay`

Copy `infra/connect-deploy/iroh-relay.toml` and `docker-compose.relay.yml` to `anywork-sg-relay`, replace `REPLACE_WITH_RELAY_ACCESS_WEBHOOK_SECRET` with the exact `RELAY_ACCESS_WEBHOOK_SECRET` value from `anywork-sg-app`, then run:

```bash
docker compose -f docker-compose.relay.yml up -d
```

## 6. Monitoring & Cost Guardrails

- Configure Lightsail/CloudWatch outbound transfer alarms at **70%** (4.2 TB) and **85%** (5.1 TB) of the 6 TB pooled Singapore allowance before `\$0.12/GB` overages accrue.
- Scrape Prometheus metrics locally (`iroh-relay` on `127.0.0.1:9090`, `edge-gateway` on internal port `9091/metrics`).
- Remember: stopping a Lightsail instance or managed database does **not** pause billing; unused detached Static IPs also accrue hourly charges.
