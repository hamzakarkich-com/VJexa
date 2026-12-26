//! Zero-dependency local LAN WebSocket server (RFC 6455) for VJexa Mobile Remote.
//!
//! Uses only crates already present in `Cargo.toml` (`sha2`, `base64`, `serde`,
//! `serde_json`) so Windows MSI/Setup/MSIX builds stay lightweight and conflict-free.
//! Enforces per-session PIN authentication, constant-time token comparison,
//! bounded payload sizes, and a strict client cap.

use base64::Engine as _;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

pub const DEFAULT_REMOTE_PORT: u16 = 8787;
const MAX_CLIENTS: usize = 8;
const MAX_WS_FRAME_BYTES: usize = 64 * 1024;
const MAX_HTTP_HEADER_LINES: usize = 64;
const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
pub const REMOTE_COMMAND_EVENT: &str = "vjexa-remote-command";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteServerStatus {
    pub running: bool,
    pub port: u16,
    pub host_ips: Vec<String>,
    pub primary_ip: Option<String>,
    pub pin: String,
    pub ws_url: Option<String>,
    pub client_count: usize,
    pub error: Option<String>,
}

struct ClientHandle {
    id: u64,
    writer: Arc<Mutex<TcpStream>>,
}

struct RunningServer {
    port: u16,
    pin: String,
    host_ips: Vec<String>,
    primary_ip: Option<String>,
    shutdown: Arc<AtomicBool>,
    clients: Arc<Mutex<Vec<ClientHandle>>>,
    client_count: Arc<AtomicUsize>,
    next_client_id: Arc<AtomicUsize>,
    last_state_json: Arc<Mutex<Option<String>>>,
}

pub struct RemoteServerState {
    inner: Mutex<Option<RunningServer>>,
}

impl RemoteServerState {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
        }
    }

    pub fn status(&self) -> RemoteServerStatus {
        let guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => {
                return RemoteServerStatus {
                    running: false,
                    port: DEFAULT_REMOTE_PORT,
                    host_ips: Vec::new(),
                    primary_ip: None,
                    pin: String::new(),
                    ws_url: None,
                    client_count: 0,
                    error: Some("Remote server lock poisoned".to_string()),
                };
            }
        };
        let Some(srv) = guard.as_ref() else {
            return RemoteServerStatus {
                running: false,
                port: DEFAULT_REMOTE_PORT,
                host_ips: Vec::new(),
                primary_ip: None,
                pin: String::new(),
                ws_url: None,
                client_count: 0,
                error: None,
            };
        };
        let ws_url = srv
            .primary_ip
            .as_ref()
            .map(|ip| format!("ws://{}:{}/ws?token={}", ip, srv.port, srv.pin));
        RemoteServerStatus {
            running: true,
            port: srv.port,
            host_ips: srv.host_ips.clone(),
            primary_ip: srv.primary_ip.clone(),
            pin: srv.pin.clone(),
            ws_url,
            client_count: srv.client_count.load(Ordering::Relaxed),
            error: None,
        }
    }

    pub fn start(&self, app: AppHandle, requested_port: Option<u16>) -> Result<RemoteServerStatus, String> {
        let port = requested_port.unwrap_or(DEFAULT_REMOTE_PORT);
        if port < 1024 {
            return Err("Remote port must be between 1024 and 65535.".to_string());
        }

        // Stop any existing server cleanly before re-binding.
        let _ = self.stop();

        let listener = TcpListener::bind(("0.0.0.0", port))
            .map_err(|e| format!("Failed to bind remote server on port {}: {}", port, e))?;
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("Failed to configure listener: {}", e))?;

        let pin = generate_session_pin();
        let host_ips = detect_lan_ips();
        let primary_ip = host_ips.first().cloned();
        let shutdown = Arc::new(AtomicBool::new(false));
        let clients: Arc<Mutex<Vec<ClientHandle>>> = Arc::new(Mutex::new(Vec::new()));
        let client_count = Arc::new(AtomicUsize::new(0));
        let next_client_id = Arc::new(AtomicUsize::new(1));
        let last_state_json: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));

        let accept_shutdown = Arc::clone(&shutdown);
        let accept_clients = Arc::clone(&clients);
        let accept_count = Arc::clone(&client_count);
        let accept_next_id = Arc::clone(&next_client_id);
        let accept_state = Arc::clone(&last_state_json);
        let accept_pin = pin.clone();

        thread::spawn(move || {
            while !accept_shutdown.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((stream, _addr)) => {
                        // CRITICAL (Windows Winsock2): accepted sockets inherit non-blocking mode
                        // from the listener, causing immediate WouldBlock errors during handshake.
                        let _ = stream.set_nonblocking(false);
                        let _ = stream.set_nodelay(true);

                        if accept_count.load(Ordering::Relaxed) >= MAX_CLIENTS {
                            let _ = stream.shutdown(Shutdown::Both);
                            continue;
                        }
                        let client_id = accept_next_id.fetch_add(1, Ordering::Relaxed) as u64;
                        let pin_copy = accept_pin.clone();
                        let clients_copy = Arc::clone(&accept_clients);
                        let count_copy = Arc::clone(&accept_count);
                        let shutdown_copy = Arc::clone(&accept_shutdown);
                        let state_copy = Arc::clone(&accept_state);
                        let app_copy = app.clone();
                        thread::spawn(move || {
                            handle_connection(
                                client_id,
                                stream,
                                &pin_copy,
                                clients_copy,
                                count_copy,
                                shutdown_copy,
                                state_copy,
                                app_copy,
                            );
                        });
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(40));
                    }
                    Err(_) => {
                        thread::sleep(Duration::from_millis(80));
                    }
                }
            }
        });

        let mut guard = self
            .inner
            .lock()
            .map_err(|_| "Remote server lock poisoned".to_string())?;
        *guard = Some(RunningServer {
            port,
            pin,
            host_ips,
            primary_ip,
            shutdown,
            clients,
            client_count,
            next_client_id,
            last_state_json,
        });
        drop(guard);
        Ok(self.status())
    }

    pub fn stop(&self) -> RemoteServerStatus {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(srv) = guard.take() {
                srv.shutdown.store(true, Ordering::Relaxed);
                if let Ok(mut clients) = srv.clients.lock() {
                    for client in clients.drain(..) {
                        if let Ok(s) = client.writer.lock() {
                            let _ = s.shutdown(Shutdown::Both);
                        }
                    }
                }
                srv.client_count.store(0, Ordering::Relaxed);
            }
        }
        self.status()
    }

    pub fn broadcast_text(&self, payload_json: &str, cache_as_state: bool) {
        let (clients_arc, state_arc) = {
            let Ok(guard) = self.inner.lock() else { return };
            let Some(srv) = guard.as_ref() else { return };
            (Arc::clone(&srv.clients), Arc::clone(&srv.last_state_json))
        };

        if cache_as_state {
            if let Ok(mut last) = state_arc.lock() {
                *last = Some(payload_json.to_string());
            }
        }

        let frame = encode_ws_text_frame(payload_json);
        let Ok(mut list) = clients_arc.lock() else { return };
        list.retain(|client| {
            let Ok(mut s) = client.writer.lock() else {
                return false;
            };
            s.write_all(&frame).is_ok()
        });
    }
}

fn generate_session_pin() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut hasher_std = RandomState::new().build_hasher();
    hasher_std.write_u128(nanos);
    hasher_std.write_u32(std::process::id());
    let seed = hasher_std.finish();

    let mut sha = Sha256::new();
    sha.update(seed.to_le_bytes());
    sha.update(nanos.to_le_bytes());
    let digest = sha.finalize();
    let num = u32::from_le_bytes([digest[0], digest[1], digest[2], digest[3]]) % 900_000 + 100_000;
    format!("{:06}", num)
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    if ab.len() != bb.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in ab.iter().zip(bb.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn detect_lan_ips() -> Vec<String> {
    let mut ips: Vec<String> = Vec::new();
    // Probe common LAN/internet routing targets (UDP connect sends zero packets).
    // Ordering prefers real internet-facing Wi-Fi/Ethernet adapters over isolated virtual subnets.
    const PROBE_TARGETS: &[&str] = &[
        "8.8.8.8:80",
        "1.1.1.1:80",
        "192.168.1.1:80",
        "192.168.0.1:80",
        "192.168.43.1:80",
        "10.255.255.255:1",
    ];
    for target in PROBE_TARGETS {
        if let Ok(socket) = UdpSocket::bind("0.0.0.0:0") {
            if socket.connect(target).is_ok() {
                if let Ok(local) = socket.local_addr() {
                    let ip = local.ip().to_string();
                    if ip != "0.0.0.0"
                        && ip != "127.0.0.1"
                        && !ip.starts_with("169.254.")
                        && !ips.contains(&ip)
                    {
                        ips.push(ip);
                    }
                }
            }
        }
    }
    if ips.is_empty() {
        ips.push("127.0.0.1".to_string());
    }
    ips
}

fn extract_query_token(request_line: &str) -> Option<String> {
    let path = request_line.split_whitespace().nth(1)?;
    let (_, query) = path.split_once('?')?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "token" || k == "pin" {
                return Some(v.to_string());
            }
        }
    }
    None
}

/// Computes the RFC 6455 `Sec-WebSocket-Accept` value using SHA-1.
/// Minimal pure-Rust SHA-1 implementation keeps Cargo.toml free of extra crates.
pub fn compute_ws_accept(key: &str) -> String {
    let mut data = key.trim().as_bytes().to_vec();
    data.extend_from_slice(WS_GUID.as_bytes());
    let digest = sha1_bytes(&data);
    base64::engine::general_purpose::STANDARD.encode(digest)
}

fn sha1_bytes(input: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x67452301;
    let mut h1: u32 = 0xEFCDAB89;
    let mut h2: u32 = 0x98BADCFE;
    let mut h3: u32 = 0x10325476;
    let mut h4: u32 = 0xC3D2E1F0;

    let bit_len = (input.len() as u64) * 8;
    let mut msg = input.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());

    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }

        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, &word) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1u32),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDCu32),
                _ => (b ^ c ^ d, 0xCA62C1D6u32),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(word);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }

    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

pub fn encode_ws_text_frame(text: &str) -> Vec<u8> {
    let payload = text.as_bytes();
    let len = payload.len();
    let mut frame = Vec::with_capacity(len + 10);
    frame.push(0x81); // FIN + text frame
    if len <= 125 {
        frame.push(len as u8);
    } else if len <= u16::MAX as usize {
        frame.push(126);
        frame.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        frame.push(127);
        frame.extend_from_slice(&(len as u64).to_be_bytes());
    }
    frame.extend_from_slice(payload);
    frame
}

fn encode_ws_close_frame(code: u16, reason: &str) -> Vec<u8> {
    let rb = reason.as_bytes();
    let len = 2 + rb.len().min(120);
    let mut frame = Vec::with_capacity(2 + len);
    frame.push(0x88); // FIN + close
    frame.push(len as u8);
    frame.extend_from_slice(&code.to_be_bytes());
    frame.extend_from_slice(&rb[..len - 2]);
    frame
}

enum ReadFrameOutcome {
    Frame(u8, Vec<u8>),
    Timeout,
    Closed,
}

fn read_ws_frame(reader: &mut impl Read) -> ReadFrameOutcome {
    let mut header = [0u8; 2];
    match reader.read_exact(&mut header) {
        Ok(()) => {}
        Err(ref e)
            if e.kind() == std::io::ErrorKind::WouldBlock
                || e.kind() == std::io::ErrorKind::TimedOut =>
        {
            return ReadFrameOutcome::Timeout;
        }
        Err(_) => return ReadFrameOutcome::Closed,
    }
    let opcode = header[0] & 0x0F;
    let masked = (header[1] & 0x80) != 0;
    let mut len = (header[1] & 0x7F) as usize;

    if len == 126 {
        let mut ext = [0u8; 2];
        if reader.read_exact(&mut ext).is_err() {
            return ReadFrameOutcome::Closed;
        }
        len = u16::from_be_bytes(ext) as usize;
    } else if len == 127 {
        let mut ext = [0u8; 8];
        if reader.read_exact(&mut ext).is_err() {
            return ReadFrameOutcome::Closed;
        }
        let len64 = u64::from_be_bytes(ext);
        if len64 > MAX_WS_FRAME_BYTES as u64 {
            return ReadFrameOutcome::Closed;
        }
        len = len64 as usize;
    }

    if len > MAX_WS_FRAME_BYTES {
        return ReadFrameOutcome::Closed;
    }

    let mask = if masked {
        let mut m = [0u8; 4];
        if reader.read_exact(&mut m).is_err() {
            return ReadFrameOutcome::Closed;
        }
        Some(m)
    } else {
        None
    };

    let mut payload = vec![0u8; len];
    if reader.read_exact(&mut payload).is_err() {
        return ReadFrameOutcome::Closed;
    }
    if let Some(m) = mask {
        for (i, b) in payload.iter_mut().enumerate() {
            *b ^= m[i % 4];
        }
    }
    ReadFrameOutcome::Frame(opcode, payload)
}

fn handle_connection(
    client_id: u64,
    mut stream: TcpStream,
    expected_pin: &str,
    clients: Arc<Mutex<Vec<ClientHandle>>>,
    client_count: Arc<AtomicUsize>,
    shutdown: Arc<AtomicBool>,
    last_state_json: Arc<Mutex<Option<String>>>,
    app: AppHandle,
) {
    // Ensure blocking mode + TCP_NODELAY even if called directly in tests.
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(5)));

    let mut reader = match stream.try_clone() {
        Ok(s) => BufReader::new(s),
        Err(_) => return,
    };

    let mut request_line = String::new();
    if reader.read_line(&mut request_line).is_err() || request_line.is_empty() {
        return;
    }

    let mut ws_key: Option<String> = None;
    for _ in 0..MAX_HTTP_HEADER_LINES {
        let mut line = String::new();
        if reader.read_line(&mut line).is_err() {
            return;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.trim().eq_ignore_ascii_case("sec-websocket-key") {
                ws_key = Some(v.trim().to_string());
            }
        }
    }

    let Some(key) = ws_key else {
        let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
        return;
    };

    let token = extract_query_token(&request_line).unwrap_or_default();
    if !constant_time_eq(&token, expected_pin) {
        let accept = compute_ws_accept(&key);
        let resp = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
            accept
        );
        let _ = stream.write_all(resp.as_bytes());
        let err_json = r#"{"type":"AUTH_ERROR","message":"Invalid PIN"}"#;
        let _ = stream.write_all(&encode_ws_text_frame(err_json));
        let _ = stream.write_all(&encode_ws_close_frame(4401, "Invalid PIN"));
        let _ = stream.flush();
        let _ = stream.shutdown(Shutdown::Both);
        return;
    }

    let accept = compute_ws_accept(&key);
    let resp = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
        accept
    );
    if stream.write_all(resp.as_bytes()).is_err() {
        return;
    }

    // Send cached state snapshot immediately upon connect.
    if let Ok(last) = last_state_json.lock() {
        if let Some(state_json) = last.as_ref() {
            let _ = stream.write_all(&encode_ws_text_frame(state_json));
        }
    }

    let writer = Arc::new(Mutex::new(stream));
    client_count.fetch_add(1, Ordering::Relaxed);
    if let Ok(mut list) = clients.lock() {
        list.push(ClientHandle {
            id: client_id,
            writer: Arc::clone(&writer),
        });
    }

    let _ = reader.get_ref().set_read_timeout(Some(Duration::from_millis(500)));

    while !shutdown.load(Ordering::Relaxed) {
        match read_ws_frame(&mut reader) {
            ReadFrameOutcome::Timeout => continue,
            ReadFrameOutcome::Closed => break,
            ReadFrameOutcome::Frame(0x8, _) => break, // Close frame
            ReadFrameOutcome::Frame(0x9, payload) => {
                // Ping -> Pong (serialized via writer mutex)
                let mut pong = Vec::with_capacity(payload.len() + 2);
                pong.push(0x8A);
                pong.push(payload.len().min(125) as u8);
                pong.extend_from_slice(&payload[..payload.len().min(125)]);
                if let Ok(mut s) = writer.lock() {
                    if s.write_all(&pong).is_err() {
                        break;
                    }
                }
            }
            ReadFrameOutcome::Frame(0x1, payload) => {
                if let Ok(text) = std::str::from_utf8(&payload) {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(text) {
                        let cmd = val.get("command").unwrap_or(&val);
                        if cmd.get("type").and_then(|v| v.as_str()) == Some("PING") {
                            if let Ok(mut s) = writer.lock() {
                                if s.write_all(&encode_ws_text_frame(r#"{"type":"PONG"}"#)).is_err() {
                                    break;
                                }
                            }
                        } else if let Ok(cmd_str) = serde_json::to_string(cmd) {
                            let _ = app.emit(REMOTE_COMMAND_EVENT, cmd_str);
                        }
                    }
                }
            }
            ReadFrameOutcome::Frame(_, _) => {}
        }
    }

    if let Ok(mut list) = clients.lock() {
        list.retain(|c| c.id != client_id);
    }
    client_count.fetch_sub(1, Ordering::Relaxed);
    if let Ok(s) = writer.lock() {
        let _ = s.shutdown(Shutdown::Both);
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rfc6455_ws_accept_matches_spec_vector() {
        let key = "dGhlIHNhbXBsZSBub25jZQ==";
        assert_eq!(compute_ws_accept(key), "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
    }

    #[test]
    fn constant_time_eq_compares_strictly() {
        assert!(constant_time_eq("482913", "482913"));
        assert!(!constant_time_eq("482913", "482914"));
        assert!(!constant_time_eq("482913", "48291"));
    }

    #[test]
    fn extract_query_token_reads_token_and_pin() {
        assert_eq!(
            extract_query_token("GET /ws?token=654321 HTTP/1.1"),
            Some("654321".to_string())
        );
        assert_eq!(
            extract_query_token("GET /ws?foo=1&pin=123456 HTTP/1.1"),
            Some("123456".to_string())
        );
        assert_eq!(extract_query_token("GET /ws HTTP/1.1"), None);
    }

    #[test]
    fn encode_ws_text_frame_handles_small_and_medium_payloads() {
        let small = encode_ws_text_frame("hi");
        assert_eq!(small, vec![0x81, 0x02, b'h', b'i']);

        let medium_text = "a".repeat(200);
        let medium = encode_ws_text_frame(&medium_text);
        assert_eq!(medium[0], 0x81);
        assert_eq!(medium[1], 126);
        assert_eq!(u16::from_be_bytes([medium[2], medium[3]]), 200);
        assert_eq!(medium.len(), 204);
    }
}
