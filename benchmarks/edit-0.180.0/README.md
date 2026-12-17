# First tick after a gameplay edit

On December 17, 2026, we changed the pickup game's starting position 30
times and verified the first tick after each edit. Each engine received
one warmup. Paired runs used a fresh command and game process per edit,
alternating which engine went first. A separate Cartwheel Engine run
kept the command driver open and restarted the game.

| Run | First tick p50 | First tick p95 |
| --- | ---: | ---: |
| Cartwheel Engine, fresh driver | 71.14 ms | 82.23 ms |
| Godot, fresh driver | 76.36 ms | 97.60 ms |
| Cartwheel Engine, persistent driver | 32.52 ms | 34.48 ms |

The ratio of total first-tick time for Cartwheel Engine to Godot was
0.929 with a paired 95% bootstrap interval of 0.890–0.967. These are the
`paired-clean.json` and `session-clean.json` runs. The initial runs
overlapped SDK archive verification and are included as `paired.json`
and `session.json`. Their fresh-driver medians were 79.58 and 80.63 ms
respectively. The paired ratio was 0.933 (0.891–0.978).

Both runs used the published Cartwheel Engine v0.180.0 Linux x64 SDK,
TinyCC 0.9.27, Godot 4.4 stable, Node 24.16.0 and an AMD Ryzen AI 9 HX 370
on Linux. Timings start after the source write and end on the verified
first tick. The raw files separate shutdown time. These CPU-only results
cover one small edit in C and GDScript. They cannot predict rendering
speed, editor iteration or total agent task time.

## Reproduce

Use the source checkout at `24cffdeb914a6d525e071179cec40adceb8295ad`,
put TinyCC on PATH, and set GODOT_BIN to the Godot executable. Set SDK
to the extracted [Linux x64 SDK](https://github.com/monteslu/cartwheel-engine/releases/tag/v0.180.0).
Run from the engine root with fresh output directories.

```sh
node tools/agent-edit.mjs out/fresh 30 --dev --tcc --sdk "$SDK"
node tools/agent-edit.mjs out/persistent 30 --session --tcc --sdk "$SDK"
```

Run `node benchmarks/edit-0.180.0/check.mjs` from the checkout containing
these reports to reconstruct source hashes, check launch order and
observed states, and recompute percentiles and paired intervals.
