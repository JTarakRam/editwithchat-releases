// The new graphics with an installed app's own tools: captions in the picked font, clear and split graphics drawn by
// HyperFrames, and the export. Fails when a graphic is missing, hides the video behind black, or a font is a stand-in.
//   node tests/windows/graphics.mjs <app data folder> <app resources folder> <clip.mp4> <empty work folder>
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { openPack } from './open-pack.mjs'
const [home, shipped, clip, work] = process.argv.slice(2).map((p) => path.resolve(p))
const resources = openPack(shipped, path.join(work, 'app-resources'))
const win = process.platform === 'win32'
const bin = path.join(home, 'tools', 'bin')
const python = path.join(home, 'python', 'venvs', 'helpers', win ? 'Scripts/python.exe' : 'bin/python3')
const dir = path.join(work, 'My reel తారక్')
for (const d of ['raw', 'work', '.claude']) fs.mkdirSync(path.join(dir, d), { recursive: true })
fs.copyFileSync(clip, path.join(dir, 'raw', 'clip.mp4'))
const chrome = path.join(home, 'tools', 'hyperframes-chrome', 'chrome-headless-shell.exe')
// Windows has no shortcuts in tools/bin: the app puts every tool's own folder on the path (manager.ts toolEnv)
const manifest = JSON.parse(fs.readFileSync(path.join(resources, 'manifest', win ? 'windows-x64.json' : 'components.json'), 'utf8'))
const dirs = [bin, ...manifest.components.filter((c) => !c.unsupported).flatMap((c) => Object.values(c.links).map((rel) => path.dirname(path.join(home, rel)))), path.join(home, win ? 'tools/node' : 'tools/node/bin')]
const env = { ...process.env, PATH: [...new Set(dirs), process.env.PATH].join(path.delimiter), PYTHONUTF8: '1', RF_PYTHON: python, RF_PROJECT_DIR: dir, RF_APP_SUPPORT: home, RF_FONTS_DIR: path.join(home, 'assets', 'fonts'), RF_SFX_DIR: path.join(home, 'assets', 'sfx'),
  HYPERFRAMES_CONFIG_DIR: path.join(home, 'tools/hyperframes/home'), HYPERFRAMES_MEDIA_HOME: path.join(home, 'tools/hyperframes/media'), HYPERFRAMES_FONT_CACHE_DIR: path.join(home, 'tools/hyperframes/fonts'), HYPERFRAMES_NO_TELEMETRY: '1', HYPERFRAMES_NO_UPDATE_CHECK: '1', HYPERFRAMES_SKIP_SKILLS: '1', ...(fs.existsSync(chrome) ? { HYPERFRAMES_BROWSER_PATH: chrome } : {}) }
if (win) for (const k of Object.keys(env)) if (k !== 'PATH' && k.toUpperCase() === 'PATH') delete env[k]
const problems = []
const rf = (...args) => {
  const t = Date.now()
  const r = spawnSync(python, [path.join(resources, 'helpers', 'rf.py'), ...args], { env, cwd: dir, encoding: 'utf8', maxBuffer: 1 << 26 })
  console.log(`rf ${args.join(' ')} → ${r.status} (${((Date.now() - t) / 1000).toFixed(1)}s) ${(r.status ? r.stderr : r.stdout).trim().slice(r.status ? -2500 : -600)}`)
  if (r.status) problems.push(`rf ${args[0]} failed`)
  return r.status ? null : JSON.parse(r.stdout.trim().split('\n').pop())
}
const put = (f, j) => fs.writeFileSync(path.join(dir, f), JSON.stringify(j))
const tool = (name) => (win ? path.join(home, 'tools/ffmpeg/bin', `${name}.exe`) : path.join(bin, name))
const ff = (...args) => spawnSync(tool('ffmpeg'), args, { cwd: dir, env, encoding: 'buffer', maxBuffer: 1 << 28 })

put('work/brief.json', { platform: 'instagram-reels', aspect: '9:16' })
put('.claude/style.json', { captions: { font: 'Montserrat', size: 98, weight: 'black', highlight: '#FFD60A', soft: true, emphasis: true, reveal: true, max_words: 3, animation: 'pop' } })
if (!rf('ingest')) process.exit(1)
const words = 'so 73 percent of people leave and this is what you do instead of that every day'.split(' ').map((word, i) => ({ word, start: i * 0.35, end: i * 0.35 + 0.3, i }))
put('work/transcript_cut.json', { words })
const src = JSON.parse(spawnSync(tool('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', 'work/source.mp4'], { cwd: dir, env, encoding: 'utf8' }).stdout)
const kept = Number(src.format.duration)
put('work/cut_map.json', { segments: [{ start: 0, end: kept }], kept })
fs.copyFileSync(path.join(dir, 'work/source.mp4'), path.join(dir, 'work/cut.mp4'))
rf('face', '0.3,0.2,0.4,0.25')
rf('captions')
rf('timeline', 'init')
put('work/graphics.json', [{ type: 'stat', text: '73%', label: 'of people leave', on: '73 percent', dur: 1.4 }, { type: 'compare', left: ['Before', 'Two hours'], right: ['After', 'Ten minutes'], at: 2.6, dur: 1.6 }])
const made = rf('graphic', 'batch', 'work/graphics.json')
rf('grade')
rf('render', '--note', 'test')

/** Average colour of a part of the exported frame (fractions of the frame). */
const colour = (file, t, [x, y, w, h]) => [...ff('-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', `crop=iw*${w}:ih*${h}:iw*${x}:ih*${y},scale=1:1:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-').stdout]
const draft = 'renders/.draft/draft.mp4'
if (made) {
  const [stat, compare] = made.graphics
  if (win !== stat.file.endsWith('.webm')) problems.push(`wrong kind of file for this computer: ${stat.file}`)
  // the clear graphic leaves the picture above it as it was
  const t = stat.start + 0.9
  const [shown, before] = [colour(draft, t, [0.05, 0.02, 0.9, 0.1]), colour('work/source.mp4', t, [0.05, 0.02, 0.9, 0.1])]
  console.log('behind the graphic', shown, 'footage', before)
  if (shown.length !== 3 || shown.some((v, i) => Math.abs(v - before[i]) > 40)) problems.push('the video is hidden behind the graphic')
  // the winning side of the comparison is the accent yellow
  const yellow = colour(draft, compare.start + 1.3, [0.66, 0.2, 0.2, 0.02])
  console.log('accent', yellow)
  if (!(yellow[0] > 150 && yellow[1] > 130 && yellow[2] < 120)) problems.push('the comparison was not drawn')
}
const font = ff('-v', 'verbose', '-f', 'lavfi', '-i', 'color=s=1080x1920:d=0.2', '-vf', 'ass=work/captions.ass:fontsdir=work/.fonts', '-frames:v', '1', '-f', 'null', '-').stderr.toString()
const picked = [...font.matchAll(/fontselect: \(Montserrat.*?\) -> ([^,]+)/g)].map((m) => m[1])
console.log('caption font', picked)
if (!picked.length || !picked.every((f) => /Montserrat/.test(f))) problems.push('captions are not in the picked font')
fs.mkdirSync(path.join(work, 'frames'), { recursive: true })

// a designed scene: the whole frame, with the speaker, a clip and captions in it, and what fills it from the web
rf('look')
rf('look', '--use', 'dark-glass')
const film = rf('fetch-video', 'https://editwithchat.com/assets/media/look-bookshelf-talk.mp4', '--to', '3', '--later')
rf('capture', 'https://editwithchat.com', '--out', 'assets/web/page.png')
rf('capture', 'https://editwithchat.com', '--scroll', '2', '--out', 'assets/web/scroll.mp4')
rf('find', 'rocket', 'launch', '--on', 'commons', '--limit', '3')
rf('fetch-font', 'Inter Tight', '--weight', '700')
const arrived = rf('jobs', '--wait', '90')
if (!film || !arrived?.arrived?.length) problems.push('a background job never finished')
if (rf('scene', 'init')) {
  fs.writeFileSync(path.join(dir, 'work/scene/gen.py'), `from stage import *
s = Stage(bg="#1040C0")
s.font("Inter Tight", 700, file="assets/fonts/InterTight-700.ttf")
s.css(".cap{font:700 60px 'Inter Tight';color:#fff}")
s.speaker(0, x=60, y=1200, w=960, h=640, radius=30)
s.video("assets/web/scroll.mp4", 0.5, 3, x=60, y=300, w=960, h=640)
s.scene("t", 0, DUR, '<div id="t1" style="position:absolute;left:60px;top:80px;font:700 90px Inter Tight;color:#fff">తెలుగు Title</div>')
s.pop("#t1", at("73 percent"))
s.captions(y=1080)
s.sfx("pop-soft", 0.5)
s.build()
`)
  const snap = rf('scene', 'snap', '--at', '0.2,1.5')
  if (snap?.problems?.length) problems.push(`scene: ${snap.problems.join('; ')}`)
  if (snap) fs.copyFileSync(path.join(dir, snap.sheet), path.join(work, 'frames', 'scene.jpg'))
  if (rf('scene', 'render') && rf('render', '--note', 'scene')) {
    const [bg, face] = [colour(draft, 1.5, [0, 0.55, 0.04, 0.02]), colour(draft, 1.5, [0.3, 0.7, 0.4, 0.2])]
    console.log('scene background', bg, 'speaker', face)
    if (!(bg[2] > 150 && bg[0] < 60)) problems.push('the scene is not in the render')
    if (Math.abs(face[2] - bg[2]) < 25 && Math.abs(face[0] - bg[0]) < 25) problems.push('the speaker is not in the scene')
    rf('check')
  }
}
fs.mkdirSync(path.join(dir, 'work/guide'), { recursive: true })
fs.writeFileSync(path.join(dir, 'work/guide/index.html'), '<!doctype html><meta charset="utf-8"><style>@page{size:A4;margin:0}*{margin:0}.p{width:210mm;height:297mm;overflow:hidden}</style><section class="p"><h1>Guide తెలుగు</h1></section>')
rf('guide', '--name', 'Test guide')
if (!fs.existsSync(path.join(dir, 'exports/Test guide.pdf'))) problems.push('no guide')
for (const t of [1.2, 2.3, 3.9]) ff('-y', '-v', 'error', '-ss', String(t), '-i', draft, '-frames:v', '1', '-vf', 'scale=360:-2', path.join(work, 'frames', `${t}.jpg`))
console.log(problems.length ? 'GRAPHICS FAILED ' + problems.join(' | ') : 'GRAPHICS PASSED')
process.exit(problems.length ? 1 : 0)
