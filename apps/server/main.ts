import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { makeApp } from './app.ts'
import { config } from './config.ts'

process.umask(0o077)
try {
  const options = config(process.argv.includes('--demo'))
  if (!options.demo) await mkdir(dirname(options.db), { recursive: true, mode: 0o700 })
  const { app } = makeApp(options)
  try {
    await app.listen({ host: '127.0.0.1', port: options.port })
  } catch {
    await app.close()
    throw new Error()
  }
  const shutdown = () => { void app.close().catch(() => { process.exitCode = 1 }) }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  console.info(`VPS Monitor · http://127.0.0.1:${options.port}`)
} catch {
  console.error('Não foi possível iniciar. Confira a configuração, o banco e a porta de escuta.')
  process.exitCode = 1
}
