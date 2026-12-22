// First run without the window: starts the app's own background service in an empty data folder with an almost empty
// environment, downloads the whole editing package for real, then checks that Claude is there and offers a sign-in.
//   node tests/windows/first-run.mjs <node binary> <sidecar/index.cjs> <resources dir> <empty work dir>
import { spawn } from 'node:child_process'; import { createInterface } from 'node:readline'; import { randomBytes } from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path'
const [node, sidecar, resources, work] = process.argv.slice(2)
const win = process.platform === 'win32', home = path.join(work, 'App Data తారక్'), user = path.join(work, 'user'), tmp = path.join(work, 'tmp')
for (const d of [home, user, tmp]) fs.mkdirSync(d, { recursive: true })
const sys = process.env.SystemRoot
const env = { REELFORGE_HOME: home, REELFORGE_PROJECTS: path.join(work, 'Videos'), EWC_RESOURCES: resources, EWC_WORKER: '1', HOME: user,
  ...(win ? { SystemRoot: sys, SystemDrive: 'C:', windir: sys, COMSPEC: path.join(sys, 'System32', 'cmd.exe'), PATHEXT: '.COM;.EXE;.BAT;.CMD', USERPROFILE: user, APPDATA: path.join(user, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(user, 'AppData', 'Local'), TEMP: tmp, TMP: tmp, PATH: [path.join(sys, 'System32'), sys].join(';') } : { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', USER: 'x', SHELL: '/bin/zsh', TMPDIR: tmp }) }
const w=spawn(node, [sidecar],{env,stdio:['pipe','pipe','inherit']}); const P=new Map(); let n=0,ready; const up=new Promise(r=>ready=r); const send=m=>w.stdin.write(JSON.stringify(m)+'\n')
createInterface({input:w.stdout}).on('line',l=>{const m=JSON.parse(l); if(m.kind==='ready')ready(); if(m.kind==='host')send({kind:'host-result',id:m.id,value:null}); if(m.kind==='result'){const p=P.get(m.id);P.delete(m.id);m.error?p.j(new Error(m.error.message)):p.r(m.value)}})
send({kind:'init',value:{version:'1.8.1',secretKey:randomBytes(32).toString('base64')}}); await up
const call=(method,...args)=>new Promise((r,j)=>{const id=++n;P.set(id,{r,j});send({kind:'request',id,method,args})})
const t0=Date.now(), at=()=>((Date.now()-t0)/1000).toFixed(0)+'s'
await call('toolsInstallRecommended'); let seen=''
for(;;){const l=(await call('toolsList')).filter(t=>t.recommended); const s=l.map(t=>t.id+':'+t.status).join(' '); if(s!==seen){console.log(at(),l.filter(t=>t.status!=='queued'&&t.status!=='not-installed').map(t=>t.id+':'+t.status).join(' '));seen=s}
 const e=l.filter(t=>t.status==='error'); if(e.length&&!l.some(t=>['downloading','installing','queued'].includes(t.status))){console.log('ERRORS',e.map(t=>t.id+': '+t.error));break} if(l.every(t=>t.status==='installed')){console.log(at(),'ALL INSTALLED');break} await new Promise(r=>setTimeout(r,1000))}
const problems = [...(await call('toolsList'))].filter(t => t.recommended && t.status !== 'installed').map(t => `${t.id}: ${t.status} ${t.error ?? ''}`)
await call('claudeSetMode', 'claude-code')
const c = await call('claudeTest'); console.log(at(), 'claude', JSON.stringify(c))
if (!c.compatible || !c.binaryPath?.startsWith(home) || c.loggedIn !== false) problems.push('Claude is not ready to sign in')
const u = await call('claudeSignInStart').catch(e => ({ url: 'ERR ' + e.message })); console.log(at(), 'sign-in link', u.url?.slice(0, 60)); await call('claudeSignInCancel')
if (!/^https:\/\/[a-z.]*(claude|anthropic)\.(ai|com)\//.test(u.url ?? '')) problems.push('no sign-in link')
console.log(problems.length ? 'FAILED ' + problems.join(' | ') : 'PASSED')
send({ kind: 'shutdown' }); setTimeout(() => process.exit(problems.length ? 1 : 0), 3000)
