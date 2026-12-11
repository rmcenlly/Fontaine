//! Integrated terminal: shells on a pseudo-console (ConPTY on Windows, through `portable-pty`).
//!
//! Each terminal is a shell process attached to a pty. Output is read on its own thread and sent
//! to the webview as raw bytes over a `Channel` (xterm.js decodes UTF-8 itself, including
//! sequences split across reads). Keystrokes come back through `terminal_write`, size changes
//! through `terminal_resize`.
//!
//! Ending: on Windows the pty's output pipe doesn't close when the shell exits, only when the pty
//! is closed. So a waiter thread blocks on the child, then drops the pty; the reader drains what's
//! left, sees end of file, and sends the exit code. Killing a terminal kills the child and takes
//! the same path. Terminals are not restored across restarts: the shells die with the app.
//!
//! Dying with the app: every shell joins one job object that kills its processes when its last
//! handle closes. Fontaine holds that handle until it exits, so a quit, a crash or a forced kill
//! all end the shells and whatever they started (Windows otherwise leaves them running, holding
//! their working folders).

use parking_lot::Mutex;
use portable_pty::{ChildKiller, CommandBuilder, MasterPty, PtySize, native_pty_system};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use tauri::State;
use tauri::ipc::{Channel, InvokeResponseBody};

struct Term {
    /// Dropped when the shell exits (or on kill), which closes the pty and ends the reader.
    master: Option<Box<dyn MasterPty + Send>>,
    writer: Option<Box<dyn Write + Send>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
}

#[derive(Default)]
pub struct Terminals {
    next: AtomicU32,
    map: Arc<Mutex<HashMap<u32, Term>>>,
}

impl Drop for Terminals {
    fn drop(&mut self) {
        for (_, mut t) in self.map.lock().drain() {
            let _ = t.killer.kill();
        }
    }
}

/// A shell the user can pick. `id` is what `terminalShell` in settings stores.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Shell {
    pub id: String,
    pub name: String,
    pub path: String,
    pub args: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TerminalExit {
    pub code: Option<u32>,
}

fn on_path(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(exe)).find(|p| p.is_file())
}

fn shell(id: &str, name: &str, path: PathBuf, args: &[&str]) -> Shell {
    Shell {
        id: id.into(),
        name: name.into(),
        path: path.to_string_lossy().into_owned(),
        args: args.iter().map(|a| a.to_string()).collect(),
    }
}

/// Shells found on this machine, in default order: PowerShell 7, Windows PowerShell, Command
/// Prompt, Git Bash, WSL.
#[cfg(windows)]
pub fn detect_shells() -> Vec<Shell> {
    let mut out = Vec::new();
    let pf = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
    let sys = std::env::var_os("SystemRoot").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
    if let Some(p) = on_path("pwsh.exe").or_else(|| Some(pf.join(r"PowerShell\7\pwsh.exe")).filter(|p| p.is_file())) {
        out.push(shell("pwsh", "PowerShell", p, &["-NoLogo"]));
    }
    let winps = sys.join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
    if winps.is_file() {
        out.push(shell("powershell", "Windows PowerShell", winps, &["-NoLogo"]));
    }
    let cmd = std::env::var_os("ComSpec").map(PathBuf::from).unwrap_or_else(|| sys.join(r"System32\cmd.exe"));
    if cmd.is_file() {
        out.push(shell("cmd", "Command Prompt", cmd, &[]));
    }
    let bash = pf.join(r"Git\bin\bash.exe");
    if bash.is_file() {
        out.push(shell("gitbash", "Git Bash", bash, &["--login", "-i"]));
    }
    let wsl = sys.join(r"System32\wsl.exe");
    if wsl.is_file() {
        out.push(shell("wsl", "WSL", wsl, &[]));
    }
    out
}

/// Shells found on this machine: the login shell (`$SHELL`) first, then zsh, bash, fish and sh,
/// each started as a login shell so it reads the user's profile, as Terminal.app does.
#[cfg(not(windows))]
pub fn detect_shells() -> Vec<Shell> {
    let mut paths: Vec<PathBuf> = Vec::new();
    if let Some(sh) = std::env::var_os("SHELL").map(PathBuf::from).filter(|p| p.is_file()) {
        paths.push(sh);
    }
    for name in ["zsh", "bash", "fish", "sh"] {
        let found = on_path(name).or_else(|| Some(PathBuf::from("/bin").join(name)).filter(|p| p.is_file()));
        if let Some(p) = found {
            if !paths.iter().any(|q| q.file_name() == p.file_name()) {
                paths.push(p);
            }
        }
    }
    paths
        .into_iter()
        .map(|p| {
            let id = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            shell(&id, &id, p, &["-l"])
        })
        .collect()
}

/// The shell for `preferred` (an id from `detect_shells`, or a path to an executable), falling
/// back to the first detected one.
fn pick_shell(preferred: Option<&str>, shells: &[Shell]) -> Option<Shell> {
    if let Some(p) = preferred.filter(|p| !p.is_empty()) {
        if let Some(s) = shells.iter().find(|s| s.id == p) {
            return Some(s.clone());
        }
        let path = Path::new(p);
        if path.is_file() {
            let name = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
            return Some(Shell { id: p.into(), name, path: p.into(), args: vec![] });
        }
    }
    shells.first().cloned()
}

#[tauri::command]
pub fn terminal_shells() -> Vec<Shell> {
    detect_shells()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Spawned {
    pub id: u32,
    pub shell: Shell,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn terminal_spawn(
    terms: State<'_, Terminals>,
    shell: Option<String>,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    on_data: Channel<InvokeResponseBody>,
    on_exit: Channel<TerminalExit>,
) -> Result<Spawned, String> {
    let shells = detect_shells();
    let sh = pick_shell(shell.as_deref(), &shells).ok_or("No shell found (looked for pwsh, powershell and cmd).")?;
    spawn(&terms, sh, cwd, cols, rows, move |bytes| on_data.send(InvokeResponseBody::Raw(bytes)).is_ok(), move |code| {
        let _ = on_exit.send(TerminalExit { code });
    })
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 }
}

/// Starts `sh` on a new pty. `on_data` gets output (returning false stops reading: the webview is
/// gone); `on_exit` runs once, after the last output.
fn spawn(
    terms: &Terminals,
    sh: Shell,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    mut on_data: impl FnMut(Vec<u8>) -> bool + Send + 'static,
    on_exit: impl FnOnce(Option<u32>) + Send + 'static,
) -> Result<Spawned, String> {
    let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| e.to_string())?;
    let mut cmd = CommandBuilder::new(&sh.path);
    cmd.args(&sh.args);
    let dir = cwd.map(PathBuf::from).filter(|d| d.is_dir()).or_else(|| std::env::var_os("USERPROFILE").map(PathBuf::from));
    if let Some(d) = dir {
        cmd.cwd(d);
    }
    // Fontaine's own switches (bench, isolated profile, single instance) mustn't leak into a
    // `fontaine` started from the terminal.
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().to_ascii_uppercase().starts_with("FONTAINE_") {
            cmd.env_remove(k);
        }
    }
    cmd.env("TERM_PROGRAM", "Fontaine");
    cmd.env("COLORTERM", "truecolor");
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("Couldn't start {}: {e}", sh.name))?;
    drop(pair.slave);
    #[cfg(windows)]
    if let Some(pid) = child.process_id() {
        job::adopt(pid);
    }
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let killer = child.clone_killer();

    let id = terms.next.fetch_add(1, Ordering::Relaxed) + 1;
    terms.map.lock().insert(id, Term { master: Some(pair.master), writer: Some(writer), killer });

    let code = Arc::new(Mutex::new(None::<u32>));
    let map = terms.map.clone();
    let code_w = code.clone();
    std::thread::Builder::new()
        .name(format!("terminal-{id}-wait"))
        .spawn(move || {
            let status = child.wait().ok().map(|s| s.exit_code());
            *code_w.lock() = status;
            // Closing the pty is what lets the reader reach end of file (see the module docs).
            // Taken out under the lock, dropped outside it: closing can block until the reader
            // has drained the last output, and the reader needs the lock to finish.
            let parts = map.lock().get_mut(&id).map(|t| (t.writer.take(), t.master.take()));
            drop(parts);
        })
        .map_err(|e| e.to_string())?;

    let map = terms.map.clone();
    std::thread::Builder::new()
        .name(format!("terminal-{id}-read"))
        .spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if !on_data(buf[..n].to_vec()) {
                            break;
                        }
                    }
                }
            }
            map.lock().remove(&id);
            on_exit(*code.lock());
        })
        .map_err(|e| e.to_string())?;

    Ok(Spawned { id, shell: sh })
}

#[tauri::command]
pub fn terminal_write(terms: State<'_, Terminals>, id: u32, data: String) -> Result<(), String> {
    let mut map = terms.map.lock();
    let w = map.get_mut(&id).and_then(|t| t.writer.as_mut()).ok_or("terminal has exited")?;
    w.write_all(data.as_bytes()).and_then(|_| w.flush()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn terminal_resize(terms: State<'_, Terminals>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let map = terms.map.lock();
    if let Some(m) = map.get(&id).and_then(|t| t.master.as_ref()) {
        m.resize(size(cols, rows)).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Kills the shell and closes its pty (closing alone ends anything still attached to it). The
/// kill's result is ignored: portable-pty reports a successful TerminateProcess as an error.
#[tauri::command]
pub fn terminal_kill(terms: State<'_, Terminals>, id: u32) {
    let parts = terms.map.lock().get_mut(&id).map(|t| {
        let _ = t.killer.kill();
        (t.writer.take(), t.master.take())
    });
    drop(parts); // outside the lock, as in the waiter
}

/// The kill-on-close job every shell joins (see the module docs).
#[cfg(windows)]
mod job {
    use std::sync::OnceLock;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
    };
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    struct Job(HANDLE);
    // SAFETY: a job handle is a kernel handle, usable from any thread.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    /// Created on first use and never closed: closing it is what kills the shells, at exit.
    static JOB: OnceLock<Option<Job>> = OnceLock::new();

    pub(super) fn handle() -> Option<HANDLE> {
        JOB.get_or_init(|| unsafe {
            let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if h.is_null() {
                return None;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                h,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                CloseHandle(h);
                return None;
            }
            Some(Job(h))
        })
        .as_ref()
        .map(|j| j.0)
    }

    /// Puts a process (and so everything it starts from now on) in the job.
    pub(super) fn adopt(pid: u32) -> bool {
        let Some(job) = handle() else { return false };
        unsafe {
            let p = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if p.is_null() {
                return false;
            }
            let ok = AssignProcessToJobObject(job, p) != 0;
            CloseHandle(p);
            ok
        }
    }
}

// The tests drive cmd.exe and the job object, so they're Windows-only.
#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    fn cmd_shell() -> Shell {
        detect_shells().into_iter().find(|s| s.id == "cmd").expect("cmd.exe")
    }

    /// Spawns cmd, returns (terminals, id, output receiver, exit receiver).
    fn start(args: &[&str]) -> (Terminals, u32, mpsc::Receiver<Vec<u8>>, mpsc::Receiver<Option<u32>>) {
        let terms = Terminals::default();
        let (dtx, drx) = mpsc::channel();
        let (etx, erx) = mpsc::channel();
        let mut sh = cmd_shell();
        sh.args = args.iter().map(|a| a.to_string()).collect();
        let s = spawn(&terms, sh, None, 80, 24, move |b| dtx.send(b).is_ok(), move |c| {
            let _ = etx.send(c);
        })
        .unwrap();
        (terms, s.id, drx, erx)
    }

    fn read_until(rx: &mpsc::Receiver<Vec<u8>>, needle: &str) -> String {
        let mut all = String::new();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while !all.contains(needle) {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            match rx.recv_timeout(left) {
                Ok(b) => all.push_str(&String::from_utf8_lossy(&b)),
                Err(_) => panic!("timed out waiting for {needle:?}; got {all:?}"),
            }
        }
        all
    }

    #[test]
    fn shells_join_the_kill_on_close_job() {
        use windows_sys::Win32::System::JobObjects::IsProcessInJob;
        use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        let mut child = std::process::Command::new("cmd").args(["/c", "ping -n 3 127.0.0.1 >nul"]).spawn().unwrap();
        assert!(job::adopt(child.id()));
        let mut inside = 0;
        unsafe {
            let p = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, child.id());
            IsProcessInJob(p, job::handle().unwrap(), &mut inside);
            windows_sys::Win32::Foundation::CloseHandle(p);
        }
        let _ = child.kill();
        let _ = child.wait();
        assert_ne!(inside, 0);
    }

    #[test]
    fn detects_cmd_and_prefers_by_id_or_path() {
        let shells = detect_shells();
        assert!(shells.iter().any(|s| s.id == "cmd"));
        assert_eq!(pick_shell(Some("cmd"), &shells).unwrap().id, "cmd");
        assert_eq!(pick_shell(Some("nope"), &shells), shells.first().cloned());
        let cmd = cmd_shell();
        assert_eq!(pick_shell(Some(&cmd.path), &shells).unwrap().path, cmd.path);
    }

    fn writer(terms: &Terminals, id: u32) -> impl Fn(&str) + '_ {
        move |s: &str| {
            let mut m = terms.map.lock();
            let w = m.get_mut(&id).unwrap().writer.as_mut().unwrap();
            w.write_all(s.as_bytes()).unwrap();
            w.flush().unwrap();
        }
    }

    /// ConPTY opens by asking where the cursor is (DSR, `ESC[6n`) and waits for the answer before
    /// the shell runs; xterm.js answers it in the app.
    fn answer_cursor_query(out: &mpsc::Receiver<Vec<u8>>, w: &impl Fn(&str)) {
        read_until(out, "\x1b[6n");
        w("\x1b[1;1R");
    }

    #[test]
    fn round_trip_through_the_pty() {
        let (terms, id, out, exit) = start(&["/Q", "/K"]);
        let w = writer(&terms, id);
        answer_cursor_query(&out, &w);
        w("echo fontaine-%COMSPEC:~1,1%-ok\r");
        // The shell expanded the variable, so this came back from cmd, not from the echo of input.
        let got = read_until(&out, "fontaine-:-ok");
        assert!(got.contains("fontaine-:-ok"));
        // Resizing a live pty works.
        terms.map.lock().get(&id).unwrap().master.as_ref().unwrap().resize(size(120, 40)).unwrap();
        w("exit 7\r");
        assert_eq!(exit.recv_timeout(Duration::from_secs(10)).unwrap(), Some(7));
        assert!(terms.map.lock().is_empty());
    }

    #[test]
    fn kill_ends_the_terminal() {
        let (terms, id, out, exit) = start(&["/Q", "/K"]);
        answer_cursor_query(&out, &writer(&terms, id));
        std::thread::sleep(Duration::from_millis(300));
        // portable-pty reports a successful TerminateProcess as an error ("operation completed
        // successfully"), so the result says nothing; the exit below is the check.
        let _ = terms.map.lock().get_mut(&id).unwrap().killer.kill();
        exit.recv_timeout(Duration::from_secs(10)).expect("exit after kill");
        assert!(terms.map.lock().is_empty());
    }

    /// Closing a terminal straight after opening it, before anything answered ConPTY's cursor
    /// query, must not hang.
    #[test]
    fn kill_before_the_cursor_query_is_answered() {
        let (terms, id, _out, exit) = start(&["/Q", "/K"]);
        // portable-pty reports a successful TerminateProcess as an error ("operation completed
        // successfully"), so the result says nothing; the exit below is the check.
        let _ = terms.map.lock().get_mut(&id).unwrap().killer.kill();
        exit.recv_timeout(Duration::from_secs(10)).expect("exit after early kill");
    }
}
