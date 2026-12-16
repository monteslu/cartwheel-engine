// Terrain shading for three.c's extension programs, written in three.js r187
// TSL (see terrain.mjs, terrainlow.mjs and terrainfar.mjs, the extensions
// themselves). Not an extension: the three import it.
//
// The mesh is a CDLOD patch: an InstancedMesh of one flat grid whose instance
// matrices place each selected quadtree node (src/terrain/terrain_render.c).
// The grid's vertices sit at y = 1 and the instance matrix's Y column carries
// the node's LOD level plus one, so after r187's instancing positionLocal is
// (world x, lod + 1, world z): everything the vertex stage needs, with no
// attribute of its own. (Plus one: a zero Y scale would make r187's instance
// normal transform divide by zero, and the NaN geometry normal would poison
// the roughness r187 derives from it.)
//
// Vertex stage: heights are the uint16 steps in an R32UI texture (r187's TSL
// types only 32-bit textures as integer ones), read with textureLoad at
// integer texel coordinates, so every fetch is exact and equal on GL and
// WebGPU. Morphing is vertical:
// a vertex on an odd row or column of its node moves toward the height of
// the coarser level's triangle under it (the midpoint of the two even
// neighbours along its row, column, or the quad diagonal Box3D's height
// field uses), so it never moves sideways and the fully morphed patch is
// exactly the next level's surface: no cracks between levels.
//
// Fragment stage: normals from a baked normal map; colour and roughness from
// Terrain3D's control map, a uint32 a sample in an R32UI texture (base and
// overlay layer ids, their blend, uv rotation and scale, hole), over two
// layer array textures (albedo + height, normal + roughness: Terrain3D's
// packing; repeat-wrapped and mipmapped by the hardware), with triplanar
// sampling on steep slopes. Past the far distance
// only a baked macro colour and the normal map are read.
//
// Names after "ext." are what the C fill hook sets (terrain_render.c).

// uvBlend (the fx programs only): control texels of different uv rotation or scale read and blended across the texel
// (blendUv below). Without it every point reads its nearest texel's rotation and scale, as the blend program does
// wherever the four texels agree, and the fragment program is half the size: the blend's reads of each layer at up
// to four rotations are code the GPU holds registers for even where it never runs. terrain_render.c draws the blend
// program only while a terrain with uv_blend has neighbouring texels that differ (near_ext).
export async function applyTerrain({ TSL, THREE, mat, props, sentinel }, mode, detail = false, uvBlend = false) {
  const {
    Fn, If, Loop, uniform, texture, textureLoad, sharedUniformGroup, positionLocal, positionWorld, cameraViewMatrix,
    vec2, vec3, vec4, float, ivec2, clamp, fract, floor, round, exp2, mix, max, min, abs, sqrt, length, normalize,
    smoothstep, dFdx, dFdy, dot, select, sin, cos, pow, property, uint, int, materialColor, materialRoughness, materialMetalness, sRGBTransferEOTF,
  } = TSL;

  // ── per-frame values: one shared group, uploaded when they change ──
  const frame = sharedUniformGroup('terrainFrame', 0, THREE.NodeUpdateType.RENDER);
  const v4 = (name) => {
    const s = [sentinel(), sentinel(), sentinel(), sentinel()];
    const u = uniform(new THREE.Vector4(...s)).setName(name);
    u.setGroup(frame);
    props['ext.' + name] = { kind: 'vec4', value: s };
    return u;
  };
  const cam = v4('terrainCam');       // xyz: camera position (world)
  const grid = v4('terrainGrid');     // origin x, origin z, 1 / spacing, spacing
  const hgt = v4('terrainHeight');    // base y, metres per height step, texels x - 1, texels z - 1
  const lodp = v4('terrainLod');      // range of LOD 0, log2(ratio), morph start (0..1), morph end factor
  const far = v4('terrainFar');       // far start, 1 / fade length, macro variation, quality (0 low, 1 medium, 2 high)

  // textures: what the C side binds by these names
  // the C side's textures must be made with these settings (r187 bakes filters and wrapping into the code)
  const uintTex = (name, rgba = false) => {
    const t = new THREE.DataTexture(new Uint32Array(rgba ? 16 : 4), 2, 2, rgba ? THREE.RGBAIntegerFormat : THREE.RedIntegerFormat, THREE.UnsignedIntType);
    t.name = 'ext.' + name;
    t.needsUpdate = true;
    return t;
  };
  const arrayTex = (name) => {
    const t = new THREE.DataArrayTexture(new Uint8Array(2 * 2 * 4 * 2).fill(128), 2, 2, 2);
    t.name = 'ext.' + name;
    t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.needsUpdate = true;
    return t;
  };
  const dataTex = (name, linear, srgb) => {
    const t = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255, 128, 128, 128, 255, 128, 128, 128, 255, 128, 128, 128, 255]), 2, 2);
    t.name = 'ext.' + name;
    if (linear) {
      t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
    } else {
      t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false;
    }
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };
  const heightMap = uintTex('terrainHeights');

  // ── vertex: CDLOD position ─────────────────────────────────────────
  const fetchH = (x, z) => {
    return float(textureLoad(heightMap, ivec2(clamp(x, 0, hgt.z), clamp(z, 0, hgt.w))).r);
  };
  mat.positionNode = Fn(() => {
    const p = positionLocal;
    const lod = p.y.sub(1).toVar();
    const step = exp2(lod).toVar();
    const tx = round(p.x.sub(grid.x).mul(grid.z)).toVar();
    const tz = round(p.z.sub(grid.y).mul(grid.z)).toVar();
    // 1 on an odd column / row of this level's grid, else 0
    const ox = fract(tx.div(step.mul(2))).mul(2).toVar();
    const oz = fract(tz.div(step.mul(2))).mul(2).toVar();
    const h0 = fetchH(tx, tz).toVar();
    const ha = fetchH(tx.sub(ox.mul(step)), tz.add(oz.mul(step)));
    const hb = fetchH(tx.add(ox.mul(step)), tz.sub(oz.mul(step)));
    const wx = grid.x.add(tx.mul(grid.w));
    const wz = grid.y.add(tz.mul(grid.w));
    const y0 = hgt.x.add(h0.mul(hgt.y));
    // morph by 3D distance: 0 inside morph start, 1 at the level's range
    const d = length(vec3(wx, y0, wz).sub(cam.xyz));
    const range = lodp.x.mul(exp2(lod.mul(lodp.y))).toVar();
    const prev = select(lod.greaterThan(0.5), range.mul(exp2(lodp.y.negate())), float(0));
    const end = range.mul(lodp.w);
    const start = prev.add(end.sub(prev).mul(lodp.z));
    const k = clamp(d.sub(start).div(max(end.sub(start), 1e-3)), 0, 1);
    const h = mix(h0, ha.add(hb).mul(0.5), k);
    // skirt vertices (the grid's border repeated with uv.x + 2) hang a quarter of a vertex step below
    // their edge: levels meet exactly, but where a fine edge's midpoint meets a coarse edge (a
    // T-junction) the rasterizer can leave a pinhole; the skirt behind it fills it
    const skirt = select(TSL.uv().x.greaterThan(1.5), step.mul(grid.w).mul(0.25), float(0));
    return vec3(wx, hgt.x.add(h.mul(hgt.y)).sub(skirt), wz);
  })();
  // the material's colour, roughness and metalness scale the terrain's own (white, 1 and 0 by default)
  mat.metalnessNode = materialMetalness;

  // ── fragment ───────────────────────────────────────────────────────
  // normal x, z in R, G (0.5 = 0), linear filtered and mipmapped
  const normalMap = dataTex('terrainNormals', true, false);
  // sRGB-encoded data in a linear texture, decoded here (as the layers' albedo): the same on every backend
  const macroMap = dataTex('terrainMacro', true, false);
  const wp = positionWorld;
  // texel-centre uv over the height grid
  const gridUv = Fn(() => {
    const t = wp.xz.sub(grid.xy).mul(grid.z);
    return t.add(0.5).div(vec2(hgt.z.add(1), hgt.w.add(1)));
  }).once()();
  const normalOf = (t) => {
    const e = t.xy.mul(2).sub(1);
    return normalize(vec3(e.x, sqrt(max(float(1).sub(dot(e, e)), 0)), e.y));
  };
  const worldNormal = Fn(() => normalOf(texture(normalMap, gridUv))).once()();
  // (the near programs: the macro normal read once, at the top of the splat, and kept for each later use; read where
  // it was first needed, inside a branch, it was read again outside it)
  const pWN = property('vec3', 'terrainWN');
  const dist = length(wp.sub(cam.xyz));
  // Smooth hash noise avoids the periodic crosshatch of multiplied sines.
  const hash2 = (p) => fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
  const valueNoise = (p) => {
    const cell = floor(p), f = fract(p);
    const u = f.mul(f).mul(float(3).sub(f.mul(2)));
    return mix(mix(hash2(cell), hash2(cell.add(vec2(1, 0))), u.x),
      mix(hash2(cell.add(vec2(0, 1))), hash2(cell.add(vec2(1, 1))), u.x), u.y);
  };
  const variation = Fn(() => {
    const q = wp.xz.mul(0.008);
    const oblique = vec2(q.x.mul(0.8).sub(q.y.mul(0.6)), q.x.mul(0.6).add(q.y.mul(0.8)));
    const n = valueNoise(q).mul(0.65).add(valueNoise(oblique.mul(2.13).add(vec2(19.3, 7.1))).mul(0.35));
    return mix(float(1).sub(far.z), float(1).add(far.z), n);
  });
  const macroColor = Fn(() => sRGBTransferEOTF(texture(macroMap, gridUv).rgb).mul(variation())).once()();
  // A normal from the height map can point away from the eye where the drawn surface does not: the mesh's coarser levels smooth over a cut, and the normal map still knows it.
  // At that angle the environment's specular goes to full strength, and a steep rock face shows hard flat shards of sky. Brought back to face the eye; only just facing, the specular still runs away at that angle.
  const facingEye = (n) => {
    const v = normalize(cam.xyz.sub(wp));
    return normalize(n.add(v.mul(max(float(0.35).sub(dot(n, v)), 0))));
  };
  const viewNormal = (n) => normalize(cameraViewMatrix.mul(vec4(facingEye(n), 0)).xyz);

  if (mode === 'far') {
    mat.colorNode = vec4(macroColor.mul(materialColor.rgb), 1);
    mat.roughnessNode = materialRoughness.mul(0.9);
    mat.normalNode = viewNormal(worldNormal);
    return;
  }

  const ctlMap = uintTex('terrainControl');
  const pairMap = uintTex('terrainPair', true);
  // the layers: albedo + height (sRGB-encoded data, decoded here) and normal + roughness, one array
  // layer each
  const albedoArr = arrayTex('terrainAlbedo'), normalArr = arrayTex('terrainLayerNormals');
  const uvs0 = v4('terrainUv0');      // uv scale of layers 0..3 (repeats per metre)
  const uvs1 = v4('terrainUv1');      // 4..7
  const slope = v4('terrainSlope');   // triplanar from normal.y = x down to x - y; side_detile; (unused)
  const sharp0 = v4('terrainSharp0'); // height blend sharpness of layers 0..3
  const sharp1 = v4('terrainSharp1'); // 4..7
  // (the near-ground options' values: only the fx programs have them)
  const pom0 = detail ? v4('terrainPom0') : null;     // parallax depth (metres) of layers 0..3 (0: none)
  const pom1 = detail ? v4('terrainPom1') : null;     // 4..7
  const mnear = !detail ? null : v4('terrainMacroNear'); // macro tint strength (0: off), 1 / its scale (metres); large read: tile factor, amount (0: off)
  const mdist = !detail ? null : v4('terrainMacroDist'); // large read from x metres, 1 / its ramp; parallax distance; parallax steps (0: off)

  // a per-layer value from two vec4s
  const perLayer = (lo, hi) => (id) => {
    const a = select(id.lessThan(0.5), lo.x, select(id.lessThan(1.5), lo.y, select(id.lessThan(2.5), lo.z, lo.w)));
    const b = select(id.lessThan(4.5), hi.x, select(id.lessThan(5.5), hi.y, select(id.lessThan(6.5), hi.z, hi.w)));
    return select(id.lessThan(3.5), a, b);
  };
  const layerScale = perLayer(uvs0, uvs1);
  const layerSharp = perLayer(sharp0, sharp1);
  const layerPom = detail ? perLayer(pom0, pom1) : null;
  // Terrain3D control bits from an RGBA8 texel (byte 0 = bits 31..24)
  const decode = (word) => {
    const c = word.r; // the control word (uint)
    const f = (shift, mask) => float(c.shiftRight(uint(shift)).bitAnd(uint(mask)));
    const base = min(f(27, 31), 7), over = min(f(22, 31), 7); // (5-bit ids; 8 layers)
    return { base, over, blend: f(14, 255).div(255), angle: f(10, 15), scl: f(7, 7) };
  };

  // Terrain3D's uv scale steps: 0 = 1x, then +20 % .. -60 %
  // the share of a stochastic cell's barycentric weight that fades it out early (sampleLayer)
  const CELL_EDGE = float(0.2);

  const scaleOf = (s) => select(s.lessThan(0.5), float(1), select(s.lessThan(4.5), float(1).add(s.mul(0.2)), float(1).sub(s.sub(4).mul(0.2))));

  // one layer sample, by explicit gradients (legal in non-uniform control flow on WebGPU)
  // Triangular stochastic blending: adjacent cells share the same three
  // random offsets, so scanned material detail stays continuous without a
  // square grid of identical repeated landmarks.
  const sampleLayer = (nrm, id, uv, gx, gy, plain = false) => {
    const image = nrm ? normalArr : albedoArr;
    // a side projection reads the layer plainly: its stochastic cells, seen on a steep face, showed as facets of
    // their own brightness (and it is a third of the reads)
    if (plain) {
      const p = texture(image, uv).depth(int(id)).grad(gx, gy);
      return nrm ? p : vec4(sRGBTransferEOTF(p.rgb), p.a);
    }
    return readCells(nrm, id, uv, cellsOf(uv), gx, gy);
  };

  // the stochastic cells at uv: the two cells read and their offsets, and the first's share (sampleLayer). into: vars
  // made beforehand (a layer's albedo and its normal read the same cells: made once, kept for both reads)
  const offset = (p) => fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))).mul(43758.5453));
  const cellsOf = (uv, into = null) => {
    const skew = vec2(uv.x.sub(uv.y.mul(0.57735027)), uv.y.mul(1.15470054));
    const cell = floor(skew), f = fract(skew), upper = f.x.add(f.y).greaterThan(1);
    const a = select(upper, cell.add(vec2(1, 1)), cell);
    const b = select(upper, cell.add(vec2(0, 1)), cell.add(vec2(1, 0)));
    const c = select(upper, cell.add(vec2(1, 0)), cell.add(vec2(0, 1)));
    const w = select(upper, vec3(f.x.add(f.y).sub(1), float(1).sub(f.x), float(1).sub(f.y)),
      vec3(float(1).sub(f.x).sub(f.y), f.x, f.y));
    // Two reads in place of three: each cell's share is its barycentric weight less a floor, renormalized, and the
    // floor is CELL_EDGE or the least of the three weights, whichever is more, so the least-weighted cell's share
    // is always 0 and it is never read. Away from a triangle's middle (the least weight under CELL_EDGE) that is
    // the three-cell blend with each cell fading out a little sooner; round the middle the two others carry it,
    // meeting at the very centre. The shares stay continuous (where two weights tie for least, both shares are 0),
    // and the cells and their offsets are the same.
    const leastA = w.x.lessThanEqual(w.y).and(w.x.lessThanEqual(w.z)), leastB = leastA.not().and(w.y.lessThanEqual(w.z));
    const p = select(leastA, b, a), q = select(leastA.or(leastB), c, b);
    const wp = select(leastA, w.y, w.x), wq = select(leastA.or(leastB), w.z, w.y);
    const floorW = max(CELL_EDGE, min(min(w.x, w.y), w.z));
    const kp = max(wp.sub(floorW), 0), kq = max(wq.sub(floorW), 0), ks = kp.add(kq);
    // (the exact centre, where both are 0: an even mix of the two)
    const sp = select(ks.greaterThan(1e-6), kp.div(max(ks, 1e-6)), float(0.5));
    if (into) {
      into.op.assign(offset(p));
      into.oq.assign(offset(q));
      into.sp.assign(sp);
      return into;
    }
    return { op: offset(p).toVar(), oq: offset(q).toVar(), sp: sp.toVar() };
  };
  const cellVars = () => ({ op: vec2(0).toVar(), oq: vec2(0).toVar(), sp: float(0).toVar() });
  // a layer read at those cells: a cell whose share is 0 is not read (its read times 0 added nothing: sp is exactly 1
  // or 0 across the floor's band round each cell's middle, a quarter of the ground), so the blend is the other read to
  // the bit
  const readCells = (nrm, id, uv, cl, gx, gy) => {
    const image = nrm ? normalArr : albedoArr;
    const tex = (o) => texture(image, uv.add(o)).depth(int(id)).grad(gx, gy);
    const tp = vec4(0).toVar(), tq = vec4(0).toVar();
    If(cl.sp.greaterThan(0), () => { tp.assign(tex(cl.op)); });
    If(cl.sp.lessThan(1), () => { tq.assign(tex(cl.oq)); });
    const t = tp.mul(cl.sp).add(tq.mul(float(1).sub(cl.sp)));
    return nrm ? t : vec4(sRGBTransferEOTF(t.rgb), t.a);
  };

  const rot = (uv, angle) => {
    const a = angle.mul(Math.PI * 2 / 16);
    const c = cos(a), s = sin(a);
    return vec2(uv.x.mul(c).sub(uv.y.mul(s)), uv.x.mul(s).add(uv.y.mul(c)));
  };

  // a side projection's albedo and normal. Plainly, it repeats on a grid that shows across a whole cliff. With side_detile (slope.z) each small
  // triangular cell reads the layer at its own offset, and where cells meet the rock whose height stands out wins, so the joins follow the rock's
  // own cracks instead of showing as soft facets, and no feature ever comes round again. Seven reads to two.
  const side = (id, uv, gx, gy, dt) => {
    const alb = vec4(0).toVar(), nrm = vec4(0).toVar();
    If(dt.lessThan(0.001), () => {
      alb.assign(sampleLayer(false, id, uv, gx, gy, true));
      nrm.assign(sampleLayer(true, id, uv, gx, gy, true));
    }).Else(() => {
      // the rock's big forms from a far larger tile: a cliff is not the same small stones all the way up. The tile at its own size comes back only
      // as fine grain over them, on one read, too faint to line up
      const big = 0.37, ub = uv.mul(big), gxb = gx.mul(big), gyb = gy.mul(big);
      const q = ub.mul(1.7), skew = vec2(q.x.sub(q.y.mul(0.57735027)), q.y.mul(1.15470054));
      const cell = floor(skew), f = fract(skew), upper = f.x.add(f.y).greaterThan(1);
      const a = select(upper, cell.add(vec2(1, 1)), cell);
      const b = select(upper, cell.add(vec2(0, 1)), cell.add(vec2(1, 0)));
      const c = select(upper, cell.add(vec2(1, 0)), cell.add(vec2(0, 1)));
      const w = select(upper, vec3(f.x.add(f.y).sub(1), float(1).sub(f.x), float(1).sub(f.y)), vec3(float(1).sub(f.x).sub(f.y), f.x, f.y));
      const off = (p) => fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))).mul(43758.5453));
      const oa = off(a).toVar(), ob = off(b).toVar(), oc = off(c).toVar();
      const ra = texture(albedoArr, ub.add(oa)).depth(int(id)).grad(gxb, gyb), rb = texture(albedoArr, ub.add(ob)).depth(int(id)).grad(gxb, gyb), rc = texture(albedoArr, ub.add(oc)).depth(int(id)).grad(gxb, gyb);
      const sc3 = vec3(w.x.add(ra.a.mul(0.35)), w.y.add(rb.a.mul(0.35)), w.z.add(rc.a.mul(0.35)));
      const top = max(max(sc3.x, sc3.y), sc3.z).sub(0.12);
      const k0 = max(sc3.sub(vec3(top)), vec3(0));
      const k = k0.div(max(k0.x.add(k0.y).add(k0.z), 1e-4)).toVar();
      const t = ra.mul(k.x).add(rb.mul(k.y)).add(rc.mul(k.z));
      const fine = texture(albedoArr, vec2(uv.y.mul(1.13).add(0.31), uv.x.mul(1.13).add(0.77))).depth(int(id)).grad(vec2(gx.y, gx.x).mul(1.13), vec2(gy.y, gy.x).mul(1.13));
      const grain = dot(fine.rgb, vec3(0.333)).div(max(dot(t.rgb, vec3(0.333)).mul(0.5).add(0.2), 0.05)).sub(1).mul(0.28).add(1);
      alb.assign(vec4(sRGBTransferEOTF(t.rgb).mul(clamp(grain, 0.6, 1.45)), t.a));
      nrm.assign(texture(normalArr, ub.add(oa)).depth(int(id)).grad(gxb, gyb).mul(k.x).add(texture(normalArr, ub.add(ob)).depth(int(id)).grad(gxb, gyb).mul(k.y)).add(texture(normalArr, ub.add(oc)).depth(int(id)).grad(gxb, gyb).mul(k.z)));
    });
    return { alb, nrm };
  };

  // a layer's albedo (rgb + height in a) and normal-roughness at a world point, planar or (steep) triplanar;
  // g holds the derivatives, taken before any branch (WGSL allows them only in uniform control flow).
  // deferTop: the top-down projection's normal is not read here; finishNrm() reads it later and makes nrm, with the same
  // arithmetic (the second layer reads it only where the height blend gives it a share)
  const layerAt = (id, ctl, g, deferTop = false) => {
    const sc = layerScale(id).mul(scaleOf(ctl.scl));
    let uv = rot(wp.xz.mul(sc), ctl.angle);
    if (mode === 'min') {
      // Offset both maps together in layer space. Independently oriented
      // smooth noise fields keep a single read per map without striping.
      const q = uv.mul(0.76);
      const oblique = vec2(q.x.mul(0.8).sub(q.y.mul(0.6)), q.x.mul(0.6).add(q.y.mul(0.8)));
      const shift = vec2(valueNoise(q), valueNoise(oblique.add(vec2(11.7, 5.3))));
      uv = uv.add(shift.sub(0.5).mul(select(far.w.lessThan(0), float(0), float(0.45)))).toVar();
    }
    const gx = rot(g.dx.mul(sc), ctl.angle), gy = rot(g.dy.mul(sc), ctl.angle);
    // nrm carries each projection's detail normal as a world-space nudge in that projection's own plane (xyz) and
    // roughness (w): a side projection's map read as if it lay flat tipped a steep face toward and away from the light
    // once a repeat (bands down every cliff and cut bank at Medium and up)
    const toTop = (t) => vec4(t.x.mul(2).sub(1), 0, float(1).sub(t.y.mul(2)), t.w);
    const toX = (t) => vec4(0, float(1).sub(t.y.mul(2)), t.x.mul(2).sub(1), t.w);
    const toZ = (t) => vec4(t.x.mul(2).sub(1), float(1).sub(t.y.mul(2)), 0, t.w);
    const alb = vec4(0, 0, 0, 0.5).toVar();
    const nrm = vec4(0, 0, 0, 0.9).toVar();
    // the top-down projection's uv: parallax moves it (where on)
    const uvT = detail ? uv.toVar() : uv;
    // the top-down projection, unless the ground is steep enough that the sides carry it all
    // (the top-down albedo and normal read the same cells: made once, with the albedo)
    const tc = mode === 'min' ? null : cellVars();
    const topNrm = () => toTop(tc ? readCells(true, id, uvT, tc, gx, gy) : sampleLayer(true, id, uvT, gx, gy, true));
    If(g.tri.lessThan(0.999), () => {
      if (detail) {
        // parallax occlusion: the ray from the eye marched down into the layer's height (its albedo's alpha) to where
        // it meets it, and the layer read there. Within the parallax distance, on layers with a depth, at the steps the
        // quality allows (mdist.w, 0 below Medium)
        const depth = layerPom(id).mul(float(1).sub(smoothstep(mdist.z.mul(0.7), mdist.z, dist))).toVar();
        If(mdist.w.greaterThan(0.5).and(depth.greaterThan(1e-4)), () => {
          const v = normalize(cam.xyz.sub(wp));
          // world metres the ray moves sideways for each metre it goes down, then into the layer's uv
          const along = v.xz.negate().div(max(dot(v, pWN), 0.2));
          const duv = rot(along.mul(sc), ctl.angle).mul(depth).toVar();
          const steps = mdist.w.toVar();
          const prevD = float(0).toVar(), prevGap = float(0).toVar(), hit = float(1).toVar(), found = float(0).toVar();
          Loop({ start: int(0), end: int(steps).add(1), type: 'int', condition: '<', name: 'pi' }, ({ pi: i }) => {
            If(found.lessThan(0.5), () => {
              const d = float(i).div(steps); // depth along the ray, 0 (the top) .. 1 (the layer's bottom)
              const h = sampleLayer(false, id, uv.add(duv.mul(d)), gx, gy, mode === 'min').a;
              const gap = float(1).sub(h).sub(d).toVar(); // > 0: the ray is still above the layer's surface
              If(gap.lessThanEqual(0), () => {
                // between the last step above and this one, where the gap crosses 0
                const k = select(i.greaterThan(0), prevGap.div(max(prevGap.sub(gap), 1e-5)), float(0));
                hit.assign(prevD.add(d.sub(prevD).mul(k)));
                found.assign(1);
              });
              prevD.assign(d);
              prevGap.assign(gap);
            });
          });
          uvT.assign(uv.add(duv.mul(hit)));
        });
      }
      alb.assign(tc ? readCells(false, id, uvT, cellsOf(uvT, tc), gx, gy) : sampleLayer(false, id, uvT, gx, gy, true));
      if (detail) {
        // the same layer read again with a larger tile, blended in by distance: the repeat of the tile at its own size
        // fades where a camera sees many of them at once
        If(mnear.w.greaterThan(0), () => {
          const wl = clamp(dist.sub(mdist.x).mul(mdist.y), 0, 1).mul(mnear.w).toVar();
          If(wl.greaterThan(0.001), () => {
            const k = mnear.z;
            const big = sampleLayer(false, id, uvT.mul(k).add(vec2(0.31, 0.67)), gx.mul(k), gy.mul(k), mode === 'min');
            // by height, as two layers blend (a plain mix drew both at once, a ghost of the larger stones over the
            // smaller): what stands higher in either read shows, the two sizes side by side. Each share times its
            // weight, so the larger read's share still starts at nothing where its weight does
            const ha = alb.a.mul(float(1).sub(wl)), hb = big.a.mul(wl);
            const m = max(ha, hb).sub(layerSharp(id));
            const wa = max(ha.sub(m), 0).mul(float(1).sub(wl)), wb = max(hb.sub(m), 0).mul(wl);
            alb.assign(mix(alb, big, wb.div(max(wa.add(wb), 1e-5))));
          });
        });
      }
      if (!deferTop) nrm.assign(topNrm());
    });
    const sideNrm = deferTop ? vec4(0).toVar() : null;
    // steep: the side projections, weighted by the normal (medium and up). Only the facing one is read, both only
    // across the band where they hand over (a cliff read all of them: 18 texture reads a layer, most of a
    // canyon's frame time)
    If(g.tri.greaterThan(0), () => {
      // (read with the gradients taken before any branch: these branches differ pixel to pixel, where a read's own
      // derivatives are undefined)
      const n = normalOf(texture(normalMap, gridUv).grad(g.ux, g.uy));
      const ax = abs(n.x), az = abs(n.z);
      const sx = smoothstep(0.35, 0.65, ax.div(ax.add(az).add(1e-4))).toVar();
      const dt = slope.z;
      const uvX = wp.zy.mul(sc), uvZ = wp.xy.mul(sc);
      const dxs = g.dx3.mul(sc), dys = g.dy3.mul(sc);
      const sideA = vec4(0).toVar(), sideN = vec4(0).toVar();
      If(sx.greaterThan(0.001), () => {
        const t = side(id, uvX, dxs.zy, dys.zy, dt);
        sideA.addAssign(t.alb.mul(sx));
        sideN.addAssign(toX(t.nrm).mul(sx));
      });
      If(sx.lessThan(0.999), () => {
        const t = side(id, uvZ, dxs.xy, dys.xy, dt);
        sideA.addAssign(t.alb.mul(float(1).sub(sx)));
        sideN.addAssign(toZ(t.nrm).mul(float(1).sub(sx)));
      });
      // and what a grid can't hide is broken by the rock's own scale: colour over tens of metres, and strata that follow height. Both are
      // functions of the world, not of the tile
      const q = wp.mul(0.021);
      const macro = sin(q.x.add(sin(q.z.mul(1.7)).mul(1.3)).add(q.y.mul(0.6))).add(sin(q.z.mul(1.31).sub(q.y.mul(0.9)).add(sin(q.x.mul(0.8)).mul(1.1)))).mul(0.5);
      const strat = sin(wp.y.mul(0.83).add(sin(wp.x.mul(0.047).add(wp.z.mul(0.031))).mul(3.1))).mul(0.6).add(sin(wp.y.mul(2.3).add(sin(wp.z.mul(0.071).sub(wp.x.mul(0.053))).mul(2.2))).mul(0.4));
      const tone = float(1).add(macro.mul(0.2).add(strat.mul(0.14)).mul(dt));
      sideA.assign(vec4(sideA.rgb.mul(tone), sideA.a));
      alb.assign(mix(alb, sideA, g.tri));
      if (deferTop) sideNrm.assign(sideN);
      else nrm.assign(mix(nrm, sideN, g.tri));
    });
    const finishNrm = () => {
      If(g.tri.lessThan(0.999), () => { nrm.assign(topNrm()); });
      If(g.tri.greaterThan(0), () => { nrm.assign(mix(nrm, sideNrm, g.tri)); });
      return nrm;
    };
    return { alb, nrm, finishNrm };
  };

  // height blend (Terrain3D's): the layer whose height (albedo alpha) stands out wins the blend
  // (sharp: the band of height over which the two share: the two layers' sharpness, averaged)
  const heightBlend = (a, b, t, sharp) => {
    const ha = a.alb.a.mul(float(1).sub(t)), hb = b.alb.a.mul(t);
    const m = max(ha, hb).sub(sharp);
    const wa = max(ha.sub(m), 0), wb = max(hb.sub(m), 0);
    return wb.div(max(wa.add(wb), 1e-4));
  };

  // the splat, into properties (declared at the top of the shader, so the
  // branches can write them): albedo + height, normal + roughness, and the
  // share of the macro colour (1 past the far distance)
  const pAlb = property('vec4', 'terrainAlb'), pNrm = property('vec4', 'terrainNrm');
  const shade = Fn(() => {
    pWN.assign(worldNormal);
    const g = {
      dx: dFdx(wp.xz).toVar(), dy: dFdy(wp.xz).toVar(), dx3: dFdx(wp).toVar(), dy3: dFdy(wp).toVar(),
      ux: dFdx(gridUv).toVar(), uy: dFdy(gridUv).toVar(),
      // triplanar weight: 0 on gentle slopes and at low quality
      tri: select(far.w.greaterThan(0.5), clamp(slope.x.sub(pWN.y).div(max(slope.y, 1e-3)), 0, 1), float(0)).toVar(),
    };
    const fade = clamp(dist.sub(far.x).mul(far.y), 0, 1).toVar();
    pAlb.assign(vec4(0));
    pNrm.assign(vec4(0, 0, 0, 0.9));
    If(fade.lessThan(1), () => {
      const tcoord = wp.xz.sub(grid.xy).mul(grid.z);
      // two layers, smoothly weighted: the four control texels around the point are read (point
      // loads, no filtering), their bilinear weights summed per layer for the nearest texel's base
      // layer (A) and the strongest other layer among the four (B), and A and B blended by height
      // with that weight. Every quality (High's own once height-blended each of the four texels and mixed them
      // bilinearly: where layers met, that drew diamonds the size of a control texel).
      const t = tcoord.sub(0.5);
      const i0 = floor(t), f = fract(t);
      const fx = f.x, fz = f.y, gx1 = float(1).sub(fx), gz1 = float(1).sub(fz);
      const w4 = vec4(gx1.mul(gz1), fx.mul(gz1), gx1.mul(fz), fx.mul(fz));
      // the nearest texel (the weights' largest): its base layer is A, its uv angle and scale the point's
      const nx = select(fx.greaterThan(0.5), float(1), float(0)), nz = select(fz.greaterThan(0.5), float(1), float(0));
      const nc = decode(textureLoad(ctlMap, ivec2(clamp(i0.x.add(nx), 0, hgt.z), clamp(i0.y.add(nz), 0, hgt.w))));
      const near = { base: nc.base, angle: nc.angle, scl: nc.scl };
      // the four texels' uv rotation and scale (w4's order), and whether they all agree (the nearest texel's is then
      // every texel's). terrainCam.w set (a test's control): the nearest texel's everywhere, as before the blend
      const corner = (dx, dz) => decode(textureLoad(ctlMap, ivec2(clamp(i0.x.add(dx), 0, hgt.z), clamp(i0.y.add(dz), 0, hgt.w))));
      const blend = detail && uvBlend;
      const c4 = blend ? [corner(0, 0), corner(1, 0), corner(0, 1), corner(1, 1)] : null;
      const key = blend ? c4.map((c) => c.angle.mul(8).add(c.scl).toVar()) : null;
      const oneUv = blend ? key[0].equal(key[1]).and(key[0].equal(key[2])).and(key[0].equal(key[3])).or(cam.w.greaterThan(0.5)) : null;
      // every layer's share at the cell's four texels, made on the CPU (terrain_render.c, pair_rows): up to three
      // layers, each with its share at the four corners (a byte each, the texels in w4's order), so a layer's weight
      // is one dot product. The cell of i0 is texel i0 + 1 (the one past the edge, i0 = -1, has its own)
      const pc = textureLoad(pairMap, ivec2(clamp(i0.x.add(1), 0, hgt.z.add(1)), clamp(i0.y.add(1), 0, hgt.w.add(1))));
      const ids = pc.x;
      const count = float(ids.bitAnd(uint(3)));
      const lw = (word) => dot(vec4(float(word.bitAnd(uint(255))), float(word.shiftRight(uint(8)).bitAnd(uint(255))),
        float(word.shiftRight(uint(16)).bitAnd(uint(255))), float(word.shiftRight(uint(24)))).div(255), w4);
      const lid = (j) => float(ids.shiftRight(uint(2 + 3 * j)).bitAnd(uint(7)));
      const A = near.base.toVar();
      const wA = float(0).toVar();
      const B = A.toVar(), wB = float(0).toVar();
      [pc.y, pc.z, pc.w].forEach((word, j) => {
        const L = lid(j), wl = lw(word);
        const live = count.greaterThan(j + 0.5);
        wA.addAssign(select(live.and(L.equal(A)), wl, float(0)));
        // B: the strongest other layer (the first of equals, in the list's order)
        const better = live.and(L.notEqual(A)).and(wl.greaterThan(wB));
        B.assign(select(better, L, B));
        wB.assign(select(better, wl, wB));
      });
      // the two layers' blend sharpness, averaged (the same for every pair while no layer sets its own)
      const sharp = layerSharp(A).add(layerSharp(B)).mul(0.5).toVar();
      const nearestUv = () => {
        const a = layerAt(A, near, g);
        pAlb.assign(a.alb);
        pNrm.assign(a.nrm);
        // the second layer only where it has a share (away from transitions the four texels agree)
        // Its top-down normal is read only where the height blend gives it a share: across much of a transition
        // one layer's height stands out by more than the blend's sharpness, and there the other has none (tb is exactly
        // 0, where the mix gave the first layer's normal anyway): half its top-down reads skipped there.
        // And the second layer is not read at all where the height blend cannot give it a share whatever its height:
        // a layer's height (its albedo's alpha) is at most 1, so its weighted height is at most its share t, and
        // where the first layer's weighted height stands out over t by more than the sharpness the blend gives the
        // second exactly 0 (the 1e-3 margin is far above the rounding of either). There the old mix with a weight of
        // 0 gave the first layer itself: the same picture, without its three to six texture reads.
        If(wB.greaterThan(0.004), () => {
          const t = wB.div(max(wA.add(wB), 1e-4)).toVar();
          If(a.alb.a.mul(float(1).sub(t)).sub(sharp).sub(t).lessThan(1e-3), () => {
            const b = layerAt(B, near, g, true);
            const tb = heightBlend(a, b, t, sharp).toVar();
            pAlb.assign(mix(a.alb, b.alb, tb));
            If(tb.greaterThan(0), () => {
              pNrm.assign(mix(a.nrm, b.finishNrm(), tb));
            });
          });
        });
      };
      const blendUv = () => {
        // the texels round the point disagree on rotation or scale: each layer is read once for each different rotation
        // and scale among them and blended by the same bilinear weights (times the layer's share at each texel), so a
        // change of rotation from one texel to the next fades over the texel instead of drawing a straight seam on
        // the half-texel line. Gradients stay the analytic ones (rotated and scaled per read): no mip seam
        const lv = (word) => vec4(float(word.bitAnd(uint(255))), float(word.shiftRight(uint(8)).bitAnd(uint(255))),
          float(word.shiftRight(uint(16)).bitAnd(uint(255))), float(word.shiftRight(uint(24)))).div(255);
        const shares = (L0) => {
          let s = vec4(0);
          [pc.y, pc.z, pc.w].forEach((word, j) => {
            s = s.add(select(count.greaterThan(j + 0.5).and(lid(j).equal(L0)), lv(word), vec4(0)));
          });
          return s;
        };
        const same = (p, q) => select(key[p].equal(key[q]), float(1), float(0));
        const e01 = same(0, 1), e02 = same(0, 2), e03 = same(0, 3), e12 = same(1, 2), e13 = same(1, 3), e23 = same(2, 3);
        const blended = (L0) => {
          // each texel's weight for this layer (a hair of every texel's, so a layer some texel lacks entirely still
          // has a weight), gathered on the first texel of each different rotation and scale
          const e = w4.mul(shares(L0).add(1e-3)).toVar();
          const W = vec4(
            e.x.add(e.y.mul(e01)).add(e.z.mul(e02)).add(e.w.mul(e03)),
            float(1).sub(e01).mul(e.y.add(e.z.mul(e12)).add(e.w.mul(e13))),
            float(1).sub(e02).mul(float(1).sub(e12)).mul(e.z.add(e.w.mul(e23))),
            float(1).sub(e03).mul(float(1).sub(e13)).mul(float(1).sub(e23)).mul(e.w)).toVar();
          W.assign(W.div(max(W.x.add(W.y).add(W.z).add(W.w), 1e-6)));
          // each different rotation's read (a slot each; a slot with no weight is left unread)
          const sa = [0, 1, 2, 3].map(() => vec4(0).toVar()), sn = [0, 1, 2, 3].map(() => vec4(0).toVar());
          const Wk = [W.x, W.y, W.z, W.w];
          Loop({ start: int(0), end: int(4), type: 'int', condition: '<', name: 'ti' }, ({ ti: i }) => {
            const pick = (v) => select(i.equal(0), v[0], select(i.equal(1), v[1], select(i.equal(2), v[2], v[3])));
            If(pick(Wk).greaterThan(0.002), () => {
              const l = layerAt(L0, { angle: pick(c4.map((c) => c.angle)), scl: pick(c4.map((c) => c.scl)) }, g);
              for (let k = 0; k < 4; k++) {
                sa[k].assign(select(i.equal(k), l.alb, sa[k]));
                sn[k].assign(select(i.equal(k), l.nrm, sn[k]));
              }
            });
          });
          // blended by height as two layers are (the stones of one rotation stand over the joints of the other, with
          // the layer's own sharpness), not averaged: an average showed both rotations at once, a ghost, across the
          // texel between them
          const sc4 = Wk.map((w, k) => w.mul(sa[k].a));
          const m = max(max(sc4[0], sc4[1]), max(sc4[2], sc4[3])).sub(layerSharp(L0));
          // (times the weight itself, so a rotation's share still ends where its texel's weight does: in a joint, where
          // every height is low, the plain height blend gives even a weight of 0 a share)
          const hw = sc4.map((s, k) => select(Wk[k].greaterThan(0.002), max(s.sub(m), 0).mul(Wk[k]), float(0)).toVar());
          const tot = max(hw[0].add(hw[1]).add(hw[2]).add(hw[3]), 1e-6);
          const sum = (v) => v[0].mul(hw[0]).add(v[1].mul(hw[1])).add(v[2].mul(hw[2])).add(v[3].mul(hw[3])).div(tot);
          return { alb: sum(sa).toVar(), nrm: sum(sn).toVar() };
        };
        const a = blended(A);
        pAlb.assign(a.alb);
        pNrm.assign(a.nrm);
        If(wB.greaterThan(0.004), () => {
          const t = wB.div(max(wA.add(wB), 1e-4)).toVar();
          If(a.alb.a.mul(float(1).sub(t)).sub(sharp).sub(t).lessThan(1e-3), () => {
            const b = blended(B);
            const tb = heightBlend(a, b, t, sharp).toVar();
            pAlb.assign(mix(a.alb, b.alb, tb));
            pNrm.assign(mix(a.nrm, b.nrm, tb));
          });
        });
      };
      if (blend) If(oneUv, nearestUv).Else(blendUv);
      else nearestUv();
      // a tint over tens of metres on the near ground (brightness and a little hue, from world-space noise), so one
      // layer over a wide field stops reading as wallpaper
      if (detail) {
        If(mnear.x.greaterThan(0), () => {
          const q = wp.xz.mul(mnear.y);
          const oblique = vec2(q.x.mul(0.8).sub(q.y.mul(0.6)), q.x.mul(0.6).add(q.y.mul(0.8)));
          // (two octaves of value noise sit mostly within 0.3 of the middle: spread to the full range, so the strength is
          // how far the tint goes either way)
          const n = clamp(valueNoise(q).mul(0.6).add(valueNoise(oblique.mul(2.07).add(vec2(5.3, 11.9))).mul(0.4)).sub(0.5).mul(2.5), -1, 1);
          const hue = valueNoise(q.mul(0.73).add(vec2(41.3, 13.7))).mul(2).sub(1);
          const s = mnear.x;
          const tint = vec3(float(1).add(hue.mul(s).mul(0.25)), 1, float(1).sub(hue.mul(s).mul(0.25)))
            .mul(float(1).add(n.mul(s)));
          pAlb.assign(vec4(pAlb.rgb.mul(tint), pAlb.a));
        });
      }
    });
    return fade;
  }).once()();

  // detail normal on the macro normal: the splat's world-space nudge (each projection's tangent-space map, +Y up as
  // Terrain3D packs them, turned into its own plane in layerAt), a UDN blend
  const shadedNormal = Fn(() => {
    const n = pWN;
    const nd = normalize(n.add(pNrm.xyz));
    return normalize(mix(nd, n, shade));
  })();

  // the macro colour (a texture read, its decode and eight noise hashes) only where it shows: past the far fade's start;
  // nearer, the mix with a share of 0 gave the splat itself
  const macroShown = Fn(() => {
    const m = vec3(0).toVar();
    If(shade.greaterThan(0), () => { m.assign(macroColor); });
    return m;
  })();
  mat.colorNode = vec4(mix(pAlb.rgb, macroShown, shade).mul(materialColor.rgb), 1);
  mat.roughnessNode = mix(pNrm.a, float(0.9), shade).mul(materialRoughness);
  mat.normalNode = viewNormal(shadedNormal);
}
