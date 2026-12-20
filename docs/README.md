# Cartwheel Engine documentation

Start with the workflow you need. The [changelog](../CHANGELOG.md) lists
features and fixes by version. If a game pins an SDK, read these guides
at the corresponding git tag for the closest match to its API.

| Task | Guide | Working example |
|---|---|---|
| Port a Three.js game | [three.js to three.c](guides/threejs-to-native.md) | [Empty 3D](../editor/templates/empty_3d/src/main.c) |
| Build from source | [Getting started](guides/getting-started.md) | [Hello](../samples/hello/main.c) |
| Reproduce a missed input | [Playtesting and replay](guides/playtesting.md) | [Platformer3D](../games/platformer3d/main.c) |
| Inspect a running game | [Debug channel](guides/debug-channel.md) | [Input and decision checks](../tests/diagnostics.mjs) |
| Verify a seeded recording | [Testing](guides/testing.md) | [Arena Game](../tests/arena-replay.mjs) |
| Simulate a river | [Water](guides/water.md) | [River Canyon](../samples/river_canyon/README.md) |
| Check rollback | [Networking](guides/networking.md) | [Network tests](../tests/net.mjs) |
| Build a game with prebuilt libraries | [SDKs](sdk.md) | [Shipping](shipping.md) |

## Browse offline

From the repository root, run `node tools/gen-docs.mjs` and open
`build/docs/index.html`. The generated site resolves guide links, includes
code from the samples and provides searchable C API and node references.
The Markdown sources use directives such as `@include` that GitHub displays
as plain text.

## Update the reference

Edit public comments in the headers and node definitions in the source.
Run `node tools/gen-api.mjs` to refresh the generated reference files.
With a configured `build/native`, the command updates `gen_nodes` first
so the node reference includes the latest property registrations.
Before committing, run `node tools/gen-api.mjs --check` and
`node tools/gen-docs.mjs --check`. See [Writing the docs](AUTHORING.md)
for link syntax, tutorial checks and the site navigation.
