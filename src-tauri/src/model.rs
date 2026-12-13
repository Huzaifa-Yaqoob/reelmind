use serde::{Deserialize, Serialize};

/// The only three shapes ReelMind knows about. Every provider has to fold into these.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TitleKind {
    Movie,
    Tv,
    Anime,
}

impl TitleKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Movie => "movie",
            Self::Tv => "tv",
            Self::Anime => "anime",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "movie" => Some(Self::Movie),
            "tv" => Some(Self::Tv),
            "anime" => Some(Self::Anime),
            _ => None,
        }
    }

    /// Anime and TV are two descriptions of the same kind of thing (an ongoing series),
    /// while a film and a series can legitimately share a title and year.
    pub fn is_series_like(self) -> bool {
        !matches!(self, Self::Movie)
    }
}

/// Provider ids, always as strings so the UI never has to know how a provider numbers things.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalIds {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmdb: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imdb: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anilist: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mal: Option<String>,
}

impl ExternalIds {
    /// The (provider, external id) pairs that get indexed for dedupe.
    pub fn pairs(&self) -> Vec<(&'static str, &str)> {
        let mut out = Vec::new();
        if let Some(id) = self.tmdb.as_deref() {
            out.push(("tmdb", id));
        }
        if let Some(id) = self.imdb.as_deref() {
            out.push(("imdb", id));
        }
        if let Some(id) = self.anilist.as_deref() {
            out.push(("anilist", id));
        }
        if let Some(id) = self.mal.as_deref() {
            out.push(("mal", id));
        }
        out
    }
}

/// The normalized model. Nothing provider-shaped is allowed in here.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Title {
    /// Stable local id: `{provider}:{kind}:{external id}`.
    pub id: String,
    pub kind: TitleKind,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub year: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub synopsis: Option<String>,
    #[serde(default)]
    pub genres: Vec<String>,
    /// Production companies/studios. Optional: not every provider publishes them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub studios: Vec<String>,
    /// Provider keywords/tags, lowercased. Used by the recommendation engine.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keywords: Vec<String>,
    /// Key crew (director/creator). Optional.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub people: Vec<String>,
    /// Film length, or the length of one episode for a series.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub runtime_minutes: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub episode_count: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub season_count: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub poster_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backdrop_url: Option<String>,
    #[serde(default)]
    pub popularity: f64,
    /// Which adapter produced this row. Shown as provenance, never used for layout.
    pub source: String,
    #[serde(default)]
    pub external_ids: ExternalIds,
}

impl Title {
    pub fn new(id: String, kind: TitleKind, title: String, source: &str) -> Self {
        Self {
            id,
            kind,
            title,
            original_title: None,
            year: None,
            synopsis: None,
            genres: Vec::new(),
            studios: Vec::new(),
            keywords: Vec::new(),
            people: Vec::new(),
            runtime_minutes: None,
            episode_count: None,
            season_count: None,
            poster_url: None,
            backdrop_url: None,
            popularity: 0.0,
            source: source.to_string(),
            external_ids: ExternalIds::default(),
        }
    }

    /// `provider:kind:external-id` -> (provider, external id)
    pub fn split_id(id: &str) -> Option<(&str, TitleKind, &str)> {
        let mut parts = id.splitn(3, ':');
        let provider = parts.next()?;
        let kind = TitleKind::parse(parts.next()?)?;
        let external = parts.next()?;
        if provider.is_empty() || external.is_empty() {
            return None;
        }
        Some((provider, kind, external))
    }
}

/// Shape returned by `search_titles`. Warnings are human readable and never fatal.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub hits: Vec<Title>,
    pub warnings: Vec<String>,
    /// True when the whole result came from the local cache.
    pub cached: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_a_local_id() {
        let (provider, kind, external) = Title::split_id("tmdb:movie:603").expect("should split");
        assert_eq!(provider, "tmdb");
        assert_eq!(kind, TitleKind::Movie);
        assert_eq!(external, "603");
    }

    #[test]
    fn keeps_colons_inside_the_external_id() {
        let (_provider, _kind, external) = Title::split_id("x:anime:a:b").expect("should split");
        assert_eq!(external, "a:b");
    }

    #[test]
    fn rejects_a_malformed_id() {
        assert!(Title::split_id("tmdb:603").is_none());
        assert!(Title::split_id(":movie:1").is_none());
    }

    #[test]
    fn external_id_pairs_skip_missing_values() {
        let ids = ExternalIds {
            tmdb: Some("603".into()),
            imdb: None,
            anilist: Some("1".into()),
            mal: Some("2".into()),
        };
        assert_eq!(
            ids.pairs(),
            vec![("tmdb", "603"), ("anilist", "1"), ("mal", "2")]
        );
    }
}
