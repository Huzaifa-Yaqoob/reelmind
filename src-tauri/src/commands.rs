use serde::Serialize;
use tauri::State;

use crate::cache;
use crate::db::{now, Db};
use crate::error::AppError;
use crate::import::{self, CommitResult, ImportFormat, ImportPreview, ResolveResult};
use crate::library::{self, EntryInput, LibraryEntry, LibraryItem, LibraryPage, TasteSnapshot};
use crate::model::{SearchResponse, Title, TitleKind};
use crate::providers::Providers;
use crate::recommendations as rec;
use crate::settings::{self, SettingsView};
use crate::store;
use crate::transfer::{self, TransferSummary};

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
            AppError::msg(format!(
                "'{raw}' is not a kind of title ReelMind knows about."
            ))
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
pub fn get_library_entry(
    state: State<'_, AppState>,
    title_id: String,
) -> Result<Option<LibraryItem>, AppError> {
    let conn = state.db.connect()?;
    library::item(&conn, &title_id)
}

#[tauri::command]
pub fn save_library_entry(
    state: State<'_, AppState>,
    entry: EntryInput,
) -> Result<LibraryEntry, AppError> {
    let conn = state.db.connect()?;
    library::save(&conn, entry)
}

#[tauri::command]
pub fn remove_library_entry(
    state: State<'_, AppState>,
    title_id: String,
) -> Result<bool, AppError> {
    let conn = state.db.connect()?;
    library::remove(&conn, &title_id)
}

#[tauri::command]
pub fn list_library(
    state: State<'_, AppState>,
    filter: Option<library::LibraryFilter>,
) -> Result<LibraryPage, AppError> {
    let conn = state.db.connect()?;
    library::list(&conn, &filter.unwrap_or_default())
}

#[tauri::command]
pub fn get_taste_vocabulary(state: State<'_, AppState>) -> Result<TasteSnapshot, AppError> {
    let conn = state.db.connect()?;
    library::taste_snapshot(&conn)
}

#[tauri::command]
pub fn preview_import(
    state: State<'_, AppState>,
    text: String,
    format: Option<ImportFormat>,
) -> Result<ImportPreview, AppError> {
    let conn = state.db.connect()?;
    import::preview(&conn, &text, format.unwrap_or(ImportFormat::Auto))
}

#[tauri::command]
pub fn get_import_batch(
    state: State<'_, AppState>,
    batch_id: String,
) -> Result<ImportPreview, AppError> {
    let conn = state.db.connect()?;
    import::load(&conn, &batch_id)
}

#[tauri::command]
pub fn latest_import_batch(state: State<'_, AppState>) -> Result<Option<ImportPreview>, AppError> {
    let conn = state.db.connect()?;
    import::latest(&conn)
}

#[tauri::command]
pub fn assign_import_row(
    state: State<'_, AppState>,
    batch_id: String,
    row_key: String,
    title_id: String,
) -> Result<ImportPreview, AppError> {
    let conn = state.db.connect()?;
    import::assign(&conn, &batch_id, &row_key, &title_id)
}

#[tauri::command]
pub fn skip_import_row(
    state: State<'_, AppState>,
    batch_id: String,
    row_key: String,
    skipped: bool,
) -> Result<ImportPreview, AppError> {
    let conn = state.db.connect()?;
    import::skip(&conn, &batch_id, &row_key, skipped)
}

#[tauri::command]
pub async fn resolve_import(
    state: State<'_, AppState>,
    batch_id: String,
    limit: Option<usize>,
) -> Result<ResolveResult, AppError> {
    import::resolve(&state.providers, &batch_id, limit).await
}

#[tauri::command]
pub fn commit_import(
    state: State<'_, AppState>,
    batch_id: String,
) -> Result<CommitResult, AppError> {
    let conn = state.db.connect()?;
    import::commit(&conn, &batch_id)
}

#[tauri::command]
pub fn list_recommendations(
    state: State<'_, AppState>,
    status: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<rec::Recommendation>, AppError> {
    let conn = state.db.connect()?;
    rec::list(&conn, status.as_deref(), limit.unwrap_or(100))
}

#[tauri::command]
pub fn get_recommendation(
    state: State<'_, AppState>,
    id: String,
) -> Result<rec::Recommendation, AppError> {
    let conn = state.db.connect()?;
    rec::get(&conn, &id)
}

#[tauri::command]
pub fn act_on_recommendation(
    state: State<'_, AppState>,
    id: String,
    action: String,
    reason: Option<String>,
    note: Option<String>,
) -> Result<rec::Recommendation, AppError> {
    let action = rec::Action::parse(&action).ok_or_else(|| {
        AppError::msg(format!(
            "'{action}' is not a recommendation action. Use save, watched, reject or dismiss."
        ))
    })?;
    let conn = state.db.connect()?;
    rec::act(&conn, &id, action, reason.as_deref(), note.as_deref())
}

#[tauri::command]
pub fn get_queue(state: State<'_, AppState>, limit: Option<i64>) -> Result<rec::Queue, AppError> {
    let conn = state.db.connect()?;
    rec::queue(&conn, limit.unwrap_or(30))
}

#[tauri::command]
pub fn export_data(state: State<'_, AppState>) -> Result<String, AppError> {
    let conn = state.db.connect()?;
    transfer::export(&conn)
}

#[tauri::command]
pub fn import_data(state: State<'_, AppState>, data: String) -> Result<TransferSummary, AppError> {
    transfer::import(&state.db, &data)
}

#[tauri::command]
pub fn get_related_titles(
    state: State<'_, AppState>,
    title_id: String,
    limit: Option<i64>,
) -> Result<Vec<Title>, AppError> {
    let conn = state.db.connect()?;
    rec::related(&conn, &title_id, limit.unwrap_or(6))
}

#[tauri::command]
pub async fn open_external(url: String) -> Result<(), AppError> {
    let url = url.trim().to_string();
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(AppError::msg("ReelMind only opens http and https links."));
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
    std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map(|_| ())
}

#[cfg(target_os = "windows")]
fn spawn_opener(url: &str) -> std::io::Result<()> {
    std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .spawn()
        .map(|_| ())
}
