// Walkthrough capture: check an AI-drafted building map on site.
//
// Load the draft (the zip or .json files the builder prompt produced), then
// walk the floor with the phone. Tap a point on the map to say "I'm here",
// mark locked doors and no-access hallways, log room-number plaques, snap
// landmark photos, and drop pins on anything the draft missed. Export gives one
// zip (walkthrough.json + photos + the draft) to hand back to the AI, which
// turns it into the finished building folder. See kit/README.md.
//
// Everything is saved on the phone as you go, so a reload doesn't lose it.
import '../route/page.css'
import './page.css'
import { strToU8, unzipSync, unzlibSync, zipSync, strFromU8 } from 'fflate'
import { finalize, shortest } from './finalize.ts'
import { nextStep, planCoverage, type Plan } from './coverage.ts'
import type { GraphEdge, GraphNode, NavGraph } from '../graph/types.ts'
import { allBuildings, esc, loadFloorFile } from '../buildings/registry.ts'
import { createFloorMap, svgEl, sx, sy, type FloorMap } from '../ui/floormap.ts'
import { StepDetector, Tracker } from '../locate/tracker.ts'
import { requestSensors, watchHeading, watchMotion } from '../locate/sensors.ts'
import { createPlaqueReader, type PlaqueReader } from '../locate/ocr-browser.ts'
import { FrameVote, HeadOnShape, plaqueView, rgbaToGray, signPhrases, type Gray, type PlaqueView, type Sign } from '../locate/plaque.ts'
import { readingBearing } from '../locate/plaques.ts'
import { clearSession, deletePhoto, getPhoto, loadSession, savePhoto, saveSession, type AddKind, type ClosedStatus, type Ev, type Facing, type Session } from './store.ts'

const app = document.querySelector<HTMLDivElement>('#app')!
const $ = <T extends Element = HTMLElement>(s: string, root: ParentNode = document) => root.querySelector<T>(s)!
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6)

let S: Session | null = null

// =====================================================================  setup
async function showSetup() {
  const saved = await loadSession()
  const buildings = await allBuildings()
  app.className = 'setup'
  app.innerHTML = `
<header><h1><b>Novagator</b> · Walkthrough capture</h1></header>
<main class="setupMain">
  ${saved ? `
  <section class="card">
    <h2>Pick up where you left off</h2>
    <p>${esc(saved.building.name)}, floor ${esc(saved.floor)} · ${saved.events.length} things logged · started ${new Date(saved.started).toLocaleDateString()}</p>
    <div class="row"><button id="resume" class="primary">Resume</button><button id="discard" class="danger">Discard it</button></div>
  </section>` : ''}
  <section class="card">
    <h2>1 · Load the draft map</h2>
    <p>Pick the draft the AI made from the floor plan: the <b>.zip</b> it gave you, or its <b>building.json</b> and <b>floor…graph.json</b> files together.</p>
    <label class="file primary">Choose draft files<input id="files" type="file" multiple accept=".zip,.json,application/json,application/zip"></label>
    <details><summary>…or re-walk a building that's already in Novagator</summary>
      <div class="row wrap">${buildings.map((b) => b.floors.map((f) => `<button class="existing" data-b="${b.id}" data-f="${f.id}">${esc(b.name)} · ${esc(f.label ?? `Floor ${f.id}`)}</button>`).join('')).join('')}</div>
    </details>
    <div id="setupMsg" class="msg"></div>
  </section>
  <section class="card" id="floorPick" hidden></section>
  <section class="card how">
    <h2>How the walk works</h2>
    <ol>
      <li><b>Start at a corner you can find on the map.</b> Tap that point and press <b>I'm here</b>. Do that at every junction, bend and stairwell you reach. The step count between check-ins tells the AI whether the map's distances are right.</li>
      <li><b>Locked door or no way through?</b> Tap the point and set that connection to <b>Locked</b>, <b>No access</b> or <b>Staff only</b>. Routes will avoid it.</li>
      <li><b>Room-number plaques:</b> tap the room (or its door), press <b>Plaque</b>, check the arrow points the way the plaque faces, and take the photo straight on. These let the app find people later.</li>
      <li><b>Landmarks</b> (a trophy case, a lounge, a big window) make directions like "turn left by the trophy case". Add one at each turn if you can.</li>
      <li><b>Something wrong on the map?</b> Use <b>Not here</b>, <b>Wrong number/name</b>, or tap an empty spot to pin something that's missing.</li>
      <li>When you're done, <b>Export</b> and send the zip to the AI with the builder prompt.</li>
    </ol>
  </section>
</main>`
  if (saved) {
    $('#resume').addEventListener('click', () => { S = saved; startWalk() })
    $('#discard').addEventListener('click', async () => {
      if (!confirm('Delete this walkthrough and its photos from the phone? Export it first if you need it.')) return
      await clearSession(); showSetup()
    })
  }
  $<HTMLInputElement>('#files').addEventListener('change', (e) => readDraft((e.target as HTMLInputElement).files))
  app.querySelectorAll<HTMLButtonElement>('.existing').forEach((b) => b.addEventListener('click', () => loadExisting(b.dataset.b!, b.dataset.f!)))
}

async function readDraft(list: FileList | null) {
  const msg = $('#setupMsg')
  if (!list?.length) return
  const files: Record<string, string> = {}
  try {
    for (const f of [...list]) {
      if (/\.zip$/i.test(f.name)) {
        const un = unzipSync(new Uint8Array(await f.arrayBuffer()))
        for (const [path, data] of Object.entries(un)) if (/\.(json|md|txt)$/i.test(path) && !path.startsWith('__MACOSX')) files[path.split('/').pop()!] = strFromU8(data)
      } else files[f.name] = await f.text()
    }
  } catch (e) { msg.textContent = `Couldn't read that: ${(e as Error).message}`; return }
  const json: Record<string, unknown> = {}
  for (const [name, text] of Object.entries(files)) if (name.endsWith('.json')) { try { json[name] = JSON.parse(text) } catch { /* skip */ } }
  const graphs = Object.entries(json).filter(([, v]) => isGraph(v)) as [string, NavGraph][]
  const manifest = Object.values(json).find((v) => isObj(v) && Array.isArray(v.floors) && typeof v.id === 'string' && !isGraph(v)) as Record<string, unknown> | undefined
  if (!graphs.length) { msg.textContent = 'No floor graph found. Look for a file like floor2.graph.json (it has "nodes" and "edges").'; return }
  const name = (manifest?.name as string) ?? graphs[0][1].building ?? 'New building'
  const id = (manifest?.id as string) ?? slug(name)
  pickFloor(graphs, (graphFile, graph) => newSession({ id, name, campus: manifest?.campus as string | undefined }, manifest ?? null, graphFile, graph,
    Object.fromEntries(Object.entries(files).filter(([n]) => n !== graphFile && n !== 'building.json'))))
}

async function loadExisting(bid: string, fid: string) {
  const b = (await allBuildings()).find((x) => x.id === bid)!, f = b.floors.find((x) => x.id === fid)!
  const graph = (await loadFloorFile(b, f, f.graph)) as NavGraph
  const manifest = { ...b, floors: b.floors.map(({ urls: _drop, ...rest }) => rest) }
  newSession({ id: b.id, name: b.name, campus: b.campus }, manifest, f.graph, structuredClone(graph), {})
}

function pickFloor(graphs: [string, NavGraph][], go: (file: string, g: NavGraph) => void) {
  if (graphs.length === 1) return go(...graphs[0])
  const box = $('#floorPick')
  box.hidden = false
  box.innerHTML = `<h2>2 · Which floor are you walking?</h2><div class="row wrap">${graphs.map(([f, g], i) => `<button data-i="${i}">${esc(f)} · ${g.nodes.length} points</button>`).join('')}</div>`
  box.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.addEventListener('click', () => go(...graphs[Number(b.dataset.i)])))
}

async function newSession(building: Session['building'], manifest: unknown, graphFile: string, graph: NavGraph, extraFiles: Record<string, string>) {
  const floor = graph.floors?.[0] ?? graphFile.match(/floor([A-Z0-9]+)/i)?.[1] ?? '?'
  await clearSession()
  S = { id: uid(), started: new Date().toISOString(), walker: '', building, manifest, floor, graphFile, graph, extraFiles, stride: 0.72, events: [] }
  await saveSession(S)
  startWalk()
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null
const isGraph = (v: unknown) => isObj(v) && Array.isArray(v.nodes) && Array.isArray(v.edges)
const slug = (s: string) => s.toLowerCase().replace(/hall$/, '').trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'building'

// =====================================================================  walk
let g: NavGraph, N: Map<string, GraphNode>, adj: Map<string, GraphEdge[]>, fm: FloorMap
let selected: string | null = null
let tapPoint: { x: number; y: number } | null = null
let connectFrom: string | null = null
let stream: MediaStream | null = null
const steps = new StepDetector()
let heading: number | null = null
let walkSin = 0, walkCos = 0, lastCheckinSteps = 0
let sensorsOn = false

function startWalk() {
  const s = S!
  const north = (s.manifest as { planNorthDeg?: number | null } | null)?.planNorthDeg
  if (typeof north === 'number') { compassOffsets.length = 0; learnCompass(north) }
  g = s.graph
  N = new Map(g.nodes.map((n) => [n.id, n]))
  adj = new Map(g.nodes.map((n) => [n.id, []]))
  for (const e of g.edges) { adj.get(e.a)?.push(e); adj.get(e.b)?.push(e) }
  app.className = 'walk'
  app.innerHTML = `
<header>
  <h1><b>Novagator</b> · ${esc(s.building.name)} <span class="fl">Floor ${esc(s.floor)}</span>
    <button id="menuBtn" class="hbtn" type="button">Menu</button></h1>
  <div id="progress"></div>
</header>
<div id="camWrap" class="small">
  <video id="video" playsinline muted autoplay></video>
  <div id="scanBand" hidden></div>
  <div id="camOff"><button id="camBtn" class="go" type="button">▶ Start walking</button><span class="camSub">Turns on the camera and step counting. Room-number plaques you pass log themselves.</span></div>
  <button id="camSize" type="button" aria-label="Bigger or smaller camera">⤢</button>
  <div id="camInfo"></div>
  <div id="scanState" hidden></div>
  <button id="scanToggle" type="button" hidden>Auto-scan: on</button>
</div>
<main id="mapMain">
  <div id="stage">
    <svg id="map"><g id="plan"></g><g id="base"></g><g id="rt"></g><g id="marks"></g><g id="taps"></g><g id="cap"></g><g id="meArrow"></g><g id="doorMarks"></g></svg>
    <label id="plantog"><input type="checkbox" id="showplan" checked> floor plan</label>
    <button id="recenter" type="button">Fit</button>
    <div id="nextStep"><b>Tap ▶ Start walking</b>, then walk up to any room-number plaque. Your route through every hallway appears once I know where you are.</div>
    <div id="actBtns"><button id="lockBtn" type="button" hidden>🔒 Locked</button><button id="doneBtn" type="button">✓ Done</button></div>
    <div id="legend"><span><i class="lg-walk"></i>walked</span><span><i class="lg-chk"></i>checked</span><span><i class="lg-plq">✓</i>plaque</span><span><i class="lg-you"></i>you</span><span><i class="lg-cls"></i>closed</span><span>★ landmark</span></div>
    <div id="seenBanner" hidden></div>
  </div>
</main>
<div id="sheet" hidden></div>
<div id="menu" hidden>
  <div class="menuCard">
    <h2>Walkthrough</h2>
    <div id="summary"></div>
    <label class="kv">Your name or initials <input id="walker" type="text" value="${esc(s.walker)}" autocomplete="name"></label>
    <label class="kv">Step length (m) <input id="stride" type="number" step="0.01" min="0.4" max="1.1" value="${s.stride}"></label>
    <div class="col">
      <button id="finishBtn" class="primary" type="button">Finish &amp; publish to Novagator</button>
      <div id="publish" hidden></div>
      <button id="exportBtn" type="button">Export zip (to finish with an AI instead)</button>
      <button id="shareBtn" type="button" hidden>Share / save to Files…</button>
      <button id="logBtn" type="button">Everything logged (undo)</button>
      <button id="endBtn" class="danger" type="button">Finish and start a different building</button>
      <button id="closeMenu" type="button">Back to the map</button>
    </div>
    <ol id="log" hidden></ol>
    <div id="exportMsg" class="msg"></div>
  </div>
</div>
<input id="photoIn" type="file" accept="image/*" capture="environment" hidden>
<div id="toast" hidden></div>`

  const svg = $<SVGSVGElement>('#map')
  fm = createFloorMap(svg, g, { floor: s.floor, devPlan: devPlanFor(s), planToggle: $<HTMLElement>('#plantog'), planCheckbox: $<HTMLInputElement>('#showplan') })
  requestAnimationFrame(() => fm.fitAll())
  $('#recenter').addEventListener('click', () => fm.fitAll())
  $('#lockBtn').addEventListener('click', lockedAhead)
  $('#doneBtn').addEventListener('click', doneAndPublish)
  tracker = new Tracker(g)

  // A tap (not a drag) picks the nearest point, or an empty spot.
  let down: { x: number; y: number; n: number } | null = null
  let pointers = 0
  svg.addEventListener('pointerdown', (e) => { pointers++; down = pointers === 1 ? { x: e.clientX, y: e.clientY, n: 1 } : null })
  svg.addEventListener('pointerup', (e) => {
    pointers = Math.max(0, pointers - 1)
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) { down = null; return }
    down = null
    onMapTap(e.clientX, e.clientY)
  })
  svg.addEventListener('pointercancel', () => { pointers = 0; down = null })

  $('#camBtn').addEventListener('click', () => { startSensors(); startCamera() }) // both inside the tap, for iOS permissions
  $('#scanToggle').addEventListener('click', () => {
    scanOn = !scanOn
    $('#scanToggle').textContent = `Auto-scan: ${scanOn ? 'on' : 'off'}`
    $('#scanBand').hidden = !scanOn
    $('#scanState').hidden = !scanOn
    if (scanOn) startScanning()
  })
  $('#camSize').addEventListener('click', () => { $('#camWrap').classList.toggle('small'); $('#camWrap').classList.toggle('big') })
  $('#menuBtn').addEventListener('click', openMenu)
  $('#closeMenu').addEventListener('click', () => { $('#menu').hidden = true })
  $('#finishBtn').addEventListener('click', showFinish)
  $('#exportBtn').addEventListener('click', () => exportZip(false))
  $('#shareBtn').addEventListener('click', () => exportZip(true))
  $('#logBtn').addEventListener('click', () => { const l = $<HTMLOListElement>('#log'); l.hidden = !l.hidden; renderLog() })
  $('#endBtn').addEventListener('click', async () => {
    if (!confirm('Export first! This deletes the walkthrough and its photos from the phone.')) return
    stopCamera(); await clearSession(); S = null; showSetup()
  })
  $<HTMLInputElement>('#walker').addEventListener('change', (e) => { s.walker = (e.target as HTMLInputElement).value.trim(); persist() })
  $<HTMLInputElement>('#stride').addEventListener('change', (e) => { const v = Number((e.target as HTMLInputElement).value); if (v > 0.3 && v < 1.2) { s.stride = v; persist() } })
  if ('share' in navigator && 'canShare' in navigator) $('#shareBtn').hidden = false

  try { (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<unknown> } }).wakeLock?.request('screen').catch(() => {}) } catch { /* not supported */ }
  render()
}

function devPlanFor(s: Session): string | null {
  const m = s.manifest as { devPlan?: string } | null
  return m?.devPlan ?? null
}

// ---------------------------------------------------------------- camera + sensors
async function startCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
    const v = $<HTMLVideoElement>('#video')
    v.srcObject = stream
    await v.play()
    $('#camOff').hidden = true
    $('#camWrap').classList.add('live')
    $('#scanToggle').hidden = false
    $('#scanBand').hidden = !scanOn
    $('#scanState').hidden = !scanOn
    startScanning()
  } catch (e) {
    toast(`Camera didn't start (${(e as Error).name}). Plaques can still be logged by hand, with the photo picker.`)
  }
}
function stopCamera() { stream?.getTracks().forEach((t) => t.stop()); stream = null }

async function startSensors() {
  if (sensorsOn) return
  const st = await requestSensors()
  if (st !== 'granted') { toast(st === 'denied' ? 'Motion access was turned down, so steps won\'t be counted. That\'s OK.' : 'This device has no motion sensors.'); return }
  sensorsOn = true
  watchHeading((deg) => { heading = deg; info(); drawArrow() })
  watchMotion((t, x, y, z) => {
    if (steps.push(t, x, y, z)) {
      if (heading !== null) { walkSin += Math.sin(heading * Math.PI / 180); walkCos += Math.cos(heading * Math.PI / 180) }
      onStep()
      info()
    }
  })
  info()
}
function info() {
  const parts = []
  if (sensorsOn) parts.push(`${steps.steps - lastCheckinSteps} steps since check-in`)
  if (heading !== null) parts.push(`compass ${Math.round(heading)}°`)
  $('#camInfo').textContent = parts.join(' · ')
}

/** Take a photo: a frame from the live camera, or the photo picker if the
 *  camera is off. Saved on the phone; returns its id. */
async function snap(): Promise<string | null> {
  let blob: Blob | null = null
  const v = $<HTMLVideoElement>('#video')
  if (stream && v.videoWidth) {
    const k = Math.min(1, 1600 / Math.max(v.videoWidth, v.videoHeight))
    const c = document.createElement('canvas')
    c.width = Math.round(v.videoWidth * k); c.height = Math.round(v.videoHeight * k)
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height)
    blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.82))
    $('#camWrap').classList.add('flash'); setTimeout(() => $('#camWrap').classList.remove('flash'), 180)
  } else {
    const input = $<HTMLInputElement>('#photoIn')
    input.value = ''
    const file = await new Promise<File | null>((res) => {
      input.onchange = () => res(input.files?.[0] ?? null)
      input.click()
    })
    if (file) blob = await shrink(file)
  }
  if (!blob) return null
  const id = `p-${uid()}`
  await savePhoto(id, blob)
  return id
}
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file)
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k)
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    return (await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.82))) ?? file
  } catch { return file }
}

// ---------------------------------------------------------------- events
type NewEv = Ev extends infer E ? E extends Ev ? Omit<E, 'id' | 't'> : never : never
function add(e: NewEv, msg?: string) {
  S!.events.push({ ...e, id: uid(), t: new Date().toISOString() } as Ev)
  persist()
  render()
  if (msg) toast(msg)
}
async function removeEvent(id: string) {
  const s = S!, i = s.events.findIndex((e) => e.id === id)
  if (i < 0) return
  const [e] = s.events.splice(i, 1)
  if (e.photo) await deletePhoto(e.photo)
  persist(); render(); renderLog()
}
let saveTimer = 0
function persist() { clearTimeout(saveTimer); saveTimer = window.setTimeout(() => saveSession(S!), 150) }

/** What the walk has established so far (later events win). */
function status() {
  const visited = new Set<string>(), missing = new Set<string>(), closed = new Map<string, ClosedStatus>()
  const plaques = new Map<string, Facing>(), landmarks = new Map<string, string>()
  const plaqueNodes = new Set<string>(), walked: string[][] = []
  let here: string | null = null, lastAuto: { node: string; t: number } | null = null
  for (const e of S!.events) {
    if (e.type === 'checkin') { visited.add(e.node); missing.delete(e.node); here = e.node }
    else if (e.type === 'walked') { e.nodes.forEach((id) => visited.add(id)); walked.push(e.nodes) }
    else if (e.type === 'missing') missing.add(e.node)
    else if (e.type === 'closed') { const k = ekey(e.a, e.b); if (e.status === 'open') closed.delete(k); else closed.set(k, e.status) }
    else if (e.type === 'plaque') {
      plaques.set(e.room, e.faces); plaqueNodes.add(e.node)
      if (e.door) visited.add(e.door)
      if (e.auto) lastAuto = { node: e.node, t: Date.parse(e.t) }
    }
    else if (e.type === 'landmark') landmarks.set(e.node, e.text)
  }
  return { visited, missing, closed, plaques, plaqueNodes, landmarks, here, walked, lastAuto }
}
const ekey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)
let plan: Plan | null = null
/** Hallway edges already walked (from the stretches between plaque fixes). */
function walkedEdges(st: ReturnType<typeof status>) {
  const out = new Set<string>()
  for (const p of st.walked) for (let i = 1; i < p.length; i++) out.add(ekey(p[i - 1], p[i]))
  return out
}

/** "Locked" button: the way ahead is blocked. Work out how far along the
 *  planned route you got (from steps since the last fix), mark the hallway
 *  there as locked, count what you walked to get there, and re-plan. */
function lockedAhead() {
  const st = status()
  if (!st.here) return
  // Where you are now: the live position's hallway edge, or the first stretch of the route.
  let A: string | null = live?.a ?? null, B: string | null = live?.b ?? null
  if (!A || !B) { if (!plan || plan.path.length < 2) return; A = plan.path[0]; B = plan.path[1] }
  // Of the two ends, the one you reached first is on your side of the door.
  const da = A === st.here ? 0 : shortest(g, st.here, A)?.length ?? Infinity
  const db = B === st.here ? 0 : shortest(g, st.here, B)?.length ?? Infinity
  if (db < da) [A, B] = [B, A]
  const near = N.get(A)!, far = N.get(B)!
  if (near.id !== st.here) { const p = shortest(g, st.here, near.id); if (p) add({ type: 'walked', from: st.here, to: near.id, nodes: p.nodes }) }
  add({ type: 'closed', a: near.id, b: far.id, status: 'locked', note: 'Locked button during the walk' })
  checkin(near, true)
  toast('Locked door marked where you are. New route ready. (Undo it in Menu → Everything logged.)')
}
const toVisit = () => g.nodes.filter((n) => n.type !== 'room' && n.type !== 'space')

// ---------------------------------------------------------------- drawing
const STATUS_COLOR: Record<string, string> = { locked: '#dc2626', 'no-access': '#dc2626', 'staff-only': '#d97706' }
function render() {
  const st = status()
  const cap = $<SVGGElement>('#cap')
  cap.innerHTML = ''
  // Hallways walked between plaques: a wide green band under everything else.
  for (const path of st.walked) {
    const pts = path.map((id) => N.get(id)).filter((n): n is GraphNode => !!n)
    if (pts.length > 1) svgEl('polyline', { points: pts.map((n) => `${sx(n)},${sy(n)}`).join(' '), fill: 'none', stroke: 'rgba(22,163,74,.35)', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, cap)
  }
  for (const [k, v] of st.closed) {
    const [a, b] = k.split('|').map((id) => N.get(id)!)
    if (a && b) svgEl('line', { x1: sx(a), y1: sy(a), x2: sx(b), y2: sy(b), stroke: STATUS_COLOR[v], 'stroke-width': 0.45, 'stroke-dasharray': '.5 .4' }, cap)
  }
  for (const e of S!.events) {
    if (e.type !== 'connect') continue
    const a = N.get(e.a), b = N.get(e.b)
    if (a && b) svgEl('line', { x1: sx(a), y1: sy(a), x2: sx(b), y2: sy(b), stroke: '#ea580c', 'stroke-width': 0.4 }, cap)
  }
  for (const n of g.nodes) {
    const vis = st.visited.has(n.id), gone = st.missing.has(n.id)
    const small = n.type === 'corridor' || n.type === 'door'
    const fill = gone ? '#9ca3af' : vis ? '#16a34a' : n.type === 'door' ? '#86efac' : small ? '#cbd5e1' : 'none'
    if (fill !== 'none') svgEl('circle', { cx: sx(n), cy: sy(n), r: small ? (vis ? 0.42 : 0.3) : 0.5, fill, stroke: n.inferred && !vis ? '#f59e0b' : 'none', 'stroke-width': 0.08 }, cap)
    if (gone) svgEl('text', { x: sx(n), y: sy(n) + 0.25, 'font-size': 0.9, 'text-anchor': 'middle', fill: '#374151' }, cap).textContent = '×'
    if (st.landmarks.has(n.id)) svgEl('text', { x: sx(n) + 0.5, y: sy(n) - 0.4, 'font-size': 0.9 }, cap).textContent = '★'
    if (st.plaqueNodes.has(n.id)) {
      svgEl('circle', { cx: sx(n), cy: sy(n), r: 0.85, fill: 'none', stroke: '#16a34a', 'stroke-width': 0.22 }, cap)
      svgEl('text', { x: sx(n) + 0.75, y: sy(n) - 0.6, 'font-size': 0.95, fill: '#16a34a', 'font-weight': 700 }, cap).textContent = '✓'
    }
  }
  if (st.lastAuto && Date.now() - st.lastAuto.t < 6000) {
    const n = N.get(st.lastAuto.node)
    if (n) svgEl('circle', { class: 'ping', cx: sx(n), cy: sy(n), r: 1, fill: 'none', stroke: '#16a34a', 'stroke-width': 0.3 }, cap)
  }
  for (const e of S!.events) {
    if (e.type !== 'add') continue
    svgEl('circle', { cx: e.x, cy: -e.y, r: 0.55, fill: '#ea580c' }, cap)
    svgEl('text', { x: e.x, y: -e.y - 0.8, 'font-size': 0.8, 'text-anchor': 'middle', fill: '#9a3412' }, cap).textContent = e.label || e.kind
  }
  // The planned route: everything left to walk, the next stretch drawn solid.
  plan = st.here ? planCoverage(g, st.here, walkedEdges(st), new Set(st.closed.keys())) : null
  const step = plan ? nextStep(g, plan.path) : null
  if (plan && plan.path.length > 1) {
    const pts = plan.path.map((id) => N.get(id)!)
    svgEl('polyline', { points: pts.map((n) => `${sx(n)},${sy(n)}`).join(' '), fill: 'none', stroke: '#2563eb', 'stroke-width': 0.3, 'stroke-dasharray': '.7 .5', 'stroke-linejoin': 'round', opacity: 0.6 }, cap)
    if (step) {
      const k = plan.path.indexOf(step.to)
      const leg = pts.slice(0, k + 1)
      svgEl('polyline', { points: leg.map((n) => `${sx(n)},${sy(n)}`).join(' '), fill: 'none', stroke: '#2563eb', 'stroke-width': 0.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, cap)
      const e = N.get(step.to)!
      svgEl('circle', { cx: sx(e), cy: sy(e), r: 0.55, fill: '#fff', stroke: '#2563eb', 'stroke-width': 0.25 }, cap)
    }
  }
  const halls = g.edges.filter((e) => e.kind === 'corridor')
  const doneSet = walkedEdges(st)
  const covered = halls.filter((e) => doneSet.has(ekey(e.a, e.b))).length
  const pct = halls.length ? Math.round((100 * covered) / halls.length) : 0
  const ns = $('#nextStep')
  $('#lockBtn').hidden = !plan || plan.path.length < 2
  if (!st.here) { /* keep the start message */ }
  else if (!plan || plan.path.length < 2) ns.innerHTML = plan?.unreachable
    ? `<b>Done with everything you can reach.</b> ${plan.unreachable} hallway stretch${plan.unreachable === 1 ? ' is' : 'es are'} behind locked doors. Menu → <b>Finish &amp; publish</b>.`
    : '<b>✅ Every hallway is covered.</b> Menu → <b>Finish &amp; publish</b>.'
  else ns.innerHTML = `<b>Next:</b> ${esc(step!.text)}<div class="ns2">${pct}% of hallways walked · about ${Math.round((plan.length * 3.281) / 10) * 10} ft to go${plan.unreachable ? ` · ${plan.unreachable} behind locked doors` : ''}</div>`

  lastHere = st.here
  drawArrow()
  if (plan && tracker) tracker.setRoute(plan.path)
  if (selected) { const n = N.get(selected)!; svgEl('circle', { cx: sx(n), cy: sy(n), r: 1.2, fill: 'rgba(37,99,235,.18)', stroke: '#2563eb', 'stroke-width': 0.15 }, cap) }
  if (tapPoint) svgEl('circle', { cx: tapPoint.x, cy: -tapPoint.y, r: 0.8, fill: 'rgba(234,88,12,.25)', stroke: '#ea580c', 'stroke-width': 0.15 }, cap)

  const tv = toVisit(), done = tv.filter((n) => st.visited.has(n.id)).length
  $('#progress').innerHTML = `<div class="bar"><i style="width:${tv.length ? Math.round((100 * done) / tv.length) : 0}%"></i></div><span>Checked <b>${done}</b>/${tv.length} points</span><span><b>${st.plaques.size}</b> plaques</span><span><b>${st.closed.size}</b> closed</span><span><b>${st.landmarks.size}</b> landmarks</span>`
}

// ---------------------------------------------------------------- tapping the map
function onMapTap(cx: number, cy: number) {
  const svg = $<SVGSVGElement>('#map')
  const m = svg.getScreenCTM()
  if (!m) return
  const p = new DOMPoint(cx, cy).matrixTransform(m.inverse())
  const world = { x: p.x, y: -p.y }
  const reach = 26 / m.a // ~26 px in meters
  let best: GraphNode | null = null, bd = Infinity
  for (const n of g.nodes) {
    const d = Math.hypot(n.x - world.x, n.y - world.y)
    if (d < bd) { bd = d; best = n }
  }
  if (connectFrom) {
    if (best && bd <= reach && best.id !== connectFrom) {
      const a = N.get(connectFrom)!
      const kind = a.type === 'door' || best.type === 'door' ? 'doorway' : 'corridor'
      add({ type: 'connect', a: connectFrom, b: best.id, kind }, `Connected ${label(a)} → ${label(best)}`)
    } else toast('Cancelled. Tap a point to connect to.')
    connectFrom = null
    return
  }
  if (best && bd <= reach) { selected = best.id; tapPoint = null; openNode(best) }
  else { selected = null; tapPoint = { x: round(world.x), y: round(world.y) }; openAdd() }
  render()
}
const round = (v: number) => Math.round(v * 100) / 100

function label(n: GraphNode): string {
  if (n.type === 'room') return `Room ${n.room ?? '?'}${n.name ? ` · ${n.name}` : ''}`
  if (n.type === 'restroom') return n.name ?? `Restroom ${n.room ?? ''}`
  if (n.type === 'door') return `Door${n.rooms?.length ? ` to ${n.rooms.join(' / ')}` : ''}`
  if (n.type === 'corridor') return 'Hallway point'
  if (n.type === 'space') return n.name ?? 'Space'
  return n.name ?? n.type
}
const ARROWS = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖']
function arrow(from: GraphNode, to: GraphNode) {
  const a = (Math.atan2(to.x - from.x, to.y - from.y) * 180) / Math.PI
  return ARROWS[((Math.round(a / 45) % 8) + 8) % 8]
}
const FACE_ARROW: Record<Facing, string> = { N: '↑', E: '→', S: '↓', W: '←' }

/** Which way a room's plaque most likely faces: from its door toward the hallway. */
function guessPlaque(n: GraphNode): { door: string | null; faces: Facing } {
  const doors = n.type === 'door' ? [n] : (adj.get(n.id) ?? []).map((e) => N.get(e.a === n.id ? e.b : e.a)!).filter((m) => m.type === 'door')
  for (const d of doors) {
    for (const e of adj.get(d.id) ?? []) {
      if (e.kind !== 'doorway') continue
      const c = N.get(e.a === d.id ? e.b : e.a)!
      if (c.type !== 'corridor') continue
      const dx = c.x - d.x, dy = c.y - d.y
      return { door: d.id, faces: Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'E' : 'W') : dy > 0 ? 'N' : 'S' }
    }
  }
  return { door: doors[0]?.id ?? null, faces: 'S' }
}

// ---------------------------------------------------------------- the sheet
function closeSheet() { $('#sheet').hidden = true; selected = null; tapPoint = null; render() }

function openNode(n: GraphNode) {
  const st = status()
  const sheet = $<HTMLDivElement>('#sheet')
  const roomy = n.type === 'room' || n.type === 'restroom' || n.type === 'door'
  const links = (adj.get(n.id) ?? []).map((e) => ({ e, o: N.get(e.a === n.id ? e.b : e.a)! }))
  const evs = S!.events.filter((e) => 'node' in e && e.node === n.id)
  sheet.hidden = false
  sheet.innerHTML = `
  <div class="sheetHead">
    <div><div class="sheetTitle">${esc(label(n))}</div>
      <div class="sheetSub">${n.id}${n.inferred ? ' · <span class="warn">AI guess</span>' : ''}${st.visited.has(n.id) ? ' · <span class="ok">checked</span>' : ''}${st.missing.has(n.id) ? ' · <span class="bad">marked not here</span>' : ''}${st.landmarks.has(n.id) ? ` · ★ ${esc(st.landmarks.get(n.id)!)}` : ''}</div></div>
    <button class="x" id="sheetX" aria-label="Close">✕</button>
  </div>
  <button id="aHere" class="primary big" type="button">✓ I'm here</button>
  <div class="grid3">
    <button id="aPhoto" type="button">📷 Photo</button>
    <button id="aLandmark" type="button">★ Landmark</button>
    <button id="aNote" type="button">📝 Note</button>
    ${roomy ? '<button id="aPlaque" type="button">🔢 Plaque</button><button id="aRename" type="button">✏️ Wrong number/name</button>' : ''}
    <button id="aMissing" type="button">✗ Not here</button>
    <button id="aConnect" type="button">＋ Connect to…</button>
  </div>
  <div id="form"></div>
  ${links.length ? `<h3>Ways out of here</h3><ul class="links">${links.map(({ e, o }, i) => {
    const cur = st.closed.get(ekey(e.a, e.b)) ?? 'open'
    return `<li><span class="lk">${arrow(n, o)} ${esc(label(o))} <i>${Math.round(e.length)} m</i></span>
      <span class="seg" data-i="${i}">${(['open', 'locked', 'no-access', 'staff-only'] as ClosedStatus[]).map((v) => `<button type="button" data-v="${v}" class="${v === cur ? 'on' : ''}">${({ open: 'Open', locked: 'Locked', 'no-access': 'No access', 'staff-only': 'Staff' })[v]}</button>`).join('')}</span></li>`
  }).join('')}</ul>` : ''}
  ${evs.length ? `<h3>Logged here</h3><ul class="evs">${evs.map((e) => `<li>${esc(describe(e))} <button data-del="${e.id}" type="button" aria-label="Undo">↶</button></li>`).join('')}</ul>` : ''}`

  $('#sheetX').addEventListener('click', closeSheet)
  $('#aHere').addEventListener('click', () => checkin(n))
  $('#aPhoto').addEventListener('click', async () => { const p = await snap(); if (p) add({ type: 'photo', node: n.id, photo: p }, 'Photo saved'); openNode(n) })
  $('#aLandmark').addEventListener('click', () => textForm('What do you see here? Write it to fit "turn left by ___".', 'the trophy case', true, (text, photo) => add({ type: 'landmark', node: n.id, text: text.replace(/^by\s+/i, ''), photo }, 'Landmark added')))
  $('#aNote').addEventListener('click', () => textForm('Note for the AI', 'e.g. hallway is narrower than drawn; door is a double door', true, (text, photo) => add({ type: 'note', node: n.id, note: text, photo }, 'Note saved')))
  $('#aMissing').addEventListener('click', () => textForm('Not here: what is there instead? (optional)', 'e.g. it\'s a wall; the door is 3 m further east', false, (text) => add({ type: 'missing', node: n.id, note: text || undefined }, 'Marked as not here')))
  $('#aConnect').addEventListener('click', () => { connectFrom = n.id; $('#sheet').hidden = true; toast('Now tap the point this connects to (a hallway or door the map is missing).') })
  if (roomy) {
    $('#aPlaque').addEventListener('click', () => plaqueForm(n))
    $('#aRename').addEventListener('click', () => renameForm(n))
  }
  sheet.querySelectorAll<HTMLElement>('.seg').forEach((seg) => seg.querySelectorAll<HTMLButtonElement>('button').forEach((b) => b.addEventListener('click', () => {
    const { e } = links[Number(seg.dataset.i)]
    add({ type: 'closed', a: e.a, b: e.b, status: b.dataset.v as ClosedStatus }, b.dataset.v === 'open' ? 'Marked open' : 'Marked closed; routes will avoid it')
    openNode(n)
  })))
  sheet.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b) => b.addEventListener('click', async () => { await removeEvent(b.dataset.del!); openNode(n) }))
}

function checkin(n: GraphNode, quiet = false) {
  const st = status()
  const taken = sensorsOn ? steps.steps - lastCheckinSteps : null
  const walkHeading = walkSin || walkCos ? (((Math.atan2(walkSin, walkCos) * 180) / Math.PI) + 360) % 360 : null
  add({ type: 'checkin', node: n.id, from: st.here, steps: st.here ? taken : null, walkHeading: st.here ? round1(walkHeading) : null, heading: round1(heading) },
    quiet ? undefined : `Checked in at ${label(n)}${taken && st.here ? ` · ${taken} steps ≈ ${Math.round(taken * S!.stride)} m` : ''}`)
  lastCheckinSteps = steps.steps; walkSin = 0; walkCos = 0
  resetLive(n)
  if (!quiet) closeSheet()
  info()
}

// ---------------------------------------------------------------- automatic plaque scanning
// While the camera is on, every frame in the middle of the preview is searched
// for a room number (the same reader as the "Where am I?" page). When two of
// three frames agree on a room on this map, the walk logs it by itself: the
// plaque, a check-in at that door's hallway point, and the hallway walked since
// the last plaque. Then the map moves to show where you are.
let reader: PlaqueReader | null = null
let readerP: Promise<PlaqueReader> | null = null
let scanOn = true, scanning = false
const vote = new FrameVote(2, 3)
const lastSeen = new Map<string, { t: number; near: boolean }>()
const shape = new HeadOnShape()          // learns this building's head-on digit shape
const recentViews: { room: string | null; view: PlaqueView | null }[] = []
const frameCanvas = document.createElement('canvas')
const frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true })!
const FRAME_W = 720
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

function scanState(t: string) { $('#scanState').textContent = t }
const roomNumbers = () => [...new Set(g.nodes.filter((n) => (n.type === 'room' || n.type === 'restroom') && n.room).map((n) => n.room!))]

/** The part of the video inside the scan band (the preview is object-fit: cover). */
function grabBand(v: HTMLVideoElement): Gray | null {
  const vw = v.videoWidth, vh = v.videoHeight
  if (!vw || !vh) return null
  const vr = v.getBoundingClientRect(), br = $('#scanBand').getBoundingClientRect()
  const k = Math.max(vr.width / vw, vr.height / vh)
  const ox = (vr.width - vw * k) / 2, oy = (vr.height - vh * k) / 2
  const sx0 = Math.max(0, (br.left - vr.left - ox) / k), sy0 = Math.max(0, (br.top - vr.top - oy) / k)
  const sw = Math.min(vw - sx0, br.width / k), sh = Math.min(vh - sy0, br.height / k)
  if (sw < 20 || sh < 20) return null
  const w = FRAME_W, h = Math.round((FRAME_W * sh) / sw)
  frameCanvas.width = w; frameCanvas.height = h
  frameCtx.drawImage(v, sx0, sy0, sw, sh, 0, 0, w, h)
  return rgbaToGray(frameCtx.getImageData(0, 0, w, h).data, w, h)
}

/** Word signs on this map: elevators and stairs, by their names. */
const signList = (): Sign[] => g.nodes.filter((n) => (n.type === 'elevator' || n.type === 'stairs') && (n.name || n.room))
  .map((n) => ({ node: n.id, phrases: signPhrases(n.name ?? n.room!) }))
const signVote = new FrameVote(2, 3)
let frameNo = 0

async function startScanning() {
  if (!scanOn || scanning || !stream) return
  scanning = true
  try {
    scanState('Loading the text reader…')
    readerP ??= createPlaqueReader(roomNumbers(), (p, status) => { if (/load|init/i.test(status)) scanState(`Loading the text reader… ${Math.round(p * 100)}%`) }, signList())
    reader = await readerP
    scanState('Looking for room numbers…')
    const v = $<HTMLVideoElement>('#video')
    while (scanOn && stream) {
      await pause(150) // always hand the browser a moment, so taps stay responsive
      if (doorChoiceOpen) continue // waiting for "which door?"
      const frame = grabBand(v)
      if (!frame) continue
      let res = await reader.read(frame)
      let inv = false
      // Plaques come dark-on-light or light-on-dark depending on the building.
      if (!res.line) { res = await reader.read({ ...frame, d: frame.d.map((x) => 255 - x) }); inv = !!res.line }
      if (!scanOn) break
      // Is the number seen straight on (you're at that door) or at a slant (down the hall)?
      const view = res.room && res.line ? plaqueView(res.line, shape.value) : null
      if (view) shape.add(view.aspect)
      recentViews.push({ room: res.room, view }); if (recentViews.length > 3) recentViews.shift()
      const agreed = vote.push(res.room)
      scanState(res.room ? `Reading ${res.room}${view ? (view.headOn ? ' · head-on ✓' : ` · at an angle (~${view.angleDeg}°)`) : ''}…` : res.line ? 'Hold steady on the number…' : 'Looking for room numbers…')
      $('#scanBand').classList.toggle('hit', !!res.room)
      $('#scanBand').classList.toggle('angled', !!view && !view.headOn)
      if (agreed) {
        const views = recentViews.filter((r) => r.room === agreed && r.view).map((r) => r.view!)
        vote.reset(); recentViews.length = 0
        const node = g.nodes.find((n) => n.room === agreed && (n.type === 'room' || n.type === 'restroom'))
        if (node) await onTargetSeen(node, agreed, views)
        continue
      }
      // No room number: every other frame, look for word signs ("ELEVATOR TWO").
      if (!res.room && (frameNo++ % 2 === 0)) {
        const f2 = inv ? { ...frame, d: frame.d.map((x) => 255 - x) } : frame
        let sr = await reader.readSign(f2)
        if (!sr.line && !inv) sr = await reader.readSign({ ...frame, d: frame.d.map((x) => 255 - x) })
        const sv = sr.node && sr.line ? plaqueView(sr.line, shape.value) : null
        const sAgreed = signVote.push(sr.node)
        if (sr.node) scanState(`Reading ${label(N.get(sr.node)!)}…`)
        if (sAgreed) {
          signVote.reset()
          const n = N.get(sAgreed)!
          await onTargetSeen(n, n.room ?? n.name ?? n.id, sv ? [{ ...sv, headOn: true }] : []) // sign words are wide; trust the read as "at it"
        }
      }
    }
  } catch (e) {
    scanState(`Auto-scan stopped (${(e as Error).message}). Log plaques by hand for now.`)
  } finally { scanning = false }
}

/** Doors of a place that open onto a hallway, with that hallway point and the way a plaque there faces. */
function hallDoors(n: GraphNode): { door: GraphNode; hall: GraphNode; faces: Facing }[] {
  const out: { door: GraphNode; hall: GraphNode; faces: Facing }[] = []
  for (const e of adj.get(n.id) ?? []) {
    const d = N.get(e.a === n.id ? e.b : e.a)!
    if (d.type !== 'door') continue
    for (const e2 of adj.get(d.id) ?? []) {
      const c = N.get(e2.a === d.id ? e2.b : e2.a)!
      if (e2.kind !== 'doorway' || c.type !== 'corridor') continue
      const dx = c.x - d.x, dy = c.y - d.y
      out.push({ door: d, hall: c, faces: Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'E' : 'W') : dy > 0 ? 'N' : 'S' })
      break
    }
  }
  return out
}

/** A plaque or sign was read. Head-on: you're at it (check in, count the
 *  hallway walked, re-plan). At a slant: log it, don't move you. */
async function onTargetSeen(target: GraphNode, room: string, views: PlaqueView[]) {
  const now = Date.now()
  const near = !views.length || views.some((v) => v.headOn)
  const angle = views.length ? Math.round(views.reduce((a, v) => a + v.angleDeg, 0) / views.length) : undefined
  const prev = lastSeen.get(room)
  if (prev && prev.t > now - 30_000 && (prev.near || !near)) return // already logged; only a closer look upgrades it
  lastSeen.set(room, { t: now, near })
  const doors = hallDoors(target)
  const st = status()
  if (!near) {
    const g0 = doors[0]
    if (!st.plaques.has(room)) add({ type: 'plaque', node: target.id, room, door: g0?.door.id ?? null, faces: g0?.faces ?? 'S', heading: round1(heading), auto: true, view: 'angled', angleDeg: angle })
    showBanner(`👀 <b>${esc(label(target))}</b> seen down the hall${angle ? ` (~${angle}° off)` : ''}. Face it up close to check in there.`, true)
    return
  }
  // Which door? Easy if there's one. Otherwise: the one nearest to where you
  // just were; or, at the very start, ask.
  let pick: (typeof doors)[number] | null = doors[0] ?? null
  if (doors.length > 1) {
    if (st.here) {
      pick = doors.map((d) => ({ d, len: shortest(g, st.here!, d.hall.id)?.length ?? Infinity })).sort((a, b) => a.len - b.len)[0].d
    } else {
      pick = await askDoor(target, doors)
      if (!pick) { lastSeen.delete(room); return }
    }
  }
  const at = pick?.hall ?? pick?.door ?? target
  if (st.here && st.here !== at.id) {
    const p = shortest(g, st.here, at.id)
    const taken = sensorsOn ? steps.steps - lastCheckinSteps : null
    if (p && (taken === null ? p.length < 80 : p.length < taken * S!.stride * 1.7 + 6)) add({ type: 'walked', from: st.here, to: at.id, nodes: p.nodes })
  }
  // You're facing the plaque: that tells the compass which way the map's "up" is.
  if (pick && heading !== null) learnCompass(wrap360(heading - readingBearing(pick.faces)))
  const photo = await snap()
  add({ type: 'plaque', node: target.id, room, door: pick?.door.id ?? null, faces: pick?.faces ?? 'S', heading: round1(heading), auto: true, view: 'head-on', angleDeg: angle, photo: photo ?? undefined })
  checkin(at, true)
  navigator.vibrate?.(60)
  if (!fm.userMoved) fm.centerOn(at)
  showBanner(`📍 You're at <b>${esc(label(target))}</b>${doors.length > 1 ? ` (${doorName(doors, pick!)})` : ''}. Logged.`, false)
}

function showBanner(html: string, far: boolean) {
  const banner = $('#seenBanner')
  banner.innerHTML = html; banner.classList.toggle('far', far); banner.hidden = false
  clearTimeout(bannerTimer); bannerTimer = window.setTimeout(() => { banner.hidden = true; render() }, 4000)
}
let bannerTimer = 0

const doorName = (doors: { door: GraphNode }[], d: { door: GraphNode; faces: Facing }) => `door ${String.fromCharCode(65 + doors.findIndex((x) => x.door.id === d.door.id))}, ${doorHint(d.door)}`
/** Something to tell two doors of one room apart: the nearest other room's door. */
function doorHint(door: GraphNode): string {
  const mine = new Set((adj.get(door.id) ?? []).map((e) => (e.a === door.id ? e.b : e.a)))
  let best: { room: string; d: number } | null = null
  for (const n of g.nodes) {
    if (n.type !== 'door' || n.id === door.id) continue
    const rooms = (adj.get(n.id) ?? []).map((e) => N.get(e.a === n.id ? e.b : e.a)!).filter((r) => (r.type === 'room' || r.type === 'restroom') && r.room && !mine.has(r.id))
    if (!rooms.length) continue
    const dd = Math.hypot(n.x - door.x, n.y - door.y)
    if (dd < 12 && (!best || dd < best.d)) best = { room: rooms[0].room!, d: dd }
  }
  return best ? `next to Room ${best.room}` : 'on its own stretch of hallway'
}

/** The first plaque is a room with several doors: show them on the map and ask which one. */
let doorChoiceOpen = false
function askDoor(target: GraphNode, doors: { door: GraphNode; hall: GraphNode; faces: Facing }[]): Promise<{ door: GraphNode; hall: GraphNode; faces: Facing } | null> {
  doorChoiceOpen = true
  navigator.vibrate?.([40, 60, 40])
  const marks = $<SVGGElement>('#doorMarks')
  marks.innerHTML = ''
  doors.forEach((d, i) => {
    const c = svgEl('g', { class: 'doorMark' }, marks)
    svgEl('circle', { cx: sx(d.door), cy: sy(d.door), r: 1.3, fill: '#ea580c', stroke: '#fff', 'stroke-width': 0.25 }, c)
    svgEl('text', { x: sx(d.door), y: sy(d.door) + 0.45, 'font-size': 1.3, 'text-anchor': 'middle', fill: '#fff', 'font-weight': 700 }, c).textContent = String.fromCharCode(65 + i)
  })
  // Fit the doors into the part of the map the question sheet doesn't cover:
  // an extra point below them pushes them up into the top half.
  const pts = [...doors.map((d) => d.door), target]
  const ys = pts.map((p) => p.y), xs = pts.map((p) => p.x)
  const span = Math.max(...ys) - Math.min(...ys)
  fm.fitPoints([...pts, { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: Math.min(...ys) - span - 14 }], 5)
  $('#nextStep').hidden = true
  const sheet = $<HTMLDivElement>('#sheet')
  sheet.hidden = false
  sheet.innerHTML = `
  <div class="sheetHead"><div><div class="sheetTitle">${esc(label(target))} has ${doors.length} doors</div>
    <div class="sheetSub">Which one are you standing at? They're lettered in orange on the map.</div></div></div>
  <div class="col">${doors.map((d, i) => `<button type="button" class="${i === 0 ? '' : ''}" data-i="${i}"><b>${String.fromCharCode(65 + i)}</b> · ${esc(doorHint(d.door))}</button>`).join('')}
  <button type="button" data-i="-1">Not sure, skip this one</button></div>`
  return new Promise((res) => {
    sheet.querySelectorAll<HTMLButtonElement>('button[data-i]').forEach((b) => b.addEventListener('click', () => {
      const i = Number(b.dataset.i)
      marks.innerHTML = ''
      sheet.hidden = true
      $('#nextStep').hidden = false
      doorChoiceOpen = false
      res(i >= 0 ? doors[i] : null)
    }))
  })
}

// ---------------------------------------------------------------- which way you're facing
// The compass reads magnetic north; the map has its own "up". Each head-on
// plaque read says which way you're facing on the map, which pins down the
// difference. Until then (or without a compass) no arrow is drawn.
const compassOffsets: number[] = []
let compassOffset: number | null = null
function learnCompass(off: number) {
  compassOffsets.push(off); if (compassOffsets.length > 6) compassOffsets.shift()
  const sx2 = compassOffsets.reduce((a, o) => a + Math.sin((o * Math.PI) / 180), 0), cx2 = compassOffsets.reduce((a, o) => a + Math.cos((o * Math.PI) / 180), 0)
  compassOffset = wrap360((Math.atan2(sx2, cx2) * 180) / Math.PI)
}
const wrap360 = (v: number) => ((v % 360) + 360) % 360
let arrowQueued = false
function drawArrow() {
  if (arrowQueued) return
  arrowQueued = true
  requestAnimationFrame(() => {
    arrowQueued = false
    const el = document.querySelector<SVGGElement>('#meArrow')
    if (!el) return
    const node = lastHere ? N.get(lastHere) : null
    const p = live ?? node
    if (!p) { el.innerHTML = ''; return }
    const cone = heading !== null && compassOffset !== null
      ? `<g transform="rotate(${wrap360(heading - compassOffset).toFixed(1)})"><path d="M0,0 L-1.5,-3.6 A3.9,3.9 0 0 1 1.5,-3.6 Z" fill="rgba(37,99,235,.35)"/></g>` : ''
    el.innerHTML = `<g transform="translate(${p.x.toFixed(2)} ${(-p.y).toFixed(2)})"><circle class="youring" r="1.4" fill="rgba(37,99,235,.15)"/>${cone}<circle r=".6" fill="#2563eb" stroke="#fff" stroke-width=".2"/></g>`
  })
}
let lastHere: string | null = null

// ---------------------------------------------------------------- live position between plaques
// Like the "Where am I?" page: each step moves the dot. With the compass
// calibrated, steps go the way you're facing, kept on the hallways (Tracker);
// before that, they move you along the planned route.
let tracker: Tracker | null = null
let live: { x: number; y: number; a: string; b: string } | null = null
let routeMeters = 0
function resetLive(n: GraphNode) {
  routeMeters = 0
  const p = tracker?.fix(n.x, n.y, heading !== null && compassOffset !== null ? wrap360(heading - compassOffset) : null)
  live = p ? { x: p.x, y: p.y, a: p.a, b: p.b } : null
}
function onStep() {
  if (!lastHere) return
  const stride = S!.stride
  if (tracker?.pose && heading !== null && compassOffset !== null) {
    const p = tracker.step(wrap360(heading - compassOffset), stride)
    if (p) live = { x: p.x, y: p.y, a: p.a, b: p.b }
  } else if (plan && plan.path.length > 1) {
    routeMeters += stride
    live = alongPath(plan.path, routeMeters)
  }
  drawArrow()
}
/** The point `m` meters along a path of nodes, and the edge it's on. */
function alongPath(path: string[], m: number) {
  for (let i = 1; i < path.length; i++) {
    const a = N.get(path[i - 1])!, b = N.get(path[i])!
    const L = Math.hypot(b.x - a.x, b.y - a.y)
    if (m <= L || i === path.length - 1) { const f = L ? Math.min(1, m / L) : 0; return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, a: a.id, b: b.id } }
    m -= L
  }
  return null
}
const round1 = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10)

function textForm(title: string, placeholder: string, withPhoto: boolean, save: (text: string, photo?: string) => void) {
  const f = $('#form')
  f.innerHTML = `<label class="fl2">${esc(title)}<textarea id="txt" rows="2" placeholder="${esc(placeholder)}"></textarea></label>
  <div class="row">${withPhoto ? '<button id="saveP" class="primary" type="button">Save with photo</button>' : ''}<button id="saveT" type="button" class="${withPhoto ? '' : 'primary'}">Save</button></div>`
  const txt = $<HTMLTextAreaElement>('#txt')
  txt.focus()
  const go = async (photo: boolean) => {
    const v = txt.value.trim()
    if (!v && withPhoto && !photo) { txt.focus(); return }
    const p = photo ? await snap() : null
    save(v, p ?? undefined)
    if (selected) openNode(N.get(selected)!)
  }
  if (withPhoto) $('#saveP').addEventListener('click', () => go(true))
  $('#saveT').addEventListener('click', () => go(false))
}

function plaqueForm(n: GraphNode) {
  const guess = guessPlaque(n)
  const room = n.room ?? n.rooms?.[0] ?? ''
  let faces: Facing = guess.faces
  const f = $('#form')
  f.innerHTML = `<div class="fl2">Stand facing the plaque. Which way does the plaque face on the map? (It faces you.)</div>
  <div class="facing">${(['N', 'W', 'E', 'S'] as Facing[]).map((d) => `<button type="button" data-d="${d}" class="f${d}${d === faces ? ' on' : ''}">${FACE_ARROW[d]}</button>`).join('')}<span class="fc">plaque</span></div>
  <label class="fl2">Room number on the plaque <input id="plRoom" type="text" value="${esc(room)}" autocapitalize="characters"></label>
  <div class="row"><button id="plSave" class="primary" type="button">Save with photo</button><button id="plNo" type="button">Save, no photo</button></div>`
  f.querySelectorAll<HTMLButtonElement>('.facing button').forEach((b) => b.addEventListener('click', () => {
    faces = b.dataset.d as Facing
    f.querySelectorAll('.facing button').forEach((x) => x.classList.toggle('on', x === b))
  }))
  const go = async (photo: boolean) => {
    const r = $<HTMLInputElement>('#plRoom').value.trim().toUpperCase()
    if (!r) { $<HTMLInputElement>('#plRoom').focus(); return }
    const p = photo ? await snap() : null
    add({ type: 'plaque', node: n.id, room: r, door: n.type === 'door' ? n.id : guess.door, faces, heading: round1(heading), photo: p ?? undefined }, `Plaque ${r} logged`)
    openNode(n)
  }
  $('#plSave').addEventListener('click', () => go(true))
  $('#plNo').addEventListener('click', () => go(false))
}

function renameForm(n: GraphNode) {
  const f = $('#form')
  f.innerHTML = `<label class="fl2">Room number really is <input id="rnRoom" type="text" value="${esc(n.room ?? n.rooms?.[0] ?? '')}" autocapitalize="characters"></label>
  <label class="fl2">Name on the sign (optional) <input id="rnName" type="text" value="${esc(n.name ?? '')}"></label>
  <div class="row"><button id="rnSave" class="primary" type="button">Save</button></div>`
  $('#rnSave').addEventListener('click', () => {
    add({ type: 'rename', node: n.id, room: $<HTMLInputElement>('#rnRoom').value.trim().toUpperCase() || undefined, name: $<HTMLInputElement>('#rnName').value.trim() || undefined }, 'Correction saved')
    openNode(n)
  })
}

const KINDS: [AddKind, string][] = [['door', 'Door'], ['hallway', 'Hallway'], ['room', 'Room'], ['restroom', 'Restroom'], ['stairs', 'Stairs'], ['elevator', 'Elevator'], ['landmark', 'Landmark'], ['other', 'Other']]
function openAdd() {
  const p = tapPoint!
  let near: GraphNode | null = null, nd = Infinity
  for (const n of g.nodes) { const d = Math.hypot(n.x - p.x, n.y - p.y); if (d < nd) { nd = d; near = n } }
  let kind: AddKind = 'door'
  const sheet = $<HTMLDivElement>('#sheet')
  sheet.hidden = false
  sheet.innerHTML = `
  <div class="sheetHead"><div><div class="sheetTitle">Something the map is missing</div><div class="sheetSub">Pinned at the orange circle${near ? ` · ${Math.round(nd)} m from ${esc(label(near))}` : ''}</div></div>
    <button class="x" id="sheetX" aria-label="Close">✕</button></div>
  <div class="chips">${KINDS.map(([k, t]) => `<button type="button" data-k="${k}" class="${k === kind ? 'on' : ''}">${t}</button>`).join('')}</div>
  <label class="fl2">Label <input id="adLabel" type="text" placeholder="e.g. 214B, vending machines, side exit"></label>
  <label class="fl2">Note (optional) <textarea id="adNote" rows="2" placeholder="e.g. connects the two halls; door from 214 into this hallway"></textarea></label>
  <div class="row"><button id="adP" class="primary" type="button">Save with photo</button><button id="adS" type="button">Save</button></div>`
  $('#sheetX').addEventListener('click', closeSheet)
  sheet.querySelectorAll<HTMLButtonElement>('.chips button').forEach((b) => b.addEventListener('click', () => {
    kind = b.dataset.k as AddKind
    sheet.querySelectorAll('.chips button').forEach((x) => x.classList.toggle('on', x === b))
  }))
  const go = async (photo: boolean) => {
    const ph = photo ? await snap() : null
    add({ type: 'add', kind, x: p.x, y: p.y, near: near?.id ?? null, label: $<HTMLInputElement>('#adLabel').value.trim(), note: $<HTMLTextAreaElement>('#adNote').value.trim() || undefined, photo: ph ?? undefined }, 'Pinned')
    closeSheet()
  }
  $('#adP').addEventListener('click', () => go(true))
  $('#adS').addEventListener('click', () => go(false))
}

// ---------------------------------------------------------------- menu, log, export
function describe(e: Ev): string {
  const n = 'node' in e && e.node ? N.get(e.node) : null
  const at = n ? label(n) : ''
  switch (e.type) {
    case 'checkin': return `Checked in: ${at}${e.steps !== null ? ` (${e.steps} steps)` : ''}`
    case 'missing': return `Not here: ${at}${e.note ? ` (${e.note})` : ''}`
    case 'closed': return `${e.status === 'open' ? 'Open' : e.status}: ${label(N.get(e.a)!)} ↔ ${label(N.get(e.b)!)}`
    case 'plaque': return `Plaque ${e.room}, faces ${e.faces}${e.auto ? (e.view === 'angled' ? ' (auto, seen from down the hall)' : ' (auto)') : ''}${e.photo ? ' 📷' : ''}`
    case 'walked': return `Walked ${e.nodes.length} points: ${label(N.get(e.from) ?? g.nodes[0])} → ${label(N.get(e.to) ?? g.nodes[0])}`
    case 'landmark': return `Landmark: ${e.text}${e.photo ? ' 📷' : ''}`
    case 'rename': return `Correction: ${[e.room, e.name].filter(Boolean).join(' · ')}`
    case 'add': return `Missing ${e.kind}: ${e.label || '(no label)'}${e.photo ? ' 📷' : ''}`
    case 'connect': return `New ${e.kind}: ${label(N.get(e.a)!)} → ${label(N.get(e.b)!)}`
    case 'photo': return `Photo${at ? ` at ${at}` : ''}`
    case 'note': return `Note${at ? ` at ${at}` : ''}: ${e.note ?? ''}`
  }
}

function openMenu() {
  const st = status(), tv = toVisit()
  const photos = S!.events.filter((e) => e.photo).length
  $('#summary').innerHTML = `<p>${S!.events.length} things logged · ${photos} photos<br>
    ${tv.filter((n) => st.visited.has(n.id)).length} of ${tv.length} points checked · ${st.plaques.size} plaques · ${st.closed.size} closed connections · ${st.landmarks.size} landmarks</p>`
  $('#menu').hidden = false
  $('#exportMsg').textContent = ''
  $('#publish').hidden = true
}

// ---------------------------------------------------------------- finish & publish
function showFinish() {
  const box = $('#publish')
  const r = finalize(S!, today())
  box.hidden = false
  box.innerHTML = `
  <div class="card pub">
    <h3>Ready to publish: ${esc(r.manifest.name)}, floor ${esc(r.floorId)}</h3>
    <ul>${r.report.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
    ${r.problems.length ? `<p class="warn">Worth a look later (saved with the floor):</p><ul class="probs">${r.problems.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    <label class="kv" id="codeRow" hidden>Publish code <input id="pubCode" type="password" autocomplete="off"></label>
    <button id="pubGo" class="primary" type="button">Publish</button>
    <div id="pubMsg" class="msg"></div>
  </div>`
  $('#pubGo').addEventListener('click', () => publish(r))
}

/** Done: finish the floor on the phone and publish it, in one tap (plus a confirm). */
async function doneAndPublish() {
  const r = finalize(S!, today())
  const halls = g.edges.filter((e) => e.kind === 'corridor')
  const walked = walkedEdges(status())
  const pct = halls.length ? Math.round((100 * halls.filter((e) => walked.has(ekey(e.a, e.b))).length) / halls.length) : 0
  if (!confirm(`Publish ${r.manifest.name}, floor ${r.floorId} to Novagator?\n\n${pct}% of hallways walked, ${r.plaques.length} plaques. You can walk more and publish again later.`)) return
  const btn = $<HTMLButtonElement>('#doneBtn')
  btn.disabled = true; btn.textContent = 'Publishing…'
  const out = await sendPublish(r)
  btn.disabled = false; btn.textContent = '✓ Done'
  if (out.needCode) { openMenu(); showFinish(); $('#codeRow').hidden = false; $('#pubMsg').textContent = 'Enter the publish code, then Publish.'; return }
  const sheet = $<HTMLDivElement>('#sheet')
  sheet.hidden = false
  sheet.innerHTML = out.ok
    ? `<div class="sheetHead"><div><div class="sheetTitle">🎉 Published</div><div class="sheetSub">${esc(r.manifest.name)}, floor ${esc(r.floorId)} is on the Novagator home page now.</div></div><button class="x" id="sheetX" aria-label="Close">✕</button></div>
       <a class="primary big openLink" href="${out.url}">Open it in Novagator →</a>`
    : `<div class="sheetHead"><div><div class="sheetTitle">Couldn't publish</div><div class="sheetSub">${esc(out.error ?? '')}. Your walk is still saved on the phone. Try again in a moment, or Menu → Export zip.</div></div><button class="x" id="sheetX" aria-label="Close">✕</button></div>`
  $('#sheetX').addEventListener('click', closeSheet)
}

async function sendPublish(r: ReturnType<typeof finalize>, code?: string): Promise<{ ok: boolean; url?: string; needCode?: boolean; error?: string }> {
  try {
    const res = await fetch('/api/publish', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ manifest: r.manifest, floorId: r.floorId, graphFile: r.graphFile, graph: r.graph, plaquesFile: r.plaquesFile, plaques: r.plaques, code }),
    })
    const out = await res.json().catch(() => ({}))
    if (res.status === 403 && out.needCode) return { ok: false, needCode: true }
    if (!res.ok) return { ok: false, error: out.error ?? `HTTP ${res.status}` }
    try { localStorage.setItem('novagator.published', String(Date.now())) } catch { /* private mode */ }
    return { ok: true, url: out.url }
  } catch (e) { return { ok: false, error: (e as Error).message } }
}

async function publish(r: ReturnType<typeof finalize>) {
  const msg = $('#pubMsg'), btn = $<HTMLButtonElement>('#pubGo')
  btn.disabled = true
  msg.className = 'msg'
  msg.textContent = 'Publishing…'
  try {
    const out = await sendPublish(r, $<HTMLInputElement>('#pubCode').value || undefined)
    if (out.needCode) { $('#codeRow').hidden = false; msg.textContent = 'Enter the publish code.'; return }
    if (!out.ok) throw new Error(out.error)
    msg.className = 'msg ok'
    msg.innerHTML = `Published. It's on the Novagator home page now. <a href="${out.url}">Open ${esc(r.manifest.name)} →</a>`
  } catch (e) {
    msg.textContent = `Couldn't publish (${(e as Error).message}). Your walk is still saved on the phone, so try again, or use Export zip.`
  } finally { btn.disabled = false }
}

function renderLog() {
  const l = $<HTMLOListElement>('#log')
  if (l.hidden) return
  l.innerHTML = [...S!.events].reverse().map((e) => `<li>${esc(describe(e))} <button data-del="${e.id}" type="button" aria-label="Undo">↶</button></li>`).join('') || '<li>Nothing yet.</li>'
  l.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b) => b.addEventListener('click', () => removeEvent(b.dataset.del!)))
}

async function exportZip(share: boolean) {
  const s = S!, msg = $('#exportMsg')
  msg.textContent = 'Packing…'
  const st = status()
  const files: Record<string, Uint8Array> = {}
  const events = []
  for (const e of s.events) {
    const out: Record<string, unknown> = { ...e }
    if (e.photo) {
      const blob = await getPhoto(e.photo)
      if (blob) { const path = `photos/${e.photo}.jpg`; files[path] = new Uint8Array(await blob.arrayBuffer()); out.photo = path } else delete out.photo
    }
    events.push(out)
  }
  const tv = toVisit()
  const walkthrough = {
    format: 'novagator-walkthrough',
    version: 1,
    building: s.building,
    floor: s.floor,
    draftGraph: `draft/${s.graphFile}`,
    walker: s.walker || null,
    started: s.started,
    exported: new Date().toISOString(),
    device: navigator.userAgent,
    stride: s.stride,
    frame: s.graph.frame,
    summary: {
      events: s.events.length,
      pointsToVisit: tv.length,
      checked: tv.filter((n) => st.visited.has(n.id)).length,
      notChecked: tv.filter((n) => !st.visited.has(n.id) && !st.missing.has(n.id)).map((n) => n.id),
      missing: [...st.missing],
      closed: [...st.closed].map(([k, v]) => ({ edge: k.split('|'), status: v })),
      plaques: st.plaques.size,
      landmarks: st.landmarks.size,
    },
    events,
  }
  files['walkthrough.json'] = strToU8(JSON.stringify(walkthrough, null, 1))
  files[`draft/${s.graphFile}`] = strToU8(JSON.stringify(s.graph, null, 1))
  if (s.manifest) files['draft/building.json'] = strToU8(JSON.stringify(s.manifest, null, 2))
  for (const [name, text] of Object.entries(s.extraFiles)) files[`draft/${name}`] = strToU8(text)
  files['README.txt'] = strToU8(`Novagator walkthrough of ${s.building.name}, floor ${s.floor}, exported ${today()}.
Send this zip, the floor plan, and the Novagator builder prompt to the AI.
walkthrough.json = everything logged on site (format described in the builder prompt, "Walkthrough format").
draft/ = the draft map that was being checked. photos/ = photos referenced by events.
`)
  const zip = zipSync(files, { level: 6 })
  const name = `${s.building.id}-floor${s.floor}-walkthrough-${today()}.zip`
  const blob = new Blob([zip as BlobPart], { type: 'application/zip' })
  const mb = (blob.size / 1e6).toFixed(1)
  if (share) {
    const file = new File([blob], name, { type: 'application/zip' })
    try {
      if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: name }); msg.textContent = `Shared ${name} (${mb} MB).`; return }
    } catch (e) { if ((e as Error).name === 'AbortError') { msg.textContent = ''; return } }
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30000)
  msg.textContent = `Saved ${name} (${mb} MB). Keep the walkthrough on the phone until the AI has built the floor.`
}

let toastTimer = 0
function toast(t: string) {
  const el = $<HTMLDivElement>('#toast')
  el.textContent = t; el.hidden = false
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { el.hidden = true }, 3200)
}

// ---------------------------------------------------------------- opening a draft from a link
// The builder's artifact links here with the draft packed into the URL:
//   capture.html#draft=<base64url of zlib-compressed JSON {v:1, manifest, file, graph}>
async function boot() {
  const m = location.hash.match(/^#draft=([A-Za-z0-9_-]+)/)
  if (m) {
    history.replaceState(null, '', location.pathname)
    try {
      const b64 = m[1].replace(/-/g, '+').replace(/_/g, '/')
      const bytes = Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0))
      const d = JSON.parse(strFromU8(unzlibSync(bytes))) as { v: number; manifest: { id: string; name: string; campus?: string } | null; file: string; graph: NavGraph }
      if (!isGraph(d.graph)) throw new Error('no map in the link')
      const saved = await loadSession()
      if (saved?.events.length && (saved.building.id !== d.manifest?.id || saved.graphFile !== d.file)
        && !confirm(`You have an unfinished walkthrough of ${saved.building.name} (${saved.events.length} things logged). Start the new one and delete it?`)) return showSetup()
      const name = d.manifest?.name ?? d.graph.building ?? 'New building'
      return newSession({ id: d.manifest?.id ?? slug(name), name, campus: d.manifest?.campus }, d.manifest, d.file, d.graph, {})
    } catch (e) {
      await showSetup()
      $('#setupMsg').textContent = `That link didn't open (${(e as Error).message}). Ask Claude for the draft zip instead.`
      return
    }
  }
  showSetup()
}
boot()
