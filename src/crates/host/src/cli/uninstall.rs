//! The uninstaller's clean-up, run from the installed executable before the
//! uninstaller removes it. Client hooks this install put in go first; the
//! rest (client plugins, MCP entries, the HUD tools skill and saved
//! credentials) is what the user asked for, so it is a separate flag the
//! wizard only passes after the user agrees.
use agent_hud_runtime::hud_tools::{Places, CLIENTS};
use std::time::Duration;

pub(super) const FLAG: &str = "--uninstall-integrations";
const ALL: &str = "--all";

pub(super) fn entry(arguments: &[String]) -> Option<i32> {
    if arguments.get(1).map(String::as_str) != Some(FLAG) {
        return None;
    }
    Some(run(arguments
        .iter()
        .skip(1)
        .any(|argument| argument == ALL)))
}

fn run(all: bool) -> i32 {
    let executable = match std::env::current_exe() {
        Ok(executable) => executable,
        Err(error) => {
            eprintln!("The installed executable is unavailable: {error}");
            return 1;
        }
    };
    let home = match agent_hud_runtime::home_directory() {
        Ok(home) => home,
        Err(error) => {
            eprintln!("The user's home directory is unavailable: {error}");
            return 1;
        }
    };
    let mut failed = false;
    let context = agent_hud_runtime::hooks::InstallContext {
        home: home.clone(),
        environment: std::env::vars().collect(),
        executable: executable.clone(),
        canonical_executable: Some(executable),
    };
    // Only the entries Agent HUD wrote are taken out; every client's other
    // settings stay as its user has them.
    if let Err(error) = agent_hud_runtime::hooks::remove_client_hooks(context) {
        eprintln!("Client hooks were not removed: {error}");
        failed = true;
    }
    if all {
        let places = Places::current(&home);
        for client in CLIENTS {
            if let Err(error) = client.remove_skill(&places) {
                eprintln!("The {} skill was not removed: {error}", client.name());
                failed = true;
            }
            match client.command() {
                Some(_) => {
                    if let Some(command) = crate::mcp_clients::executable(client.id(), &home) {
                        if let Err(error) = crate::mcp_clients::run_client(
                            &command,
                            &crate::mcp_clients::remove_args(client),
                            &home,
                            Duration::from_secs(15),
                        ) {
                            eprintln!("The {} MCP entry was not removed: {error}", client.name());
                        }
                    }
                }
                None => {
                    if let Err(error) = client.set_server(&places, None) {
                        eprintln!("The {} MCP entry was not removed: {error}", client.name());
                        failed = true;
                    }
                }
            }
        }
        // The two plugin channels live in the app's data folder and are
        // emptied by their own owners, so no check-in or question is left.
        if let Err(error) = crate::claude_plugin::uninstall_installed() {
            eprintln!("The Claude Code plugin was not removed: {error}");
            failed = true;
        }
        if let Err(error) = crate::deepseek_plugin::uninstall_installed() {
            eprintln!("The DeepSeek Harness plugin was not removed: {error}");
            failed = true;
        }
        // LAN and phone credentials are named by hashes the uninstaller
        // cannot recompute, so every Agent HUD entry the host can enumerate
        // is removed by prefix.
        match crate::system::forget_credentials() {
            Ok(removed) => eprintln!("Removed {removed} saved Agent HUD credentials"),
            Err(error) => {
                eprintln!("Saved credentials were not removed: {error}");
                failed = true;
            }
        }
    }
    if failed {
        1
    } else {
        0
    }
}
