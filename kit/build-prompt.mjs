// Build the two ways of handing the builder instructions to Claude, both from
// kit/prompt-template.md, so they never drift apart:
//
//   kit/NOVAGATOR_BUILDER_PROMPT.md   one self-contained prompt (example + validator pasted in)
//   kit/skill/novagator-builder/      a Claude skill: SKILL.md + the example and validator as files
//   kit/novagator-builder.skill       that skill zipped, ready to add to Claude
//
//   npm run build-prompt
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { zipSync, strToU8 } from 'fflate'

const k = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').trimEnd()
const template = k('./prompt-template.md')
const graph = k('./example/drosdick-floor3-excerpt.graph.json')
const plaques = k('./example/drosdick-floor3-excerpt.plaques.json')
const validator = k('./validate-building.mjs')

// 1. The standalone prompt.
const prompt = template
  .replace('{{EXAMPLE_GRAPH}}', () => graph)
  .replace('{{EXAMPLE_PLAQUES}}', () => plaques)
  .replace('{{VALIDATOR}}', () => validator)
writeFileSync(new URL('./NOVAGATOR_BUILDER_PROMPT.md', import.meta.url), prompt + '\n')

// 2. The skill: same text, but the example and validator are files next to it.
const body = template
  .replace(/^# Novagator building builder\n/, '# Novagator building builder\n\nThis skill\'s folder also holds `references/` (the worked example) and `scripts/validate-building.mjs` (the checker). Paths below are relative to this folder.\n')
  .replace('```json\n{{EXAMPLE_GRAPH}}\n```', 'Read `references/drosdick-floor3-excerpt.graph.json` before you build a graph.')
  .replace('```json\n{{EXAMPLE_PLAQUES}}\n```', '`references/drosdick-floor3-excerpt.plaques.json`')
  .replace(/Save as `validate-building\.mjs`[^\n]*\n\n```js\n\{\{VALIDATOR\}\}\n```/, 'Copy `scripts/validate-building.mjs` from this skill into your sandbox and run `node validate-building.mjs <path to the building folder>` (the folder must be named the building\'s id). It needs nothing but Node 18+.')
if (body.includes('{{')) throw new Error('skill body still has a {{placeholder}}')
const skillMd = `---
name: novagator-builder
description: Build a Novagator indoor-navigation map for a building. Use when someone gives a building floor plan to turn into a Novagator draft, or a Novagator walkthrough zip (walkthrough.json) to finish a building, or asks to add a building to Novagator.
---

${body}
`
const files = {
  'SKILL.md': skillMd,
  'references/drosdick-floor3-excerpt.graph.json': graph + '\n',
  'references/drosdick-floor3-excerpt.plaques.json': plaques + '\n',
  'scripts/validate-building.mjs': validator + '\n',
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
console.log(`Wrote kit/NOVAGATOR_BUILDER_PROMPT.md (${(prompt.length / 1000).toFixed(1)} kB) and the novagator-builder skill`)
