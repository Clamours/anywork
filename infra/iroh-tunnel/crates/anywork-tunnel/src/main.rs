use std::collections::HashMap;
use std::io::{self, Write};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::time::Duration;

use anyhow::{Context, Result};
use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use clap::{Args, Parser, Subcommand};
use iroh::endpoint::Connection;
use iroh::{Endpoint, EndpointId};
use serde::{Deserialize, Serialize};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Mutex, Notify, RwLock};
use tokio::task::JoinHandle;
use tracing::{debug, info, warn};
use tunnel_core::{
    ALPN_DEVICE, ALPN_GATEWAY, EndpointOptions, PeerAllowlist, PolicyUpdate, TunnelChannel,
    authorize_bearer, bind_endpoint, bridge_tcp_and_quic, build_endpoint_addr, emit_stdout_event,
    ensure_loopback, generate_random_token, load_or_create_secret_key,
};

#[derive(Parser, Debug)]
#[command(name = "anywork-tunnel", about = "AnyWork Iroh 1.0 host & client tunnel sidecar")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand, Debug)]
enum Command {
    /// Run on an AnyWork host and forward authorized Iroh streams to loopback listeners.
    Host(HostArgs),
    /// Run on an AnyWork client (Desktop) and expose local loopback forwarders for remote hosts.
    Dial(DialArgs),
    /// Generate or inspect a persistent Ed25519 tunnel identity key.
    Genkey(GenkeyArgs),
}

#[derive(Args, Debug)]
struct GenkeyArgs {
    #[arg(long)]
    key_file: PathBuf,
}

#[derive(Args, Debug)]
struct HostArgs {
    #[arg(long)]
    key_file: PathBuf,

    /// Loopback TCP target for authorized owner devices (ALPN anywork/http-device/1).
    #[arg(long)]
    device_target: SocketAddr,

    /// Optional loopback TCP target for the scoped Edge HTTP Gateway (ALPN anywork/http-gateway/1).
    #[arg(long)]
    gateway_target: Option<SocketAddr>,

    /// Custom iroh-relay URLs (repeatable).
    #[arg(long = "relay-url", env = "ANYWORK_IROH_RELAY_URLS", value_delimiter = ',')]
    relay_urls: Vec<String>,

    /// Optional bearer token for restricted self-hosted iroh-relay instances.
    #[arg(long, env = "ANYWORK_RELAY_AUTH_TOKEN")]
    relay_auth_token: Option<String>,

    /// Disable relays entirely (for direct LAN / local integration tests).
    #[arg(long, default_value_t = false)]
    disable_relay: bool,

    /// Initial allowed owner device EndpointIds.
    #[arg(long = "allow-device")]
    allow_devices: Vec<String>,

    /// Initial allowed Edge Gateway EndpointIds.
    #[arg(long = "allow-gateway")]
    allow_gateways: Vec<String>,

    /// Whether the gateway ALPN channel starts enabled.
    #[arg(long, default_value_t = false)]
    gateway_enabled: bool,

    /// Optional fixed UDP port for Iroh.
    #[arg(long)]
    udp_port: Option<u16>,

    /// Loopback HTTP admin address for hot-updating peer allowlists without restart.
    #[arg(long, default_value = "127.0.0.1:0")]
    admin_addr: SocketAddr,

    /// Bearer token protecting the local admin API (generated if unset).
    #[arg(env = "ANYWORK_TUNNEL_ADMIN_TOKEN")]
    admin_token: Option<String>,
}

#[derive(Args, Debug)]
struct DialArgs {
    #[arg(long)]
    key_file: PathBuf,

    #[arg(long = "relay-url", env = "ANYWORK_IROH_RELAY_URLS", value_delimiter = ',')]
    relay_urls: Vec<String>,

    #[arg(long, env = "ANYWORK_RELAY_AUTH_TOKEN")]
    relay_auth_token: Option<String>,

    #[arg(long, default_value_t = false)]
    disable_relay: bool,

    #[arg(long, default_value = "127.0.0.1:0")]
    admin_addr: SocketAddr,

    #[arg(env = "ANYWORK_TUNNEL_ADMIN_TOKEN")]
    admin_token: Option<String>,

    #[arg(long, default_value_t = 15)]
    dial_timeout_secs: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HostReadyEvent {
    event: &'static str,
    mode: &'static str,
    endpoint_id: String,
    relay_url: Option<String>,
    direct_addrs: Vec<String>,
    admin_addr: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    generated_admin_token: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HostHealthResponse {
    endpoint_id: String,
    relay_url: Option<String>,
    direct_addrs: Vec<String>,
    device_peer_count: usize,
    gateway_peer_count: usize,
    gateway_enabled: bool,
    active_connections: u64,
    active_streams: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PolicyUpdateResponse {
    ok: bool,
    device_peer_count: usize,
    gateway_peer_count: usize,
    gateway_enabled: bool,
    revoked_connections: usize,
}

struct ActiveConnEntry {
    id: u64,
    channel: TunnelChannel,
    remote: EndpointId,
    conn: Connection,
}

struct HostState {
    endpoint: Endpoint,
    allowlist: RwLock<PeerAllowlist>,
    active_conns: Mutex<Vec<ActiveConnEntry>>,
    next_conn_id: AtomicU64,
    active_connections: AtomicU64,
    active_streams: AtomicU64,
    admin_token: String,
    shutdown: Notify,
}

const LOG_CHANNEL_CAPACITY: usize = 512;

/// Non-blocking `MakeWriter` that offloads `stderr` writes onto a dedicated OS thread
/// behind a bounded channel, so pipe backpressure from a parent process can never stall
/// Tokio worker threads.
#[derive(Clone)]
struct NonBlockingWriter {
    tx: SyncSender<Vec<u8>>,
}

struct NonBlockingWriterGuard {
    tx: SyncSender<Vec<u8>>,
    buf: Vec<u8>,
}

impl NonBlockingWriter {
    fn spawn<W>(mut target: W) -> Self
    where
        W: Write + Send + 'static,
    {
        let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(LOG_CHANNEL_CAPACITY);
        let _ = std::thread::Builder::new()
            .name("anywork-tunnel-log".to_owned())
            .spawn(move || {
                while let Ok(chunk) = rx.recv() {
                    if target.write_all(&chunk).is_err() {
                        break;
                    }
                    let _ = target.flush();
                }
            });
        Self { tx }
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for NonBlockingWriter {
    type Writer = NonBlockingWriterGuard;

    fn make_writer(&'a self) -> Self::Writer {
        NonBlockingWriterGuard {
            tx: self.tx.clone(),
            buf: Vec::with_capacity(256),
        }
    }
}

impl Write for NonBlockingWriterGuard {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Drop for NonBlockingWriterGuard {
    fn drop(&mut self) {
        if !self.buf.is_empty() {
            let chunk = std::mem::take(&mut self.buf);
            // Drop excess log lines rather than blocking async worker threads on a stalled pipe.
            let _ = self.tx.try_send(chunk);
        }
    }
}

#[tokio::main]
async fn main() -> Result<()> {
    let stderr_writer = NonBlockingWriter::spawn(io::stderr());
    tracing_subscriber::fmt()
        .with_writer(stderr_writer)
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "warn,anywork_tunnel=info,tunnel_core=info".into()),
        )
        .json()
        .init();

    let cli = Cli::parse();
    match cli.command {
        Command::Genkey(args) => run_genkey(args),
        Command::Host(args) => run_host(args).await,
        Command::Dial(args) => run_dial(args).await,
    }
}

fn run_genkey(args: GenkeyArgs) -> Result<()> {
    let key = load_or_create_secret_key(&args.key_file)?;
    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct GenkeyOutput {
        endpoint_id: String,
        key_file: String,
    }
    emit_stdout_event(&GenkeyOutput {
        endpoint_id: key.public().to_string(),
        key_file: args.key_file.display().to_string(),
    })
}

async fn run_host(args: HostArgs) -> Result<()> {
    ensure_loopback(args.admin_addr)?;
    ensure_loopback(args.device_target).context("device-target must be a loopback address")?;
    if let Some(gw) = args.gateway_target {
        ensure_loopback(gw).context("gateway-target must be a loopback address")?;
    }

    let secret_key = load_or_create_secret_key(&args.key_file)?;
    let initial_allowlist = PolicyUpdate {
        device_peers: args.allow_devices,
        gateway_peers: args.allow_gateways,
        gateway_enabled: args.gateway_enabled && args.gateway_target.is_some(),
    }
    .into_allowlist()?;

    let mut alpns = vec![ALPN_DEVICE.to_vec()];
    if args.gateway_target.is_some() {
        alpns.push(ALPN_GATEWAY.to_vec());
    }

    let endpoint = bind_endpoint(EndpointOptions {
        secret_key,
        alpns,
        relay_urls: args.relay_urls,
        relay_auth_token: args.relay_auth_token,
        disable_relay: args.disable_relay,
        udp_port: args.udp_port,
    })
    .await?;

    if !args.disable_relay {
        // Wait briefly for initial relay handshake without blocking startup indefinitely.
        let _ = tokio::time::timeout(Duration::from_secs(3), endpoint.online()).await;
    }

    let (admin_token, generated_admin_token) = match args.admin_token.filter(|t| !t.trim().is_empty()) {
        Some(t) => (t, None),
        None => {
            let token = generate_random_token();
            (token.clone(), Some(token))
        }
    };

    let state = Arc::new(HostState {
        endpoint: endpoint.clone(),
        allowlist: RwLock::new(initial_allowlist),
        active_conns: Mutex::new(Vec::new()),
        next_conn_id: AtomicU64::new(1),
        active_connections: AtomicU64::new(0),
        active_streams: AtomicU64::new(0),
        admin_token,
        shutdown: Notify::new(),
    });

    let admin_listener = TcpListener::bind(args.admin_addr)
        .await
        .with_context(|| format!("failed to bind admin listener on {}", args.admin_addr))?;
    let bound_admin_addr = admin_listener.local_addr()?;

    let admin_router = Router::new()
        .route("/health", get(host_health))
        .route("/policy", put(host_update_policy))
        .route("/network-change", post(host_network_change))
        .route("/shutdown", post(host_shutdown))
        .with_state(state.clone());

    let admin_state = state.clone();
    let admin_task = tokio::spawn(async move {
        let server = axum::serve(admin_listener, admin_router).with_graceful_shutdown(async move {
            admin_state.shutdown.notified().await;
        });
        if let Err(err) = server.await {
            warn!(error = %err, "host admin server exited with error");
        }
    });

    let addr = endpoint.addr();
    let relay_url = addr.relay_urls().next().map(|u| u.to_string());
    let direct_addrs: Vec<String> = addr.ip_addrs().map(|a| a.to_string()).collect();

    emit_stdout_event(&HostReadyEvent {
        event: "ready",
        mode: "host",
        endpoint_id: endpoint.id().to_string(),
        relay_url,
        direct_addrs,
        admin_addr: bound_admin_addr.to_string(),
        generated_admin_token,
    })?;

    info!(
        endpoint_id = %endpoint.id(),
        admin_addr = %bound_admin_addr,
        device_target = %args.device_target,
        gateway_target = ?args.gateway_target,
        "anywork-tunnel host ready"
    );

    let device_target = args.device_target;
    let gateway_target = args.gateway_target;

    loop {
        tokio::select! {
            _ = shutdown_signal() => {
                info!("received shutdown signal");
                state.shutdown.notify_waiters();
                break;
            }
            _ = state.shutdown.notified() => {
                info!("shutdown requested via admin api");
                break;
            }
            incoming = endpoint.accept() => {
                let Some(incoming) = incoming else {
                    break;
                };
                let conn_state = state.clone();
                tokio::spawn(async move {
                    let conn = match incoming.await {
                        Ok(c) => c,
                        Err(err) => {
                            debug!(error = %err, "incoming connection handshake failed");
                            return;
                        }
                    };
                    let remote = conn.remote_id();
                    let alpn = conn.alpn();
                    let channel = {
                        let guard = conn_state.allowlist.read().await;
                        guard.authorize(alpn, &remote)
                    };
                    let Some(channel) = channel else {
                        warn!(remote = %remote, alpn = %String::from_utf8_lossy(alpn), "rejected unauthorized peer");
                        conn.close(403u32.into(), b"unauthorized");
                        return;
                    };
                    let target = match channel {
                        TunnelChannel::Device => device_target,
                        TunnelChannel::Gateway => match gateway_target {
                            Some(t) => t,
                            None => {
                                conn.close(404u32.into(), b"gateway disabled");
                                return;
                            }
                        },
                    };

                    let conn_id = conn_state.next_conn_id.fetch_add(1, Ordering::Relaxed);
                    conn_state.active_connections.fetch_add(1, Ordering::Relaxed);
                    {
                        let mut conns = conn_state.active_conns.lock().await;
                        conns.push(ActiveConnEntry {
                            id: conn_id,
                            channel,
                            remote,
                            conn: conn.clone(),
                        });
                    }
                    debug!(remote = %remote, ?channel, conn_id, "accepted authorized peer connection");

                    loop {
                        let stream = conn.accept_bi().await;
                        let (send, recv) = match stream {
                            Ok(pair) => pair,
                            Err(err) => {
                                debug!(remote = %remote, ?channel, error = %err, "peer connection closed");
                                break;
                            }
                        };
                        let stream_state = conn_state.clone();
                        tokio::spawn(async move {
                            stream_state.active_streams.fetch_add(1, Ordering::Relaxed);
                            match TcpStream::connect(target).await {
                                Ok(tcp) => {
                                    if let Err(err) = bridge_tcp_and_quic(tcp, send, recv).await {
                                        debug!(error = %err, "stream bridge ended with error");
                                    }
                                }
                                Err(err) => {
                                    warn!(target = %target, error = %err, "failed to connect to local loopback target");
                                }
                            }
                            stream_state.active_streams.fetch_sub(1, Ordering::Relaxed);
                        });
                    }

                    {
                        let mut conns = conn_state.active_conns.lock().await;
                        conns.retain(|entry| entry.id != conn_id);
                    }
                    conn_state.active_connections.fetch_sub(1, Ordering::Relaxed);
                });
            }
        }
    }

    endpoint.close().await;
    let _ = admin_task.await;
    Ok(())
}

fn check_admin_auth(headers: &HeaderMap, expected: &str) -> Result<(), StatusCode> {
    let raw = headers.get(axum::http::header::AUTHORIZATION).and_then(|v| v.to_str().ok());
    if authorize_bearer(raw, expected) {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

async fn host_health(
    State(state): State<Arc<HostState>>,
    headers: HeaderMap,
) -> Result<Json<HostHealthResponse>, StatusCode> {
    check_admin_auth(&headers, &state.admin_token)?;
    let guard = state.allowlist.read().await;
    let addr = state.endpoint.addr();
    Ok(Json(HostHealthResponse {
        endpoint_id: state.endpoint.id().to_string(),
        relay_url: addr.relay_urls().next().map(|u| u.to_string()),
        direct_addrs: addr.ip_addrs().map(|a| a.to_string()).collect(),
        device_peer_count: guard.device_peers.len(),
        gateway_peer_count: guard.gateway_peers.len(),
        gateway_enabled: guard.gateway_enabled,
        active_connections: state.active_connections.load(Ordering::Relaxed),
        active_streams: state.active_streams.load(Ordering::Relaxed),
    }))
}

async fn host_update_policy(
    State(state): State<Arc<HostState>>,
    headers: HeaderMap,
    Json(payload): Json<PolicyUpdate>,
) -> Result<Json<PolicyUpdateResponse>, (StatusCode, String)> {
    check_admin_auth(&headers, &state.admin_token)
        .map_err(|s| (s, "unauthorized".to_string()))?;
    let next = payload
        .into_allowlist()
        .map_err(|err| (StatusCode::BAD_REQUEST, err.to_string()))?;

    let device_peer_count = next.device_peers.len();
    let gateway_peer_count = next.gateway_peers.len();
    let gateway_enabled = next.gateway_enabled;

    let policy_changed = {
        let mut guard = state.allowlist.write().await;
        let changed = *guard != next;
        *guard = next.clone();
        changed
    };

    // Immediately terminate active connections whose peer/channel was revoked.
    let mut revoked_connections = 0usize;
    {
        let mut conns = state.active_conns.lock().await;
        conns.retain(|entry| {
            if next.is_channel_peer_allowed(entry.channel, &entry.remote) {
                true
            } else {
                entry.conn.close(401u32.into(), b"policy_revoked");
                revoked_connections += 1;
                false
            }
        });
    }

    if policy_changed || revoked_connections > 0 {
        info!(
            device_peer_count,
            gateway_peer_count,
            gateway_enabled,
            revoked_connections,
            "updated host peer allowlist"
        );
    } else {
        debug!(
            device_peer_count,
            gateway_peer_count,
            gateway_enabled,
            "refreshed unchanged host peer allowlist"
        );
    }

    Ok(Json(PolicyUpdateResponse {
        ok: true,
        device_peer_count,
        gateway_peer_count,
        gateway_enabled,
        revoked_connections,
    }))
}

async fn host_network_change(
    State(state): State<Arc<HostState>>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    check_admin_auth(&headers, &state.admin_token)?;
    state.endpoint.network_change().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn host_shutdown(
    State(state): State<Arc<HostState>>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    check_admin_auth(&headers, &state.admin_token)?;
    state.shutdown.notify_waiters();
    Ok(StatusCode::ACCEPTED)
}

// --- Client Dial Mode (Phase 2 reusable sidecar for Desktop) ---

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateForwardRequest {
    endpoint_id: String,
    relay_url: Option<String>,
    #[serde(default)]
    direct_addrs: Vec<String>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct ForwardRecord {
    endpoint_id: String,
    listen_addr: String,
    relay_url: Option<String>,
}

struct ActiveForward {
    record: ForwardRecord,
    target_relay: Arc<RwLock<Option<String>>>,
    target_direct: Arc<RwLock<Vec<SocketAddr>>>,
    cached_conn: Arc<Mutex<Option<Connection>>>,
    task: JoinHandle<()>,
}

struct DialState {
    endpoint: Endpoint,
    forwards: Mutex<HashMap<EndpointId, ActiveForward>>,
    admin_token: String,
    dial_timeout: Duration,
    shutdown: Notify,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DialReadyEvent {
    event: &'static str,
    mode: &'static str,
    endpoint_id: String,
    admin_addr: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    generated_admin_token: Option<String>,
}

async fn run_dial(args: DialArgs) -> Result<()> {
    ensure_loopback(args.admin_addr)?;
    let secret_key = load_or_create_secret_key(&args.key_file)?;
    let endpoint = bind_endpoint(EndpointOptions {
        secret_key,
        alpns: vec![],
        relay_urls: args.relay_urls,
        relay_auth_token: args.relay_auth_token,
        disable_relay: args.disable_relay,
        udp_port: None,
    })
    .await?;

    if !args.disable_relay {
        let _ = tokio::time::timeout(Duration::from_secs(3), endpoint.online()).await;
    }

    let (admin_token, generated_admin_token) = match args.admin_token.filter(|t| !t.trim().is_empty()) {
        Some(t) => (t, None),
        None => {
            let token = generate_random_token();
            (token.clone(), Some(token))
        }
    };

    let state = Arc::new(DialState {
        endpoint: endpoint.clone(),
        forwards: Mutex::new(HashMap::new()),
        admin_token,
        dial_timeout: Duration::from_secs(args.dial_timeout_secs),
        shutdown: Notify::new(),
    });

    let listener = TcpListener::bind(args.admin_addr).await?;
    let bound_admin_addr = listener.local_addr()?;

    let router = Router::new()
        .route("/forwards", get(dial_list_forwards).post(dial_create_forward))
        .route("/forwards/{endpoint_id}", delete(dial_delete_forward))
        .route("/network-change", post(dial_network_change))
        .route("/shutdown", post(dial_shutdown))
        .with_state(state.clone());

    emit_stdout_event(&DialReadyEvent {
        event: "ready",
        mode: "dial",
        endpoint_id: endpoint.id().to_string(),
        admin_addr: bound_admin_addr.to_string(),
        generated_admin_token,
    })?;

    let shutdown_state = state.clone();
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            tokio::select! {
                _ = shutdown_signal() => {}
                _ = shutdown_state.shutdown.notified() => {}
            }
        })
        .await?;

    {
        let mut forwards = state.forwards.lock().await;
        for (_, fwd) in forwards.drain() {
            fwd.task.abort();
        }
    }
    endpoint.close().await;
    Ok(())
}

async fn dial_list_forwards(
    State(state): State<Arc<DialState>>,
    headers: HeaderMap,
) -> Result<Json<Vec<ForwardRecord>>, StatusCode> {
    check_admin_auth(&headers, &state.admin_token)?;
    let forwards = state.forwards.lock().await;
    Ok(Json(forwards.values().map(|f| f.record.clone()).collect()))
}

async fn dial_create_forward(
    State(state): State<Arc<DialState>>,
    headers: HeaderMap,
    Json(req): Json<CreateForwardRequest>,
) -> Result<Json<ForwardRecord>, (StatusCode, String)> {
    check_admin_auth(&headers, &state.admin_token)
        .map_err(|s| (s, "unauthorized".to_string()))?;
    let peer_id = EndpointId::from_str(req.endpoint_id.trim())
        .map_err(|e| (StatusCode::BAD_REQUEST, format!("invalid endpointId: {e}")))?;

    let mut direct_addrs = Vec::with_capacity(req.direct_addrs.len());
    for raw in req.direct_addrs {
        let parsed = SocketAddr::from_str(raw.trim())
            .map_err(|e| (StatusCode::BAD_REQUEST, format!("invalid directAddr {raw}: {e}")))?;
        direct_addrs.push(parsed);
    }

    let mut forwards = state.forwards.lock().await;
    if let Some(existing) = forwards.get_mut(&peer_id) {
        *existing.target_relay.write().await = req.relay_url.clone();
        *existing.target_direct.write().await = direct_addrs;
        existing.record.relay_url = req.relay_url;
        return Ok(Json(existing.record.clone()));
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let listen_addr = listener
        .local_addr()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let target_relay = Arc::new(RwLock::new(req.relay_url.clone()));
    let target_direct = Arc::new(RwLock::new(direct_addrs));
    let cached_conn: Arc<Mutex<Option<Connection>>> = Arc::new(Mutex::new(None));

    let endpoint = state.endpoint.clone();
    let dial_timeout = state.dial_timeout;
    let relay_ref = target_relay.clone();
    let direct_ref = target_direct.clone();
    let conn_ref = cached_conn.clone();

    let task = tokio::spawn(async move {
        loop {
            let Ok((tcp, _)) = listener.accept().await else {
                break;
            };
            let ep = endpoint.clone();
            let relay_ref = relay_ref.clone();
            let direct_ref = direct_ref.clone();
            let conn_ref = conn_ref.clone();
            tokio::spawn(async move {
                let stream_pair = match get_or_dial_device(&ep, peer_id, &relay_ref, &direct_ref, &conn_ref, dial_timeout).await {
                    Ok(c) => match c.open_bi().await {
                        Ok(pair) => Ok((c, pair)),
                        Err(_) => {
                            *conn_ref.lock().await = None;
                            match get_or_dial_device(&ep, peer_id, &relay_ref, &direct_ref, &conn_ref, dial_timeout).await {
                                Ok(fresh) => fresh.open_bi().await.map(|pair| (fresh, pair)).map_err(anyhow::Error::from),
                                Err(err) => Err(err),
                            }
                        }
                    },
                    Err(err) => Err(err),
                };
                match stream_pair {
                    Ok((conn, (send, recv))) => {
                        if let Err(err) = bridge_tcp_and_quic(tcp, send, recv).await {
                            debug!(peer = %peer_id, error = %err, "dial bridge closed with error");
                        }
                        if conn.close_reason().is_some() {
                            let mut guard = conn_ref.lock().await;
                            if guard.as_ref().is_some_and(|cur| cur.stable_id() == conn.stable_id()) {
                                *guard = None;
                            }
                        }
                    }
                    Err(err) => {
                        debug!(peer = %peer_id, error = %err, "failed to open tunnel stream");
                        *conn_ref.lock().await = None;
                    }
                }
            });
        }
    });

    let record = ForwardRecord {
        endpoint_id: peer_id.to_string(),
        listen_addr: listen_addr.to_string(),
        relay_url: req.relay_url,
    };
    forwards.insert(
        peer_id,
        ActiveForward {
            record: record.clone(),
            target_relay,
            target_direct,
            cached_conn,
            task,
        },
    );
    Ok(Json(record))
}

async fn get_or_dial_device(
    endpoint: &Endpoint,
    peer_id: EndpointId,
    relay_ref: &RwLock<Option<String>>,
    direct_ref: &RwLock<Vec<SocketAddr>>,
    conn_ref: &Mutex<Option<Connection>>,
    dial_timeout: Duration,
) -> Result<Connection> {
    let mut guard = conn_ref.lock().await;
    if let Some(existing) = guard.as_ref()
        && existing.close_reason().is_none()
    {
        return Ok(existing.clone());
    }
    let relay_url = relay_ref.read().await.clone();
    let direct_addrs = direct_ref.read().await.clone();
    let addr = build_endpoint_addr(peer_id, relay_url.as_deref(), &direct_addrs)?;
    let conn = tokio::time::timeout(dial_timeout, endpoint.connect(addr, ALPN_DEVICE))
        .await
        .map_err(|_| anyhow::anyhow!("timed out dialing {peer_id}"))??;
    *guard = Some(conn.clone());
    Ok(conn)
}

async fn dial_delete_forward(
    State(state): State<Arc<DialState>>,
    headers: HeaderMap,
    Path(raw_id): Path<String>,
) -> Result<StatusCode, StatusCode> {
    check_admin_auth(&headers, &state.admin_token)?;
    let peer_id = EndpointId::from_str(raw_id.trim()).map_err(|_| StatusCode::BAD_REQUEST)?;
    let mut forwards = state.forwards.lock().await;
    if let Some(fwd) = forwards.remove(&peer_id) {
        fwd.task.abort();
        if let Some(conn) = fwd.cached_conn.lock().await.take() {
            conn.close(0u32.into(), b"forward_removed");
        }
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(StatusCode::NOT_FOUND)
    }
}

async fn dial_network_change(
    State(state): State<Arc<DialState>>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    check_admin_auth(&headers, &state.admin_token)?;
    state.endpoint.network_change().await;
    Ok(StatusCode::NO_CONTENT)
}

async fn dial_shutdown(
    State(state): State<Arc<DialState>>,
    headers: HeaderMap,
) -> Result<StatusCode, StatusCode> {
    check_admin_auth(&headers, &state.admin_token)?;
    state.shutdown.notify_waiters();
    Ok(StatusCode::ACCEPTED)
}

async fn shutdown_signal() -> Result<()> {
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
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Barrier;
    use tracing_subscriber::fmt::MakeWriter;

    struct BlockingWriter {
        gate: Arc<Barrier>,
        blocked_once: bool,
    }

    impl Write for BlockingWriter {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            if !self.blocked_once {
                self.blocked_once = true;
                self.gate.wait();
            }
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn non_blocking_writer_drops_excess_instead_of_blocking_callers() {
        let gate = Arc::new(Barrier::new(2));
        let writer = NonBlockingWriter::spawn(BlockingWriter {
            gate: gate.clone(),
            blocked_once: false,
        });
        for i in 0..(LOG_CHANNEL_CAPACITY * 4) {
            let mut guard = writer.make_writer();
            writeln!(guard, "line-{i}").unwrap();
        }
        gate.wait();
    }
}
