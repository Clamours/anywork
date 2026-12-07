use std::collections::BTreeMap;
use tunnel_core::is_valid_endpoint_key;

/// Maximum raw HTTP/1.1 request header block read before rejecting with 431.
pub const MAX_HEADER_BYTES: usize = 64 * 1024;

/// Maximum buffered webhook body when holding a request for an offline host (1 MiB).
pub const MAX_HELD_WEBHOOK_BODY_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RouteTarget {
    Healthz,
    Webhook {
        endpoint_key: String,
        hook_id: String,
        token: String,
        rewritten_path: String,
        delivery_id: String,
    },
    Subdomain {
        endpoint_key: String,
    },
}

#[derive(Debug, Clone)]
pub struct ParsedHead {
    pub method: String,
    pub path: String,
    pub version_minor: u8,
    pub host: Option<String>,
    pub headers: Vec<(String, String)>,
    pub header_end: usize,
    pub is_upgrade: bool,
    pub content_length: Option<usize>,
    pub is_chunked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParseHeadError {
    Incomplete,
    TooLarge,
    Invalid(String),
}

pub fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 4)
}

pub fn parse_http_head(buf: &[u8]) -> Result<ParsedHead, ParseHeadError> {
    let Some(header_end) = find_header_end(buf) else {
        if buf.len() > MAX_HEADER_BYTES {
            return Err(ParseHeadError::TooLarge);
        }
        return Err(ParseHeadError::Incomplete);
    };
    if header_end > MAX_HEADER_BYTES {
        return Err(ParseHeadError::TooLarge);
    }

    let mut header_slots = [httparse::EMPTY_HEADER; 128];
    let mut req = httparse::Request::new(&mut header_slots);
    match req.parse(&buf[..header_end]) {
        Ok(httparse::Status::Complete(_)) => {}
        Ok(httparse::Status::Partial) => return Err(ParseHeadError::Incomplete),
        Err(err) => return Err(ParseHeadError::Invalid(err.to_string())),
    }

    let method = req
        .method
        .ok_or_else(|| ParseHeadError::Invalid("missing HTTP method".into()))?
        .to_string();
    let path = req
        .path
        .ok_or_else(|| ParseHeadError::Invalid("missing HTTP path".into()))?
        .to_string();
    let version_minor = req.version.unwrap_or(1);

    let mut host = None;
    let mut has_upgrade = false;
    let mut has_connection_upgrade = false;
    let mut content_length = None;
    let mut is_chunked = false;
    let mut headers = Vec::with_capacity(req.headers.len());

    for h in req.headers {
        let name = h.name.to_string();
        let value = String::from_utf8_lossy(h.value).trim().to_string();
        if name.eq_ignore_ascii_case("host") && host.is_none() {
            host = Some(value.clone());
        } else if name.eq_ignore_ascii_case("upgrade") && !value.is_empty() {
            has_upgrade = true;
        } else if name.eq_ignore_ascii_case("connection")
            && value
                .split(',')
                .any(|part| part.trim().eq_ignore_ascii_case("upgrade"))
        {
            has_connection_upgrade = true;
        } else if name.eq_ignore_ascii_case("content-length") {
            let parsed = value
                .parse::<usize>()
                .map_err(|_| ParseHeadError::Invalid("invalid Content-Length".into()))?;
            if let Some(prev) = content_length
                && prev != parsed
            {
                return Err(ParseHeadError::Invalid("conflicting Content-Length headers".into()));
            }
            content_length = Some(parsed);
        } else if name.eq_ignore_ascii_case("transfer-encoding")
            && value.to_ascii_lowercase().contains("chunked")
        {
            is_chunked = true;
        }
        headers.push((name, value));
    }

    Ok(ParsedHead {
        method,
        path,
        version_minor,
        host,
        headers,
        header_end,
        is_upgrade: has_upgrade && has_connection_upgrade,
        content_length,
        is_chunked,
    })
}

pub fn strip_host_port(host: &str) -> &str {
    let trimmed = host.trim();
    if let Some(rest) = trimmed.strip_prefix('[') {
        rest.split(']').next().unwrap_or(trimmed)
    } else {
        trimmed.split(':').next().unwrap_or(trimmed)
    }
}

pub fn resolve_route_target(
    head: &ParsedHead,
    base_domain: &str,
    generated_delivery_id: impl FnOnce() -> String,
) -> Option<RouteTarget> {
    if head.path == "/healthz" {
        return Some(RouteTarget::Healthz);
    }

    // Webhook forwarding path: /v1/hooks/:endpointKey/:hookId/:token[?query]
    if let Some(rest) = head.path.strip_prefix("/v1/hooks/") {
        let (path_part, query_part) = match rest.split_once('?') {
            Some((p, q)) => (p, Some(q)),
            None => (rest, None),
        };
        let mut segments = path_part.splitn(4, '/');
        let endpoint_key = segments.next()?;
        let hook_id = segments.next()?;
        let token = segments.next()?;
        if segments.next().is_some()
            || !is_valid_endpoint_key(endpoint_key)
            || hook_id.is_empty()
            || token.is_empty()
        {
            return None;
        }
        let rewritten_path = match query_part {
            Some(q) => format!("/api/hooks/{hook_id}/{token}?{q}"),
            None => format!("/api/hooks/{hook_id}/{token}"),
        };
        // Never trust sender-supplied `x-t3-relay-delivery-id`; generate a fresh ID on ingress.
        return Some(RouteTarget::Webhook {
            endpoint_key: endpoint_key.to_string(),
            hook_id: hook_id.to_string(),
            token: token.to_string(),
            rewritten_path,
            delivery_id: generated_delivery_id(),
        });
    }

    // Subdomain routing: <endpointKey>.<base_domain>
    let host = strip_host_port(head.host.as_deref()?).to_ascii_lowercase();
    let suffix = format!(".{}", base_domain.trim().trim_start_matches('.').to_ascii_lowercase());
    let label = host.strip_suffix(&suffix)?;
    if label.contains('.') || !is_valid_endpoint_key(label) {
        return None;
    }
    Some(RouteTarget::Subdomain {
        endpoint_key: label.to_string(),
    })
}

fn is_dropped_webhook_header(lower: &str) -> bool {
    matches!(
        lower,
        "cookie"
            | "x-real-ip"
            | "x-t3-relay-delivery-id"
            | "x-t3-relay-received-at"
            | "x-t3-relay-delivery"
            | "x-anywork-gateway-channel"
            | "x-anywork-internal-token"
            | "traceparent"
            | "tracestate"
            | "b3"
            | "te"
    ) || lower.starts_with("proxy-")
        || lower.starts_with("cf-")
        || lower.starts_with("x-forwarded-")
        || lower.starts_with("x-b3-")
}

/// Re-encodes the HTTP/1.1 request head for forwarding over a single QUIC stream.
/// Forces `Connection: close` for non-Upgrade requests so each QUIC stream maps 1:1 to a request.
pub fn serialize_forwarded_head(
    head: &ParsedHead,
    override_path: Option<&str>,
    extra_headers: &[(&str, &str)],
    scrub_webhook_headers: bool,
) -> Vec<u8> {
    let target_path = override_path.unwrap_or(&head.path);
    let mut out = Vec::with_capacity(head.header_end + 128);
    out.extend_from_slice(head.method.as_bytes());
    out.push(b' ');
    out.extend_from_slice(target_path.as_bytes());
    out.extend_from_slice(format!(" HTTP/1.{}\r\n", head.version_minor).as_bytes());

    let extra_keys: Vec<String> = extra_headers.iter().map(|(k, _)| k.to_ascii_lowercase()).collect();

    for (name, value) in &head.headers {
        let lower = name.to_ascii_lowercase();
        if !head.is_upgrade && (lower == "connection" || lower == "keep-alive" || lower == "proxy-connection") {
            continue;
        }
        if lower == "x-anywork-gateway-channel" {
            continue;
        }
        if scrub_webhook_headers && is_dropped_webhook_header(&lower) {
            continue;
        }
        if extra_keys.iter().any(|ek| ek == &lower) {
            continue;
        }
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(b": ");
        out.extend_from_slice(value.as_bytes());
        out.extend_from_slice(b"\r\n");
    }

    if !head.is_upgrade {
        out.extend_from_slice(b"Connection: close\r\n");
    }
    for (k, v) in extra_headers {
        out.extend_from_slice(k.as_bytes());
        out.extend_from_slice(b": ");
        out.extend_from_slice(v.as_bytes());
        out.extend_from_slice(b"\r\n");
    }
    out.extend_from_slice(b"\r\n");
    out
}

pub fn headers_to_hold_map(headers: &[(String, String)]) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for (name, value) in headers {
        let lower = name.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "host" | "connection" | "keep-alive" | "transfer-encoding" | "content-length" | "proxy-connection"
        ) || is_dropped_webhook_header(&lower)
        {
            continue;
        }
        map.entry(lower)
            .and_modify(|existing: &mut String| {
                existing.push_str(", ");
                existing.push_str(value);
            })
            .or_insert_with(|| value.clone());
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_webhook_path_and_rewrites_query() {
        let raw = b"POST /v1/hooks/0123456789abcdef/hook_1/tok_secret?foo=bar HTTP/1.1\r\nHost: api.connect.anywork.im\r\nContent-Length: 2\r\n\r\n{}";
        let head = parse_http_head(raw).unwrap();
        let route = resolve_route_target(&head, "connect.anywork.im", || "deliv-1".into()).unwrap();
        assert_eq!(
            route,
            RouteTarget::Webhook {
                endpoint_key: "0123456789abcdef".into(),
                hook_id: "hook_1".into(),
                token: "tok_secret".into(),
                rewritten_path: "/api/hooks/hook_1/tok_secret?foo=bar".into(),
                delivery_id: "deliv-1".into(),
            }
        );
    }

    #[test]
    fn resolves_subdomain_and_rejects_nested_or_invalid() {
        let valid = b"GET /api/guest/history?share=abc HTTP/1.1\r\nHost: 0123456789abcdef.connect.anywork.im:443\r\n\r\n";
        let head = parse_http_head(valid).unwrap();
        assert_eq!(
            resolve_route_target(&head, "connect.anywork.im", || "x".into()),
            Some(RouteTarget::Subdomain {
                endpoint_key: "0123456789abcdef".into(),
            })
        );

        let nested = b"GET / HTTP/1.1\r\nHost: evil.0123456789abcdef.connect.anywork.im\r\n\r\n";
        let head = parse_http_head(nested).unwrap();
        assert_eq!(resolve_route_target(&head, "connect.anywork.im", || "x".into()), None);

        let bad_key = b"GET / HTTP/1.1\r\nHost: nothex!.connect.anywork.im\r\n\r\n";
        let head = parse_http_head(bad_key).unwrap();
        assert_eq!(resolve_route_target(&head, "connect.anywork.im", || "x".into()), None);
    }

    #[test]
    fn preserves_websocket_upgrade_and_closes_plain_http() {
        let plain = b"GET /test HTTP/1.1\r\nHost: 0123456789abcdef.connect.anywork.im\r\nConnection: keep-alive\r\n\r\n";
        let head = parse_http_head(plain).unwrap();
        assert!(!head.is_upgrade);
        let serialized = String::from_utf8(serialize_forwarded_head(&head, None, &[], false)).unwrap();
        assert!(serialized.contains("Connection: close\r\n"));
        assert!(!serialized.contains("keep-alive"));

        let ws = b"GET /ws HTTP/1.1\r\nHost: 0123456789abcdef.connect.anywork.im\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n";
        let head = parse_http_head(ws).unwrap();
        assert!(head.is_upgrade);
        let serialized = String::from_utf8(serialize_forwarded_head(&head, None, &[], false)).unwrap();
        assert!(serialized.contains("Connection: Upgrade\r\n"));
        assert!(serialized.contains("Upgrade: websocket\r\n"));
        assert!(!serialized.contains("Connection: close"));
    }

    #[test]
    fn rejects_conflicting_content_length() {
        let raw = b"POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 5\r\nContent-Length: 10\r\n\r\n";
        assert!(matches!(parse_http_head(raw), Err(ParseHeadError::Invalid(_))));
    }
}
