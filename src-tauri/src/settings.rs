use serde::Serialize;

use crate::db::{now, Db};
use crate::error::AppError;
use crate::keychain;

const TMDB_KEY: &str = "tmdb_api_key";

/// Environment fallbacks, in priority order. Handy for development and CI;
/// the Settings screen is the normal path for everyone else.
const ENV_KEYS: &[&str] = &["REELMIND_TMDB_KEY", "TMDB_API_KEY"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeySource {
    Keychain,
    Settings,
    Environment,
}

impl KeySource {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Keychain => "keychain",
            Self::Settings => "settings",
            Self::Environment => "environment",
        }
    }
}

pub fn settings_key(db: &Db) -> Option<String> {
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

fn delete_settings_key(db: &Db) -> Result<(), AppError> {
    let conn = db.connect()?;
    conn.execute("DELETE FROM settings WHERE key = ?1", [TMDB_KEY])?;
    Ok(())
}

/// The key the TMDB adapter should use, and where it came from. The keychain
/// wins over a legacy plaintext row; the plaintext row is removed on startup.
pub fn tmdb_key(db: &Db) -> Option<(String, KeySource)> {
    if let Some(key) = keychain::get() {
        return Some((key, KeySource::Keychain));
    }
    if let Some(key) = settings_key(db) {
        return Some((key, KeySource::Settings));
    }
    env_key().map(|key| (key, KeySource::Environment))
}

/// Move a pre-keychain plaintext key into the OS keychain once. If the keychain
/// is unavailable, the database row stays and Settings says so.
pub fn migrate_to_keychain(db: &Db) {
    let Some(plain) = settings_key(db) else {
        return;
    };

    if keychain::get().is_some() {
        // A newer key is already in the keychain; remove the stale plaintext copy.
        let _ = delete_settings_key(db);
        return;
    }

    match keychain::set(&plain) {
        Ok(()) => {
            if let Err(error) = delete_settings_key(db) {
                eprintln!(
                    "reelmind: the key moved to the keychain but the old row remained: {error}"
                );
            }
        }
        Err(error) => {
            eprintln!("reelmind: the OS keychain is unavailable ({error}); the key stays in the local database");
        }
    }
}

pub fn set_tmdb_key(db: &Db, value: Option<&str>) -> Result<KeySource, AppError> {
    match value.map(|v| v.trim()).filter(|v| !v.is_empty()) {
        Some(key) => {
            if keychain::set(key).is_ok() {
                let _ = delete_settings_key(db);
                Ok(KeySource::Keychain)
            } else {
                let conn = db.connect()?;
                conn.execute(
                    "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
                     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
                    rusqlite::params![TMDB_KEY, key, now()],
                )?;
                Ok(KeySource::Settings)
            }
        }
        None => {
            let _ = keychain::delete();
            delete_settings_key(db)?;
            Ok(KeySource::Settings)
        }
    }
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
    pub tmdb_keychain_available: bool,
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
        tmdb_keychain_available: keychain::available(),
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

    #[test]
    fn sources_are_stable_strings() {
        assert_eq!(KeySource::Keychain.as_str(), "keychain");
        assert_eq!(KeySource::Settings.as_str(), "settings");
        assert_eq!(KeySource::Environment.as_str(), "environment");
    }
}
