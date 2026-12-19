# Traversing unique geometry

The native geometry_stream sample requests 960 × 540. These runs used an
AMD Radeon RX 7600M XT on Linux, with the same relief on GL and WebGPU.
Each source section has one million triangles and its own positions and
normals. Only the index pattern is shared. A region has one placement.

| Source | Route | Backend | Peak submitted triangles | Peak detail bytes | Wall p95 (ms) | Wall p99 (ms) |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 100 million | Horizontal | GL | 213,636 | 4,143,318 | 2.21 | 2.50 |
| 100 million | Horizontal | WebGPU | 213,636 | 4,143,318 | 1.73 | 1.94 |
| 200 million | Figure eight | GL | 154,430 | 3,193,246 | 4.37 | 5.37 |
| 200 million | Figure eight | WebGPU | 154,430 | 3,193,246 | 4.14 | 4.50 |

Each JSON file includes a coarse-only control and the 4 MiB detail run
shown above. The detail limit covers installed and pending page payloads.
The always-loaded root files occupy 145,012,196 and 290,017,292 bytes
respectively. Decoded buffers, scene bookkeeping and driver allocations
consume additional memory. The two camera routes have different velocities
and view histories, so these rows cannot isolate the cost of doubling
source size. Each timing is from one run. Wall intervals include waits
between frames. GPU execution time and initial loading are outside the
scope of this comparison.

## Reproduce

From a source checkout with native rendering dependencies installed,
allow 8 GiB of scratch disk space and several GiB of free memory.
The generated assets are temporary. Each run writes JSON to out/gate.

```sh
TARGETS=native scripts/build.sh geometry_stream
node tests/geometry-unique.mjs
node tests/geometry-unique.mjs --200m
node benchmarks/geometry/check.mjs out/gate
```

Omit the directory to check the published summaries. The checker verifies
the pack dimensions, budgets, page activity, culling bounds and timing
order. It does not rerun the renderer. The stress runs disable the
per-mesh reference count to keep it out of timings. Run the independent
count comparisons with the smaller motion and scene fixtures.

```sh
node tests/gate.mjs geometry-scene geometry-motion --hosts native --gpu both
```
