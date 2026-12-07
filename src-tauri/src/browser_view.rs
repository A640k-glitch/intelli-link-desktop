//! Native browser views for the in-app browser pane.
//!
//! Each browser tab is a child WebView2 of the main window, drawn over the
//! pane's box. Unlike an <iframe>, it loads sites that refuse to be framed and
//! keeps their cookies, so sign-ins last. Remote pages get no IPC: the app's
//! capability only covers its own local origin.
//!
//! The frontend (src/browser-views.js) decides when to open, place, show, hide
//! and close views. Page loads, titles and pop-ups come back to the main
//! webview as `browser-view` events.

use serde_json::json;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl, Window};

const MAIN: &str = "main";
const EVENT: &str = "browser-view";

fn view_label(id: &str) -> Result<String, String> {
    let valid = !id.is_empty()
        && id.len() <= 64
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if !valid {
        return Err("Invalid browser tab id.".into());
    }
    Ok(format!("browser-{id}"))
}

fn web_url(raw: &str) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|error| format!("Not a web address: {error}"))?;
    match url.scheme() {
        "http" | "https" => Ok(url),
        other => Err(format!("The in-app browser opens http and https pages, not {other}: links.")),
    }
}

fn find_view(window: &Window, id: &str) -> Result<Webview, String> {
    window
        .app_handle()
        .get_webview(&view_label(id)?)
        .ok_or_else(|| "That browser tab is not open.".into())
}

fn place_view(view: &Webview, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
    view.set_position(LogicalPosition::new(x, y)).map_err(|error| error.to_string())?;
    view.set_size(LogicalSize::new(width.max(1.0), height.max(1.0)))
        .map_err(|error| error.to_string())
}

// Commands that create or touch child webviews are async: a sync command runs
// on the main thread, and add_child waits on it, which deadlocks on Windows.

#[tauri::command]
pub async fn browser_view_open(
    window: Window,
    id: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let target = web_url(&url)?;
    if let Ok(view) = find_view(&window, &id) {
        view.navigate(target).map_err(|error| error.to_string())?;
        place_view(&view, x, y, width, height)?;
        return view.show().map_err(|error| error.to_string());
    }

    let app = window.app_handle().clone();
    let (load_id, title_id, popup_id) = (id.clone(), id.clone(), id.clone());
    let (title_app, popup_app) = (app.clone(), app.clone());
    let builder = WebviewBuilder::new(view_label(&id)?, WebviewUrl::External(target))
        .on_navigation(|url| matches!(url.scheme(), "http" | "https" | "about" | "blob"))
        .on_page_load(move |view, payload| {
            let kind = match payload.event() {
                PageLoadEvent::Started => "started",
                PageLoadEvent::Finished => "finished",
            };
            let _ = view.app_handle().emit_to(
                MAIN,
                EVENT,
                json!({ "id": load_id, "kind": kind, "url": payload.url().as_str() }),
            );
        })
        .on_document_title_changed(move |_view, title| {
            let _ = title_app.emit_to(MAIN, EVENT, json!({ "id": title_id, "kind": "title", "title": title }));
        })
        // Pop-ups and target=_blank links open as a new tab in the pane.
        .on_new_window(move |url, _features| {
            let _ = popup_app.emit_to(MAIN, EVENT, json!({ "id": popup_id, "kind": "popup", "url": url.as_str() }));
            NewWindowResponse::Deny
        });

    window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(width.max(1.0), height.max(1.0)),
        )
        .map(|_| ())
        .map_err(|error| format!("Could not open the page: {error}"))
}

#[tauri::command]
pub async fn browser_view_place(
    window: Window,
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    place_view(&find_view(&window, &id)?, x, y, width, height)
}

#[tauri::command]
pub async fn browser_view_set_visible(window: Window, id: String, visible: bool) -> Result<(), String> {
    let view = find_view(&window, &id)?;
    if visible { view.show() } else { view.hide() }.map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn browser_view_navigate(window: Window, id: String, url: String) -> Result<(), String> {
    find_view(&window, &id)?
        .navigate(web_url(&url)?)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn browser_view_reload(window: Window, id: String) -> Result<(), String> {
    find_view(&window, &id)?.reload().map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn browser_view_go(window: Window, id: String, delta: i32) -> Result<(), String> {
    let delta = delta.clamp(-50, 50);
    find_view(&window, &id)?
        .eval(format!("history.go({delta})"))
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn browser_view_close(window: Window, id: String) -> Result<(), String> {
    match find_view(&window, &id) {
        Ok(view) => view.close().map_err(|error| error.to_string()),
        Err(_) => Ok(()),
    }
}
