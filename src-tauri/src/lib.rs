mod supervisor;
mod updater;

use std::path::PathBuf;
use std::sync::Mutex;
use supervisor::{AppState, OpenDocumentResult, PrintJobResult, TextSearchResult};
use tauri::{Manager, RunEvent};
use tauri_plugin_dialog::DialogExt;
use updater::UpdateCheckResult;

struct StartupPdfPath(Mutex<Option<String>>);

fn pdf_path_from_args(args: impl IntoIterator<Item = std::ffi::OsString>) -> Option<String> {
    args.into_iter().find_map(|arg| {
        let path = PathBuf::from(arg);
        path.extension()
            .and_then(|extension| extension.to_str())
            .filter(|extension| extension.eq_ignore_ascii_case("pdf"))
            .map(|_| path.to_string_lossy().into_owned())
    })
}

fn startup_pdf_path() -> Option<String> {
    pdf_path_from_args(std::env::args_os().skip(1))
}

#[tauri::command]
async fn take_startup_pdf_path(
    state: tauri::State<'_, StartupPdfPath>,
) -> Result<Option<String>, String> {
    state
        .0
        .lock()
        .map(|mut path| path.take())
        .map_err(|_| "Could not read the PDF file passed to LitheXPDF".to_string())
}

#[cfg(windows)]
#[tauri::command]
async fn open_default_pdf_settings() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let operation: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
        let uri: Vec<u16> = "ms-settings:defaultapps?registeredAppMachine=LitheXPDF"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let result = unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                operation.as_ptr(),
                uri.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
            )
        };
        if (result as isize) > 32 {
            Ok(())
        } else {
            Err(format!(
                "Windows could not open Default apps (ShellExecuteW returned {})",
                result as isize
            ))
        }
    })
    .await
    .map_err(|error| format!("Could not start the Windows settings request: {error}"))?
}

#[cfg(not(windows))]
#[tauri::command]
async fn open_default_pdf_settings() -> Result<(), String> {
    Err("Default PDF app settings are currently supported on Windows only".into())
}

#[tauri::command]
async fn open_pdf(
    state: tauri::State<'_, AppState>,
    document_id: String,
    path: String,
    password: Option<String>,
) -> Result<OpenDocumentResult, String> {
    state.open_pdf(document_id, path, password).await
}

#[tauri::command]
async fn render_page(
    state: tauri::State<'_, AppState>,
    request_token: String,
    document_id: String,
    generation: u64,
    page_index: u32,
    width: u32,
    height: u32,
    zoom: f64,
) -> Result<tauri::ipc::Response, String> {
    state
        .render(
            request_token,
            document_id,
            generation,
            page_index,
            width,
            height,
            zoom,
        )
        .await
        .map(tauri::ipc::Response::new)
}

fn image_extension(format: &str, bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.len() > 32 * 1024 * 1024 {
        return Err("Export image exceeds the size limit".into());
    }
    match format {
        "png" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => Ok("png"),
        "jpg" if bytes.starts_with(&[0xff, 0xd8, 0xff]) => Ok("jpg"),
        "pdf" if bytes.starts_with(b"%PDF-") => Ok("pdf"),
        _ => Err("Invalid image format or image data".into()),
    }
}

fn percent_decode_lossy(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(high), Some(low)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((high << 4) | low) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn export_file_name(document_name: Option<&str>, page: u32, extension: &str) -> String {
    let raw = document_name.map(percent_decode_lossy).unwrap_or_default();
    let base = raw.rsplit(['/', '\\']).next().unwrap_or_default().trim();
    let without_ext = if base
        .as_bytes()
        .get(base.len().saturating_sub(4)..)
        .is_some_and(|tail| tail.eq_ignore_ascii_case(b".pdf"))
    {
        &base[..base.len() - 4]
    } else {
        base
    };
    let sanitized: String = without_ext
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
            {
                '-'
            } else {
                ch
            }
        })
        .collect();
    let trimmed = sanitized.trim_matches(|ch: char| ch.is_whitespace() || ch == '.' || ch == '-');
    let mut stem = String::new();
    for ch in trimmed.chars().take(80) {
        stem.push(ch);
    }
    let stem = stem.trim_end_matches(|ch: char| ch.is_whitespace() || ch == '.' || ch == '-');
    if stem.is_empty() {
        format!("page-{page}.{extension}")
    } else {
        format!("{stem}-page-{page}.{extension}")
    }
}

#[tauri::command]
async fn save_page_image(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<bool, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected binary image data".into());
    };
    let format = request
        .headers()
        .get("x-image-format")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let extension = image_extension(format, bytes)?;
    let page = request
        .headers()
        .get("x-page-number")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u32>().ok())
        .filter(|number| *number > 0)
        .ok_or_else(|| "Invalid page number".to_string())?;
    let document_name = request
        .headers()
        .get("x-document-name")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let data = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let label = match extension {
            "png" => "PNG image",
            "pdf" => "PDF document",
            _ => "JPEG image",
        };
        let suggested_name = export_file_name(document_name.as_deref(), page, extension);
        let Some(path) = app
            .dialog()
            .file()
            .add_filter(label, &[extension])
            .set_file_name(suggested_name)
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = path.into_path().map_err(|error| error.to_string())?;
        if !path
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| {
                value.eq_ignore_ascii_case(extension)
                    || (extension == "jpg" && value.eq_ignore_ascii_case("jpeg"))
            })
        {
            return Err(format!("Choose a file with the .{extension} extension"));
        }
        std::fs::write(path, data).map_err(|error| format!("Could not save image: {error}"))?;
        Ok(true)
    })
    .await
    .map_err(|error| format!("Could not complete image export: {error}"))?
}

#[tauri::command]
async fn search_text(
    state: tauri::State<'_, AppState>,
    document_id: String,
    generation: u64,
    query: String,
    match_case: bool,
    whole_word: bool,
) -> Result<TextSearchResult, String> {
    state
        .search_text(document_id, generation, query, match_case, whole_word)
        .await
}

#[cfg(windows)]
#[tauri::command]
async fn print_pdf(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    document_id: String,
    generation: u64,
    current_page: u32,
    page_selection: u8,
    range_start: u32,
    range_end: u32,
) -> Result<PrintJobResult, String> {
    let hwnd = window
        .hwnd()
        .map_err(|error| format!("Could not access the LitheXPDF window: {error}"))?;
    state
        .print_document(
            document_id,
            generation,
            current_page,
            page_selection,
            range_start,
            range_end,
            hwnd.0 as usize as u64,
        )
        .await
}

#[cfg(not(windows))]
#[tauri::command]
async fn print_pdf(
    state: tauri::State<'_, AppState>,
    document_id: String,
    generation: u64,
    current_page: u32,
    page_selection: u8,
    range_start: u32,
    range_end: u32,
) -> Result<PrintJobResult, String> {
    let _ = (
        state,
        document_id,
        generation,
        current_page,
        page_selection,
        range_start,
        range_end,
    );
    Err("Native PDF printing is currently supported on Windows only".into())
}

#[tauri::command]
async fn cancel_render(
    state: tauri::State<'_, AppState>,
    request_token: String,
) -> Result<bool, String> {
    Ok(state.cancel_render(request_token).await)
}

#[tauri::command]
async fn close_pdf(
    state: tauri::State<'_, AppState>,
    document_id: String,
    generation: u64,
) -> Result<(), String> {
    state.close_document(document_id, generation).await
}

#[tauri::command]
async fn get_text_layer(
    state: tauri::State<'_, AppState>,
    document_id: String,
    generation: u64,
    page_index: u32,
) -> Result<tauri::ipc::Response, String> {
    state
        .get_text_layer(document_id, generation, page_index)
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
async fn get_search_rects(
    state: tauri::State<'_, AppState>,
    document_id: String,
    generation: u64,
    page_index: u32,
    query: String,
    match_case: bool,
    whole_word: bool,
) -> Result<tauri::ipc::Response, String> {
    state
        .get_search_rects(
            document_id,
            generation,
            page_index,
            query,
            match_case,
            whole_word,
        )
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
async fn get_outline(
    state: tauri::State<'_, AppState>,
    document_id: String,
    generation: u64,
) -> Result<tauri::ipc::Response, String> {
    state
        .get_outline(document_id, generation)
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
async fn get_page_links(
    state: tauri::State<'_, AppState>,
    document_id: String,
    generation: u64,
    page_index: u32,
) -> Result<tauri::ipc::Response, String> {
    state
        .get_page_links(document_id, generation, page_index)
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
async fn export_page_pdf(
    state: tauri::State<'_, AppState>,
    document_id: String,
    generation: u64,
    page_index: u32,
) -> Result<tauri::ipc::Response, String> {
    state
        .export_page_pdf(document_id, generation, page_index)
        .await
        .map(tauri::ipc::Response::new)
}

#[tauri::command]
async fn open_external_url(url: String) -> Result<(), String> {
    updater::open_external_url(url).await
}

#[tauri::command]
async fn check_for_updates() -> Result<UpdateCheckResult, String> {
    updater::check_for_updates().await
}

#[tauri::command]
async fn download_and_launch_update(
    download_url: String,
    file_name: String,
) -> Result<String, String> {
    updater::download_and_launch_update(download_url, file_name).await
}

#[tauri::command]
fn show_in_explorer(path: String) -> Result<(), String> {
    std::process::Command::new("explorer")
        .args(["/select,", &path])
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}
fn resolve_pdfium_path(app: &tauri::AppHandle) -> Result<PathBuf, Box<dyn std::error::Error>> {
    #[cfg(debug_assertions)]
    let path = {
        let _ = app;
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/pdfium/pdfium.dll")
    };
    #[cfg(not(debug_assertions))]
    let path = app
        .path()
        .resolve("pdfium/pdfium.dll", tauri::path::BaseDirectory::Resource)?;
    Ok(path.canonicalize()?)
}

pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let pdfium_path = resolve_pdfium_path(app.handle())?;
            app.manage(AppState::new(app.handle().clone(), pdfium_path));
            app.manage(StartupPdfPath(Mutex::new(startup_pdf_path())));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            take_startup_pdf_path,
            open_default_pdf_settings,
            open_pdf,
            render_page,
            save_page_image,
            search_text,
            print_pdf,
            cancel_render,
            close_pdf,
            get_text_layer,
            get_search_rects,
            get_outline,
            get_page_links,
            export_page_pdf,
            open_external_url,
            check_for_updates,
            download_and_launch_update,
            show_in_explorer,
            get_app_version
        ])
        .build(tauri::generate_context!())
        .expect("failed to build LitheXPDF desktop host");

    app.run(|handle, event| {
        if let RunEvent::ExitRequested { api, .. } = event {
            let state = handle.state::<AppState>().inner().clone();
            if !state.allow_exit() {
                api.prevent_exit();
                if state.begin_exit() {
                    let handle = handle.clone();
                    tauri::async_runtime::spawn(async move {
                        state.shutdown().await;
                        handle.exit(0);
                    });
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{export_file_name, image_extension};

    const PNG_MAGIC: &[u8] = b"\x89PNG\r\n\x1a\n";
    const JPEG_MAGIC: &[u8] = &[0xff, 0xd8, 0xff];
    const MAX_IMAGE_BYTES: usize = 32 * 1024 * 1024;

    #[test]
    fn accepts_matching_image_signatures() {
        assert_eq!(image_extension("png", PNG_MAGIC).unwrap(), "png");
        assert_eq!(image_extension("jpg", JPEG_MAGIC).unwrap(), "jpg");
        assert_eq!(image_extension("pdf", b"%PDF-1.7\n").unwrap(), "pdf");
    }

    #[test]
    fn rejects_mismatched_unknown_and_truncated_signatures() {
        for (format, bytes) in [
            ("png", JPEG_MAGIC),
            ("jpg", PNG_MAGIC),
            ("gif", PNG_MAGIC),
            ("png", &PNG_MAGIC[..7]),
            ("jpg", &JPEG_MAGIC[..2]),
            ("png", &[][..]),
        ] {
            assert_eq!(
                image_extension(format, bytes).unwrap_err(),
                "Invalid image format or image data"
            );
        }
    }

    #[test]
    fn enforces_image_size_limit() {
        let mut bytes = vec![0; MAX_IMAGE_BYTES];
        bytes[..PNG_MAGIC.len()].copy_from_slice(PNG_MAGIC);
        assert_eq!(image_extension("png", &bytes).unwrap(), "png");

        bytes.push(0);
        assert_eq!(
            image_extension("png", &bytes).unwrap_err(),
            "Export image exceeds the size limit"
        );
    }

    #[test]
    fn builds_sanitized_export_file_names() {
        assert_eq!(
            export_file_name(Some("sample.pdf"), 1, "png"),
            "sample-page-1.png"
        );
        assert_eq!(
            export_file_name(Some("C:\\Docs\\Report.PDF"), 3, "jpg"),
            "Report-page-3.jpg"
        );
        assert_eq!(
            export_file_name(Some("M%C3%A4%C3%A4r%C3%A4ys.pdf"), 2, "png"),
            "Määräys-page-2.png"
        );
        assert_eq!(
            export_file_name(Some("..:bad*name?.pdf"), 4, "png"),
            "bad-name-page-4.png"
        );
        assert_eq!(export_file_name(Some(".pdf"), 1, "png"), "page-1.png");
        assert_eq!(export_file_name(None, 5, "jpg"), "page-5.jpg");
    }
}
