use serde::Deserialize;

use super::{send_with_retry, ProviderError, DETAIL_TTL_SECONDS, SEARCH_TTL_SECONDS};
use crate::cache;
use crate::db::Db;
use crate::model::{ExternalIds, Title, TitleKind};

const API: &str = "https://api.themoviedb.org/3";
const POSTER_BASE: &str = "https://image.tmdb.org/t/p/w500";
const BACKDROP_BASE: &str = "https://image.tmdb.org/t/p/w1280";
const PROVIDER: &str = "TMDB";

/// v4 read tokens are JWTs, v3 keys are plain hex. Both work; they just travel differently.
fn is_bearer(token: &str) -> bool {
    token.contains('.')
}

async fn get(
    http: &reqwest::Client,
    key: &str,
    path: &str,
    params: Vec<(String, String)>,
) -> Result<String, ProviderError> {
    let url = format!("{API}{path}");
    let bearer = is_bearer(key);

    send_with_retry(PROVIDER, || {
        let mut request = http.get(&url).query(&params);
        if bearer {
            request = request.bearer_auth(key);
        } else {
            request = request.query(&[("api_key", key)]);
        }
        request
    })
    .await
}

pub async fn test(http: &reqwest::Client, key: &str) -> Result<String, ProviderError> {
    get(
        http,
        key,
        "/configuration",
        vec![("language".to_string(), "en-US".to_string())],
    )
    .await?;
    Ok("TMDB accepted the key.".to_string())
}

pub async fn search(
    http: &reqwest::Client,
    db: &Db,
    key: &str,
    query: &str,
) -> Result<Vec<Title>, ProviderError> {
    let cache_key = format!("search:{}", query.to_lowercase());

    let body = match cache::read(db, "tmdb", &cache_key) {
        Some(body) => body,
        None => {
            let body = get(
                http,
                key,
                "/search/multi",
                vec![
                    ("query".into(), query.to_string()),
                    ("include_adult".into(), "false".into()),
                    ("language".into(), "en-US".into()),
                    ("page".into(), "1".into()),
                ],
            )
            .await?;
            cache::write(db, "tmdb", &cache_key, &body, SEARCH_TTL_SECONDS);
            body
        }
    };

    parse_search(&body).map_err(|detail| ProviderError::Parse {
        provider: PROVIDER,
        detail,
    })
}

pub async fn detail(
    http: &reqwest::Client,
    db: &Db,
    key: &str,
    kind: TitleKind,
    external_id: &str,
) -> Result<Title, ProviderError> {
    let (path, cache_key) = match kind {
        TitleKind::Movie => (
            format!("/movie/{external_id}"),
            format!("movie:{external_id}"),
        ),
        TitleKind::Tv => (format!("/tv/{external_id}"), format!("tv:{external_id}")),
        TitleKind::Anime => {
            return Err(ProviderError::NotConfigured {
                provider: PROVIDER,
                detail: "anime titles are served by AniList in this build".to_string(),
            })
        }
    };

    let body = match cache::read(db, "tmdb", &cache_key) {
        Some(body) => body,
        None => {
            let body = get(
                http,
                key,
                &path,
                vec![
                    ("language".into(), "en-US".into()),
                    (
                        "append_to_response".into(),
                        "external_ids,keywords,credits".into(),
                    ),
                ],
            )
            .await?;
            cache::write(db, "tmdb", &cache_key, &body, DETAIL_TTL_SECONDS);
            body
        }
    };

    match kind {
        TitleKind::Movie => parse_movie(&body),
        _ => parse_tv(&body),
    }
    .map_err(|detail| ProviderError::Parse {
        provider: PROVIDER,
        detail,
    })
}

// ---------------------------------------------------------------------------
// Wire types. These never leave this module.
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct MultiSearchResponse {
    #[serde(default)]
    results: Vec<MultiItem>,
}

#[derive(Deserialize)]
struct MultiItem {
    id: i64,
    media_type: Option<String>,
    title: Option<String>,
    name: Option<String>,
    original_title: Option<String>,
    original_name: Option<String>,
    release_date: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    backdrop_path: Option<String>,
    popularity: Option<f64>,
    genre_ids: Option<Vec<u32>>,
}

#[derive(Deserialize)]
struct Genre {
    id: u32,
}

#[derive(Deserialize)]
struct Named {
    name: String,
}

#[derive(Deserialize)]
struct MovieKeywords {
    #[serde(default)]
    keywords: Vec<Named>,
}

#[derive(Deserialize)]
struct TvKeywords {
    #[serde(default)]
    results: Vec<Named>,
}

#[derive(Deserialize)]
struct Credits {
    #[serde(default)]
    crew: Vec<CrewMember>,
}

#[derive(Deserialize)]
struct CrewMember {
    name: String,
    job: Option<String>,
}

#[derive(Deserialize)]
struct MovieDetailResponse {
    id: i64,
    title: Option<String>,
    original_title: Option<String>,
    release_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    backdrop_path: Option<String>,
    popularity: Option<f64>,
    runtime: Option<i32>,
    #[serde(default)]
    genres: Vec<Genre>,
    #[serde(default)]
    production_companies: Vec<Named>,
    keywords: Option<MovieKeywords>,
    credits: Option<Credits>,
    imdb_id: Option<String>,
    external_ids: Option<ExternalIdsBody>,
}

#[derive(Deserialize)]
struct TvDetailResponse {
    id: i64,
    name: Option<String>,
    original_name: Option<String>,
    first_air_date: Option<String>,
    overview: Option<String>,
    poster_path: Option<String>,
    backdrop_path: Option<String>,
    popularity: Option<f64>,
    #[serde(default)]
    number_of_episodes: Option<i32>,
    #[serde(default)]
    number_of_seasons: Option<i32>,
    #[serde(default)]
    episode_run_time: Vec<i32>,
    #[serde(default)]
    genres: Vec<Genre>,
    #[serde(default)]
    production_companies: Vec<Named>,
    keywords: Option<TvKeywords>,
    #[serde(default)]
    created_by: Vec<Named>,
    external_ids: Option<ExternalIdsBody>,
}

#[derive(Deserialize)]
struct ExternalIdsBody {
    imdb_id: Option<String>,
}

// ---------------------------------------------------------------------------
// Mapping into the normalized model.
// ---------------------------------------------------------------------------

fn parse_search(body: &str) -> Result<Vec<Title>, String> {
    let parsed: MultiSearchResponse = serde_json::from_str(body)
        .map_err(|error| format!("unexpected search payload: {error}"))?;

    Ok(parsed
        .results
        .into_iter()
        .filter_map(|item| {
            let (kind, title, original, date) = match item.media_type.as_deref() {
                Some("movie") => (
                    TitleKind::Movie,
                    item.title.clone(),
                    item.original_title.clone(),
                    item.release_date.clone(),
                ),
                Some("tv") => (
                    TitleKind::Tv,
                    item.name.clone(),
                    item.original_name.clone(),
                    item.first_air_date.clone(),
                ),
                // Persons and anything else TMDB mixes into /search/multi.
                _ => return None,
            };

            let name = title.filter(|value| !value.trim().is_empty())?;
            let mut mapped = Title::new(
                format!("tmdb:{}:{}", kind.as_str(), item.id),
                kind,
                name,
                "tmdb",
            );

            mapped.original_title = original.filter(|value| !value.trim().is_empty());
            mapped.year = year_from(date.as_deref());
            mapped.synopsis = non_empty(item.overview);
            mapped.poster_url = absolute(&item.poster_path, POSTER_BASE);
            mapped.backdrop_url = absolute(&item.backdrop_path, BACKDROP_BASE);
            mapped.popularity = item.popularity.unwrap_or(0.0);
            mapped.genres = item
                .genre_ids
                .unwrap_or_default()
                .into_iter()
                .filter_map(genre_name)
                .map(str::to_string)
                .collect();
            mapped.external_ids = ExternalIds {
                tmdb: Some(item.id.to_string()),
                ..Default::default()
            };

            Some(mapped)
        })
        .collect())
}

fn parse_movie(body: &str) -> Result<Title, String> {
    let parsed: MovieDetailResponse =
        serde_json::from_str(body).map_err(|error| format!("unexpected movie payload: {error}"))?;

    let name =
        non_empty(parsed.title.clone()).ok_or_else(|| "movie detail had no title".to_string())?;
    let mut title = Title::new(
        format!("tmdb:movie:{}", parsed.id),
        TitleKind::Movie,
        name,
        "tmdb",
    );

    title.original_title = non_empty(parsed.original_title);
    title.year = year_from(parsed.release_date.as_deref());
    title.synopsis = non_empty(parsed.overview);
    title.poster_url = absolute(&parsed.poster_path, POSTER_BASE);
    title.backdrop_url = absolute(&parsed.backdrop_path, BACKDROP_BASE);
    title.popularity = parsed.popularity.unwrap_or(0.0);
    title.runtime_minutes = parsed.runtime.filter(|minutes| *minutes > 0);
    title.genres = parsed
        .genres
        .into_iter()
        .filter_map(|genre| genre_name(genre.id))
        .map(str::to_string)
        .collect();
    title.studios = parsed
        .production_companies
        .into_iter()
        .map(|company| company.name)
        .take(3)
        .collect();
    title.keywords = parsed
        .keywords
        .map(|body| body.keywords)
        .unwrap_or_default()
        .into_iter()
        .map(|keyword| keyword.name.to_lowercase())
        .take(12)
        .collect();
    title.people = parsed
        .credits
        .map(|credits| credits.crew)
        .unwrap_or_default()
        .into_iter()
        .filter(|member| member.job.as_deref() == Some("Director"))
        .map(|member| member.name)
        .take(3)
        .collect();
    title.external_ids = ExternalIds {
        tmdb: Some(parsed.id.to_string()),
        imdb: parsed
            .external_ids
            .and_then(|ids| ids.imdb_id)
            .or(parsed.imdb_id)
            .filter(|id| !id.is_empty()),
        ..Default::default()
    };

    Ok(title)
}

fn parse_tv(body: &str) -> Result<Title, String> {
    let parsed: TvDetailResponse =
        serde_json::from_str(body).map_err(|error| format!("unexpected TV payload: {error}"))?;

    let name = non_empty(parsed.name.clone()).ok_or_else(|| "TV detail had no name".to_string())?;
    let mut title = Title::new(
        format!("tmdb:tv:{}", parsed.id),
        TitleKind::Tv,
        name,
        "tmdb",
    );

    title.original_title = non_empty(parsed.original_name);
    title.year = year_from(parsed.first_air_date.as_deref());
    title.synopsis = non_empty(parsed.overview);
    title.poster_url = absolute(&parsed.poster_path, POSTER_BASE);
    title.backdrop_url = absolute(&parsed.backdrop_path, BACKDROP_BASE);
    title.popularity = parsed.popularity.unwrap_or(0.0);
    title.episode_count = parsed.number_of_episodes;
    title.season_count = parsed.number_of_seasons;
    title.runtime_minutes = parsed
        .episode_run_time
        .into_iter()
        .next()
        .filter(|m| *m > 0);
    title.genres = parsed
        .genres
        .into_iter()
        .filter_map(|genre| genre_name(genre.id))
        .map(str::to_string)
        .collect();
    title.studios = parsed
        .production_companies
        .into_iter()
        .map(|company| company.name)
        .take(3)
        .collect();
    title.keywords = parsed
        .keywords
        .map(|body| body.results)
        .unwrap_or_default()
        .into_iter()
        .map(|keyword| keyword.name.to_lowercase())
        .take(12)
        .collect();
    title.people = parsed
        .created_by
        .into_iter()
        .map(|creator| creator.name)
        .take(3)
        .collect();
    title.external_ids = ExternalIds {
        tmdb: Some(parsed.id.to_string()),
        imdb: parsed
            .external_ids
            .and_then(|ids| ids.imdb_id)
            .filter(|id| !id.is_empty()),
        ..Default::default()
    };

    Ok(title)
}

fn non_empty(value: Option<String>) -> Option<String> {
    value
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn absolute(path: &Option<String>, base: &str) -> Option<String> {
    path.as_ref()
        .filter(|p| !p.is_empty())
        .map(|p| format!("{base}{p}"))
}

fn year_from(date: Option<&str>) -> Option<i32> {
    date.and_then(|value| value.get(0..4))
        .and_then(|year| year.parse::<i32>().ok())
}

/// TMDB genre ids are a stable, documented enum, so mapping them keeps search cards useful
/// without an extra detail call per result.
fn genre_name(id: u32) -> Option<&'static str> {
    Some(match id {
        28 => "Action",
        12 => "Adventure",
        16 => "Animation",
        35 => "Comedy",
        80 => "Crime",
        99 => "Documentary",
        18 => "Drama",
        10751 => "Family",
        14 => "Fantasy",
        36 => "History",
        27 => "Horror",
        10402 => "Music",
        9648 => "Mystery",
        10749 => "Romance",
        878 => "Science Fiction",
        10770 => "TV Movie",
        53 => "Thriller",
        10752 => "War",
        37 => "Western",
        10759 => "Action & Adventure",
        10762 => "Kids",
        10763 => "News",
        10764 => "Reality",
        10765 => "Sci-Fi & Fantasy",
        10766 => "Soap",
        10767 => "Talk",
        10768 => "War & Politics",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEARCH_FIXTURE: &str = r#"{
        "results": [
            {
                "id": 603,
                "media_type": "movie",
                "title": "The Matrix",
                "original_title": "The Matrix",
                "release_date": "1999-03-30",
                "overview": "A hacker learns the truth.",
                "poster_path": "/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg",
                "backdrop_path": "/icmmSD4vTTDKOq2vvdulafOGw93.jpg",
                "popularity": 84.5,
                "genre_ids": [28, 878]
            },
            {
                "id": 1396,
                "media_type": "tv",
                "name": "Breaking Bad",
                "original_name": "Breaking Bad",
                "first_air_date": "2008-01-20",
                "overview": "A chemistry teacher turns to crime.",
                "poster_path": "/ggFHVNu6YYI5L9pCfOacjizRGt.jpg",
                "popularity": 200.1,
                "genre_ids": [18, 80]
            },
            { "id": 287, "media_type": "person", "name": "Someone" }
        ]
    }"#;

    const MOVIE_FIXTURE: &str = r#"{
        "id": 603,
        "title": "The Matrix",
        "original_title": "The Matrix",
        "release_date": "1999-03-30",
        "overview": "A hacker learns the truth.",
        "poster_path": "/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg",
        "backdrop_path": "/icmmSD4vTTDKOq2vvdulafOGw93.jpg",
        "popularity": 84.5,
        "runtime": 136,
        "genres": [{ "id": 28, "name": "Action" }, { "id": 878, "name": "Science Fiction" }],
        "imdb_id": "tt0133093",
        "external_ids": { "imdb_id": "tt0133093" }
    }"#;

    const TV_FIXTURE: &str = r#"{
        "id": 1396,
        "name": "Breaking Bad",
        "original_name": "Breaking Bad",
        "first_air_date": "2008-01-20",
        "overview": "A chemistry teacher turns to crime.",
        "poster_path": "/ggFHVNu6YYI5L9pCfOacjizRGt.jpg",
        "popularity": 200.1,
        "number_of_episodes": 62,
        "number_of_seasons": 5,
        "episode_run_time": [45],
        "genres": [{ "id": 18, "name": "Drama" }],
        "external_ids": { "imdb_id": "tt0903747" }
    }"#;

    #[test]
    fn maps_search_results_and_drops_people() {
        let titles = parse_search(SEARCH_FIXTURE).expect("fixture should parse");
        assert_eq!(titles.len(), 2, "the person entry must be dropped");

        let movie = &titles[0];
        assert_eq!(movie.id, "tmdb:movie:603");
        assert_eq!(movie.kind, TitleKind::Movie);
        assert_eq!(movie.title, "The Matrix");
        assert_eq!(movie.year, Some(1999));
        assert_eq!(
            movie.poster_url.as_deref(),
            Some("https://image.tmdb.org/t/p/w500/f89U3ADr1oiB1s9GkdPOEpXUk5H.jpg")
        );
        assert_eq!(movie.genres, vec!["Action", "Science Fiction"]);
        assert_eq!(movie.external_ids.tmdb.as_deref(), Some("603"));
        assert!(
            movie.runtime_minutes.is_none(),
            "search payload has no runtime"
        );

        let show = &titles[1];
        assert_eq!(show.id, "tmdb:tv:1396");
        assert_eq!(show.kind, TitleKind::Tv);
        assert_eq!(show.year, Some(2008));
    }

    #[test]
    fn maps_a_movie_detail() {
        let title = parse_movie(MOVIE_FIXTURE).expect("fixture should parse");
        assert_eq!(title.kind, TitleKind::Movie);
        assert_eq!(title.runtime_minutes, Some(136));
        assert_eq!(title.external_ids.imdb.as_deref(), Some("tt0133093"));
        assert_eq!(title.genres, vec!["Action", "Science Fiction"]);
    }

    #[test]
    fn maps_a_tv_detail_without_inventing_a_film_runtime() {
        let title = parse_tv(TV_FIXTURE).expect("fixture should parse");
        assert_eq!(title.kind, TitleKind::Tv);
        assert_eq!(title.episode_count, Some(62));
        assert_eq!(title.season_count, Some(5));
        assert_eq!(title.runtime_minutes, Some(45));
        assert_eq!(title.external_ids.imdb.as_deref(), Some("tt0903747"));
    }

    #[test]
    fn v4_tokens_are_detected() {
        assert!(is_bearer("eyJhbGciOi.eyJzdWIiOi.SflKxwRJ"));
        assert!(!is_bearer("4e44d9029b1270a757cddc766a1bcb63"));
    }

    #[test]
    fn missing_dates_do_not_produce_a_year() {
        assert_eq!(year_from(None), None);
        assert_eq!(year_from(Some("")), None);
        assert_eq!(year_from(Some("2021")), Some(2021));
    }
}
