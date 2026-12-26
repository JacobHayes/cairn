//! Cairn native shell (Tauri v2) for Desktop, Android, and iOS.
//!
//! Hosts the shared `apps/web` bundle, exposes OS capabilities (HTTP transport, external URL
//! opening, and native notifications), and runs lightweight Rust-side SSE watchers so all saved
//! Cairn servers stay monitored concurrently without spawning WASM workers.

mod watchers;

use watchers::WatcherManager;

/// Starts the Tauri v2 runtime for both desktop and mobile targets.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let result = tauri::Builder::default()
        .manage(WatcherManager::default())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .invoke_handler(tauri::generate_handler![
            watchers::sync_notification_watchers
        ])
        .run(tauri::generate_context!());

    if let Err(error) = result {
        eprintln!("failed to start Cairn native shell: {error}");
        std::process::exit(1);
    }
}
