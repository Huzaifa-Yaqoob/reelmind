//! Past-history import: paste text, CSV or JSON, match rows to stored titles, and
//! queue anything ambiguous for a human decision.
//!
//! Parsing is deliberately forgiving — exports from different places use different
//! header names — but matching is conservative: an id is trusted, a title is only
//! matched when it is unique, and nothing is ever guessed.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;

use crate::db::now;
use crate::error::AppError;
use crate::library::{self, EntryInput, LibraryStatus};
use crate::model::{ExternalIds, TitleKind};
use crate::providers::{self, Providers};

const RESOLVE_CONCURRENCY: usize = 4;
const RESOLVE_BATCH_LIMIT: usize = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MatchMethod {
    ExternalId,
    LocalTitle,
    Manual,
    Unmatched,
}

impl MatchMethod {
    fn as_str(self) -> &'static str {
        match self {
            Self::ExternalId => "external_id",
            Self::LocalTitle => "local_title",
            Self::Manual => "manual",
            Self::Unmatched => "unmatched",
        }
    }

    fn parse(value: &str) -> Self {
        match value {
            "external_id" => Self::ExternalId,
            "local_title" => Self::LocalTitle,
            "manual" => Self::Manual,
            _ => Self::Unmatched,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportDecision {
    Pending,
    Accepted,
    Skipped,
}

impl ImportDecision {
    fn parse(value: &str) -> Self {
        match value {
            "accepted" => Self::Accepted,
            "skipped" => Self::Skipped,
            _ => Self::Pending,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImportFormat {
    Auto,
    Json,
    Csv,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportSource {
    Json,
    Csv,
}

impl ImportSource {
    fn as_str(self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Csv => "csv",
        }
    }

    fn parse(value: &str) -> Self {
        if value == "json" {
            Self::Json
        } else {
            Self::Csv
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportMatch {
    pub title_id: String,
    pub title: String,
    pub kind: TitleKind,
    pub year: Option<i32>,
    pub poster_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRow {
    pub key: String,
    pub title: String,
    pub kind_hint: Option<TitleKind>,
    pub year: Option<i32>,
    pub status: LibraryStatus,
    pub rating: Option<f64>,
    pub recommend: bool,
    pub note: Option<String>,
    pub liked_aspects: Vec<String>,
    pub disliked_aspects: Vec<String>,
    pub vibe_tags: Vec<String>,
    pub external_ids: ExternalIds,
    pub matched: Option<ImportMatch>,
    pub match_method: MatchMethod,
    pub issue: Option<String>,
    pub decision: ImportDecision,
    /// The normalised row exactly as parsed, kept so a later review screen can edit it.
    pub raw: String,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCounts {
    pub total: i64,
    pub matched: i64,
    pub unmatched: i64,
    pub needs_attention: i64,
    pub skipped: i64,
    pub accepted: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub batch_id: String,
    pub source: ImportSource,
    pub rows: Vec<ImportRow>,
    pub counts: ImportCounts,
    pub warnings: Vec<String>,
    pub committed_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub saved: i64,
    pub held_ratings: i64,
    pub remaining: i64,
    pub messages: Vec<String>,
    pub preview: ImportPreview,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveResult {
    pub resolved: i64,
    pub still_unmatched: i64,
    pub preview: ImportPreview,
}

#[derive(Debug, Clone)]
struct ParsedRow {
    title: String,
    kind_hint: Option<TitleKind>,
    year: Option<i32>,
    status: LibraryStatus,
    rating: Option<f64>,
    recommend: bool,
    note: Option<String>,
    liked: Vec<String>,
    disliked: Vec<String>,
    vibes: Vec<String>,
    ids: ExternalIds,
    issue: Option<String>,
}

#[derive(Debug, Clone)]
struct LocalCandidate {
    id: String,
    title: String,
    kind: TitleKind,
    year: Option<i32>,
}

#[derive(Debug, Clone, Default)]
struct LocalIndex {
    by_external: HashMap<(String, String), String>,
    by_key: HashMap<String, Vec<LocalCandidate>>,
    by_norm: HashMap<String, Vec<LocalCandidate>>,
}

fn family(kind: TitleKind) -> &'static str {
    if kind.is_series_like() {
        "series"
    } else {
        "film"
    }
}

fn norm_key(title: &str) -> String {
    providers::normalize(title)
}

fn build_index(conn: &Connection) -> Result<LocalIndex, AppError> {
    let mut index = LocalIndex::default();

    let mut stmt = conn.prepare("SELECT provider, external_id, title_id FROM title_ids")?;
    let pairs = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    for pair in pairs {
        let (provider, external, title_id) = pair?;
        index.by_external.insert((provider, external), title_id);
    }

    let mut stmt = conn.prepare("SELECT id, title, original_title, kind, year FROM titles")?;
    let rows = stmt.query_map([], |row| {
        let kind_raw: String = row.get(3)?;
        let kind = TitleKind::parse(&kind_raw).unwrap_or(TitleKind::Movie);
        Ok((
            LocalCandidate {
                id: row.get(0)?,
                title: row.get(1)?,
                kind,
                year: row.get(4)?,
            },
            row.get::<_, Option<String>>(2)?,
        ))
    })?;

    let mut seen: HashSet<String> = HashSet::new();
    for row in rows {
        let (candidate, original) = row?;
        let mut names = vec![candidate.title.clone()];
        if let Some(original) = original {
            if !original.trim().is_empty() {
                names.push(original);
            }
        }

        for name in names {
            let norm = norm_key(&name);
            if norm.is_empty() {
                continue;
            }

            if let Some(year) = candidate.year {
                let key = format!("{}|{norm}|{year}", family(candidate.kind));
                if seen.insert(format!("k:{}:{key}:{}", candidate.id, name)) {
                    index.by_key.entry(key).or_default().push(candidate.clone());
                }
            }

            let dedupe = format!("n:{}:{norm}", candidate.id, norm = norm);
            if seen.insert(dedupe) {
                index
                    .by_norm
                    .entry(norm)
                    .or_default()
                    .push(candidate.clone());
            }
        }
    }

    Ok(index)
}

fn normalize_header(value: &str) -> String {
    value
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '_' })
        .collect::<String>()
        .trim_matches('_')
        .to_string()
}

fn get<'a>(map: &'a HashMap<String, String>, aliases: &[&str]) -> Option<&'a str> {
    aliases
        .iter()
        .find_map(|alias| map.get(*alias).map(String::as_str))
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn get_string(map: &HashMap<String, String>, aliases: &[&str]) -> Option<String> {
    get(map, aliases).map(str::to_string)
}

fn parse_bool(value: &str) -> bool {
    matches!(
        value.trim().to_lowercase().as_str(),
        "1" | "true" | "yes" | "y" | "recommend" | "recommended"
    )
}

fn parse_year(value: &str) -> Option<i32> {
    let digits: String = value
        .trim()
        .chars()
        .skip_while(|c| !c.is_ascii_digit())
        .take(4)
        .collect();
    digits
        .parse::<i32>()
        .ok()
        .filter(|year| (1888..=2200).contains(year))
}

fn parse_kind(value: &str) -> Option<TitleKind> {
    match value.trim().to_lowercase().as_str() {
        "movie" | "film" | "movies" | "films" => Some(TitleKind::Movie),
        "tv" | "series" | "show" | "shows" | "television" | "tv show" => Some(TitleKind::Tv),
        "anime" | "animes" => Some(TitleKind::Anime),
        _ => None,
    }
}

fn parse_status(value: &str) -> (LibraryStatus, Option<String>) {
    let raw = value.trim().to_lowercase().replace(['_', '-'], " ");
    match raw.as_str() {
        "" => (LibraryStatus::Watched, None),
        "wishlist" | "wish list" | "planned" | "plan to watch" | "want to watch" => {
            (LibraryStatus::Wishlist, None)
        }
        "watching" | "current" | "in progress" | "on hold" | "paused" => {
            (LibraryStatus::Watching, None)
        }
        "watched" | "completed" | "complete" | "finished" | "seen" => {
            (LibraryStatus::Watched, None)
        }
        "dropped" | "abandoned" | "quit" => (LibraryStatus::Dropped, None),
        other => (
            LibraryStatus::Watched,
            Some(format!(
                "Status '{other}' is not one of wishlist, watching, watched or dropped; imported as watched."
            )),
        ),
    }
}

/// Returns the value in half steps plus an optional sentence explaining a correction.
fn parse_rating(value: &str) -> (Option<f64>, Option<String>) {
    let raw = value.trim();
    if raw.is_empty() {
        return (None, None);
    }

    let raw = raw.replace(',', ".");
    let (number, scale) = match raw.split_once('/') {
        Some((left, right)) => (left.trim(), right.trim()),
        None => (raw.as_str(), "10"),
    };

    let Ok(mut rating) = number.parse::<f64>() else {
        return (None, Some(format!("Rating '{value}' is not a number.")));
    };

    if let Ok(scale) = scale.parse::<f64>() {
        if (scale - 5.0).abs() < f64::EPSILON {
            rating *= 2.0;
        } else if (scale - 10.0).abs() > f64::EPSILON {
            return (
                None,
                Some(format!(
                    "Rating '{value}' uses a scale ReelMind cannot read."
                )),
            );
        }
    }

    if !(1.0..=10.0).contains(&rating) {
        return (
            None,
            Some(format!("Rating '{value}' is outside the 1–10 scale.")),
        );
    }

    let doubled = rating * 2.0;
    if (doubled - doubled.round()).abs() > 0.001 {
        return (
            Some(doubled.round() / 2.0),
            Some(format!(
                "Rating '{value}' was rounded to the nearest half step."
            )),
        );
    }

    (Some(doubled.round() / 2.0), None)
}

fn split_list(value: &str) -> Vec<String> {
    value
        .split([';', '|', ',', '/'])
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(str::to_string)
        .collect()
}

fn parse_aspects(value: Option<&str>, side: &str) -> (Vec<String>, Vec<String>) {
    let mut aspects = Vec::new();
    let mut issues = Vec::new();
    for raw in value.map(split_list).unwrap_or_default() {
        let word = raw.to_lowercase();
        if library::ASPECTS.contains(&word.as_str()) {
            if !aspects.contains(&word) {
                aspects.push(word);
            }
        } else {
            issues.push(format!(
                "'{raw}' is not a known {side} aspect and was ignored."
            ));
        }
    }
    (aspects, issues)
}

fn row_from_map(map: &HashMap<String, String>) -> ParsedRow {
    let mut issues: Vec<String> = Vec::new();

    let title = get_string(
        map,
        &["title", "name", "movie", "show", "series", "anime", "item"],
    )
    .unwrap_or_default();

    let year = get(
        map,
        &["year", "release_year", "released", "first_air_date", "date"],
    )
    .and_then(parse_year);

    if year.is_none() {
        if let Some(raw) = get(map, &["year", "release_year", "released"]) {
            if !raw.is_empty() {
                issues.push(format!("'{raw}' could not be read as a year."));
            }
        }
    }

    let kind_hint = get(map, &["kind", "type", "media_type", "category"]).and_then(parse_kind);

    let (status, status_issue) = parse_status(get(map, &["status", "watch_status"]).unwrap_or(""));
    if let Some(issue) = status_issue {
        issues.push(issue);
    }

    let (rating, rating_issue) =
        parse_rating(get(map, &["rating", "score", "stars"]).unwrap_or(""));
    if let Some(issue) = rating_issue {
        issues.push(issue);
    }

    let (liked, liked_issues) = parse_aspects(
        get(map, &["liked", "liked_aspects", "liked_aspect", "pros"]),
        "liked",
    );
    let (disliked, disliked_issues) = parse_aspects(
        get(
            map,
            &["disliked", "disliked_aspects", "disliked_aspect", "cons"],
        ),
        "disliked",
    );
    issues.extend(liked_issues);
    issues.extend(disliked_issues);

    if rating.is_some() && liked.is_empty() && disliked.is_empty() {
        issues.push(
            "This row has a rating but no structured reason. The title will be imported and the rating will wait until you add a reason in the library."
                .to_string(),
        );
    }

    let mut vibes: Vec<String> = Vec::new();
    for tag in get(map, &["vibes", "vibe_tags", "tags", "mood"])
        .map(split_list)
        .unwrap_or_default()
    {
        let tag = tag.to_lowercase();
        if !tag.is_empty() && !vibes.contains(&tag) {
            vibes.push(tag);
        }
    }

    let ids = ExternalIds {
        tmdb: get_string(map, &["tmdb", "tmdb_id", "tmdbid"]),
        imdb: get_string(map, &["imdb", "imdb_id", "imdbid"]),
        anilist: get_string(map, &["anilist", "anilist_id", "anilistid"]),
        mal: get_string(map, &["mal", "mal_id", "malid", "myanimelist_id"]),
    };

    if title.is_empty() {
        issues.push("This row has no title.".to_string());
    }

    ParsedRow {
        title,
        kind_hint,
        year,
        status,
        rating,
        recommend: get(map, &["recommend", "would_recommend"])
            .map(parse_bool)
            .unwrap_or(false),
        note: get_string(map, &["note", "notes", "comment", "review"]),
        liked,
        disliked,
        vibes,
        ids,
        issue: if issues.is_empty() {
            None
        } else {
            Some(issues.join(" "))
        },
    }
}

fn stringify(value: &serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(text) => Some(text.clone()),
        serde_json::Value::Number(number) => Some(number.to_string()),
        serde_json::Value::Bool(flag) => Some(flag.to_string()),
        serde_json::Value::Array(values) => {
            let parts: Vec<String> = values.iter().filter_map(stringify).collect();
            Some(parts.join(";"))
        }
        _ => None,
    }
}

fn map_from_json(value: &serde_json::Value) -> Option<HashMap<String, String>> {
    let object = value.as_object()?;
    let mut map = HashMap::new();
    for (key, value) in object {
        if let Some(text) = stringify(value) {
            map.insert(normalize_header(key), text);
        }
    }
    Some(map)
}

fn parse_json(text: &str) -> Result<Vec<HashMap<String, String>>, AppError> {
    let value: serde_json::Value = serde_json::from_str(text)
        .map_err(|error| AppError::msg(format!("That is not valid JSON: {error}")))?;

    let array = match value {
        serde_json::Value::Array(rows) => rows,
        serde_json::Value::Object(mut object) => {
            let key = ["items", "titles", "rows", "library", "history"]
                .into_iter()
                .find(|key| object.contains_key(*key))
                .ok_or_else(|| {
                    AppError::msg(
                        "JSON import needs an array of titles, or an object with an 'items' array.",
                    )
                })?;
            match object.remove(key) {
                Some(serde_json::Value::Array(rows)) => rows,
                _ => {
                    return Err(AppError::msg(format!(
                        "'{key}' has to be an array of titles."
                    )))
                }
            }
        }
        _ => {
            return Err(AppError::msg(
                "JSON import needs an array of titles, or an object with an 'items' array.",
            ))
        }
    };

    let mut out = Vec::new();
    for (index, row) in array.iter().enumerate() {
        let map = map_from_json(row).ok_or_else(|| {
            AppError::msg(format!("Row {} is not an object with fields.", index + 1))
        })?;
        out.push(map);
    }
    Ok(out)
}

fn parse_csv(text: &str) -> Result<Vec<HashMap<String, String>>, AppError> {
    let mut reader = csv::ReaderBuilder::new()
        .trim(csv::Trim::All)
        .flexible(true)
        .from_reader(text.as_bytes());

    let headers: Vec<String> = reader
        .headers()
        .map_err(|error| AppError::msg(format!("The CSV header could not be read: {error}")))?
        .iter()
        .map(normalize_header)
        .collect();

    if headers.is_empty() {
        return Err(AppError::msg("The CSV has no header row."));
    }

    let mut out = Vec::new();
    for (index, record) in reader.records().enumerate() {
        let record = record.map_err(|error| {
            AppError::msg(format!("CSV row {} could not be read: {error}", index + 2))
        })?;
        let mut map = HashMap::new();
        for (position, field) in record.iter().enumerate() {
            if let Some(header) = headers.get(position) {
                if !header.is_empty() {
                    map.insert(header.clone(), field.trim().to_string());
                }
            }
        }
        out.push(map);
    }
    Ok(out)
}

fn detect_format(text: &str, format: ImportFormat) -> ImportSource {
    match format {
        ImportFormat::Json => ImportSource::Json,
        ImportFormat::Csv => ImportSource::Csv,
        ImportFormat::Auto => {
            let trimmed = text.trim_start();
            if trimmed.starts_with('[') || trimmed.starts_with('{') {
                ImportSource::Json
            } else {
                ImportSource::Csv
            }
        }
    }
}

fn match_external(index: &LocalIndex, ids: &ExternalIds) -> Option<String> {
    for (provider, value) in ids.pairs() {
        if let Some(title_id) = index
            .by_external
            .get(&(provider.to_string(), value.to_string()))
        {
            return Some(title_id.clone());
        }
    }
    None
}

fn match_title(index: &LocalIndex, row: &ParsedRow) -> (Option<String>, Option<String>) {
    let norm = norm_key(&row.title);
    if norm.is_empty() {
        return (None, None);
    }

    let mut candidates: Vec<LocalCandidate> = Vec::new();

    match (row.kind_hint, row.year) {
        (Some(kind), Some(year)) => {
            let key = format!("{}|{norm}|{year}", family(kind));
            candidates.extend(index.by_key.get(&key).cloned().unwrap_or_default());
        }
        (None, Some(year)) => {
            for family in ["film", "series"] {
                let key = format!("{family}|{norm}|{year}");
                candidates.extend(index.by_key.get(&key).cloned().unwrap_or_default());
            }
        }
        (Some(kind), None) => {
            candidates.extend(
                index
                    .by_norm
                    .get(&norm)
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter(|candidate| family(candidate.kind) == family(kind)),
            );
        }
        (None, None) => {
            candidates.extend(index.by_norm.get(&norm).cloned().unwrap_or_default());
        }
    }

    let mut seen = HashSet::new();
    candidates.retain(|candidate| seen.insert(candidate.id.clone()));

    match candidates.len() {
        1 => (Some(candidates[0].id.clone()), None),
        0 => (None, None),
        _ => (
            None,
            Some(format!(
                "{} local titles match '{}'. Pick the right one.",
                candidates.len(),
                row.title
            )),
        ),
    }
}

fn encoded_row(row: &ParsedRow) -> String {
    serde_json::json!({
        "title": row.title,
        "kindHint": row.kind_hint.map(|kind| kind.as_str()),
        "year": row.year,
        "status": row.status.as_str(),
        "rating": row.rating,
        "recommend": row.recommend,
        "note": row.note,
        "likedAspects": row.liked,
        "dislikedAspects": row.disliked,
        "vibeTags": row.vibes,
        "externalIds": {
            "tmdb": row.ids.tmdb,
            "imdb": row.ids.imdb,
            "anilist": row.ids.anilist,
            "mal": row.ids.mal,
        },
        "issue": row.issue,
    })
    .to_string()
}

/// Parse, match against everything already stored, and persist the batch.
pub fn preview(
    conn: &Connection,
    text: &str,
    format: ImportFormat,
) -> Result<ImportPreview, AppError> {
    if text.trim().is_empty() {
        return Err(AppError::msg(
            "Paste some history or choose a file before previewing the import.",
        ));
    }

    let source = detect_format(text, format);
    let maps = match source {
        ImportSource::Json => parse_json(text)?,
        ImportSource::Csv => parse_csv(text)?,
    };

    if maps.is_empty() {
        return Err(AppError::msg("That import has no rows."));
    }

    let index = build_index(conn)?;
    let batch_id = format!("b{}", Utc::now().timestamp_micros());

    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO import_batches (id, source, created_at) VALUES (?1, ?2, ?3)",
        params![batch_id, source.as_str(), now()],
    )?;

    {
        let mut stmt = tx.prepare(
            "INSERT INTO import_rows (
                 batch_id, row_key, raw, title, kind_hint, year, status, rating_x2, recommend,
                 note, liked_aspects, disliked_aspects, vibe_tags, tmdb, imdb, anilist, mal,
                 matched_title_id, match_method, issue, decision
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17,
                       ?18, ?19, ?20, 'pending')",
        )?;

        for (position, map) in maps.iter().enumerate() {
            let mut row = row_from_map(map);

            let (mut matched, method) = match match_external(&index, &row.ids) {
                Some(title_id) => (Some(title_id), MatchMethod::ExternalId),
                None => {
                    let (found, issue) = match_title(&index, &row);
                    if let Some(issue) = issue {
                        row.issue = Some(match row.issue.take() {
                            Some(existing) => format!("{existing} {issue}"),
                            None => issue,
                        });
                    }
                    (found, MatchMethod::LocalTitle)
                }
            };

            let match_method = if matched.is_some() {
                method
            } else {
                MatchMethod::Unmatched
            };

            if matched.is_none() && row.issue.is_none() {
                row.issue = Some(
                    "No stored title matches this row yet. Search for it here or add it from search."
                        .to_string(),
                );
            }

            let key = format!("{position:05}");

            stmt.execute(params![
                batch_id,
                key,
                encoded_row(&row),
                row.title,
                row.kind_hint.map(|kind| kind.as_str()),
                row.year,
                row.status.as_str(),
                row.rating.map(|value| (value * 2.0).round() as i64),
                row.recommend as i64,
                row.note,
                serde_json::to_string(&row.liked).unwrap_or_else(|_| "[]".to_string()),
                serde_json::to_string(&row.disliked).unwrap_or_else(|_| "[]".to_string()),
                serde_json::to_string(&row.vibes).unwrap_or_else(|_| "[]".to_string()),
                row.ids.tmdb,
                row.ids.imdb,
                row.ids.anilist,
                row.ids.mal,
                matched.take(),
                match_method.as_str(),
                row.issue,
            ])?;
        }
    }

    tx.commit()?;

    load(conn, &batch_id)
}

/// The most recent uncommitted batch, so a half-reviewed import survives a restart.
/// A committed batch is history, not something to put back in front of the person.
pub fn latest(conn: &Connection) -> Result<Option<ImportPreview>, AppError> {
    let id = conn
        .query_row(
            "SELECT id FROM import_batches
             WHERE committed_at IS NULL
             ORDER BY created_at DESC, id DESC LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?;

    match id {
        Some(id) => load(conn, &id).map(Some),
        None => Ok(None),
    }
}

pub fn load(conn: &Connection, batch_id: &str) -> Result<ImportPreview, AppError> {
    let (source, committed_at): (String, Option<i64>) = conn
        .query_row(
            "SELECT source, committed_at FROM import_batches WHERE id = ?1",
            [batch_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?
        .ok_or_else(|| AppError::msg("That import batch no longer exists."))?;

    let mut stmt = conn.prepare(
        "SELECT row_key, raw, title, kind_hint, year, status, rating_x2, recommend, note,
                liked_aspects, disliked_aspects, vibe_tags, tmdb, imdb, anilist, mal,
                matched_title_id, match_method, issue, decision
         FROM import_rows WHERE batch_id = ?1 ORDER BY row_key",
    )?;

    let rows = stmt
        .query_map([batch_id], |row| {
            let kind_hint = row
                .get::<_, Option<String>>(3)?
                .and_then(|raw| TitleKind::parse(&raw));
            let status_raw: String = row.get(5)?;
            let status = LibraryStatus::parse(&status_raw).unwrap_or(LibraryStatus::Watched);
            let rating = row.get::<_, Option<i64>>(6)?.map(|half| half as f64 / 2.0);
            let method_raw: String = row.get(17)?;
            let decision_raw: String = row.get(19)?;

            Ok((
                ImportRow {
                    key: row.get(0)?,
                    raw: row.get(1)?,
                    title: row.get(2)?,
                    kind_hint,
                    year: row.get(4)?,
                    status,
                    rating,
                    recommend: row.get::<_, i64>(7)? != 0,
                    note: row.get(8)?,
                    liked_aspects: serde_json::from_str(&row.get::<_, String>(9)?)
                        .unwrap_or_default(),
                    disliked_aspects: serde_json::from_str(&row.get::<_, String>(10)?)
                        .unwrap_or_default(),
                    vibe_tags: serde_json::from_str(&row.get::<_, String>(11)?).unwrap_or_default(),
                    external_ids: ExternalIds {
                        tmdb: row.get(12)?,
                        imdb: row.get(13)?,
                        anilist: row.get(14)?,
                        mal: row.get(15)?,
                    },
                    matched: None,
                    match_method: MatchMethod::parse(&method_raw),
                    issue: row.get(18)?,
                    decision: ImportDecision::parse(&decision_raw),
                },
                row.get::<_, Option<String>>(16)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut out = Vec::with_capacity(rows.len());
    for (mut row, title_id) in rows {
        if let Some(title_id) = title_id {
            row.matched = load_match(conn, &title_id)?;
            if row.matched.is_none() {
                row.issue = Some(match row.issue.take() {
                    Some(existing) => format!("{existing} The stored title is missing."),
                    None => "The stored title is missing.".to_string(),
                });
                row.match_method = MatchMethod::Unmatched;
            }
        }
        out.push(row);
    }

    let counts = count_rows(&out);

    Ok(ImportPreview {
        batch_id: batch_id.to_string(),
        source: ImportSource::parse(&source),
        rows: out,
        counts,
        warnings: Vec::new(),
        committed_at,
    })
}

fn load_match(conn: &Connection, title_id: &str) -> Result<Option<ImportMatch>, AppError> {
    let found = conn
        .query_row(
            "SELECT id, title, kind, year, poster_url FROM titles WHERE id = ?1",
            [title_id],
            |row| {
                let kind_raw: String = row.get(2)?;
                Ok(ImportMatch {
                    title_id: row.get(0)?,
                    title: row.get(1)?,
                    kind: TitleKind::parse(&kind_raw).unwrap_or(TitleKind::Movie),
                    year: row.get(3)?,
                    poster_url: row.get(4)?,
                })
            },
        )
        .optional()?;
    Ok(found)
}

fn count_rows(rows: &[ImportRow]) -> ImportCounts {
    let mut counts = ImportCounts {
        total: rows.len() as i64,
        ..Default::default()
    };
    for row in rows {
        if row.matched.is_some() {
            counts.matched += 1;
        } else if row.decision != ImportDecision::Skipped {
            counts.unmatched += 1;
        }
        if row.issue.is_some() && row.decision != ImportDecision::Skipped {
            counts.needs_attention += 1;
        }
        match row.decision {
            ImportDecision::Skipped => counts.skipped += 1,
            ImportDecision::Accepted => counts.accepted += 1,
            ImportDecision::Pending => {}
        }
    }
    counts
}

pub fn assign(
    conn: &Connection,
    batch_id: &str,
    row_key: &str,
    title_id: &str,
) -> Result<ImportPreview, AppError> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM titles WHERE id = ?1)",
        [title_id],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(AppError::msg(
            "That title is not stored yet. Search for it once, then assign it again.",
        ));
    }

    let changed = conn.execute(
        "UPDATE import_rows
         SET matched_title_id = ?3, match_method = 'manual',
             issue = NULL, decision = 'pending'
         WHERE batch_id = ?1 AND row_key = ?2",
        params![batch_id, row_key, title_id],
    )?;
    if changed == 0 {
        return Err(AppError::msg("That import row no longer exists."));
    }

    load(conn, batch_id)
}

pub fn skip(
    conn: &Connection,
    batch_id: &str,
    row_key: &str,
    skipped: bool,
) -> Result<ImportPreview, AppError> {
    conn.execute(
        "UPDATE import_rows SET decision = ?3 WHERE batch_id = ?1 AND row_key = ?2",
        params![
            batch_id,
            row_key,
            if skipped { "skipped" } else { "pending" }
        ],
    )?;
    load(conn, batch_id)
}

fn entry_from_row(row: &ImportRow, title_id: &str) -> EntryInput {
    EntryInput {
        title_id: title_id.to_string(),
        status: row.status,
        rating: row.rating,
        recommend: row.recommend,
        rewatch_count: 0,
        last_watched_at: None,
        note: row.note.clone(),
        liked_aspects: row.liked_aspects.clone(),
        disliked_aspects: row.disliked_aspects.clone(),
        vibe_tags: row.vibe_tags.clone(),
    }
}

pub fn commit(conn: &Connection, batch_id: &str) -> Result<CommitResult, AppError> {
    let preview = load(conn, batch_id)?;
    let mut saved = 0;
    let mut held_ratings = 0;
    let mut messages: Vec<String> = Vec::new();

    let tx = conn.unchecked_transaction()?;

    for row in preview
        .rows
        .iter()
        .filter(|row| row.decision == ImportDecision::Pending)
    {
        let Some(matched) = &row.matched else {
            continue;
        };
        if row.title.trim().is_empty() {
            continue;
        }

        let mut entry = entry_from_row(row, &matched.title_id);
        let mut held: Option<String> = None;

        let result = match library::save(&tx, entry.clone()) {
            Ok(entry) => Ok(entry),
            Err(error) if entry.rating.is_some() => {
                // The done bar says a rating needs a reason. Keep the title, hold the
                // rating, and tell the person exactly what happened.
                let reason = error.to_string();
                if reason.contains("structured reason") {
                    entry.rating = None;
                    held = Some(
                        "Imported without its rating: add a reason in the library to rate it."
                            .to_string(),
                    );
                    library::save(&tx, entry)
                } else {
                    Err(error)
                }
            }
            Err(error) => Err(error),
        };

        match result {
            Ok(_) => {
                saved += 1;
                if held.is_some() {
                    held_ratings += 1;
                }
                tx.execute(
                    "UPDATE import_rows SET decision = 'accepted', issue = ?3
                     WHERE batch_id = ?1 AND row_key = ?2",
                    params![batch_id, row.key, held],
                )?;
            }
            Err(error) => {
                tx.execute(
                    "UPDATE import_rows SET issue = ?3 WHERE batch_id = ?1 AND row_key = ?2",
                    params![batch_id, row.key, error.to_string()],
                )?;
                messages.push(format!("{}: {error}", row.title));
            }
        }
    }

    let remaining: i64 = tx.query_row(
        "SELECT COUNT(*) FROM import_rows WHERE batch_id = ?1 AND decision = 'pending'",
        [batch_id],
        |row| row.get(0),
    )?;

    if remaining == 0 {
        tx.execute(
            "UPDATE import_batches SET committed_at = ?2 WHERE id = ?1",
            params![batch_id, now()],
        )?;
    }

    tx.commit()?;

    Ok(CommitResult {
        saved,
        held_ratings,
        remaining,
        messages,
        preview: load(conn, batch_id)?,
    })
}

/// Search the providers for rows that could not be matched locally, then fill in only
/// unambiguous, exact title matches. Never guesses between two plausible candidates.
pub async fn resolve(
    providers: &Providers,
    batch_id: &str,
    limit: Option<usize>,
) -> Result<ResolveResult, AppError> {
    let pending = {
        let conn = providers.db().connect()?;
        let preview = load(&conn, batch_id)?;
        preview
            .rows
            .into_iter()
            .filter(|row| {
                row.decision == ImportDecision::Pending
                    && row.matched.is_none()
                    && !row.title.trim().is_empty()
            })
            .take(limit.unwrap_or(RESOLVE_BATCH_LIMIT))
            .collect::<Vec<_>>()
    };

    let semaphore = Arc::new(Semaphore::new(RESOLVE_CONCURRENCY));
    let mut tasks = tokio::task::JoinSet::new();

    for row in pending {
        let providers = providers.clone();
        let semaphore = semaphore.clone();
        tasks.spawn(async move {
            let _permit = match semaphore.acquire_owned().await {
                Ok(permit) => permit,
                Err(_) => {
                    return (
                        row.key,
                        None,
                        Some("Could not start the lookup.".to_string()),
                    )
                }
            };

            let response = providers.search(&row.title, row.kind_hint).await;
            match response {
                Ok(response) => {
                    let wanted = providers::normalize(&row.title);
                    let candidates: Vec<_> = response
                        .hits
                        .into_iter()
                        .filter(|hit| providers::normalize(&hit.title) == wanted)
                        .filter(|hit| match row.year {
                            Some(year) => hit.year == Some(year),
                            None => true,
                        })
                        .filter(|hit| match row.kind_hint {
                            Some(kind) => hit.kind == kind,
                            None => true,
                        })
                        .collect();

                    match candidates.len() {
                        1 => (row.key, Some(candidates[0].id.clone()), None),
                        0 => (
                            row.key,
                            None,
                            Some(
                                "No exact provider match was found. Search for it manually."
                                    .to_string(),
                            ),
                        ),
                        _ => (
                            row.key,
                            None,
                            Some(
                                "Several exact provider matches were found. Pick one.".to_string(),
                            ),
                        ),
                    }
                }
                Err(error) => (
                    row.key,
                    None,
                    Some(format!("Provider lookup failed: {error}")),
                ),
            }
        });
    }

    let mut resolved = 0;
    let mut still_unmatched = 0;
    let mut updates: Vec<(String, Option<String>, Option<String>)> = Vec::new();

    while let Some(joined) = tasks.join_next().await {
        match joined {
            Ok((key, title_id, issue)) => {
                if title_id.is_some() {
                    resolved += 1;
                } else {
                    still_unmatched += 1;
                }
                updates.push((key, title_id, issue));
            }
            Err(_) => still_unmatched += 1,
        }
    }

    {
        let conn = providers.db().connect()?;
        let tx = conn.unchecked_transaction()?;
        for (key, title_id, issue) in updates {
            match title_id {
                Some(title_id) => {
                    tx.execute(
                        "UPDATE import_rows
                         SET matched_title_id = ?3, match_method = 'manual', issue = NULL
                         WHERE batch_id = ?1 AND row_key = ?2",
                        params![batch_id, key, title_id],
                    )?;
                }
                None => {
                    tx.execute(
                        "UPDATE import_rows SET issue = ?3 WHERE batch_id = ?1 AND row_key = ?2",
                        params![batch_id, key, issue],
                    )?;
                }
            }
        }
        tx.commit()?;
    }

    let conn = providers.db().connect()?;
    let preview = load(&conn, batch_id)?;

    Ok(ResolveResult {
        resolved,
        still_unmatched,
        preview,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Db;
    use crate::model::Title;

    fn test_db(name: &str) -> Db {
        let path = std::env::temp_dir().join(format!(
            "reelmind-import-test-{}-{name}.db",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let db = Db::new(path);
        db.initialize().expect("schema");
        db
    }

    fn seed(conn: &Connection, id: &str, name: &str, kind: TitleKind, year: i32) {
        let mut title = Title::new(id.to_string(), kind, name.to_string(), "test");
        title.year = Some(year);
        let external = id.rsplit(':').next().unwrap_or_default().to_string();
        if id.starts_with("tmdb:") {
            title.external_ids.tmdb = Some(external);
        } else if id.starts_with("anilist:") {
            title.external_ids.anilist = Some(external);
        }
        crate::store::upsert_many(conn, &[title]).expect("seed");
    }

    #[test]
    fn json_import_matches_by_external_id() {
        let db = test_db("json-ids");
        let conn = db.connect().expect("connect");
        seed(&conn, "tmdb:movie:603", "Dune", TitleKind::Movie, 2021);

        let preview = preview(
            &conn,
            r#"[
                {"title":"Dune","year":2021,"kind":"movie","status":"watched","rating":8.5,
                 "liked":["music","world-building"],"tmdb_id":"603","note":"Huge."}
            ]"#,
            ImportFormat::Auto,
        )
        .expect("preview");

        assert_eq!(preview.source, ImportSource::Json);
        assert_eq!(preview.counts.matched, 1);
        assert_eq!(
            latest(&conn).expect("latest").expect("a batch").batch_id,
            preview.batch_id,
            "a batch survives a restart and can be resumed"
        );
        let row = &preview.rows[0];
        assert_eq!(
            row.matched.as_ref().expect("matched").title_id,
            "tmdb:movie:603"
        );
        assert_eq!(row.match_method, MatchMethod::ExternalId);
        assert_eq!(row.rating, Some(8.5));
        assert_eq!(row.liked_aspects, vec!["music", "world-building"]);
    }

    #[test]
    fn csv_import_matches_a_unique_local_title() {
        let db = test_db("csv-local");
        let conn = db.connect().expect("connect");
        seed(
            &conn,
            "anilist:anime:154587",
            "Frieren: Beyond Journey's End",
            TitleKind::Anime,
            2023,
        );

        let csv =
            "Name,Type,Year,Status,Rating\nFrieren Beyond Journey's End,anime,2023,completed,5/5\n";
        let preview = preview(&conn, csv, ImportFormat::Auto).expect("preview");

        assert_eq!(preview.source, ImportSource::Csv);
        assert_eq!(preview.counts.matched, 1);
        let row = &preview.rows[0];
        assert_eq!(row.rating, Some(10.0), "a 5-star scale is converted to 10");
        assert_eq!(row.match_method, MatchMethod::LocalTitle);
    }

    #[test]
    fn an_ambiguous_title_is_left_for_a_human() {
        let db = test_db("ambiguous");
        let conn = db.connect().expect("connect");
        seed(&conn, "tmdb:tv:1", "Dune", TitleKind::Tv, 2024);
        seed(&conn, "anilist:anime:2", "Dune", TitleKind::Anime, 2024);

        let preview = preview(
            &conn,
            r#"[{"title":"Dune","year":2024,"status":"watched"}]"#,
            ImportFormat::Json,
        )
        .expect("preview");

        let row = &preview.rows[0];
        assert!(row.matched.is_none());
        assert_eq!(row.match_method, MatchMethod::Unmatched);
        assert!(row
            .issue
            .as_deref()
            .unwrap_or("")
            .contains("local titles match"));
    }

    #[test]
    fn a_row_without_a_title_is_reported_not_dropped() {
        let db = test_db("no-title");
        let conn = db.connect().expect("connect");
        let preview = preview(
            &conn,
            r#"[{"year":2020,"status":"watched"},{"title":"Dune","year":2021,"status":"watched"}]"#,
            ImportFormat::Json,
        )
        .expect("preview");

        assert_eq!(preview.rows.len(), 2);
        assert!(preview.rows[0]
            .issue
            .as_deref()
            .unwrap_or("")
            .contains("no title"));
        assert_eq!(preview.rows[0].title, "");
    }

    #[test]
    fn a_rating_without_a_reason_is_held_not_lost() {
        let db = test_db("held-rating");
        let conn = db.connect().expect("connect");
        seed(&conn, "tmdb:movie:603", "Dune", TitleKind::Movie, 2021);

        let preview = preview(
            &conn,
            r#"[{"title":"Dune","year":2021,"status":"watched","rating":9.0,"tmdb":"603"}]"#,
            ImportFormat::Json,
        )
        .expect("preview");
        assert!(preview.rows[0]
            .issue
            .as_deref()
            .unwrap_or("")
            .contains("structured reason"));

        let result = commit(&conn, &preview.batch_id).expect("commit");
        assert_eq!(result.saved, 1);
        assert_eq!(result.held_ratings, 1);

        let entry = library::get(&conn, "tmdb:movie:603")
            .expect("get")
            .expect("entry exists");
        assert_eq!(entry.rating, None, "the rating waits for a reason");
        assert_eq!(entry.status, LibraryStatus::Watched);
    }

    #[test]
    fn commit_imports_a_hundred_titles_in_one_batch() {
        let db = test_db("hundred");
        let conn = db.connect().expect("connect");
        for index in 0..100 {
            seed(
                &conn,
                &format!("tmdb:movie:{index}"),
                &format!("Past Title {index:03}"),
                TitleKind::Movie,
                2000 + index % 20,
            );
        }

        let rows: Vec<String> = (0..100)
            .map(|index| {
                format!(
                    r#"{{"title":"Past Title {index:03}","year":{},"status":"watched","rating":8.5,"liked":["story"],"tmdb":"{index}"}}"#,
                    2000 + index % 20
                )
            })
            .collect();
        let text = format!("[{}]", rows.join(","));

        let started = std::time::Instant::now();
        let preview = preview(&conn, &text, ImportFormat::Json).expect("preview");
        assert_eq!(preview.counts.total, 100);
        assert_eq!(preview.counts.matched, 100);

        let result = commit(&conn, &preview.batch_id).expect("commit");
        assert_eq!(result.saved, 100);
        assert_eq!(result.remaining, 0);
        assert_eq!(result.held_ratings, 0, "every row carried a reason");

        let counts = library::counts(&conn).expect("counts");
        assert_eq!(counts.total, 100);
        assert_eq!(counts.rated, 100);
        assert!(
            started.elapsed().as_secs() < 10,
            "importing and rating 100 titles took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn assigning_a_title_by_hand_clears_the_unmatched_flag() {
        let db = test_db("assign");
        let conn = db.connect().expect("connect");
        seed(&conn, "tmdb:movie:603", "Dune", TitleKind::Movie, 2021);

        let preview = preview(
            &conn,
            r#"[{"title":"Unknown Desert Film","year":2021,"status":"watched"}]"#,
            ImportFormat::Json,
        )
        .expect("preview");
        assert!(preview.rows[0].matched.is_none());

        let assigned = assign(&conn, &preview.batch_id, "00000", "tmdb:movie:603").expect("assign");
        assert_eq!(assigned.rows[0].match_method, MatchMethod::Manual);
        assert_eq!(
            assigned.rows[0].matched.as_ref().expect("matched").title,
            "Dune"
        );

        let result = commit(&conn, &preview.batch_id).expect("commit");
        assert_eq!(result.saved, 1);
    }

    #[test]
    fn a_skipped_row_is_not_imported() {
        let db = test_db("skip");
        let conn = db.connect().expect("connect");
        seed(&conn, "tmdb:movie:603", "Dune", TitleKind::Movie, 2021);

        let preview = preview(
            &conn,
            r#"[{"title":"Dune","year":2021,"status":"watched","tmdb":"603"}]"#,
            ImportFormat::Json,
        )
        .expect("preview");
        skip(&conn, &preview.batch_id, "00000", true).expect("skip");

        let result = commit(&conn, &preview.batch_id).expect("commit");
        assert_eq!(result.saved, 0);
        assert_eq!(library::counts(&conn).expect("counts").total, 0);
    }
}
