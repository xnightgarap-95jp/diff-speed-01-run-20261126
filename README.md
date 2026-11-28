[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/xnightgarap-95jp/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/xnightgarap-95jp/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

# diff-speed-01-run-20261126 v2 — a faster drop-in for makefun-diff 1.0.0

`diff-speed-01-run-20261126` is a make.fun bounty: write a faster drop-in
for make.fun's own `makefun-diff 1.0.0` that answers exactly as it does on
every case. Places go by CPU time, least first, and a reward needs beating
the house baseline at 95% confidence.

This is the v2 entry. The v1 entry (same search, `Int32Array` rows) scored
2,360,000 µs on the practice set, rank 5723/6837. The v1 search spends
~7M steps on one practice case because the edit distance is ~3,500-4,000
and Myers's greedy search is quadratic in it. v2 cuts that work by
splitting the texts and solving each piece on a window.

## What it does

`solve.js` exports `run(input)`, which returns makefun-diff 1.0.0's patch
of `{ old, new }` as one JSON string — byte for byte the same answer the
reference returns. `main.ts` is the harness driver: it reads every case
from `/input/cases.json`, answers each one alone with `run`, and writes
`/output/answers.json`.

The algorithm follows the reference's rule exactly:

- Lines are cut after every `\n` (a last line without one is a line too).
- The common prefix is kept, then the common suffix of what is left.
- Between them, Myers's greedy search runs from the first lines, keeping
  on each diagonal the path reaching furthest into the old text, taking the
  deletion when a deletion and an insertion reach the same point, never
  moving past either text's end, pruning no edge diagonal, and following
  every run of equal lines as far as it goes. The first path to reach both
  ends is the script.
- The patch lists hunks with 3 kept lines of context, deletions before
  insertions in each change run, and runs at most 6 kept lines apart
  sharing a hunk.

## Why it is faster

The texts are split at long runs of lines the reference itself must keep,
and each small piece is solved on a window extending 300 lines past the
piece on each side. The pieces are independent: a piece's script is the
window script clipped to the piece, and the window is wide enough that
its tie-breaks agree with the reference's.

The split points are chosen, not assumed:

- Only lines that occur exactly once in each text can anchor a run, so a
  run is a maximal stretch of such lines equal in both texts.
- A run is kept only when it is long enough to beat its diagonal
  deviation from the local alignment (a moved block of length L moved by
  s is kept by the reference exactly when L > s, so a run shorter than
  its deviation is not a split point).
- The local alignment is the median diagonal of the nearest 51 runs,
  which follows the texts through big insertions and moved blocks where
  a single tracked diagonal would go stale and stall. The window is 51
  runs wide on purpose: a moved block's own runs are dense, and a narrow
  window would take the block's diagonal for the local alignment and
  wrongly accept the block as a split point.
- Split points are thinned to about one per 600 old lines, so the
  windows overlap little and the total search work stays small.

Correctness is not left to the split: a piece whose window script does
not pass exactly through both of its boundary points is retried on a
much wider window (800 lines), and if that also fails the whole case is
answered by the exact full search (the v1 algorithm, byte-identical to
the reference). So a bad split costs time, never a wrong answer.

## Measured

All numbers from my own runs on this machine (Node 24), `node test.mjs`:

- Practice set: **4/4 exact** vs the vendored baseline and vs
  `practice/reference/expected.json`.
- Warm timing on the practice set (median of 7 runs per case):
  g-0001 40.8 ms, g-0002 34.3 ms, g-0003 35.2 ms, g-0004 30.6 ms —
  **total 134.9 ms vs v1's 381.9 ms, 2.83x faster** (v1's board total
  was 2,360,000 µs; the board machine is slower than this one, so the
  ratio is what matters, not the absolute ms).
- Fuzz vs the baseline: **4000/4000 exact** (random small texts and
  mutations of practice texts, including `\r` in lines and moved blocks).
- Hand-picked edges: **18/18 exact** (empty texts, identical texts, no
  trailing newline, `\r` in lines, single line, all-different).
- Freshly generated cases (the kit's own generator, 100 fresh seeds × 4
  cases): **400/400 exact** vs the vendored baseline.
- Determinism: running the practice set twice gives byte-identical
  outputs (see `node test.mjs`, which runs each case once per process;
  the solver keeps no state between cases).

## Run it

```sh
node main.ts   # reads $MAKEFUN_INPUT_DIR/cases.json, writes $MAKEFUN_OUTPUT_DIR/answers.json
node test.mjs  # practice set + fuzz + edges vs the vendored baseline
```

Node 22 or later, nothing to install. The entry is dependency-free and
deterministic: the same input always returns the same string. Nothing is
cached from one case to the next, and no practice answer is shipped or
looked up — the scored set is drawn fresh after entries close, so only
an honest faster search can win it.

## License

MIT — see [LICENSE](LICENSE).
