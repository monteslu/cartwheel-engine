// Fast feedback uses the same controls, native host filters and watchdog as the full run.
const areas = [
  [/shading|extensions\//, ['shading-names-list']],
  [/^(src|include)\/.*(physics|box[23]d|jobs)|^patches\/box/, ['physics-determinism', 'physics2d-joints']],
  [/render2d|r2d_|font|text\./, ['r2d-text', 'r2d-camera']],
  [/render|shader|gpu|lighting|terrain|water|visibility|\/gi\//, ['lighting-index']],
  [/\/fog/, ['fog-height']],
  [/\/fx/, ['fx-particles2d']],
  [/\/ui|\/shell/, ['ui-gallery', 'shell-start-enter']],
  [/input/, ['input-keys']],
  [/audio/, ['audio-mix']],
  [/net|relay/, ['net-arena']],
  [/editor/, ['editor']],
];

export function quickGates(paths, gates, gl, webgpu, times) {
  const available = new Set([...gl, ...webgpu]);
  const selected = new Set([...available].filter(name => name.startsWith('unit-')));
  for (const name of ['hello-still', 'r2d-sprites', 'ui-hud', 'physics-determinism']) {
    if (!available.has(name)) throw Error('Missing smoke test ' + name);
    selected.add(name);
  }
  // Prefer changed sample programs, then subsystem checks. Never guess the
  // cost of an unmeasured gate. New, expensive and performance gates run in full CI.
  const code = paths.filter(p => !p.startsWith('docs/') && !p.endsWith('.md'));
  const apps = new Set(code.map(p => /^samples\/([^/]+)\//.exec(p)?.[1]).filter(Boolean));
  const candidates = new Set(gates.filter(g => apps.has(g.app)).map(g => g.name));
  for (const [pattern, names] of areas) {
    if (code.some(p => pattern.test(p))) for (const name of names) candidates.add(name);
  }
  let remaining = 60;
  for (const name of candidates) {
    if (!available.has(name) || selected.has(name) || name === 'physics-scaling' || name.includes('perf')) continue;
    const cost = (gl.includes(name) ? Math.max(1, times.gl[name]) : 0)
      + (webgpu.includes(name) ? Math.max(1, times.webgpu[name]) : 0);
    if (cost <= remaining) {
      selected.add(name);
      remaining -= cost;
    }
  }
  return selected;
}
