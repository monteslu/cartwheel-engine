# Traversing unique geometry

The native geometry_stream sample requested 960 × 540 and rendered at 1920 × 1080. These runs used an
AMD Radeon RX 7600M XT on Linux, with the same relief on GL and WebGPU.
Each source section has one million triangles and its own positions and
normals. Only the index pattern is shared. A region has one placement.

| Source | Partition | Generate and pack (s) | Root bytes | Coarse triangles | Total bytes |
| --- | --- | ---: | ---: | ---: | ---: |
| 100M | median | 71.2 | 145,012,196 | 4,787,962 | 2,680,618,100 |
| 100M | boundary | 80.5 | 97,862,420 | 3,218,130 | 2,576,905,123 |
| 200M | median | 141.6 | 290,017,292 | 9,575,534 | 5,361,229,097 |
| 200M | boundary | 161.7 | 195,722,852 | 6,436,154 | 5,153,808,257 |

On the 200M figure eight, boundary cuts reduced the always-loaded root
by 32.5% and the entire pack by 3.9%. These file sizes depend on mesh
topology. Moving a cut can change coarse geometry and which pages refine.
The 100M run uses a horizontal sweep.

| Source | Partition | Backend | Peak submitted triangles | Peak detail bytes | Wall p95 (ms) | Wall p99 (ms) |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 100M | median | GL | 213,636 | 4,143,318 | 2.27 | 2.56 |
| 100M | median | WebGPU | 213,636 | 4,143,318 | 1.67 | 2.51 |
| 100M | boundary | GL | 219,751 | 4,182,480 | 2.18 | 2.54 |
| 100M | boundary | WebGPU | 219,751 | 4,182,480 | 1.93 | 2.13 |
| 200M | median | GL | 154,430 | 3,193,246 | 4.28 | 5.41 |
| 200M | median | WebGPU | 154,430 | 3,193,246 | 3.97 | 5.18 |
| 200M | boundary | GL | 159,895 | 3,169,744 | 4.58 | 5.59 |
| 200M | boundary | WebGPU | 159,895 | 3,169,744 | 3.76 | 4.99 |

Each JSON file includes a coarse-only control and the 4 MiB detail run
shown above. The detail limit covers installed and pending page payloads.
The root is separate. Decoded buffers, scene bookkeeping and driver allocations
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
node tests/geometry-unique.mjs --boundary
node tests/geometry-unique.mjs --200m --boundary
node benchmarks/geometry/check.mjs out/gate
```

Omit the directory to check the published summaries. The checker verifies
the pack dimensions, budgets, page activity, culling bounds and timing
order. It does not rerun the renderer. The stress runs disable the
per-mesh reference count to keep it out of timings. Run the independent
count comparisons with the smaller motion and scene fixtures.

```sh
node tests/gate.mjs geometry-scene geometry-motion geometry-boundary --hosts native --gpu both
```
