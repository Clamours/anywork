use std::collections::HashSet;
use std::fs;
use std::io::{self, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use std::path::Path;
use std::str::FromStr;

use anyhow::{Context, Result, bail};
use iroh::endpoint::{RecvStream, SendStream, presets};
use iroh::{Endpoint, EndpointAddr, EndpointId, RelayConfig, RelayMap, RelayMode, RelayUrl, SecretKey};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use tracing::{info, warn};
use url::Url;

/// ALPN for authenticated owner devices (Desktop / Mobile).
pub const ALPN_DEVICE: &[u8] = b"anywork/http-device/1";

/// ALPN for the AnyWork Edge HTTP Gateway (guest links, webhooks, optional hosted web).
pub const ALPN_GATEWAY: &[u8] = b"anywork/http-gateway/1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TunnelChannel {
    Device,
    Gateway,
}

impl TunnelChannel {
    pub fn from_alpn(alpn: &[u8]) -> Option<Self> {
        if alpn == ALPN_DEVICE {
            Some(Self::Device)
        } else if alpn == ALPN_GATEWAY {
            Some(Self::Gateway)
        } else {
            None
        }
    }

    pub fn alpn(self) -> &'static [u8] {
        match self {
            Self::Device => ALPN_DEVICE,
            Self::Gateway => ALPN_GATEWAY,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PeerAllowlist {
    pub device_peers: HashSet<EndpointId>,
    pub gateway_peers: HashSet<EndpointId>,
    pub gateway_enabled: bool,
}

impl PeerAllowlist {
    pub fn authorize(&self, alpn: &[u8], remote: &EndpointId) -> Option<TunnelChannel> {
        match TunnelChannel::from_alpn(alpn)? {
            TunnelChannel::Device => self.device_peers.contains(remote).then_some(TunnelChannel::Device),
            TunnelChannel::Gateway => (self.gateway_enabled && self.gateway_peers.contains(remote))
                .then_some(TunnelChannel::Gateway),
        }
    }

    pub fn is_channel_peer_allowed(&self, channel: TunnelChannel, remote: &EndpointId) -> bool {
        match channel {
            TunnelChannel::Device => self.device_peers.contains(remote),
            TunnelChannel::Gateway => self.gateway_enabled && self.gateway_peers.contains(remote),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PolicyUpdate {
    pub device_peers: Vec<String>,
    pub gateway_peers: Vec<String>,
    pub gateway_enabled: bool,
}

impl PolicyUpdate {
    pub fn into_allowlist(self) -> Result<PeerAllowlist> {
        let mut device_peers = HashSet::with_capacity(self.device_peers.len());
        for raw in self.device_peers {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let id = EndpointId::from_str(trimmed)
                .with_context(|| format!("invalid device endpointId: {trimmed}"))?;
            device_peers.insert(id);
        }

        let mut gateway_peers = HashSet::with_capacity(self.gateway_peers.len());
        for raw in self.gateway_peers {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let id = EndpointId::from_str(trimmed)
                .with_context(|| format!("invalid gateway endpointId: {trimmed}"))?;
            gateway_peers.insert(id);
        }

        Ok(PeerAllowlist {
            device_peers,
            gateway_peers,
            gateway_enabled: self.gateway_enabled,
        })
    }
}

#[derive(Debug, Clone)]
pub struct EndpointOptions {
    pub secret_key: SecretKey,
    pub alpns: Vec<Vec<u8>>,
    pub relay_urls: Vec<String>,
    pub relay_auth_token: Option<String>,
    pub disable_relay: bool,
    pub udp_port: Option<u16>,
}

/// Loads a persisted 32-byte hex Ed25519 secret key or atomically generates a new one.
pub fn load_or_create_secret_key(path: &Path) -> Result<SecretKey> {
    if path.exists() {
        let raw = fs::read_to_string(path)
            .with_context(|| format!("failed to read secret key file {}", path.display()))?;
        let trimmed = raw.trim();
        let bytes = hex::decode(trimmed)
            .with_context(|| format!("invalid hex in secret key file {}", path.display()))?;
        let arr: [u8; 32] = bytes
            .try_into()
            .map_err(|_| anyhow::anyhow!("secret key must be exactly 32 bytes"))?;
        return Ok(SecretKey::from_bytes(&arr));
    }

    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)
            .with_context(|| format!("failed to create key directory {}", parent.display()))?;
    }

    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    let key = SecretKey::from_bytes(&bytes);
    let encoded = format!("{}\n", hex::encode(key.to_bytes()));

    let tmp_path = path.with_extension(format!("tmp-{}", std::process::id()));
    {
        let mut file = fs::File::create(&tmp_path)
            .with_context(|| format!("failed to create temporary key file {}", tmp_path.display()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        file.write_all(encoded.as_bytes())?;
        file.sync_all()?;
    }
    fs::rename(&tmp_path, path)
        .with_context(|| format!("failed to persist secret key to {}", path.display()))?;

    Ok(key)
}

/// Generates a random 32-byte hex token suitable for local loopback admin authentication.
pub fn generate_random_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    hex::encode(bytes)
}

/// Constant-time comparison for Bearer tokens.
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    ab.len() == bb.len() && bool::from(ab.ct_eq(bb))
}

/// Validates an `Authorization: Bearer <token>` header against `expected`.
pub fn authorize_bearer(header_value: Option<&str>, expected: &str) -> bool {
    let Some(raw) = header_value else {
        return false;
    };
    let Some(token) = raw.strip_prefix("Bearer ").or_else(|| raw.strip_prefix("bearer ")) else {
        return false;
    };
    constant_time_eq(token.trim(), expected)
}

pub fn parse_relay_mode(
    relay_urls: &[String],
    relay_auth_token: Option<&str>,
    disable_relay: bool,
) -> Result<RelayMode> {
    if disable_relay {
        return Ok(RelayMode::Disabled);
    }
    let cleaned: Vec<&str> = relay_urls
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
    if cleaned.is_empty() {
        return Ok(RelayMode::Default);
    }

    let mut configs = Vec::with_capacity(cleaned.len());
    for raw in cleaned {
        let url = RelayUrl::from_str(raw)
            .with_context(|| format!("invalid relay URL: {raw}"))?;
        let mut config = RelayConfig::from(url);
        if let Some(token) = relay_auth_token.map(str::trim).filter(|t| !t.is_empty()) {
            config = config.with_auth_token(token);
        }
        configs.push(config);
    }

    let map = RelayMap::from_iter(configs);
    Ok(RelayMode::Custom(map))
}

fn is_loopback_host(host: &str) -> bool {
    let bare = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.');
    if bare.eq_ignore_ascii_case("localhost") || bare.to_ascii_lowercase().ends_with(".localhost") {
        return true;
    }
    IpAddr::from_str(bare).is_ok_and(|ip| ip.is_loopback())
}

fn split_no_proxy_entry(entry: &str) -> (&str, Option<u16>) {
    if let Some(rest) = entry.strip_prefix('[')
        && let Some((host, tail)) = rest.split_once(']')
    {
        let port = tail.strip_prefix(':').and_then(|p| p.parse::<u16>().ok());
        return (host, port);
    }
    if entry.matches(':').count() == 1
        && let Some((host, port_str)) = entry.rsplit_once(':')
        && let Ok(port) = port_str.parse::<u16>()
    {
        return (host, Some(port));
    }
    (entry, None)
}

fn host_matches_no_proxy(host: &str, port: Option<u16>, no_proxy: &str) -> bool {
    let target_host = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if is_loopback_host(&target_host) {
        return true;
    }
    for raw in no_proxy.split(|c: char| c == ',' || c.is_ascii_whitespace()) {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed == "*" {
            return true;
        }
        let (pattern_host, pattern_port) = split_no_proxy_entry(trimmed);
        if let Some(expected_port) = pattern_port
            && port != Some(expected_port)
        {
            continue;
        }
        let pattern = pattern_host
            .trim_start_matches('.')
            .trim_end_matches('.')
            .to_ascii_lowercase();
        if pattern.is_empty() {
            continue;
        }
        if target_host == pattern {
            return true;
        }
        if IpAddr::from_str(&pattern).is_err()
            && target_host.len() > pattern.len()
            && target_host.ends_with(&pattern)
            && target_host.as_bytes()[target_host.len() - pattern.len() - 1] == b'.'
        {
            return true;
        }
    }
    false
}

fn parse_http_proxy_url(env_var: &str, raw: &str) -> Option<Url> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = if !trimmed.contains("://")
        && let Some((host, port)) = trimmed.rsplit_once(':')
        && !host.is_empty()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        && port.parse::<u16>().is_ok()
    {
        format!("http://{trimmed}")
    } else {
        trimmed.to_owned()
    };
    let parsed = match Url::parse(&candidate) {
        Ok(url) => url,
        Err(_) => {
            warn!(env_var, "ignoring invalid proxy URL for iroh relay");
            return None;
        }
    };
    match parsed.scheme() {
        "http" | "https" if parsed.host_str().is_some() => Some(parsed),
        scheme => {
            warn!(
                env_var,
                scheme, "ignoring unsupported proxy URL scheme for iroh relay"
            );
            None
        }
    }
}

/// Resolves an HTTP(S) proxy URL for Iroh relay connections while preferring `HTTPS_PROXY` for
/// HTTPS relays, honoring `NO_PROXY`/`no_proxy`, and always bypassing loopback relay addresses.
pub fn resolve_relay_proxy_url<F>(relay_urls: &[String], get_env: F) -> Option<Url>
where
    F: Fn(&str) -> Option<String>,
{
    let no_proxy = get_env("no_proxy")
        .filter(|v| !v.trim().is_empty())
        .or_else(|| get_env("NO_PROXY"))
        .unwrap_or_default();

    let cleaned: Vec<&str> = relay_urls
        .iter()
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();

    let target_is_https = if cleaned.is_empty() {
        if no_proxy
            .split(|c: char| c == ',' || c.is_ascii_whitespace())
            .any(|entry| entry.trim() == "*")
        {
            return None;
        }
        true
    } else {
        let mut selected_https: Option<bool> = None;
        for raw in cleaned {
            let Ok(parsed) = Url::parse(raw) else {
                selected_https = Some(true);
                break;
            };
            let Some(host) = parsed.host_str() else {
                continue;
            };
            if host_matches_no_proxy(host, parsed.port_or_known_default(), &no_proxy) {
                continue;
            }
            selected_https = Some(matches!(parsed.scheme(), "https" | "wss"));
            break;
        }
        selected_https?
    };

    let candidates: &[&str] = if target_is_https {
        &["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"]
    } else {
        &["HTTP_PROXY", "http_proxy"]
    };
    for var in candidates {
        if let Some(raw) = get_env(var)
            && !raw.trim().is_empty()
        {
            return parse_http_proxy_url(var, &raw);
        }
    }
    None
}

pub async fn bind_endpoint(opts: EndpointOptions) -> Result<Endpoint> {
    let relay_mode = parse_relay_mode(
        &opts.relay_urls,
        opts.relay_auth_token.as_deref(),
        opts.disable_relay,
    )?;

    // Use `presets::Minimal` so self-hosted nodes never publish identities to public n0 pkarr DNS.
    let mut builder = Endpoint::builder(presets::Minimal)
        .secret_key(opts.secret_key)
        .relay_mode(relay_mode);

    if !opts.disable_relay
        && let Some(proxy_url) = resolve_relay_proxy_url(&opts.relay_urls, |k| std::env::var(k).ok())
    {
        info!(
            proxy_scheme = proxy_url.scheme(),
            proxy_host = ?proxy_url.host_str(),
            proxy_port = ?proxy_url.port_or_known_default(),
            "using HTTP(S) proxy for iroh relay transport"
        );
        builder = builder.proxy_url(proxy_url);
    }

    if !opts.alpns.is_empty() {
        builder = builder.alpns(opts.alpns);
    }

    if let Some(port) = opts.udp_port {
        builder = builder.bind_addr(SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, port)))?;
    }

    let endpoint = builder.bind().await.context("failed to bind iroh endpoint")?;
    Ok(endpoint)
}

/// Builds an `EndpointAddr` from a peer `EndpointId` with optional relay URL and direct socket hints.
pub fn build_endpoint_addr(
    endpoint_id: EndpointId,
    relay_url: Option<&str>,
    direct_addrs: &[SocketAddr],
) -> Result<EndpointAddr> {
    let mut addr = EndpointAddr::new(endpoint_id);
    if let Some(raw) = relay_url.map(str::trim).filter(|s| !s.is_empty()) {
        let parsed = RelayUrl::from_str(raw)
            .with_context(|| format!("invalid target relay URL: {raw}"))?;
        addr = addr.with_relay_url(parsed);
    }
    for sock in direct_addrs {
        addr = addr.with_ip_addr(*sock);
    }
    Ok(addr)
}

/// Validates a host's opaque routing key (16-64 lowercase hex characters).
pub fn is_valid_endpoint_key(key: &str) -> bool {
    (16..=64).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Bridges a bidirectional QUIC stream and a TCP stream until both sides EOF or either errors.
pub async fn bridge_tcp_and_quic(
    tcp: TcpStream,
    mut send: SendStream,
    mut recv: RecvStream,
) -> io::Result<(u64, u64)> {
    let _ = tcp.set_nodelay(true);
    let (mut tcp_read, mut tcp_write) = tcp.into_split();

    let tcp_to_quic = async {
        let n = tokio::io::copy(&mut tcp_read, &mut send).await?;
        let _ = send.finish();
        Ok::<u64, io::Error>(n)
    };

    let quic_to_tcp = async {
        let n = tokio::io::copy(&mut recv, &mut tcp_write).await?;
        let _ = tcp_write.shutdown().await;
        Ok::<u64, io::Error>(n)
    };

    tokio::try_join!(tcp_to_quic, quic_to_tcp)
}

/// Bridges a TCP stream where `prefix` bytes have already been read and must be sent first over QUIC.
pub async fn bridge_prefixed_tcp_and_quic(
    prefix: &[u8],
    tcp: TcpStream,
    mut send: SendStream,
    mut recv: RecvStream,
) -> io::Result<(u64, u64)> {
    let _ = tcp.set_nodelay(true);
    let (mut tcp_read, mut tcp_write) = tcp.into_split();

    let tcp_to_quic = async {
        if !prefix.is_empty() {
            send.write_all(prefix).await?;
        }
        let n = tokio::io::copy(&mut tcp_read, &mut send).await?;
        let _ = send.finish();
        Ok::<u64, io::Error>(prefix.len() as u64 + n)
    };

    let quic_to_tcp = async {
        let n = tokio::io::copy(&mut recv, &mut tcp_write).await?;
        let _ = tcp_write.shutdown().await;
        Ok::<u64, io::Error>(n)
    };

    tokio::try_join!(tcp_to_quic, quic_to_tcp)
}

/// Emits a single-line NDJSON event to stdout and flushes immediately.
pub fn emit_stdout_event<T: Serialize>(event: &T) -> Result<()> {
    let line = serde_json::to_string(event)?;
    let mut out = io::stdout().lock();
    out.write_all(line.as_bytes())?;
    out.write_all(b"\n")?;
    out.flush()?;
    Ok(())
}

/// Ensures an admin bind address is strictly loopback so local control APIs are never exposed externally.
pub fn ensure_loopback(addr: SocketAddr) -> Result<SocketAddr> {
    if !addr.ip().is_loopback() {
        bail!("admin address must be a loopback address, got {addr}");
    }
    Ok(addr)
}

#[cfg(test)]
mod tests {
    use super::resolve_relay_proxy_url;
    use std::collections::HashMap;

    fn env_map(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        move |key| map.get(key).cloned()
    }

    #[test]
    fn prefers_https_proxy_over_http_proxy_for_https_relays() {
        let relays = vec!["https://relay-sg.connect.anywork.im".to_owned()];
        let resolved = resolve_relay_proxy_url(
            &relays,
            env_map(&[
                ("HTTP_PROXY", "http://http-only.corp:8080"),
                ("HTTPS_PROXY", "http://user:pass@https-proxy.corp:8891"),
            ]),
        )
        .expect("expected proxy url");
        assert_eq!(resolved.as_str(), "http://user:pass@https-proxy.corp:8891/");
    }

    #[test]
    fn falls_back_to_http_proxy_and_bare_host_port() {
        let relays = vec!["https://relay-sg.connect.anywork.im".to_owned()];
        let resolved =
            resolve_relay_proxy_url(&relays, env_map(&[("http_proxy", "proxy.corp:8891")]))
                .expect("expected bare host:port proxy");
        assert_eq!(resolved.as_str(), "http://proxy.corp:8891/");
    }

    #[test]
    fn honors_no_proxy_and_always_bypasses_loopback() {
        let relays = vec!["https://relay-sg.connect.anywork.im".to_owned()];
        for no_proxy in [
            "*",
            "relay-sg.connect.anywork.im",
            ".connect.anywork.im",
            "connect.anywork.im",
            "connect.anywork.im:443",
        ] {
            let resolved = resolve_relay_proxy_url(
                &relays,
                env_map(&[
                    ("HTTPS_PROXY", "http://proxy.corp:8891"),
                    ("NO_PROXY", no_proxy),
                ]),
            );
            assert!(resolved.is_none(), "expected NO_PROXY={no_proxy} to bypass");
        }

        // Different port must not bypass.
        let different_port = resolve_relay_proxy_url(
            &relays,
            env_map(&[
                ("HTTPS_PROXY", "http://proxy.corp:8891"),
                ("NO_PROXY", "connect.anywork.im:8443"),
            ]),
        );
        assert!(different_port.is_some());

        // Loopback relays bypass even when NO_PROXY is unset.
        for local in ["http://127.0.0.1:3340", "http://localhost:3340", "http://[::1]:3340"] {
            let resolved = resolve_relay_proxy_url(
                &[local.to_owned()],
                env_map(&[("HTTP_PROXY", "http://proxy.corp:8891")]),
            );
            assert!(resolved.is_none(), "expected loopback {local} to bypass");
        }
    }

    #[test]
    fn ignores_unsupported_proxy_schemes() {
        let relays = vec!["https://relay-sg.connect.anywork.im".to_owned()];
        let resolved = resolve_relay_proxy_url(
            &relays,
            env_map(&[("HTTPS_PROXY", "socks5://proxy.corp:1080")]),
        );
        assert!(resolved.is_none());
    }
}
