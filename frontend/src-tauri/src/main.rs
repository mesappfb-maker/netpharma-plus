#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State};

const SERVER_FOLDER: &str = "netpharma-serveur";
#[cfg(windows)]
const SERVER_EXE: &str = "netpharma-serveur.exe";
#[cfg(not(windows))]
const SERVER_EXE: &str = "netpharma-serveur";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Le serveur congelé, tant qu'il vit : tué quand la caisse se ferme.
struct Sidecar(Mutex<Option<Child>>);

/// Empreinte stable du poste (MachineGuid Windows) : lie une licence à une caisse.
#[tauri::command]
fn machine_id() -> String {
    machine_id_impl()
}

/// Dossier de données du serveur local — même règle que `core/local_paths.py`.
fn data_root() -> PathBuf {
    if let Ok(dir) = std::env::var("NETPHARMA_DATA_DIR") {
        if !dir.is_empty() {
            return PathBuf::from(dir);
        }
    }
    #[cfg(windows)]
    {
        let base = std::env::var("ProgramData").unwrap_or_else(|_| r"C:\ProgramData".into());
        return PathBuf::from(base).join("NetPharmaPlus");
    }
    #[cfg(not(windows))]
    {
        PathBuf::from(std::env::var("XDG_DATA_HOME").unwrap_or_default())
            .join("NetPharmaPlus")
    }
}

fn server_program(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join(SERVER_FOLDER).join(SERVER_EXE));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join(SERVER_FOLDER).join(SERVER_EXE));
        }
    }
    // `tauri dev` n'installe pas les ressources à côté de l'exécutable : on les prend dans le dépôt.
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(SERVER_FOLDER)
            .join(SERVER_EXE),
    );
    candidates.into_iter().find(|path| path.is_file())
}

fn is_listening(port: u16) -> bool {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&address, Duration::from_millis(400)).is_ok()
}

/// Démarre le serveur local s'il ne tourne pas déjà. Retour immédiat : la caisse suit
/// l'attente elle-même avec `server_status`, un premier démarrage migre la base plusieurs secondes.
#[tauri::command]
fn start_server(app: AppHandle, sidecar: State<'_, Sidecar>) -> Result<Value, String> {
    let program = server_program(&app).ok_or_else(|| {
        "Serveur local introuvable dans l'installation de NetPharma+.".to_string()
    })?;
    // Un serveur lancé par une caisse précédente (crash, redémarrage forcé) peut très bien tenir
    // encore son port : le réutiliser évite d'ouvrir un second processus sur la même base.
    let published = server_status();
    if published.get("listening").and_then(Value::as_bool).unwrap_or(false) {
        return Ok(json!({ "spawned": false, "reused": true, "pid": published.get("pid") }));
    }
    let mut guard = sidecar.0.lock().map_err(|_| "File du serveur inexploitable.".to_string())?;
    if let Some(child) = guard.as_mut() {
        match child.try_wait() {
            Ok(Some(_)) => *guard = None,
            Ok(None) => return Ok(json!({ "spawned": false, "pid": child.id() })),
            Err(_) => *guard = None,
        }
    }
    let mut command = Command::new(&program);
    command
        .current_dir(program.parent().unwrap_or_else(|| std::path::Path::new(".")))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // La caisse est une application sans console : le serveur doit démarrer sans fenêtre noire.
        command.creation_flags(CREATE_NO_WINDOW);
    }
    let child = command
        .spawn()
        .map_err(|error| format!("Le serveur local n'a pas pu démarrer : {error}"))?;
    let pid = child.id();
    *guard = Some(child);
    Ok(json!({ "spawned": true, "pid": pid }))
}

/// Ce que le serveur a publié dans `server.json`, complété par l'état réel de son écoute.
#[tauri::command]
fn server_status() -> Value {
    let raw = std::fs::read_to_string(data_root().join("server.json")).unwrap_or_default();
    let Ok(mut info) = serde_json::from_str::<Value>(&raw) else {
        return Value::Null;
    };
    let listening = info
        .get("port")
        .and_then(Value::as_u64)
        .map(|port| is_listening(port as u16))
        .unwrap_or(false);
    if let Some(map) = info.as_object_mut() {
        map.insert("listening".to_string(), json!(listening));
    }
    info
}

#[tauri::command]
fn autostart(enabled: bool) -> Result<bool, String> {
    set_autostart(enabled).map(|_| is_autostart_enabled())
}

#[tauri::command]
fn autostart_status() -> bool {
    is_autostart_enabled()
}

/// Ferme la caisse pour laisser le script de mise à jour installer la nouvelle version.
/// Le serveur local est arrêté d'abord : le script attend que les deux processus aient disparu.
#[tauri::command]
fn quit_for_update(app: AppHandle) {
    stop_sidecar(&app);
    app.exit(0);
}

#[cfg(windows)]
fn set_autostart(enabled: bool) -> Result<(), String> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;

    let run = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Run", KEY_SET_VALUE)
        .map_err(|error| format!("Ouverture du démarrage Windows impossible : {error}"))?;
    if enabled {
        let exe = std::env::current_exe().map_err(|error| error.to_string())?;
        run.set_value("NetPharma+", &format!("\"{}\"", exe.display()))
            .map_err(|error| format!("Démarrage automatique refusé par Windows : {error}"))
    } else {
        // Absent = déjà désactivé : delete_value n'est pas idempotent.
        let _ = run.delete_value("NetPharma+");
        Ok(())
    }
}

#[cfg(windows)]
fn is_autostart_enabled() -> bool {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ};
    use winreg::RegKey;

    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(r"Software\Microsoft\Windows\CurrentVersion\Run", KEY_READ)
        .and_then(|run| run.get_value::<String, _>("NetPharma+"))
        .is_ok()
}

#[cfg(not(windows))]
fn set_autostart(_enabled: bool) -> Result<(), String> {
    Err("Démarrage avec Windows réservé à la caisse .exe.".to_string())
}

#[cfg(not(windows))]
fn is_autostart_enabled() -> bool {
    false
}

#[cfg(windows)]
fn machine_id_impl() -> String {
    use winreg::enums::HKEY_LOCAL_MACHINE;
    use winreg::RegKey;

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    hklm.open_subkey(r"SOFTWARE\Microsoft\Cryptography")
        .and_then(|key| key.get_value::<String, _>("MachineGuid"))
        .unwrap_or_else(|_| "inconnue".into())
}

#[cfg(not(windows))]
fn machine_id_impl() -> String {
    "non-supporte".into()
}

/// Le poste serveur ne survit pas à sa caisse : sans ce nettoyage, un redémarrage suivant
/// trouverait le port déjà pris et publierait un port que plus personne n'attend.
fn stop_sidecar(app: &AppHandle) {
    let Some(sidecar) = app.try_state::<Sidecar>() else {
        return;
    };
    if let Ok(mut guard) = sidecar.0.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    // Un serveur lancé par Windows ou une caisse précédente est « réutilisé » (aucun handle enfant
    // dans Sidecar) : sans cet arrêt par nom, il survivait à la caisse et bloquait l'installateur
    // de mise à jour pendant 30 minutes.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/IM", SERVER_EXE, "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
}

/// Un service worker d'une version précédente peut resservir l'ancien shell et empêcher la
/// nouvelle caisse de démarrer. Le desktop n'en utilise pas : on efface ses fichiers avant
/// d'ouvrir la fenêtre. Ceux qu'une instance déjà ouverte verrouille sont simplement ignorés.
fn purger_service_worker() {
    let Some(base) = std::env::var_os("LOCALAPPDATA") else {
        return;
    };
    let root = PathBuf::from(base)
        .join("com.fabricefb.netpharma")
        .join("EBWebView")
        .join("Default");
    for folder in ["Service Worker", "CacheStorage"] {
        let path = root.join(folder);
        if path.is_dir() {
            let _ = std::fs::remove_dir_all(path);
        }
    }
}

fn main() {
    purger_service_worker();
    tauri::Builder::default()
        .manage(Sidecar(Mutex::new(None)))
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            // Une seule caisse par poste : la seconde instance ramène la fenêtre au premier plan.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .invoke_handler(tauri::generate_handler![
            machine_id,
            start_server,
            server_status,
            autostart,
            autostart_status,
            quit_for_update
        ])
        .build(tauri::generate_context!())
        .expect("NetPharma+ n'a pas pu démarrer")
        .run(|app, event| {
            if let tauri::RunEvent::Exit { .. } = event {
                stop_sidecar(app);
            }
        });
}
