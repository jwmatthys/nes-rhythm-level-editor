mod import_source;
mod project_persistence;
mod recent_projects;
mod recovery_storage;

use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  let app = tauri::Builder::default()
    .plugin(tauri_plugin_single_instance::init(|app, _, _| {
      if let Some(window) = app.get_webview_window("main") {
        if let Err(error) = window.unminimize() {
          log::warn!("Could not unminimize the existing window: {error}");
        }
        if let Err(error) = window.show() {
          log::warn!("Could not show the existing window: {error}");
        }
        if let Err(error) = window.set_focus() {
          log::warn!("Could not focus the existing window: {error}");
        }
      } else {
        log::warn!("Second launch received before the main window was available");
      }
    }))
    .plugin(tauri_plugin_shell::init())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_clipboard_manager::init())
    .plugin(tauri_plugin_fs::init())
    .manage(import_source::StagedSources::default())
    .on_menu_event(|app, event| {
      match event.id().as_ref() {
        "protected-quit" => {
          if let Some(window) = app.get_webview_window("main") {
            if let Err(error) = window.close() {
              log::error!("could not request window close during application quit: {error}");
            }
          } else {
            app.exit(0);
          }
        }
        action @ ("project-new" | "project-open" | "project-save" | "project-save-as" | "project-welcome" | "project-information") => {
          if let Err(error) = app.emit_to("main", "project-menu-action", action) {
            log::error!("could not deliver project menu action: {error}");
          }
        }
        action if action == "recent-clear" || action.starts_with("recent-open-") => {
          if let Err(error) = app.emit_to("main", "project-menu-action", action) {
            log::error!("could not deliver recent project menu action: {error}");
          }
        }
        _ => {}
      }
    })
    .invoke_handler(tauri::generate_handler![
      project_persistence::read_project_file,
      project_persistence::write_project_file,
      recent_projects::initialize_recent_projects,
      recent_projects::record_recent_project,
      recent_projects::select_recent_project,
      recent_projects::remove_recent_project,
      recent_projects::clear_recent_projects,
      recovery_storage::list_recoveries,
      recovery_storage::read_recovery,
      recovery_storage::write_recovery,
      recovery_storage::delete_recovery,
      import_source::read_import_source,
      import_source::stage_import_source,
      import_source::release_import_source
    ])
    .setup(|app| {
      use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};

      app.manage(recovery_storage::RecoveryStorage::new(app));
      let menu = Menu::default(app.handle())?;
      #[cfg(target_os = "macos")]
      {
        let items = menu.items()?;
        let app_menu = items.first().and_then(|item| item.as_submenu())
          .ok_or("default macOS application menu is missing")?;
        let quit_position = app_menu.items()?.len().checked_sub(1)
          .ok_or("default macOS Quit menu item is missing")?;
        app_menu.remove_at(quit_position)?;
        app_menu.append(&MenuItem::with_id(
          app, "protected-quit", format!("Quit {}", app.package_info().name),
          true, Some("CmdOrCtrl+Q"),
        )?)?;
      }
      for (position, item) in menu.items()?.iter().enumerate() {
        if let Some(submenu) = item.as_submenu() {
          if submenu.text()? == "File" {
            menu.remove_at(position)?;
            break;
          }
        }
      }
      let recent_menu = Submenu::new(app, "Open Recent", false)?;
      app.manage(recent_projects::RecentProjects::new(app, recent_menu.clone()));
      let file_menu = Submenu::with_items(app, "File", true, &[
        &MenuItem::with_id(app, "project-new", "New Project", true, Some("CmdOrCtrl+N"))?,
        &MenuItem::with_id(app, "project-open", "Open Project...", true, Some("CmdOrCtrl+O"))?,
        &recent_menu,
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "project-save", "Save", true, Some("CmdOrCtrl+S"))?,
        &MenuItem::with_id(app, "project-save-as", "Save As...", true, Some("CmdOrCtrl+Shift+S"))?,
        &MenuItem::with_id(app, "project-information", "Project Information...", true, None::<&str>)?,
        &PredefinedMenuItem::separator(app)?,
        &MenuItem::with_id(app, "project-welcome", "Welcome Screen", true, None::<&str>)?,
        &PredefinedMenuItem::close_window(app, None)?,
        #[cfg(not(target_os = "macos"))]
        &MenuItem::with_id(app, "protected-quit", "Quit", true, None::<&str>)?,
      ])?;
      menu.insert(&file_menu, if cfg!(target_os = "macos") { 1 } else { 0 })?;
      app.set_menu(menu)?;
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .build(tauri::generate_context!())
    .expect("error while building tauri application");
  app.run(|handle, event| {
    if let tauri::RunEvent::ExitRequested { api, .. } = event {
      if let Some(window) = handle.get_webview_window("main") {
        api.prevent_exit();
        if let Err(error) = window.close() {
          log::error!("could not request window close during application exit: {error}");
        }
      }
    }
  });
}
