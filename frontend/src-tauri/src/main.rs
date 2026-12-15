// ══════════════════════════════════════════════════════════
//  Farmacy Desktop (Tauri v2) — app todo-en-uno para Windows.
//
//  El instalador incluye todo lo que necesita un usuario no técnico:
//  Node + backend, PostgreSQL y Redis embebidos. Al abrir la app:
//    1. Se lanza resources/runtime/launcher.cjs (arranca la base local,
//       aplica migraciones/datos demo la primera vez y levanta la API).
//    2. Cuando la API responde en http://127.0.0.1:3000 se abre la ventana
//       con la PWA embebida. La PWA detecta Tauri y habla con esa API local.
//    3. Al cerrar la app se cierra stdin del lanzador y él detiene todo.
// ══════════════════════════════════════════════════════════

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::OpenOptions;
use std::io::Write;
use std::net::TcpStream;
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const API_HEALTH_ADDR: &str = "127.0.0.1:3000";

struct BackendLauncher(Mutex<Option<Child>>);

/// Log de diagnóstico de la capa Tauri (se guarda junto a los logs del backend).
fn tlog(msg: &str) {
    let base = std::env::var("LOCALAPPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned());
    let dir = PathBuf::from(base).join("Farmacy").join("data").join("logs");
    let _ = std::fs::create_dir_all(&dir);
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(dir.join("farmacy-tauri.log")) {
        let _ = writeln!(f, "[{}] {}", chrono_stamp(), msg);
    }
}

fn chrono_stamp() -> String {
    // Marca de tiempo simple (segundos desde epoch) sin dependencias extra.
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    secs.to_string()
}

fn api_is_up() -> bool {
    let addr = API_HEALTH_ADDR.parse().unwrap();
    TcpStream::connect_timeout(&addr, Duration::from_millis(400)).is_ok()
}

fn strip_verbatim(p: PathBuf) -> PathBuf {
    // En Windows, Tauri devuelve rutas verbatim (`\\?\C:\...`). Node.js y
    // PostgreSQL no siempre aceptan ese prefijo al lanzarse; se quita.
    let s = p.to_string_lossy().into_owned();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{}", rest))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        p
    }
}

fn spawn_launcher(app: &tauri::AppHandle) -> Option<Child> {
    let res_dir = app.path().resource_dir().ok();
    tlog(&format!("resource_dir={:?}", res_dir));
    let runtime_dir = match app.path().resolve("runtime", tauri::path::BaseDirectory::Resource) {
        Ok(p) => strip_verbatim(p),
        Err(e) => {
            tlog(&format!("resolve runtime falló: {e}"));
            return None;
        }
    };
    let launcher = runtime_dir.join("launcher.cjs");
    let node = runtime_dir.join("node.exe");
    tlog(&format!("runtime_dir={:?} launcher_exists={} node_exists={}", runtime_dir, launcher.exists(), node.exists()));
    if !launcher.exists() || !node.exists() {
        return None;
    }
    let out_log = OpenOptions::new().create(true).append(true).open(
        PathBuf::from(std::env::var("LOCALAPPDATA").unwrap_or_else(|_| std::env::temp_dir().to_string_lossy().into_owned()))
            .join("Farmacy").join("data").join("logs").join("launcher-stdio.log"),
    ).ok();
    let err_log = out_log.as_ref().and_then(|f| f.try_clone().ok());
    let mut cmd = Command::new(&node);
    cmd.arg(&launcher)
        .stdin(Stdio::piped())
        .stdout(out_log.map(Stdio::from).unwrap_or_else(Stdio::null))
        .stderr(err_log.map(Stdio::from).unwrap_or_else(Stdio::null))
        .creation_flags(CREATE_NO_WINDOW);
    match cmd.spawn() {
        Ok(child) => {
            tlog(&format!("launcher iniciado pid={}", child.id()));
            Some(child)
        }
        Err(e) => {
            tlog(&format!("no se pudo iniciar el backend local: {e}"));
            None
        }
    }
}

fn stop_launcher(app: &tauri::AppHandle) {
    tlog("cerrando app: deteniendo servicios");
    let state = app.state::<BackendLauncher>();
    let child = state.0.lock().ok().and_then(|mut g| g.take());
    if let Some(mut child) = child {
        // Cerrar stdin le indica al lanzador que detenga backend, Redis y PostgreSQL.
        drop(child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(15);
        while Instant::now() < deadline {
            match child.try_wait() {
                Ok(Some(_)) => {
                    tlog("lanzador detenido correctamente");
                    return;
                }
                Ok(None) => thread::sleep(Duration::from_millis(200)),
                Err(_) => break,
            }
        }
        let _ = child.kill();
        tlog("lanzador forzado a cerrar");
    }
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(BackendLauncher(Mutex::new(None)))
        .setup(|app| {
            let handle = app.handle().clone();
            tlog("setup: inicio");
            tlog(&format!("api ya activa={}", api_is_up()));

            if !api_is_up() {
                if let Some(child) = spawn_launcher(&handle) {
                    if let Ok(mut guard) = handle.state::<BackendLauncher>().0.lock() {
                        *guard = Some(child);
                    }
                    // Vigila si el lanzador muere para dejarlo en el log.
                    let watch = handle.clone();
                    thread::spawn(move || {
                        let mut loops = 0u32;
                        while loops < 360 {
                            thread::sleep(Duration::from_millis(500));
                            loops += 1;
                            let status = {
                                let state = watch.state::<BackendLauncher>();
                                let mut g = match state.0.lock() { Ok(g) => g, Err(_) => return };
                                match g.as_mut() {
                                    Some(c) => match c.try_wait() {
                                        Ok(Some(st)) => Some(Some(st)),
                                        Ok(None) => None,
                                        Err(_) => Some(None),
                                    },
                                    None => return,
                                }
                            };
                            if let Some(st) = status {
                                tlog(&format!("el lanzador terminó: {:?}", st));
                                return;
                            }
                        }
                    });
                }
            }

            // La ventana se crea en un hilo aparte cuando la API ya responde,
            // para que el primer login no falle por "backend arrancando".
            thread::spawn(move || {
                let started = Instant::now();
                while started.elapsed() < Duration::from_secs(180) {
                    if api_is_up() {
                        break;
                    }
                    thread::sleep(Duration::from_millis(400));
                }
                tlog(&format!("API lista={} en {}s", api_is_up(), started.elapsed().as_secs()));
                let h = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    if let Some(existing) = h.get_webview_window("main") {
                        let _ = existing.show();
                        tlog("ventana existente mostrada");
                        return;
                    }
                    match WebviewWindowBuilder::new(&h, "main", WebviewUrl::App("index.html".into()))
                        .title("Farmacy — Punto de Venta")
                        .inner_size(1280.0, 800.0)
                        .min_inner_size(900.0, 600.0)
                        .center()
                        .build()
                    {
                        Ok(_) => tlog("ventana creada"),
                        Err(e) => tlog(&format!("error creando ventana: {e}")),
                    }
                });
            });

            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error al construir Farmacy Desktop")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                stop_launcher(app);
            }
        });
}
