use serde::Serialize;
use tauri::State;

use crate::cache;
use crate::db::{now, Db};
use crate::error::AppError;
use crate::model::{SearchResponse, Title, TitleKind};
use crate::providers::Providers;
use crate::settings::{self, SettingsView};
use crate::store;

pub struct AppState {
    db: Db,
    providers: Providers,
}

impl AppState {
    pub fn new(db: Db) -> Self {
        let providers = Providers::new(db.clone());
        Self { db, providers }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub ok: bool,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbInfo {
    pub path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub title_count: i64,
    pub cache_rows: i64,
    pub schema_version: i64,
}

#[tauri::command]
pub async fn search_titles(
    state: State<'_, AppState>,
    query: String,
    kind: Option<String>,
) -> Result<SearchResponse, AppError> {
    let kind = match kind.as_deref() {
        None | Some("") | Some("all") => None,
        Some(raw) => Some(TitleKind::parse(raw).ok_or_else(|| {
            AppError::msg(format!("'{raw}' is not a kind of title ReelMind knows about."))
        })?),
    };

    state.providers.search(&query, kind).await
}

#[tauri::command]
pub async fn get_title(state: State<'_, AppState>, id: String) -> Result<Title, AppError> {
    state.providers.detail(&id).await
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> SettingsView {
    settings::view(&state.db)
}

#[tauri::command]
pub fn set_tmdb_key(state: State<'_, AppState>, key: String) -> Result<SettingsView, AppError> {
    settings::set_tmdb_key(&state.db, Some(&key))?;
    Ok(settings::view(&state.db))
}

#[tauri::command]
pub fn clear_tmdb_key(state: State<'_, AppState>) -> Result<SettingsView, AppError> {
    settings::set_tmdb_key(&state.db, None)?;
    Ok(settings::view(&state.db))
}

#[tauri::command]
pub async fn test_tmdb(state: State<'_, AppState>) -> Result<ProviderStatus, AppError> {
    match state.providers.test_tmdb().await {
        Ok(message) => Ok(ProviderStatus { ok: true, message }),
        Err(error) => Ok(ProviderStatus {
            ok: false,
            message: error.to_string(),
        }),
    }
}

#[tauri::command]
pub fn get_db_info(state: State<'_, AppState>) -> Result<DbInfo, AppError> {
    let db = &state.db;
    let conn = db.connect()?;
    Ok(DbInfo {
        path: db.path().to_string_lossy().to_string(),
        file_name: db.file_name(),
        size_bytes: db.size_bytes(),
        title_count: store::count(&conn)?,
        cache_rows: cache::row_count(db),
        schema_version: db.schema_version()?,
    })
}

/// Debug helper so the interface can prove which database file it is reading.
#[tauri::command]
pub fn ping() -> String {
    format!("reelmind {} ready at {}", env!("CARGO_PKG_VERSION"), now())
}

#[tauri::command]
pub async fn open_external(url: String) -> Result<(), AppError> {
    let url = url.trim().to_string();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(AppError::msg(
            "ReelMind only opens http and https links.",
        ));
    }

    spawn_opener(&url).map_err(|error| AppError::msg(format!("could not open a browser: {error}")))
}

#[cfg(target_os = "linux")]
fn spawn_opener(url: &str) -> std::io::Result<()> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map(|_| ())
}

#[cfg(target_os = "macos")]
fn spawn_opener(url: &str) -> std::io::Result<()> {
    std::process::Command::new("open").arg(url).spawn().map(|_| ())
}

#[cfg(target_os = "windows")]
fn spawn_opener(url: &str) -> std::io::Result<()> {
    std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .spawn()
        .map(|_| ())
}
