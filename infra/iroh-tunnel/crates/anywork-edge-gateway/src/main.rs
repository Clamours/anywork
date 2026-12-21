mod http_parse;

use std::collections::BTreeMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use anyhow::{Context, Result};
use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use clap::Parser;
use iroh::endpoint::Connection;
use iroh::{Endpoint, EndpointId};
use moka::future::Cache;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Mutex;
use tracing::{debug, info, warn};
use tunnel_core::{
    ALPN_GATEWAY, EndpointOptions, authorize_bearer, bind_endpoint, bridge_prefixed_tcp_and_quic,
    build_endpoint_addr, emit_stdout_event, ensure_loopback, load_or_create_secret_key,
};
use uuid::Uuid;

use crate::http_parse::{
    MAX_HEADER_BYTES, MAX_HELD_WEBHOOK_BODY_BYTES, ParseHeadError, ParsedHead, RouteTarget,
    headers_to_hold_map, parse_http_head, resolve_route_target, serialize_forwarded_head,
};

#[derive(Parser, Debug)]
#[command(name = "anywork-edge-gateway", about = "Stateless HTTP/WS/Webhook gateway dialing AnyWork hosts over Iroh 1.0")]
struct Args {
    #[arg(long, env = "GATEWAY_LISTEN_ADDR", default_value = "127.0.0.1:8080")]
    listen_addr: SocketAddr,

    #[arg(long, env = "GATEWAY_METRICS_ADDR", default_value = "127.0.0.1:9091")]
    metrics_addr: SocketAddr,

    /// Permit binding the metrics/internal cache-invalidation endpoint on non-loopback container interfaces.
    #[arg(long, env = "GATEWAY_ALLOW_PRIVATE_METRICS", default_value_t = false)]
    allow_private_metrics: bool,

    #[arg(long, env = "GATEWAY_KEY_FILE", default_value = "/var/lib/anywork-gateway/gateway.key")]
    key_file: PathBuf,

    #[arg(long, env = "GATEWAY_BASE_DOMAIN", default_value = "connect.anywork.im")]
    base_domain: String,

    #[arg(long, env = "CONTROL_PLANE_URL")]
    control_plane_url: String,

    #[arg(long, env = "CONTROL_PLANE_INTERNAL_TOKEN")]
    control_plane_internal_token: String,

    #[arg(long = "relay-url", env = "IROH_RELAY_URLS", value_delimiter = ',')]
    relay_urls: Vec<String>,

    #[arg(long, env = "IROH_RELAY_AUTH_TOKEN")]
    relay_auth_token: Option<String>,

    #[arg(long, env = "GATEWAY_DISABLE_RELAY", default_value_t = false)]
    disable_relay: bool,

    #[arg(long, env = "GATEWAY_UDP_PORT")]
    udp_port: Option<u16>,

    #[arg(long, env = "GATEWAY_ROUTE_CACHE_TTL_SECS", default_value_t = 30)]
    route_cache_ttl_secs: u64,

    #[arg(long, env = "GATEWAY_DIAL_TIMEOUT_SECS", default_value_t = 10)]
    dial_timeout_secs: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GatewayCapabilities {
    webhooks: bool,
    guest_links: bool,
    hosted_web: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GatewayRouteRecord {
    endpoint_key: String,
    environment_id: String,
    iroh_endpoint_id: String,
    relay_url: Option<String>,
    #[serde(default)]
    direct_addrs: Vec<String>,
    hold_webhooks_while_offline: bool,
    capabilities: GatewayCapabilities,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HoldWebhookPayload {
    delivery_id: String,
    endpoint_key: String,
    hook_id: String,
    method: String,
    path_with_token: String,
    headers: BTreeMap<String, String>,
    body_base64: String,
}

#[derive(Default)]
struct Metrics {
    requests_total: AtomicU64,
    webhook_requests_total: AtomicU64,
    webhooks_held_total: AtomicU64,
    dial_errors_total: AtomicU64,
    active_streams: AtomicU64,
    route_cache_hits: AtomicU64,
    route_cache_misses: AtomicU64,
}

struct GatewayState {
    endpoint: Endpoint,
    http: reqwest::Client,
    control_plane_url: String,
    internal_token: String,
    base_domain: String,
    dial_timeout: Duration,
    route_cache: Cache<String, Option<GatewayRouteRecord>>,
    conn_pool: Cache<EndpointId, Arc<Mutex<Option<Connection>>>>,
    metrics: Metrics,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ReadyEvent {
    event: &'static str,
    endpoint_id: String,
    listen_addr: String,
    metrics_addr: String,
    base_domain: String,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "info,anywork_edge_gateway=info".into()),
        )
        .json()
        .init();

    let args = Args::parse();
    if !args.allow_private_metrics {
        ensure_loopback(args.metrics_addr)
            .context("metrics-addr must be loopback unless --allow-private-metrics is set")?;
    }

    let secret_key = load_or_create_secret_key(&args.key_file)?;
    let endpoint = bind_endpoint(EndpointOptions {
        secret_key,
        alpns: vec![],
        relay_urls: args.relay_urls,
        relay_auth_token: args.relay_auth_token,
        disable_relay: args.disable_relay,
        udp_port: args.udp_port,
    })
    .await?;

    if !args.disable_relay {
        let _ = tokio::time::timeout(Duration::from_secs(5), endpoint.online()).await;
    }

    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;

    let route_cache = Cache::builder()
        .max_capacity(100_000)
        .time_to_live(Duration::from_secs(args.route_cache_ttl_secs))
        .build();

    let conn_pool = Cache::builder()
        .max_capacity(10_000)
        .time_to_idle(Duration::from_secs(300))
        .build();

    let state = Arc::new(GatewayState {
        endpoint: endpoint.clone(),
        http,
        control_plane_url: args.control_plane_url.trim_end_matches('/').to_string(),
        internal_token: args.control_plane_internal_token,
        base_domain: args.base_domain,
        dial_timeout: Duration::from_secs(args.dial_timeout_secs),
        route_cache,
        conn_pool,
        metrics: Metrics::default(),
    });

    let metrics_listener = TcpListener::bind(args.metrics_addr).await?;
    let bound_metrics_addr = metrics_listener.local_addr()?;
    let metrics_router = Router::new()
        .route("/healthz", get(metrics_healthz))
        .route("/metrics", get(metrics_prometheus))
        .route("/internal/cache/invalidate", post(invalidate_route_cache))
        .with_state(state.clone());

    tokio::spawn(async move {
        if let Err(err) = axum::serve(metrics_listener, metrics_router).await {
            warn!(error = %err, "metrics server exited");
        }
    });

    let proxy_listener = TcpListener::bind(args.listen_addr).await?;
    let bound_listen_addr = proxy_listener.local_addr()?;

    emit_stdout_event(&ReadyEvent {
        event: "ready",
        endpoint_id: endpoint.id().to_string(),
        listen_addr: bound_listen_addr.to_string(),
        metrics_addr: bound_metrics_addr.to_string(),
        base_domain: state.base_domain.clone(),
    })?;

    info!(
        endpoint_id = %endpoint.id(),
        listen_addr = %bound_listen_addr,
        metrics_addr = %bound_metrics_addr,
        base_domain = %state.base_domain,
        "anywork-edge-gateway listening"
    );

    loop {
        tokio::select! {
            _ = shutdown_signal() => {
                info!("shutting down edge gateway");
                break;
            }
            accepted = proxy_listener.accept() => {
                let (tcp, peer_addr) = match accepted {
                    Ok(pair) => pair,
                    Err(err) => {
                        warn!(error = %err, "tcp accept failed");
                        continue;
                    }
                };
                let req_state = state.clone();
                tokio::spawn(async move {
                    if let Err(err) = handle_client_connection(req_state, tcp).await {
                        debug!(peer = %peer_addr, error = %err, "gateway request ended with error");
                    }
                });
            }
        }
    }

    endpoint.close().await;
    Ok(())
}

async fn handle_client_connection(state: Arc<GatewayState>, mut tcp: TcpStream) -> Result<()> {
    state.metrics.requests_total.fetch_add(1, Ordering::Relaxed);
    let _ = tcp.set_nodelay(true);

    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let head = loop {
        match parse_http_head(&buf) {
            Ok(head) => break head,
            Err(ParseHeadError::Incomplete) => {
                if buf.len() >= MAX_HEADER_BYTES {
                    write_simple_http_error(&mut tcp, 431, "Request Header Fields Too Large", "Header block exceeds 64 KiB").await?;
                    return Ok(());
                }
                let n = tokio::time::timeout(Duration::from_secs(15), tcp.read(&mut chunk)).await;
                match n {
                    Ok(Ok(0)) => return Ok(()),
                    Ok(Ok(n)) => buf.extend_from_slice(&chunk[..n]),
                    Ok(Err(err)) => return Err(err.into()),
                    Err(_) => {
                        write_simple_http_error(&mut tcp, 408, "Request Timeout", "Timed out reading request headers").await?;
                        return Ok(());
                    }
                }
            }
            Err(ParseHeadError::TooLarge) => {
                write_simple_http_error(&mut tcp, 431, "Request Header Fields Too Large", "Header block exceeds 64 KiB").await?;
                return Ok(());
            }
            Err(ParseHeadError::Invalid(reason)) => {
                write_simple_http_error(&mut tcp, 400, "Bad Request", &reason).await?;
                return Ok(());
            }
        }
    };

    let Some(target) = resolve_route_target(&head, &state.base_domain, || Uuid::new_v4().to_string()) else {
        write_simple_http_error(&mut tcp, 404, "Not Found", "Unknown environment route").await?;
        return Ok(());
    };

    match target {
        RouteTarget::Healthz => {
            write_simple_http_json(&mut tcp, 200, "OK", r#"{"ok":true}"#).await?;
            Ok(())
        }
        RouteTarget::Subdomain { endpoint_key } => {
            let Some(route) = lookup_route(&state, &endpoint_key).await? else {
                write_simple_http_error(&mut tcp, 404, "Not Found", "Environment route not found").await?;
                return Ok(());
            };
            if !route.capabilities.guest_links && !route.capabilities.hosted_web {
                write_simple_http_error(&mut tcp, 403, "Forbidden", "Gateway access is disabled for this environment").await?;
                return Ok(());
            }
            let forwarded_head = serialize_forwarded_head(
                &head,
                None,
                &[("x-anywork-gateway-channel", "subdomain")],
                false,
            );
            let mut prefix = forwarded_head;
            prefix.extend_from_slice(&buf[head.header_end..]);
            forward_over_iroh(&state, &route, &prefix, tcp).await
        }
        RouteTarget::Webhook {
            endpoint_key,
            hook_id,
            token: _,
            rewritten_path,
            delivery_id,
        } => {
            state.metrics.webhook_requests_total.fetch_add(1, Ordering::Relaxed);
            if !matches!(head.method.as_str(), "POST" | "PUT" | "PATCH" | "GET") {
                write_simple_http_error(&mut tcp, 405, "Method Not Allowed", "Unsupported webhook method").await?;
                return Ok(());
            }
            let is_trusted_internal_retry = head
                .headers
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case("x-anywork-internal-token"))
                .map(|(_, v)| authorize_bearer(Some(&format!("Bearer {v}")), &state.internal_token))
                .unwrap_or(false);
            let effective_delivery_id = if is_trusted_internal_retry {
                head.headers
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case("x-t3-relay-delivery-id"))
                    .map(|(_, v)| v.trim())
                    .filter(|v| !v.is_empty() && v.len() <= 128 && v.is_ascii())
                    .map(str::to_string)
                    .unwrap_or(delivery_id)
            } else {
                delivery_id
            };
            let Some(route) = lookup_route(&state, &endpoint_key).await? else {
                write_simple_http_error(&mut tcp, 404, "Not Found", "Webhook endpoint not found").await?;
                return Ok(());
            };
            if !route.capabilities.webhooks {
                write_simple_http_error(&mut tcp, 403, "Forbidden", "Webhooks are disabled for this environment").await?;
                return Ok(());
            }

            let conn_result = dial_gateway_peer(&state, &route).await;
            match conn_result {
                Ok(conn) => match conn.open_bi().await {
                    Ok((send, recv)) => {
                        let forwarded_head = serialize_forwarded_head(
                            &head,
                            Some(&rewritten_path),
                            &[
                                ("x-t3-relay-delivery-id", &effective_delivery_id),
                                ("x-anywork-gateway-channel", "webhook"),
                            ],
                            true,
                        );
                        let mut prefix = forwarded_head;
                        prefix.extend_from_slice(&buf[head.header_end..]);
                        state.metrics.active_streams.fetch_add(1, Ordering::Relaxed);
                        let res = bridge_prefixed_tcp_and_quic(&prefix, tcp, send, recv).await;
                        state.metrics.active_streams.fetch_sub(1, Ordering::Relaxed);
                        let _ = res;
                        Ok(())
                    }
                    Err(err) => {
                        state.metrics.dial_errors_total.fetch_add(1, Ordering::Relaxed);
                        debug!(env = %route.environment_id, error = %err, "webhook open_bi failed");
                        evict_conn(&state, &route.iroh_endpoint_id).await;
                        if is_trusted_internal_retry {
                            write_simple_http_error(&mut tcp, 503, "Service Unavailable", "Environment is offline").await?;
                            return Ok(());
                        }
                        maybe_hold_offline_webhook(
                            &state,
                            &route,
                            OfflineWebhookRequest {
                                head: &head,
                                already_read_body: &buf[head.header_end..],
                                hook_id: &hook_id,
                                rewritten_path: &rewritten_path,
                                delivery_id: &effective_delivery_id,
                            },
                            tcp,
                        )
                        .await
                    }
                },
                Err(err) => {
                    state.metrics.dial_errors_total.fetch_add(1, Ordering::Relaxed);
                    debug!(env = %route.environment_id, error = %err, "webhook host offline");
                    if is_trusted_internal_retry {
                        write_simple_http_error(&mut tcp, 503, "Service Unavailable", "Environment is offline").await?;
                        return Ok(());
                    }
                    maybe_hold_offline_webhook(
                        &state,
                        &route,
                        OfflineWebhookRequest {
                            head: &head,
                            already_read_body: &buf[head.header_end..],
                            hook_id: &hook_id,
                            rewritten_path: &rewritten_path,
                            delivery_id: &effective_delivery_id,
                        },
                        tcp,
                    )
                    .await
                }
            }
        }
    }
}

async fn forward_over_iroh(
    state: &GatewayState,
    route: &GatewayRouteRecord,
    prefix: &[u8],
    mut tcp: TcpStream,
) -> Result<()> {
    let conn = match dial_gateway_peer(state, route).await {
        Ok(c) => c,
        Err(err) => {
            state.metrics.dial_errors_total.fetch_add(1, Ordering::Relaxed);
            debug!(env = %route.environment_id, error = %err, "host unreachable via iroh");
            write_simple_http_error(&mut tcp, 502, "Bad Gateway", "Environment is offline or unreachable").await?;
            return Ok(());
        }
    };

    let (send, recv) = match conn.open_bi().await {
        Ok(pair) => pair,
        Err(err) => {
            evict_conn(state, &route.iroh_endpoint_id).await;
            // Retry once on a fresh QUIC connection in case the pooled one went stale.
            match dial_gateway_peer(state, route).await {
                Ok(fresh) => match fresh.open_bi().await {
                    Ok(pair) => pair,
                    Err(retry_err) => {
                        state.metrics.dial_errors_total.fetch_add(1, Ordering::Relaxed);
                        debug!(env = %route.environment_id, error = %retry_err, "retry open_bi failed");
                        write_simple_http_error(&mut tcp, 502, "Bad Gateway", "Failed to open tunnel stream").await?;
                        return Ok(());
                    }
                },
                Err(_) => {
                    state.metrics.dial_errors_total.fetch_add(1, Ordering::Relaxed);
                    debug!(env = %route.environment_id, error = %err, "redial failed");
                    write_simple_http_error(&mut tcp, 502, "Bad Gateway", "Environment is offline").await?;
                    return Ok(());
                }
            }
        }
    };

    state.metrics.active_streams.fetch_add(1, Ordering::Relaxed);
    let result = bridge_prefixed_tcp_and_quic(prefix, tcp, send, recv).await;
    state.metrics.active_streams.fetch_sub(1, Ordering::Relaxed);
    if let Err(err) = result {
        debug!(env = %route.environment_id, error = %err, "gateway stream ended with error");
    }
    Ok(())
}

struct OfflineWebhookRequest<'a> {
    head: &'a ParsedHead,
    already_read_body: &'a [u8],
    hook_id: &'a str,
    rewritten_path: &'a str,
    delivery_id: &'a str,
}

async fn maybe_hold_offline_webhook(
    state: &GatewayState,
    route: &GatewayRouteRecord,
    request: OfflineWebhookRequest<'_>,
    mut tcp: TcpStream,
) -> Result<()> {
    let OfflineWebhookRequest {
        head,
        already_read_body,
        hook_id,
        rewritten_path,
        delivery_id,
    } = request;
    if !route.hold_webhooks_while_offline {
        write_simple_http_error(&mut tcp, 503, "Service Unavailable", "Environment is offline").await?;
        return Ok(());
    }
    if head.is_chunked {
        write_simple_http_error(&mut tcp, 411, "Length Required", "Chunked offline webhook bodies are not supported").await?;
        return Ok(());
    }
    let expected_len = head.content_length.unwrap_or(0);
    if expected_len > MAX_HELD_WEBHOOK_BODY_BYTES || already_read_body.len() > MAX_HELD_WEBHOOK_BODY_BYTES {
        write_simple_http_error(&mut tcp, 413, "Payload Too Large", "Held webhook body exceeds 1 MiB limit").await?;
        return Ok(());
    }

    let mut body = Vec::with_capacity(expected_len);
    body.extend_from_slice(&already_read_body[..already_read_body.len().min(expected_len)]);
    while body.len() < expected_len {
        let mut chunk = vec![0u8; (expected_len - body.len()).min(16 * 1024)];
        let n = tokio::time::timeout(Duration::from_secs(15), tcp.read(&mut chunk)).await;
        match n {
            Ok(Ok(0)) => break,
            Ok(Ok(n)) => body.extend_from_slice(&chunk[..n]),
            _ => {
                write_simple_http_error(&mut tcp, 408, "Request Timeout", "Incomplete webhook body").await?;
                return Ok(());
            }
        }
    }

    let payload = HoldWebhookPayload {
        delivery_id: delivery_id.to_string(),
        endpoint_key: route.endpoint_key.clone(),
        hook_id: hook_id.to_string(),
        method: head.method.clone(),
        path_with_token: rewritten_path.to_string(),
        headers: headers_to_hold_map(&head.headers),
        body_base64: base64_encode(&body),
    };

    let url = format!("{}/v1/internal/webhooks/hold", state.control_plane_url);
    let resp = state
        .http
        .post(&url)
        .bearer_auth(&state.internal_token)
        .json(&payload)
        .send()
        .await;

    match resp {
        Ok(r) if r.status().is_success() => {
            state.metrics.webhooks_held_total.fetch_add(1, Ordering::Relaxed);
            let json = serde_json::json!({ "held": true, "deliveryId": delivery_id }).to_string();
            write_simple_http_json(&mut tcp, 202, "Accepted", &json).await?;
        }
        Ok(r) if r.status() == reqwest::StatusCode::TOO_MANY_REQUESTS => {
            write_simple_http_error(&mut tcp, 429, "Too Many Requests", "Offline webhook queue full").await?;
        }
        Ok(r) => {
            warn!(status = %r.status(), "control plane rejected held webhook");
            write_simple_http_error(&mut tcp, 503, "Service Unavailable", "Environment offline and hold failed").await?;
        }
        Err(err) => {
            warn!(error = %err, "failed to forward held webhook to control plane");
            write_simple_http_error(&mut tcp, 503, "Service Unavailable", "Environment offline and hold failed").await?;
        }
    }
    Ok(())
}

async fn lookup_route(state: &GatewayState, endpoint_key: &str) -> Result<Option<GatewayRouteRecord>> {
    if let Some(cached) = state.route_cache.get(endpoint_key).await {
        state.metrics.route_cache_hits.fetch_add(1, Ordering::Relaxed);
        return Ok(cached);
    }
    state.metrics.route_cache_misses.fetch_add(1, Ordering::Relaxed);

    let url = format!("{}/v1/internal/gateway-routes/{endpoint_key}", state.control_plane_url);
    let resp = state
        .http
        .get(&url)
        .bearer_auth(&state.internal_token)
        .send()
        .await
        .context("control plane route lookup failed")?;

    let record = match resp.status() {
        reqwest::StatusCode::OK => Some(resp.json::<GatewayRouteRecord>().await?),
        reqwest::StatusCode::NOT_FOUND => None,
        status => anyhow::bail!("unexpected route lookup status: {status}"),
    };
    state.route_cache.insert(endpoint_key.to_string(), record.clone()).await;
    Ok(record)
}

async fn dial_gateway_peer(state: &GatewayState, route: &GatewayRouteRecord) -> Result<Connection> {
    let peer_id = EndpointId::from_str(route.iroh_endpoint_id.trim())?;
    let slot = state
        .conn_pool
        .get_with(peer_id, async { Arc::new(Mutex::new(None)) })
        .await;
    let mut guard = slot.lock().await;
    if let Some(existing) = guard.as_ref()
        && existing.close_reason().is_none()
    {
        return Ok(existing.clone());
    }

    let direct_addrs: Vec<SocketAddr> = route
        .direct_addrs
        .iter()
        .filter_map(|s| SocketAddr::from_str(s.trim()).ok())
        .collect();
    let addr = build_endpoint_addr(peer_id, route.relay_url.as_deref(), &direct_addrs)?;
    let conn = tokio::time::timeout(state.dial_timeout, state.endpoint.connect(addr, ALPN_GATEWAY))
        .await
        .map_err(|_| anyhow::anyhow!("timed out dialing host {peer_id}"))??;
    *guard = Some(conn.clone());
    Ok(conn)
}

async fn evict_conn(state: &GatewayState, raw_peer_id: &str) {
    if let Ok(peer_id) = EndpointId::from_str(raw_peer_id.trim())
        && let Some(slot) = state.conn_pool.get(&peer_id).await
    {
        let mut guard = slot.lock().await;
        *guard = None;
    }
}

async fn metrics_healthz(State(state): State<Arc<GatewayState>>) -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "ok": true,
        "endpointId": state.endpoint.id().to_string(),
        "activeStreams": state.metrics.active_streams.load(Ordering::Relaxed),
    }))
}

async fn metrics_prometheus(State(state): State<Arc<GatewayState>>) -> String {
    let m = &state.metrics;
    format!(
        concat!(
            "# TYPE anywork_gateway_requests_total counter\n",
            "anywork_gateway_requests_total {}\n",
            "# TYPE anywork_gateway_webhook_requests_total counter\n",
            "anywork_gateway_webhook_requests_total {}\n",
            "# TYPE anywork_gateway_webhooks_held_total counter\n",
            "anywork_gateway_webhooks_held_total {}\n",
            "# TYPE anywork_gateway_dial_errors_total counter\n",
            "anywork_gateway_dial_errors_total {}\n",
            "# TYPE anywork_gateway_active_streams gauge\n",
            "anywork_gateway_active_streams {}\n",
            "# TYPE anywork_gateway_route_cache_hits_total counter\n",
            "anywork_gateway_route_cache_hits_total {}\n",
            "# TYPE anywork_gateway_route_cache_misses_total counter\n",
            "anywork_gateway_route_cache_misses_total {}\n",
        ),
        m.requests_total.load(Ordering::Relaxed),
        m.webhook_requests_total.load(Ordering::Relaxed),
        m.webhooks_held_total.load(Ordering::Relaxed),
        m.dial_errors_total.load(Ordering::Relaxed),
        m.active_streams.load(Ordering::Relaxed),
        m.route_cache_hits.load(Ordering::Relaxed),
        m.route_cache_misses.load(Ordering::Relaxed),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct InvalidateRequest {
    endpoint_key: String,
    #[serde(default)]
    iroh_endpoint_id: Option<String>,
}

async fn invalidate_route_cache(
    State(state): State<Arc<GatewayState>>,
    headers: HeaderMap,
    Json(req): Json<InvalidateRequest>,
) -> Result<StatusCode, StatusCode> {
    let auth = headers.get(axum::http::header::AUTHORIZATION).and_then(|v| v.to_str().ok());
    if !authorize_bearer(auth, &state.internal_token) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    state.route_cache.invalidate(&req.endpoint_key).await;
    if let Some(peer) = req.iroh_endpoint_id {
        evict_conn(&state, &peer).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn write_simple_http_error(
    tcp: &mut TcpStream,
    code: u16,
    reason: &str,
    message: &str,
) -> std::io::Result<()> {
    let body = serde_json::json!({ "error": message }).to_string();
    write_simple_http_json(tcp, code, reason, &body).await
}

async fn write_simple_http_json(
    tcp: &mut TcpStream,
    code: u16,
    reason: &str,
    body: &str,
) -> std::io::Result<()> {
    let resp = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n{body}",
        body.len()
    );
    tcp.write_all(resp.as_bytes()).await?;
    tcp.shutdown().await
}

/// Minimal standard Base64 encoder to avoid pulling an extra crate for offline webhook holding.
fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((triple >> 6) & 0x3f) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(triple & 0x3f) as usize] as char } else { '=' });
    }
    out
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c().await.ok();
    };
    #[cfg(unix)]
    let terminate = async {
        if let Ok(mut sig) =
            tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            sig.recv().await;
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {}
        _ = terminate => {}
    }
}
