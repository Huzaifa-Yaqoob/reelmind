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

pub fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

#[cfg(test)]
mod tests {
    use super::*;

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
