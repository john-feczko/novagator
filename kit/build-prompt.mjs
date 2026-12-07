// Regenerate kit/NOVAGATOR_BUILDER_PROMPT.md from kit/prompt-template.md,
// inlining the Drosdick example and the validator so the prompt stands alone.
//   npm run build-prompt
import { readFileSync, writeFileSync } from 'node:fs'
const k = (f) => readFileSync(new URL(f, import.meta.url), 'utf8').trimEnd()
const out = k('./prompt-template.md')
  .replace('{{EXAMPLE_GRAPH}}', () => k('./example/drosdick-floor3-excerpt.graph.json'))
  .replace('{{EXAMPLE_PLAQUES}}', () => k('./example/drosdick-floor3-excerpt.plaques.json'))
  .replace('{{VALIDATOR}}', () => k('./validate-building.mjs'))
writeFileSync(new URL('./NOVAGATOR_BUILDER_PROMPT.md', import.meta.url), out + '\n')
console.log(`Wrote kit/NOVAGATOR_BUILDER_PROMPT.md (${(out.length / 1000).toFixed(1)} kB)`)
