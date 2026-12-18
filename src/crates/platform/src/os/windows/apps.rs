//! Running applications, by the desktop application the agents' descriptors
//! name. Windows has no bundle registry to ask, so an identifier becomes the
//! application names its agents give, and the app runs while one of its own
//! executables owns a visible top-level window.
use std::{collections::HashSet, ffi::c_void};

type Window = *mut c_void;
type Handle = *mut c_void;

/// The Claude desktop app's identifier is also named directly by navigation,
/// whose descriptor gives only the application's name.
const CLAUDE_DESKTOP: &str = "com.anthropic.claudefordesktop";
/// GW_OWNER; an owned window is a tool or dialog of another app.
const GW_OWNER: u32 = 4;
/// SW_RESTORE
const SW_RESTORE: i32 = 9;
const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
const INVALID_HANDLE_VALUE: isize = -1;

#[link(name = "user32")]
unsafe extern "system" {
    fn EnumWindows(callback: unsafe extern "system" fn(Window, isize) -> i32, data: isize) -> i32;
    fn IsWindowVisible(window: Window) -> i32;
    fn IsIconic(window: Window) -> i32;
    fn GetWindow(window: Window, command: u32) -> Window;
    fn GetWindowThreadProcessId(window: Window, process: *mut u32) -> u32;
    fn ShowWindow(window: Window, command: i32) -> i32;
    fn SetForegroundWindow(window: Window) -> i32;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateToolhelp32Snapshot(flags: u32, process: u32) -> Handle;
    fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
    fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
}

/// PROCESSENTRY32W; `sz_exe_file` is the image name, not a path.
#[repr(C)]
#[derive(Clone, Copy)]
struct ProcessEntry32W {
    dw_size: u32,
    cnt_usage: u32,
    th32_process_id: u32,
    th32_default_heap_id: usize,
    th32_module_id: u32,
    cnt_threads: u32,
    th32_parent_process_id: u32,
    pc_pri_class_base: i32,
    dw_flags: u32,
    sz_exe_file: [u16; 260],
}

impl Default for ProcessEntry32W {
    fn default() -> Self {
        Self {
            dw_size: size_of::<Self>() as u32,
            cnt_usage: 0,
            th32_process_id: 0,
            th32_default_heap_id: 0,
            th32_module_id: 0,
            cnt_threads: 0,
            th32_parent_process_id: 0,
            pc_pri_class_base: 0,
            dw_flags: 0,
            sz_exe_file: [0; 260],
        }
    }
}

/// The executables whose windows belong to this identifier: the application
/// names of the agents that give it, else the Claude desktop app's own.
fn executables(bundle_id: &str) -> Vec<String> {
    let mut names: Vec<String> = agent_hud_agents::ALL
        .iter()
        .filter(|agent| {
            agent
                .discovery
                .bundles
                .iter()
                .any(|bundle| *bundle == bundle_id)
        })
        .flat_map(|agent| agent.discovery.apps.iter())
        .map(|name| format!("{name}.exe"))
        .collect();
    if names.is_empty() && bundle_id == CLAUDE_DESKTOP {
        names.push("Claude.exe".into());
    }
    names
}

fn image_name(file: &[u16]) -> String {
    let length = file
        .iter()
        .position(|unit| *unit == 0)
        .unwrap_or(file.len());
    String::from_utf16_lossy(&file[..length])
}

/// The processes running one of `executables`, from one process snapshot.
fn processes(executables: &[String]) -> HashSet<u32> {
    let mut pids = HashSet::new();
    if executables.is_empty() {
        return pids;
    }
    // SAFETY: the snapshot handle is closed before returning, and the entry is
    // sized as Process32FirstW/NextW require.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot.is_null() || snapshot as isize == INVALID_HANDLE_VALUE {
            return pids;
        }
        let mut entry = ProcessEntry32W::default();
        let mut more = Process32FirstW(snapshot, &mut entry) != 0;
        while more {
            let name = image_name(&entry.sz_exe_file);
            if executables
                .iter()
                .any(|executable| name.eq_ignore_ascii_case(executable))
            {
                pids.insert(entry.th32_process_id);
            }
            more = Process32NextW(snapshot, &mut entry) != 0;
        }
        CloseHandle(snapshot);
    }
    pids
}

struct Candidates {
    processes: HashSet<u32>,
    windows: Vec<Window>,
}

unsafe extern "system" fn collect_window(window: Window, data: isize) -> i32 {
    // SAFETY: `data` is the live `Candidates` the enumeration was started with,
    // which outlives every callback.
    let candidates = unsafe { &mut *(data as *mut Candidates) };
    if unsafe { IsWindowVisible(window) } == 0 || !unsafe { GetWindow(window, GW_OWNER) }.is_null() {
        return 1;
    }
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    if candidates.processes.contains(&pid) {
        candidates.windows.push(window);
    }
    1
}

/// The visible top-level windows of this identifier's processes.
fn windows_of(bundle_id: &str) -> Vec<Window> {
    let processes = processes(&executables(bundle_id));
    if processes.is_empty() {
        return Vec::new();
    }
    let mut candidates = Candidates {
        processes,
        windows: Vec::new(),
    };
    // SAFETY: the callback only touches the candidates it is given, and
    // EnumWindows returns after the last callback.
    if unsafe {
        EnumWindows(
            collect_window,
            (&mut candidates as *mut Candidates<'_>) as isize,
        )
    } == 0
    {
        return Vec::new();
    }
    candidates.windows
}

pub(crate) fn app_running(bundle_id: &str) -> bool {
    !windows_of(bundle_id).is_empty()
}

pub(crate) fn activate_app(bundle_id: &str) -> bool {
    let windows = windows_of(bundle_id);
    // A window already on screen keeps its arrangement; otherwise restore the
    // first one, as the Dock and the taskbar do.
    let window = windows
        .iter()
        .copied()
        .find(|window| unsafe { IsIconic(*window) } == 0)
        .or_else(|| windows.first().copied());
    let Some(window) = window else {
        return false;
    };
    // SAFETY: the window handle came from EnumWindows in this call, and
    // restoring or raising a window never transfers ownership.
    unsafe {
        if IsIconic(window) != 0 {
            ShowWindow(window, SW_RESTORE);
        }
        SetForegroundWindow(window) != 0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_identifier_resolves_to_its_applications_executables() {
        assert_eq!(executables("com.openai.codex"), ["Codex.exe", "ChatGPT.exe"]);
        assert_eq!(
            executables("com.todesktop.230313mzl4w4u92"),
            ["Cursor.exe"]
        );
        // Navigation names the Claude desktop app's identifier directly.
        assert_eq!(executables(CLAUDE_DESKTOP), ["Claude.exe"]);
        assert!(executables("app.agenthud.unknown").is_empty());
    }

    #[test]
    fn an_image_name_is_the_executable_without_its_zeros() {
        let mut file = [0u16; 260];
        for (slot, unit) in file.iter_mut().zip("Codex.exe".encode_utf16()) {
            *slot = unit;
        }
        assert_eq!(image_name(&file), "Codex.exe");
        assert_eq!(image_name(&[0; 260]), "");
    }
}
