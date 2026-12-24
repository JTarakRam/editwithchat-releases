// Starts the installed app's own background service on Windows in the situations that used to end in "couldn't start",
// using real Windows locks and permissions. All at once, each in its own data folder.
//   node startup.mjs <node.exe> <sidecar\index.cjs> <app-resources> <empty work dir>
import { spawn, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
const [node, sidecar, resources, work] = process.argv.slice(2)
const LIMIT = 45_000
const me = `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
const deny = (dir) => { execFileSync('icacls', [dir, '/deny', `${me}:(OI)(CI)(W)`]); return () => execFileSync('icacls', [dir, '/remove:d', me]) }
const seed = (data, storageDir) => {
  const db = new DatabaseSync(path.join(data, 'reelforge.db'))
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  if (storageDir) db.prepare('INSERT INTO settings VALUES (?, ?)').run('settings', JSON.stringify({ storageDir }))
  return db
}
async function run(name, { prep, res = resources, expect }) {
  const root = path.join(work, name.replace(/\W+/g, '-')), data = path.join(root, 'data'), videos = path.join(root, 'Videos')
  fs.mkdirSync(data, { recursive: true })
  const undo = await prep?.({ root, data, videos })
  const t0 = Date.now()
  const w = spawn(node, [sidecar], { env: { ...process.env, REELFORGE_HOME: data, REELFORGE_PROJECTS: path.join(videos, 'EditWithChat'), EWC_RESOURCES: res } })
  let buf = '', settings = null
  const outcome = await new Promise((done) => {
    const t = setTimeout(() => done('no answer'), LIMIT)
    w.on('exit', (c) => { clearTimeout(t); done(`exit ${c}`) })
    w.stdin.on('error', () => undefined)
    w.stdout.on('data', (b) => {
      buf += b
      const lines = buf.split('\n')
      buf = lines.pop()
      for (const m of lines.map((l) => JSON.parse(l))) {
        if (m.kind === 'host') w.stdin.write(JSON.stringify({ kind: 'host-result', id: m.id, value: null }) + '\n')
        if (m.kind === 'ready') w.stdin.write(JSON.stringify({ kind: 'request', id: 1, method: 'getSettings', args: [] }) + '\n')
        if (m.kind === 'result' && m.id === 1) { settings = m.value; clearTimeout(t); done('ready') }
        if (m.kind === 'failed') { clearTimeout(t); done(`failed: ${m.message}`) }
      }
    })
    w.stdin.write(JSON.stringify({ kind: 'init', value: { version: 'test', secretKey: randomBytes(32).toString('base64') } }) + '\n')
  })
  const ok = await expect({ outcome, settings, data, videos })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${((Date.now() - t0) / 1000).toFixed(1)}s)  ${outcome.split('\n').join(' | ').slice(0, 300)}${settings ? `  reels: ${settings.storageDir}` : ''}`)
  w.kill()
  await undo?.()
  return ok
}
const ready = ({ outcome }) => outcome === 'ready'
const results = await Promise.all([
  run('healthy', { expect: ready }),
  run('Videos folder blocked', { prep: ({ videos }) => { fs.mkdirSync(videos, { recursive: true }); return deny(videos) }, expect: ({ outcome, settings, data }) => outcome === 'ready' && settings.storageDir === path.join(data, 'projects') }),
  run('drive unplugged', { prep: ({ data }) => { seed(data, 'Q:\\Reels').close() }, expect: ({ outcome, settings }) => outcome === 'ready' && settings.storageDir === 'Q:\\Reels' }),
  run('database locked for 4 s', { prep: ({ data }) => { const db = seed(data); db.exec('BEGIN EXCLUSIVE'); setTimeout(() => { db.exec('COMMIT'); db.close() }, 4000) }, expect: ready }),
  run('database damaged', { prep: ({ data }) => { fs.writeFileSync(path.join(data, 'reelforge.db'), randomBytes(20_000)) }, expect: ({ outcome, data }) => outcome === 'ready' && fs.readdirSync(data).some((f) => f.startsWith('reelforge.db.damaged-')) }),
  run('leftover file locked', {
    prep: async ({ data, videos }) => {
      const reel = path.join(videos, 'EditWithChat', 'reel'), file = path.join(reel, 'renders', '.draft', 'x.mp4')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, 'x')
      const db = seed(data)
      db.exec("CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, dir TEXT NOT NULL, style_id TEXT NOT NULL, brief TEXT NOT NULL DEFAULT '', target_length_sec REAL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, duration_sec REAL, thumbnail TEXT, session_id TEXT)")
      db.prepare('INSERT INTO projects(id, name, dir, style_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('p', 'p', reel, 'clean', 'x', 'x')
      db.close()
      const ps = spawn('powershell', ['-NoProfile', '-Command', `$f = [IO.File]::Open('${file}', 'Open', 'Read', 'None'); 'held'; Start-Sleep 60`])
      await new Promise((r) => ps.stdout.once('data', r))
      return () => { ps.kill() }
    },
    expect: ready
  }),
  run('app files missing', { res: path.join(work, 'nothing'), expect: ({ outcome }) => /^failed: .*files are missing/.test(outcome) }),
  run('data folder blocked', { prep: ({ data }) => deny(data), expect: ({ outcome }) => /^failed: .*allowed to save/.test(outcome) })
])
console.log(results.every(Boolean) ? 'ALL PASSED' : 'SOME FAILED')
process.exit(results.every(Boolean) ? 0 : 1)
