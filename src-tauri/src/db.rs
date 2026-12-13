use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::error::AppError;

/// Applied in order, exactly once, recorded in `schema_version`.
/// Never edit an applied migration; add the next numbered file instead.
const MIGRATIONS: &[(&str, &str)] = &[
    ("0001_init", include_str!("../migrations/0001_init.sql")),
    (
        "0002_enriched_at",
        include_str!("../migrations/0002_enriched_at.sql"),
    ),
    (
        "0003_library",
        include_str!("../migrations/0003_library.sql"),
    ),
    (
        "0004_recommendations",
        include_str!("../migrations/0004_recommendations.sql"),
    ),
    ("0005_engine", include_str!("../migrations/0005_engine.sql")),
    (
        "0006_feedback_reason",
        include_str!("../migrations/0006_feedback_reason.sql"),
    ),
];

#[derive(Debug, Clone)]
pub struct Db {
    path: PathBuf,
}

impl Db {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn file_name(&self) -> String {
        self.path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "reelmind.db".to_string())
    }

    /// Create the database, its parent directory, and any missing schema.
    pub fn initialize(&self) -> Result<(), AppError> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }

        let mut conn = self.connect()?;

        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS schema_version (
                 version    TEXT PRIMARY KEY,
                 applied_at INTEGER NOT NULL
             );",
        )?;

        for (version, sql) in MIGRATIONS {
            let applied: bool = conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM schema_version WHERE version = ?1)",
                [version],
                |row| row.get(0),
            )?;
            if applied {
                continue;
            }

            let tx = conn.transaction()?;
            tx.execute_batch(sql)?;
            tx.execute(
                "INSERT INTO schema_version (version, applied_at) VALUES (?1, ?2)",
                rusqlite::params![version, now()],
            )?;
            tx.commit()?;
        }

        let version_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM schema_version", [], |row| row.get(0))?;
        conn.pragma_update(None, "user_version", version_count)?;

        Ok(())
    }

    /// A short-lived connection. WAL plus a busy timeout makes this safe while the
    /// future MCP server holds the same file open.
    pub fn connect(&self) -> Result<Connection, AppError> {
        let conn = Connection::open(&self.path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "busy_timeout", 5000)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        Ok(conn)
    }

    pub fn schema_version(&self) -> Result<i64, AppError> {
        let conn = self.connect()?;
        let version: i64 = conn.query_row(
            "SELECT COALESCE(MAX(rowid), 0) FROM schema_version",
            [],
            |row| row.get(0),
        )?;
        Ok(version)
    }

    pub fn size_bytes(&self) -> u64 {
        fs::metadata(&self.path).map(|m| m.len()).unwrap_or(0)
    }
}

/// The pre-1.0 identifier ended in `.app`, which macOS discourages. Preserve the
/// existing library by copying it once into the new app-data directory.
pub fn migrate_legacy_database(new_dir: &Path) -> Result<(), AppError> {
    let new_db = new_dir.join("reelmind.db");
    if new_db.exists() {
        return Ok(());
    }

    let Some(parent) = new_dir.parent() else {
        return Ok(());
    };
    let legacy_dir = parent.join("com.reelmind.app");
    let legacy_db = legacy_dir.join("reelmind.db");
    if !legacy_db.exists() {
        return Ok(());
    }

    fs::create_dir_all(new_dir)?;
    for suffix in ["", "-wal", "-shm"] {
        let from = legacy_dir.join(format!("reelmind.db{suffix}"));
        let to = new_dir.join(format!("reelmind.db{suffix}"));
        if from.exists() {
            fs::copy(&from, &to)?;
        }
    }

    Ok(())
}

pub fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_the_legacy_database_once() {
        let root =
            std::env::temp_dir().join(format!("reelmind-legacy-test-{}", std::process::id()));
        let legacy = root.join("com.reelmind.app");
        let current = root.join("com.reelmind.client");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&legacy).expect("legacy dir");
        fs::write(legacy.join("reelmind.db"), b"old library").expect("legacy db");

        migrate_legacy_database(&current).expect("migrate");
        assert_eq!(
            fs::read(current.join("reelmind.db")).expect("new db"),
            b"old library"
        );

        fs::write(legacy.join("reelmind.db"), b"changed").expect("change legacy");
        migrate_legacy_database(&current).expect("second migrate");
        assert_eq!(
            fs::read(current.join("reelmind.db")).expect("new db"),
            b"old library",
            "an existing new database must never be overwritten"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn creates_schema_once_and_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("reelmind-db-test-{}", std::process::id()));
        let path = dir.join("reelmind.db");
        let _ = fs::remove_dir_all(&dir);

        let db = Db::new(path.clone());
        db.initialize().expect("first run should create the schema");
        assert!(path.exists(), "database file should exist after first run");

        // Second run must not re-apply or fail.
        db.initialize().expect("second run should be a no-op");
        assert_eq!(db.schema_version().expect("schema version"), 6);

        let conn = db.connect().expect("connect");
        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN
                 ('titles', 'title_ids', 'provider_cache', 'settings', 'schema_version',
                  'library_entries', 'import_batches', 'import_rows',
                  'recommendations', 'recommendation_feedback',
                  'taste_weights', 'engine_runs')",
                [],
                |row| row.get(0),
            )
            .expect("count tables");
        assert_eq!(tables, 12);

        let journal: String = conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .expect("journal mode");
        assert_eq!(journal.to_lowercase(), "wal");

        drop(conn);
        let _ = fs::remove_dir_all(&dir);
    }
}
