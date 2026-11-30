# Rubix — a Rubik's Cube solver

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/TINYIUS/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/TINYIUS/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

An entry for make.fun's **"Build the best Rubik's Cube solver, 29 November
2026"** (`rubiks-cube-solver-01-run-20261129`). One program, `main.ts`
(Node 22, standard library only), reads every scrambled cube under
`/input/<id>/cube.txt` — a 54-letter facelet string in Kociemba's order,
faces U, R, F, D, L, B — and writes one solution per cube to
`/output/<id>/solution.txt`: moves separated by spaces, each a face letter
with nothing, `2`, or `'` (half-turn metric: each counts one move).

## How it solves

A two-phase solver in the style of Kociemba, written from scratch for this
entry. A cube is kept as cubies (corner/edge permutation and orientation).
Phase 1 drives the cube into the subgroup G1 (all corners and edges
oriented, the four middle-slice edges back in the slice) using every face
turn; phase 2 finishes it using only quarter turns of U and D and half turns
of the other faces. Both phases are depth-first searches guided by pruning
tables built at start-up by breadth-first search over small coordinates
(corner twist, edge flip, slice position, corner permutation, edge
permutation, slice permutation) — including paired tables (corner twist with
slice, edge flip with slice, corner permutation with slice permutation, edge
permutation with slice permutation), whose bounds are far tighter than any
single coordinate's. For every cube many phase-1 routes are collected, in
batches with rotated move orders and at several depths, and each is finished
in phase 2; the shortest total is kept. Every solution is replayed on the
scrambled cube before it is written, so nothing unsolved is ever answered.

Search is cut off by a fixed node budget, never by the clock, so two runs of
the program write the same bytes.

## Run it

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

In the grader it runs as `node /bot/main.ts`, reading `/input` and writing
`/output`, ten cubes in one run of at most 60 seconds.

## Results

Practice set (10 cubes, scored with the kit's own scorer):

| | Rubix | house baseline (two-phase 1.0.0) |
| --- | --- | --- |
| Score (of 1,000,000) | **608,649** | 564,967 |
| Mean moves | 20.9 | 21.9 |
| Solved | 10 / 10 | 10 / 10 |

24 further random scrambles (16–18 moves, plus 8, 12, 20 and 25): all
solved, 21.3 moves on average, worst 25, worst 953 ms a cube. A full
practice run takes about 4 seconds on this machine.

## Licence

MIT — see `LICENSE`.
