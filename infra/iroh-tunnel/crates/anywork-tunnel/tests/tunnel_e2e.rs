use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

struct ChildGuard(Child);

impl Drop for ChildGuard {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn spawn_and_read_ready(mut cmd: Command) -> (ChildGuard, Value) {
    cmd.stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = cmd.spawn().expect("spawn anywork-tunnel");
    let stdout = child.stdout.take().expect("stdout pipe");
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    reader.read_line(&mut line).expect("read ready event line");
    let ready: Value = serde_json::from_str(line.trim())
        .unwrap_or_else(|err| panic!("invalid ready json `{line}`: {err}"));
    assert_eq!(ready["event"], "ready");
    (ChildGuard(child), ready)
}

async fn start_mock_http_server(label: &'static str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                if n == 0 {
                    return;
                }
                let body = format!("{label}:{n}");
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    addr.to_string()
}

#[tokio::test]
async fn host_and_dial_enforce_allowlist_hot_update_and_revocation() {
    let bin = env!("CARGO_BIN_EXE_anywork-tunnel");
    let temp = std::env::temp_dir().join(format!("anywork-tunnel-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&temp);
    std::fs::create_dir_all(&temp).unwrap();

    let host_key = temp.join("host.key");
    let client_key = temp.join("client.key");
    let device_target = start_mock_http_server("device-ok").await;
    let gateway_target = start_mock_http_server("gateway-ok").await;

    // 1. Start dialer first so we know its persistent EndpointId.
    let mut dial_cmd = Command::new(bin);
    dial_cmd
        .args(["dial", "--key-file"])
        .arg(&client_key)
        .args(["--disable-relay", "--dial-timeout-secs", "3"]);
    let (_dial_guard, dial_ready) = spawn_and_read_ready(dial_cmd);
    let client_id = dial_ready["endpointId"].as_str().unwrap().to_string();
    let dial_admin = dial_ready["adminAddr"].as_str().unwrap().to_string();
    let dial_token = dial_ready["generatedAdminToken"].as_str().unwrap().to_string();

    // 2. Start host with EMPTY allowlist.
    let mut host_cmd = Command::new(bin);
    host_cmd
        .args(["host", "--key-file"])
        .arg(&host_key)
        .args([
            "--device-target",
            &device_target,
            "--gateway-target",
            &gateway_target,
            "--disable-relay",
        ]);
    let (_host_guard, host_ready) = spawn_and_read_ready(host_cmd);
    let host_id = host_ready["endpointId"].as_str().unwrap().to_string();
    let host_admin = host_ready["adminAddr"].as_str().unwrap().to_string();
    let host_token = host_ready["generatedAdminToken"].as_str().unwrap().to_string();
    let direct_addrs: Vec<String> = host_ready["directAddrs"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v.as_str().map(ToString::to_string))
        .collect();
    assert!(!direct_addrs.is_empty(), "host should report direct loopback/LAN addrs");

    let http = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(4))
        .build()
        .unwrap();

    // Admin endpoint rejects unauthorized callers.
    let unauth = http
        .get(format!("http://{host_admin}/health"))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), 401);

    // Register local forward on dialer.
    let fwd: Value = http
        .post(format!("http://{dial_admin}/forwards"))
        .bearer_auth(&dial_token)
        .json(&serde_json::json!({
            "endpointId": host_id,
            "directAddrs": direct_addrs,
        }))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let fwd_addr = fwd["listenAddr"].as_str().unwrap().to_string();

    // 3. Unauthorized peer is rejected before reaching device_target.
    let rejected = http.get(format!("http://{fwd_addr}/ping")).send().await;
    assert!(rejected.is_err(), "unauthorized client should not receive HTTP 200");

    // 4. Hot-update allowlist on host to permit client_id without restart.
    let updated: Value = http
        .put(format!("http://{host_admin}/policy"))
        .bearer_auth(&host_token)
        .json(&serde_json::json!({
            "devicePeers": [client_id],
            "gatewayPeers": [],
            "gatewayEnabled": false,
        }))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(updated["devicePeerCount"], 1);

    // 5. Authorized peer reaches device_target cleanly.
    let body = http
        .get(format!("http://{fwd_addr}/hello"))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(body.starts_with("device-ok:"), "unexpected body: {body}");

    // 6. Revoking client_id drops active connection immediately.
    let revoked: Value = http
        .put(format!("http://{host_admin}/policy"))
        .bearer_auth(&host_token)
        .json(&serde_json::json!({
            "devicePeers": [],
            "gatewayPeers": [],
            "gatewayEnabled": false,
        }))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(revoked["devicePeerCount"], 0);
    assert!(revoked["revokedConnections"].as_u64().unwrap() >= 1);

    let after_revoke = http.get(format!("http://{fwd_addr}/hello")).send().await;
    assert!(after_revoke.is_err(), "revoked client should fail");

    let _ = std::fs::remove_dir_all(&temp);
}
