// Build every way of handing the builder instructions to an AI, all from
// kit/prompt-template.md, so they never drift apart:
//
//   kit/NOVAGATOR_NEW_FLOOR_PROMPT.md  paste into a new Claude chat with a floor plan:
//                                      draft map + walkthrough page, nothing else
//   kit/NOVAGATOR_BUILDER_PROMPT.md    the full prompt (also finishes a walkthrough zip)
//   kit/skill/novagator-builder/       the full prompt as a Claude skill, with its files
//   kit/novagator-builder.skill        that skill zipped
//
// In the template, <!-- full --> … <!-- /full --> is left out of the new-floor
// prompt, and <!-- newfloor --> … <!-- /newfloor --> appears only in it.
//
//   npm run build-prompt
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'

const k = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').trimEnd()
const template = k('./prompt-template.md')
const graph = k('./example/drosdick-floor3-excerpt.graph.json')
const plaques = k('./example/drosdick-floor3-excerpt.plaques.json')
const validator = k('./validate-building.mjs')
const pageScript = k('./make_walkthrough_page.py')

const keep = (text, tag) => text.replace(new RegExp(`<!-- ${tag} -->\\n?|<!-- /${tag} -->\\n?`, 'g'), '')
const drop = (text, tag) => text.replace(new RegExp(`<!-- ${tag} -->[\\s\\S]*?<!-- /${tag} -->\\n?`, 'g'), '')
const inline = (text) => text
  .replace('{{EXAMPLE_GRAPH}}', () => graph)
  .replace('{{EXAMPLE_PLAQUES}}', () => plaques)
  .replace('{{VALIDATOR}}', () => validator)
  .replace('{{PAGE_SCRIPT}}', () => pageScript)
const write = (name, text) => {
  if (/\{\{[A-Z_]+\}\}|<!-- \/?(full|newfloor) -->/.test(text)) throw new Error(`${name}: leftover placeholder or marker`)
  writeFileSync(new URL(name, import.meta.url), text.replace(/\n{3,}/g, '\n\n') + '\n')
}

const full = keep(drop(template, 'newfloor'), 'full')
const newFloor = keep(drop(template, 'full'), 'newfloor')
write('./NOVAGATOR_BUILDER_PROMPT.md', inline(full))
write('./NOVAGATOR_NEW_FLOOR_PROMPT.md', inline(newFloor))

// The skill: same text as the full prompt, but the example and scripts are files next to it.
const body = full
  .replace(/^# Novagator building builder\n/, '# Novagator building builder\n\nThis skill\'s folder also holds `references/` (the worked example) and `scripts/` (the checker and the walkthrough page maker). Paths below are relative to this folder.\n')
  .replace('```json\n{{EXAMPLE_GRAPH}}\n```', 'Read `references/drosdick-floor3-excerpt.graph.json` before you build a graph.')
  .replace('```json\n{{EXAMPLE_PLAQUES}}\n```', '`references/drosdick-floor3-excerpt.plaques.json`')
  .replace(/Save as `validate-building\.mjs`[^\n]*\n\n```js\n\{\{VALIDATOR\}\}\n```/, 'Copy `scripts/validate-building.mjs` from this skill into your sandbox and run `node validate-building.mjs <path to the building folder>` (the folder must be named the building\'s id). It needs nothing but Node 18+.')
  .replace(/Save as `make_walkthrough_page\.py`[^\n]*\n\n```python\n\{\{PAGE_SCRIPT\}\}\n```/, 'It\'s `scripts/make_walkthrough_page.py` in this skill. Copy it into your sandbox and run it as described in Stage 1.')
  .replace('Save the script in Appendix D as `make_walkthrough_page.py` and run', 'Copy `scripts/make_walkthrough_page.py` from this skill and run')
const skillMd = `---
name: novagator-builder
description: Build a Novagator indoor-navigation map for a building. Use when someone gives a building floor plan to turn into a Novagator draft and walkthrough page, or a Novagator walkthrough zip (walkthrough.json) to finish a building, or asks to add a building or floor to Novagator.
---

${body}`
if (/\{\{[A-Z_]+\}\}/.test(skillMd)) throw new Error('skill still has a {{placeholder}}')
const files = {
  'SKILL.md': skillMd.replace(/\n{3,}/g, '\n\n') + '\n',
  'references/drosdick-floor3-excerpt.graph.json': graph + '\n',
  'references/drosdick-floor3-excerpt.plaques.json': plaques + '\n',
  'scripts/validate-building.mjs': validator + '\n',
  'scripts/make_walkthrough_page.py': pageScript + '\n',
}
const dir = new URL('./skill/novagator-builder/', import.meta.url)
rmSync(dir, { recursive: true, force: true })
const zip = {}
for (const [name, text] of Object.entries(files)) {
  const url = new URL(name, dir)
  mkdirSync(new URL('.', url), { recursive: true })
  writeFileSync(url, text)
  zip[`novagator-builder/${name}`] = strToU8(text)
}
writeFileSync(new URL('./novagator-builder.skill', import.meta.url), zipSync(zip, { level: 9 }))
console.log(`Wrote the new-floor prompt (${(inline(newFloor).length / 1000).toFixed(1)} kB), the full prompt (${(inline(full).length / 1000).toFixed(1)} kB) and the skill`)
