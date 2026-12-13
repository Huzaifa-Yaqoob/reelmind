use serde::de::DeserializeOwned;
use serde::Deserialize;

use super::{send_with_retry, ProviderError, DETAIL_TTL_SECONDS, SEARCH_TTL_SECONDS};
use crate::cache;
use crate::db::Db;
use crate::model::{ExternalIds, Title, TitleKind};

const ENDPOINT: &str = "https://graphql.anilist.co";
const PROVIDER: &str = "AniList";
const PAGE_SIZE: u32 = 24;

const MEDIA_FIELDS: &str = r#"
    id
    idMal
    title { romaji english native }
    seasonYear
    startDate { year }
    description(asHtml: false)
    genres
    episodes
    duration
    coverImage { extraLarge large }
    bannerImage
    popularity
    studios { edges { isMain node { name } } }
    tags { name rank isMediaSpoiler }
"#;

fn search_query() -> String {
    format!(
        "query ($search: String!, $perPage: Int!) {{ Page(page: 1, perPage: $perPage) {{ media(search: $search, type: ANIME, sort: SEARCH_MATCH, isAdult: false) {{ {MEDIA_FIELDS} }} }} }}"
    )
}

fn detail_query() -> String {
    format!("query ($id: Int!) {{ Media(id: $id, type: ANIME) {{ {MEDIA_FIELDS} }} }}")
}

async fn post(http: &reqwest::Client, payload: serde_json::Value) -> Result<String, ProviderError> {
    send_with_retry(PROVIDER, || http.post(ENDPOINT).json(&payload)).await
}

pub async fn search(
    http: &reqwest::Client,
    db: &Db,
    query: &str,
) -> Result<Vec<Title>, ProviderError> {
    let cache_key = format!("search:{}", query.to_lowercase());

    let body = match cache::read(db, "anilist", &cache_key) {
        Some(body) => body,
        None => {
            let body = post(
                http,
                serde_json::json!({
                    "query": search_query(),
                    "variables": { "search": query, "perPage": PAGE_SIZE }
                }),
            )
            .await?;
            cache::write(db, "anilist", &cache_key, &body, SEARCH_TTL_SECONDS);
            body
        }
    };

    let data: SearchData = decode(&body)?;
    Ok(data.page.media.iter().map(map_media).collect())
}

pub async fn detail(
    http: &reqwest::Client,
    db: &Db,
    external_id: &str,
) -> Result<Title, ProviderError> {
    let id: i64 = external_id
        .parse()
        .map_err(|_| ProviderError::NotConfigured {
            provider: PROVIDER,
            detail: format!("'{external_id}' is not an AniList id"),
        })?;

    let cache_key = format!("media:{id}");
    let body = match cache::read(db, "anilist", &cache_key) {
        Some(body) => body,
        None => {
            let body = post(
                http,
                serde_json::json!({
                    "query": detail_query(),
                    "variables": { "id": id }
                }),
            )
            .await?;
            cache::write(db, "anilist", &cache_key, &body, DETAIL_TTL_SECONDS);
            body
        }
    };

    let data: DetailData = decode(&body)?;
    Ok(map_media(&data.media))
}

// ---------------------------------------------------------------------------
// Wire types.
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct Envelope<T> {
    data: Option<T>,
    errors: Option<Vec<GraphQlError>>,
}

#[derive(Deserialize)]
struct GraphQlError {
    message: String,
}

#[derive(Deserialize)]
struct SearchData {
    #[serde(rename = "Page")]
    page: Page,
}

#[derive(Deserialize)]
struct Page {
    #[serde(default)]
    media: Vec<Media>,
}

#[derive(Deserialize)]
struct DetailData {
    #[serde(rename = "Media")]
    media: Media,
}

#[derive(Deserialize)]
struct Media {
    id: i64,
    #[serde(rename = "idMal")]
    id_mal: Option<i64>,
    title: MediaTitle,
    #[serde(rename = "seasonYear")]
    season_year: Option<i32>,
    #[serde(rename = "startDate")]
    start_date: Option<FuzzyDate>,
    description: Option<String>,
    #[serde(default)]
    genres: Vec<String>,
    episodes: Option<i32>,
    duration: Option<i32>,
    #[serde(rename = "coverImage")]
    cover_image: Option<CoverImage>,
    #[serde(rename = "bannerImage")]
    banner_image: Option<String>,
    popularity: Option<i64>,
    studios: Option<Studios>,
    #[serde(default)]
    tags: Vec<Tag>,
}

#[derive(Deserialize)]
struct Studios {
    #[serde(default)]
    edges: Vec<StudioEdge>,
}

#[derive(Deserialize)]
struct StudioEdge {
    #[serde(rename = "isMain", default)]
    is_main: bool,
    node: StudioNode,
}

#[derive(Deserialize)]
struct StudioNode {
    name: String,
}

#[derive(Deserialize)]
struct Tag {
    name: String,
    rank: Option<i32>,
    #[serde(rename = "isMediaSpoiler", default)]
    is_media_spoiler: Option<bool>,
}

#[derive(Deserialize)]
struct MediaTitle {
    romaji: Option<String>,
    english: Option<String>,
    native: Option<String>,
}

#[derive(Deserialize)]
struct FuzzyDate {
    year: Option<i32>,
}

#[derive(Deserialize)]
struct CoverImage {
    #[serde(rename = "extraLarge")]
    extra_large: Option<String>,
    large: Option<String>,
}

fn decode<T: DeserializeOwned>(body: &str) -> Result<T, ProviderError> {
    let envelope: Envelope<T> =
        serde_json::from_str(body).map_err(|error| ProviderError::Parse {
            provider: PROVIDER,
            detail: format!("unexpected payload: {error}"),
        })?;

    if let Some(errors) = envelope.errors.as_ref() {
        if envelope.data.is_none() {
            let message = errors
                .first()
                .map(|e| e.message.clone())
                .unwrap_or_else(|| "no detail given".to_string());
            return Err(ProviderError::Parse {
                provider: PROVIDER,
                detail: message,
            });
        }
    }

    envelope.data.ok_or_else(|| ProviderError::Parse {
        provider: PROVIDER,
        detail: "the response carried no data".to_string(),
    })
}

// ---------------------------------------------------------------------------
// Mapping into the normalized model.
// ---------------------------------------------------------------------------

fn map_media(media: &Media) -> Title {
    let display = media
        .title
        .english
        .clone()
        .filter(|value| !value.trim().is_empty())
        .or_else(|| media.title.romaji.clone().filter(|v| !v.trim().is_empty()))
        .or_else(|| media.title.native.clone().filter(|v| !v.trim().is_empty()))
        .unwrap_or_else(|| format!("AniList #{}", media.id));

    let mut title = Title::new(
        format!("anilist:anime:{}", media.id),
        TitleKind::Anime,
        display,
        "anilist",
    );

    title.original_title = media.title.native.clone().filter(|v| !v.trim().is_empty());
    title.year = media.season_year.or_else(|| {
        media
            .start_date
            .as_ref()
            .and_then(|date| date.year)
            .filter(|year| *year > 0)
    });
    title.synopsis = media
        .description
        .as_deref()
        .map(clean_description)
        .filter(|text| !text.is_empty());
    title.genres = media.genres.clone();
    title.episode_count = media.episodes.filter(|count| *count > 0);
    title.runtime_minutes = media.duration.filter(|minutes| *minutes > 0);
    title.poster_url = media
        .cover_image
        .as_ref()
        .and_then(|cover| cover.extra_large.clone().or_else(|| cover.large.clone()))
        .filter(|url| !url.is_empty());
    title.backdrop_url = media.banner_image.clone().filter(|url| !url.is_empty());
    title.popularity = media.popularity.unwrap_or(0) as f64;
    title.studios = media
        .studios
        .as_ref()
        .map(|studios| {
            studios
                .edges
                .iter()
                .filter(|edge| edge.is_main)
                .map(|edge| edge.node.name.clone())
                .take(3)
                .collect()
        })
        .unwrap_or_default();
    title.keywords = media
        .tags
        .iter()
        .filter(|tag| tag.rank.unwrap_or(0) >= 60 && !tag.is_media_spoiler.unwrap_or(false))
        .map(|tag| tag.name.to_lowercase())
        .take(12)
        .collect();
    title.external_ids = ExternalIds {
        anilist: Some(media.id.to_string()),
        mal: media.id_mal.map(|id| id.to_string()),
        ..Default::default()
    };

    title
}

/// AniList descriptions arrive as HTML with `<br>` breaks and `~!spoiler!~` markers.
fn clean_description(raw: &str) -> String {
    let mut text = String::with_capacity(raw.len());
    let mut in_tag = false;

    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                text.push(' ');
            }
            _ if in_tag => {}
            _ => text.push(ch),
        }
    }

    let without_spoilers = text.replace("~!", "").replace("!~", "");
    decode_entities(&without_spoilers)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn decode_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;

    while let Some(position) = rest.find('&') {
        out.push_str(&rest[..position]);
        let tail = &rest[position..];

        let entity = tail.find(';').filter(|end| *end <= 10).map(|end| {
            let name = &tail[1..end];
            (name, end)
        });

        match entity.and_then(|(name, end)| entity_char(name).map(|ch| (ch, end))) {
            Some((ch, end)) => {
                out.push(ch);
                rest = &tail[end + 1..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }

    out.push_str(rest);
    out
}

fn entity_char(entity: &str) -> Option<char> {
    match entity {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" => Some('\''),
        "nbsp" => Some(' '),
        "hellip" => Some('…'),
        "mdash" => Some('—'),
        "ndash" => Some('–'),
        "rsquo" => Some('’'),
        "lsquo" => Some('‘'),
        "ldquo" => Some('“'),
        "rdquo" => Some('”'),
        _ => {
            if let Some(hex) = entity
                .strip_prefix("#x")
                .or_else(|| entity.strip_prefix("#X"))
            {
                u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
            } else if let Some(decimal) = entity.strip_prefix('#') {
                decimal.parse::<u32>().ok().and_then(char::from_u32)
            } else {
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEARCH_FIXTURE: &str = r#"{
        "data": {
            "Page": {
                "media": [
                    {
                        "id": 52991,
                        "idMal": 52991,
                        "title": { "romaji": "Sousou no Frieren", "english": "Frieren: Beyond Journey's End", "native": "葬送のフリーレン" },
                        "seasonYear": 2023,
                        "startDate": { "year": 2023 },
                        "description": "After the party defeats the Demon King,<br>the elf mage Frieren outlives them all.",
                        "genres": ["Adventure", "Drama", "Fantasy"],
                        "episodes": 28,
                        "duration": 24,
                        "coverImage": { "extraLarge": "https://s4.anilist.co/frieren.jpg", "large": "https://s4.anilist.co/frieren-small.jpg" },
                        "bannerImage": "https://s4.anilist.co/frieren-banner.jpg",
                        "popularity": 250000
                    }
                ]
            }
        }
    }"#;

    const DETAIL_FIXTURE: &str = r#"{
        "data": {
            "Media": {
                "id": 1,
                "idMal": 1,
                "title": { "romaji": "Cowboy Bebop", "english": "Cowboy Bebop", "native": "カウボーイビバップ" },
                "seasonYear": 1998,
                "startDate": { "year": 1998 },
                "description": "<i>Space jazz.</i> &amp; bounty hunters.",
                "genres": ["Action", "Sci-Fi"],
                "episodes": 26,
                "duration": 24,
                "coverImage": { "extraLarge": null, "large": "https://s4.anilist.co/bebop.jpg" },
                "bannerImage": null,
                "popularity": 100000
            }
        }
    }"#;

    #[test]
    fn maps_an_anime_search_result() {
        let data: SearchData = decode(SEARCH_FIXTURE).expect("fixture should parse");
        assert_eq!(data.page.media.len(), 1);

        let title = map_media(&data.page.media[0]);
        assert_eq!(title.id, "anilist:anime:52991");
        assert_eq!(title.kind, TitleKind::Anime);
        assert_eq!(title.title, "Frieren: Beyond Journey's End");
        assert_eq!(title.original_title.as_deref(), Some("葬送のフリーレン"));
        assert_eq!(title.year, Some(2023));
        assert_eq!(title.episode_count, Some(28));
        assert_eq!(title.runtime_minutes, Some(24));
        assert_eq!(title.external_ids.anilist.as_deref(), Some("52991"));
        assert_eq!(title.external_ids.mal.as_deref(), Some("52991"));
        assert!(
            title
                .synopsis
                .as_deref()
                .is_some_and(|text| !text.contains("<br>")),
            "HTML line breaks must be stripped"
        );
    }

    #[test]
    fn falls_back_to_the_large_cover_and_decodes_entities() {
        let data: DetailData = decode(DETAIL_FIXTURE).expect("fixture should parse");
        let title = map_media(&data.media);
        assert_eq!(
            title.poster_url.as_deref(),
            Some("https://s4.anilist.co/bebop.jpg")
        );
        assert!(title.backdrop_url.is_none());
        assert_eq!(
            title.synopsis.as_deref(),
            Some("Space jazz. & bounty hunters.")
        );
    }

    #[test]
    fn strips_tags_and_spoiler_markers() {
        assert_eq!(
            clean_description("<b>Hello</b><br>world ~!secret!~"),
            "Hello world secret"
        );
        assert_eq!(
            clean_description("5 &lt; 10 &#38; 6 &gt; 4"),
            "5 < 10 & 6 > 4"
        );
        assert_eq!(clean_description("caf&eacute;"), "caf&eacute;");
    }

    #[test]
    fn reports_graphql_errors() {
        let error = decode::<DetailData>(r#"{"errors":[{"message":"Not Found."}]}"#)
            .err()
            .expect("should fail");
        assert!(error.to_string().contains("Not Found."));
    }
}
