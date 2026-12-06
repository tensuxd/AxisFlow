#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cnc;
mod documents;
mod settings;
mod window_layout;

use settings::{Settings, SettingsStore};
use tauri::{Manager, State};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Diagnostics {
    version: &'static str,
    os: &'static str,
    arch: &'static str,
    log_path: String,
}

#[tauri::command]
fn load_settings(store: State<'_, SettingsStore>) -> Result<Settings, String> {
    store.load().map_err(|error| error.to_string())
}

#[tauri::command]
fn save_settings(store: State<'_, SettingsStore>, settings: Settings) -> Result<(), String> {
    store.save(&settings).map_err(|error| {
        store.log("ERROR settings save failed");
        error.to_string()
    })
}

#[tauri::command]
fn diagnostics(store: State<'_, SettingsStore>) -> Diagnostics {
    Diagnostics {
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        log_path: store.log_path().display().to_string(),
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(documents::Documents::default())
        .manage(cnc::AnalysisJob::default())
        .setup(|app| {
            let directory = app.path().app_local_data_dir()?;
            let store = SettingsStore::new(directory.clone());
            store.log(concat!("INFO startup ", env!("CARGO_PKG_VERSION")));
            app.manage(store);
            if let Some(window) = app.get_webview_window("main") {
                app.manage(window_layout::WindowLayout::restore(&directory, &window));
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let Some(layout) = window.try_state::<window_layout::WindowLayout>() {
                    if layout.on_event(window, event).is_err() {
                        window
                            .state::<SettingsStore>()
                            .log("ERROR window layout save failed");
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            load_settings,
            save_settings,
            diagnostics,
            documents::open_document,
            documents::save_document,
            documents::close_document,
            documents::load_session,
            documents::save_session,
            cnc::analyze_cnc,
            cnc::cancel_cnc_analysis
        ])
        .run(tauri::generate_context!())
        .expect("AxisFlow startup failed");
}
