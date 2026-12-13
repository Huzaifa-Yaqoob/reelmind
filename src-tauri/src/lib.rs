pub mod cache;
pub mod commands;
pub mod db;
pub mod error;
pub mod import;
pub mod library;
pub mod model;
pub mod providers;
pub mod settings;
pub mod store;

use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let directory = app.path().app_data_dir()?;
            let database = db::Db::new(directory.join("reelmind.db"));

            database.initialize()?;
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
        ])
        .run(tauri::generate_context!())
        .expect("ReelMind failed to start");
}
