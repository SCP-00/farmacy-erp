# 📦 Farmacy como aplicación de escritorio (.exe) y PWA

> Farmacy se puede instalar de **tres formas**, todas desde el mismo código fuente, con el mismo backend y la misma lógica offline (outbox IndexedDB + idempotencia). Elige según el escenario de tu farmacia.

## Comparativa rápida

| | 🌐 **PWA instalable** | ⚡ **Tauri (recomendado)** | 🐘 **Electron portable** |
|---|---|---|---|
| **Instalación** | Chrome/Edge → "Instalar app" | Instalador NSIS `.exe` (~99 MB, todo incluido) | Un `.exe` portable (74 MB), sin instalación |
| **Tamaño** | 0 (usa el navegador ya instalado) | 7,9 MB (app) + runtime embebido (Node, PostgreSQL, Redis) | 74 MB |
| **Frontend** | Servido por el backend | **Embebido en el .exe** | Servido por el backend |
| **Servidor** | El que sirve la web | **Embebido** (PostgreSQL, Redis y API local; también se puede apuntar a otro servidor en el login) | `FARMACY_SERVER_URL` o configurable en el login |
| **Offline (POS)** | ✅ Outbox IndexedDB | ✅ Outbox IndexedDB | ✅ Outbox IndexedDB |
| **Ideal para** | Prueba rápida, cajeros con navegador | Producción multi-sucursal | Equipos bloqueados (sin instalar nada) |

> ⚠️ **Electron necesita que el backend sirva la SPA.** A diferencia de Tauri (que embebe `frontend/dist` dentro del `.exe`), Electron carga una URL: `http://localhost:3000` por defecto. Si el backend no sirve el frontend, el `.exe` abre un `{"ok":false,"error":"Ruta no encontrada"}` en vez de la aplicación.
>
> Solución: configura `FRONTEND_DIST_PATH` apuntando a `frontend/dist` en el `.env` del servidor (ver [Servir la SPA desde el backend](#servir-la-spa-desde-el-backend-sin-nginx)). Es un requisito solo si el servidor no tiene Nginx/Caddy delante.

Las tres rutas comparten:
- **Ventana propia / acceso directo** en el escritorio.
- **El mismo frontend** compilado de `frontend/` (React 19 + Vite + PWA).
- **Conexión a cualquier servidor**: nube, VPS o el equipo local — el POS sincroniza contra el servidor que se configure (ver [Configurar el servidor](#configurar-el-servidor-api)).
- **Offline-first**: el cobro nunca depende de la red; al volver la conexión se sincroniza con idempotencia (una sola venta por `idempotencyKey`).

---

## 🌐 Opción 1 — PWA instalable (sin empaquetar)

El frontend ya es una PWA (manifest + service worker con precache de 82 entradas).

1. Despliega `frontend/dist/` detrás de HTTPS (Caddy/Nginx, o el propio backend).
2. Abre la tienda o el POS en **Chrome o Edge**.
3. Menú ⋮ → **"Instalar aplicación"** (o el icono ⊕ en la barra de direcciones).

Verificación rápida: la app abre en ventana propia (`display: standalone`), con icono verde Farmacy y funciona sin red (el POS encola ventas).

## ⚡ Opción 2 — Tauri (instalador .exe todo-en-uno, recomendada)

Compila un instalador NSIS (~99 MB) que embebe el frontend y **todo el servidor**: Node, backend compilado, PostgreSQL y Redis embebidos. El usuario no técnico solo ejecuta `Farmacy_1.0.0_x64-setup.exe` y abre Farmacy; no instala nada más.

Al primer arranque el lanzador (`desktop/portable/launcher.cjs`):

1. Crea la base local en `%LOCALAPPDATA%\Farmacy\data\pgdata` (PostgreSQL en `127.0.0.1:55432`, solo escucha local).
2. Aplica las migraciones SQL y carga los datos demo (27 productos, 3 empleados, lotes; login `admin@farmacy.co` / `Admin@1234`).
3. Inicia Redis embebido en `127.0.0.1:56379`.
4. Levanta la API en `http://127.0.0.1:3000` y abre la ventana.

Al cerrar la app se detienen backend, Redis y PostgreSQL en orden. Logs en `%LOCALAPPDATA%\Farmacy\data\logs\`.

### Requisitos
- [Rust](https://rustup.rs/) ≥ 1.77 (`rustc --version`)
- [pnpm](https://pnpm.io/) (el proyecto SOLO usa pnpm)
- WebView2 Runtime (viene con Windows 10/11 actualizado)

### Compilar instalador + ejecutable

```bash
# 1. Armar el runtime embebido (Node, backend, PostgreSQL, Redis, lanzador)
bash desktop/portable/build-runtime.sh

# 2. Compilar la app e instalador
cd frontend
pnpm install
pnpm exec tauri build
```

Salida:

| Artefacto | Ruta |
|---|---|
| Ejecutable | `frontend/src-tauri/target/release/farmacy-desktop.exe` |
| Instalador NSIS | `frontend/src-tauri/target/release/bundle/nsis/Farmacy_1.0.0_x64-setup.exe` |

La ventana carga el frontend compilado (`frontend/dist/`) y habla con la API local en `http://127.0.0.1:3000/api/v1` (o con el servidor que se configure en el login).

Modo desarrollo con hot-reload:

```bash
cd frontend && pnpm exec tauri dev
```

## 🐘 Opción 3 — Electron portable (un solo .exe)

Un único ejecutable que **carga la PWA servida por el backend** (una sola fuente de verdad: actualizas el servidor y todos los clientes quedan actualizados).

### Requisitos
- Node.js ≥ 18 + pnpm

### Compilar portable + instalador

```bash
# desde la raíz del monorepo
pnpm install          # desktop/ es parte del workspace
cd desktop
pnpm run dist         # portable
pnpm run dist:installer  # instalador NSIS (opcional)
```

Salida: `desktop/dist-electron/Farmacy-Portable-1.0.0.exe` (~74 MB).

### Configurar el servidor que carga

| Método | Valor |
|---|---|
| Variable de entorno | `FARMACY_SERVER_URL=https://api.mi-farmacia.co` al arrancar |
| Por defecto | `http://localhost:3000` (backend local) |

---

## Servir la SPA desde el backend (sin Nginx)

En producción con Docker, Nginx sirve el frontend estático con `try_files` y el backend solo expone la API. Pero en el escenario LAN de una farmacia —un servidor Windows, sin proxy delante— no hay Nginx, y el cliente de Electron se queda sin interfaz.

Para eso el backend puede servir la SPA si se le indica dónde está el build:

```bash
# en el .env del servidor (ruta ABSOLUTA)
FRONTEND_DIST_PATH=/d/farmacy/frontend/dist
```

Con la variable definida:

- `/` y las rutas del router (`/admin/ventas`, `/carrito`...) devuelven `index.html`.
- Los assets de `/assets/` se sirven con `Cache-Control: immutable` (llevan hash en el nombre); `index.html`, `sw.js` y el manifest van con `no-cache` para que una actualización se vea sin reinstalar.
- **Las rutas `/api/*` nunca devuelven HTML**: siguen respondiendo JSON, y un 404 de API sigue siendo un 404 JSON.
- El middleware se monta **antes** del rate limit global a propósito: una carga de la SPA pide decenas de archivos (el service worker precachea ~83) y, de contarlos contra el límite de 100 peticiones/15 min, la segunda recarga quedaría bloqueada para el cajero.

Sin la variable, el comportamiento es el de siempre: solo API y el 404 en JSON.

## Configurar el servidor API

El frontend resuelve la URL del backend en este orden:

1. **`VITE_API_URL` compilada** — deploys web fijos (nube/staging). Si existe, el campo del login se oculta.
2. **Servidor guardado desde el login** — en builds de escritorio, el campo **"Servidor de la empresa"** permite apuntar a `https://api.mi-farmacia.com` una sola vez (se guarda en `localStorage` bajo la clave `farmacy.apiBaseUrl`).
3. **`http://localhost:3000/api/v1`** — por defecto solo en escritorio (Tauri/Electron), coherente con un backend instalado en el mismo equipo.
4. **`/api/v1`** — en web (mismo origen, con proxy del servidor).

Esto permite el escenario de **empresa real**: un servidor central (VPS/nube con PostgreSQL + Redis) y N cajas POS conectadas desde cualquier sucursal — cada escritorio apunta a su servidor y el outbox local garantiza que las ventas se sincronicen sin duplicar stock.

## Seguridad del empaquetado

- **Credenciales de prueba del login**: solo se muestran con `import.meta.env.DEV` (build de desarrollo). En producción no se publicitan usuarios.
- **Electron**: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`; enlaces externos se abren en el navegador del sistema; menú de desarrollo solo en builds no empaquetados.
- **Tauri**: capabilities mínimas (ventana + abrir enlaces externos); CSP configurable en `frontend/src-tauri/tauri.conf.json`.
- Los instaladores no están firmados digitalmente (sin certificado de código); Windows SmartScreen puede mostrar un aviso — es esperado en software open-source sin firma.

## Publicar una release (automatizado)

**Cada tag `v*` compila y publica los instaladores.** El workflow `.github/workflows/desktop-release.yml` corre en `windows-latest`, compila el instalador de Tauri con `tauri-action`, compila el portable de Electron con `electron-builder` y adjunta ambos a la release de ese tag.

```bash
# 1. Compilar y probar en local
cd frontend && pnpm exec tauri build
cd ../desktop && pnpm run dist

# 2. Commit + tag + push del tag
git tag -a v1.1.0 -m "v1.1.0 — descripcion de los cambios"
git push origin main --tags

# 3. La release se crea sola en GitHub con los .exe adjuntos
```

También se puede lanzar a mano desde **Actions → Desktop release → Run workflow** indicando el tag.

**Los artefactos no se versionan en git** (`.gitignore` excluye `frontend/src-tauri/target/`, `desktop/dist-electron/` y `dist/`); la release de GitHub es el único lugar del que se descargan. Eso significa que **subir código no actualiza los `.exe`** — hace falta un tag nuevo.

**Firma de código:** los instaladores salen sin firmar y SmartScreen mostrará un aviso. Para firmarlos, define los secretos `TAURI_SIGNING_PRIVATE_KEY` y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` en el repositorio; el workflow los usa automáticamente.

## Compilación cruzada y firma (roadmap)

- **Tauri**: GitHub Actions con `tauri-apps/tauri-action` puede generar instaladores para Windows/macOS/Linux en cada tag (`v*`).
- **Electron**: `electron-builder --win --linux --mac` en CI; para firmar, define `CSC_LINK` y `CSC_KEY_PASSWORD` (certificado de code-signing) y los artefactos saldrán firmados.
- **Actualizaciones automáticas**: Tauri updater + endpoint de firma; Electron `electron-updater` contra GitHub Releases.

## Actualizaciones

**Implementado — aviso de nueva versión (Tauri, Electron y PWA):**

- La versión se inyecta en el bundle desde `frontend/package.json` (`VITE_APP_VERSION`).
- El panel admin consulta la última release (`VITE_UPDATE_URL`, por defecto la API de GitHub del repo) y muestra un **banner** con enlace de descarga si hay una versión mayor.
- Para que esa llamada no la bloquee la CSP del backend, `https://api.github.com` está en `connectSrc` (`backend/src/app.ts`). Si cambias la CSP, verifícalo con la consola del navegador.
- El aviso se puede ocultar y no vuelve a aparecer hasta la siguiente versión.
- Funciona en los tres empaquetados por igual y **no requiere firma de código**.

**Auto-actualización silenciosa (requiere infraestructura):** la instalación
misma de la nueva versión sin intervención del usuario exige **firma de código**. Pasos:

1. Obtener un certificado de code-signing.
2. **Tauri**: agregar `tauri-plugin-updater`, configurar `plugins.updater.endpoints` y `pubkey` en `tauri.conf.json`, y firmar los artefactos.
3. **Electron**: `electron-updater` con `publish` apuntando a GitHub Releases.
