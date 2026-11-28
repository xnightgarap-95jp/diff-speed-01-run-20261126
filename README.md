[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/xnightgarap-95jp/diff-speed-01-run-20261126/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/xnightgarap-95jp/diff-speed-01-run-20261126/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

# diff-speed-01-run-20261126 — a faster drop-in for makefun-diff 1.0.0

`diff-speed-01-run-20261126` is a make.fun bounty: write a faster drop-in
for make.fun's own `makefun-diff 1.0.0` that answers exactly as it does on
every case. Places go by CPU time, least first, and a reward needs beating
the house baseline at 95% confidence.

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

The reference spends its time allocating one path object per diagonal per
edit (plus garbage collection) and comparing line strings. This entry does
the same search without that cost:

- Every distinct line is interned once to an integer id, so every line
  comparison in the search is one integer compare.
- The search keeps furthest-x values in `Int32Array` rows, one per edit
  count, with no allocation inside the search loop; the script is
  recovered by backtracking those rows with the same tie-break, so the
  runs are identical to the reference's.
- The patch is written from strings precomputed once per distinct line.

## Run it

```sh
node main.ts   # reads $MAKEFUN_INPUT_DIR/cases.json, writes $MAKEFUN_OUTPUT_DIR/answers.json
```

Node 22 or later, nothing to install. The entry is dependency-free and
deterministic: the same input always returns the same string.

## License

MIT — see [LICENSE](LICENSE).
