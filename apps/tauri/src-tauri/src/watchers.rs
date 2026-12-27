//! Lightweight concurrent multi-server SSE notification watchers.
//!
//! Keeps one async `reqwest` stream per saved Cairn server with notifications enabled
//! (`/api/events/stream?domain=deployment&domain=proposals`), dispatching OS notifications and
//! emitting `"cairn:server-tick"` Tauri events even while the user is viewing another server or
//! the window is backgrounded.

use std::collections::hash_map::Entry;
use std::collections::{HashMap, HashSet};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::Mutex;

const INITIAL_BACKOFF: Duration = Duration::from_secs(2);
const MAX_BACKOFF: Duration = Duration::from_secs(30);
const WATCH_QUERY: &str = "domain=deployment&domain=proposals";
const TICK_EVENT: &str = "cairn:server-tick";

/// One saved Cairn server forwarded from the frontend to watch in the background.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub struct WatcherServerConfig {
    pub id: String,
    pub url: String,
    pub label: String,
    pub token: Option<String>,
}

/// Payload emitted to the WebView as `"cairn:server-tick"` whenever a watched server advances.
#[derive(Clone, Debug, Serialize)]
pub struct ServerTickEvent {
    pub server_id: String,
    pub server_label: String,
    pub target: String,
    pub revision: u64,
}

#[derive(Debug, Deserialize)]
struct WireTick {
    of: serde_json::Value,
    revision: u64,
}

struct RunningWatcher {
    config: WatcherServerConfig,
    handle: JoinHandle<()>,
}

/// Manages active per-server SSE watcher tasks.
#[derive(Default)]
pub struct WatcherManager {
    client: reqwest::Client,
    active: Mutex<HashMap<String, RunningWatcher>>,
}

impl WatcherManager {
    /// Synchronizes running watchers to match `servers`, aborting removed or changed entries.
    pub async fn sync(&self, app: &AppHandle, servers: Vec<WatcherServerConfig>) {
        let mut active = self.active.lock().await;
        let desired_ids: HashSet<&str> = servers.iter().map(|s| s.id.as_str()).collect();

        let to_remove: Vec<String> = active
            .keys()
            .filter(|id| !desired_ids.contains(id.as_str()))
            .cloned()
            .collect();
        for id in to_remove {
            if let Some(entry) = active.remove(&id) {
                entry.handle.abort();
            }
        }

        for config in servers {
            let unchanged = active
                .get(&config.id)
                .is_some_and(|existing| existing.config == config);
            if unchanged {
                continue;
            }
            if let Some(previous) = active.remove(&config.id) {
                previous.handle.abort();
            }
            let handle = spawn_watcher(app.clone(), self.client.clone(), config.clone());
            active.insert(config.id.clone(), RunningWatcher { config, handle });
        }
    }
}

/// Tauri command invoked by the frontend whenever saved servers or notification settings change.
#[tauri::command]
#[allow(clippy::needless_pass_by_value)]
pub async fn sync_notification_watchers(
    app: AppHandle,
    state: State<'_, WatcherManager>,
    servers: Vec<WatcherServerConfig>,
) -> Result<(), String> {
    state.sync(&app, servers).await;
    Ok(())
}

fn spawn_watcher(
    app: AppHandle,
    client: reqwest::Client,
    config: WatcherServerConfig,
) -> JoinHandle<()> {
    tauri::async_runtime::spawn(async move {
        let mut tracker = TickTracker::default();
        let mut backoff = INITIAL_BACKOFF;
        loop {
            // A stream that ended normally waits too: a proxy's own page can answer 200 and end at once.
            if watch_once(&app, &client, &config, &mut tracker)
                .await
                .is_ok()
            {
                backoff = INITIAL_BACKOFF;
            }
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(MAX_BACKOFF);
        }
    })
}

async fn watch_once(
    app: &AppHandle,
    client: &reqwest::Client,
    config: &WatcherServerConfig,
    tracker: &mut TickTracker,
) -> Result<(), ()> {
    let base = config.url.trim_end_matches('/');
    let url = format!("{base}/api/events/stream?{WATCH_QUERY}");
    let mut request = client.get(url).header("Accept", "text/event-stream");
    if let Some(token) = config.token.as_deref().filter(|t| !t.is_empty()) {
        request = request.bearer_auth(token);
    }

    let mut response = request.send().await.map_err(|_| ())?;
    if !response.status().is_success() {
        return Err(());
    }

    let mut buffer = String::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| ())? {
        buffer.push_str(&String::from_utf8_lossy(&chunk));
        while let Some((frame, rest)) = split_sse_frame(&buffer) {
            handle_frame(app, config, tracker, &frame);
            buffer = rest;
        }
    }
    Ok(())
}

fn handle_frame(
    app: &AppHandle,
    config: &WatcherServerConfig,
    tracker: &mut TickTracker,
    frame: &str,
) {
    let Some((event, data)) = parse_sse_frame(frame) else {
        return;
    };
    if event != "tick" {
        return;
    }
    let Ok(tick) = serde_json::from_str::<WireTick>(&data) else {
        return;
    };
    let Some((target, title, body)) = tracker.observe(&tick, &config.label) else {
        return;
    };
    let _ = app.emit(
        TICK_EVENT,
        ServerTickEvent {
            server_id: config.id.clone(),
            server_label: config.label.clone(),
            target,
            revision: tick.revision,
        },
    );
    let _ = app.notification().builder().title(title).body(body).show();
}

/// Splits the first complete SSE frame (terminated by `\n\n` or `\r\n\r\n`) from `buffer`.
fn split_sse_frame(buffer: &str) -> Option<(String, String)> {
    let lf = buffer.find("\n\n").map(|pos| (pos, 2));
    let crlf = buffer.find("\r\n\r\n").map(|pos| (pos, 4));
    let (pos, len) = match (lf, crlf) {
        (Some(a), Some(b)) => {
            if a.0 <= b.0 {
                a
            } else {
                b
            }
        }
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => return None,
    };
    Some((buffer[..pos].to_string(), buffer[pos + len..].to_string()))
}

/// Parses one raw SSE frame into `(event_name, joined_data)`.
fn parse_sse_frame(frame: &str) -> Option<(String, String)> {
    let mut event = String::from("message");
    let mut data_lines: Vec<&str> = Vec::new();
    for line in frame.lines() {
        let line = line.trim_end_matches('\r');
        if line.is_empty() || line.starts_with(':') {
            continue;
        }
        if let Some(rest) = line.strip_prefix("event:") {
            event = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("data:") {
            data_lines.push(rest.trim_start());
        }
    }
    if data_lines.is_empty() {
        None
    } else {
        Some((event, data_lines.join("\n")))
    }
}

/// Tracks the highest seen revision per watched target so initial baseline ticks never notify.
#[derive(Default)]
struct TickTracker {
    seen: HashMap<String, u64>,
}

impl TickTracker {
    fn observe(&mut self, tick: &WireTick, server_label: &str) -> Option<(String, String, String)> {
        let key = tick.of.to_string();
        match self.seen.entry(key.clone()) {
            Entry::Vacant(slot) => {
                slot.insert(tick.revision);
                None
            }
            Entry::Occupied(mut slot) => {
                if tick.revision <= *slot.get() {
                    return None;
                }
                slot.insert(tick.revision);
                let (title, body) = describe_update(&tick.of, server_label);
                Some((key, title, body))
            }
        }
    }
}

fn describe_update(target: &serde_json::Value, server_label: &str) -> (String, String) {
    if target.get("proposal").is_some() {
        return (
            format!("{server_label}: Proposal updated"),
            String::from("A proposal received a new update."),
        );
    }
    if target.get("domain").and_then(serde_json::Value::as_str) == Some("deployment") {
        return (
            format!("{server_label}: Deployment updated"),
            String::from("Identities or deployment settings changed."),
        );
    }
    (
        format!("{server_label}: Cairn updated"),
        String::from("A watched domain has new updates."),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_splits_sse_frames() {
        let buf = "event: tick\ndata: {\"of\":{\"domain\":\"deployment\"},\"revision\":1}\n\nrest";
        let (frame, rest) = split_sse_frame(buf).unwrap_or_default();
        assert_eq!(rest, "rest");
        let parsed = parse_sse_frame(&frame);
        assert_eq!(
            parsed,
            Some((
                String::from("tick"),
                String::from("{\"of\":{\"domain\":\"deployment\"},\"revision\":1}")
            ))
        );
    }

    #[test]
    fn ignores_baseline_and_duplicate_revisions() {
        let mut tracker = TickTracker::default();
        let baseline = WireTick {
            of: serde_json::json!({ "domain": "deployment" }),
            revision: 3,
        };
        assert!(tracker.observe(&baseline, "Work").is_none());
        assert!(tracker.observe(&baseline, "Work").is_none());

        let next = WireTick {
            of: serde_json::json!({ "domain": "deployment" }),
            revision: 4,
        };
        let observed = tracker.observe(&next, "Work");
        assert!(observed.is_some());
        if let Some((_, title, _)) = observed {
            assert_eq!(title, "Work: Deployment updated");
        }

        // An out-of-order lower revision must not regress the high-water mark.
        let stale = WireTick {
            of: serde_json::json!({ "domain": "deployment" }),
            revision: 2,
        };
        assert!(tracker.observe(&stale, "Work").is_none());
        let replay = WireTick {
            of: serde_json::json!({ "domain": "deployment" }),
            revision: 4,
        };
        assert!(tracker.observe(&replay, "Work").is_none());
    }
}
