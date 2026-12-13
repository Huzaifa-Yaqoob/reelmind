use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension};

use crate::db::now;
use crate::error::AppError;
use crate::model::{ExternalIds, Title, TitleKind};

/// Upsert normalized titles plus their provider ids. Safe to call on every search.
pub fn upsert_many(conn: &Connection, titles: &[Title]) -> Result<(), AppError> {
    if titles.is_empty() {
        return Ok(());
    }

    let tx = conn.unchecked_transaction()?;

    {
        let mut stmt = tx.prepare(
            "INSERT INTO titles (
                 id, kind, title, original_title, year, synopsis, genres, studios, keywords, people,
                 runtime_minutes, episode_count, season_count, poster_url, backdrop_url, popularity,
                 source, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT (id) DO UPDATE SET
                 kind = excluded.kind,
                 title = excluded.title,
                 original_title = excluded.original_title,
                 year = coalesce(excluded.year, titles.year),
                 synopsis = coalesce(excluded.synopsis, titles.synopsis),
                 genres = CASE WHEN excluded.genres = '[]' THEN titles.genres ELSE excluded.genres END,
                 studios = CASE WHEN excluded.studios = '[]' THEN titles.studios ELSE excluded.studios END,
                 keywords = CASE WHEN excluded.keywords = '[]' THEN titles.keywords ELSE excluded.keywords END,
                 people = CASE WHEN excluded.people = '[]' THEN titles.people ELSE excluded.people END,
                 runtime_minutes = coalesce(excluded.runtime_minutes, titles.runtime_minutes),
                 episode_count = coalesce(excluded.episode_count, titles.episode_count),
                 season_count = coalesce(excluded.season_count, titles.season_count),
                 poster_url = coalesce(excluded.poster_url, titles.poster_url),
                 backdrop_url = coalesce(excluded.backdrop_url, titles.backdrop_url),
                 popularity = excluded.popularity,
                 source = excluded.source,
                 updated_at = excluded.updated_at",
        )?;

        for title in titles {
            stmt.execute(rusqlite::params![
                title.id,
                title.kind.as_str(),
                title.title,
                title.original_title,
                title.year,
                title.synopsis,
                serde_json::to_string(&title.genres).unwrap_or_else(|_| "[]".to_string()),
                serde_json::to_string(&title.studios).unwrap_or_else(|_| "[]".to_string()),
                serde_json::to_string(&title.keywords).unwrap_or_else(|_| "[]".to_string()),
                serde_json::to_string(&title.people).unwrap_or_else(|_| "[]".to_string()),
                title.runtime_minutes,
                title.episode_count,
                title.season_count,
                title.poster_url,
                title.backdrop_url,
                title.popularity,
                title.source,
                now(),
            ])?;
        }
    }

    {
        let mut stmt = tx.prepare(
            "INSERT INTO title_ids (provider, external_id, title_id) VALUES (?1, ?2, ?3)
             ON CONFLICT (provider, external_id) DO UPDATE SET title_id = excluded.title_id",
        )?;

        for title in titles {
            for (provider, external_id) in title.external_ids.pairs() {
                stmt.execute(rusqlite::params![provider, external_id, title.id])?;
            }
        }
    }

    tx.commit()?;
    Ok(())
}

pub fn load(conn: &Connection, id: &str) -> Result<Option<Title>, AppError> {
    let mut genres_json = String::from("[]");
    let mut studios_json = String::from("[]");
    let mut keywords_json = String::from("[]");
    let mut people_json = String::from("[]");
    let found = conn
        .query_row(
            "SELECT id, kind, title, original_title, year, synopsis, genres, studios, keywords,
                    people, runtime_minutes, episode_count, season_count, poster_url, backdrop_url,
                    popularity, source
             FROM titles WHERE id = ?1",
            [id],
            |row| {
                genres_json = row.get(6)?;
                studios_json = row.get(7)?;
                keywords_json = row.get(8)?;
                people_json = row.get(9)?;
                let kind_raw: String = row.get(1)?;
                let kind = TitleKind::parse(&kind_raw).ok_or_else(|| {
                    rusqlite::Error::InvalidColumnType(
                        1,
                        "kind".to_string(),
                        rusqlite::types::Type::Text,
                    )
                })?;
                Ok(Title {
                    id: row.get(0)?,
                    kind,
                    title: row.get(2)?,
                    original_title: row.get(3)?,
                    year: row.get(4)?,
                    synopsis: row.get(5)?,
                    genres: Vec::new(),
                    studios: Vec::new(),
                    keywords: Vec::new(),
                    people: Vec::new(),
                    runtime_minutes: row.get(10)?,
                    episode_count: row.get(11)?,
                    season_count: row.get(12)?,
                    poster_url: row.get(13)?,
                    backdrop_url: row.get(14)?,
                    popularity: row.get(15)?,
                    source: row.get(16)?,
                    external_ids: ExternalIds::default(),
                })
            },
        )
        .optional()?;

    let Some(mut title) = found else {
        return Ok(None);
    };

    title.genres = serde_json::from_str(&genres_json).unwrap_or_default();
    title.studios = serde_json::from_str(&studios_json).unwrap_or_default();
    title.keywords = serde_json::from_str(&keywords_json).unwrap_or_default();
    title.people = serde_json::from_str(&people_json).unwrap_or_default();
    title.external_ids = ids_for(conn, id)?;
    Ok(Some(title))
}

pub fn ids_for(conn: &Connection, title_id: &str) -> Result<ExternalIds, AppError> {
    let mut stmt =
        conn.prepare("SELECT provider, external_id FROM title_ids WHERE title_id = ?1")?;
    let rows = stmt.query_map([title_id], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;

    let mut ids = ExternalIds::default();
    for row in rows {
        let (provider, external_id) = row?;
        match provider.as_str() {
            "tmdb" => ids.tmdb = Some(external_id),
            "imdb" => ids.imdb = Some(external_id),
            "anilist" => ids.anilist = Some(external_id),
            "mal" => ids.mal = Some(external_id),
            _ => {}
        }
    }
    Ok(ids)
}

pub fn ids_for_many(
    conn: &Connection,
    title_ids: &[String],
) -> Result<HashMap<String, ExternalIds>, AppError> {
    let mut out = HashMap::new();
    for id in title_ids {
        out.insert(id.clone(), ids_for(conn, id)?);
    }
    Ok(out)
}

pub fn updated_at(conn: &Connection, id: &str) -> Result<Option<i64>, AppError> {
    let stamp = conn
        .query_row("SELECT updated_at FROM titles WHERE id = ?1", [id], |row| {
            row.get(0)
        })
        .optional()?;
    Ok(stamp)
}

/// When the detail record was last fetched. `None` means only a search summary is stored.
pub fn enriched_at(conn: &Connection, id: &str) -> Result<Option<i64>, AppError> {
    let stamp = conn
        .query_row(
            "SELECT enriched_at FROM titles WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    Ok(stamp)
}

pub fn mark_enriched(conn: &Connection, id: &str) -> Result<(), AppError> {
    conn.execute(
        "UPDATE titles SET enriched_at = ?2 WHERE id = ?1",
        rusqlite::params![id, now()],
    )?;
    Ok(())
}

pub fn count(conn: &Connection) -> Result<i64, AppError> {
    let total = conn.query_row("SELECT COUNT(*) FROM titles", [], |row| row.get(0))?;
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;

    fn test_db(name: &str) -> Db {
        let path = std::env::temp_dir().join(format!(
            "reelmind-store-test-{}-{name}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let db = Db::new(path);
        db.initialize().expect("schema");
        db
    }

    fn sample(id: &str, kind: TitleKind) -> Title {
        let mut title = Title::new(id.to_string(), kind, "Sample".to_string(), "tmdb");
        title.year = Some(2024);
        title.genres = vec!["Drama".to_string()];
        title.external_ids.tmdb = Some("42".to_string());
        title
    }

    #[test]
    fn round_trips_a_title() {
        let db = test_db("roundtrip");
        let conn = db.connect().expect("connect");
        upsert_many(&conn, &[sample("tmdb:movie:42", TitleKind::Movie)]).expect("upsert");

        let loaded = load(&conn, "tmdb:movie:42")
            .expect("load")
            .expect("present");
        assert_eq!(loaded.title, "Sample");
        assert_eq!(loaded.kind, TitleKind::Movie);
        assert_eq!(loaded.genres, vec!["Drama".to_string()]);
        assert_eq!(loaded.external_ids.tmdb.as_deref(), Some("42"));
    }

    #[test]
    fn enrichment_is_tracked_separately_from_a_search_summary() {
        let db = test_db("enrich");
        let conn = db.connect().expect("connect");
        upsert_many(&conn, &[sample("tmdb:movie:42", TitleKind::Movie)]).expect("upsert");

        assert_eq!(
            enriched_at(&conn, "tmdb:movie:42").expect("read"),
            None,
            "a search row must not look like a fetched detail"
        );

        mark_enriched(&conn, "tmdb:movie:42").expect("mark");
        assert!(enriched_at(&conn, "tmdb:movie:42").expect("read").is_some());
    }

    #[test]
    fn second_upsert_keeps_richer_fields_and_adds_ids() {
        let db = test_db("merge");
        let conn = db.connect().expect("connect");
        upsert_many(&conn, &[sample("tmdb:movie:42", TitleKind::Movie)]).expect("first");

        let mut richer = sample("tmdb:movie:42", TitleKind::Movie);
        richer.synopsis = Some("A plot".to_string());
        richer.runtime_minutes = Some(101);
        richer.genres = Vec::new();
        richer.external_ids.imdb = Some("tt1".to_string());
        upsert_many(&conn, &[richer]).expect("second");

        let loaded = load(&conn, "tmdb:movie:42")
            .expect("load")
            .expect("present");
        assert_eq!(loaded.synopsis.as_deref(), Some("A plot"));
        assert_eq!(loaded.runtime_minutes, Some(101));
        assert_eq!(
            loaded.genres,
            vec!["Drama".to_string()],
            "an empty genre list must not erase the known genres"
        );
        assert_eq!(loaded.external_ids.imdb.as_deref(), Some("tt1"));
        assert_eq!(count(&conn).expect("count"), 1);
    }
}
