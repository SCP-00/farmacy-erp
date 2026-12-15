# Demo reproducible de Farmacy

Objetivo: dejar la base de datos en un estado conocido, con **datos ficticios**, para una demo pública o una LAN de pruebas.

## Requisitos

- PostgreSQL y Redis locales o en Docker (`docker compose -f docker-compose.dev.yml up -d`).
- `.env` en la raíz (copia de `.env.example`) con `DATABASE_URL` apuntando a esa base.
- Esquema aplicado (`pnpm run db:migrate:deploy` o `db:push` desde `backend/`) y Prisma Client generado (`pnpm run db:generate && node scripts/prisma-postgenerate.js`).

## Reiniciar la demo

```bash
cd backend
DEMO_RESET_CONFIRM=RESET pnpm run demo:reset
```

El script `database/seeds/demo-reset.ts`:

1. Se niega a ejecutar si `NODE_ENV=production`.
2. Exige `DEMO_RESET_CONFIRM=RESET`.
3. Vacía todas las tablas del esquema `public` excepto `_prisma_migrations` con `TRUNCATE ... RESTART IDENTITY CASCADE`.
4. Ejecuta `database/seeds/seed.ts`: 2 sucursales, 3 empleados, 8 categorías, 2 proveedores, 28 productos con estructura INVIMA/CUM, 27 lotes y 1 cliente demo.

Cuentas demo: ver la tabla del [README](../README.md#probarlo-sin-instalar-nada).

## Estado verificado

- El script fue probado hasta la fase de guardas en un entorno **sin PostgreSQL**: sin la variable de confirmación responde `Falta confirmación`; con la variable intenta conectar y falla con el error de conexión de Prisma.
- La ejecución completa del reinicio (TRUNCATE + seeds) **no se pudo verificar** en esa máquina porque no hay servidor PostgreSQL ni Docker instalados.

## Limitaciones conocidas

- `seed.ts` no es idempotente para lotes: ejecutarlo dos veces sin `demo:reset` duplica lotes activos. Para volver siempre al estado inicial usa `demo:reset`.
- No incluye usuarios reales ni credenciales de producción: todas las cuentas y datos son ficticios.
