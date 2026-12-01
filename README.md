[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/akuraposo/rubiks-cube-solver-v2b/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/akuraposo/rubiks-cube-solver-v2b/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

# Rubik's Cube solver — two-phase, deeper phase 2

A solver for the make.fun bounty [Build the best Rubik's Cube solver](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129): one program, `main.ts` (Node 22, standard library only), that answers a set of ten scrambled 3×3×3 cubes in one run, as short as it can in the half-turn metric.

## Approach

Herbert Kociemba's two-phase algorithm, with the second phase pushed further than the
usual first-solution search:

- **Phase 1** — iterative deepening into the subgroup `H = <U, D, R2, F2, L2, B2>`,
  pruned by slice×twist and slice×flip tables.
- **Phase 2** — inside `H`, IDA* pruned by two tables: slice-order×corner-permutation×
  parity and slice-order×edge-permutation×parity, with candidates tried best-first
  (ordered by their pruning value). Every phase-1 solution found is tried in phase 2,
  and the shortest total is kept.
- **Three orientations** — the cube is also solved with the F/B axis and the R/L axis
  as phase 1's axis (whole-cube rotation plus colour relabelling, so the solved cube
  stays solved), and the best of the three is kept.
- **Deterministic by construction** — the search is bounded by a fixed number of
  nodes, never by the clock, so two runs on one set are byte-identical.

All tables are built at startup from the cube geometry; nothing is read from the
network or from outside the repository at run time.

## Local results (grade-local on the kit's practice set)

| run | score | avg moves | wall (1 CPU) |
| --- | --- | --- | --- |
| this entry | 711,750 | 18.6 | ~34 s |
| house baseline (two-phase 1.0.0) | 564,967 | — | — |

Two further self-generated sets (same generator, fresh seeds) score 739,645 and
787,300 at the same budget, so the result is not tuned to the practice cubes.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `/input/<id>/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`) for every instance.

## Licence

MIT — see [LICENSE](LICENSE).
