# Nonogram Solver

An original nonogram (paint-by-numbers) solver written for the make.fun
**Nonogram Solver Challenge** (`nonogram-solver-01-run-20261202`, $150 pool).

## What it does

`main.ts` (Node 22, no dependencies) reads every instance of a set from
`/input/<id>/puzzle.txt` and writes its answer to
`/output/<id>/solution.txt`, one line per row, `#` for a filled cell and `.`
for an empty one. It answers all 10 instances of a set in a single run.

## How it works

Three stages, in order of strength:

1. **Exact line solving (dynamic programming).** For each row and column, the
   solver computes the cells that are the same in *every* placement consistent
   with the clue and the cells already known, using prefix/suffix feasibility
   tables. Those forced cells are propagated to a fixed point over the whole
   grid with a worklist, so only the lines a change touches are re-solved.
2. **Probing.** After propagation stalls, every still-unknown cell is tried
   both ways (with propagation). A value that leads to a contradiction is
   ruled out and the other value is forced. Probing is worklist-driven:
   forcing a cell only re-queues the still-unknown cells in its row and
   column, which keeps it affordable.
3. **Depth-first search.** If cells are still unknown, the solver branches on
   one cell of the most-constrained unfinished line, propagating after each
   guess. A puzzle that probing leaves almost entirely unknown (more than
   85% of its cells) is recognised as beyond this search and answered with
   its propagated partial grid, so it cannot eat the budget meant for the
   other instances.

## Determinism and budgets

The solver never reads the wall clock, the environment (other than the
input/output directories the harness provides), or any randomness. All work
budgets are counted in work units — one DFS node, one trial propagation —
and are reset per instance, so two runs produce byte-identical output.
On the kit's practice set the whole set finishes in about 4 seconds on a
single CPU, well inside the 60-second wall budget.

## Results on the practice set

| Instance | Size | Result |
| --- | --- | --- |
| i001–i004 | 15–30 a side | solved |
| i005–i006 | 40–50 a side | solved |
| i007–i010 | 60–70 a side | not solved (answered with the propagated partial grid) |

Score on the practice set: **600,000 / 1,000,000** (6 of 10 instances).
The house baseline (`line-guess 1.0.0`) scores 200,000 on the same set.

## Running it locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=path/to/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Set `NONO_DEBUG=1` for a one-line-per-instance report (size, solved or not,
unknown cells, DFS nodes, probes, milliseconds) on stderr. `NONO_BUDGET=<n>`
overrides the per-instance DFS node budget (diagnostics only).

## Layout

- `main.ts` — the whole solver (single file, plain JavaScript).
- `LICENSE` — MIT (the kit starter's licence, byte-identical).

Everything the program runs is in this repository; it reads nothing outside
`/input`, `/output`, and its own directory, and it needs no network.
