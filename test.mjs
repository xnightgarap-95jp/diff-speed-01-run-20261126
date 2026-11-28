// test.mjs — verify solve.js against makefun-diff 1.0.0 and time both.
//
// Usage (from this directory):
//   node test.mjs [baseline-index.js] [practice-dir]
// Defaults: the kit's vendored makefun-diff and the kit's practice set.
// Exits non-zero when any case differs; prints exact-match counts and ms timings.
import { readFileSync } from 'node:fs';
import { run as mine } from './solve.js';

const BASELINE =
  process.argv[2] ??
  '/home/hatch/workspace/airdrop-tanpa-modal/makefun/kit-run/diff-speed-01-run-20261126-kit/diff-speed-01-run-20261126-kit/baselines/makefun-diff/vendor/makefun-diff/index.js';
const PRACTICE =
  process.argv[3] ??
  '/home/hatch/workspace/airdrop-tanpa-modal/makefun/kit-run/diff-speed-01-run-20261126-kit/diff-speed-01-run-20261126-kit/practice';

const { diffPatch: baseline } = await import(BASELINE);

const ms = (t0, t1) => Number(t1 - t0) / 1e6;
let failures = 0;

function check(input, label) {
  const want = baseline(input);
  const got = mine(input);
  if (got !== want) {
    failures++;
    console.log(`MISMATCH ${label}`);
    console.log(`  old=${JSON.stringify(input.old).slice(0, 200)}`);
    console.log(`  new=${JSON.stringify(input.new).slice(0, 200)}`);
    console.log(`  want ${want.length} chars, got ${got.length} chars`);
    let i = 0;
    while (i < Math.min(want.length, got.length) && want[i] === got[i]) i++;
    console.log(`  first diff at ${i}: want ${JSON.stringify(want.slice(i, i + 120))} got ${JSON.stringify(got.slice(i, i + 120))}`);
  }
  return got === want;
}

// --- 1. Practice set: byte-identical to the kit's expected answers. ---
const cases = JSON.parse(readFileSync(`${PRACTICE}/input/cases.json`, 'utf8'));
const expected = JSON.parse(readFileSync(`${PRACTICE}/reference/expected.json`, 'utf8'));
const expectedById = new Map(expected.cases.map((c) => [c.id, c.output]));
let practiceOk = 0;
const mineTimes = [];
const baseTimes = [];
for (const c of cases) {
  let t0 = process.hrtime.bigint();
  const got = mine(c.input);
  let t1 = process.hrtime.bigint();
  mineTimes.push(ms(t0, t1));
  t0 = process.hrtime.bigint();
  const want = baseline(c.input);
  t1 = process.hrtime.bigint();
  baseTimes.push(ms(t0, t1));
  if (got !== want || got !== expectedById.get(c.id)) {
    failures++;
    console.log(`MISMATCH practice ${c.id}: mine==baseline ${got === want}, mine==expected ${got === expectedById.get(c.id)}`);
  } else practiceOk++;
}
console.log(`practice: ${practiceOk}/${cases.length} exact matches vs baseline + expected.json`);
for (let i = 0; i < cases.length; i++) {
  console.log(`  ${cases[i].id}: mine ${mineTimes[i].toFixed(1)} ms, baseline ${baseTimes[i].toFixed(1)} ms, speedup ${(baseTimes[i] / mineTimes[i]).toFixed(2)}x`);
}
const sum = (a) => a.reduce((s, v) => s + v, 0);
console.log(
  `practice total: mine ${sum(mineTimes).toFixed(1)} ms, baseline ${sum(baseTimes).toFixed(1)} ms, speedup ${(sum(baseTimes) / sum(mineTimes)).toFixed(2)}x`,
);

// --- 2. Fuzz: small adversarial cases, mine vs baseline, exact string equality. ---
let seed = 0x2545f491;
const rnd = () => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return (seed >>> 0) / 4294967296;
};
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const LINE_POOL = ['', '', '}', '  }', 'end', 'a', 'b', 'a\r', 'x;', '  return;', 'foo bar', 'foo bar\r', '};', '#', '  ]'];

function randomText(lines) {
  const out = [];
  for (let i = 0; i < lines; i++) out.push(pick(LINE_POOL));
  let text = out.join('\n');
  if (lines > 0 && rnd() < 0.8) text += '\n';
  return text;
}

function mutate(text) {
  const parts = text.split('\n');
  const n = Math.floor(rnd() * 6);
  for (let k = 0; k < n; k++) {
    const op = rnd();
    const at = parts.length === 0 ? 0 : Math.floor(rnd() * parts.length);
    if (op < 0.3) parts.splice(at, 1, pick(LINE_POOL));
    else if (op < 0.5) parts.splice(at, 1);
    else if (op < 0.7) parts.splice(at, 0, pick(LINE_POOL));
    else if (op < 0.85 && at + 1 < parts.length) {
      const t = parts[at];
      parts[at] = parts[at + 1];
      parts[at + 1] = t;
    } else if (parts.length > 2) {
      const len = 1 + Math.floor(rnd() * 3);
      const block = parts.splice(at, len);
      const to = Math.floor(rnd() * (parts.length + 1));
      parts.splice(to, 0, ...block);
    }
  }
  let out = parts.join('\n');
  if (parts.length > 0 && rnd() < 0.8) out += '\n';
  return out;
}

const FUZZ = 4000;
let fuzzOk = 0;
for (let i = 0; i < FUZZ; i++) {
  const lines = Math.floor(rnd() * 40);
  const old = randomText(lines);
  const neu = rnd() < 0.5 ? randomText(Math.floor(rnd() * 40)) : mutate(old);
  if (check({ old, new: neu }, `fuzz#${i}`)) fuzzOk++;
}
console.log(`fuzz: ${fuzzOk}/${FUZZ} exact matches`);

// --- 3. Hand-picked edges. ---
const edges = [
  { old: '', new: '' },
  { old: '', new: 'a\n' },
  { old: 'a\n', new: '' },
  { old: '\n', new: '' },
  { old: '', new: '\n' },
  { old: '\n', new: '\n' },
  { old: 'a', new: 'a' },
  { old: 'a', new: 'a\n' },
  { old: 'a\n', new: 'a' },
  { old: 'a\r\nb\r\n', new: 'a\nb\n' },
  { old: 'a\r\nb\r\n', new: 'a\r\nb\r\n' },
  { old: 'x\n'.repeat(50), new: 'x\n'.repeat(49) + 'y\n' },
  { old: 'x\n'.repeat(50), new: 'y\n' + 'x\n'.repeat(49) },
  { old: 'a\nb\nc\nd\ne\nf\ng\n', new: 'a\nb\nX\nd\ne\nY\ng\n' },
  { old: 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\n', new: 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\n' },
  { old: 'a\n'.repeat(200), new: 'a\n'.repeat(199) },
  { old: 'ab\ncd\n', new: 'ab\ncd' },
  { old: 'ab\ncd', new: 'ab\ncd\n' },
];
let edgeOk = 0;
for (let i = 0; i < edges.length; i++) if (check(edges[i], `edge#${i}`)) edgeOk++;
console.log(`edges: ${edgeOk}/${edges.length} exact matches`);

if (failures > 0) {
  console.log(`FAIL: ${failures} mismatch(es)`);
  process.exit(1);
}
console.log('ALL EXACT');
