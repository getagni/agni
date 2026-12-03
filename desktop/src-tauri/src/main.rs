// Copyright (c) 2026 Agni. Licensed under the GNU Affero General Public License v3.0.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use security_framework::passwords::{delete_generic_password, get_generic_password, set_generic_password};
use serde::{Deserialize, Serialize};
use std::{io::{BufRead, BufReader}, path::Path, process::{Child, Command, Stdio}, sync::{Mutex, mpsc}, time::Duration};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Serialize)]
struct Connection { endpoint: String, token: String }
struct Runtime { child: Mutex<Option<Child>>, connection: Connection }
const MODEL_KEYCHAIN_SERVICE: &str = "ai.coreagent.desktop.model";
const MODEL_KEYCHAIN_ACCOUNT: &str = "provider";
const KEYCHAIN_ITEM_NOT_FOUND: i32 = -25300;

#[derive(Deserialize, Serialize)]
struct StoredModel { endpoint: String, token: String }

fn safe_endpoint(value: &str) -> Option<tauri::Url> {
	let url = tauri::Url::parse(value).ok()?;
	let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
	if (url.scheme() == "https" || (url.scheme() == "http" && loopback)) && url.username().is_empty() && url.password().is_none() && url.fragment().is_none() {
		Some(url)
	} else { None }
}

fn stored_model(data: &Path) -> Option<StoredModel> {
	let has_launch_config = ["AGNI_LLM_URL", "AGNI_LLM_KEY", "CUSTOM_LLM_URL", "CUSTOM_LLM_TOKEN"].iter()
		.any(|name| std::env::var(name).is_ok_and(|value| !value.trim().is_empty()));
	if has_launch_config { return None; }
	let settings = std::fs::File::open(data.join("sessions.json")).ok()?;
	let state: serde_json::Value = serde_json::from_reader(BufReader::new(settings)).ok()?;
	let endpoint = safe_endpoint(state["endpoint"].as_str()?)?;
	let data = get_generic_password(MODEL_KEYCHAIN_SERVICE, MODEL_KEYCHAIN_ACCOUNT).ok()?;
	let profile: StoredModel = serde_json::from_slice(&data).ok()?;
	(endpoint.as_str() == profile.endpoint && !profile.token.trim().is_empty()).then_some(profile)
}

#[tauri::command]
async fn remember_model_key(endpoint: String, token: String) -> Result<(), String> {
	let endpoint = safe_endpoint(&endpoint).ok_or("Use a secure model endpoint.")?.to_string();
	if token.trim().is_empty() { return Err("Enter the key you want to store in Keychain.".into()); }
	tauri::async_runtime::spawn_blocking(move || {
		let profile = serde_json::to_vec(&StoredModel { endpoint, token }).map_err(|_| "Could not encode the provider settings.")?;
		set_generic_password(MODEL_KEYCHAIN_SERVICE, MODEL_KEYCHAIN_ACCOUNT, &profile).map_err(|_| "Could not save the key in macOS Keychain.".into())
	}).await.map_err(|_| "The Keychain operation did not complete.")?
}

#[tauri::command]
async fn forget_model_key() -> Result<(), String> {
	tauri::async_runtime::spawn_blocking(|| match delete_generic_password(MODEL_KEYCHAIN_SERVICE, MODEL_KEYCHAIN_ACCOUNT) {
		Ok(()) => Ok(()),
		Err(error) if error.code() == KEYCHAIN_ITEM_NOT_FOUND => Ok(()),
		Err(_) => Err("Could not remove the key from macOS Keychain.".into()),
	}).await.map_err(|_| "The Keychain operation did not complete.")?
}

#[tauri::command]
fn connection(state: State<Runtime>) -> Connection { state.connection.clone() }

#[tauri::command]
fn app_version(app: tauri::AppHandle) -> String { app.package_info().version.to_string() }

#[tauri::command]
fn open_latest_release() -> Result<(), String> {
	Command::new("open").arg("https://github.com/getagni/agni/releases/latest").spawn()
		.map(|_| ()).map_err(|error| error.to_string())
}

#[tauri::command]
fn open_agni_login(url: String, state: State<Runtime>) -> Result<(), String> {
	let expected = std::env::var("AGNI_ACCOUNT_ORIGIN").ok().and_then(|value| safe_endpoint(value.trim())).ok_or("Account sign-in is disabled.")?;
	let target = safe_endpoint(&url).ok_or("Invalid Agni sign-in URL.")?;
	let query: std::collections::HashMap<_, _> = target.query_pairs().collect();
	let callback = format!("{}/oauth/callback", state.connection.endpoint);
	let valid_challenge = |name: &str| query.get(name).is_some_and(|value| value.len() == 43 && value.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'));
	if target.origin() != expected.origin() || target.path() != "/" || query.get("redirect_uri").map(|value| value.as_ref()) != Some(callback.as_str()) || query.get("code_challenge_method").map(|value| value.as_ref()) != Some("S256") || !valid_challenge("state") || !valid_challenge("code_challenge") {
		return Err("Invalid Agni sign-in URL.".into());
	}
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
		.invoke_handler(tauri::generate_handler![connection, choose_folder, app_version, open_latest_release, open_agni_login, remember_model_key, forget_model_key])
		.setup(|app| {
			let resource = app.path().resource_dir()?.join("resources");
			let data = app.path().app_data_dir()?;
			std::fs::create_dir_all(&data)?;
			let token = uuid::Uuid::new_v4().to_string();
			let log = std::fs::OpenOptions::new().create(true).append(true).open(data.join("runtime.log"))?;
			let mut paths = vec![resource.join("bin")];
			paths.extend(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()));
			paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(std::path::PathBuf::from));
			let mut command = Command::new(resource.join("bin/node"));
			if let Some(profile) = stored_model(&data) {
				command.env("AGNI_LLM_URL", profile.endpoint).env("AGNI_LLM_KEY", profile.token);
			}
			let mut child = command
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
