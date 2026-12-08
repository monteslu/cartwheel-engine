// The "cluster" shading part (composed into extension states x<parts>, e.g.
// standard+l1001+xcluster): clustered omni and spot lights, shaded as three.js
// r187's ClusteredLightsNode shades its point lights.
//
// The CPU bins the lights into a froxel grid every frame (src/render/froxel.c,
// cartwheel/froxel.h) and src/render/lighting.c fills what this part declares
// (its fill hook sets every "ext." name below). r187 bins on the GPU with a
// compute pass (WebGPU only); binning on the CPU gives GLES3 and WebGPU the
// same lists. The per-fragment loop is r187's: each light goes through
// LightsNode.setupDirectLight with directPointLight (r187's distance
// attenuation and its BRDF for the material's lighting model), skipped past
// its cutoff distance. Spot lights (which r187 does not cluster) add
// SpotLightNode's cone: smoothstep(coneCos, penumbraCos, angleCos).
//
// Data (all read with textureLoad, exact on both backends):
//   ext.clusterLights   RGBA32F, one column a light, 4 rows:
//                       0: view-space position, cutoff distance (0 = none)
//                       1: colour x intensity, decay exponent
//                       2: view-space direction from the target to the light, cone cos (< -1: an omni light)
//                       3: penumbra cos, shadow (0 none, 1 spot, 2 omni), bias, normal bias
//                       4..7: spot shadow: world -> atlas uv (before r187's y flip) and depth, one column a row
//                       4: omni shadow: world position, near; 5: far
//                       8: the shadow's tile in the atlas (texels, rows top-down): x, y, face size; PCF radius (texels)
//                       9: shadow intensity
//                       (the "clusteries" part only) 10: view-space +Y of the light, the profile's column in the atlas (texels)
//                       11: the profile's first row, its rows of twist (360, or 0 for a one-row profile)
//                       row 2 of a light with a profile: its view-space +Z, cone cos -3
//   ext.clusterIes      (the "clusteries" part only) RGBA16F, linear: the IES profiles, columns of 180 texels
//   ext.clusterShadows  R32F (WebGPU: a copy of the depth; GLES: the depth texture), the atlas (src/render/lighting_atlas.c), read with textureLoad:
//                       r187's PCF filter (five Vogel-disk taps rotated by interleaved gradient
//                       noise), each tap a 2 x 2 bilinear depth compare done by hand (WGSL forbids
//                       textureSampleCompare in the per-light loop, a branch on the fragment's data)
//   ext.clusterRecords  R32UI, one texel a froxel, 1024 texels a row (froxel f at (f & 1023, f >> 10)):
//                       first item << 8 | count
//   ext.clusterItems    R32UI, two 16-bit light indices a texel, 1024 texels a row (item k: texel t = k >> 1 at
//                       (t & 1023, t >> 10), its low half when k is even)
//   ext.clusterGrid     vec4: froxels x, y, z, records texture width (1024)
//   ext.clusterDepth    vec4: z slice = floor(log(view depth) * x + y); z: items texture width (1024); w: atlas size
// Both textures are 1024 texels wide (src/render/froxel.c RECORDS_W and ITEMS_W; the one row of a capture's lists is
// at most 128 texels, which the same mask and shift address), so the texel of an index is a mask and a shift, not an
// integer division and remainder by a width the program is not told (on AMD's GPUs some 35 instructions each, their
// multiplies at a quarter rate, once a fragment for its record and once a light of the loop for its item).
// The froxel of a fragment comes from its view position through the camera's
// projection (froxel x = floor((ndc.x * 0.5 + 0.5) * nx), y the same from the
// bottom row up), so a render target's orientation never matters.

export const part = 'cluster';
// lighting parts come after surface parts (they read the final normal) and before indirect ones
export const order = 200;

export const LIGHT_ROWS = 10;
// texels a row of the records and items textures (src/render/froxel.c RECORDS_W, ITEMS_W), and its log2
export const GRID_ROW = 1024, GRID_ROW_SHIFT = 10;

// the omni shadow faces (src/render/lighting_atlas.c FACE_DIR / FACE_UP): each face camera's
// right (X), up (Y) and view direction (D), as three.js lookAt builds them
const FACE_DIR = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const FACE_UP = [[0, -1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, -1, 0]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const FACES = FACE_DIR.map((d, f) => {
  const z = d.map((v) => -v), x = cross(FACE_UP[f], z), y = cross(z, x);
  return { x, y, d };
});
// the material kinds with a lighting model (direct lights)
const LIT_KINDS = new Set(['lambert', 'phong', 'standard', 'physical', 'toon']);

/** the froxel of the fragment being shaded, and its record (TSL), for any part that reads the grid */
export function froxelRecord(TSL, { records, grid, depth }) {
  const { cameraProjectionMatrix, positionView, vec4, int, float, floor, clamp, log, max, ivec2, textureLoad } = TSL;
  const clip = cameraProjectionMatrix.mul(vec4(positionView, 1));
  const ndc = clip.xy.div(clip.w);
  const tx = clamp(floor(ndc.x.mul(0.5).add(0.5).mul(grid.x)), 0, grid.x.sub(1));
  const ty = clamp(floor(ndc.y.mul(0.5).add(0.5).mul(grid.y)), 0, grid.y.sub(1));
  const vz = max(positionView.z.negate(), float(1e-4));
  const tz = clamp(floor(log(vz).mul(depth.x).add(depth.y)), 0, grid.z.sub(1));
  const f = int(tx).add(int(grid.x).mul(int(ty).add(int(grid.y).mul(int(tz))))).toVar();
  return textureLoad(records, ivec2(f.bitAnd(GRID_ROW - 1), f.shiftRight(GRID_ROW_SHIFT))).r;
}

/** The lighting model scales every direct term of a light by saturate(dot(normalView, L)) (three.js r187: the
 * physical model without clearcoat, whose layer has its own normal, and the Phong / Lambert model; a model of the engine's
 * own that sets cwDirectScaledByNdotL, the plain part's): a light whose
 * direction is at or below the surface then adds exactly 0, so a part may skip its shadow and its BRDF there. A
 * model whose direct() is another (toon, a subclass that overrides it, one a part wrapped) never skips. */
export function directScaledByNdotL(THREE, model) {
  if (!model) return false;
  // (a model of the engine's own that says so, the plain part's, unless a part wrapped its direct(): skinshade's)
  if (model.cwDirectScaledByNdotL === true) return !Object.hasOwn(model, 'direct');
  if (model.direct === THREE.PhysicalLightingModel.prototype.direct) return model.clearcoat !== true;
  return model.direct === THREE.PhongLightingModel.prototype.direct;
}

// opts.ies: the "clusteries" part, the same loop with IES profiles (clusteries.mjs); opts.shadows false: the
// "clusterns" part, the same loop without the shadow lookup (clusterns.mjs: a scene with no shadowed clustered light)
export async function apply(ctx, next, opts = {}) {
  const { TSL, THREE, mat, props, sentinel, kind } = ctx;
  // only lit surfaces gather lights; a caster (depth+x...) carries nothing of this part
  if (kind === 'depth' || !LIT_KINDS.has(kind)) return next ? next(ctx) : undefined;
  const {
    Fn, If, Loop, uniform, sharedUniformGroup, textureLoad, directPointLight, positionView, positionWorld, normalWorld,
    screenCoordinate, interleavedGradientNoise, vogelDiskSample, normalView,
    int, uint, float, vec2, vec3, vec4, mat4, ivec2, smoothstep, dot, normalize, select, abs, floor, clamp, mix, min, max,
    texture, textureSize, acos, atan, cross,
  } = TSL;

  const frame = sharedUniformGroup('lightingFrame', 0, THREE.NodeUpdateType.RENDER);
  const v4 = (name) => {
    const s = [sentinel(), sentinel(), sentinel(), sentinel()];
    const u = uniform(new THREE.Vector4(...s)).setName(name);
    u.setGroup(frame);
    props['ext.' + name] = { kind: 'vec4', value: s };
    return u;
  };
  const grid = v4('clusterGrid');
  const depth = v4('clusterDepth');

  const uintTex = (name) => {
    const t = new THREE.DataTexture(new Uint32Array(4), 2, 2, THREE.RedIntegerFormat, THREE.UnsignedIntType);
    t.name = 'ext.' + name;
    t.needsUpdate = true;
    return t;
  };
  const records = uintTex('clusterRecords');
  const items = uintTex('clusterItems');
  // (a float texture: compatibility-mode WebGPU reads depth only through a comparison sampler,
  // which WGSL allows only outside the light loop, so the engine copies the atlas into R32Float
  // there; on GLES it binds the depth texture itself, read the same way)
  const atlas = new THREE.DataTexture(new Float32Array(16), 4, 4, THREE.RedFormat, THREE.FloatType);
  atlas.name = 'ext.clusterShadows';
  atlas.needsUpdate = true;
  const lights = new THREE.DataTexture(new Float32Array(2 * LIGHT_ROWS * 4), 2, LIGHT_ROWS, THREE.RGBAFormat, THREE.FloatType);
  lights.name = 'ext.clusterLights';
  lights.needsUpdate = true;
  // clusteries: the profile atlas (src/render/lighting.c ies_update): RGBA half floats, linear, columns of 180
  // texels of tilt; a light's rows 10 and 11 say where its profile sits
  let iesAtlas = null;
  if (opts.ies) {
    iesAtlas = new THREE.DataTexture(new Uint16Array(180 * 2 * 4), 180, 2, THREE.RGBAFormat, THREE.HalfFloatType);
    iesAtlas.magFilter = iesAtlas.minFilter = THREE.LinearFilter;
    iesAtlas.name = 'ext.clusterIes';
    iesAtlas.needsUpdate = true;
  }
  // An IES profile in place of the cone, as three.js r187's IESSpotLightNode.getSpotAttenuation reads it: the tilt off
  // the light's axis along x (0 to 180 degrees over the texel centres), the twist around the axis along y (360 rows
  // and the first again, or one row for a profile that is the same all the way round). The axes are the light's own:
  // c.xyz its +Z (from the target to the light), row 10 its +Y. r187 takes the twist from the shadow camera's
  // projection, which mirrors it for directions behind the light; here it runs on around the axis, so an omni light
  // can carry a whole sphere.
  const iesShape = (li, c, lightVector) => {
    const r10 = textureLoad(lights, ivec2(li, 10)).toVar();
    const r11 = textureLoad(lights, ivec2(li, 11));
    const toLight = normalize(lightVector).toVar();
    const tilt = acos(clamp(dot(toLight, c.xyz), -1, 1)).mul(1 / Math.PI);
    const out = toLight.negate();
    const twist = atan(dot(out, r10.xyz), dot(out, cross(r10.xyz, c.xyz))).mul(0.5 / Math.PI).add(0.5);
    const texel = vec2(r10.w.add(0.5).add(tilt.mul(179)), r11.x.add(0.5).add(twist.mul(r11.y)));
    return texture(iesAtlas, texel.div(vec2(textureSize(texture(iesAtlas))))).level(0).r;
  };

  // one tap of the filter: the 2 x 2 texels around pt (atlas texels, rows top-down), each
  // compared with z (LessEqual: lit when z <= the stored depth) and blended bilinearly, as a
  // LINEAR comparison sampler does; the texels clamped into the tile (x0, y0, x1, y1)
  const tap = (pt, z, tile) => {
    const q = pt.sub(0.5);
    const i0 = floor(q).toVar();
    const fr = q.sub(i0);
    const ld = (dx, dy) => {
      const x = int(clamp(i0.x.add(dx), tile.x, tile.z.sub(1)));
      const y = int(clamp(i0.y.add(dy), tile.y, tile.w.sub(1)));
      return select(z.lessThanEqual(textureLoad(atlas, ivec2(x, y)).x), float(1), float(0));
    };
    return mix(mix(ld(0, 0), ld(1, 0), fr.x), mix(ld(0, 1), ld(1, 1), fr.x), fr.y);
  };
  // a clustered light's shadow (row 3 is d: type in d.y, bias d.z, normal bias d.w)
  const lightShadow = (li, d) => {
    const r8 = textureLoad(lights, ivec2(li, 8)).toVar();
    const r9 = textureLoad(lights, ivec2(li, 9));
    const n = depth.w;
    // (a part may move where the shadow is taken: r187 material.receivedShadowPositionNode, the foliage part's root)
    const wp = (mat.receivedShadowPositionNode ?? positionWorld).add(normalWorld.mul(d.w)).toVar();
    const coord = vec3(0).toVar(); // atlas texel x, y (rows top-down) and depth
    const tile = vec4(0).toVar();  // the face's texels: x0, y0, x1, y1
    If(d.y.lessThan(1.5), () => {
      // spot: r187 ShadowNode (the matrix holds the tile; y = 1 - y; the depth bias added)
      const m = mat4(textureLoad(lights, ivec2(li, 4)), textureLoad(lights, ivec2(li, 5)),
        textureLoad(lights, ivec2(li, 6)), textureLoad(lights, ivec2(li, 7)));
      const p = m.mul(vec4(wp, 1)).toVar();
      const w = p.w;
      coord.assign(vec3(p.x.div(w).mul(n), float(1).sub(p.y.div(w)).mul(n), p.z.div(w).add(d.z)));
      tile.assign(vec4(r8.x, r8.y, r8.x.add(r8.z), r8.y.add(r8.z)));
    }).Else(() => {
      // omni: the cube face the fragment is in (the major axis), its 90 degree projection
      const r4 = textureLoad(lights, ivec2(li, 4)).toVar();
      const far = textureLoad(lights, ivec2(li, 5)).x;
      const v = wp.sub(r4.xyz).toVar();
      const av = abs(v);
      const face = select(av.x.greaterThanEqual(av.y).and(av.x.greaterThanEqual(av.z)), select(v.x.greaterThan(0), float(0), float(1)),
        select(av.y.greaterThanEqual(av.z), select(v.y.greaterThan(0), float(2), float(3)), select(v.z.greaterThan(0), float(4), float(5)))).toVar();
      const pick = (k) => FACES.slice(1).reduce((acc, F, j) => select(face.equal(float(j + 1)), vec3(...F[k]), acc), vec3(...FACES[0][k]));
      const dd = dot(v, pick('d')).toVar();
      const nx = dot(v, pick('x')).div(dd), ny = dot(v, pick('y')).div(dd);
      // three.js PerspectiveCamera depth (GL clip z), into [0, 1] as the shadow maps store it
      const near = r4.w;
      const zn = far.add(near).div(far.sub(near)).mul(dd).sub(far.mul(near).mul(2).div(far.sub(near))).div(dd);
      const s = r8.z;
      const x0 = r8.x.add(face.mod(3).mul(s)), y0 = r8.y.add(floor(face.div(3)).mul(s));
      coord.assign(vec3(x0.add(nx.mul(0.5).add(0.5).mul(s)), y0.add(float(1).sub(ny.mul(0.5).add(0.5)).mul(s)), zn.mul(0.5).add(0.5).add(d.z)));
      tile.assign(vec4(x0, y0, x0.add(s), y0.add(s)));
    });
    // r187 PCFShadowFilter: five Vogel-disk taps, rotated per pixel by interleaved gradient noise
    const phi = interleavedGradientNoise(screenCoordinate.xy).mul(6.28318530718);
    // (a loop, not five copies: each textureLoad site of a texture costs three.c a flipY slot)
    const sum = float(0).toVar();
    Loop(5, ({ i }) => {
      sum.addAssign(tap(coord.xy.add(vogelDiskSample(int(i), int(5), phi).mul(r8.w)), coord.z, tile));
    });
    // r187's frustum test: outside the map (or past its far plane) is lit
    const inside = coord.x.greaterThanEqual(tile.x).and(coord.x.lessThanEqual(tile.z)).and(coord.y.greaterThanEqual(tile.y))
      .and(coord.y.lessThanEqual(tile.w)).and(coord.z.lessThanEqual(1));
    return mix(float(1), select(inside, sum.mul(1 / 5), float(1)), r9.x);
  };

  class ClusterLightingNode extends THREE.LightingNode {
    static get type() { return 'ClusterLightingNode'; }
    setup(builder) {
      const lightsNode = builder.lightsNode;
      const reflected = builder.context.reflectedLight;
      const ndotl = directScaledByNdotL(THREE, builder.context.lightingModel);
      // declared before the loop (r187's ClusteredLightsNode.setupLights does the same)
      reflected.directDiffuse.toStack();
      reflected.directSpecular.toStack();
      Fn(() => {
        const rec = froxelRecord(TSL, { records, grid, depth }).toVar();
        const first = int(rec.shiftRight(uint(8))).toVar();
        const count = int(rec.bitAnd(uint(255))).toVar();
        // clusterns: the shadow every light of the loop takes, 1 (a value set in a branch no fragment takes, so not a
        // constant the compiler folds into the light's expression; once a fragment, not once a light)
        const unshadowed = opts.shadows === false ? float(1).toVar() : null;
        if (unshadowed) If(count.lessThan(0), () => unshadowed.assign(float(0)));
        Loop({ start: int(0), end: count, type: 'int', condition: '<' }, ({ i }) => {
          const k = first.add(i);
          const word = textureLoad(items, ivec2(k.shiftRight(1).bitAnd(GRID_ROW - 1), k.shiftRight(GRID_ROW_SHIFT + 1))).r;
          const li = int(word.shiftRight(uint(k.bitAnd(1).mul(16))).bitAnd(uint(0xffff))).toVar();
          const a = textureLoad(lights, ivec2(li, 0)).toVar();
          const lightVector = a.xyz.sub(positionView).toVar();
          const cutoff = a.w;
          If(cutoff.equal(0).or(dot(lightVector, lightVector).lessThanEqual(cutoff.mul(cutoff))), () => {
            const b = textureLoad(lights, ivec2(li, 1));
            const c = textureLoad(lights, ivec2(li, 2));
            const d = textureLoad(lights, ivec2(li, 3));
            const point = directPointLight({ color: b.rgb, lightVector, cutoffDistance: cutoff, decayExponent: b.w });
            // a spot light's cone (r187 SpotLightNode.getSpotAttenuation); omni lights carry cone cos -2
            let cone = select(c.w.lessThan(-1.5), float(1), smoothstep(c.w, d.x, dot(normalize(lightVector), c.xyz)));
            if (opts.ies) {
              // (cone cos -3: the light has a profile)
              const shaped = float(cone).toVar();
              If(c.w.lessThan(-2.5), () => shaped.assign(iesShape(li, c, lightVector)));
              cone = shaped;
            }
            // a light outside its cone, or (a model that scales its direct terms by N.L) at or below the surface,
            // adds exactly 0: its shadow and its BRDF are skipped (the same sums, a light at a time)
            const coneV = float(cone).toVar();
            let reaches = coneV.greaterThan(0);
            if (ndotl) reaches = reaches.and(dot(normalView, point.lightDirection).greaterThan(0));
            If(reaches, () => {
              if (opts.shadows === false) {
                // (no light of the scene casts a shadow: no lookup, and a light that casts one before the materials
                // switch back to "cluster" is lit unshadowed. The colour is still multiplied by a value the compiler
                // cannot fold, as the shadow's is, so GLES compilers that rebalance expressions round it as before)
                lightsNode.setupDirectLight(builder, this, { lightDirection: point.lightDirection, lightColor: point.lightColor.mul(coneV).mul(unshadowed) });
              } else {
                const shadow = float(1).toVar();
                If(d.y.greaterThan(0.5), () => shadow.assign(lightShadow(li, d)));
                lightsNode.setupDirectLight(builder, this, { lightDirection: point.lightDirection, lightColor: point.lightColor.mul(coneV).mul(shadow) });
              }
            });
          });
        });
      }, 'void')();
    }
  }

  const node = new ClusterLightingNode();
  // the renderer draws a NodeMaterial copied from mat (NodeLibrary.fromMaterial copies its own
  // properties), so the override reaches the copy and runs with it as `this`; an earlier
  // lighting part's override runs first
  const prev = mat.setupMaterialLightings;
  mat.setupMaterialLightings = function (builder) {
    const base = prev ? prev.call(this, builder) : Object.getPrototypeOf(this).setupMaterialLightings.call(this, builder);
    return [...base, node];
  };
  return next ? next(ctx) : undefined;
}
