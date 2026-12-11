//! "Open in Fontaine" in Windows 11's top-level Explorer context menu.
//!
//! Windows 11 only shows packaged `IExplorerCommand` handlers in its new menu. This DLL is that
//! handler: Explorer loads it (through a COM surrogate) because the sparse package registers its
//! CLSID for files, folders and folder backgrounds. It lives next to `fontaine.exe` and launches it
//! with every selected path in one command line; Fontaine's single instance does the rest.

// LNK4104 asks for DllGetClassObject and DllCanUnloadNow to be exported PRIVATE (no import-library
// entry). Explorer finds them with GetProcAddress, which works either way.
#![allow(linker_messages)]

use std::ffi::c_void;
use std::sync::atomic::{AtomicPtr, Ordering};
use windows::Win32::Foundation::{
    CLASS_E_CLASSNOTAVAILABLE, CLASS_E_NOAGGREGATION, E_NOTIMPL, E_POINTER, HINSTANCE, HMODULE, MAX_PATH,
    S_FALSE,
};
use windows::Win32::System::Com::{CoTaskMemFree, IBindCtx, IClassFactory, IClassFactory_Impl};
use windows::Win32::System::LibraryLoader::GetModuleFileNameW;
use windows::Win32::System::SystemServices::DLL_PROCESS_ATTACH;
use windows::Win32::System::Threading::{
    CREATE_UNICODE_ENVIRONMENT, CreateProcessW, PROCESS_INFORMATION, STARTUPINFOW,
};
use windows::Win32::UI::Shell::{
    ECF_DEFAULT, ECS_ENABLED, IEnumExplorerCommand, IExplorerCommand, IExplorerCommand_Impl, IShellItemArray,
    SHStrDupW, SIGDN_FILESYSPATH,
};
use windows::core::{BOOL, GUID, HRESULT, IUnknown, Interface, PCWSTR, PWSTR, Ref, Result, implement};

/// Must match `Clsid` in `windows/package/AppxManifest.xml`.
const CLSID: GUID = GUID::from_u128(0x14B43902_DD81_4BF1_9A63_87ABF9791877);
const TITLE: &str = "Open in Fontaine";

static MODULE: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

#[unsafe(no_mangle)]
extern "system" fn DllMain(module: HINSTANCE, reason: u32, _reserved: *mut c_void) -> BOOL {
    if reason == DLL_PROCESS_ATTACH {
        MODULE.store(module.0, Ordering::Relaxed);
    }
    true.into()
}

/// `fontaine.exe` beside this DLL.
fn fontaine_exe() -> Option<String> {
    let mut buf = [0u16; MAX_PATH as usize * 4];
    let module = HMODULE(MODULE.load(Ordering::Relaxed));
    let n = unsafe { GetModuleFileNameW(Some(module), &mut buf) } as usize;
    if n == 0 || n >= buf.len() {
        return None;
    }
    let dll = String::from_utf16_lossy(&buf[..n]);
    let dir = std::path::Path::new(&dll).parent()?;
    Some(dir.join("fontaine.exe").to_string_lossy().into_owned())
}

fn co_string(s: &str) -> Result<PWSTR> {
    let wide: Vec<u16> = s.encode_utf16().chain(Some(0)).collect();
    unsafe { SHStrDupW(PCWSTR(wide.as_ptr())) }
}

/// File-system paths of the selection (a folder background arrives as the folder itself).
fn paths(items: &IShellItemArray) -> Vec<String> {
    let mut out = Vec::new();
    let count = unsafe { items.GetCount() }.unwrap_or(0);
    for i in 0..count {
        let Ok(item) = (unsafe { items.GetItemAt(i) }) else { continue };
        let Ok(name) = (unsafe { item.GetDisplayName(SIGDN_FILESYSPATH) }) else { continue };
        if let Ok(s) = unsafe { name.to_string() } {
            out.push(s);
        }
        unsafe { CoTaskMemFree(Some(name.0 as *const c_void)) };
    }
    out
}

/// Quotes one argument the way `CommandLineToArgvW` reads it back: backslashes are literal except
/// before a quote, so a run of them before a quote (or before the closing quote, as in `C:\`) is
/// doubled.
fn quote(arg: &str, out: &mut String) {
    out.push('"');
    let mut slashes = 0;
    for c in arg.chars() {
        match c {
            '\\' => slashes += 1,
            '"' => {
                out.extend(std::iter::repeat_n('\\', slashes * 2 + 1));
                out.push('"');
                slashes = 0;
                continue;
            }
            _ => {}
        }
        if c != '\\' {
            out.extend(std::iter::repeat_n('\\', slashes));
            slashes = 0;
            out.push(c);
        }
    }
    out.extend(std::iter::repeat_n('\\', slashes * 2));
    out.push('"');
}

fn command_line(exe: &str, args: &[String]) -> String {
    let mut s = String::new();
    quote(exe, &mut s);
    for a in args {
        s.push(' ');
        quote(a, &mut s);
    }
    s
}

fn launch(args: &[String]) -> Result<()> {
    let exe = fontaine_exe().ok_or_else(|| windows::core::Error::from(E_POINTER))?;
    let mut cmd: Vec<u16> = command_line(&exe, args).encode_utf16().chain(Some(0)).collect();
    let exe_w: Vec<u16> = exe.encode_utf16().chain(Some(0)).collect();
    let si = STARTUPINFOW { cb: size_of::<STARTUPINFOW>() as u32, ..Default::default() };
    let mut pi = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessW(
            PCWSTR(exe_w.as_ptr()),
            Some(PWSTR(cmd.as_mut_ptr())),
            None,
            None,
            false,
            CREATE_UNICODE_ENVIRONMENT,
            None,
            PCWSTR::null(),
            &si,
            &mut pi,
        )?;
        let _ = windows::Win32::Foundation::CloseHandle(pi.hThread);
        let _ = windows::Win32::Foundation::CloseHandle(pi.hProcess);
    }
    Ok(())
}

#[implement(IExplorerCommand)]
struct OpenCommand;

impl IExplorerCommand_Impl for OpenCommand_Impl {
    fn GetTitle(&self, _items: Ref<IShellItemArray>) -> Result<PWSTR> {
        co_string(TITLE)
    }

    fn GetIcon(&self, _items: Ref<IShellItemArray>) -> Result<PWSTR> {
        let exe = fontaine_exe().ok_or_else(|| windows::core::Error::from(E_NOTIMPL))?;
        co_string(&format!("{exe},0"))
    }

    fn GetToolTip(&self, _items: Ref<IShellItemArray>) -> Result<PWSTR> {
        Err(E_NOTIMPL.into())
    }

    fn GetCanonicalName(&self) -> Result<GUID> {
        Ok(CLSID)
    }

    fn GetState(&self, _items: Ref<IShellItemArray>, _ok_to_be_slow: BOOL) -> Result<u32> {
        Ok(ECS_ENABLED.0 as u32)
    }

    fn Invoke(&self, items: Ref<IShellItemArray>, _bind: Ref<IBindCtx>) -> Result<()> {
        let items = items.ok()?;
        let args = paths(items);
        if args.is_empty() {
            return Ok(());
        }
        launch(&args)
    }

    fn GetFlags(&self) -> Result<u32> {
        Ok(ECF_DEFAULT.0 as u32)
    }

    fn EnumSubCommands(&self) -> Result<IEnumExplorerCommand> {
        Err(E_NOTIMPL.into())
    }
}

#[implement(IClassFactory)]
struct Factory;

impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(&self, outer: Ref<IUnknown>, riid: *const GUID, object: *mut *mut c_void) -> Result<()> {
        if object.is_null() || riid.is_null() {
            return Err(E_POINTER.into());
        }
        unsafe { *object = std::ptr::null_mut() };
        if outer.is_some() {
            return Err(CLASS_E_NOAGGREGATION.into());
        }
        let cmd: IExplorerCommand = OpenCommand.into();
        unsafe { cmd.query(riid, object).ok() }
    }

    fn LockServer(&self, _lock: BOOL) -> Result<()> {
        Ok(())
    }
}

#[unsafe(no_mangle)]
extern "system" fn DllGetClassObject(clsid: *const GUID, riid: *const GUID, object: *mut *mut c_void) -> HRESULT {
    if clsid.is_null() || riid.is_null() || object.is_null() {
        return E_POINTER;
    }
    unsafe { *object = std::ptr::null_mut() };
    if unsafe { *clsid } != CLSID {
        return CLASS_E_CLASSNOTAVAILABLE;
    }
    let factory: IClassFactory = Factory.into();
    unsafe { factory.query(riid, object) }
}

/// The surrogate host decides when to unload; staying loaded is cheap and avoids races.
#[unsafe(no_mangle)]
extern "system" fn DllCanUnloadNow() -> HRESULT {
    S_FALSE
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quoting_round_trips_through_the_windows_parser() {
        let cases = [
            r"C:\Users\me\a.txt",
            r"C:\",
            r"C:\dir with spaces\",
            r#"odd"name.txt"#,
            r"\\server\share\x",
            r"a\\b",
        ];
        for c in cases {
            let line = command_line(r"C:\Program Files\Fontaine\fontaine.exe", &[c.to_string()]);
            let wide: Vec<u16> = line.encode_utf16().chain(Some(0)).collect();
            let mut n = 0;
            let argv = unsafe { windows::Win32::UI::Shell::CommandLineToArgvW(PCWSTR(wide.as_ptr()), &mut n) };
            let args: Vec<String> =
                (0..n as usize).map(|i| unsafe { (*argv.add(i)).to_string().unwrap() }).collect();
            assert_eq!(args, vec![r"C:\Program Files\Fontaine\fontaine.exe".to_string(), c.to_string()], "{line}");
        }
    }
}
