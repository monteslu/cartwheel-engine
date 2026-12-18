// Pack a 4x4 depth cube below each column of SH. One viewport row per
// cube row, RGBA left to right. The projection cameras have a 90 degree
// field of view, so a linear depth is the major axis of a ray, in metres.
export const name = 'givis';
export function apply({ TSL, THREE, mat, props, sentinel }) {
  const { Fn, If, uniform, textureLoad, vec4, ivec2, int, floor, uv, min, max, abs } = TSL;
  const s = [sentinel(), sentinel(), sentinel(), sentinel()];
  const info = uniform(new THREE.Vector4(...s)).setName('giDepth');
  props['ext.giDepth'] = { kind: 'vec4', value: s };
  const faces = Array.from({length:6}, (_, k) => {
    const t = new THREE.DepthTexture(4, 4);
    t.name = 'ext.giD' + k;
    t.magFilter = t.minFilter = THREE.NearestFilter;
    return t;
  });
  mat.outputNode = Fn(() => {
    const row = min(floor(uv().y.oneMinus().mul(24)), 23).toVar();
    const face = floor(row.div(4)).toVar();
    const y = row.sub(face.mul(4));
    const pixel = v => int(floor(v.add(0.5).mul(info.x).div(4)));
    const out = vec4(0).toVar();
    faces.forEach((t,k) => {
      If(face.equal(k), () => {
        const raw = vec4(...[0,1,2,3].map(x => textureLoad(t, ivec2(pixel(TSL.float(x)), pixel(y))).x)).toVar();
        const d = abs(raw.sub(info.w));
        const near = info.y, far = info.z;
        out.assign(min(vec4(65504), near.mul(far).div(max(far.sub(d.mul(far.sub(near))), vec4(1e-7)))));
      });
    });
    return out;
  })();
}
