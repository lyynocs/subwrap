// Coverage gate for the inline script in index.html.
//
// Runs the regression suite under NODE_V8_COVERAGE, then checks that the code
// paths most likely to break (wrapCue's kinsoku branches) stay covered.
//
// Usage: node test/coverage.mjs
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const covDir = mkdtempSync(join(tmpdir(), 'subwrap-cov-'));

const run = spawnSync(process.execPath, [join(here, 'regress.mjs')], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, NODE_V8_COVERAGE: covDir },
});
if (run.status !== 0) {
  rmSync(covDir, { recursive: true, force: true });
  console.error('regression suite failed; coverage gate not evaluated');
  process.exit(1);
}

const html = readFileSync(join(root, 'index.html'), 'utf8');
const code = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];

let script = null;
for (const f of readdirSync(covDir)) {
  if (!f.endsWith('.json')) continue;
  let j;
  try { j = JSON.parse(readFileSync(join(covDir, f), 'utf8')); } catch { continue; }
  for (const s of j.result || []) {
    if (s.url && (s.url.includes('index.inline.js') || s.url.endsWith('index.html'))) {
      if (!script || s.functions.length > script.functions.length) script = s;
    }
  }
}
rmSync(covDir, { recursive: true, force: true });

if (!script) {
  console.error('no coverage data for the inline script');
  process.exit(1);
}

// innermost range wins (ranges are nested, outer first)
const counts = new Int32Array(code.length).fill(-1);
for (const fn of script.functions) {
  for (const r of fn.ranges) {
    const end = Math.min(r.endOffset, code.length);
    for (let i = r.startOffset; i < end; i++) counts[i] = r.count;
  }
}

let lineTotal = 0;
let lineCovered = 0;
let offset = 0;
for (const line of code.split('\n')) {
  const start = offset;
  offset += line.length + 1;
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('//')) continue;
  lineTotal++;
  let any = false;
  for (let i = start; i < start + line.length; i++) {
    if (counts[i] > 0) { any = true; break; }
  }
  if (any) lineCovered++;
}

const blocksOf = (name) => {
  const fn = script.functions.find((f) => f.functionName === name);
  if (!fn) return { hit: 0, total: 0 };
  const blocks = fn.ranges.filter((r) => r.startOffset !== r.endOffset);
  return { hit: blocks.filter((r) => r.count > 0).length, total: blocks.length };
};

const CORE = ['wrapCue', 'processText', 'detect', 'parseSrt', 'parseVtt', 'parseAss',
  'buildSrt', 'buildVtt', 'buildAss', 'buildZip', 'qaCheck', 'applyGlossary', 'splitSpeaker'];

let allBlocksTotal = 0;
let allBlocksHit = 0;
for (const fn of script.functions) {
  const blocks = fn.ranges.filter((r) => r.startOffset !== r.endOffset);
  allBlocksTotal += blocks.length;
  allBlocksHit += blocks.filter((r) => r.count > 0).length;
}

let coreHit = 0;
let coreTotal = 0;
for (const name of CORE) {
  const b = blocksOf(name);
  coreHit += b.hit;
  coreTotal += b.total;
}

// functions that a stubbed environment cannot enter (timer callbacks etc.)
const KNOWN_UNCALLABLE = new Set(['btn.onclick']);
const seen = new Map();
for (const fn of script.functions) {
  const r = fn.ranges[0];
  if (!r || r.startOffset === r.endOffset) continue;
  const name = fn.functionName || '(anonymous)';
  const prev = seen.get(name);
  seen.set(name, { hit: (prev?.hit || false) || fn.ranges.some((x) => x.count > 0) });
}
const unexecuted = [...seen.entries()].filter(([, v]) => !v.hit).map(([k]) => k)
  .filter((n) => !KNOWN_UNCALLABLE.has(n));

const pct = (a, b) => (b ? (a / b) * 100 : 100);
const rows = [
  ['lines', lineCovered, lineTotal, 99],
  ['blocks (all)', allBlocksHit, allBlocksTotal, 86],
  ['blocks (core)', coreHit, coreTotal, 86],
  ['blocks (wrapCue)', blocksOf('wrapCue').hit, blocksOf('wrapCue').total, 84],
];

console.log('\ncoverage gate');
let failed = false;
for (const [name, hit, total, min] of rows) {
  const p = pct(hit, total);
  const okRow = p + 1e-9 >= min;
  if (!okRow) failed = true;
  console.log(`  ${okRow ? 'PASS' : 'FAIL'}  ${name.padEnd(16)} ${hit}/${total} = ${p.toFixed(1)}%  (min ${min}%)`);
}
const fnOk = unexecuted.length === 0;
if (!fnOk) failed = true;
console.log(`  ${fnOk ? 'PASS' : 'FAIL'}  unexecuted funcs  ${unexecuted.length === 0 ? 'none' : unexecuted.join(', ')}`);

if (failed) {
  console.log('\nCOVERAGE GATE: FAILED');
  process.exit(1);
}
console.log('\nCOVERAGE GATE: OK');
