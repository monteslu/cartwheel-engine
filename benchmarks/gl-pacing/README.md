# Native OpenGL frame pacing

We compared the same two scenes with and without a flush directly after
the frame fence. Both builds keep the two-frame queue limit. A swap on an
offscreen surface can leave commands buffered until the engine waits on an
older fence. Submitting each fence immediately lets the GPU work while the
game prepares another frame.

## Results

Worst p99 interval in milliseconds across three runs on each device.

| Device | River Canyon before | After | Open sea before | After |
| --- | ---: | ---: | ---: | ---: |
| Radeon 780M | 20.88 | 5.86 | 8.45 | 2.09 |
| Radeon RX 7600M XT | 10.54 | 3.65 | 4.77 | 1.50 |
| AMD Steam Machine | 16.64 | 3.86 | 8.60 | 1.70 |

River Canyon missed 16.7 ms on 116 frames on the 780M and two on the
Steam Machine before the change. No measured interval missed that budget
afterwards. The 24 pairs of PNG captures matched byte for byte. This
comparison isolates the GL change before the WebGPU timing update.

## Replay the measurements

From the repository root, run the checks below. They require no GPU.

```sh
node benchmarks/gl-pacing/check.mjs
./cw optimize benchmarks/gl-pacing/matrix.json --matrix --against prior277 --min-gain 10
```

The timing reports contain all 6,480 intervals, peak frame counters,
render-target and asset memory, display settings and binary digests.
The capture digests are stored separately in `captures.json`. The offline
test compares the recorded digests. The full image and gameplay state
checks need the original captures or a fresh run.

## Collect a fresh pair

Use Linux x64 with the same toolchain for both builds. Build the
`river_canyon` and `water_open_sea` targets under `build/prior277/native`
at revision `ebf715fc`, then under `build/flush277/native` with the fence
change. Use the same compiled binaries across devices. On each device
set `target` to `780m`, `rx7600mxt` or `steammachine`. Use an idle GPU.

```sh
dir=out/pacing-$target
mkdir -p "$dir"
node tools/perf-frame.mjs --apps river_canyon,water_open_sea --hosts native \
  --gpus gl --target "$target" --builds build/prior277,build/flush277 \
  --runs 3 --window 180 --end 300 --visual-dir "$dir/views" \
  --visual-at 120,210,300 --json "$dir/timings.json"
./cw optimize "$dir/timings.json" --target "$target" --against prior277 \
  --visual "$dir/views/visual.json" --limits benchmarks/gl-pacing/limits.json
```

These are offscreen, fixed-step runs without vsync. We interleaved
three repetitions per build, measuring frames 120 through 299.
The Radeon 780M ran High at 1600×900. The RX 7600M XT and Steam Machine
ran Ultra at 1920×1080. The two Radeons used fixed performance profiles
and the Steam Machine used automatic clocks. Frame intervals include
presentation waits. They do not measure input-to-display latency.
