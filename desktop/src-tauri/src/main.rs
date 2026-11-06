// Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use serde::Serialize;
use std::{io::{BufRead, BufReader}, process::{Child, Command, Stdio}, sync::{Mutex, mpsc}, time::Duration};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Serialize)]
struct Connection { endpoint: String, token: String }
struct Runtime { child: Mutex<Option<Child>>, connection: Connection }

#[tauri::command]
fn connection(state: State<Runtime>) -> Connection { state.connection.clone() }

#[tauri::command]
fn app_version(app: tauri::AppHandle) -> String { app.package_info().version.to_string() }

#[tauri::command]
fn open_latest_release() -> Result<(), String> {
	Command::new("open").arg("https://github.com/annanay25/vscode/releases/latest").spawn()
		.map(|_| ()).map_err(|error| error.to_string())
}

#[tauri::command]
fn open_agni_login(url: String) -> Result<(), String> {
	if !url.starts_with("https://agni-agent.web.app/?") || url.contains('#') || !url.contains("code_challenge_method=S256") || !url.contains("code_challenge=") || !url.contains("state=") || !url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A") { return Err("Invalid Agni sign-in URL.".into()); }
	Command::new("open").arg(url).spawn()
		.map(|_| ()).map_err(|error| error.to_string())
}

#[tauri::command]
async fn choose_folder(app: tauri::AppHandle) -> Result<Option<String>, String> {
	tauri::async_runtime::spawn_blocking(move || {
		app.dialog().file().set_title("Open a Project").blocking_pick_folder()
			.map(|path| path.into_path().map(|p| p.to_string_lossy().to_string()).map_err(|e| e.to_string())).transpose()
	}).await.map_err(|e| e.to_string())?
}

fn main() {
	let app = tauri::Builder::default()
		.plugin(tauri_plugin_dialog::init())
		.plugin(tauri_plugin_process::init())
		.plugin(tauri_plugin_updater::Builder::new().build())
		.invoke_handler(tauri::generate_handler![connection, choose_folder, app_version, open_latest_release, open_agni_login])
		.setup(|app| {
			let resource = app.path().resource_dir()?.join("resources");
			let data = app.path().app_data_dir()?;
			std::fs::create_dir_all(&data)?;
			let token = uuid::Uuid::new_v4().to_string();
			let log = std::fs::OpenOptions::new().create(true).append(true).open(data.join("runtime.log"))?;
			let mut paths = vec![resource.join("bin")];
			paths.extend(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()));
			paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(std::path::PathBuf::from));
			let mut child = Command::new(resource.join("bin/node"))
				.env("PATH", std::env::join_paths(paths)?)
				.arg(resource.join("runtime/desktop-server.js"))
				.env("CORE_AGENT_DATA_DIR", &data)
				.env("CORE_AGENT_PX0", resource.join("bin/px0"))
				.env("CORE_AGENT_DESKTOP_TOKEN", &token)
				.env("CORE_AGENT_PARENT_PIPE", "1")
				.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::from(log)).spawn()?;
			let stdout = child.stdout.take().ok_or("Missing runtime output")?;
			let (sender, receiver) = mpsc::channel();
			std::thread::spawn(move || {
				let mut reader = BufReader::new(stdout);
				let mut line = String::new();
				let result = reader.read_line(&mut line).map(|_| line);
				let _ = sender.send(result);
				// Keep draining so runtime diagnostics can never block the service.
				for _ in reader.lines() {}
			});
			let ready = receiver.recv_timeout(Duration::from_secs(15))
				.ok().and_then(Result::ok)
				.and_then(|line| serde_json::from_str::<serde_json::Value>(&line).ok());
			let port = match ready.and_then(|value| value["port"].as_u64()) {
				Some(port) if port > 0 && port <= 65535 => port,
				_ => {
					let _ = child.kill();
					let _ = child.wait();
					return Err("The agent service did not start. Check runtime.log in the app data folder.".into());
				}
			};
			let connection = Connection { endpoint: format!("http://127.0.0.1:{}", port), token };
			app.manage(Runtime { child: Mutex::new(Some(child)), connection });
			Ok(())
		})
		.build(tauri::generate_context!()).expect("Could not start Agni");
	app.run(|app, event| {
		if let tauri::RunEvent::Exit = event {
			if let Some(mut child) = app.state::<Runtime>().child.lock().unwrap().take() {
				// EOF initiates cancellation, persistence, telemetry flush, and px0 shutdown.
				drop(child.stdin.take());
			}
		}
	});
}
