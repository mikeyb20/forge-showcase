# Assistant skill-accuracy eval (fix list 24)

How well a local model drives Forge's skills, measured the same way for every model, so the
LLM settings page can give each skill group the smallest model that does its job well.

## What it runs

- **Golden set:** [`server/tests/data/assistant_eval.jsonl`](../server/tests/data/assistant_eval.jsonl),
  89 requests, at least 8 per skill group (site has 9, starting from the 17 of the old
  `[assistant_live]` eval). Each line: `id`, `message`, the expected `group` and `skill`,
  optional `also_ok` (other skills that count as right) and `args` checks (`eq`, `contains`,
  `prefix`, `one_of`; strings without case). Dates assume Sunday 2026-11-22 11:30 Toronto.
- **Runner:** the hidden Catch2 test `[assistant_eval]` builds the real skill registry, sends
  each request through `AssistantService::dryRun` (the router call, then the group's own prompt
  and pick schema, exactly as a live request), and **never runs a skill**. Local routes get no
  free-text `answer` skill, as on the settings page.
- **Measures, per model and per group:** router accuracy (right group), skill accuracy (right
  skill, or an `also_ok` one), valid-args rate (passes the skill's schema), args-right rate
  (the `args` checks pass), p50/p95 time of both calls together, average prompt tokens of the
  router and the pick call, and transport errors. Every miss is listed in the JSON.

A normal test also runs every time: the golden set must name real
skills and args in the right groups, with at least 8 requests per group.

## Running it (on homebox, with forge-llm in router mode)

```bash
cd ~/forge-main/server/build && make -j$(nproc) forge-tests
cd ~/forge-main && scripts/assistant_eval.sh qwen3-4b-instruct-2507,qwen3.5-9b
```

Works if: it prints PASS/FAIL per request, then one table per model ending with an `ALL` row.
The JSON goes to `/tmp/assistant-eval.json` (`FORGE_EVAL_OUT` to change). The model names are
the router preset's (`scripts/llm.sh list`). `FORGE_EVAL_ROUTER=qwen3-4b-instruct-2507` makes
one model route for all, to measure the pick step on its own. Each model is loaded in turn
(one in memory), so the first request of each model waits for the load. Needs the test DB that
`./forge-tests` uses (the skill registry is built on it; nothing is written).

Live ratings sit beside these numbers on `/assistant/usage`, "By task group": requests,
failures, time and thumbs per group **and model**.

## MoE guard

`Fix 24: MoE guard` (runs with the normal suite) adds a skill to each group in turn and checks
that only that group's prompt grows, every other group's prompt stays the same size, and the
router prompt grows by exactly the new skill's name in its group's line. So adding skills never
grows every request (Michael, 2026-12-08: route like MoE, don't flood the model with tokens).

## Results

| Date | Where | Models | Router % | Skill % | Args right % | p50 ms | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-09 | Claude cloud, CPU | two tiny random-weight GGUFs | 9 | 1-12 | 0-1 | 242-428 | Harness check only: random models score at chance, as they should. |
| 2026-12-09 | homebox, RX 6700 XT (Vulkan) | qwen3-4b-instruct-2507 | 89 | 88 | 88 | 438 | p95 831 ms. Recommended default. |
| 2026-12-09 | homebox, RX 6700 XT | qwen3.5-9b (reasoning off) | 89 | 89 | 88 | 944 | Same accuracy, twice as slow. |
| 2026-12-09 | homebox, RX 6700 XT | qwen3-14b (reasoning off) | 88 | 88 | 88 | 983 | Same accuracy, twice as slow. |
| 2026-12-09 (after PR 140) | homebox, RX 6700 XT | qwen3-4b-instruct-2507 | 92 | 91 | 91 | 441 | New group descriptions; router prompt 396 → 478 tokens. |
| 2026-12-09 (after PR 140) | homebox, RX 6700 XT | qwen3.5-9b | 97 | 96 | 94 | 956 | 5 misses. |
| 2026-12-09 (after PR 140) | homebox, RX 6700 XT | qwen3-14b | 97 | 97 | 97 | 985 | 3 misses: best accuracy, 2.2x the 4B's time. |
| 2026-12-09 (after PR 141) | homebox, RX 6700 XT | gemma-4-12b-qat (reasoning off) | 96 | 96 | 94 | 2106 | 0 errors once thinking was off; accurate but 2x the 14B's time. |
| 2026-12-09 | homebox, RX 6700 XT | gemma-4-12b-qat | 47 | 45 | 45 | 5578 | 47 errors: not a fair score. The model loaded fine (12 s) and never crashed, but answers took ~8 s, timed-out requests piled up in its queue and every later one failed. Likely its thinking mode: `reasoning=off` added after this run. |

The three Qwens missed the same requests (navigation routed to the topic group, "status of
forge", "what's in my inbox", "where are the backups"), so the next change was the group
descriptions the router reads, not the model. Measured before that change.

GPU check the same day, `llm.sh bench`, qwen3.5-9b Q4_K_M: all layers on the GPU, pp512 985 t/s
and tg128 55.6 t/s. Bench with the card free: the first run, with the router still holding
qwen3-14b (11.6 GB of VRAM in use), spilled to system RAM and gave 174 and 6.1 t/s. Unload first
with `curl -X POST http://127.0.0.1:8091/models/unload -d '{"model":"NAME"}'`.

Real numbers come from homebox's graphics card; add a row per run.
