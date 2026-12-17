use std::{
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use serde::Serialize;
use tauri::{
    Runtime, Webview,
    ipc::{InvokeBody, Request, Response},
};
use tauri_plugin_fs::FsExt;

const MAX_CONTAINER_BYTES: u64 = 100 * 1024 * 1024 + 32 * 1024 * 1024 + 4096 + 4096;

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ErrorCode {
    InvalidPath,
    SameFile,
    InvalidRequest,
    PermissionDenied,
    NotFound,
    TooLarge,
    StorageFull,
    IoError,
    DurabilityUncertain,
}

#[derive(Debug, Serialize)]
pub(crate) struct PersistenceError {
    pub(crate) code: ErrorCode,
    pub(crate) message: String,
}

impl PersistenceError {
    pub(crate) fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub(crate) fn io(operation: &str, error: io::Error) -> Self {
        let code = match error.kind() {
            io::ErrorKind::NotFound => ErrorCode::NotFound,
            io::ErrorKind::PermissionDenied => ErrorCode::PermissionDenied,
            io::ErrorKind::StorageFull => ErrorCode::StorageFull,
            _ => ErrorCode::IoError,
        };
        Self::new(code, format!("{operation}: {error}"))
    }
}

type Result<T> = std::result::Result<T, PersistenceError>;

pub(crate) fn validate_path(path: &Path) -> Result<()> {
    if !path.is_absolute()
        || !path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case("pwnme"))
        || path.file_name().is_none()
    {
        return Err(PersistenceError::new(
            ErrorCode::InvalidPath,
            "An absolute .pwnme file path is required.",
        ));
    }
    Ok(())
}

pub(crate) fn authorize<R: Runtime>(webview: &Webview<R>, path: &Path) -> Result<()> {
    validate_path(path)?;
    if !webview.fs_scope().is_allowed(path) {
        return Err(PersistenceError::new(
            ErrorCode::PermissionDenied,
            "The project path has not been authorized by a native file dialog.",
        ));
    }
    Ok(())
}

fn read_file(path: &Path) -> Result<Vec<u8>> {
    validate_path(path)?;
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| PersistenceError::io("Cannot inspect project", error))?;
    if !metadata.file_type().is_file() {
        return Err(PersistenceError::new(
            ErrorCode::InvalidPath,
            "The project path must be a regular file, not a symlink or directory.",
        ));
    }
    if metadata.len() > MAX_CONTAINER_BYTES {
        return Err(PersistenceError::new(
            ErrorCode::TooLarge,
            "Project file exceeds the size limit.",
        ));
    }
    let file =
        File::open(path).map_err(|error| PersistenceError::io("Cannot open project", error))?;
    let mut bytes = Vec::new();
    file.take(MAX_CONTAINER_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| PersistenceError::io("Cannot read project", error))?;
    if bytes.len() as u64 > MAX_CONTAINER_BYTES {
        return Err(PersistenceError::new(
            ErrorCode::TooLarge,
            "Project file exceeds the size limit.",
        ));
    }
    Ok(bytes)
}

fn cleanup_temp(temp: tempfile::NamedTempFile, mut error: PersistenceError) -> PersistenceError {
    if let Err(cleanup) = temp.close() {
        error.message.push_str(&format!(
            "; temporary project file could not be removed: {cleanup}"
        ));
    }
    error
}

fn write_atomic_with(path: &Path, write: impl FnOnce(&mut File) -> io::Result<()>) -> Result<()> {
    validate_path(path)?;
    write_atomic(path, write)
}

pub(crate) fn write_atomic(path: &Path, write: impl FnOnce(&mut File) -> io::Result<()>) -> Result<()> {
    let parent = path.parent().ok_or_else(|| {
        PersistenceError::new(
            ErrorCode::InvalidPath,
            "The project path has no parent directory.",
        )
    })?;
    let permissions = match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_file() => Some(metadata.permissions()),
        Ok(_) => {
            return Err(PersistenceError::new(
                ErrorCode::InvalidPath,
                "The project path must be a regular file, not a symlink or directory.",
            ));
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(PersistenceError::io("Cannot inspect project", error)),
    };

    #[cfg(unix)]
    let directory = File::open(parent)
        .map_err(|error| PersistenceError::io("Cannot open project directory", error))?;

    let mut temp = tempfile::Builder::new()
        .prefix(".pwnme-")
        .tempfile_in(parent)
        .map_err(|error| PersistenceError::io("Cannot create temporary project file", error))?;
    if let Err(error) = write(temp.as_file_mut()) {
        return Err(cleanup_temp(
            temp,
            PersistenceError::io("Cannot write project", error),
        ));
    }
    if let Some(permissions) = permissions {
        if let Err(error) = temp.as_file().set_permissions(permissions) {
            return Err(cleanup_temp(
                temp,
                PersistenceError::io("Cannot preserve project permissions", error),
            ));
        }
    }
    if let Err(error) = temp.as_file().sync_all() {
        return Err(cleanup_temp(
            temp,
            PersistenceError::io("Cannot synchronize project", error),
        ));
    }
    if let Err(error) = temp.persist(path) {
        return Err(cleanup_temp(
            error.file,
            PersistenceError::io("Cannot replace project", error.error),
        ));
    }

    #[cfg(unix)]
    directory.sync_all().map_err(|error| {
        PersistenceError::new(
            ErrorCode::DurabilityUncertain,
            format!(
                "The project was replaced, but its directory could not be synchronized: {error}"
            ),
        )
    })?;
    Ok(())
}

fn write_file(path: &Path, bytes: &[u8]) -> Result<()> {
    if bytes.is_empty() || bytes.len() as u64 > MAX_CONTAINER_BYTES {
        return Err(PersistenceError::new(
            ErrorCode::TooLarge,
            "Project data is empty or exceeds the size limit.",
        ));
    }
    write_atomic_with(path, |file| file.write_all(bytes))
}

fn write_copy(path: &Path, protected_path: &Path, bytes: &[u8]) -> Result<()> {
    let original = fs::canonicalize(protected_path)
        .map_err(|error| PersistenceError::io("Cannot inspect original project", error))?;
    match fs::canonicalize(path) {
        Ok(destination) if destination == original => {
            return Err(PersistenceError::new(
                ErrorCode::SameFile,
                "Choose a different file for the upgraded project.",
            ));
        }
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(PersistenceError::io("Cannot inspect project copy", error)),
    }
    write_file(path, bytes)
}

#[tauri::command]
pub(crate) async fn read_project_file<R: Runtime>(
    webview: Webview<R>,
    path: String,
) -> Result<Response> {
    let path = PathBuf::from(path);
    authorize(&webview, &path)?;
    tauri::async_runtime::spawn_blocking(move || read_file(&path).map(Response::new))
        .await
        .map_err(|error| {
            PersistenceError::new(
                ErrorCode::IoError,
                format!("Project read task failed: {error}"),
            )
        })?
}

#[tauri::command]
pub(crate) async fn write_project_file<R: Runtime>(
    webview: Webview<R>,
    request: Request<'_>,
) -> Result<()> {
    let encoded_path = request.headers().get("project-path").ok_or_else(|| {
        PersistenceError::new(ErrorCode::InvalidRequest, "Project path header is missing.")
    })?;
    let path = percent_encoding::percent_decode(encoded_path.as_bytes())
        .decode_utf8()
        .map_err(|_| {
            PersistenceError::new(ErrorCode::InvalidPath, "Project path is not valid UTF-8.")
        })?;
    let path = PathBuf::from(path.as_ref());
    authorize(&webview, &path)?;
    let protected_path = request
        .headers()
        .get("protected-project-path")
        .map(|encoded| {
            let decoded = percent_encoding::percent_decode(encoded.as_bytes())
                .decode_utf8()
                .map_err(|_| {
                    PersistenceError::new(
                        ErrorCode::InvalidPath,
                        "Original project path is not valid UTF-8.",
                    )
                })?;
            let original = PathBuf::from(decoded.as_ref());
            authorize(&webview, &original)?;
            Ok(original)
        })
        .transpose()?;
    let bytes = match request.body() {
        InvokeBody::Raw(bytes)
            if !bytes.is_empty() && bytes.len() as u64 <= MAX_CONTAINER_BYTES =>
        {
            bytes.clone()
        }
        InvokeBody::Raw(_) => {
            return Err(PersistenceError::new(
                ErrorCode::TooLarge,
                "Project data is empty or exceeds the size limit.",
            ));
        }
        InvokeBody::Json(_) => {
            return Err(PersistenceError::new(
                ErrorCode::InvalidRequest,
                "Project data must be binary.",
            ));
        }
    };
    tauri::async_runtime::spawn_blocking(move || match protected_path {
        Some(original) => write_copy(&path, &original, &bytes),
        None => write_file(&path, &bytes),
    })
    .await
    .map_err(|error| {
        PersistenceError::new(
            ErrorCode::DurabilityUncertain,
            format!("Project write task failed; replacement may have occurred: {error}"),
        )
    })?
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

    #[test]
    fn writes_reads_and_replaces_exact_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("score.pwnme");
        let first = b"first project\x00\xff";
        let second = b"replacement project\xff\x00";
        write_file(&path, first).unwrap();
        assert_eq!(read_file(&path).unwrap(), first);
        write_file(&path, second).unwrap();
        assert_eq!(read_file(&path).unwrap(), second);
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn legacy_copy_does_not_replace_original() {
        let directory = tempfile::tempdir().unwrap();
        let original = directory.path().join("original.pwnme");
        let copy = directory.path().join("copy.pwnme");
        fs::write(&original, b"legacy").unwrap();
        assert!(write_copy(&original, &original, b"upgraded").is_err());
        assert_eq!(fs::read(&original).unwrap(), b"legacy");
        write_copy(&copy, &original, b"upgraded").unwrap();
        assert_eq!(fs::read(&original).unwrap(), b"legacy");
        assert_eq!(fs::read(&copy).unwrap(), b"upgraded");
    }

    #[cfg(unix)]
    #[test]
    fn legacy_copy_rejects_an_aliased_original_path() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let real = directory.path().join("real");
        let alias = directory.path().join("alias");
        fs::create_dir(&real).unwrap();
        symlink(&real, &alias).unwrap();
        let original = real.join("original.pwnme");
        fs::write(&original, b"legacy").unwrap();
        assert!(matches!(
            write_copy(&alias.join("original.pwnme"), &original, b"upgraded")
                .unwrap_err()
                .code,
            ErrorCode::SameFile
        ));
        assert_eq!(fs::read(&original).unwrap(), b"legacy");
    }

    #[test]
    fn interrupted_write_preserves_previous_file_and_cleans_up() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("score.pwnme");
        fs::write(&path, b"previous").unwrap();
        let error = write_atomic_with(&path, |file| {
            file.write_all(b"partial")?;
            Err(io::Error::other("simulated disk full"))
        })
        .unwrap_err();
        assert!(matches!(error.code, ErrorCode::IoError));
        assert_eq!(fs::read(&path).unwrap(), b"previous");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn failed_replacement_keeps_destination_and_removes_temporary_file() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("score.pwnme");
        let result = write_atomic_with(&path, |file| {
            file.write_all(b"new project")?;
            fs::create_dir(&path)?;
            fs::write(path.join("keep"), b"keep")
        });
        assert!(result.is_err());
        assert_eq!(fs::read(path.join("keep")).unwrap(), b"keep");
        assert_eq!(fs::read_dir(directory.path()).unwrap().count(), 1);
    }

    #[test]
    fn missing_invalid_and_directory_paths_are_errors() {
        let directory = tempfile::tempdir().unwrap();
        let missing = directory.path().join("missing.pwnme");
        assert!(matches!(
            read_file(&missing).unwrap_err().code,
            ErrorCode::NotFound
        ));
        assert!(matches!(
            write_file(Path::new("relative.pwnme"), b"x")
                .unwrap_err()
                .code,
            ErrorCode::InvalidPath
        ));
        assert!(matches!(
            write_file(&directory.path().join("wrong.xml"), b"x")
                .unwrap_err()
                .code,
            ErrorCode::InvalidPath
        ));
        let folder = directory.path().join("folder.pwnme");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("keep"), b"keep").unwrap();
        assert!(matches!(
            write_file(&folder, b"x").unwrap_err().code,
            ErrorCode::InvalidPath
        ));
        assert_eq!(fs::read(folder.join("keep")).unwrap(), b"keep");
    }

    #[test]
    fn rejects_oversized_reads_before_allocating_file_contents() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("large.pwnme");
        File::create(&path)
            .unwrap()
            .set_len(MAX_CONTAINER_BYTES + 1)
            .unwrap();
        assert!(matches!(
            read_file(&path).unwrap_err().code,
            ErrorCode::TooLarge
        ));
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlink_destinations_without_touching_target() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("target.pwnme");
        let link = directory.path().join("link.pwnme");
        fs::write(&target, b"previous").unwrap();
        symlink(&target, &link).unwrap();
        assert!(matches!(
            write_file(&link, b"replacement").unwrap_err().code,
            ErrorCode::InvalidPath
        ));
        assert!(matches!(
            read_file(&link).unwrap_err().code,
            ErrorCode::InvalidPath
        ));
        assert_eq!(fs::read(&target).unwrap(), b"previous");
    }

    #[cfg(unix)]
    #[test]
    fn retains_existing_file_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("score.pwnme");
        fs::write(&path, b"previous").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        write_file(&path, b"replacement").unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
    }

    #[test]
    fn ipc_denies_unselected_paths_and_transfers_binary_for_scoped_paths() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("unicode-音.pwnme");
        let app = mock_builder()
            .plugin(tauri_plugin_fs::init())
            .invoke_handler(tauri::generate_handler![
                read_project_file,
                write_project_file
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let webview = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
            .build()
            .unwrap();
        let path_str = path.to_str().unwrap();
        let header =
            percent_encoding::utf8_percent_encode(path_str, percent_encoding::NON_ALPHANUMERIC)
                .to_string();
        let request = |command: &str, body: InvokeBody, header: Option<&str>| {
            let mut headers = tauri::http::HeaderMap::new();
            if let Some(value) = header {
                headers.insert("project-path", value.parse().unwrap());
            }
            InvokeRequest {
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
            }
        };
        let bytes = b"project\x00\xff".to_vec();
        let denied = get_ipc_response(
            &webview,
            request("write_project_file", bytes.clone().into(), Some(&header)),
        )
        .unwrap_err();
        assert_eq!(denied["code"], "permission_denied", "{denied}");
        let denied_read = get_ipc_response(
            &webview,
            request(
                "read_project_file",
                serde_json::json!({ "path": path_str }).into(),
                None,
            ),
        )
        .unwrap_err();
        assert_eq!(denied_read["code"], "permission_denied");
        assert!(!path.exists());

        webview.fs_scope().allow_file(&path).unwrap();
        get_ipc_response(
            &webview,
            request("write_project_file", bytes.clone().into(), Some(&header)),
        )
        .unwrap();
        let body = serde_json::json!({ "path": path_str });
        let response =
            get_ipc_response(&webview, request("read_project_file", body.into(), None)).unwrap();
        assert!(matches!(response, InvokeResponseBody::Raw(ref actual) if actual == &bytes));

        let mut protected = request(
            "write_project_file",
            b"replacement".to_vec().into(),
            Some(&header),
        );
        protected
            .headers
            .insert("protected-project-path", header.parse().unwrap());
        let error = get_ipc_response(&webview, protected).unwrap_err();
        assert_eq!(error["code"], "same_file");
        assert_eq!(fs::read(&path).unwrap(), bytes);
    }
}
