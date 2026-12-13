pub mod cache;
pub mod commands;
pub mod db;
pub mod error;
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
        ])
        .run(tauri::generate_context!())
        .expect("ReelMind failed to start");
}
