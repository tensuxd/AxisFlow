use encoding_rs::{WINDOWS_1251, WINDOWS_1252};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

const FILE_LIMIT: usize = 8 * 1024 * 1024;
const SESSION_LIMIT: usize = 40 * 1024 * 1024;
const TAB_LIMIT: usize = 20;
const NC_EXTENSIONS: &[&str] = &["nc", "cnc", "tap", "txt", "iso", "mpf", "spf"];

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Encoding {
    Utf8,
    Utf8Bom,
    Windows1251,
    Windows1252,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Endings {
    Lf,
    CrLf,
    Cr,
    Mixed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Format {
    encoding: Encoding,
    endings: Endings,
}

#[derive(Clone, Serialize, Deserialize)]
struct Source {
    path: PathBuf,
    fingerprint: [u8; 32],
    title: String,
    format: Format,
}

#[derive(Default)]
pub struct Documents(Mutex<HashMap<String, Source>>);

#[derive(Serialize)]
pub struct Document {
    id: String,
    title: String,
    text: String,
    format: Format,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    id: String,
    title: String,
    text: String,
    format: Format,
    dirty: bool,
    cursor: usize,
    #[serde(default)]
    plot_offsets_mm: [Option<[f64; 3]>; 6],
    #[serde(default)]
    tool_dimensions: HashMap<u32, ToolDimensions>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToolDimensions {
    #[serde(skip_serializing_if = "Option::is_none")]
    diameter_mm: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stickout_mm: Option<f64>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    active_id: Option<String>,
    drafts: Vec<Draft>,
    #[serde(default)]
    workspace_layout: WorkspaceLayout,
}

#[derive(Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct WorkspaceLayout {
    outline_collapsed: bool,
    backplot_open: bool,
    editor_share: f64,
    diagnostics_open: bool,
    show_rapid: bool,
    show_origin_axes: bool,
    display_offsets_open: bool,
    machine_data_open: bool,
}

impl Default for WorkspaceLayout {
    fn default() -> Self {
        Self {
            outline_collapsed: false,
            backplot_open: true,
            editor_share: 58.0,
            diagnostics_open: true,
            show_rapid: true,
            show_origin_axes: true,
            display_offsets_open: false,
            machine_data_open: false,
        }
    }
}
#[derive(Serialize, Deserialize)]
struct SessionFile {
    version: u8,
    session: Session,
    sources: HashMap<String, Source>,
}

fn read_limited(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    let file = File::open(path).map_err(display_error)?;
    if !file.metadata().map_err(display_error)?.is_file() {
        return Err("notFile".into());
    }
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(display_error)?;
    if bytes.len() > limit {
        return Err("fileLimit".into());
    }
    Ok(bytes)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("notFile")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent).map_err(display_error)?;
    temporary.write_all(bytes).map_err(display_error)?;
    temporary.as_file().sync_all().map_err(display_error)?;
    temporary.persist(path).map_err(display_error)?;
    Ok(())
}

fn display_error(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn ensure_current(source: &Source) -> Result<(), String> {
    let actual = read_limited(&source.path, FILE_LIMIT).map_err(|_| "externalChange")?;
    if <[u8; 32]>::from(Sha256::digest(&actual)) != source.fingerprint {
        return Err("externalChange".into());
    }
    Ok(())
}

fn decode(bytes: &[u8], requested: Option<Encoding>) -> Result<(String, Format), String> {
    let bom = bytes.starts_with(&[0xef, 0xbb, 0xbf]);
    let encoding = requested.unwrap_or(if bom {
        Encoding::Utf8Bom
    } else {
        Encoding::Utf8
    });
    let text = match encoding {
        Encoding::Utf8 | Encoding::Utf8Bom => {
            let payload = if bom { &bytes[3..] } else { bytes };
            std::str::from_utf8(payload)
                .map_err(|_| "chooseEncoding")?
                .to_owned()
        }
        Encoding::Windows1251 => WINDOWS_1251
            .decode_without_bom_handling(bytes)
            .0
            .into_owned(),
        Encoding::Windows1252 => WINDOWS_1252
            .decode_without_bom_handling(bytes)
            .0
            .into_owned(),
    };
    if text.contains('\0') {
        return Err("binaryFile".into());
    }
    let crlf = text.matches("\r\n").count();
    let cr = text.matches('\r').count() - crlf;
    let lf = text.matches('\n').count() - crlf;
    let endings = match (lf > 0, crlf > 0, cr > 0) {
        (false, true, false) => Endings::CrLf,
        (false, false, true) => Endings::Cr,
        (true, false, false) | (false, false, false) => Endings::Lf,
        _ => Endings::Mixed,
    };
    let encoding = if bom && encoding == Encoding::Utf8 {
        Encoding::Utf8Bom
    } else {
        encoding
    };
    Ok((
        text.replace("\r\n", "\n").replace('\r', "\n"),
        Format { encoding, endings },
    ))
}

fn encode(text: &str, format: &Format) -> Result<Vec<u8>, String> {
    if text.contains(['\0', '\r']) {
        return Err("binaryFile".into());
    }
    let text = match format.endings {
        Endings::Lf => std::borrow::Cow::Borrowed(text),
        Endings::CrLf => text.replace('\n', "\r\n").into(),
        Endings::Cr => text.replace('\n', "\r").into(),
        Endings::Mixed => return Err("mixedEndings".into()),
    };
    let bytes = match format.encoding {
        Encoding::Utf8 => text.as_bytes().to_vec(),
        Encoding::Utf8Bom => [&[0xef, 0xbb, 0xbf], text.as_bytes()].concat(),
        Encoding::Windows1251 | Encoding::Windows1252 => {
            let codec = if format.encoding == Encoding::Windows1251 {
                WINDOWS_1251
            } else {
                WINDOWS_1252
            };
            let (bytes, _, failed) = codec.encode(&text);
            if failed {
                return Err("unrepresentable".into());
            }
            bytes.into_owned()
        }
    };
    if bytes.len() > FILE_LIMIT {
        return Err("fileLimit".into());
    }
    Ok(bytes)
}

fn dialog(window: &WebviewWindow) -> FileDialogBuilder<tauri::Wry> {
    window
        .dialog()
        .file()
        .set_parent(window)
        .add_filter("NC", NC_EXTENSIONS)
        .add_filter("All files", &["*"])
}

fn title(path: &Path) -> Result<String, String> {
    let name = path.file_name().ok_or("notFile")?;
    Ok(name.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn open_document(
    window: WebviewWindow,
    documents: State<'_, Documents>,
    encoding: Option<Encoding>,
    id: String,
) -> Result<Option<Document>, String> {
    let Some(selected) = dialog(&window).blocking_pick_file() else {
        return Ok(None);
    };
    let path = selected
        .into_path()
        .map_err(display_error)?
        .canonicalize()
        .map_err(display_error)?;
    let mut opened = documents.0.lock().map_err(display_error)?;
    if let Some((existing_id, source)) = opened.iter().find(|(_, source)| source.path == path) {
        return Ok(Some(Document {
            id: existing_id.clone(),
            title: source.title.clone(),
            format: source.format.clone(),
            text: String::new(),
        }));
    }
    if opened.len() >= TAB_LIMIT {
        return Err("tabLimit".into());
    }
    let bytes = read_limited(&path, FILE_LIMIT)?;
    let (text, format) = decode(&bytes, encoding)?;
    let title = title(&path)?;
    opened.insert(
        id.clone(),
        Source {
            path,
            fingerprint: Sha256::digest(&bytes).into(),
            title: title.clone(),
            format: format.clone(),
        },
    );
    Ok(Some(Document {
        id,
        title,
        text,
        format,
    }))
}

#[tauri::command]
pub async fn save_document(
    window: WebviewWindow,
    documents: State<'_, Documents>,
    draft: Draft,
    save_as: bool,
) -> Result<Option<Document>, String> {
    if draft.text.len() > FILE_LIMIT {
        return Err("fileLimit".into());
    }
    let existing = documents
        .0
        .lock()
        .map_err(display_error)?
        .get(&draft.id)
        .cloned();
    let picking = save_as || existing.is_none();
    let path = if picking {
        let mut picker = dialog(&window).set_file_name(&draft.title);
        if let Some(parent) = existing.as_ref().and_then(|source| source.path.parent()) {
            picker = picker.set_directory(parent);
        }
        let Some(selected) = picker.blocking_save_file() else {
            return Ok(None);
        };
        let selected = selected.into_path().map_err(display_error)?;
        if selected.exists() {
            selected.canonicalize().map_err(display_error)?
        } else {
            selected
                .parent()
                .ok_or("notFile")?
                .canonicalize()
                .map_err(display_error)?
                .join(selected.file_name().ok_or("notFile")?)
        }
    } else {
        existing.as_ref().ok_or("notFile")?.path.clone()
    };
    let mut opened = documents.0.lock().map_err(display_error)?;
    if opened
        .iter()
        .any(|(id, source)| *id != draft.id && source.path == path)
    {
        return Err("alreadyOpen".into());
    }
    let same_path = existing.as_ref().is_some_and(|source| source.path == path);
    if let Some(source) = existing.as_ref().filter(|_| same_path) {
        ensure_current(source)?;
        if !draft.dirty && !save_as {
            return Ok(Some(Document {
                id: draft.id,
                title: source.title.clone(),
                text: draft.text,
                format: source.format.clone(),
            }));
        }
    }
    let format = if picking {
        draft.format
    } else {
        existing.ok_or("notFile")?.format
    };
    let bytes = encode(&draft.text, &format)?;
    let title = title(&path)?;
    write_atomic(&path, &bytes)?;
    opened.insert(
        draft.id.clone(),
        Source {
            path,
            fingerprint: Sha256::digest(&bytes).into(),
            title: title.clone(),
            format: format.clone(),
        },
    );
    Ok(Some(Document {
        id: draft.id,
        title,
        text: draft.text,
        format,
    }))
}

#[tauri::command]
pub fn close_document(documents: State<'_, Documents>, id: String) -> Result<(), String> {
    documents.0.lock().map_err(display_error)?.remove(&id);
    Ok(())
}

fn session_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(display_error)?
        .join("editor-session.json"))
}

#[tauri::command]
pub async fn load_session(
    app: AppHandle,
    documents: State<'_, Documents>,
) -> Result<Option<Session>, String> {
    let path = session_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let mut file: SessionFile =
        serde_json::from_slice(&read_limited(&path, SESSION_LIMIT)?).map_err(display_error)?;
    if file.version != 1 || file.session.drafts.len() > TAB_LIMIT {
        return Err("sessionFormat".into());
    }
    for draft in &mut file.session.drafts {
        if draft.dirty {
            continue;
        }
        if let Some(source) = file.sources.get_mut(&draft.id) {
            match read_limited(&source.path, FILE_LIMIT).and_then(|bytes| {
                let fingerprint = Sha256::digest(&bytes).into();
                let encoding = match source.format.encoding {
                    Encoding::Utf8 | Encoding::Utf8Bom => None,
                    legacy => Some(legacy),
                };
                let (text, format) = decode(&bytes, encoding)?;
                Ok((fingerprint, text, format))
            }) {
                Ok((fingerprint, text, format)) => {
                    source.fingerprint = fingerprint;
                    source.format = format.clone();
                    draft.text = text;
                    draft.format = format;
                }
                Err(_) => draft.dirty = true,
            }
        }
    }
    *documents.0.lock().map_err(display_error)? = file.sources;
    Ok(Some(file.session))
}

#[tauri::command]
pub async fn save_session(
    app: AppHandle,
    documents: State<'_, Documents>,
    session: Session,
) -> Result<(), String> {
    if session.drafts.len() > TAB_LIMIT {
        return Err("tabLimit".into());
    }
    if session
        .drafts
        .iter()
        .map(|draft| draft.text.len())
        .sum::<usize>()
        > SESSION_LIMIT
    {
        return Err("sessionLimit".into());
    }
    let opened = documents.0.lock().map_err(display_error)?;
    let sources = session
        .drafts
        .iter()
        .filter_map(|draft| {
            opened
                .get(&draft.id)
                .map(|source| (draft.id.clone(), source.clone()))
        })
        .collect();
    let path = session_path(&app)?;
    fs::create_dir_all(path.parent().ok_or("notFile")?).map_err(display_error)?;
    let bytes = serde_json::to_vec(&SessionFile {
        version: 1,
        session,
        sources,
    })
    .map_err(display_error)?;
    if bytes.len() > SESSION_LIMIT {
        return Err("sessionLimit".into());
    }
    write_atomic(&path, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_external_edit_before_overwriting_original() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("example.nc");
        let original = b"G0 X0\r\n";
        fs::write(&path, original).unwrap();
        let (_, format) = decode(original, None).unwrap();
        let source = Source {
            path: path.clone(),
            fingerprint: Sha256::digest(original).into(),
            title: "example.nc".into(),
            format,
        };
        assert!(ensure_current(&source).is_ok());
        fs::write(&path, b"G0 X1\r\n").unwrap();
        assert_eq!(ensure_current(&source).unwrap_err(), "externalChange");
        assert_eq!(fs::read(&path).unwrap(), b"G0 X1\r\n");
    }

    #[test]
    fn preserves_bom_and_endings() {
        let bytes = b"\xef\xbb\xbfG0 X1\r\nG1 X2\r\n";
        let (text, format) = decode(bytes, None).unwrap();
        assert_eq!(text, "G0 X1\nG1 X2\n");
        assert_eq!(
            format,
            Format {
                encoding: Encoding::Utf8Bom,
                endings: Endings::CrLf
            }
        );
        assert_eq!(encode(&text, &format).unwrap(), bytes);
    }

    #[test]
    fn legacy_round_trip_and_unrepresentable_edit() {
        let format = Format {
            encoding: Encoding::Windows1251,
            endings: Endings::Cr,
        };
        let bytes = encode("(Деталь)\n", &format).unwrap();
        assert_eq!(
            decode(&bytes, Some(format.encoding)).unwrap().0,
            "(Деталь)\n"
        );
        assert_eq!(encode("🙂", &format).unwrap_err(), "unrepresentable");
    }

    #[test]
    fn detects_mixed_endings_and_rejects_binary() {
        let (text, format) = decode(b"G0\r\nG1\n", None).unwrap();
        assert_eq!(format.endings, Endings::Mixed);
        assert_eq!(encode(&text, &format).unwrap_err(), "mixedEndings");
        assert_eq!(decode(b"G0\0", None).unwrap_err(), "binaryFile");
    }
}
