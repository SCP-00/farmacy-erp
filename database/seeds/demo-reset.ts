/**
 * Reinicio reproducible de la demo (datos ficticios).
 *
 * Vacía todas las tablas del esquema public (excepto _prisma_migrations)
 * y vuelve a ejecutar seed.ts. Pensado para una demo pública o una LAN de
 * pruebas: cada reinicio deja la base exactamente en el estado semilla.
 *
 * Guardas:
 *   - Se niega a ejecutar con NODE_ENV=production.
 *   - Exige DEMO_RESET_CONFIRM=RESET para no borrar data por accidente.
 *
 * Uso (desde backend/):
 *   DEMO_RESET_CONFIRM=RESET pnpm run demo:reset
 */
import { PrismaClient } from '@prisma/client'
import { execFileSync } from 'child_process'
import * as path from 'path'

const prisma = new PrismaClient()

async function main() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('demo:reset no se ejecuta con NODE_ENV=production')
  }
  if (process.env.DEMO_RESET_CONFIRM !== 'RESET') {
    throw new Error('Falta confirmación: define DEMO_RESET_CONFIRM=RESET')
  }

  const tablas = await prisma.$queryRawUnsafe<{ tablename: string }[]>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'"
  )
  if (tablas.length > 0) {
    const lista = tablas.map((t) => `"${t.tablename.replace(/"/g, '""')}"`).join(', ')
    await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${lista} RESTART IDENTITY CASCADE`)
    console.log(`🧹 ${tablas.length} tablas vaciadas`)
  }
  await prisma.$disconnect()

  // seed.ts ejecuta main() al importarse y crea solo datos ficticios.
  const seedPath = path.join(__dirname, 'seed.ts')
  const runner = process.platform === 'win32' ? 'npx.cmd' : 'npx'
  execFileSync(runner, ['tsx', seedPath], {
    stdio: 'inherit',
    env: process.env,
    shell: process.platform === 'win32',
  })
  console.log('✅ Demo reiniciada con datos ficticios')
}

main().catch(async (e) => {
  console.error('❌ demo:reset:', e instanceof Error ? (e.message || String(e)) : e)
  await prisma.$disconnect().catch(() => {})
  process.exit(1)
})
