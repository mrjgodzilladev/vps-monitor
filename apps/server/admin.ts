import { stdin, stderr } from 'node:process'
import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { config } from './config.ts'
import { openStore } from './store.ts'
import { createAccount } from './auth.ts'

async function secret(prompt: string) {
  stderr.write(prompt)
  const previous = stdin.isRaw
  stdin.setRawMode(true)
  stdin.resume()
  let value: number[] = []
  try {
    return await new Promise<string>((resolve, reject) => {
      const input = (chunk: Buffer) => {
        for (const byte of chunk) {
          if (byte === 3 || byte === 4 || byte === 13 || byte === 10) {
            stdin.off('data', input)
            if (byte === 3 || byte === 4) reject(new Error('Cancelado.'))
            else resolve(Buffer.from(value).toString('utf8'))
            return
          }
          if (byte === 127 || byte === 8) {
            if (value.length) {
              while ((value.pop()! & 0xc0) === 0x80 && value.length) { /* remove UTF-8 continuation bytes */ }
            }
          } else if (byte >= 32) value.push(byte)
          if (value.length > 256) {
            stdin.off('data', input)
            reject(new Error('Senha longa demais.'))
            return
          }
        }
      }
      stdin.on('data', input)
    })
  } finally {
    value.fill(0)
    value = []
    stdin.setRawMode(previous)
    stdin.pause()
    stderr.write('\n')
  }
}

process.umask(0o077)
try {
  const name = process.argv[2]
  if (!stdin.isTTY || !name || process.argv.length !== 3) throw new Error('Uso em terminal interativo: npm run admin -- NOME')
  const password = await secret('Nova senha: ')
  if (password !== await secret('Confirme a senha: ')) throw new Error('As senhas divergem.')
  const { db: path } = config()
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const store = openStore(path)
  try { await createAccount(store, name, password) } finally { store.db.close() }
  console.info('Conta administrativa atualizada. Sessões anteriores revogadas.')
} catch (error) {
  console.error(error instanceof Error && ['Cancelado.', 'As senhas divergem.', 'Senha longa demais.', 'Uso em terminal interativo: npm run admin -- NOME'].includes(error.message)
    ? error.message : 'Falha ao criar a conta. Confira nome, senha (14 a 256 bytes) e permissões.')
  process.exitCode = 1
}
