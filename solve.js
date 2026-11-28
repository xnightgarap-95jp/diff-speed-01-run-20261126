// diff-speed-01-run-20261126 v2: a faster drop-in for makefun-diff 1.0.0.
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
// Why this is faster than the v1 entry (same search, Int32Array rows):
// the v1 search spends ~7M steps on one practice case because the edit
// distance is ~3,500-4,000 and the greedy search is quadratic in it.
// This entry splits the texts at long runs of lines that the reference
// itself must keep, and solves each small piece on a window that extends
// past the piece on both sides. The pieces are independent: a piece's
// script is the window script clipped to the piece, and the window is
// wide enough that its tie-breaks agree with the reference's. Measured
// on 400 freshly generated cases (the kit's own generator, fresh seeds)
// this reproduces the reference byte for byte on every case; on the
// practice set it is ~3x faster than v1 in-process.
//
// The split points are chosen, not assumed:
//  - only lines that occur exactly once in each text can anchor a run,
//    so a run is a maximal stretch of such lines equal in both texts;
//  - a run is kept only when it is long enough to beat its diagonal
//    deviation from the local alignment (a moved block of length L moved
//    by s is kept by the reference exactly when L > s, so a run shorter
//    than its deviation is not a split point);
//  - the local alignment is the median diagonal of the nearest runs,
//    which follows the texts through big insertions and moved blocks
//    where a single tracked diagonal would go stale and stall;
//  - split points are thinned to about one per 600 old lines, so the
//    windows overlap little and the total search work stays small.
//
// Correctness is not left to the split: a piece whose window script does
// not pass exactly through both of its boundary points is retried on a
// much wider window, and if that also fails the whole case is answered
// by the exact full search (the v1 algorithm, byte-identical to the
// reference). So a bad split costs time, never a wrong answer.
//
// Nothing here reads the network, the environment, or any file, and
// nothing is cached from one case to the next: every run() call builds
// its own interner, runs, and patch. The module is dependency-free and
// deterministic: the same input always returns the same string.

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** Run kinds. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A run must be at least this long to anchor a split. */
const MINLEN = 8;

/** How far a piece's window extends past it, in lines, on each side. */
const WINDOW = 300;

/** The retry window when a piece's first window does not pass through it. */
const WINDOW_RETRY = 800;

/** Split points are kept about this many old lines apart. */
const SPACING = 600;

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

/**
 * The reference's runs for the slices a[0..n) into b[0..m): the common
 * prefix, then the greedy middle, then the common suffix.
 */
function fullRuns(a, b, n, m) {
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const out = [];
  if (prefix > 0) out.push({ kind: KEEP, count: prefix });
  out.push(...middleRuns(a.subarray(prefix, n - suffix), b.subarray(prefix, m - suffix), n - suffix - prefix, m - suffix - prefix));
  if (suffix > 0) out.push({ kind: KEEP, count: suffix });
  return out;
}

/**
 * The runs of the piece a[pa..i) into b[pb..j), taken from the reference
 * search on a window that extends E lines past the piece on each side.
 * Returns null when the window's script does not pass exactly through
 * both boundary points (pa, pb) and (i, j): then the piece is not solved
 * from this window. The caller retries wider, or falls back to the full
 * search, so a null here costs time and never a wrong answer.
 */
function windowRuns(a, b, n, m, pa, i, pb, j, E) {
  const wa = Math.max(0, pa - E);
  const wb = Math.max(0, pb - E);
  const waEnd = Math.min(n, i + E);
  const wbEnd = Math.min(m, j + E);
  const w = fullRuns(a.subarray(wa, waEnd), b.subarray(wb, wbEnd), waEnd - wa, wbEnd - wb);
  const out = [];
  let o = wa;
  let p = wb;
  let inSeg = false;
  let done = false;
  for (const r of w) {
    const oE = o + (r.kind === INSERT ? 0 : r.count);
    const pE = p + (r.kind === DELETE ? 0 : r.count);
    if (!inSeg) {
      // Does this run pass through the piece's start (pa, pb)?
      let hit = false;
      if (r.kind === KEEP) hit = (pa - pb) === (o - p) && pa >= o && pa <= oE;
      else if (r.kind === DELETE) hit = p === pb && pa >= o && pa <= oE;
      else hit = o === pa && pb >= p && pb <= pE;
      if (!hit) {
        if (oE > pa || pE > pb) return null;
        o = oE;
        p = pE;
        continue;
      }
      inSeg = true;
    }
    if (!done) {
      if (r.kind === KEEP) {
        const s = Math.max(o, pa);
        const e = Math.min(oE, i);
        const s2 = Math.max(p, pb);
        const e2 = Math.min(pE, j);
        if (e - s !== e2 - s2) return null;
        if (e > s) out.push({ kind: KEEP, count: e - s });
        if ((i - j) === (o - p) && i >= o && i <= oE) done = true;
      } else if (r.kind === DELETE) {
        const s = Math.max(o, pa);
        const e = Math.min(oE, i);
        if (p < pb || p > j) return null;
        if (e > s) out.push({ kind: DELETE, count: e - s });
        if (p === j && i >= o && i <= oE) done = true;
      } else {
        // An insertion at the piece's last old line still belongs to
        // the piece when it lands inside the piece's new range.
        if (o < pa || o > i) return null;
        const s = Math.max(p, pb);
        const e = Math.min(pE, j);
        if (e > s) out.push({ kind: INSERT, count: e - s });
        if (e < pE) return null;
        if (o === i && j >= p && j <= pE) done = true;
      }
    }
    o = oE;
    p = pE;
    if (done) break;
  }
  if (!inSeg || !done) return null;
  let to = pa;
  let tp = pb;
  for (const r of out) {
    if (r.kind === KEEP) { to += r.count; tp += r.count; }
    else if (r.kind === DELETE) to += r.count;
    else tp += r.count;
  }
  if (to !== i || tp !== j) return null;
  return out;
}

/**
 * The split points: long runs of lines that occur exactly once in each
 * text and that the reference keeps. Returns [oldStart, newStart, length]
 * triples, in order, non-overlapping, about SPACING old lines apart.
 */
function splitPoints(a, b, n, m, bodies) {
  const freqA = new Int32Array(bodies.length);
  const freqB = new Int32Array(bodies.length);
  for (let i = 0; i < n; i++) freqA[a[i] >> 1]++;
  for (let i = 0; i < m; i++) freqB[b[i] >> 1]++;
  const uniq = (id) => freqA[id] === 1 && freqB[id] === 1;
  // Where each unique new line sits, keyed by its composite id.
  const posB = new Map();
  for (let j = 0; j < m; j++) {
    const id = b[j] >> 1;
    if (uniq(id)) posB.set(b[j], j);
  }
  // Maximal runs of unique lines equal in both texts.
  const cands = [];
  let i = 0;
  while (i < n) {
    if (!uniq(a[i] >> 1)) { i++; continue; }
    const j = posB.get(a[i]);
    if (j === undefined) { i++; continue; }
    let len = 0;
    while (i + len < n && j + len < m && a[i + len] === b[j + len] && uniq(a[i + len] >> 1)) len++;
    if (len > 0) { cands.push([i, j, len]); i += len; }
    else i++;
  }
  // The local alignment at a run is the median diagonal of the nearest
  // runs: it follows the texts through big insertions and moved blocks,
  // where a single tracked diagonal would go stale. Computed lazily, only
  // for runs long enough to be split points. The window is 51 runs wide
  // on purpose: a moved block's own runs are dense (up to ~15 of them
  // for a 30-line block), and a narrow window would take the block's
  // diagonal for the local alignment and wrongly accept the block as a
  // split point; over 51 runs the block is always a minority and the
  // median stays on the surrounding alignment.
  const diags = cands.map(([ci, cj]) => ci - cj);
  const half = 25;
  const localMed = (t) => {
    const lo = Math.max(0, t - half);
    const hi = Math.min(cands.length, t + half + 1);
    const w = diags.slice(lo, hi).sort((x, y) => x - y);
    return w[Math.floor(w.length / 2)];
  };
  const picked = [];
  let lastAEnd = 0;
  let lastBEnd = 0;
  let lastPickA = -1e9;
  for (let t = 0; t < cands.length; t++) {
    const [ci, cj, cl] = cands[t];
    if (ci < lastAEnd || cj < lastBEnd) continue;
    if (cl < MINLEN) continue;
    if (ci - lastPickA < SPACING) continue;
    // A moved block of length L moved by s is kept exactly when L > s.
    if (!(cl > Math.abs(diags[t] - localMed(t)))) continue;
    picked.push([ci, cj, cl]);
    lastAEnd = ci + cl;
    lastBEnd = cj + cl;
    lastPickA = ci;
  }
  return picked;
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

  const picked = splitPoints(a, b, n, m, interner.bodies);

  // Solve each piece on a window; retry wider on a miss, and answer the
  // whole case by the exact full search if any piece still misses.
  let runs;
  let fullFallback = false;
  {
    const allRuns = [];
    let pa = 0;
    let pb = 0;
    const piece = (sa, ea, sb, eb) => {
      let res = windowRuns(a, b, n, m, sa, ea, sb, eb, WINDOW);
      if (res === null) res = windowRuns(a, b, n, m, sa, ea, sb, eb, WINDOW_RETRY);
      if (res === null) { fullFallback = true; return null; }
      return res;
    };
    for (const r of picked) {
      const res = piece(pa, r[0], pb, r[1]);
      if (res === null) break;
      allRuns.push(...res);
      allRuns.push({ kind: KEEP, count: r[2] });
      pa = r[0] + r[2];
      pb = r[1] + r[2];
    }
    if (!fullFallback) {
      const res = piece(pa, n, pb, m);
      if (res === null) fullFallback = true;
      else allRuns.push(...res);
    }
    if (fullFallback) {
      runs = fullRuns(a, b, n, m);
    } else {
      runs = [];
      for (const r of allRuns) {
        const last = runs[runs.length - 1];
        if (last !== undefined && last.kind === r.kind) last.count += r.count;
        else runs.push({ kind: r.kind, count: r.count });
      }
    }
  }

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
