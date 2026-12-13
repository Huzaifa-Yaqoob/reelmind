use rusqlite::types::ValueRef;
use rusqlite::{params, params_from_iter, Connection};
use serde::Serialize;
use serde_json::{Map, Value};

use crate::db::{now, Db};
use crate::error::AppError;

const FORMAT: &str = "reelmind.export";
const VERSION: i64 = 1;

const TITLE_COLUMNS: &[&str] = &[
    "id",
    "kind",
    "title",
    "original_title",
    "year",
    "synopsis",
    "genres",
    "runtime_minutes",
    "episode_count",
    "season_count",
    "poster_url",
    "backdrop_url",
    "popularity",
    "source",
    "updated_at",
    "enriched_at",
    "studios",
    "keywords",
    "people",
];

const ID_COLUMNS: &[&str] = &["provider", "external_id", "title_id"];

const LIBRARY_COLUMNS: &[&str] = &[
    "title_id",
    "status",
    "rating_x2",
    "recommend",
    "rewatch_count",
    "last_watched_at",
    "note",
    "liked_aspects",
    "disliked_aspects",
    "vibe_tags",
    "created_at",
    "updated_at",
];

const RECOMMENDATION_COLUMNS: &[&str] = &[
    "id",
    "batch_id",
    "title_id",
    "score",
    "reason",
    "signals",
    "status",
    "source",
    "confidence",
    "rationale",
    "created_at",
    "updated_at",
];

const FEEDBACK_COLUMNS: &[&str] = &[
    "id",
    "recommendation_id",
    "verdict",
    "reason",
    "note",
    "created_at",
];

fn sql_to_json(value: ValueRef<'_>) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(value) => Value::Number(value.into()),
        ValueRef::Real(value) => serde_json::Number::from_f64(value)
            .map(Value::Number)
            .unwrap_or(Value::Null),
        ValueRef::Text(value) => Value::String(String::from_utf8_lossy(value).to_string()),
        ValueRef::Blob(value) => Value::String(format!("<{} bytes>", value.len())),
    }
}

fn table_rows(conn: &Connection, sql: &str) -> Result<Vec<Value>, AppError> {
    let mut stmt = conn.prepare(sql)?;
    let columns: Vec<String> = stmt.column_names().map(str::to_string).collect();
    let rows = stmt.query_map([], |row| {
        let mut map = Map::new();
        for (index, name) in columns.iter().enumerate() {
            map.insert(name.clone(), sql_to_json(row.get_ref(index)?));
        }
        Ok(Value::Object(map))
    })?;

    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// A single JSON file with every user-owned row. The TMDB key is deliberately absent.
pub fn export(conn: &Connection) -> Result<String, AppError> {
    let schema_version: i64 =
        conn.query_row("SELECT COUNT(*) FROM schema_version", [], |row| row.get(0))?;

    let preferences = table_rows(
        conn,
        "SELECT key, value, updated_at FROM settings WHERE key LIKE 'taste.%' ORDER BY key",
    )?;

    let payload = serde_json::json!({
        "format": FORMAT,
        "version": VERSION,
        "exportedAt": now(),
        "appVersion": env!("CARGO_PKG_VERSION"),
        "schemaVersion": schema_version,
        "titles": table_rows(conn, "SELECT * FROM titles ORDER BY id")?,
        "titleIds": table_rows(conn, "SELECT * FROM title_ids ORDER BY provider, external_id")?,
        "library": table_rows(conn, "SELECT * FROM library_entries ORDER BY title_id")?,
        "recommendations": table_rows(conn, "SELECT * FROM recommendations ORDER BY id")?,
        "feedback": table_rows(conn, "SELECT * FROM recommendation_feedback ORDER BY id")?,
        "preferences": preferences,
    });

    serde_json::to_string_pretty(&payload)
        .map_err(|error| AppError::msg(format!("The export could not be written: {error}")))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferSummary {
    pub titles: usize,
    pub library: usize,
    pub recommendations: usize,
    pub feedback: usize,
    pub preferences: usize,
    pub backup: String,
}

fn to_sql(value: Option<&Value>) -> rusqlite::types::Value {
    match value {
        None | Some(Value::Null) => rusqlite::types::Value::Null,
        Some(Value::Bool(flag)) => rusqlite::types::Value::Integer(i64::from(*flag)),
        Some(Value::Number(number)) => {
            if let Some(integer) = number.as_i64() {
                rusqlite::types::Value::Integer(integer)
            } else {
                rusqlite::types::Value::Real(number.as_f64().unwrap_or(0.0))
            }
        }
        Some(Value::String(text)) => rusqlite::types::Value::Text(text.clone()),
        Some(other) => rusqlite::types::Value::Text(other.to_string()),
    }
}

fn insert_rows(
    conn: &Connection,
    table: &str,
    columns: &[&str],
    key: &[&str],
    rows: Option<&Vec<Value>>,
) -> Result<usize, AppError> {
    let Some(rows) = rows else { return Ok(0) };
    let placeholders = (1..=columns.len())
        .map(|index| format!("?{index}"))
        .collect::<Vec<_>>()
        .join(", ");
    let updates = columns
        .iter()
        .filter(|column| !key.contains(column))
        .map(|column| format!("{column} = excluded.{column}"))
        .collect::<Vec<_>>();
    let conflict = if updates.is_empty() {
        "DO NOTHING".to_string()
    } else {
        format!("DO UPDATE SET {}", updates.join(", "))
    };
    let sql = format!(
        "INSERT INTO {table} ({}) VALUES ({placeholders}) ON CONFLICT ({}) {conflict}",
        columns.join(", "),
        key.join(", ")
    );
    let mut stmt = conn.prepare(&sql)?;

    let mut count = 0;
    for row in rows {
        let object = row
            .as_object()
            .ok_or_else(|| AppError::msg(format!("A {table} row is not an object.")))?;
        let values: Vec<rusqlite::types::Value> = columns
            .iter()
            .map(|column| to_sql(object.get(*column)))
            .collect();
        stmt.execute(params_from_iter(values.iter()))?;
        count += 1;
    }

    Ok(count)
}

/// Merge an export into the current database. Nothing is deleted; ids are replaced.
pub fn import(db: &Db, text: &str) -> Result<TransferSummary, AppError> {
    let parsed: Value = serde_json::from_str(text)
        .map_err(|error| AppError::msg(format!("That is not valid JSON: {error}")))?;

    let object = parsed
        .as_object()
        .ok_or_else(|| AppError::msg("A ReelMind export has to be a JSON object."))?;

    if object.get("format").and_then(Value::as_str) != Some(FORMAT) {
        return Err(AppError::msg(
            "That file is not a ReelMind export. The 'format' field has to be 'reelmind.export'.",
        ));
    }

    let version = object.get("version").and_then(Value::as_i64).unwrap_or(0);
    if version != VERSION {
        return Err(AppError::msg(format!(
            "This export uses format version {version}; this build reads version {VERSION}."
        )));
    }

    let backup = db.backup_now("before-import")?;
    let conn = db.connect()?;
    let tx = conn.unchecked_transaction()?;

    let title_rows = object.get("titles").and_then(Value::as_array).cloned();
    let id_rows = object.get("titleIds").and_then(Value::as_array).cloned();
    let library_rows = object.get("library").and_then(Value::as_array).cloned();
    let recommendation_rows = object
        .get("recommendations")
        .and_then(Value::as_array)
        .cloned();
    let feedback_rows = object.get("feedback").and_then(Value::as_array).cloned();

    let titles = insert_rows(&tx, "titles", TITLE_COLUMNS, &["id"], title_rows.as_ref())?;
    let _ids = insert_rows(
        &tx,
        "title_ids",
        ID_COLUMNS,
        &["provider", "external_id"],
        id_rows.as_ref(),
    )?;
    let library = insert_rows(
        &tx,
        "library_entries",
        LIBRARY_COLUMNS,
        &["title_id"],
        library_rows.as_ref(),
    )?;
    let recommendations = insert_rows(
        &tx,
        "recommendations",
        RECOMMENDATION_COLUMNS,
        &["id"],
        recommendation_rows.as_ref(),
    )?;
    let feedback = insert_rows(
        &tx,
        "recommendation_feedback",
        FEEDBACK_COLUMNS,
        &["id"],
        feedback_rows.as_ref(),
    )?;

    let mut preferences = 0;
    if let Some(rows) = object.get("preferences").and_then(Value::as_array) {
        for row in rows {
            let Some(entry) = row.as_object() else {
                continue;
            };
            let key = entry.get("key").and_then(Value::as_str).unwrap_or("");
            if !key.starts_with("taste.") {
                continue;
            }
            tx.execute(
                "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)",
                params![
                    key,
                    entry.get("value").and_then(Value::as_str).unwrap_or(""),
                    entry
                        .get("updated_at")
                        .and_then(Value::as_i64)
                        .unwrap_or_else(now)
                ],
            )?;
            preferences += 1;
        }
    }

    tx.commit()?;

    Ok(TransferSummary {
        titles,
        library,
        recommendations,
        feedback,
        preferences,
        backup: backup.to_string_lossy().to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Title, TitleKind};
    use crate::store;

    fn test_db(name: &str) -> Db {
        let path = std::env::temp_dir().join(format!(
            "reelmind-transfer-test-{}-{name}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let db = Db::new(path);
        db.initialize().expect("schema");
        db
    }

    fn seed(db: &Db) {
        let conn = db.connect().expect("connect");
        let mut title = Title::new(
            "tmdb:movie:438631".to_string(),
            TitleKind::Movie,
            "Dune".to_string(),
            "tmdb",
        );
        title.year = Some(2021);
        title.genres = vec!["Science Fiction".to_string()];
        title.external_ids.tmdb = Some("438631".to_string());
        store::upsert_many(&conn, &[title]).expect("title");
        crate::library::save(
            &conn,
            crate::library::EntryInput {
                title_id: "tmdb:movie:438631".to_string(),
                status: crate::library::LibraryStatus::Watched,
                rating: Some(9.0),
                recommend: true,
                rewatch_count: 1,
                last_watched_at: Some("2026-12-01".to_string()),
                note: Some("Loud and huge.".to_string()),
                liked_aspects: vec!["music".to_string()],
                disliked_aspects: vec![],
                vibe_tags: vec!["epic".to_string()],
            },
        )
        .expect("library");
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('taste.dub_sub', '\"sub\"', 1)",
            [],
        )
        .expect("preference");
    }

    #[test]
    fn exports_without_the_api_key_and_imports_into_a_fresh_database() {
        let source = test_db("source");
        seed(&source);
        let conn = source.connect().expect("connect");
        conn.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES ('tmdb_api_key', 'secret', 1)",
            [],
        )
        .expect("secret");

        let json = export(&conn).expect("export");
        assert!(json.contains("Dune"));
        assert!(
            !json.contains("secret"),
            "the API key must never be exported"
        );
        assert!(!json.contains("tmdb_api_key"));
        let parsed: Value = serde_json::from_str(&json).expect("json");
        assert_eq!(parsed["format"], FORMAT);
        assert_eq!(parsed["schemaVersion"], 6);

        let target = test_db("target");
        let summary = import(&target, &json).expect("import");
        assert_eq!(summary.titles, 1);
        assert_eq!(summary.library, 1);
        assert_eq!(summary.preferences, 1);
        assert!(std::path::Path::new(&summary.backup).exists());

        let target_conn = target.connect().expect("connect");
        assert_eq!(store::count(&target_conn).expect("count"), 1);
        let entry = crate::library::get(&target_conn, "tmdb:movie:438631")
            .expect("entry")
            .expect("present");
        assert_eq!(entry.rating, Some(9.0));
        assert_eq!(entry.note.as_deref(), Some("Loud and huge."));

        // Importing again into the populated database must merge, not replace a
        // title that still has a library row (which would trip the foreign key).
        let again = import(&target, &json).expect("second import");
        assert_eq!(again.library, 1);
        assert_eq!(
            store::count(&target.connect().expect("connect")).expect("count"),
            1
        );
    }

    #[test]
    fn refuses_a_non_reelmind_file() {
        let db = test_db("invalid");
        let error = import(&db, r#"{"format":"other","version":1}"#).expect_err("refuse");
        assert!(error.to_string().contains("not a ReelMind export"));
    }
}
