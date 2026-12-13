//! Live smoke test against the real providers.
//!
//! Ignored by default because it needs the network and a TMDB key:
//!
//! ```bash
//! REELMIND_TMDB_KEY=... cargo test --test live_providers -- --ignored --nocapture
//! ```
//!
//! This exercises exactly what the commands call: both adapters, the merge pass, the SQLite
//! store and the detail refresh. It is the end-to-end proof that one normalized model covers
//! a film, a series and an anime.

use reelmind_lib::db::Db;
use reelmind_lib::model::TitleKind;
use reelmind_lib::providers::Providers;

fn temp_db(name: &str) -> Db {
    let path = std::env::temp_dir().join(format!(
        "reelmind-live-{}-{name}.db",
        std::process::id()
    ));
    let _ = std::fs::remove_file(&path);
    let db = Db::new(path);
    db.initialize().expect("schema");
    db
}

fn describe(label: &str, title: &reelmind_lib::model::Title) {
    println!(
        "{label:<7} {:<44} kind={:<5} year={:<5} runtime={:<5} eps={:<4} seasons={:<3} genres={} ids={:?}",
        title.title,
        title.kind.as_str(),
        title.year.map(|y| y.to_string()).unwrap_or_else(|| "-".into()),
        title
            .runtime_minutes
            .map(|v| v.to_string())
            .unwrap_or_else(|| "-".into()),
        title
            .episode_count
            .map(|v| v.to_string())
            .unwrap_or_else(|| "-".into()),
        title
            .season_count
            .map(|v| v.to_string())
            .unwrap_or_else(|| "-".into()),
        title.genres.join("/"),
        title.external_ids
    );
}

async fn prove(
    providers: &Providers,
    label: &str,
    query: &str,
    kind: TitleKind,
) -> reelmind_lib::model::Title {
    let response = providers
        .search(query, Some(kind))
        .await
        .expect("search should not fail hard");

    println!("\n{label}: {query:?} -> {} hits, warnings={:?}", response.hits.len(), response.warnings);
    assert!(
        !response.hits.is_empty(),
        "{label} search returned nothing"
    );
    assert!(
        response.hits.iter().all(|hit| hit.kind == kind),
        "{label} filter leaked another kind"
    );

    let first = &response.hits[0];
    describe(label, first);

    let detail = providers
        .detail(&first.id)
        .await
        .expect("detail should load");
    describe(label, &detail);

    assert_eq!(detail.id, first.id, "detail must keep the same id");
    assert!(
        detail.poster_url.is_some(),
        "{label} detail lost its poster"
    );
    assert!(
        !detail.genres.is_empty(),
        "{label} detail lost its genres"
    );

    detail
}

#[tokio::test]
#[ignore]
async fn a_film_a_series_and_an_anime_share_one_model() {
    let db = temp_db("spine");
    let providers = Providers::new(db.clone());

    let film = prove(&providers, "film", "dune", TitleKind::Movie).await;
    assert!(
        film.runtime_minutes.unwrap_or(0) > 60,
        "a film should have a real runtime, got {:?}",
        film.runtime_minutes
    );
    assert!(
        film.external_ids.imdb.is_some(),
        "the film should carry an IMDb id after the detail refresh"
    );

    let series = prove(&providers, "series", "breaking bad", TitleKind::Tv).await;
    assert!(
        series.episode_count.unwrap_or(0) > 0 && series.season_count.unwrap_or(0) > 0,
        "a series should have seasons and episodes, got {:?}/{:?}",
        series.season_count,
        series.episode_count
    );

    let anime = prove(&providers, "anime", "frieren", TitleKind::Anime).await;
    assert!(
        anime.episode_count.unwrap_or(0) > 0,
        "an anime should have an episode count"
    );
    assert!(
        anime.external_ids.anilist.is_some() && anime.external_ids.mal.is_some(),
        "anime should carry AniList and MAL ids"
    );

    // The store is the shared contract the MCP server will read in a later milestone.
    let conn = db.connect().expect("connect");
    let stored: i64 = conn
        .query_row("SELECT COUNT(*) FROM titles", [], |row| row.get(0))
        .expect("count");
    assert!(stored >= 3, "titles should be persisted, found {stored}");

    let kinds: i64 = conn
        .query_row(
            "SELECT COUNT(DISTINCT kind) FROM titles WHERE kind IN ('movie','tv','anime')",
            [],
            |row| row.get(0),
        )
        .expect("kinds");
    assert_eq!(kinds, 3, "all three kinds should land in one table");
}
