use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::db::now;
use crate::error::AppError;
use crate::library::{self, EntryInput, LibraryStatus};
use crate::model::Title;
use crate::store;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecommendationSignal {
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub evidence: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recommendation {
    pub id: String,
    pub batch_id: Option<String>,
    pub title: Title,
    pub score: Option<f64>,
    pub reason: Option<String>,
    pub rationale: Option<String>,
    pub signals: Vec<RecommendationSignal>,
    pub status: String,
    pub source: Option<String>,
    pub confidence: Option<String>,
    pub feedback_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    pub title: Title,
    pub score: Option<f64>,
    pub confidence: Option<String>,
    pub source: Option<String>,
    pub recommendation_id: Option<String>,
    pub status: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Queue {
    pub items: Vec<QueueItem>,
    pub next_up: Option<QueueItem>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fingerprint {
    pub recommendations_changed_at: i64,
    pub library_changed_at: i64,
    pub feedback_count: i64,
    pub recommendation_count: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Save,
    Watched,
    Reject,
    Dismiss,
}

impl Action {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "save" => Some(Self::Save),
            "watched" => Some(Self::Watched),
            "reject" => Some(Self::Reject),
            "dismiss" => Some(Self::Dismiss),
            _ => None,
        }
    }
}

fn parse_signals(raw: &str) -> Vec<RecommendationSignal> {
    serde_json::from_str(raw).unwrap_or_default()
}

fn row_to_recommendation(
    conn: &Connection,
    row: &rusqlite::Row<'_>,
) -> rusqlite::Result<Recommendation> {
    let title_id: String = row.get(2)?;
    let title = store::load(conn, &title_id)
        .map_err(|_| rusqlite::Error::InvalidQuery)?
        .ok_or_else(|| {
            rusqlite::Error::InvalidColumnType(
                2,
                "title_id".to_string(),
                rusqlite::types::Type::Text,
            )
        })?;

    Ok(Recommendation {
        id: row.get(0)?,
        batch_id: row.get(1)?,
        title,
        score: row.get(3)?,
        reason: row.get(4)?,
        signals: parse_signals(&row.get::<_, String>(5)?),
        status: row.get(6)?,
        source: row.get(7)?,
        confidence: row.get(8)?,
        rationale: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        feedback_count: row.get(12)?,
    })
}

pub fn list(
    conn: &Connection,
    status: Option<&str>,
    limit: i64,
) -> Result<Vec<Recommendation>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT r.id, r.batch_id, r.title_id, r.score, r.reason, r.signals, r.status,
                r.source, r.confidence, r.rationale, r.created_at, r.updated_at,
                (SELECT COUNT(*) FROM recommendation_feedback f WHERE f.recommendation_id = r.id)
         FROM recommendations r
         WHERE (?1 IS NULL OR r.status = ?1)
         ORDER BY r.score IS NULL, r.score DESC, r.updated_at DESC
         LIMIT ?2",
    )?;

    let rows = stmt.query_map(params![status, limit.clamp(1, 500)], |row| {
        row_to_recommendation(conn, row)
    })?;

    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn get(conn: &Connection, id: &str) -> Result<Recommendation, AppError> {
    let mut stmt = conn.prepare(
        "SELECT r.id, r.batch_id, r.title_id, r.score, r.reason, r.signals, r.status,
                r.source, r.confidence, r.rationale, r.created_at, r.updated_at,
                (SELECT COUNT(*) FROM recommendation_feedback f WHERE f.recommendation_id = r.id)
         FROM recommendations r WHERE r.id = ?1",
    )?;

    stmt.query_row([id], |row| row_to_recommendation(conn, row))
        .optional()?
        .ok_or_else(|| AppError::msg("That recommendation no longer exists."))
}

fn ensure_library(conn: &Connection, title: &Title, status: LibraryStatus) -> Result<(), AppError> {
    let existing = library::get(conn, &title.id)?;
    let input = EntryInput {
        title_id: title.id.clone(),
        status,
        rating: existing.as_ref().and_then(|entry| entry.rating),
        recommend: existing
            .as_ref()
            .map(|entry| entry.recommend)
            .unwrap_or(false),
        rewatch_count: existing
            .as_ref()
            .map(|entry| entry.rewatch_count)
            .unwrap_or(0),
        last_watched_at: existing
            .as_ref()
            .and_then(|entry| entry.last_watched_at.clone()),
        note: existing.as_ref().and_then(|entry| entry.note.clone()),
        liked_aspects: existing
            .as_ref()
            .map(|entry| entry.liked_aspects.clone())
            .unwrap_or_default(),
        disliked_aspects: existing
            .as_ref()
            .map(|entry| entry.disliked_aspects.clone())
            .unwrap_or_default(),
        vibe_tags: existing
            .as_ref()
            .map(|entry| entry.vibe_tags.clone())
            .unwrap_or_default(),
    };

    let mut input = input;
    if input.status == LibraryStatus::Wishlist && input.rating.is_some() {
        input.rating = None;
    }
    if input.status == LibraryStatus::Watched && input.last_watched_at.is_none() {
        input.last_watched_at = Some(chrono::Utc::now().format("%Y-%m-%d").to_string());
    }

    library::save(conn, input)?;
    Ok(())
}

fn write_feedback(
    conn: &Connection,
    recommendation_id: &str,
    verdict: &str,
    reason: Option<&str>,
    note: Option<&str>,
) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO recommendation_feedback (recommendation_id, verdict, reason, note, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![recommendation_id, verdict, reason, note, now()],
    )?;
    Ok(())
}

pub fn act(
    conn: &Connection,
    id: &str,
    action: Action,
    reason: Option<&str>,
    note: Option<&str>,
) -> Result<Recommendation, AppError> {
    let recommendation = get(conn, id)?;
    let title = &recommendation.title;

    let tx = conn.unchecked_transaction()?;

    let (next_status, verdict) = match action {
        Action::Save => ("saved", "up"),
        Action::Watched => ("watched", "watched"),
        Action::Reject => ("dismissed", "down"),
        Action::Dismiss => ("dismissed", "dismiss"),
    };

    if matches!(action, Action::Save) {
        ensure_library(&tx, title, LibraryStatus::Wishlist)?;
    }
    if matches!(action, Action::Watched) {
        ensure_library(&tx, title, LibraryStatus::Watched)?;
    }

    write_feedback(&tx, id, verdict, reason, note)?;
    tx.execute(
        "UPDATE recommendations SET status = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, next_status, now()],
    )?;
    tx.commit()?;

    get(conn, id)
}

fn wishlist_items(conn: &Connection, limit: i64) -> Result<Vec<QueueItem>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT e.title_id FROM library_entries e
         WHERE e.status = 'wishlist'
           AND NOT EXISTS (
             SELECT 1 FROM recommendations r
             WHERE r.title_id = e.title_id AND r.status IN ('new', 'saved')
           )
         ORDER BY e.updated_at DESC
         LIMIT ?1",
    )?;

    let ids = stmt
        .query_map([limit], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;

    let mut out = Vec::new();
    for id in ids {
        if let Some(title) = store::load(conn, &id)? {
            out.push(QueueItem {
                title,
                score: None,
                confidence: None,
                source: Some("library".to_string()),
                recommendation_id: None,
                status: "wishlist".to_string(),
                reason: None,
            });
        }
    }
    Ok(out)
}

pub fn queue(conn: &Connection, limit: i64) -> Result<Queue, AppError> {
    let recommendations = list(conn, None, limit)?;
    let mut items: Vec<QueueItem> = recommendations
        .into_iter()
        .filter(|rec| rec.status == "new" || rec.status == "saved")
        .map(|rec| QueueItem {
            title: rec.title,
            score: rec.score,
            confidence: rec.confidence,
            source: rec.source,
            recommendation_id: Some(rec.id),
            status: rec.status,
            reason: rec.reason,
        })
        .collect();

    items.extend(wishlist_items(conn, limit)?);
    items.truncate(limit.clamp(1, 100) as usize);

    let next_up = items.first().cloned();
    Ok(Queue { items, next_up })
}

/// Local related titles: overlapping genres, keywords, studios and people.
pub fn related(conn: &Connection, title_id: &str, limit: i64) -> Result<Vec<Title>, AppError> {
    let Some(target) = store::load(conn, title_id)? else {
        return Ok(Vec::new());
    };

    let mut stmt = conn.prepare("SELECT id FROM titles WHERE id <> ?1 LIMIT 3000")?;
    let ids = stmt
        .query_map([title_id], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;

    let target_genres: std::collections::HashSet<String> =
        target.genres.iter().map(|g| g.to_lowercase()).collect();
    let target_keywords: std::collections::HashSet<String> =
        target.keywords.iter().map(|k| k.to_lowercase()).collect();
    let target_studios: std::collections::HashSet<String> =
        target.studios.iter().map(|s| s.to_lowercase()).collect();
    let target_people: std::collections::HashSet<String> =
        target.people.iter().map(|p| p.to_lowercase()).collect();

    let mut scored: Vec<(i64, f64, Title)> = Vec::new();
    for id in ids {
        let Some(title) = store::load(conn, &id)? else {
            continue;
        };
        let mut overlap = 0_i64;
        overlap += title
            .genres
            .iter()
            .filter(|g| target_genres.contains(&g.to_lowercase()))
            .count() as i64;
        overlap += title
            .keywords
            .iter()
            .filter(|k| target_keywords.contains(&k.to_lowercase()))
            .count() as i64;
        overlap += title
            .studios
            .iter()
            .filter(|s| target_studios.contains(&s.to_lowercase()))
            .count() as i64;
        overlap += title
            .people
            .iter()
            .filter(|p| target_people.contains(&p.to_lowercase()))
            .count() as i64;
        if overlap == 0 {
            continue;
        }
        // A related list is mostly about shared identity; popularity only breaks ties.
        scored.push((overlap, title.popularity, title));
    }

    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal))
    });
    scored.truncate(limit.clamp(1, 24) as usize);
    Ok(scored.into_iter().map(|(_, _, title)| title).collect())
}

pub fn fingerprint(conn: &Connection) -> Result<Fingerprint, AppError> {
    // Count + sum catches inserts and same-second updates, not just a new maximum.
    let recommendations_changed_at = conn.query_row(
        "SELECT COUNT(*) + COALESCE(SUM(updated_at), 0) FROM recommendations",
        [],
        |row| row.get(0),
    )?;
    let library_changed_at = conn.query_row(
        "SELECT COUNT(*) + COALESCE(SUM(updated_at), 0) FROM library_entries",
        [],
        |row| row.get(0),
    )?;
    let feedback_count =
        conn.query_row("SELECT COUNT(*) FROM recommendation_feedback", [], |row| {
            row.get(0)
        })?;
    let recommendation_count =
        conn.query_row("SELECT COUNT(*) FROM recommendations", [], |row| row.get(0))?;

    Ok(Fingerprint {
        recommendations_changed_at,
        library_changed_at,
        feedback_count,
        recommendation_count,
    })
}

/// A compact count for the Settings screen.
pub fn counts(conn: &Connection) -> Result<(i64, i64), AppError> {
    let total = conn.query_row("SELECT COUNT(*) FROM recommendations", [], |row| row.get(0))?;
    let fresh = conn.query_row(
        "SELECT COUNT(*) FROM recommendations WHERE status = 'new'",
        [],
        |row| row.get(0),
    )?;
    Ok((total, fresh))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use crate::model::TitleKind;

    fn test_db(name: &str) -> Db {
        let path = std::env::temp_dir().join(format!(
            "reelmind-rec-test-{}-{name}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let db = Db::new(path);
        db.initialize().expect("schema");
        db
    }

    fn seed(conn: &Connection) {
        let mut title = Title::new(
            "tmdb:movie:438631".to_string(),
            TitleKind::Movie,
            "Dune".to_string(),
            "tmdb",
        );
        title.year = Some(2021);
        title.genres = vec!["Science Fiction".to_string(), "Adventure".to_string()];
        title.keywords = vec!["desert".to_string(), "prophecy".to_string()];
        title.studios = vec!["Legendary Pictures".to_string()];
        title.external_ids.tmdb = Some("438631".to_string());
        store::upsert_many(conn, &[title]).expect("seed");
    }

    fn recommendation(conn: &Connection) {
        conn.execute(
            "INSERT INTO recommendations (id, batch_id, title_id, score, reason, signals, status,
                source, confidence, rationale, created_at, updated_at)
             VALUES ('rec_1', 'run_1', 'tmdb:movie:438631', 0.87, 'Because tone.',
                '[{\"key\":\"aspect:tone\",\"label\":\"Tone\",\"weight\":0.7,\"kind\":\"aspect\"}]',
                'new', 'affinity', 'high', NULL, 1, 1)",
            [],
        )
        .expect("recommendation");
    }

    #[test]
    fn lists_with_the_title_and_signals() {
        let db = test_db("list");
        let conn = db.connect().expect("connect");
        seed(&conn);
        recommendation(&conn);

        let rows = list(&conn, Some("new"), 20).expect("list");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].title.title, "Dune");
        assert_eq!(rows[0].signals[0].key, "aspect:tone");
        assert_eq!(rows[0].confidence.as_deref(), Some("high"));
    }

    #[test]
    fn saving_adds_it_to_the_wishlist_without_losing_the_recommendation() {
        let db = test_db("save");
        let conn = db.connect().expect("connect");
        seed(&conn);
        recommendation(&conn);

        let saved = act(&conn, "rec_1", Action::Save, None, None).expect("save");
        assert_eq!(saved.status, "saved");
        assert_eq!(saved.feedback_count, 1);

        let entry = library::get(&conn, "tmdb:movie:438631")
            .expect("entry")
            .expect("wishlist entry");
        assert_eq!(entry.status, LibraryStatus::Wishlist);
    }

    #[test]
    fn rejecting_stores_the_structured_reason() {
        let db = test_db("reject");
        let conn = db.connect().expect("connect");
        seed(&conn);
        recommendation(&conn);

        let rejected = act(
            &conn,
            "rec_1",
            Action::Reject,
            Some("too-slow"),
            Some("Dragged."),
        )
        .expect("reject");
        assert_eq!(rejected.status, "dismissed");

        let reason: String = conn
            .query_row(
                "SELECT reason FROM recommendation_feedback WHERE recommendation_id = 'rec_1'",
                [],
                |row| row.get(0),
            )
            .expect("feedback");
        assert_eq!(reason, "too-slow");
    }

    #[test]
    fn queue_orders_recommendations_before_plain_wishlist_rows() {
        let db = test_db("queue");
        let conn = db.connect().expect("connect");
        seed(&conn);
        recommendation(&conn);

        let mut second = Title::new(
            "tmdb:movie:693134".to_string(),
            TitleKind::Movie,
            "Dune: Part Two".to_string(),
            "tmdb",
        );
        second.genres = vec!["Science Fiction".to_string()];
        second.external_ids.tmdb = Some("693134".to_string());
        store::upsert_many(&conn, &[second]).expect("second");
        library::save(
            &conn,
            EntryInput {
                title_id: "tmdb:movie:693134".to_string(),
                status: LibraryStatus::Wishlist,
                rating: None,
                recommend: false,
                rewatch_count: 0,
                last_watched_at: None,
                note: None,
                liked_aspects: Vec::new(),
                disliked_aspects: Vec::new(),
                vibe_tags: Vec::new(),
            },
        )
        .expect("wishlist");

        let queue = queue(&conn, 20).expect("queue");
        assert_eq!(queue.items.len(), 2);
        assert_eq!(queue.next_up.as_ref().expect("next").title.title, "Dune");
        assert!(queue.items[0].score.unwrap_or(0.0) > 0.0);
    }

    #[test]
    fn related_titles_share_features() {
        let db = test_db("related");
        let conn = db.connect().expect("connect");
        seed(&conn);

        let mut other = Title::new(
            "tmdb:movie:1".to_string(),
            TitleKind::Movie,
            "Another Desert".to_string(),
            "tmdb",
        );
        other.genres = vec!["Science Fiction".to_string()];
        other.keywords = vec!["desert".to_string()];
        store::upsert_many(&conn, &[other]).expect("other");

        let rows = related(&conn, "tmdb:movie:438631", 6).expect("related");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].title, "Another Desert");
    }

    #[test]
    fn fingerprint_changes_when_a_recommendation_is_added() {
        let db = test_db("fingerprint");
        let conn = db.connect().expect("connect");
        seed(&conn);
        let before = fingerprint(&conn).expect("before");
        recommendation(&conn);
        let after = fingerprint(&conn).expect("after");
        assert_ne!(before, after);
        assert_eq!(after.recommendation_count, 1);
    }
}
