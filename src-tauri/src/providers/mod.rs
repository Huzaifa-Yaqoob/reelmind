pub mod anilist;
pub mod tmdb;

use std::cmp::Ordering;
use std::collections::HashMap;
use std::time::Duration;

use crate::cache;
use crate::db::{now, Db};
use crate::error::AppError;
use crate::model::{SearchResponse, Title, TitleKind};
use crate::settings;
use crate::store;

/// Search results are cheap to reproduce, so they live for six hours.
pub const SEARCH_TTL_SECONDS: i64 = 6 * 60 * 60;
/// Title details are expensive and rarely change, so a stale copy is fine to serve while refreshing.
pub const DETAIL_TTL_SECONDS: i64 = 24 * 60 * 60;

const HTTP_TIMEOUT: Duration = Duration::from_secs(8);
const RETRY_DELAY: Duration = Duration::from_millis(400);

#[derive(Debug, thiserror::Error)]
pub enum ProviderError {
    #[error("{provider} is not set up yet: {detail}")]
    NotConfigured {
        provider: &'static str,
        detail: String,
    },
    #[error("{provider} rejected the API key. Check it in Settings.")]
    Unauthorized {
        provider: &'static str,
        detail: String,
    },
    #[error("{provider} returned {status} and those results were skipped. {detail}")]
    Http {
        provider: &'static str,
        status: u16,
        detail: String,
    },
    #[error("{provider} took too long to respond and those results were skipped.")]
    Timeout { provider: &'static str },
    #[error("ReelMind could not read the response from {provider}. {detail}")]
    Parse {
        provider: &'static str,
        detail: String,
    },
    #[error("{provider} could not be reached: {detail}")]
    Transport {
        provider: &'static str,
        detail: String,
    },
}

impl ProviderError {
    pub fn detail(&self) -> &str {
        match self {
            Self::NotConfigured { detail, .. }
            | Self::Unauthorized { detail, .. }
            | Self::Parse { detail, .. }
            | Self::Transport { detail, .. }
            | Self::Http { detail, .. } => detail,
            Self::Timeout { .. } => "",
        }
    }
}

/// Send a request built by `build`, retrying once on rate limits, server errors and timeouts.
pub async fn send_with_retry(
    provider: &'static str,
    build: impl Fn() -> reqwest::RequestBuilder,
) -> Result<String, ProviderError> {
    let mut last: Option<ProviderError> = None;

    for attempt in 0..2 {
        if attempt > 0 {
            tokio::time::sleep(RETRY_DELAY).await;
        }

        match build().send().await {
            Ok(response) if response.status().is_success() => {
                return response
                    .text()
                    .await
                    .map_err(|error| ProviderError::Transport {
                        provider,
                        detail: error.to_string(),
                    });
            }
            Ok(response) => {
                let status = response.status();
                let body = response.text().await.unwrap_or_default();
                let detail = error_detail(&body);

                if status.as_u16() == 401 || status.as_u16() == 403 {
                    return Err(ProviderError::Unauthorized { provider, detail });
                }

                let retryable = status.as_u16() == 429 || status.is_server_error();
                let error = ProviderError::Http {
                    provider,
                    status: status.as_u16(),
                    detail,
                };
                if retryable {
                    last = Some(error);
                    continue;
                }
                return Err(error);
            }
            Err(error) => {
                let mapped = if error.is_timeout() {
                    ProviderError::Timeout { provider }
                } else {
                    ProviderError::Transport {
                        provider,
                        detail: error.to_string(),
                    }
                };
                last = Some(mapped);
                continue;
            }
        }
    }

    Err(last.unwrap_or_else(|| ProviderError::Transport {
        provider,
        detail: "the request failed twice".to_string(),
    }))
}

/// Pull the useful sentence out of a provider error body instead of dumping raw JSON at the user.
fn error_detail(body: &str) -> String {
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(message) = value.get("status_message").and_then(|v| v.as_str()) {
            return message.to_string();
        }
        if let Some(message) = value
            .get("errors")
            .and_then(|v| v.as_array())
            .and_then(|list| list.first())
            .and_then(|first| first.get("message"))
            .and_then(|v| v.as_str())
        {
            return message.to_string();
        }
        if let Some(message) = value.get("message").and_then(|v| v.as_str()) {
            return message.to_string();
        }
    }

    let collapsed = body.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(200).collect()
}

/// The adapter registry: owns the HTTP client and hands every provider the same database.
/// Cloning is cheap (both fields are handles) and lets the importer resolve rows concurrently.
#[derive(Clone)]
pub struct Providers {
    db: Db,
    http: reqwest::Client,
}

impl Providers {
    pub fn new(db: Db) -> Self {
        let http = reqwest::Client::builder()
            .user_agent(format!(
                "ReelMind/{} (local-first movie and anime app)",
                env!("CARGO_PKG_VERSION")
            ))
            .timeout(HTTP_TIMEOUT)
            .build()
            .unwrap_or_default();

        Self { db, http }
    }

    pub fn db(&self) -> &Db {
        &self.db
    }

    /// Prove the stored TMDB credential works before the person relies on it.
    pub async fn test_tmdb(&self) -> Result<String, ProviderError> {
        match settings::tmdb_key(&self.db) {
            Some((key, _)) => tmdb::test(&self.http, &key).await,
            None => Err(ProviderError::NotConfigured {
                provider: "TMDB",
                detail: "no API key is stored yet".to_string(),
            }),
        }
    }

    pub async fn search(
        &self,
        query: &str,
        kind: Option<TitleKind>,
    ) -> Result<SearchResponse, AppError> {
        let query = query.trim();
        if query.chars().count() < 2 {
            return Ok(SearchResponse {
                hits: Vec::new(),
                warnings: vec!["Type at least two characters to search.".to_string()],
                cached: false,
            });
        }

        let tmdb_key = settings::tmdb_key(&self.db);
        let want_movies = !matches!(kind, Some(TitleKind::Anime));
        let want_anime = !matches!(kind, Some(TitleKind::Movie | TitleKind::Tv));

        let flavor = if tmdb_key.is_some() {
            "full"
        } else {
            "anime-only"
        };
        // The leading version invalidates merged results written by an older filter rule.
        let cache_key = format!(
            "v2|{}|{}|{}",
            query.to_lowercase(),
            kind.map(|k| k.as_str()).unwrap_or("all"),
            flavor
        );

        if let Some(body) = cache::read(&self.db, "merged", &cache_key) {
            if let Ok(hits) = serde_json::from_str::<Vec<Title>>(&body) {
                return Ok(SearchResponse {
                    hits,
                    warnings: Vec::new(),
                    cached: true,
                });
            }
        }

        let mut warnings: Vec<String> = Vec::new();
        if want_movies && tmdb_key.is_none() {
            warnings.push(
                "Movies and TV need a TMDB API key. Add one in Settings, then search again."
                    .to_string(),
            );
        }

        let tmdb_task = async {
            match (want_movies, tmdb_key.as_ref()) {
                (true, Some((key, _))) => tmdb::search(&self.http, &self.db, key, query).await,
                _ => Ok(Vec::new()),
            }
        };

        let anilist_task = async {
            if want_anime {
                anilist::search(&self.http, &self.db, query).await
            } else {
                Ok(Vec::new())
            }
        };

        let (tmdb_result, anilist_result) = tokio::join!(tmdb_task, anilist_task);

        let mut groups: Vec<(&'static str, Vec<Title>)> = Vec::new();

        match tmdb_result {
            Ok(mut titles) => {
                // TMDB answers a multi-search with both films and series, so the filter has to
                // be applied to the rows, not only to the choice of provider.
                keep_only(&mut titles, kind);
                if !titles.is_empty() {
                    groups.push(("tmdb", titles));
                }
            }
            Err(error) => warnings.push(error.to_string()),
        }

        match anilist_result {
            Ok(mut titles) => {
                keep_only(&mut titles, kind);
                if !titles.is_empty() {
                    groups.push(("anilist", titles));
                }
            }
            Err(error) => warnings.push(error.to_string()),
        }

        let hits = merge(groups);

        if !hits.is_empty() {
            if let Ok(conn) = self.db.connect() {
                if let Err(error) = store::upsert_many(&conn, &hits) {
                    warnings.push(format!("Some results could not be saved locally: {error}"));
                }
            }
            if let Ok(body) = serde_json::to_string(&hits) {
                cache::write(&self.db, "merged", &cache_key, &body, SEARCH_TTL_SECONDS);
            }
        }

        Ok(SearchResponse {
            hits,
            warnings,
            cached: false,
        })
    }

    pub async fn detail(&self, id: &str) -> Result<Title, AppError> {
        let (provider, kind, external_id) = Title::split_id(id)
            .ok_or_else(|| AppError::msg(format!("'{id}' is not a title ReelMind recognises.")))?;

        let (stored, enriched_at) = {
            let conn = self.db.connect()?;
            (store::load(&conn, id)?, store::enriched_at(&conn, id)?)
        };

        let is_fresh = enriched_at
            .map(|stamp| now() - stamp < DETAIL_TTL_SECONDS)
            .unwrap_or(false);
        if is_fresh {
            if let Some(title) = stored.clone() {
                return Ok(title);
            }
        }

        let fetched = match provider {
            "tmdb" => match settings::tmdb_key(&self.db) {
                Some((key, _)) => tmdb::detail(&self.http, &self.db, &key, kind, external_id).await,
                None => Err(ProviderError::NotConfigured {
                    provider: "TMDB",
                    detail: "no API key is stored, so this title cannot be refreshed".to_string(),
                }),
            },
            "anilist" => anilist::detail(&self.http, &self.db, external_id).await,
            other => Err(ProviderError::NotConfigured {
                provider: "ReelMind",
                detail: format!("'{other}' is not a provider this build knows about"),
            }),
        };

        match fetched {
            Ok(mut title) => {
                title.external_ids.imdb = title
                    .external_ids
                    .imdb
                    .or_else(|| stored.and_then(|s| s.external_ids.imdb));

                if let Ok(conn) = self.db.connect() {
                    store::upsert_many(&conn, std::slice::from_ref(&title))?;
                    store::mark_enriched(&conn, &title.id)?;
                }
                Ok(title)
            }
            Err(error) => match stored {
                Some(title) => Ok(title),
                None => Err(AppError::msg(error.to_string())),
            },
        }
    }
}

/// TMDB answers a multi-search with films and series at once, so a kind filter has to be
/// applied to the rows rather than only to the choice of provider.
fn keep_only(titles: &mut Vec<Title>, kind: Option<TitleKind>) {
    if let Some(wanted) = kind {
        titles.retain(|title| title.kind == wanted);
    }
}

/// Merge provider results into one ranked list, with conservative cross-provider dedupe.
pub fn merge(groups: Vec<(&'static str, Vec<Title>)>) -> Vec<Title> {
    struct Ranked {
        score: f64,
        title: Title,
    }

    let mut ranked: Vec<Ranked> = Vec::new();
    for (_provider, titles) in groups {
        // Popularity scales are not comparable between providers, so rank within each one first.
        let max = titles.iter().map(|t| t.popularity).fold(0.0_f64, f64::max);
        for title in titles {
            let score = if max > 0.0 {
                title.popularity / max
            } else {
                0.0
            };
            ranked.push(Ranked { score, title });
        }
    }

    let mut out: Vec<Ranked> = Vec::new();
    let mut by_key: HashMap<String, usize> = HashMap::new();
    let mut by_imdb: HashMap<String, usize> = HashMap::new();

    for item in ranked {
        let key = dedupe_key(&item.title);
        let imdb = item.title.external_ids.imdb.clone();

        let existing = by_key
            .get(&key)
            .copied()
            .or_else(|| imdb.as_ref().and_then(|id| by_imdb.get(id).copied()));

        match existing {
            Some(index) => {
                if should_replace(&item.title, &out[index].title, item.score, out[index].score) {
                    if let Some(id) = imdb {
                        by_imdb.insert(id, index);
                    }
                    by_key.insert(key, index);
                    out[index] = item;
                }
            }
            None => {
                let index = out.len();
                by_key.insert(key, index);
                if let Some(id) = imdb {
                    by_imdb.insert(id, index);
                }
                out.push(item);
            }
        }
    }

    out.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(Ordering::Equal)
            .then_with(|| b.title.year.unwrap_or(0).cmp(&a.title.year.unwrap_or(0)))
    });

    out.into_iter().map(|ranked| ranked.title).collect()
}

fn should_replace(
    candidate: &Title,
    existing: &Title,
    candidate_score: f64,
    existing_score: f64,
) -> bool {
    let candidate_is_anime = candidate.kind == TitleKind::Anime;
    let existing_is_anime = existing.kind == TitleKind::Anime;

    if candidate_is_anime && !existing_is_anime {
        return true;
    }
    if existing_is_anime && !candidate_is_anime {
        return false;
    }

    candidate_score > existing_score + f64::EPSILON
}

/// Two rows can only describe the same work if they agree on title, year and film-vs-series.
fn dedupe_key(title: &Title) -> String {
    let family = if title.kind.is_series_like() {
        "series"
    } else {
        "film"
    };
    format!(
        "{family}|{}|{}",
        normalize(&title.title),
        title.year.unwrap_or(0)
    )
}

/// Lowercase, replace punctuation with spaces, collapse runs. Shared by dedupe and import
/// matching so "Frieren: Beyond Journey's End" and "frieren beyond journeys end" agree.
pub fn normalize(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::ExternalIds;

    fn title(id: &str, kind: TitleKind, name: &str, year: i32, popularity: f64) -> Title {
        let mut t = Title::new(id.to_string(), kind, name.to_string(), "test");
        t.year = Some(year);
        t.popularity = popularity;
        t
    }

    #[test]
    fn anime_wins_the_collision_with_a_tv_row() {
        let tv = title("tmdb:tv:1", TitleKind::Tv, "Frieren", 2023, 900.0);
        let anime = title("anilist:anime:2", TitleKind::Anime, "Frieren", 2023, 50.0);

        let merged = merge(vec![("tmdb", vec![tv]), ("anilist", vec![anime])]);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].kind, TitleKind::Anime);
    }

    #[test]
    fn a_film_and_a_series_with_the_same_name_both_survive() {
        let film = title("tmdb:movie:1", TitleKind::Movie, "Fargo", 1996, 90.0);
        let show = title("tmdb:tv:2", TitleKind::Tv, "Fargo", 2014, 80.0);

        let merged = merge(vec![("tmdb", vec![film, show])]);
        assert_eq!(merged.len(), 2, "different years must stay separate");
    }

    #[test]
    fn same_imdb_id_is_one_title() {
        let mut a = title("tmdb:movie:1", TitleKind::Movie, "Dune", 2021, 10.0);
        a.external_ids = ExternalIds {
            tmdb: Some("1".into()),
            imdb: Some("tt1160419".into()),
            ..Default::default()
        };
        let mut b = title(
            "tmdb:movie:99",
            TitleKind::Movie,
            "Dune Part One",
            2021,
            90.0,
        );
        b.external_ids = ExternalIds {
            tmdb: Some("99".into()),
            imdb: Some("tt1160419".into()),
            ..Default::default()
        };

        let merged = merge(vec![("tmdb", vec![a, b])]);
        assert_eq!(merged.len(), 1);
    }

    #[test]
    fn both_providers_reach_the_top_of_the_list() {
        let movie = title("tmdb:movie:1", TitleKind::Movie, "Dune", 2021, 1000.0);
        let anime = title(
            "anilist:anime:2",
            TitleKind::Anime,
            "Nausicaa",
            1984,
            200000.0,
        );

        let merged = merge(vec![("tmdb", vec![movie]), ("anilist", vec![anime])]);
        assert_eq!(merged.len(), 2);
        assert_eq!(
            merged[0].title, "Dune",
            "tied scores fall back to the newer year"
        );
    }

    #[test]
    fn different_years_do_not_collapse() {
        let first = title("tmdb:movie:1", TitleKind::Movie, "Dune", 1984, 10.0);
        let second = title("tmdb:movie:2", TitleKind::Movie, "Dune", 2021, 20.0);
        let merged = merge(vec![("tmdb", vec![first, second])]);
        assert_eq!(merged.len(), 2);
    }

    #[test]
    fn kind_filter_drops_rows_from_the_wrong_kind() {
        let mut rows = vec![
            title("tmdb:movie:1", TitleKind::Movie, "Dune", 2021, 10.0),
            title("tmdb:tv:2", TitleKind::Tv, "Dune: Prophecy", 2024, 9.0),
            title("anilist:anime:3", TitleKind::Anime, "Dune", 1984, 8.0),
        ];

        keep_only(&mut rows, Some(TitleKind::Movie));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].kind, TitleKind::Movie);

        keep_only(&mut rows, None);
        assert_eq!(rows.len(), 1, "no filter must not remove anything");
    }

    #[test]
    fn error_detail_prefers_the_provider_message() {
        assert_eq!(
            error_detail(r#"{"status_code":401,"status_message":"Invalid API key"}"#),
            "Invalid API key"
        );
        assert_eq!(
            error_detail(r#"{"errors":[{"message":"Too many requests"}]}"#),
            "Too many requests"
        );
        assert_eq!(error_detail("plain text"), "plain text");
    }
}
