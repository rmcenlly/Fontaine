//! Fontaine core. Rust does all file system, search, git and parsing work; the webview renders.

mod acquire;
mod bench;
mod fs;
mod inquire;
mod jobs;
mod git;
mod html;
mod launch;
mod pdf;
mod markdown;
mod state;
mod store;
mod terminal;
mod theme;
mod workspace;

use tauri::Manager;

/// Called by the frontend after its first paint. The window starts hidden so the user never sees
/// an unstyled frame; showing it here is also the cold-start measurement point.
#[tauri::command]
fn app_ready(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    marks: Option<serde_json::Value>,
) {
    let _ = window.show();
    // Bench, smoke and screenshot runs must not take the keyboard from whatever the user is doing,
    // nor cover it: they go behind every other window (screenshots use PrintWindow, which draws a
    // covered window anyway).
    if bench::config().is_none() {
        let _ = window.set_focus();
    } else {
        send_to_back(&window);
    }
    if bench::on_ready(marks) {
        // Startup runs exit cleanly so the next launch does not pay for WebView2 crash recovery.
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            app.exit(0);
        });
    }
}

#[cfg(windows)]
fn send_to_back(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos};
    if let Ok(hwnd) = window.hwnd() {
        unsafe { SetWindowPos(hwnd.0 as _, HWND_BOTTOM, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) };
    }
}

#[cfg(not(windows))]
fn send_to_back(_window: &tauri::WebviewWindow) {}

#[tauri::command]
fn quit(app: tauri::AppHandle) {
    app.exit(0);
}

/// The main window is declared in tauri.conf.json (`create: false`) and built here, so bench runs
/// can try alternative WebView2 browser arguments via `FONTAINE_BENCH_WEBVIEW_ARGS` without a rebuild.
fn create_main_window(app: &tauri::App) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .expect("main window config");
    let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?;
    if bench::config().is_some() {
        builder = builder.focused(false).focusable(false);
        if let Ok(args) = std::env::var("FONTAINE_BENCH_WEBVIEW_ARGS") {
            builder = builder.additional_browser_args(&args);
        }
    }
    builder.build()?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    bench::mark_process_start();
    // DLLs load from the app's folder and System32 only, never from PATH. Without this, a library
    // loaded by name (portable-pty's optional conpty.dll, for one) is taken from whatever program's
    // folder is first on PATH: another app's console host at best, a planted DLL at worst.
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::LibraryLoader::{LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, SetDefaultDllDirectories};
        SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
    }
    // Managed before any plugin: a hand-off can arrive before `setup` runs.
    let mut builder = tauri::Builder::default().manage(launch::PendingLaunches::new());
    // Must be the first plugin: it decides before anything else starts whether this process
    // hands its paths to an already running Fontaine and exits.
    if launch::wants_single_instance() {
        builder = builder.plugin(tauri_plugin_single_instance::init(launch::on_second_instance));
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            app.manage(state::DataDir::resolve(&handle));
            app.manage(fs::watch::FileWatcher::new(handle));
            app.manage(jobs::Jobs::default());
            app.manage(git::GitState::default());
            app.manage(workspace::Workspace::default());
            app.manage(acquire::AcquireMatcher::default());
            app.manage(terminal::Terminals::default());
            create_main_window(app)?;
            bench::mark_setup_done();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_ready,
            launch::launch_paths,
            markdown::markdown_render,
            html::html_render,
            html::live_preview_open,
            html::live_preview_reload,
            pdf::pdf_read,
            markdown::preview_allow_dir,
            markdown::open_external,
            launch::launch_take_pending,
            quit,
            fs::open_file,
            fs::save_file,
            fs::copy_file,
            fs::stat_file,
            fs::watch::watch_file,
            fs::watch::unwatch_file,
            state::load_json,
            state::save_json,
            state::data_file_path,
            jobs::cancel_job,
            workspace::open_workspace,
            workspace::set_workspace_filters,
            workspace::close_workspace,
            workspace::workspace_status,
            workspace::list_dir,
            workspace::git_head,
            git::git_repo,
            git::git_status,
            git::git_show,
            git::git_stage,
            git::git_unstage,
            git::git_discard,
            git::git_set_index,
            git::git_commit,
            git::git_last_message,
            git::git_branches,
            git::git_switch,
            git::git_stash_list,
            git::git_stash,
            git::git_stash_show,
            git::git_init,
            git::remote::git_remote,
            workspace::ops::create_file,
            workspace::ops::create_dir,
            workspace::ops::rename_path,
            workspace::ops::delete_paths,
            acquire::acquire_query,
            inquire::inquire_search,
            inquire::inquire_replace_preview,
            inquire::inquire_replace,
            store::store_read,
            store::store_write,
            store::store_delete,
            store::store_list,
            terminal::terminal_shells,
            terminal::terminal_spawn,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_kill,
            theme::theme_load,
            theme::theme_import,
            theme::theme_list,
            theme::theme_remove,
            bench::bench_config,
            bench::bench_report,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Fontaine");
}
