use serde::Serialize;

use crate::db::{now, Db};
use crate::error::AppError;

const TMDB_KEY: &str = "tmdb_api_key";

/// Environment fallbacks, in priority order. Handy for development and CI;
/// the Settings screen is the normal path for everyone else.
const ENV_KEYS: &[&str] = &["REELMIND_TMDB_KEY", "TMDB_API_KEY"];

pub enum KeySource {
    Settings,
    Environment,
}

impl KeySource {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Settings => "settings",
            Self::Environment => "environment",
        }
    }
}

pub fn stored_key(db: &Db) -> Option<String> {
    let conn = db.connect().ok()?;
    let value: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [TMDB_KEY],
            |row| row.get(0),
        )
        .ok();
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

pub fn env_key() -> Option<String> {
    ENV_KEYS
        .iter()
        .find_map(|name| std::env::var(name).ok())
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

/// The key the TMDB adapter should use, and where it came from.
pub fn tmdb_key(db: &Db) -> Option<(String, KeySource)> {
    if let Some(key) = stored_key(db) {
        return Some((key, KeySource::Settings));
    }
    env_key().map(|key| (key, KeySource::Environment))
}

pub fn set_tmdb_key(db: &Db, value: Option<&str>) -> Result<(), AppError> {
    let conn = db.connect()?;
    match value.map(|v| v.trim()).filter(|v| !v.is_empty()) {
        Some(key) => {
            conn.execute(
                "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                rusqlite::params![TMDB_KEY, key, now()],
            )?;
        }
        None => {
            conn.execute("DELETE FROM settings WHERE key = ?1", [TMDB_KEY])?;
        }
    }
    Ok(())
}

/// Never send the key back to the UI. A hint is enough to recognise which one is loaded.
pub fn hint(key: &str) -> String {
    let visible: String = key
        .chars()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("••••••{visible}")
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    pub tmdb_configured: bool,
    pub tmdb_source: Option<String>,
    pub tmdb_hint: Option<String>,
    pub db_path: String,
}

pub fn view(db: &Db) -> SettingsView {
    let found = tmdb_key(db);
    SettingsView {
        tmdb_configured: found.is_some(),
        tmdb_source: found
            .as_ref()
            .map(|(_, source)| source.as_str().to_string()),
        tmdb_hint: found.as_ref().map(|(key, _)| hint(key)),
        db_path: db.path().to_string_lossy().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hint_shows_only_the_last_four_characters() {
        assert_eq!(hint("abcdef123456"), "••••••3456");
        assert_eq!(hint("abc"), "••••••abc");
    }
}
