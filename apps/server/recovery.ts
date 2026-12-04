import { DatabaseSync, backup } from 'node:sqlite'
import { chmod, link, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { applicationId, schemaVersion } from './store.ts'

export async function copyDatabase(source: string, destination: string, revoke = false) {
  if (!(await lstat(source)).isFile()) throw new Error('Origem deve ser um arquivo regular.')
  async function ensureNoSidecars(path: string) {
    for (const sidecar of ['-wal', '-shm', '-journal']) {
      if (await lstat(path + sidecar).then(() => true, error => {
        if (error.code === 'ENOENT') return false
        throw error
      })) throw new Error('Foram encontrados arquivos auxiliares do SQLite.')
    }
  }
  if (revoke) await ensureNoSidecars(source)
  await ensureNoSidecars(destination)
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
  const temp = await mkdtemp(join(dirname(destination), '.vps-copy-'))
  const copy = join(temp, 'monitor.sqlite')
  try {
    const input = new DatabaseSync(source, { readOnly: true })
    try {
      input.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=5000')
      await backup(input, copy, { rate: 64 })
    } finally {
      input.close()
    }
    const output = new DatabaseSync(copy)
    try {
      output.exec('PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE')
      if (output.prepare('PRAGMA application_id').get()?.application_id !== applicationId ||
        !Array.from({ length: schemaVersion }, (_, index) => index + 1).includes(Number(output.prepare('PRAGMA user_version').get()?.user_version)) ||
        output.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok') throw new Error('Banco inválido.')
      if (revoke) output.exec('DELETE FROM sessions')
    } finally {
      output.close()
    }
    await chmod(copy, 0o600)
    // Publish the completed file atomically, failing if the destination already exists.
    await link(copy, destination)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
