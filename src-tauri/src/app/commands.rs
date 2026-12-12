use std::{net::IpAddr, path::PathBuf};

use log::{debug, info};
use tauri::{AppHandle, Emitter, Manager, State};
use anyhow::Result;
use uuid::Uuid;
use tauri_plugin_opener::OpenerExt;

use crate::app::state::{AppStateMutex};


#[tauri::command]
pub async fn is_server_running(app: AppHandle) -> Result<bool, ()> {
    let state_mutex = app.state::<AppStateMutex>();
    let state = state_mutex.lock().await;
    let is_running = state.is_server_running();
    debug!("WebView request: Server is {}running", if is_running {""} else {"not "});
    Ok(is_running)
}

#[tauri::command]
pub async fn server_state(app: AppHandle) -> Option<Vec<Uuid>> {
    info!("WebView requested server state");
    let state_mutex = app.state::<AppStateMutex>();
    let state = state_mutex.lock().await;
    state.server.as_ref().map(|s| s.connections())
}

#[tauri::command]
pub async fn start_server(app: AppHandle, host: IpAddr, port: u16) -> Result<(), String> {
    info!("WebView requested to start server");
    let state_mutex = app.state::<AppStateMutex>();
    let mut state = state_mutex.lock().await;
    if state.is_server_running() {
        return Err("Server already running".into());
    }
    
    state.start_server(host, port).await?;
    info!("Server started on {host}:{port}");
    let _ = app.emit("server-started", port);
    Ok(())
}

#[tauri::command]
pub fn launched_with_start_server() -> bool {
    std::env::args_os().any(|arg| arg == "--start-server")
}

#[tauri::command]
pub async fn stop_server(app: AppHandle) -> Result<(), String> {
    info!("WebView requested to stop server");
    let state_mutex = app.state::<AppStateMutex>();
    let mut state = state_mutex.lock().await;
    if state.stop_server().await.is_ok() {
        info!("Server stopped");
        let _ = app.emit("server-stopped", ());
        Ok(())
    } else {
        Err("Server not running".to_string())
    }
}

#[tauri::command]
pub fn open_logs_folder(app: AppHandle) -> Result<(), String> {
    let path: PathBuf = app.path().app_log_dir()
        .map_err(|e| e.to_string())?;
    app.opener()
        .open_path(path.to_str().unwrap(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn restart(app: AppHandle) -> Result<(), String> {
    app.request_restart();
    Ok(())
}

/// Reads plain text from the system clipboard on Linux, where WebKitGTK blocks
/// `navigator.clipboard.readText()`. Returns `Ok(None)` on other platforms so the
/// frontend falls back to the WebView clipboard API.
#[tauri::command]
pub async fn read_clipboard(app: AppHandle) -> Result<Option<String>, String> {
    #[cfg(target_os = "linux")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let clipboard = gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD);
            let mut tx = Some(tx);
            clipboard.request_text(move |_, text| {
                if let Some(tx) = tx.take() {
                    let _ = tx.send(text.map(|s| s.to_string()));
                }
            });
        })
        .map_err(|e| e.to_string())?;
        let text = rx
            .await
            .map_err(|_| "Could not read clipboard".to_string())?
            .ok_or_else(|| "Clipboard does not contain text".to_string())?;
        Ok(Some(text))
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        Ok(None)
    }
}
