// The installed app's resources with the encrypted editing engine opened next to them, for tests that call the helpers
// directly. Needs the pack's key in EWC_PACK_KEY. (The app does the same in sidecar/src/core.ts.)
import { createDecipheriv } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export function openPack(resources, into) {
  const file = path.join(resources, 'core.pack')
  if (!fs.existsSync(file)) return resources
  if (!process.env.EWC_PACK_KEY) throw new Error('EWC_PACK_KEY is not set')
  const buf = fs.readFileSync(file)
  const d = createDecipheriv('aes-256-gcm', Buffer.from(process.env.EWC_PACK_KEY, 'base64'), buf.subarray(4, 16))
  d.setAAD(Buffer.from(JSON.parse(fs.readFileSync(path.join(resources, 'core.json'), 'utf8')).pack))
  d.setAuthTag(buf.subarray(16, 32))
  const plain = Buffer.concat([d.update(buf.subarray(32)), d.final()])
  fs.cpSync(resources, into, { recursive: true, filter: (f) => path.basename(f) !== 'core.pack' })
  let at = 4 + plain.readUInt32BE(0)
  for (const f of JSON.parse(plain.subarray(4, at))) {
    const to = path.join(into, f.path)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.writeFileSync(to, plain.subarray(at, (at += f.size)), { mode: f.exec ? 0o755 : 0o644 })
  }
  return into
}
