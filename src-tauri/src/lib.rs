pub mod cache;
pub mod commands;
pub mod db;
pub mod error;
pub mod import;
pub mod keychain;
pub mod library;
pub mod model;
pub mod providers;
pub mod recommendations;
pub mod settings;
pub mod store;
pub mod transfer;

use std::time::Duration;

use tauri::{Emitter, Manager};

pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(not(target_os = "android"))]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());

    builder
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            db::migrate_legacy_database(&directory)?;
            let database = db::Db::new(directory.join("reelmind.db"));
            settings::migrate_to_keychain(&database);

            database.initialize()?;

            // The MCP server writes straight into the same SQLite file. Poll a cheap
            // fingerprint and tell the UI when recommendations or the shelf changed.
            let watch_db = database.clone();
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut last = watch_db
                    .connect()
                    .ok()
                    .and_then(|conn| recommendations::fingerprint(&conn).ok());

                loop {
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                    let Ok(conn) = watch_db.connect() else {
                        continue;
                    };
                    let Ok(next) = recommendations::fingerprint(&conn) else {
                        continue;
                    };

                    if Some(next) != last {
                        let added = last
                            .map(|previous| {
                                (next.recommendation_count - previous.recommendation_count).max(0)
                            })
                            .unwrap_or(0);
                        let payload = serde_json::json!({
                            "recommendationsChangedAt": next.recommendations_changed_at,
                            "libraryChangedAt": next.library_changed_at,
                            "feedbackCount": next.feedback_count,
                            "recommendationCount": next.recommendation_count,
                            "newRecommendations": added,
                            "at": db::now(),
                        });
                        let _ = handle.emit("reelmind://changed", payload);
                        last = Some(next);
                    }
                }
            });

            app.manage(commands::AppState::new(database));

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::search_titles,
            commands::get_title,
            commands::get_settings,
            commands::set_tmdb_key,
            commands::clear_tmdb_key,
            commands::test_tmdb,
            commands::get_db_info,
            commands::ping,
            commands::open_external,
            commands::get_library_entry,
            commands::save_library_entry,
            commands::remove_library_entry,
            commands::list_library,
            commands::get_taste_vocabulary,
            commands::preview_import,
            commands::get_import_batch,
            commands::latest_import_batch,
            commands::assign_import_row,
            commands::skip_import_row,
            commands::resolve_import,
            commands::commit_import,
            commands::list_recommendations,
            commands::get_recommendation,
            commands::act_on_recommendation,
            commands::get_queue,
            commands::get_related_titles,
            commands::export_data,
            commands::import_data,
        ])
        .run(tauri::generate_context!())
        .expect("ReelMind failed to start");
}
