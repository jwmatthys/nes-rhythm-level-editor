use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::Serialize;
use tauri::{
    Runtime, State, Webview,
    ipc::{InvokeBody, Request, Response},
};
use tauri_plugin_fs::FsExt;

const MAX_SOURCE_BYTES: u64 = 100 * 1024 * 1024;

#[derive(Debug, Serialize)]
pub(crate) struct SourceError {
    code: &'static str,
    message: String,
}

fn error(code: &'static str, message: impl Into<String>) -> SourceError {
    SourceError {
        code,
        message: message.into(),
    }
}

fn io_error(operation: &str, cause: std::io::Error) -> SourceError {
    let code = match cause.kind() {
        std::io::ErrorKind::NotFound => "not_found",
        std::io::ErrorKind::PermissionDenied => "permission_denied",
        _ => "io_error",
    };
    error(code, format!("{operation}: {cause}"))
}

#[derive(Default)]
pub(crate) struct StagedSources(Mutex<HashMap<String, tempfile::NamedTempFile>>);

fn source_kind(path: &Path) -> Result<&'static str, SourceError> {
    if !path.is_absolute() {
        return Err(error(
            "invalid_path",
            "An absolute MusicXML path is required.",
        ));
    }
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("xml" | "musicxml") => Ok("musicxml"),
        Some("mxl") => Ok("mxl"),
        _ => Err(error("invalid_path", "A MusicXML or MXL file is required.")),
    }
}

fn read_source(path: &Path) -> Result<Vec<u8>, SourceError> {
    source_kind(path)?;
    let metadata =
        fs::symlink_metadata(path).map_err(|cause| io_error("Cannot inspect source", cause))?;
    if !metadata.file_type().is_file() {
        return Err(error(
            "invalid_path",
            "The source must be a regular file, not a symlink or directory.",
        ));
    }
    if metadata.len() > MAX_SOURCE_BYTES {
        return Err(error(
            "too_large",
            "MusicXML source exceeds the size limit.",
        ));
    }
    let file = File::open(path).map_err(|cause| io_error("Cannot open source", cause))?;
    let mut bytes = Vec::new();
    file.take(MAX_SOURCE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|cause| io_error("Cannot read source", cause))?;
    if bytes.is_empty() || bytes.len() as u64 > MAX_SOURCE_BYTES {
        return Err(error(
            "too_large",
            "MusicXML source is empty or exceeds the size limit.",
        ));
    }
    Ok(bytes)
}

fn stage_source(bytes: &[u8], kind: &str) -> Result<tempfile::NamedTempFile, SourceError> {
    let suffix = match kind {
        "musicxml" => ".musicxml",
        "mxl" => ".mxl",
        _ => return Err(error("invalid_request", "Invalid MusicXML source kind.")),
    };
    if bytes.is_empty() || bytes.len() as u64 > MAX_SOURCE_BYTES {
        return Err(error(
            "too_large",
            "MusicXML source is empty or exceeds the size limit.",
        ));
    }
    let mut file = tempfile::Builder::new()
        .prefix("pwnme-import-")
        .suffix(suffix)
        .tempfile()
        .map_err(|cause| io_error("Cannot create source snapshot", cause))?;
    if let Err(cause) = file.write_all(bytes).and_then(|_| file.flush()) {
        let mut failure = io_error("Cannot write source snapshot", cause);
        if let Err(cleanup) = file.close() {
            failure.message.push_str(&format!("; cannot remove source snapshot: {cleanup}"));
        }
        return Err(failure);
    }
    Ok(file)
}

#[tauri::command]
pub(crate) async fn read_import_source<R: Runtime>(
    webview: Webview<R>,
    path: String,
) -> Result<Response, SourceError> {
    let path = PathBuf::from(path);
    source_kind(&path)?;
    if !webview.fs_scope().is_allowed(&path) {
        return Err(error(
            "permission_denied",
            "The MusicXML path has not been authorized by a native file dialog.",
        ));
    }
    tauri::async_runtime::spawn_blocking(move || read_source(&path).map(Response::new))
        .await
        .map_err(|cause| error("io_error", format!("Source read task failed: {cause}")))?
}

#[tauri::command]
pub(crate) async fn stage_import_source(
    state: State<'_, StagedSources>,
    request: Request<'_>,
) -> Result<String, SourceError> {
    let kind = request
        .headers()
        .get("source-kind")
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| error("invalid_request", "Source kind header is missing."))?
        .to_owned();
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) if !bytes.is_empty() && bytes.len() as u64 <= MAX_SOURCE_BYTES => {
            bytes.clone()
        }
        InvokeBody::Raw(_) => {
            return Err(error(
                "too_large",
                "MusicXML source is empty or exceeds the size limit.",
            ));
        }
        InvokeBody::Json(_) => {
            return Err(error("invalid_request", "MusicXML source must be binary."));
        }
    };
    let file = tauri::async_runtime::spawn_blocking(move || stage_source(&bytes, &kind))
        .await
        .map_err(|cause| error("io_error", format!("Source staging task failed: {cause}")))??;
    let path = file
        .path()
        .to_str()
        .ok_or_else(|| error("io_error", "Temporary source path is not valid UTF-8."))?
        .to_owned();
    state
        .0
        .lock()
        .map_err(|_| error("io_error", "Source snapshot state is unavailable."))?
        .insert(path.clone(), file);
    Ok(path)
}

#[tauri::command]
pub(crate) fn release_import_source(
    state: State<'_, StagedSources>,
    path: String,
) -> Result<(), SourceError> {
    let file = state
        .0
        .lock()
        .map_err(|_| error("io_error", "Source snapshot state is unavailable."))?
        .remove(&path)
        .ok_or_else(|| error("invalid_request", "Unknown source snapshot."))?;
    file.close()
        .map_err(|cause| io_error("Cannot remove source snapshot", cause))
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
    fn source_snapshot_preserves_bytes_and_extension() {
        let bytes = [0, 255, 13, 10, 4];
        let file = stage_source(&bytes, "mxl").unwrap();
        assert_eq!(file.path().extension().unwrap(), "mxl");
        assert_eq!(read_source(file.path()).unwrap(), bytes);
        let path = file.path().to_owned();
        file.close().unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn invalid_source_and_paths_are_rejected() {
        assert!(stage_source(&[], "musicxml").is_err());
        assert!(stage_source(&[1], "exe").is_err());
        assert!(read_source(Path::new("relative.xml")).is_err());
        let dir = tempfile::tempdir().unwrap();
        assert!(read_source(&dir.path().join("missing.xml")).is_err());
    }

    #[test]
    fn ipc_scopes_source_reads_and_stages_and_releases_exact_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("source.mxl");
        let bytes = b"source\x00\xff".to_vec();
        fs::write(&path, &bytes).unwrap();
        let app = mock_builder()
            .plugin(tauri_plugin_fs::init())
            .manage(StagedSources::default())
            .invoke_handler(tauri::generate_handler![
                read_import_source,
                stage_import_source,
                release_import_source
            ])
            .build(mock_context(noop_assets()))
            .unwrap();
        let webview = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
            .build()
            .unwrap();
        let request = |command: &str, body: InvokeBody, kind: Option<&str>| {
            let mut headers = tauri::http::HeaderMap::new();
            if let Some(value) = kind {
                headers.insert("source-kind", value.parse().unwrap());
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
        let body = || serde_json::json!({ "path": path.to_str().unwrap() }).into();
        let denied =
            get_ipc_response(&webview, request("read_import_source", body(), None)).unwrap_err();
        assert_eq!(denied["code"], "permission_denied");
        webview.fs_scope().allow_file(&path).unwrap();
        let result =
            get_ipc_response(&webview, request("read_import_source", body(), None)).unwrap();
        assert!(matches!(result, InvokeResponseBody::Raw(ref actual) if actual == &bytes));
        let staged: String = get_ipc_response(
            &webview,
            request("stage_import_source", bytes.clone().into(), Some("mxl")),
        )
        .unwrap()
        .deserialize()
        .unwrap();
        assert_eq!(fs::read(&staged).unwrap(), bytes);
        get_ipc_response(
            &webview,
            request(
                "release_import_source",
                serde_json::json!({ "path": staged }).into(),
                None,
            ),
        )
        .unwrap();
        assert!(!Path::new(&staged).exists());
    }
}
