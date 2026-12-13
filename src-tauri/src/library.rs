//! The person's own shelf: status, rating, structured taste and free-form notes.
//!
//! Metadata is fetched, but taste is authored. This module owns the vocabulary and the
//! invariants that make that data usable by later scoring and by the MCP server:
//!
//! * a rating is always a half step on a 1–10 scale,
//! * a rating always carries at least one structured reason,
//! * aspect words come from a closed list, while vibe tags stay free-form.

use chrono::NaiveDate;
use rusqlite::types::Value;
use rusqlite::{params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::now;
use crate::error::AppError;
use crate::model::{Title, TitleKind};
use crate::store;

/// Closed vocabulary. It is the contract the MCP server and the skill will speak later,
/// so do not add words casually — add them in one release and migrate old rows.
pub const ASPECTS: [&str; 8] = [
    "story",
    "characters",
    "pacing",
    "animation",
    "music",
    "tone",
    "twist",
    "world-building",
];

pub const MAX_VIBE_TAGS: usize = 8;
pub const MAX_TAG_LEN: usize = 32;
pub const MAX_NOTE_LEN: usize = 4000;
pub const MAX_REWATCHES: i32 = 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LibraryStatus {
    Wishlist,
    Watching,
    Watched,
    Dropped,
}

impl LibraryStatus {
    pub const ALL: [Self; 4] = [Self::Wishlist, Self::Watching, Self::Watched, Self::Dropped];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Wishlist => "wishlist",
            Self::Watching => "watching",
            Self::Watched => "watched",
            Self::Dropped => "dropped",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "wishlist" => Some(Self::Wishlist),
            "watching" => Some(Self::Watching),
            "watched" => Some(Self::Watched),
            "dropped" => Some(Self::Dropped),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LibrarySort {
    Recent,
    Title,
    Rating,
    Year,
    LastWatched,
}

impl LibrarySort {
    fn order_by(self) -> &'static str {
        match self {
            Self::Recent => "e.updated_at DESC, t.title COLLATE NOCASE",
            Self::Title => "t.title COLLATE NOCASE",
            Self::Rating => "e.rating_x2 IS NULL, e.rating_x2 DESC, t.title COLLATE NOCASE",
            Self::Year => "t.year IS NULL, t.year DESC, t.title COLLATE NOCASE",
            Self::LastWatched => {
                "e.last_watched_at IS NULL, e.last_watched_at DESC, t.title COLLATE NOCASE"
            }
        }
    }
}

/// What the editor sends. Everything is optional except the status and the title, so a
/// partial update replaces the whole entry instead of needing field-by-field patches.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryInput {
    pub title_id: String,
    pub status: LibraryStatus,
    #[serde(default)]
    pub rating: Option<f64>,
    #[serde(default)]
    pub recommend: bool,
    #[serde(default)]
    pub rewatch_count: i32,
    #[serde(default)]
    pub last_watched_at: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub liked_aspects: Vec<String>,
    #[serde(default)]
    pub disliked_aspects: Vec<String>,
    #[serde(default)]
    pub vibe_tags: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryEntry {
    pub status: LibraryStatus,
    pub rating: Option<f64>,
    pub recommend: bool,
    pub rewatch_count: i32,
    pub last_watched_at: Option<String>,
    pub note: Option<String>,
    pub liked_aspects: Vec<String>,
    pub disliked_aspects: Vec<String>,
    pub vibe_tags: Vec<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub title: Title,
    pub entry: LibraryEntry,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LibraryFilter {
    pub kind: Option<TitleKind>,
    pub status: Option<LibraryStatus>,
    /// Inclusive lower/upper bounds on the 1–10 half-step rating.
    pub min_rating: Option<f64>,
    pub max_rating: Option<f64>,
    /// `Some(true)` keeps only rated entries, `Some(false)` only unrated ones.
    pub rated: Option<bool>,
    pub genre: Option<String>,
    pub year_from: Option<i32>,
    pub year_to: Option<i32>,
    pub query: Option<String>,
    pub sort: Option<LibrarySort>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryRow {
    pub title_id: String,
    pub title: String,
    pub kind: TitleKind,
    pub year: Option<i32>,
    pub poster_url: Option<String>,
    pub genres: Vec<String>,
    pub status: LibraryStatus,
    pub rating: Option<f64>,
    pub recommend: bool,
    pub rewatch_count: i32,
    pub last_watched_at: Option<String>,
    pub liked_aspects: Vec<String>,
    pub disliked_aspects: Vec<String>,
    pub vibe_tags: Vec<String>,
    pub note: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryCounts {
    pub total: i64,
    pub wishlist: i64,
    pub watching: i64,
    pub watched: i64,
    pub dropped: i64,
    pub rated: i64,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFacets {
    pub genres: Vec<String>,
    pub year_min: Option<i32>,
    pub year_max: Option<i32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPage {
    pub rows: Vec<LibraryRow>,
    pub counts: LibraryCounts,
    pub facets: LibraryFacets,
}

/// Validate and normalise editor input, without touching the database.
///
/// Every error is a full sentence the interface can show as-is.
pub fn clean(input: EntryInput) -> Result<EntryInput, AppError> {
    let title_id = input.title_id.trim().to_string();
    if title_id.is_empty() {
        return Err(AppError::msg("Pick a title before saving a library entry."));
    }

    let rating = match input.rating {
        None => None,
        Some(value) => {
            if !value.is_finite() || !(1.0..=10.0).contains(&value) {
                return Err(AppError::msg(
                    "A rating has to be between 1 and 10 on the half-step scale.",
                ));
            }
            let doubled = value * 2.0;
            if (doubled - doubled.round()).abs() > 0.001 {
                return Err(AppError::msg(
                    "Ratings move in half steps: 7.5 is allowed, 7.3 is not.",
                ));
            }
            Some(doubled.round() / 2.0)
        }
    };

    let liked_aspects = clean_aspects(&input.liked_aspects)?;
    let disliked_aspects = clean_aspects(&input.disliked_aspects)?;

    if liked_aspects
        .iter()
        .any(|word| disliked_aspects.contains(word))
    {
        return Err(AppError::msg(
            "An aspect cannot be both something you liked and something you did not.",
        ));
    }

    if rating.is_some() && liked_aspects.is_empty() && disliked_aspects.is_empty() {
        return Err(AppError::msg(
            "A rating needs at least one structured reason: pick what you liked or disliked.",
        ));
    }

    if rating.is_some() && input.status == LibraryStatus::Wishlist {
        return Err(AppError::msg(
            "A wishlist title cannot be rated before you have watched it.",
        ));
    }

    if input.rewatch_count < 0 || input.rewatch_count > MAX_REWATCHES {
        return Err(AppError::msg(format!(
            "Rewatch count has to be between 0 and {MAX_REWATCHES}."
        )));
    }

    let last_watched_at = match input.last_watched_at.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(value) => {
            NaiveDate::parse_from_str(value, "%Y-%m-%d").map_err(|_| {
                AppError::msg(format!(
                    "'{value}' is not a date ReelMind can read (use YYYY-MM-DD)."
                ))
            })?;
            Some(value.to_string())
        }
    };

    let note = match input.note.as_deref().map(str::trim) {
        None | Some("") => None,
        Some(value) if value.chars().count() > MAX_NOTE_LEN => {
            return Err(AppError::msg(format!(
                "A note can be at most {MAX_NOTE_LEN} characters."
            )));
        }
        Some(value) => Some(value.to_string()),
    };

    let vibe_tags = clean_tags(&input.vibe_tags)?;

    Ok(EntryInput {
        title_id,
        status: input.status,
        rating,
        recommend: input.recommend,
        rewatch_count: input.rewatch_count,
        last_watched_at,
        note,
        liked_aspects,
        disliked_aspects,
        vibe_tags,
    })
}

fn clean_aspects(values: &[String]) -> Result<Vec<String>, AppError> {
    let mut out = Vec::new();
    for raw in values {
        let word = raw.trim().to_lowercase();
        if word.is_empty() {
            continue;
        }
        if !ASPECTS.contains(&word.as_str()) {
            return Err(AppError::msg(format!(
                "'{word}' is not one of ReelMind's taste aspects. The closed list is: {}.",
                ASPECTS.join(", ")
            )));
        }
        if !out.contains(&word) {
            out.push(word);
        }
    }
    Ok(out)
}

fn clean_tags(values: &[String]) -> Result<Vec<String>, AppError> {
    let mut out: Vec<String> = Vec::new();
    for raw in values {
        let tag = raw.trim().to_lowercase();
        if tag.is_empty() {
            continue;
        }
        if tag.chars().count() > MAX_TAG_LEN {
            return Err(AppError::msg(format!(
                "A vibe tag can be at most {MAX_TAG_LEN} characters: '{tag}' is too long."
            )));
        }
        if !out.contains(&tag) {
            out.push(tag);
        }
    }
    if out.len() > MAX_VIBE_TAGS {
        return Err(AppError::msg(format!(
            "Keep at most {MAX_VIBE_TAGS} vibe tags per title."
        )));
    }
    Ok(out)
}

fn rating_from_x2(value: Option<i64>) -> Option<f64> {
    value.map(|half| half as f64 / 2.0)
}

fn rating_to_x2(rating: Option<f64>) -> Option<i64> {
    rating.map(|value| (value * 2.0).round() as i64)
}

fn parse_list(json: &str) -> Vec<String> {
    serde_json::from_str(json).unwrap_or_default()
}

fn list_json(values: &[String]) -> String {
    serde_json::to_string(values).unwrap_or_else(|_| "[]".to_string())
}

pub fn save(conn: &Connection, input: EntryInput) -> Result<LibraryEntry, AppError> {
    let input = clean(input)?;

    let exists: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM titles WHERE id = ?1)",
        [&input.title_id],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(AppError::msg(
            "That title is not stored yet. Search for it once, then add it to your library.",
        ));
    }

    let stamp = now();
    conn.execute(
        "INSERT INTO library_entries (
             title_id, status, rating_x2, recommend, rewatch_count, last_watched_at,
             note, liked_aspects, disliked_aspects, vibe_tags, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)
         ON CONFLICT (title_id) DO UPDATE SET
             status = excluded.status,
             rating_x2 = excluded.rating_x2,
             recommend = excluded.recommend,
             rewatch_count = excluded.rewatch_count,
             last_watched_at = excluded.last_watched_at,
             note = excluded.note,
             liked_aspects = excluded.liked_aspects,
             disliked_aspects = excluded.disliked_aspects,
             vibe_tags = excluded.vibe_tags,
             updated_at = excluded.updated_at",
        rusqlite::params![
            input.title_id,
            input.status.as_str(),
            rating_to_x2(input.rating),
            input.recommend as i32,
            input.rewatch_count,
            input.last_watched_at,
            input.note,
            list_json(&input.liked_aspects),
            list_json(&input.disliked_aspects),
            list_json(&input.vibe_tags),
            stamp,
        ],
    )?;

    get(conn, &input.title_id)?
        .ok_or_else(|| AppError::msg("The library entry could not be read back after saving."))
}

pub fn get(conn: &Connection, title_id: &str) -> Result<Option<LibraryEntry>, AppError> {
    let found = conn
        .query_row(
            "SELECT status, rating_x2, recommend, rewatch_count, last_watched_at, note,
                    liked_aspects, disliked_aspects, vibe_tags, created_at, updated_at
             FROM library_entries WHERE title_id = ?1",
            [title_id],
            |row| {
                let status_raw: String = row.get(0)?;
                let status = LibraryStatus::parse(&status_raw).ok_or_else(|| {
                    rusqlite::Error::InvalidColumnType(
                        0,
                        "status".to_string(),
                        rusqlite::types::Type::Text,
                    )
                })?;
                Ok(LibraryEntry {
                    status,
                    rating: rating_from_x2(row.get(1)?),
                    recommend: row.get::<_, i64>(2)? != 0,
                    rewatch_count: row.get(3)?,
                    last_watched_at: row.get(4)?,
                    note: row.get(5)?,
                    liked_aspects: parse_list(&row.get::<_, String>(6)?),
                    disliked_aspects: parse_list(&row.get::<_, String>(7)?),
                    vibe_tags: parse_list(&row.get::<_, String>(8)?),
                    created_at: row.get(9)?,
                    updated_at: row.get(10)?,
                })
            },
        )
        .optional()?;
    Ok(found)
}

pub fn item(conn: &Connection, title_id: &str) -> Result<Option<LibraryItem>, AppError> {
    let Some(entry) = get(conn, title_id)? else {
        return Ok(None);
    };
    let Some(title) = store::load(conn, title_id)? else {
        return Ok(None);
    };
    Ok(Some(LibraryItem { title, entry }))
}

pub fn remove(conn: &Connection, title_id: &str) -> Result<bool, AppError> {
    let removed = conn.execute(
        "DELETE FROM library_entries WHERE title_id = ?1",
        [title_id],
    )?;
    Ok(removed > 0)
}

fn push_filter(sql: &mut String, values: &mut Vec<Value>, clause: &str, value: Value) {
    sql.push_str(clause);
    values.push(value);
}

fn filter_clause(filter: &LibraryFilter, values: &mut Vec<Value>) -> String {
    let mut sql = String::from(" WHERE 1 = 1");

    if let Some(kind) = filter.kind {
        push_filter(
            &mut sql,
            values,
            " AND t.kind = ?",
            Value::Text(kind.as_str().to_string()),
        );
    }
    if let Some(status) = filter.status {
        push_filter(
            &mut sql,
            values,
            " AND e.status = ?",
            Value::Text(status.as_str().to_string()),
        );
    }
    if let Some(min) = filter.min_rating {
        push_filter(
            &mut sql,
            values,
            " AND e.rating_x2 >= ?",
            Value::Integer(rating_to_x2(Some(min)).unwrap_or(0)),
        );
    }
    if let Some(max) = filter.max_rating {
        push_filter(
            &mut sql,
            values,
            " AND e.rating_x2 <= ?",
            Value::Integer(rating_to_x2(Some(max)).unwrap_or(0)),
        );
    }
    if let Some(rated) = filter.rated {
        sql.push_str(if rated {
            " AND e.rating_x2 IS NOT NULL"
        } else {
            " AND e.rating_x2 IS NULL"
        });
    }
    if let Some(genre) = filter
        .genre
        .as_deref()
        .map(str::trim)
        .filter(|g| !g.is_empty())
    {
        push_filter(
            &mut sql,
            values,
            " AND EXISTS (SELECT 1 FROM json_each(t.genres) WHERE value = ? COLLATE NOCASE)",
            Value::Text(genre.to_string()),
        );
    }
    if let Some(year) = filter.year_from {
        push_filter(
            &mut sql,
            values,
            " AND t.year >= ?",
            Value::Integer(year.into()),
        );
    }
    if let Some(year) = filter.year_to {
        push_filter(
            &mut sql,
            values,
            " AND t.year <= ?",
            Value::Integer(year.into()),
        );
    }
    if let Some(query) = filter
        .query
        .as_deref()
        .map(str::trim)
        .filter(|q| !q.is_empty())
    {
        sql.push_str(
            " AND (t.title LIKE ? COLLATE NOCASE OR t.original_title LIKE ? COLLATE NOCASE)",
        );
        let pattern = format!("%{query}%");
        values.push(Value::Text(pattern.clone()));
        values.push(Value::Text(pattern));
    }

    sql
}

pub fn list(conn: &Connection, filter: &LibraryFilter) -> Result<LibraryPage, AppError> {
    let mut values: Vec<Value> = Vec::new();
    let where_sql = filter_clause(filter, &mut values);
    let order = filter.sort.unwrap_or(LibrarySort::Recent).order_by();

    let sql = format!(
        "SELECT t.id, t.title, t.kind, t.year, t.poster_url, t.genres,
                e.status, e.rating_x2, e.recommend, e.rewatch_count, e.last_watched_at,
                e.liked_aspects, e.disliked_aspects, e.vibe_tags, e.note, e.updated_at
         FROM library_entries e
         JOIN titles t ON t.id = e.title_id
         {where_sql}
         ORDER BY {order}
         LIMIT 20000"
    );

    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params_from_iter(values.iter()), |row| {
            let kind_raw: String = row.get(2)?;
            let kind = TitleKind::parse(&kind_raw).ok_or_else(|| {
                rusqlite::Error::InvalidColumnType(
                    2,
                    "kind".to_string(),
                    rusqlite::types::Type::Text,
                )
            })?;
            let status_raw: String = row.get(6)?;
            let status = LibraryStatus::parse(&status_raw).ok_or_else(|| {
                rusqlite::Error::InvalidColumnType(
                    6,
                    "status".to_string(),
                    rusqlite::types::Type::Text,
                )
            })?;

            Ok(LibraryRow {
                title_id: row.get(0)?,
                title: row.get(1)?,
                kind,
                year: row.get(3)?,
                poster_url: row.get(4)?,
                genres: parse_list(&row.get::<_, String>(5)?),
                status,
                rating: rating_from_x2(row.get(7)?),
                recommend: row.get::<_, i64>(8)? != 0,
                rewatch_count: row.get(9)?,
                last_watched_at: row.get(10)?,
                liked_aspects: parse_list(&row.get::<_, String>(11)?),
                disliked_aspects: parse_list(&row.get::<_, String>(12)?),
                vibe_tags: parse_list(&row.get::<_, String>(13)?),
                note: row.get(14)?,
                updated_at: row.get(15)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(LibraryPage {
        rows,
        counts: counts(conn)?,
        facets: facets(conn)?,
    })
}

pub fn counts(conn: &Connection) -> Result<LibraryCounts, AppError> {
    let mut counts = LibraryCounts::default();
    let mut stmt = conn.prepare("SELECT status, COUNT(*) FROM library_entries GROUP BY status")?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    for row in rows {
        let (status, count) = row?;
        counts.total += count;
        match status.as_str() {
            "wishlist" => counts.wishlist = count,
            "watching" => counts.watching = count,
            "watched" => counts.watched = count,
            "dropped" => counts.dropped = count,
            _ => {}
        }
    }
    counts.rated = conn.query_row(
        "SELECT COUNT(*) FROM library_entries WHERE rating_x2 IS NOT NULL",
        [],
        |row| row.get(0),
    )?;
    Ok(counts)
}

pub fn facets(conn: &Connection) -> Result<LibraryFacets, AppError> {
    let mut genres = Vec::new();
    let mut stmt = conn.prepare(
        "SELECT DISTINCT j.value
         FROM library_entries e
         JOIN titles t ON t.id = e.title_id
         JOIN json_each(t.genres) j
         ORDER BY j.value COLLATE NOCASE",
    )?;
    for row in stmt.query_map([], |row| row.get::<_, String>(0))? {
        genres.push(row?);
    }

    let (year_min, year_max): (Option<i32>, Option<i32>) = conn.query_row(
        "SELECT MIN(t.year), MAX(t.year)
         FROM library_entries e JOIN titles t ON t.id = e.title_id",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;

    Ok(LibraryFacets {
        genres,
        year_min,
        year_max,
    })
}

/// One compact payload for later scoring and the MCP server.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TasteSnapshot {
    pub total: i64,
    pub rated: i64,
    pub aspects: Vec<&'static str>,
    pub statuses: Vec<&'static str>,
    pub rating_min: f64,
    pub rating_max: f64,
    pub rating_step: f64,
    pub max_vibe_tags: usize,
}

pub fn taste_snapshot(conn: &Connection) -> Result<TasteSnapshot, AppError> {
    let counts = counts(conn)?;
    Ok(TasteSnapshot {
        total: counts.total,
        rated: counts.rated,
        aspects: ASPECTS.to_vec(),
        statuses: LibraryStatus::ALL.iter().map(|s| s.as_str()).collect(),
        rating_min: 1.0,
        rating_max: 10.0,
        rating_step: 0.5,
        max_vibe_tags: MAX_VIBE_TAGS,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use crate::model::ExternalIds;

    fn test_db(name: &str) -> Db {
        let path = std::env::temp_dir().join(format!(
            "reelmind-library-test-{}-{name}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let db = Db::new(path);
        db.initialize().expect("schema");
        db
    }

    fn seed(conn: &Connection, id: &str, name: &str, kind: TitleKind, year: i32, genre: &str) {
        let mut title = Title::new(id.to_string(), kind, name.to_string(), "test");
        title.year = Some(year);
        title.genres = vec![genre.to_string()];
        title.external_ids = ExternalIds {
            tmdb: Some(id.split(':').next_back().unwrap_or("1").to_string()),
            ..Default::default()
        };
        store::upsert_many(conn, &[title]).expect("seed title");
    }

    fn input(title_id: &str, status: LibraryStatus) -> EntryInput {
        EntryInput {
            title_id: title_id.to_string(),
            status,
            rating: None,
            recommend: false,
            rewatch_count: 0,
            last_watched_at: None,
            note: None,
            liked_aspects: Vec::new(),
            disliked_aspects: Vec::new(),
            vibe_tags: Vec::new(),
        }
    }

    #[test]
    fn a_rating_must_sit_on_a_half_step() {
        let mut entry = input("tmdb:movie:1", LibraryStatus::Watched);
        entry.rating = Some(7.5);
        entry.liked_aspects = vec!["story".into()];
        assert_eq!(clean(entry.clone()).expect("7.5 is fine").rating, Some(7.5));

        entry.rating = Some(7.3);
        let error = clean(entry).expect_err("7.3 is not a half step");
        assert!(error.to_string().contains("half steps"), "{error}");
    }

    #[test]
    fn a_rating_without_a_reason_is_rejected() {
        let mut entry = input("tmdb:movie:1", LibraryStatus::Watched);
        entry.rating = Some(8.0);
        let error = clean(entry).expect_err("a rating needs a reason");
        assert!(error.to_string().contains("structured reason"), "{error}");
    }

    #[test]
    fn a_wishlist_title_cannot_be_rated() {
        let mut entry = input("tmdb:movie:1", LibraryStatus::Wishlist);
        entry.rating = Some(9.0);
        entry.liked_aspects = vec!["story".into()];
        let error = clean(entry).expect_err("wishlist is not watchable");
        assert!(error.to_string().contains("wishlist"), "{error}");
    }

    #[test]
    fn aspects_come_from_the_closed_list() {
        let mut entry = input("tmdb:movie:1", LibraryStatus::Watched);
        entry.liked_aspects = vec!["Story".into(), "vibes".into()];
        let error = clean(entry.clone()).expect_err("vibes are not an aspect");
        assert!(error.to_string().contains("closed list"), "{error}");

        entry.liked_aspects = vec!["Story".into(), "world-building".into(), "story".into()];
        let cleaned = clean(entry).expect("case and duplicates are normalised");
        assert_eq!(cleaned.liked_aspects, vec!["story", "world-building"]);
    }

    #[test]
    fn the_same_aspect_cannot_be_liked_and_disliked() {
        let mut entry = input("tmdb:movie:1", LibraryStatus::Watched);
        entry.liked_aspects = vec!["pacing".into()];
        entry.disliked_aspects = vec!["pacing".into()];
        assert!(clean(entry).is_err());
    }

    #[test]
    fn vibe_tags_are_trimmed_lowercased_and_deduped() {
        let mut entry = input("tmdb:movie:1", LibraryStatus::Watched);
        entry.vibe_tags = vec![" Cozy ".into(), "cozy".into(), "Slow Burn".into()];
        let cleaned = clean(entry).expect("tags are free-form");
        assert_eq!(cleaned.vibe_tags, vec!["cozy", "slow burn"]);
    }

    #[test]
    fn an_entry_round_trips_with_every_field() {
        let db = test_db("roundtrip");
        let conn = db.connect().expect("connect");
        seed(
            &conn,
            "tmdb:movie:1",
            "Dune",
            TitleKind::Movie,
            2021,
            "Science Fiction",
        );

        let mut entry = input("tmdb:movie:1", LibraryStatus::Watched);
        entry.rating = Some(8.5);
        entry.recommend = true;
        entry.rewatch_count = 2;
        entry.last_watched_at = Some("2026-12-01".into());
        entry.note = Some("Desert sound, huge scale.".into());
        entry.liked_aspects = vec!["music".into(), "world-building".into()];
        entry.disliked_aspects = vec!["pacing".into()];
        entry.vibe_tags = vec!["epic".into(), "slow burn".into()];

        let saved = save(&conn, entry).expect("save");
        assert_eq!(saved.rating, Some(8.5));
        assert_eq!(saved.status, LibraryStatus::Watched);
        assert!(saved.recommend);
        assert_eq!(saved.rewatch_count, 2);
        assert_eq!(saved.vibe_tags, vec!["epic", "slow burn"]);

        let loaded = get(&conn, "tmdb:movie:1").expect("get").expect("present");
        assert_eq!(loaded.liked_aspects, vec!["music", "world-building"]);
        assert_eq!(loaded.disliked_aspects, vec!["pacing"]);
    }

    #[test]
    fn saving_an_unknown_title_is_a_readable_error() {
        let db = test_db("unknown");
        let conn = db.connect().expect("connect");
        let error = save(&conn, input("tmdb:movie:404", LibraryStatus::Watched))
            .expect_err("unknown titles are refused");
        assert!(error.to_string().contains("not stored yet"), "{error}");
    }

    #[test]
    fn filters_narrow_the_shelf() {
        let db = test_db("filters");
        let conn = db.connect().expect("connect");
        seed(
            &conn,
            "tmdb:movie:1",
            "Dune",
            TitleKind::Movie,
            2021,
            "Science Fiction",
        );
        seed(
            &conn,
            "tmdb:tv:2",
            "Breaking Bad",
            TitleKind::Tv,
            2008,
            "Drama",
        );
        seed(
            &conn,
            "anilist:anime:3",
            "Frieren",
            TitleKind::Anime,
            2023,
            "Adventure",
        );

        let mut first = input("tmdb:movie:1", LibraryStatus::Watched);
        first.rating = Some(9.0);
        first.liked_aspects = vec!["story".into()];
        save(&conn, first).expect("save film");
        save(&conn, input("tmdb:tv:2", LibraryStatus::Watching)).expect("save series");
        let mut anime = input("anilist:anime:3", LibraryStatus::Watched);
        anime.rating = Some(10.0);
        anime.liked_aspects = vec!["animation".into()];
        save(&conn, anime).expect("save anime");

        let all = list(&conn, &LibraryFilter::default()).expect("list");
        assert_eq!(all.rows.len(), 3);
        assert_eq!(all.counts.rated, 2);
        assert_eq!(all.facets.genres.len(), 3);

        let films = list(
            &conn,
            &LibraryFilter {
                kind: Some(TitleKind::Movie),
                ..Default::default()
            },
        )
        .expect("kind filter");
        assert_eq!(films.rows.len(), 1);
        assert_eq!(films.rows[0].title, "Dune");

        let high = list(
            &conn,
            &LibraryFilter {
                min_rating: Some(9.5),
                ..Default::default()
            },
        )
        .expect("rating filter");
        assert_eq!(high.rows.len(), 1);
        assert_eq!(high.rows[0].title, "Frieren");

        let unrated = list(
            &conn,
            &LibraryFilter {
                status: Some(LibraryStatus::Watching),
                rated: Some(false),
                ..Default::default()
            },
        )
        .expect("status filter");
        assert_eq!(unrated.rows.len(), 1);

        let by_genre = list(
            &conn,
            &LibraryFilter {
                genre: Some("adventure".into()),
                ..Default::default()
            },
        )
        .expect("genre filter");
        assert_eq!(by_genre.rows.len(), 1);

        let by_year = list(
            &conn,
            &LibraryFilter {
                year_from: Some(2020),
                ..Default::default()
            },
        )
        .expect("year filter");
        assert_eq!(by_year.rows.len(), 2);
    }

    #[test]
    fn several_thousand_rows_still_list_quickly() {
        let db = test_db("scale");
        let conn = db.connect().expect("connect");

        let titles: Vec<Title> = (0..5_000)
            .map(|index| {
                let mut title = Title::new(
                    format!("tmdb:movie:{index}"),
                    TitleKind::Movie,
                    format!("Title {index:04}"),
                    "test",
                );
                title.year = Some(1990 + (index % 35));
                title.genres = vec![if index % 2 == 0 { "Drama" } else { "Comedy" }.to_string()];
                title.external_ids.tmdb = Some(index.to_string());
                title
            })
            .collect();
        store::upsert_many(&conn, &titles).expect("seed titles");

        let tx = conn.unchecked_transaction().expect("tx");
        for index in 0..5_000 {
            let mut entry = input(
                &format!("tmdb:movie:{index}"),
                if index % 3 == 0 {
                    LibraryStatus::Watched
                } else {
                    LibraryStatus::Wishlist
                },
            );
            if index % 3 == 0 {
                entry.rating = Some(7.0);
                entry.liked_aspects = vec!["story".into()];
            }
            save(&tx, entry).expect("save");
        }
        tx.commit().expect("commit");

        let started = std::time::Instant::now();
        let page = list(&conn, &LibraryFilter::default()).expect("list");
        let elapsed = started.elapsed();
        assert_eq!(page.rows.len(), 5_000);
        assert_eq!(page.counts.total, 5_000);
        assert!(
            elapsed.as_millis() < 2_000,
            "listing 5000 rows took {elapsed:?}, too slow for a smooth shelf"
        );
    }
}
