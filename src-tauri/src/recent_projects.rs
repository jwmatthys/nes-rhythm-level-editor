use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Mutex, atomic::{AtomicBool, Ordering}},
};

use serde::{Deserialize, Serialize};
use tauri::{
    Manager, Runtime, State, Webview,
    menu::{MenuItem, PredefinedMenuItem, Submenu},
};
use tauri_plugin_fs::FsExt;

use crate::project_persistence::{
    ErrorCode, PersistenceError, authorize, validate_path, write_atomic,
};

const LIMIT: usize = 10;
const MAX_BYTES: u64 = 128 * 1024;
type Result<T> = std::result::Result<T, PersistenceError>;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Registry {
    version: u8,
    paths: Vec<String>,
}

pub(crate) struct RecentProjects<R: Runtime> {
    file: std::result::Result<PathBuf, String>,
    menu: Submenu<R>,
    gate: Mutex<()>,
    playback_locked: AtomicBool,
}

impl<R: Runtime> RecentProjects<R> {
    pub(crate) fn new(app: &tauri::App<R>, menu: Submenu<R>) -> Self {
        Self {
            file: app
                .path()
                .app_data_dir()
                .map(|dir| dir.join("recent-projects.json"))
                .map_err(|e| e.to_string()),
            menu,
            gate: Mutex::new(()),
            playback_locked: AtomicBool::new(false),
        }
    }

    pub(crate) fn set_playback_locked(&self, locked: bool) -> std::result::Result<(), String> {
        let _guard = self.gate.lock().map_err(|error| error.to_string())?;
        self.playback_locked.store(locked, Ordering::SeqCst);
        self.menu.set_enabled(!locked && !self.menu.items().map_err(|error| error.to_string())?.is_empty())
            .map_err(|error| error.to_string())
    }

    fn file(&self) -> Result<&Path> {
        self.file.as_deref().map_err(|e| {
            PersistenceError::new(
                ErrorCode::IoError,
                format!("Recent project storage unavailable: {e}"),
            )
        })
    }

    fn load(&self) -> Result<Vec<String>> {
        load(self.file()?)
    }

    fn store(&self, paths: &[String]) -> Result<()> {
        store(self.file()?, paths)
    }

    fn sync_menu(&self, app: &tauri::AppHandle<R>, paths: &[String]) -> Result<()> {
        let update = || -> tauri::Result<()> {
            while !self.menu.items()?.is_empty() {
                self.menu.remove_at(0)?;
            }
            for (index, path) in paths.iter().enumerate() {
                let path = Path::new(path);
                let name = path.file_name().unwrap_or_default().to_string_lossy();
                let parent = path
                    .parent()
                    .unwrap_or_else(|| Path::new(""))
                    .to_string_lossy();
                self.menu.append(&MenuItem::with_id(
                    app,
                    format!("recent-open-{index}"),
                    format!("{name} — {parent}"),
                    true,
                    None::<&str>,
                )?)?;
            }
            if !paths.is_empty() {
                self.menu.append(&PredefinedMenuItem::separator(app)?)?;
                self.menu.append(&MenuItem::with_id(
                    app,
                    "recent-clear",
                    "Clear Recent Projects",
                    true,
                    None::<&str>,
                )?)?;
            }
            self.menu.set_enabled(!paths.is_empty() && !self.playback_locked.load(Ordering::SeqCst))?;
            Ok(())
        };
        update().map_err(|error| {
            PersistenceError::new(
                ErrorCode::IoError,
                format!("Cannot update Recent Projects menu: {error}"),
            )
        })
    }
}

fn load(file: &Path) -> Result<Vec<String>> {
    let metadata = match fs::symlink_metadata(file) {
        Ok(metadata) if metadata.file_type().is_file() => metadata,
        Ok(_) => {
            return Err(PersistenceError::new(
                ErrorCode::InvalidRequest,
                "Recent project registry is not a regular file.",
            ));
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => {
            return Err(PersistenceError::io(
                "Cannot inspect recent projects",
                error,
            ));
        }
    };
    if metadata.len() > MAX_BYTES {
        return Err(PersistenceError::new(
            ErrorCode::TooLarge,
            "Recent project registry is too large.",
        ));
    }
    let mut bytes = Vec::new();
    File::open(file)
        .and_then(|file| file.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|error| PersistenceError::io("Cannot read recent projects", error))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(PersistenceError::new(
            ErrorCode::TooLarge,
            "Recent project registry is too large.",
        ));
    }
    let registry: Registry = serde_json::from_slice(&bytes).map_err(|error| {
        PersistenceError::new(
            ErrorCode::InvalidRequest,
            format!("Invalid recent project registry: {error}"),
        )
    })?;
    if registry.version != 1 || registry.paths.len() > LIMIT {
        return Err(PersistenceError::new(
            ErrorCode::InvalidRequest,
            "Unsupported or invalid recent project registry.",
        ));
    }
    for path in &registry.paths {
        validate_path(Path::new(path))?;
    }
    Ok(registry.paths)
}

fn store(file: &Path, paths: &[String]) -> Result<()> {
    let parent = file.parent().ok_or_else(|| {
        PersistenceError::new(ErrorCode::InvalidPath, "Invalid recent project directory.")
    })?;
    fs::create_dir_all(parent)
        .map_err(|error| PersistenceError::io("Cannot create recent project directory", error))?;
    let data = serde_json::to_vec(&Registry {
        version: 1,
        paths: paths.to_vec(),
    })
    .map_err(|error| {
        PersistenceError::new(
            ErrorCode::InvalidRequest,
            format!("Cannot encode recent projects: {error}"),
        )
    })?;
    if data.len() as u64 > MAX_BYTES {
        return Err(PersistenceError::new(
            ErrorCode::TooLarge,
            "Recent project registry is too large.",
        ));
    }
    write_atomic(file, |output| output.write_all(&data))
}

fn key(path: &str) -> String {
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.to_owned()
    }
}

fn record(paths: &mut Vec<String>, path: String) {
    let identity = key(&path);
    paths.retain(|entry| key(entry) != identity);
    paths.insert(0, path);
    paths.truncate(LIMIT);
}

#[tauri::command]
pub(crate) fn initialize_recent_projects<R: Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, RecentProjects<R>>,
) -> Result<()> {
    let _guard = state
        .gate
        .lock()
        .map_err(|_| PersistenceError::new(ErrorCode::IoError, "Recent project lock failed."))?;
    state.sync_menu(&app, &state.load()?)
}

#[tauri::command]
pub(crate) fn record_recent_project<R: Runtime>(
    app: tauri::AppHandle<R>,
    webview: Webview<R>,
    state: State<'_, RecentProjects<R>>,
    path: String,
) -> Result<()> {
    authorize(&webview, Path::new(&path))?;
    let canonical = fs::canonicalize(&path)
        .map_err(|error| PersistenceError::io("Cannot resolve recent project", error))?;
    validate_path(&canonical)?;
    let canonical = canonical
        .to_str()
        .ok_or_else(|| {
            PersistenceError::new(ErrorCode::InvalidPath, "Recent project path is not UTF-8.")
        })?
        .to_owned();
    let _guard = state
        .gate
        .lock()
        .map_err(|_| PersistenceError::new(ErrorCode::IoError, "Recent project lock failed."))?;
    let mut paths = state.load()?;
    record(&mut paths, canonical);
    state.store(&paths)?;
    state.sync_menu(&app, &paths)
}

#[tauri::command]
pub(crate) fn select_recent_project<R: Runtime>(
    webview: Webview<R>,
    state: State<'_, RecentProjects<R>>,
    index: usize,
) -> Result<String> {
    let _guard = state
        .gate
        .lock()
        .map_err(|_| PersistenceError::new(ErrorCode::IoError, "Recent project lock failed."))?;
    let path = state.load()?.get(index).cloned().ok_or_else(|| {
        PersistenceError::new(
            ErrorCode::NotFound,
            "Recent project no longer exists in the list.",
        )
    })?;
    webview.fs_scope().allow_file(&path).map_err(|error| {
        PersistenceError::new(
            ErrorCode::PermissionDenied,
            format!("Cannot authorize recent project: {error}"),
        )
    })?;
    Ok(path)
}

#[tauri::command]
pub(crate) fn remove_recent_project<R: Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, RecentProjects<R>>,
    path: String,
) -> Result<()> {
    let _guard = state
        .gate
        .lock()
        .map_err(|_| PersistenceError::new(ErrorCode::IoError, "Recent project lock failed."))?;
    let mut paths = state.load()?;
    paths.retain(|entry| entry != &path);
    state.store(&paths)?;
    state.sync_menu(&app, &paths)
}

#[tauri::command]
pub(crate) fn clear_recent_projects<R: Runtime>(
    app: tauri::AppHandle<R>,
    state: State<'_, RecentProjects<R>>,
) -> Result<()> {
    let _guard = state
        .gate
        .lock()
        .map_err(|_| PersistenceError::new(ErrorCode::IoError, "Recent project lock failed."))?;
    state.store(&[])?;
    state.sync_menu(&app, &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_persists_order_deduplicates_and_limits_entries() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("recent-projects.json");
        let mut paths = load(&file).unwrap();
        for index in 0..12 {
            record(
                &mut paths,
                dir.path()
                    .join(format!("{index}.pwnme"))
                    .to_str()
                    .unwrap()
                    .into(),
            );
        }
        let again = paths[5].clone();
        record(&mut paths, again.clone());
        store(&file, &paths).unwrap();
        let restored = load(&file).unwrap();
        assert_eq!(restored.len(), 10);
        assert_eq!(restored[0], again);
        assert_eq!(restored.iter().filter(|path| **path == again).count(), 1);
        store(&file, &[]).unwrap();
        assert!(load(&file).unwrap().is_empty());
    }

    #[test]
    fn corrupt_registry_and_failed_write_are_reported_without_replacing_data() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("recent-projects.json");
        fs::write(&file, b"broken").unwrap();
        assert!(load(&file).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"broken");
        let blocked = dir.path().join("not-a-directory");
        fs::write(&blocked, b"keep").unwrap();
        assert!(store(&blocked.join("recent-projects.json"), &[]).is_err());
        assert_eq!(fs::read(blocked).unwrap(), b"keep");
    }
}
