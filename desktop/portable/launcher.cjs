// ══════════════════════════════════════════════════════════
//  Farmacy Desktop — lanzador todo-en-uno (Windows, sin dependencias externas)
//
//  Lo arranca la app Tauri (o `node.exe launcher.js` para pruebas):
//    1. PostgreSQL embebido  → %LOCALAPPDATA%\Farmacy\data\pgdata (puerto 55432)
//    2. Base de datos + migraciones + datos demo (solo la primera vez)
//    3. Redis embebido       → puerto 56379 (caché y colas BullMQ)
//    4. Backend Node         → http://127.0.0.1:3000
//
//  Cuando la app Tauri cierra la entrada estándar (stdin), el lanzador
//  detiene backend, Redis y PostgreSQL en orden.
// ══════════════════════════════════════════════════════════
'use strict'

const { spawn, spawnSync } = require('child_process')
const fs = require('fs')
const http = require('http')
const net = require('net')
const os = require('os')
const path = require('path')
const crypto = require('crypto')

const RUNTIME_DIR = __dirname
const NODE_EXE = path.join(RUNTIME_DIR, 'node.exe')
const PG_BIN = path.join(RUNTIME_DIR, 'pg', 'bin')
const REDIS_EXE = path.join(RUNTIME_DIR, 'redis', 'redis-server.exe')
const REDIS_CLI = path.join(RUNTIME_DIR, 'redis', 'redis-cli.exe')
const BACKEND_DIR = path.join(RUNTIME_DIR, 'backend')
const LAUNCHER_DEPS = path.join(RUNTIME_DIR, 'launcher-deps', 'node_modules')

const PG_PORT = 55432
const REDIS_PORT = 56379
const BACKEND_PORT = 3000
const DB_NAME = 'farmacy_db'
const DATABASE_URL = `postgresql://postgres@127.0.0.1:${PG_PORT}/${DB_NAME}?schema=public`
const REDIS_URL = `redis://127.0.0.1:${REDIS_PORT}`
const HEALTH_URL = `http://127.0.0.1:${BACKEND_PORT}/api/v1/health`

const DATA_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'Farmacy', 'data')
const PGDATA = path.join(DATA_DIR, 'pgdata')
const REDIS_DATA = path.join(DATA_DIR, 'redis')
const LOG_DIR = path.join(DATA_DIR, 'logs')
const LOG_FILE = path.join(LOG_DIR, 'farmacy-desktop.log')
const SECRETS_FILE = path.join(DATA_DIR, 'secrets.json')

let backendChild = null
let redisChild = null
let redisStartedByUs = false
let shuttingDown = false

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true })
    fs.appendFileSync(LOG_FILE, line + '\n')
  } catch { /* sin logs no se bloquea el arranque */ }
  try { process.stdout.write(line + '\n') } catch { /* stdout cerrado */ }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

function isPortOpen(port, host = '127.0.0.1', timeoutMs = 500) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host })
    let done = false
    const finish = (ok) => { if (!done) { done = true; sock.destroy(); resolve(ok) } }
    sock.setTimeout(timeoutMs)
    sock.once('connect', () => finish(true))
    sock.once('timeout', () => finish(false))
    sock.once('error', () => finish(false))
  })
}

function httpGetJson(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = ''
      res.on('data', c => { body += c })
      res.on('end', () => {
        try { resolve(res.statusCode === 200 ? JSON.parse(body) : null) } catch { resolve(null) }
      })
    })
    req.on('timeout', () => { req.destroy(); resolve(null) })
    req.on('error', () => resolve(null))
  })
}

async function waitFor(fn, timeoutMs, label, intervalMs = 400) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return true
    await sleep(intervalMs)
  }
  log(`Tiempo de espera agotado: ${label}`)
  return false
}

function runSync(exe, args, opts = {}) {
  const r = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, ...opts })
  if (r.error) log(`Error ejecutando ${path.basename(exe)}: ${r.error.message}`)
  if (r.stdout && r.stdout.trim()) log(`  ${path.basename(exe)}: ${r.stdout.trim().slice(0, 2000)}`)
  if (r.stderr && r.stderr.trim()) log(`  ${path.basename(exe)}: ${r.stderr.trim().slice(0, 2000)}`)
  return r
}

function loadSecrets() {
  try {
    const existing = JSON.parse(fs.readFileSync(SECRETS_FILE, 'utf8'))
    if (existing.JWT_SECRET && existing.JWT_REFRESH_SECRET && existing.JWT_CLIENTE_SECRET) return existing
  } catch { /* se generan abajo */ }
  const generated = {
    JWT_SECRET: crypto.randomBytes(32).toString('hex'),
    JWT_REFRESH_SECRET: crypto.randomBytes(32).toString('hex'),
    JWT_CLIENTE_SECRET: crypto.randomBytes(32).toString('hex'),
  }
  fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.writeFileSync(SECRETS_FILE, JSON.stringify(generated, null, 2))
  return generated
}

async function setupPostgres() {
  fs.mkdirSync(DATA_DIR, { recursive: true })
  const freshInstall = !fs.existsSync(path.join(PGDATA, 'PG_VERSION'))

  if (freshInstall) {
    log('Creando base de datos local por primera vez (initdb)...')
    fs.mkdirSync(PGDATA, { recursive: true })
    const init = runSync(path.join(PG_BIN, 'initdb.exe'), [
      '-D', PGDATA,
      '-U', 'postgres',
      '-A', 'trust',
      '-E', 'UTF8',
      '--locale=C',
    ], { timeout: 120000 })
    if (init.status !== 0) throw new Error('initdb falló (ver logs)')
  }

  if (!(await isPortOpen(PG_PORT))) {
    log('Iniciando PostgreSQL embebido...')
    fs.mkdirSync(LOG_DIR, { recursive: true })
    const pgLog = path.join(LOG_DIR, 'postgres.log')
    // stdio 'ignore': postgres hereda los pipes si se capturan y spawnSync
    // quedaría esperando hasta que el servidor se apague.
    const start = runSync(path.join(PG_BIN, 'pg_ctl.exe'), [
      'start',
      '-D', PGDATA,
      '-l', pgLog,
      '-o', `-p ${PG_PORT} -c listen_addresses=127.0.0.1 -c shared_buffers=64MB`,
      '-w',
    ], { timeout: 120000, stdio: 'ignore' })
    if (start.status !== 0) throw new Error('PostgreSQL no pudo iniciar (ver logs)')
    const up = await waitFor(() => isPortOpen(PG_PORT), 30000, 'PostgreSQL')
    if (!up) throw new Error('PostgreSQL no abrió el puerto')
  } else {
    log('PostgreSQL ya estaba activo en este equipo; se reutiliza.')
  }

  if (freshInstall) {
    log('Aplicando esquema y datos de demostración...')
    const { Client } = require(path.join(LAUNCHER_DEPS, 'pg'))
    // 1. Crear la base de datos (conectado a "postgres")
    const admin = new Client({ host: '127.0.0.1', port: PG_PORT, user: 'postgres', database: 'postgres' })
    await admin.connect()
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [DB_NAME])
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE "${DB_NAME}"`)
    await admin.end()

    // 2. Migraciones SQL en orden (protocolo simple: admite varios statements y $$)
    const db = new Client({ host: '127.0.0.1', port: PG_PORT, user: 'postgres', database: DB_NAME })
    await db.connect()
    const migrationsDir = path.join(BACKEND_DIR, 'migrations')
    const dirs = fs.readdirSync(migrationsDir, { withFileTypes: true })
      .filter(d => d.isDirectory())
      .map(d => d.name)
      .sort()
    for (const dir of dirs) {
      const sqlFile = path.join(migrationsDir, dir, 'migration.sql')
      if (!fs.existsSync(sqlFile)) continue
      log(`  migración ${dir}`)
      await db.query(fs.readFileSync(sqlFile, 'utf8'))
    }
    await db.end()

    // 3. Datos demo (sucursales, empleados, productos, lotes)
    const seed = runSync(NODE_EXE, [path.join(BACKEND_DIR, 'seed.cjs')], {
      cwd: DATA_DIR,
      env: { ...process.env, DATABASE_URL },
      timeout: 180000,
    })
    if (seed.status !== 0) log('Aviso: el seed terminó con error; la app abre igual.')
  }
}

async function startRedis() {
  fs.mkdirSync(REDIS_DATA, { recursive: true })
  if (await isPortOpen(REDIS_PORT)) {
    log('Redis ya estaba activo en este equipo; se reutiliza.')
    return
  }
  log('Iniciando Redis embebido...')
  redisChild = spawn(REDIS_EXE, [
    '--port', String(REDIS_PORT),
    '--bind', '127.0.0.1',
    '--dir', REDIS_DATA,
    '--save', '',
    '--appendonly', 'no',
    '--maxmemory', '128mb',
    '--maxmemory-policy', 'noeviction',
  ], { windowsHide: true, stdio: 'ignore' })
  redisStartedByUs = true
  redisChild.on('exit', (code) => {
    if (!shuttingDown) log(`Redis terminó con código ${code}`)
    redisChild = null
  })
  const up = await waitFor(() => isPortOpen(REDIS_PORT), 15000, 'Redis')
  if (!up) log('Redis no respondió; el backend continuará sin caché.')
}

function backendEnv() {
  const secrets = loadSecrets()
  return {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(BACKEND_PORT),
    API_PREFIX: '/api/v1',
    DATABASE_URL,
    REDIS_URL,
    JWT_SECRET: secrets.JWT_SECRET,
    JWT_REFRESH_SECRET: secrets.JWT_REFRESH_SECRET,
    JWT_CLIENTE_SECRET: secrets.JWT_CLIENTE_SECRET,
    JWT_EXPIRES_IN: '8h',
    JWT_REFRESH_EXPIRES_IN: '7d',
    JWT_CLIENTE_EXPIRES_IN: '30d',
    CORS_ORIGINS: `http://localhost:${BACKEND_PORT},http://tauri.localhost,https://tauri.localhost,http://localhost:5173`,
    FRONTEND_URL: `http://localhost:${BACKEND_PORT}`,
    FARMACIA_NOMBRE: 'Farmacy',
    CSP_ENABLED: 'false',
    LOG_LEVEL: 'info',
    RATE_LIMIT_MAX: '2000',
    RATE_LIMIT_AUTH_MAX: '200',
    RATE_LIMIT_CREACION_MAX: '500',
    RATE_LIMIT_BUSQUEDA_MAX: '500',
    RATE_LIMIT_WEBHOOK_MAX: '200',
  }
}

async function startBackend() {
  log('Iniciando backend Farmacy...')
  backendChild = spawn(NODE_EXE, [path.join(BACKEND_DIR, 'dist', 'server.js')], {
    cwd: DATA_DIR,
    env: backendEnv(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  backendChild.stdout.on('data', d => log(`[backend] ${String(d).trimEnd()}`))
  backendChild.stderr.on('data', d => log(`[backend:err] ${String(d).trimEnd()}`))
  backendChild.on('exit', (code) => {
    if (!shuttingDown) log(`Backend terminó con código ${code}`)
    backendChild = null
  })
  const up = await waitFor(async () => (await httpGetJson(HEALTH_URL)) !== null, 120000, 'backend', 500)
  if (!up) throw new Error('El backend no respondió en http://127.0.0.1:3000')
  log('Farmacy listo en http://127.0.0.1:3000')
}

async function shutdown(reason) {
  if (shuttingDown) return
  shuttingDown = true
  log(`Cerrando Farmacy (${reason})...`)
  try { if (backendChild) backendChild.kill() } catch { /* ya cerrado */ }
  try {
    if (redisStartedByUs) {
      spawnSync(REDIS_CLI, ['-h', '127.0.0.1', '-p', String(REDIS_PORT), 'shutdown', 'nosave'], { windowsHide: true, timeout: 5000 })
    }
  } catch { /* sin redis */ }
  try {
    if (fs.existsSync(path.join(PGDATA, 'postmaster.pid'))) {
      spawnSync(path.join(PG_BIN, 'pg_ctl.exe'), ['stop', '-D', PGDATA, '-m', 'fast', '-w'], { windowsHide: true, timeout: 30000 })
    }
  } catch { /* sin postgres */ }
  log('Farmacy cerrado.')
  process.exit(0)
}

async function main() {
  fs.mkdirSync(LOG_DIR, { recursive: true })
  log('--- Inicio del lanzador de Farmacy ---')

  // Si ya hay un backend Farmacy sano (otra ventana abierta), no se duplica nada.
  if (await httpGetJson(HEALTH_URL)) {
    log('El backend de Farmacy ya está activo; se reutiliza.')
    return
  }

  await setupPostgres()
  await startRedis()
  await startBackend()

  // La app Tauri mantiene abierta la tubería stdin; al cerrar la app se cierra
  // stdin y aquí se apaga todo en orden. También se admite Ctrl+C / SIGTERM.
  process.stdin.resume()
  process.stdin.on('end', () => shutdown('app cerrada'))
  process.stdin.on('close', () => shutdown('app cerrada'))
  process.stdin.on('error', () => shutdown('app cerrada'))
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))

  // Si el backend muere por un error fatal, se registra y se mantiene el log.
  setInterval(() => { /* mantiene vivo el proceso */ }, 60000).unref()
}

main().catch(async (err) => {
  log(`ERROR: ${err && err.stack ? err.stack : err}`)
  await shutdown('error')
  process.exitCode = 1
})
