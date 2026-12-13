use crate::db::{now, Db};

/// Cache is best effort. A failed read or write must never fail a search.
pub fn read(db: &Db, provider: &str, key: &str) -> Option<String> {
    let conn = db.connect().ok()?;
    let body: Option<String> = conn
        .query_row(
            "SELECT body FROM provider_cache
             WHERE provider = ?1 AND cache_key = ?2 AND expires_at > ?3",
            rusqlite::params![provider, key, now()],
            |row| row.get(0),
        )
        .ok();
    body
}

pub fn write(db: &Db, provider: &str, key: &str, body: &str, ttl_seconds: i64) {
    let Ok(conn) = db.connect() else {
        return;
    };
    let stamp = now();
    let _ = conn.execute(
        "INSERT INTO provider_cache (provider, cache_key, body, fetched_at, expires_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (provider, cache_key) DO UPDATE SET
             body = excluded.body,
             fetched_at = excluded.fetched_at,
             expires_at = excluded.expires_at",
        rusqlite::params![provider, key, body, stamp, stamp + ttl_seconds],
    );

    // Housekeeping: drop rows that have been expired for more than a day.
    let _ = conn.execute(
        "DELETE FROM provider_cache WHERE expires_at < ?1",
        [stamp - 86_400],
    );
}

pub fn row_count(db: &Db) -> i64 {
    let Ok(conn) = db.connect() else {
        return 0;
    };
    conn.query_row("SELECT COUNT(*) FROM provider_cache", [], |row| row.get(0))
        .unwrap_or(0)
}
