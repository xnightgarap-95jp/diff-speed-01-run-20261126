// diff-speed-01-run-20261126: a faster drop-in for makefun-diff 1.0.0.
//
// The entry answers exactly as makefun-diff 1.0.0 does, by the rule in its
// header: lines are cut after every "\n" (a last line without one is a line
// too); the common prefix is kept, then the common suffix of what is left;
// between them Myers's greedy search runs from the first lines, keeping on
// each diagonal the path reaching furthest into the old text, taking the
// deletion when a deletion and an insertion reach the same point, never
// moving past either text's end, pruning no edge diagonal, and following
// every run of equal lines as far as it goes; the first path to reach both
// ends is the script. The patch then lists hunks with 3 kept lines of
// context, deletions before insertions in each change run, and runs at most
// 6 kept lines apart sharing a hunk.
//
// Speed comes from doing the same search without the reference's cost:
//  - every distinct line is interned once to an integer id (one shared Map),
//    so every line comparison in the search is one integer compare;
//  - the search keeps furthest-x values in Int32Array rows, one per edit
//    count, instead of allocating a path object per step as the reference
//    does (its cost is one object per diagonal per edit, plus GC);
//  - the script is recovered by backtracking those rows with the same
//    tie-break, so the runs are identical to the reference's;
//  - the patch is written from strings precomputed once per distinct line.
//
// Nothing here reads the network, the environment, or any file. The module
// is dependency-free and deterministic: the same input always returns the
// same string.

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/**
 * Interns the distinct line bodies of both texts to small integer ids.
 * A line's id is (bodyId << 1) | bare, where bare is 1 only for a final
 * line without its "\n": two lines are equal exactly when their ids are.
 */
class Interner {
  constructor() {
    this.byBody = new Map();
    this.bodies = [];
  }
  bodyId(body) {
    let id = this.byBody.get(body);
    if (id === undefined) {
      id = this.bodies.length;
      this.byBody.set(body, id);
      this.bodies.push(body);
    }
    return id;
  }
  /**
   * A text's lines as composite ids, in order. `parts` is text.split('\n'):
   * every part but the last is a line with its "\n"; the last part is a
   * line too when it is not empty, and it has no "\n".
   */
  lines(text) {
    const parts = text.split('\n');
    const last = parts.length - 1;
    const count = last + (parts[last] !== '' ? 1 : 0);
    const ids = new Int32Array(count);
    for (let i = 0; i < last; i++) ids[i] = this.bodyId(parts[i]) << 1;
    if (parts[last] !== '') ids[last] = (this.bodyId(parts[last]) << 1) | 1;
    return ids;
  }
}

/**
 * The edit-script runs of the middle slices a[0..n) into b[0..m), as the
 * reference's greedy search finds them: [{ kind, count }], in order.
 * Returns [] when both slices are empty.
 */
function middleRuns(a, b, n, m) {
  if (n === 0 && m === 0) return [];
  // rows[d] holds, per diagonal k at index k + d, the furthest old-lines
  // consumed plus one (x + 1); 0 marks a dead diagonal. Storing x + 1
  // means a fresh row is already all-dead, with no fill pass over it.
  const rows = [];
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) { x++; y++; }
  const row0 = new Int32Array(1);
  row0[0] = x + 1;
  rows.push(row0);
  let D = 0;
  let kFinal = 0;
  if (x < n || y < m) {
    outer: for (let d = 1; d <= n + m; d++) {
      const row = new Int32Array(2 * d + 1);
      const prev = rows[d - 1];
      const plen = prev.length;
      // One read per diagonal: the insertion candidate prev[idx] of this k
      // is the deletion candidate prev[idx] of k + 2, so carry it over.
      // Deletion is valid while the d-1 path still has an old line to
      // delete, insertion while it still has a new line to insert; the
      // deletion wins when both reach the same point. Stored values hold
      // x + 1, so the reference's tests below are shifted by one: deletion
      // is valid while v <= n, insertion while v - k - 2 < m, and the
      // tie-break compares v - 1 with v - 2.
      let vCarry = 0;
      for (let k = -d, idx = 0; k <= d; k += 2, idx += 2) {
        const vIns = idx < plen ? prev[idx] : 0;
        const vDel = vCarry;
        vCarry = vIns;
        const delOk = vDel !== 0 && vDel <= n;
        const insOk = vIns !== 0 && vIns - k - 2 < m;
        if (!delOk && !insOk) continue;
        const byDel = delOk ? vDel - 1 : -2;
        const byIns = insOk ? vIns - 2 : -2;
        let xx = byDel >= byIns ? vDel : vIns - 1;
        let yy = xx - k;
        while (xx < n && yy < m && a[xx] === b[yy]) { xx++; yy++; }
        row[idx] = xx + 1;
        if (xx >= n && yy >= m) { D = d; kFinal = k; rows.push(row); break outer; }
      }
      rows.push(row);
    }
  }
  // Backtrack from (D, kFinal) with the same choices the search made.
  const rev = [];
  let k = kFinal;
  x = rows[D][k + D] - 1;
  y = x - k;
  for (let d = D; d >= 1; d--) {
    const prev = rows[d - 1];
    const plen = prev.length;
    let byDel = -2;
    let byIns = -2;
    let vDel = 0;
    let vIns = 0;
    const iDel = k + d - 2;
    if (iDel >= 0) {
      const v = prev[iDel];
      if (v !== 0 && v <= n) { byDel = v - 1; vDel = v; }
    }
    const iIns = k + d;
    if (iIns < plen) {
      const v = prev[iIns];
      if (v !== 0 && v - k - 2 < m) { byIns = v - 2; vIns = v; }
    }
    let xPrev;
    let yPrev;
    let xStep;
    let del;
    if (byDel >= byIns) {
      del = true;
      xPrev = vDel - 1;
      yPrev = xPrev - (k - 1);
      xStep = xPrev + 1;
    } else {
      del = false;
      xPrev = vIns - 1;
      yPrev = xPrev - (k + 1);
      xStep = xPrev;
    }
    const snake = x - xStep;
    if (snake > 0) rev.push({ kind: KEEP, count: snake });
    rev.push({ kind: del ? DELETE : INSERT, count: 1 });
    x = xPrev;
    y = yPrev;
    k = del ? k - 1 : k + 1;
  }
  if (x > 0) rev.push({ kind: KEEP, count: x });
  rev.reverse();
  const runs = [];
  for (const r of rev) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** makefun-diff 1.0.0's answer for one case's input { old, new }. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const interner = new Interner();
  const a = interner.lines(input.old);
  const b = interner.lines(input.new);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...middleRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix), n - suffix - prefix, m - suffix - prefix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // One rendered form per distinct line body, per op: a line with its "\n"
  // is op + body + "\n"; a bare final line is op + body + "\n%\n" instead.
  const bodies = interner.bodies;
  const kept = new Array(bodies.length);
  const deld = new Array(bodies.length);
  const insd = new Array(bodies.length);
  for (let i = 0; i < bodies.length; i++) {
    kept[i] = `=${bodies[i]}\n`;
    deld[i] = `-${bodies[i]}\n`;
    insd[i] = `+${bodies[i]}\n`;
  }
  const bare = (op, id) => `${op}${bodies[id >> 1]}\n%\n`;
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) {
        const id = a[at];
        out.push((id & 1) === 0 ? kept[id >> 1] : bare('=', id));
      }
      for (let i = 0; i < c.dels; i++) {
        const id = a[c.o + i];
        out.push((id & 1) === 0 ? deld[id >> 1] : bare('-', id));
      }
      for (let i = 0; i < c.ins; i++) {
        const id = b[c.p + i];
        out.push((id & 1) === 0 ? insd[id >> 1] : bare('+', id));
      }
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) {
      const id = a[at];
      out.push((id & 1) === 0 ? kept[id >> 1] : bare('=', id));
    }
  }
  return out.join('');
}
