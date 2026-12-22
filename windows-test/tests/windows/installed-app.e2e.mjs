// End-to-end check of the *installed* Windows app (the NSIS build a customer downloads), on real Windows.
// Drives the real Tauri shell and WebView2 through tauri-driver + msedgedriver (WebDriver). A fake license
// server and the scripted mock editor stand in for payments and Claude; everything else is the shipped code:
// native IPC, Credential Manager, the bundled Node worker, managed tool downloads, `rf` through Git Bash,
// the Rust media worker, asset-protocol previews, export, and a restart.
//
//   node tests/windows/installed-app.e2e.mjs --app <editwithchat.exe> --driver <tauri-driver.exe>
//     --edge-driver <msedgedriver.exe> [--out <screenshots/report dir>]
import { spawn, execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'
import { parseArgs } from 'node:util'

const { values: opt } = parseArgs({
  options: {
    app: { type: 'string' },
    driver: { type: 'string', default: 'tauri-driver' },
    'edge-driver': { type: 'string' },
    out: { type: 'string', default: path.resolve('windows-e2e') }
  }
})
if (!opt.app || !opt['edge-driver']) throw new Error('--app and --edge-driver are required')

const repo = path.resolve(import.meta.dirname, '../..')
const out = path.resolve(opt.out)
fs.mkdirSync(out, { recursive: true })
// The app's folder has a space and Telugu letters in it, like a real Windows account name.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ewc తారక్ user-'))
const home = path.join(tmp, 'AppData')
const projectsDir = path.join(tmp, 'Videos 日本語')
fs.mkdirSync(projectsDir, { recursive: true })
const report = { steps: [] }

// --- fake license server (same contract as tests/e2e/harness.ts) ---
const testProductId = JSON.parse(fs.readFileSync(path.join(repo, 'resources/config/app-config.json'), 'utf8')).dodo.testProductId || 'pdt_test'
const dodo = http.createServer((req, res) => {
  let body = ''
  req.on('data', c => (body += c))
  req.on('end', () => {
    const j = JSON.parse(body || '{}')
    res.setHeader('Content-Type', 'application/json')
    if (j.license_key !== 'RF-TEST-KEY-0001') {
      res.statusCode = 404
      return res.end(JSON.stringify({ message: 'License key not found' }))
    }
    res.statusCode = req.url === '/licenses/activate' ? 201 : 200
    res.end(JSON.stringify({ id: 'lki_e2e', name: j.name, license_key_id: 'lk_1', product: { product_id: testProductId, name: 'EditWithChat' }, customer: { email: 'creator@example.com' } }))
  })
})
await new Promise(r => dodo.listen(0, '127.0.0.1', r))

// tauri-driver → msedgedriver → the app: the app inherits this environment.
const appEnv = {
  REELFORGE_HOME: home,
  REELFORGE_PROJECTS: projectsDir,
  REELFORGE_DODO_BASE_URL: `http://127.0.0.1:${dodo.address().port}`,
  REELFORGE_DODO_MODE: 'test',
  REELFORGE_MOCK_AGENT: '1',
  REELFORGE_TEST_NO_TRASH: '1'
}
const driver = spawn(opt.driver, ['--native-driver', opt['edge-driver']], { env: { ...process.env, ...appEnv }, stdio: 'inherit' })

// --- minimal WebDriver client ---
const base = 'http://127.0.0.1:4444'
let sid = null
async function wd(method, url, body) {
  const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(`WebDriver ${method} ${url}: ${r.status} ${JSON.stringify(j.value ?? j).slice(0, 800)}`)
  return j.value
}
/** Runs `fn` in the app window and returns its (awaited) result. */
async function run(fn, ...args) {
  const script = `const done = arguments[arguments.length - 1]
    Promise.resolve().then(() => (${fn})(...Array.from(arguments).slice(0, -1)))
      .then(v => done({ ok: true, v: v === undefined ? null : v }), e => done({ ok: false, e: String((e && e.message) || e) }))`
  const r = await wd('POST', `/session/${sid}/execute/async`, { script, args })
  if (!r?.ok) throw new Error(r?.e ?? 'script failed')
  return r.v
}
const rf = (method, ...args) => run((m, a) => window.rf[m](...a), method, args)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const fatal = message => Object.assign(new Error(message), { fatal: true })
/** Polls `fn` until it returns something truthy; errors made with fatal() stop at once. */
async function waitFor(what, fn, timeoutMs, everyMs = 1000) {
  const until = Date.now() + timeoutMs
  let last
  for (;;) {
    try { last = await fn(); if (last) return last } catch (e) { if (e.fatal) throw e; last = e.message }
    if (Date.now() > until) throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for ${what}${typeof last === 'string' ? ` (last: ${last})` : ''}`)
    await sleep(everyMs)
  }
}
async function shot(name) {
  if (!sid) return
  const png = await wd('GET', `/session/${sid}/screenshot`)
  fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(png, 'base64'))
}
async function step(name, fn) {
  const started = Date.now()
  console.log(`\n▶ ${name}`)
  try {
    const result = await fn()
    const seconds = (Date.now() - started) / 1000
    report.steps.push({ name, ok: true, seconds })
    console.log(`✔ ${name} (${seconds.toFixed(1)}s)`)
    return result
  } catch (e) {
    report.steps.push({ name, ok: false, error: e.message })
    console.error(`✘ ${name}: ${e.message}`)
    await shot(`FAILED ${name.replace(/[^\w]+/g, '-')}`).catch(() => undefined)
    throw e
  }
}
async function openApp() {
  await waitFor('tauri-driver', () => fetch(`${base}/status`).then(r => r.ok, () => false), 30_000, 500)
  sid = (await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'wry', 'tauri:options': { application: opt.app } } } })).sessionId
  await wd('POST', `/session/${sid}/timeouts`, { script: 300_000 })
}
/** Waits for React to put something on screen, and fails on the startup error screen. */
async function rendered() {
  const text = await waitFor('the window to render (blank screen)', () => run(() => document.getElementById('root')?.innerText.trim() || ''), 90_000)
  if (/couldn.t start/i.test(text)) throw new Error(`Startup error screen:\n${text}`)
  return text
}
async function closeApp() {
  if (sid) await wd('DELETE', `/session/${sid}`).catch(() => undefined)
  sid = null
}

let failed = false
try {
  await openApp()
  await step('window renders (not blank)', async () => {
    const text = await rendered()
    await shot('01-first-screen')
    if (!/license key/i.test(text)) throw new Error(`Expected the license screen, got:\n${text.slice(0, 400)}`)
  })
  await step('native side: platform and test environment', async () => {
    const theme = await rf('getTheme')
    if (theme.platform !== 'win32') throw new Error(`platform is ${theme.platform}`)
    const settings = await rf('getSettings')
    if (path.resolve(settings.storageDir).toLowerCase() !== projectsDir.toLowerCase()) throw new Error(`The test environment did not reach the app: storageDir is ${settings.storageDir}`)
  })
  await step('license activation', async () => {
    const state = await rf('licenseActivate', 'RF-TEST-KEY-0001')
    if (state.status !== 'active') throw new Error(`license status ${state.status}`)
    await sleep(800)
    await shot('02-licensed')
  })
  await step('one button: the editing package, without naming what is in it', async () => {
    const text = await waitFor('the package screen', () => run(() => { const t = document.body.innerText; return /Get your editing package/.test(t) && t }), 30_000)
    if (/FFmpeg|Python|Whisper|HyperFrames|Node\.js|Git Bash|Claude Code|PowerShell/i.test(text)) throw new Error(`Technical names on screen:\n${text}`)
    await run(() => { [...document.querySelectorAll('button')].find(b => /Download editing package/.test(b.innerText)).click() })
    await sleep(3000)
    await shot('02b-package-downloading')
  })
  await step('managed tools download and install', async () => {
    let seen = ''
    const tools = await waitFor('the recommended tools', async () => {
      const list = (await rf('toolsList')).filter(t => t.recommended && t.status !== 'unsupported')
      const line = list.map(t => `${t.id}:${t.status}${t.progress != null ? ` ${Math.round(t.progress * 100)}%` : ''}`).join(' ')
      if (line !== seen) console.log(`  ${(seen = line)}`)
      const broken = list.filter(t => t.status === 'error')
      if (broken.length) throw fatal(broken.map(t => `${t.id}: ${t.error}`).join('\n'))
      return list.every(t => t.status === 'installed') && list
    }, 45 * 60_000, 5000)
    report.tools = tools.map(t => ({ id: t.id, version: t.installedVersion }))
  })
  await step('nobody has to install anything: Claude is there and asks for a sign-in', async () => {
    await rf('claudeSetMode', 'claude-code')
    const status = await rf('claudeTest')
    report.claude = status
    if (!status.compatible || !status.binaryPath) throw new Error(`Claude is not ready: ${JSON.stringify(status)}`)
    if (!status.binaryPath.toLowerCase().startsWith(home.toLowerCase())) throw new Error(`Not the app's own copy: ${status.binaryPath}`)
    if (status.loggedIn !== false || !/Sign in to Claude/.test(status.error ?? '')) throw new Error(`Expected "sign in", got ${JSON.stringify(status)}`)
    const { url } = await rf('claudeSignInStart')
    await rf('claudeSignInCancel')
    if (!/^https:\/\/(claude\.(ai|com)|console\.anthropic\.com|platform\.claude\.com)\//.test(url ?? '')) throw new Error(`No sign-in link: ${url}`)
  })
  await step('motion graphics render', async () => {
    const dir = path.join(tmp, 'motion')
    fs.mkdirSync(dir) // (not cpSync: older Node mangles non-English folder names on Windows)
    fs.writeFileSync(path.join(dir, 'index.html'), fs.readFileSync(path.join(import.meta.dirname, 'motion', 'index.html')))
    const tools = path.join(home, 'tools')
    const env = { SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP, USERPROFILE: process.env.USERPROFILE, LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA, PATH: [path.join(tools, 'node'), path.join(tools, 'ffmpeg', 'bin'), path.join(process.env.SystemRoot, 'System32')].join(';'), HYPERFRAMES_BROWSER_PATH: path.join(tools, 'hyperframes-chrome', 'chrome-headless-shell.exe'), HYPERFRAMES_NO_TELEMETRY: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1' }
    const pkg = path.join(tools, 'hyperframes', 'node_modules', 'hyperframes')
    const bin = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8')).bin
    execFileSync(path.join(tools, 'node', 'node.exe'), [path.join(pkg, typeof bin === 'string' ? bin : bin.hyperframes), 'render', '.', '-o', 'out.mp4'], { cwd: dir, env, stdio: 'inherit', timeout: 240_000 })
    if (!(fs.statSync(path.join(dir, 'out.mp4')).size > 1000)) throw new Error('empty render')
  })
  await step('home screen after onboarding', async () => {
    await rf('setSettings', { onboarded: true })
    await wd('POST', `/session/${sid}/execute/sync`, { script: 'setTimeout(() => location.reload(), 50)', args: [] })
    await sleep(1500)
    await rendered()
    await shot('03-home')
  })
  const fixture = path.join(projectsDir, "O'Brien's Inbox", "O'Brien's sample clip 日本語.mp4")
  fs.mkdirSync(path.dirname(fixture), { recursive: true })
  fs.copyFileSync(process.env.EWC_E2E_CLIP || path.join(repo, 'tests/fixtures/sample-talking-head.mp4'), fixture)
  const id = await step('create a project from a file with spaces, apostrophes and unicode in its path', async () => {
    const p = await rf('projectCreate', { name: "O'Brien's Windows e2e 日本語", styleId: 'tool-showcase', rawFiles: [fixture], assetFiles: [], brief: '', targetLengthSec: null })
    return p.id
  })
  const version = await step('first cut by the editor (rf through Git Bash, media worker)', async () => {
    await rf('agentSend', id, 'Start editing: make the first cut using the tool-showcase style.', [])
    try {
      return await waitFor('version 1', async () => {
        const [versions, running] = await Promise.all([rf('projectVersions', id), rf('agentRunning', id)])
        if (versions.length && !running) return versions[0]
        if (!running && !versions.length) {
          await sleep(2000)
          if (!(await rf('agentRunning', id)) && !(await rf('projectVersions', id)).length) throw fatal('The editor stopped without making a version')
        }
        return null
      }, 30 * 60_000, 3000)
    } finally {
      const history = await rf('agentHistory', id).catch(() => [])
      fs.writeFileSync(path.join(out, 'agent-history.json'), JSON.stringify(history, null, 2))
      for (const item of history.filter(i => i.role === 'step' && i.step?.status !== 'done')) console.log(`  step ${item.step?.status}: ${item.text}\n${String(item.step?.output ?? item.step?.detail ?? '').slice(-1500)}`)
    }
  })
  await step('editor plays the cut (asset protocol + CSP)', async () => {
    await run(id => { location.hash = `/project/${id}` }, id)
    const state = await waitFor('a playable <video>', () => run(() => {
      const v = [...document.querySelectorAll('video')].find(v => v.currentSrc)
      if (!v) return null
      if (v.error) return { error: `MediaError ${v.error.code}: ${v.error.message}`, src: v.currentSrc }
      return v.readyState >= 1 ? { duration: v.duration, src: v.currentSrc } : null
    }), 60_000)
    await shot('04-editor')
    if (state.error) throw new Error(`${state.error} (${state.src})`)
    report.preview = state
  })
  const exportVersion = await step('timeline edit, rapid double-undo and redo', async () => {
    const before = await rf('historyGet', id)
    if (before.head !== version.n) throw new Error(`Expected initial head ${version.n}, got ${before.head}`)
    const view = await rf('projectTimeline', id, before.head)
    const cap = view.scene?.captions?.lines?.[0]
    if (!cap) throw new Error('Expected at least one caption line on the timeline')
    const afterCap = await rf('editApply', id, [{ type: 'caption.text', i0: cap.i0, i1: cap.i1, text: 'Edited on Windows' }])
    const afterLook = await rf('editApply', id, [{ type: 'adjust.set', adjust: { exposure: 15 } }])
    if (!(afterLook.head > afterCap.head && afterCap.head > before.head)) throw new Error(`Unexpected heads: ${before.head} -> ${afterCap.head} -> ${afterLook.head}`)
    // Rapid double-undo must settle cleanly back to the pre-edit checkpoint without races.
    await Promise.all([rf('historyUndo', id), rf('historyUndo', id)])
    const undone = await rf('historyGet', id)
    if (undone.head !== before.head) throw new Error(`Expected head ${before.head} after double undo, got ${undone.head}`)
    const redone = await rf('historyRedo', id)
    if (redone.head !== afterCap.head) throw new Error(`Expected head ${afterCap.head} after redo, got ${redone.head}`)
    return redone.head
  })
  await step('export MP4 with edited captions SRT (apostrophe + unicode path)', async () => {
    const outPath = path.join(projectsDir, "O'Brien's Export", "O'Brien's final 日本語.mp4")
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    const result = await rf('exportVideo', { projectId: id, versionN: exportVersion, outPath, srt: true })
    if (!result.ok) throw new Error(result.error ?? 'export failed')
    const ffprobe = path.join(home, 'tools', 'ffmpeg', 'bin', 'ffprobe.exe')
    const probe = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', result.file ?? outPath], { encoding: 'utf8' }))
    const video = probe.streams.find(s => s.codec_type === 'video')
    const audio = probe.streams.find(s => s.codec_type === 'audio')
    report.export = { file: result.file, srt: result.srtFile, width: video?.width, height: video?.height, vcodec: video?.codec_name, acodec: audio?.codec_name, duration: Number(probe.format.duration) }
    if (!video || !audio || !(report.export.duration > 0.5)) throw new Error(`Bad export: ${JSON.stringify(report.export)}`)
    if (!result.srtFile || !fs.existsSync(result.srtFile)) throw new Error(`Missing ${result.srtFile}`)
    const srtText = fs.readFileSync(result.srtFile, 'utf8')
    if (!srtText.includes('Edited on Windows')) throw new Error(`Edited caption missing from SRT:\n${srtText.slice(0, 400)}`)
  })
  if (process.env.EWC_E2E_HINDI) await step('Hindi speech on Auto gives readable English captions', async () => {
    const clip = path.join(projectsDir, 'हिन्दी.mp4') // (the app only takes files from its own folders or the file picker)
    fs.copyFileSync(process.env.EWC_E2E_HINDI, clip)
    const p = await rf('projectCreate', { name: 'Hindi', styleId: 'tool-showcase', rawFiles: [clip], assetFiles: [], brief: '', targetLengthSec: null })
    await rf('agentSend', p.id, 'Start editing.', [])
    await waitFor('the Hindi cut', async () => (await rf('projectVersions', p.id)).length && !(await rf('agentRunning', p.id)), 15 * 60_000, 3000)
    const t = JSON.parse(fs.readFileSync(path.join((await rf('projectGet', p.id)).dir, 'work', 'transcript.json'), 'utf8'))
    const text = t.words.map(w => w.word).join(' ')
    report.hindi = { spoken: t.spoken, text }
    console.log(`  heard ${t.spoken}: ${text}`)
    if (!t.spoken || t.spoken === 'en') throw new Error(`language heard: ${t.spoken}`)
    if (!/video/i.test(text) || !/caption/i.test(text) || !/three|3/i.test(text) || [...text].some(c => c > '\u024f' && !/[\u2000-\u206f]/.test(c))) throw new Error(`not readable English: ${text}`)
  })
  await step('trash / delete a project cleanly', async () => {
    const scratch = await rf('projectCreate', { name: 'Scratch to delete', styleId: 'tool-showcase', rawFiles: [fixture], assetFiles: [], brief: '', targetLengthSec: null })
    await rf('projectDelete', scratch.id)
    const remaining = await rf('projectsList')
    if (remaining.some(p => p.id === scratch.id)) throw new Error('Deleted project still listed')
    if (!remaining.some(p => p.id === id)) throw new Error('Main project disappeared after deleting scratch project')
  })
  await step('restart keeps license and projects (Credential Manager)', async () => {
    await closeApp()
    await sleep(3000)
    await openApp()
    await rendered()
    const [license, projects] = await Promise.all([rf('licenseState'), rf('projectsList')])
    if (license.status !== 'active') throw new Error(`license after restart: ${license.status}`)
    if (!projects.some(p => p.id === id)) throw new Error('project missing after restart')
    await shot('05-after-restart')
  })
} catch (e) {
  failed = true
  if (!report.steps.some(s => !s.ok)) report.steps.push({ name: 'harness', ok: false, error: e.message })
} finally {
  await closeApp()
  driver.kill()
  dodo.close()
  // The app's own log explains most failures (Settings → Logs shows the same file).
  const log = path.join(home, 'logs', 'reelforge.log')
  if (fs.existsSync(log)) fs.copyFileSync(log, path.join(out, 'reelforge.log'))
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2))
}
console.log(`\n${failed ? 'FAILED' : 'PASSED'}: ${report.steps.filter(s => s.ok).length}/${report.steps.length} steps. Screenshots and logs: ${out}`)
process.exit(failed ? 1 : 0)
