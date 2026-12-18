// cw_pad_button bits (native) and wasmcart WC_BTN bits (cart hosts)
const CW_BITS = { south: 0, east: 1, west: 2, north: 3, back: 4, guide: 5, start: 6, l3: 7, r3: 8, l: 9, r: 10, up: 11, down: 12, left: 13, right: 14 };
const WC_BITS = { south: 0, east: 1, west: 2, north: 3, l: 4, r: 5, start: 6, back: 7, up: 8, down: 9, left: 10, right: 11, l3: 12, r3: 13, guide: 14 };
const mask = (names, bits) => (names || []).reduce((m, n) => {
  if (!(n in bits)) throw new Error(`unknown button ${n}`);
  return m | (1 << bits[n]);
}, 0);
const AX = ['lx', 'ly', 'rx', 'ry', 'lt', 'rt'];
const secondaryAxes=AX.slice(0,2);
export const nativeAxisNames=secondary=>secondary?secondaryAxes:AX;


// SDL scancodes (USB HID usage ids), the codes wasmcart's keyboard ABI uses
const KEYS = { return: 40, enter: 40, escape: 41, backspace: 42, tab: 43, space: 44, minus: 45, equals: 46,
  comma: 54, period: 55, slash: 56, right: 79, left: 80, down: 81, up: 82, lctrl: 224, lshift: 225, lalt: 226,
  rctrl: 228, rshift: 229, ralt: 230 };
for (let i = 0; i < 26; i++) KEYS[String.fromCharCode(97 + i)] = 4 + i;
for (let i = 1; i <= 9; i++) KEYS[String(i)] = 29 + i;
KEYS['0'] = 39;
for (let i = 1; i <= 12; i++) KEYS['f' + i] = 57 + i;
const MOUSE_BITS = { left: 0, right: 1, middle: 2 };
const scancodes = (keys) => (keys || []).map((k) => {
  const c = typeof k === 'number' ? k : KEYS[k];
  if (!(c >= 0 && c < 256)) throw new Error(`unknown key ${k} (names: ${Object.keys(KEYS).join(' ')}, or a scancode < 256)`);
  return c;
});
const mouseMask = (m) => (m && m.buttons ? mask(m.buttons, MOUSE_BITS) : 0);
const wheelOf = (w) => (w == null ? null : typeof w === 'number' ? { x: 0, y: w } : { x: w.x || 0, y: w.y || 0 });
export function validateInput(script) {
  if (!Array.isArray(script)) throw Error('Expected an array of frame inputs');
  for (const s of script) {
    if (!Number.isSafeInteger(s.frame) || s.frame < 1) throw Error('input frames start at 1');
    scancodes(s.keys);
    for (const t of s.touches || []) if (!(t.id >= 1 && t.id <= 9)) throw Error('touch ids are 1..9 (pointer slot 0 is the mouse)');
    for (const p of [s.mouse, ...(s.touches || [])].filter(Boolean))
      if (!Number.isInteger(p.x) || !Number.isInteger(p.y)) throw Error('pointer x/y are integer logical pixels');
  }
  return script;
}

export { mask, WC_BITS, scancodes, mouseMask, wheelOf };

export function nativeInput(script) {
  // the platform applies an entry at the START of that engine frame (index frame-1)
  const line = (s) => {
    const parts = [s.frame - 1, mask(s.buttons, CW_BITS), ...AX.map((a) => (s.axes || {})[a] || 0)];
    const keys = scancodes(s.keys);
    if (keys.length) parts.push('k=' + keys.join(','));
    if (s.mouse) parts.push(`m=${s.mouse.x},${s.mouse.y},${mouseMask(s.mouse)}`);
    const w = wheelOf(s.wheel);
    if (w) parts.push(`w=${w.x},${w.y}`);
    for (const t of s.touches || []) parts.push(`t${t.id}=${t.x},${t.y}`);
    if (s.text) parts.push('x=' + Buffer.from(s.text, 'utf8').toString('hex'));
    for (const [k, f] of [['pad2', 'p'], ['pad3', 'p2'], ['pad4', 'p3']])
      if (s[k]) parts.push(`${f}=${mask(s[k].buttons, CW_BITS)},${secondaryAxes.map(a=>s[k].axes?.[a]||0).join(',')}`);
    return parts.join(' ');
  };
  return script.map(line).join('\n') + '\n';
}
