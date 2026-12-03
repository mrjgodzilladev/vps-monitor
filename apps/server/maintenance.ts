import { resolve } from 'node:path'
import { config } from './config.ts'
import { copyDatabase } from './recovery.ts'

process.umask(0o077)
const [command, file, destination] = process.argv.slice(2)
try {
  if (command === 'backup' && file && !destination && process.argv.length === 4) {
    await copyDatabase(config().db, resolve(file))
  } else if (command === 'restore' && file && destination && process.argv.length === 5) {
    await copyDatabase(resolve(file), resolve(destination), true)
  } else {
    throw new Error()
  }
  console.info('Cópia SQLite verificada e concluída.')
} catch {
  console.error('Operação recusada. Use backup ARQUIVO_NOVO ou restore BACKUP BANCO_NOVO e confira integridade e permissões.')
  process.exitCode = 1
}
