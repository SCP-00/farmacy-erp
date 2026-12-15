# Línea base de auditoría — Farmacy ERP

Fecha: 15 de diciembre de 2026. Entorno: Windows, Node 26.8.1, pnpm 10.34.7, sin Docker y sin PostgreSQL/Redis activos.

## Verificado ejecutando

| Comprobación | Resultado |
|---|---|
| `pnpm install --frozen-lockfile` | OK (exit 0) |
| `backend: pnpm test` | 40 archivos, **600 tests** recogidos; 238 pasan, 362 fallan, 20 archivos fallan. Causa principal: `ECONNREFUSED 127.0.0.1:6379` (Redis) y conexión rechazada a PostgreSQL; el entorno no tiene esos servicios. |
| `frontend: pnpm test -- --run` | 8 archivos, **96 tests** recogidos; 51 pasan, 45 fallan en 3 archivos (`localStorage`/`sessionStorage` indefinidos en `uiStore`/`authStore`/`carritoStore`). |
| `backend: pnpm run db:generate` + `prisma-postgenerate.js` | OK (exit 0) |
| `pnpm run demo:reset` sin confirmación | Rechaza: `Falta confirmación: define DEMO_RESET_CONFIRM=RESET` |
| `DEMO_RESET_CONFIRM=RESET pnpm run demo:reset` | Falla al conectar a PostgreSQL (servicio ausente), como se espera |

## Hallazgos

- **P0 — La suite no corre sin PostgreSQL + Redis + `.env`.** Las cifras del README (693 tests = 578 backend + 12 integración + 103 frontend) no se pudieron reproducir en frío: en este clon aparecieron 600 tests backend y 96 frontend. Hay que confirmar las cifras en CI o corregir el README.
- **P0 — `db:seed` estaba roto con TypeScript 6 + ts-node** (`TS5107`, `TS5109` por `moduleResolution` del tsconfig del backend). Cambiado el script a `tsx` (ya era dependencia de desarrollo en la raíz) y se verificó que `demo:reset` carga el cliente Prisma y llega a la guarda de confirmación.
- **P0 — Script de demo reproducible añadido:** `database/seeds/demo-reset.ts` (TRUNCATE de tablas de negocio + `seed.ts`) y `docs/demo.md`.
- **P1 — Pruebas de frontend de stores fallan en este entorno** por acceso a `localStorage` antes de que jsdom lo defina. Revisar `frontend/src/test/setup.ts` y la versión de jsdom 29 con Node 26.
- **P1 — `seed.ts` no es idempotente en lotes** (`create` sin upsert). Documentado en `docs/demo.md`.
- **P1 — Sin verificación de seguridad/concurrencia aquí:** los 5 archivos de integración (19 tests) requieren PostgreSQL real; no se ejecutaron.

## Siguiente paso

1. En una máquina con Docker: `docker compose -f docker-compose.dev.yml up -d`, migrar y ejecutar `demo:reset` completo.
2. Correr `pnpm test` y `pnpm run test:integration` con los servicios activos y corregir las cifras del README.
3. Revisar las pruebas de stores del frontend.
