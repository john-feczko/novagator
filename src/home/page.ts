// Home: pick a building. Each one opens the "Where am I?" page for that
// building. Buildings come from src/buildings/*/building.json and from
// buildings published by the capture app (/api/buildings).
import './page.css'
import { allBuildings, esc, lastBuilding, pageUrl } from '../buildings/registry.ts'

const STATUS: Record<string, string> = { draft: 'Draft', walked: 'Walked', beta: 'Beta', live: 'Live' }
const buildings = await allBuildings()
const last = lastBuilding()
const list = [...buildings].sort((a, b) => Number(b.id === last) - Number(a.id === last))

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
<header>
  <div class="brand"><b>Novagator</b></div>
  <h1>Which building are you in?</h1>
  <input id="filter" type="search" placeholder="Search buildings" aria-label="Search buildings" ${buildings.length < 6 ? 'hidden' : ''}>
</header>
<main>
  <ul id="list">
    ${list.map((b) => `
    <li data-name="${esc(`${b.name} ${b.campus ?? ''}`.toLowerCase())}">
      <a href="${pageUrl('locate', b.id)}">
        <span class="name">${esc(b.name)}${b.id === last ? '<span class="last">Last used</span>' : ''}</span>
        <span class="meta">${b.campus ? `${esc(b.campus)} · ` : ''}${b.floors.map((f) => f.label ?? `Floor ${f.id}`).join(', ')}</span>
        <span class="badge ${b.status}">${STATUS[b.status] ?? b.status}</span>
      </a>
    </li>`).join('')}
  </ul>
  <p class="more">Building not listed? <a href="./capture.html">Walkthrough capture</a> is how new buildings get added.</p>
</main>`

const filter = document.querySelector<HTMLInputElement>('#filter')!
filter.addEventListener('input', () => {
  const q = filter.value.trim().toLowerCase()
  document.querySelectorAll<HTMLLIElement>('#list li').forEach((li) => { li.hidden = !!q && !li.dataset.name!.includes(q) })
})
