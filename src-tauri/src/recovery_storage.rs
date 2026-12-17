use std::{
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

use serde::{Deserialize, Serialize};
use tauri::{
    Manager, Runtime, State,
    ipc::{InvokeBody, Request, Response},
};

use crate::project_persistence::{ErrorCode, PersistenceError, write_atomic};

const MAX_PROJECT_BYTES: usize = 100 * 1024 * 1024 + 32 * 1024 * 1024 + 8192;
const MAX_METADATA_BYTES: usize = 32768;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Metadata {
    project_id: String,
    snapshot_id: String,
    revision: u64,
    created_at: String,
    original_path: Option<String>,
    title: String,
}

fn valid_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            14 => byte == b'4',
            19 => matches!(byte, b'8' | b'9' | b'a' | b'b'),
            _ => byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte),
        })
}

fn invalid(message: &str) -> PersistenceError {
    PersistenceError::new(ErrorCode::InvalidRequest, message)
}

struct Inner {
    root: PathBuf,
    directory: PathBuf,
    ownership: Mutex<Option<File>>,
    root_error: Option<String>,
    gate: Mutex<()>,
}

pub(crate) struct RecoveryStorage(Arc<Inner>);

impl RecoveryStorage {
    pub(crate) fn new<R: Runtime>(app: &tauri::App<R>) -> Self {
        let (root, root_error) = match app.path().app_data_dir() {
            Ok(path) => (path, None),
            Err(error) => (PathBuf::new(), Some(error.to_string())),
        };
        Self(Arc::new(Inner {
            directory: root.join("recovery"),
            root,
            ownership: Mutex::new(None),
            root_error,
            gate: Mutex::new(()),
        }))
    }
}

fn initialize(root: &Path) -> io::Result<(PathBuf, File)> {
    fs::create_dir_all(root)?;
    let lock_path = root.join("recovery-owner.lock");
    if let Ok(metadata) = fs::symlink_metadata(&lock_path) {
        if !metadata.file_type().is_file() {
            return Err(io::Error::other(
                "Recovery ownership path is not a regular file",
            ));
        }
    }
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(lock_path)?;
    lock.try_lock().map_err(|error| {
        io::Error::other(format!(
            "Recovery storage is already in use or unavailable: {error}"
        ))
    })?;
    let directory = root.join("recovery");
    match fs::symlink_metadata(&directory) {
        Ok(metadata) if metadata.file_type().is_dir() => {}
        Ok(_) => return Err(io::Error::other("Recovery directory is not a directory")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => fs::create_dir(&directory)?,
        Err(error) => return Err(error),
    }
    Ok((directory, lock))
}

impl Inner {
    fn check(&self) -> Result<(), PersistenceError> {
        if let Some(error) = &self.root_error {
            return Err(PersistenceError::new(
                ErrorCode::IoError,
                format!("Recovery storage unavailable: {error}"),
            ));
        }
        let mut ownership = self
            .ownership
            .lock()
            .map_err(|_| invalid("Recovery ownership lock failed."))?;
        if ownership.is_none() {
            let (_, lock) = initialize(&self.root)
                .map_err(|error| PersistenceError::io("Recovery storage unavailable", error))?;
            *ownership = Some(lock);
        }
        Ok(())
    }

    fn path(&self, id: &str) -> Result<PathBuf, PersistenceError> {
        if !valid_id(id) {
            return Err(invalid("Invalid recovery project identifier."));
        }
        Ok(self.directory.join(format!("{id}.recovery")))
    }

    fn list(&self) -> Result<Vec<String>, PersistenceError> {
        self.check()?;
        let mut ids = BTreeSet::new();
        for entry in fs::read_dir(&self.directory)
            .map_err(|error| PersistenceError::io("Cannot list recovery files", error))?
        {
            let entry = entry
                .map_err(|error| PersistenceError::io("Cannot inspect recovery file", error))?;
            if let Some(name) = entry.file_name().to_str() {
                if let Some(id) = name.strip_suffix(".recovery") {
                    if valid_id(id) {
                        ids.insert(id.to_owned());
                    }
                }
                if let Some(rest) = name.strip_prefix(".recovery-backup-") {
                    if let Some(id) = rest.get(..36) {
                        if valid_id(id) && rest.get(36..37) == Some("-") && rest.ends_with(".tmp") {
                            ids.insert(id.to_owned());
                        }
                    }
                }
            }
        }
        Ok(ids.into_iter().collect())
    }

    fn backups(&self, id: &str) -> Result<Vec<PathBuf>, PersistenceError> {
        let prefix = format!(".recovery-backup-{id}-");
        let mut paths = Vec::new();
        for entry in fs::read_dir(&self.directory)
            .map_err(|error| PersistenceError::io("Cannot list recovery backups", error))?
        {
            let entry = entry
                .map_err(|error| PersistenceError::io("Cannot inspect recovery backup", error))?;
            if entry
                .file_name()
                .to_str()
                .is_some_and(|name| name.starts_with(&prefix) && name.ends_with(".tmp"))
            {
                let metadata = fs::symlink_metadata(entry.path()).map_err(|error| {
                    PersistenceError::io("Cannot inspect recovery backup", error)
                })?;
                if !metadata.file_type().is_file() {
                    return Err(invalid("Recovery backup is not a regular file."));
                }
                paths.push(entry.path());
            }
        }
        Ok(paths)
    }

    fn read(&self, id: &str) -> Result<Vec<u8>, PersistenceError> {
        self.check()?;
        let mut path = self.path(id)?;
        let metadata = match fs::symlink_metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let backups = self.backups(id)?;
                if backups.len() != 1 {
                    return Err(PersistenceError::io(
                        "Cannot locate an unambiguous recovery",
                        error,
                    ));
                }
                path = backups[0].clone();
                fs::symlink_metadata(&path).map_err(|error| {
                    PersistenceError::io("Cannot inspect recovery backup", error)
                })?
            }
            Err(error) => return Err(PersistenceError::io("Cannot inspect recovery", error)),
        };
        if !metadata.file_type().is_file() {
            return Err(invalid("Recovery path is not a regular file."));
        }
        let limit = MAX_PROJECT_BYTES + MAX_METADATA_BYTES + 4;
        if metadata.len() > limit as u64 {
            return Err(invalid("Recovery file is too large."));
        }
        let mut bytes = Vec::new();
        File::open(path)
            .map_err(|error| PersistenceError::io("Cannot open recovery", error))?
            .take(limit as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|error| PersistenceError::io("Cannot read recovery", error))?;
        if bytes.len() > limit {
            return Err(invalid("Recovery file is too large."));
        }
        Ok(bytes)
    }

    fn write(
        &self,
        metadata: Metadata,
        expected: Option<&str>,
        project: &[u8],
    ) -> Result<(), PersistenceError> {
        self.check()?;
        if !valid_id(&metadata.project_id)
            || !valid_id(&metadata.snapshot_id)
            || expected.is_some_and(|id| !valid_id(id))
            || project.is_empty()
            || project.len() > MAX_PROJECT_BYTES
        {
            return Err(invalid("Invalid recovery data."));
        }
        let path = self.path(&metadata.project_id)?;
        match self.read(&metadata.project_id) {
            Ok(bytes) => {
                let existing = parse_metadata(&bytes)?;
                if existing.project_id != metadata.project_id
                    || Some(existing.snapshot_id.as_str()) != expected
                {
                    return Err(invalid("The recovery snapshot changed before replacement."));
                }
            }
            Err(error) => match fs::symlink_metadata(&path) {
                Err(missing)
                    if missing.kind() == io::ErrorKind::NotFound
                        && expected.is_none()
                        && self.backups(&metadata.project_id)?.is_empty() => {}
                _ => return Err(error),
            },
        }
        let encoded = serde_json::to_vec(&metadata)
            .map_err(|error| invalid(&format!("Invalid recovery metadata: {error}")))?;
        if encoded.len() > MAX_METADATA_BYTES {
            return Err(invalid("Recovery metadata is too large."));
        }
        write_with_backup(&path, &metadata.project_id, &metadata.snapshot_id, |file| {
            file.write_all(&(encoded.len() as u32).to_le_bytes())?;
            file.write_all(&encoded)?;
            file.write_all(project)
        })?;
        for backup in self.backups(&metadata.project_id)? {
            fs::remove_file(backup).map_err(|error| {
                PersistenceError::io("Recovery was written but backup cleanup failed", error)
            })?;
        }
        Ok(())
    }

    fn delete(&self, id: &str, expected: Option<&str>) -> Result<(), PersistenceError> {
        self.check()?;
        let path = self.path(id)?;
        if let Some(snapshot_id) = expected {
            if !valid_id(snapshot_id) || parse_metadata(&self.read(id)?)?.snapshot_id != snapshot_id
            {
                return Err(invalid("The recovery snapshot changed before deletion."));
            }
        }
        let primary = match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.file_type().is_file() => true,
            Ok(_) => return Err(invalid("Recovery path is not a regular file.")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => false,
            Err(error) => return Err(PersistenceError::io("Cannot inspect recovery", error)),
        };
        let backups = self.backups(id)?;
        if !primary && backups.is_empty() {
            return Err(PersistenceError::new(
                ErrorCode::NotFound,
                "Recovery file not found.",
            ));
        }
        for backup in backups {
            fs::remove_file(backup)
                .map_err(|error| PersistenceError::io("Cannot delete recovery backup", error))?;
        }
        if primary {
            fs::remove_file(path)
                .map_err(|error| PersistenceError::io("Cannot delete recovery", error))?;
        }
        Ok(())
    }
}

fn write_with_backup(
    path: &Path,
    project_id: &str,
    snapshot_id: &str,
    write: impl FnOnce(&mut File) -> io::Result<()>,
) -> Result<(), PersistenceError> {
    replace_with_backup(path, project_id, snapshot_id, || write_atomic(path, write))
}

fn replace_with_backup(
    path: &Path,
    project_id: &str,
    snapshot_id: &str,
    replace: impl FnOnce() -> Result<(), PersistenceError>,
) -> Result<(), PersistenceError> {
    let parent = path
        .parent()
        .ok_or_else(|| invalid("Recovery directory is invalid."))?;
    let backup = parent.join(format!(".recovery-backup-{project_id}-{snapshot_id}.tmp"));
    let has_previous = match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_file() => true,
        Ok(_) => return Err(invalid("Recovery path is not a regular file.")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => return Err(PersistenceError::io("Cannot inspect recovery", error)),
    };
    if has_previous {
        fs::hard_link(path, &backup)
            .map_err(|error| PersistenceError::io("Cannot preserve previous recovery", error))?;
        #[cfg(unix)]
        if let Err(error) = File::open(parent).and_then(|directory| directory.sync_all()) {
            if let Err(cleanup) = fs::remove_file(&backup) {
                return Err(PersistenceError::new(
                    ErrorCode::IoError,
                    format!(
                        "Cannot synchronize recovery backup: {error}; backup cleanup failed: {cleanup}"
                    ),
                ));
            }
            return Err(PersistenceError::io(
                "Cannot synchronize recovery backup",
                error,
            ));
        }
    }

    match replace() {
        Ok(()) => {
            if has_previous {
                fs::remove_file(&backup).map_err(|error| {
                    PersistenceError::io("Recovery was written but backup cleanup failed", error)
                })?;
            }
            Ok(())
        }
        Err(mut error) => {
            if has_previous {
                let backup_path =
                    tempfile::TempPath::try_from_path(&backup).map_err(|path_error| {
                        PersistenceError::new(
                            ErrorCode::DurabilityUncertain,
                            format!(
                                "{}; previous recovery backup could not be opened: {path_error}",
                                error.message
                            ),
                        )
                    })?;
                match backup_path.persist(path) {
                    Ok(()) => {
                        if backup.exists() {
                            if let Err(cleanup) = fs::remove_file(&backup) {
                                error
                                    .message
                                    .push_str(&format!("; backup cleanup failed: {cleanup}"));
                            }
                        }
                        #[cfg(unix)]
                        if let Err(sync) =
                            File::open(parent).and_then(|directory| directory.sync_all())
                        {
                            error.code = ErrorCode::DurabilityUncertain;
                            error.message.push_str(&format!(
                                "; restored recovery durability is uncertain: {sync}"
                            ));
                        }
                    }
                    Err(failure) => {
                        let mut saved_backup = failure.path;
                        saved_backup.disable_cleanup(true);
                        let keep = saved_backup.keep();
                        return Err(PersistenceError::new(
                            ErrorCode::DurabilityUncertain,
                            format!(
                                "{}; previous recovery backup could not be restored: {}; backup retention: {:?}",
                                error.message, failure.error, keep
                            ),
                        ));
                    }
                }
            }
            Err(error)
        }
    }
}

fn parse_metadata(bytes: &[u8]) -> Result<Metadata, PersistenceError> {
    if bytes.len() < 4 {
        return Err(invalid("Recovery metadata is truncated."));
    }
    let length = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    if length > MAX_METADATA_BYTES || bytes.len() <= 4 + length {
        return Err(invalid("Recovery metadata is malformed."));
    }
    serde_json::from_slice(&bytes[4..4 + length])
        .map_err(|_| invalid("Recovery metadata is malformed."))
}

#[tauri::command]
pub(crate) async fn list_recoveries(
    storage: State<'_, RecoveryStorage>,
) -> Result<Vec<String>, PersistenceError> {
    let inner = storage.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = inner
            .gate
            .lock()
            .map_err(|_| invalid("Recovery storage lock failed."))?;
        inner.list()
    })
    .await
    .map_err(|error| invalid(&format!("Recovery task failed: {error}")))?
}

#[tauri::command]
pub(crate) async fn read_recovery(
    storage: State<'_, RecoveryStorage>,
    id: String,
) -> Result<Response, PersistenceError> {
    let inner = storage.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = inner
            .gate
            .lock()
            .map_err(|_| invalid("Recovery storage lock failed."))?;
        inner.read(&id).map(Response::new)
    })
    .await
    .map_err(|error| invalid(&format!("Recovery task failed: {error}")))?
}

#[tauri::command]
pub(crate) async fn write_recovery(
    storage: State<'_, RecoveryStorage>,
    request: Request<'_>,
) -> Result<(), PersistenceError> {
    let header = request
        .headers()
        .get("recovery-metadata")
        .ok_or_else(|| invalid("Recovery metadata is missing."))?;
    let decoded = percent_encoding::percent_decode(header.as_bytes())
        .decode_utf8()
        .map_err(|_| invalid("Recovery metadata is invalid."))?;
    if decoded.len() > MAX_METADATA_BYTES {
        return Err(invalid("Recovery metadata is too large."));
    }
    let metadata: Metadata =
        serde_json::from_str(&decoded).map_err(|_| invalid("Recovery metadata is invalid."))?;
    let expected = request
        .headers()
        .get("recovery-expected")
        .map(|value| value.to_str().map(str::to_owned))
        .transpose()
        .map_err(|_| invalid("Recovery expectation is invalid."))?;
    let project = match request.body() {
        InvokeBody::Raw(bytes) if !bytes.is_empty() && bytes.len() <= MAX_PROJECT_BYTES => {
            bytes.clone()
        }
        _ => return Err(invalid("Recovery project must be valid binary data.")),
    };
    let inner = storage.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = inner
            .gate
            .lock()
            .map_err(|_| invalid("Recovery storage lock failed."))?;
        inner.write(metadata, expected.as_deref(), &project)
    })
    .await
    .map_err(|error| invalid(&format!("Recovery task failed: {error}")))?
}

#[tauri::command]
pub(crate) async fn delete_recovery(
    storage: State<'_, RecoveryStorage>,
    id: String,
    expected: Option<String>,
) -> Result<(), PersistenceError> {
    let inner = storage.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = inner
            .gate
            .lock()
            .map_err(|_| invalid("Recovery storage lock failed."))?;
        inner.delete(&id, expected.as_deref())
    })
    .await
    .map_err(|error| invalid(&format!("Recovery task failed: {error}")))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::{
        WebviewUrl, WebviewWindowBuilder,
        ipc::{CallbackFn, InvokeResponseBody},
        test::{INVOKE_KEY, get_ipc_response, mock_builder, mock_context, noop_assets},
        webview::InvokeRequest,
    };

    fn metadata(project_id: &str, snapshot_id: &str) -> Metadata {
        Metadata {
            project_id: project_id.into(),
            snapshot_id: snapshot_id.into(),
            revision: 1,
            created_at: "2026-01-01T00:00:00Z".into(),
            original_path: None,
            title: "Test".into(),
        }
    }

    #[test]
    fn ownership_is_exclusive() {
        let root = tempfile::tempdir().unwrap();
        let (_, lock) = initialize(root.path()).unwrap();
        assert!(initialize(root.path()).is_err());
        drop(lock);
        assert!(initialize(root.path()).is_ok());
    }

    #[test]
    fn snapshots_are_isolated_and_replacement_is_conditional() {
        let root = tempfile::tempdir().unwrap();
        let (directory, lock) = initialize(root.path()).unwrap();
        let store = Inner {
            root: root.path().into(),
            directory,
            ownership: Mutex::new(Some(lock)),
            root_error: None,
            gate: Mutex::new(()),
        };
        let first = "11111111-1111-4111-8111-111111111111";
        let second = "22222222-2222-4222-8222-222222222222";
        let a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        store.write(metadata(first, a), None, b"one").unwrap();
        store.write(metadata(second, a), None, b"other").unwrap();
        let old = store.read(first).unwrap();
        assert!(store.write(metadata(first, b), None, b"new").is_err());
        assert_eq!(store.read(first).unwrap(), old);
        store.write(metadata(first, b), Some(a), b"new").unwrap();
        assert_eq!(
            parse_metadata(&store.read(first).unwrap())
                .unwrap()
                .snapshot_id,
            b
        );
        assert!(store.delete(first, Some(a)).is_err());
        store.delete(first, Some(b)).unwrap();
        assert_eq!(store.list().unwrap(), vec![second]);
        assert_eq!(
            parse_metadata(&store.read(second).unwrap())
                .unwrap()
                .snapshot_id,
            a
        );
    }

    #[test]
    fn recovery_has_no_fifty_project_limit() {
        let root = tempfile::tempdir().unwrap();
        let (directory, lock) = initialize(root.path()).unwrap();
        let store = Inner {
            root: root.path().into(),
            directory,
            ownership: Mutex::new(Some(lock)),
            root_error: None,
            gate: Mutex::new(()),
        };
        let snapshot = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        for index in 0..51 {
            let id = format!("{index:08x}-1111-4111-8111-111111111111");
            store
                .write(metadata(&id, snapshot), None, b"project")
                .unwrap();
        }
        assert_eq!(store.list().unwrap().len(), 51);
    }

    #[test]
    fn temporary_files_and_invalid_paths_are_not_candidates() {
        let root = tempfile::tempdir().unwrap();
        let (directory, lock) = initialize(root.path()).unwrap();
        fs::write(directory.join(".pwnme-partial"), b"incomplete").unwrap();
        let store = Inner {
            root: root.path().into(),
            directory,
            ownership: Mutex::new(Some(lock)),
            root_error: None,
            gate: Mutex::new(()),
        };
        assert!(store.list().unwrap().is_empty());
        assert!(store.read("../other").is_err());
        assert!(parse_metadata(b"bad").is_err());
    }

    #[test]
    fn failed_write_keeps_previous_recovery() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("project.recovery");
        fs::write(&path, b"previous").unwrap();
        let result = write_with_backup(
            &path,
            "11111111-1111-4111-8111-111111111111",
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            |file| {
                file.write_all(b"partial")?;
                Err(io::Error::other("simulated failure"))
            },
        );
        assert!(result.is_err());
        assert_eq!(fs::read(path).unwrap(), b"previous");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn uncertain_post_replacement_failure_restores_previous_recovery() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("project.recovery");
        fs::write(&path, b"previous").unwrap();
        let result = replace_with_backup(
            &path,
            "11111111-1111-4111-8111-111111111111",
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            || {
                write_atomic(&path, |file| file.write_all(b"new"))?;
                Err(PersistenceError::new(
                    ErrorCode::DurabilityUncertain,
                    "simulated sync failure",
                ))
            },
        );
        assert!(result.is_err());
        assert_eq!(fs::read(path).unwrap(), b"previous");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn interrupted_replacement_backup_is_recoverable() {
        let root = tempfile::tempdir().unwrap();
        let (directory, lock) = initialize(root.path()).unwrap();
        let store = Inner {
            root: root.path().into(),
            directory: directory.clone(),
            ownership: Mutex::new(Some(lock)),
            root_error: None,
            gate: Mutex::new(()),
        };
        let id = "11111111-1111-4111-8111-111111111111";
        let snapshot = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        store
            .write(metadata(id, snapshot), None, b"project")
            .unwrap();
        let primary = store.path(id).unwrap();
        let backup = directory.join(format!(".recovery-backup-{id}-{snapshot}.tmp"));
        fs::rename(primary, backup).unwrap();
        assert_eq!(store.list().unwrap(), vec![id]);
        assert_eq!(
            parse_metadata(&store.read(id).unwrap())
                .unwrap()
                .snapshot_id,
            snapshot
        );
        store.delete(id, Some(snapshot)).unwrap();
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn ipc_transfers_recovery_and_enforces_conditional_deletion() {
        let root = tempfile::tempdir().unwrap();
        let (directory, lock) = initialize(root.path()).unwrap();
        let store = RecoveryStorage(Arc::new(Inner {
            root: root.path().into(),
            directory,
            ownership: Mutex::new(Some(lock)),
            root_error: None,
            gate: Mutex::new(()),
        }));
        let app = mock_builder()
            .manage(store)
            .invoke_handler(tauri::generate_handler![
                list_recoveries,
                read_recovery,
                write_recovery,
                delete_recovery
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
            .build()
            .unwrap();
        let id = "11111111-1111-4111-8111-111111111111";
        let snapshot = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let make_request =
            |command: &str, body: InvokeBody, headers: tauri::http::HeaderMap| InvokeRequest {
                cmd: command.into(),
                callback: CallbackFn(0),
                error: CallbackFn(1),
                url: if cfg!(windows) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body,
                headers,
                invoke_key: INVOKE_KEY.into(),
            };
        let encoded = serde_json::to_string(&metadata(id, snapshot)).unwrap();
        let header =
            percent_encoding::utf8_percent_encode(&encoded, percent_encoding::NON_ALPHANUMERIC)
                .to_string();
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert("recovery-metadata", header.parse().unwrap());
        get_ipc_response(
            &window,
            make_request("write_recovery", b"project".to_vec().into(), headers),
        )
        .unwrap();
        let body = serde_json::json!({ "id": id });
        let response = get_ipc_response(
            &window,
            make_request("read_recovery", body.into(), Default::default()),
        )
        .unwrap();
        assert!(
            matches!(response, InvokeResponseBody::Raw(ref bytes) if parse_metadata(bytes).unwrap().snapshot_id == snapshot)
        );
        let body =
            serde_json::json!({ "id": id, "expected": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" });
        assert!(
            get_ipc_response(
                &window,
                make_request("delete_recovery", body.into(), Default::default())
            )
            .is_err()
        );
        let body = serde_json::json!({ "id": id, "expected": snapshot });
        get_ipc_response(
            &window,
            make_request("delete_recovery", body.into(), Default::default()),
        )
        .unwrap();
    }

    #[test]
    fn force_termination_child() {
        if std::env::var("PW_RECOVERY_ISOLATED_CHILD").as_deref() != Ok("yes") {
            return;
        }
        let Some(root) = std::env::var_os("PW_TEST_RECOVERY_ROOT") else {
            return;
        };
        let (directory, lock) = initialize(Path::new(&root)).unwrap();
        let store = Inner {
            root: root.into(),
            directory,
            ownership: Mutex::new(Some(lock)),
            root_error: None,
            gate: Mutex::new(()),
        };
        store
            .write(
                metadata(
                    "11111111-1111-4111-8111-111111111111",
                    "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                ),
                None,
                b"committed recovery",
            )
            .unwrap();
        println!("RECOVERY_TEST_READY");
        io::stdout().flush().unwrap();
        loop {
            std::thread::park();
        }
    }

    #[test]
    fn force_termination_retains_committed_recovery() {
        use std::{
            io::{BufRead, BufReader},
            process::{Command, Stdio},
            sync::mpsc,
            time::Duration,
        };
        let root = tempfile::tempdir().unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "recovery_storage::tests::force_termination_child",
                "--nocapture",
            ])
            .env("PW_TEST_RECOVERY_ROOT", root.path())
            .env("PW_RECOVERY_ISOLATED_CHILD", "yes")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let (sender, receiver) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if line.contains("RECOVERY_TEST_READY") {
                    let _ = sender.send(());
                    break;
                }
            }
        });
        let ready = receiver.recv_timeout(Duration::from_secs(10));
        let competing_owner_blocked = ready.is_ok() && initialize(root.path()).is_err();
        if child.try_wait().unwrap().is_none() {
            child.kill().unwrap();
        }
        child.wait().unwrap();
        ready.expect("isolated child did not commit recovery");
        assert!(competing_owner_blocked);
        let (directory, lock) = initialize(root.path()).unwrap();
        let store = Inner {
            root: root.path().into(),
            directory,
            ownership: Mutex::new(Some(lock)),
            root_error: None,
            gate: Mutex::new(()),
        };
        let bytes = store.read("11111111-1111-4111-8111-111111111111").unwrap();
        assert!(bytes.ends_with(b"committed recovery"));
    }
}
