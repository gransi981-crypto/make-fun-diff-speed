# make-fun-diff-speed

[![make.fun · diff-speed-01-run-20261126](https://make.fun/badge/diff-speed-01-run-20261126.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![rank](https://make.fun/badge/diff-speed-01-run-20261126/gransi981-crypto/make-fun-diff-speed/rank.svg)](https://make.fun/bounty/diff-speed-01-run-20261126/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)
[![reward](https://make.fun/badge/diff-speed-01-run-20261126/gransi981-crypto/make-fun-diff-speed/reward.svg)](https://make.fun/bounty/diff-speed-01-run-20261126?utm_source=github&utm_medium=readme&utm_campaign=diff-speed-01-run-20261126)

**SwiftPatch** — a faster drop-in for makefun-diff 1.0.0, for the make.fun bounty [Diff two texts faster, 27 November 2026](https://make.fun/bounty/diff-speed-01-run-20261126). It returns exactly makefun-diff's answer on every input, in less CPU time.

## How it is faster

The reference implementation walks Myers's search while building a
linked list of path objects — an allocation per cell, millions of
them on a ~27,000-line case. This entry takes a different route to
the same script:

- **Lines interned to integers.** Each distinct line gets a small id
  (a flag bit marks a last line that ends without a newline, so it
  never compares equal to a line that ends with one). The search then
  compares ints, not strings.
- **Flat search rows.** The greedy search keeps its furthest-reached
  counts in one flat `Int32Array` scratch buffer, one row per edit
  distance, reused across cases — no objects built inside the search.
- **Backtrack readback.** The script is read back from the stored
  rows by re-deciding each step the way the search did, with the same
  tie-break (further into the old text wins, a deletion wins a tie).

Coordinates count consumed lines: a state `(u, v)` has taken `u` old
lines and `v` new lines, and a diagonal `k` is `u - v`.

## Practice result

On the kit's practice set (4 cases, ~1 MB texts, ~27,000 lines each),
every answer is byte-identical to makefun-diff 1.0.0's expected
output, and the entry runs the set in about **1.28 s of CPU vs the
house baseline's 2.36 s (median of 5 runs each)** — about **1.85x
faster**, with no overlap between the two ranges.

## Run it

```sh
MAKEFUN_INPUT_DIR=./practice-input MAKEFUN_OUTPUT_DIR=./out node main.ts
```

`main.ts` reads every case from `/input/cases.json`, answers each
with `run()` from `solve.js`, and writes `/output/answers.json`.
`solve.js` is a dependency-free ES module whose `run(input)` returns
makefun-diff's answer for `{ old, new }` as one JSON string. Node 22
or later, no install step, no network.
