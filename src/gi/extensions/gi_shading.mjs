// GI shading for three.c's extension programs, written in three.js r187 TSL.
// Not an extension: gi.mjs (the "gi" shading part, cartwheel/shading.h)
// imports it.
//
// Reflection probes (cartwheel/gi.h, ReflectionProbe3D). Each draw carries
// up to two probes, picked on the CPU for the object (src/gi/reflection_probe.c fills the
// values below per draw; the material's envMapRotation, which r187's PMREMNode
// applies, should stay zero). A probe is a PMREM, r187's cube render target with
// a mip chain (PMREMGenerator.fromScene with size, position and its own target),
// sampled by r187's own PMREMNode (its flip, rotation and roughness to mip), given
// the probe's last mip level in place of its texture's, so two probes of
// different sizes can be bound.
//
//   - Box projection: r187's getParallaxCorrectNormal (the ray from the
//     surface along the reflection, cut by the probe's box), measured from
//     the capture point rather than the box centre so a probe captured off
//     centre (origin_offset) still lines up; with the capture at the
//     centre it is r187's function exactly.
//   - Blending: a probe's weight is 1 inside its box
//     and falls to 0 over blend_distance at its faces, per pixel. The probes'
//     reflections are averaged by weight, and the sky's (the material's
//     envMap or scene.environment, as r187 would use) fills what the probes'
//     total weight leaves.
//   - Diffuse: a probe also gives the ambient light (r187's irradiance
//     context: the blurriest level along the normal, not box projected),
//     weighted the same way, unless its flags say not to.
//
// The values the C side sets, by name ("ext." + name):
//   giA0, giB0  vec4  box centre (world), blend distance
//   giA1, giB1  vec4  box half size, intensity (0 = no probe in this slot)
//   giA2, giB2  vec4  capture point (world), flags (1 box projection, 2 ambient)
//   giA3, giB3  vec4  0, 0, the probe's last mip level, 0
//   giProbeA, giProbeB  the probes' PMREM textures (half float, linear, clamped)

export function giShading({ TSL, THREE, mat, props, sentinel, plain }) {
  const { Fn, If, uniform, vec3, float, abs, clamp, fract, max, min, mix, normalize, select, positionWorld, normalWorld, pmremTexture } = TSL;

  // ── the probes' values ──
  const v4 = (name) => {
    const s = [sentinel(), sentinel(), sentinel(), sentinel()];
    const u = uniform(new THREE.Vector4(...s)).setName(name);
    props['ext.' + name] = { kind: 'vec4', value: s };
    return u;
  };
  const probeTex = (name) => {
    // as a PMREM target's texture: a half float RGBA cube, linear with mipmaps, drawn by the GPU
    const t = new THREE.CubeRenderTarget(16, { type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: false, depthBuffer: false }).texture;
    t.name = 'ext.' + name;
    t.mipmaps = [{ width: 16, height: 16 }, { width: 8, height: 8 }];
    t.isPMREMTexture = true;
    return t;
  };
  const probe = (k) => ({ c: v4(`gi${k}0`), h: v4(`gi${k}1`), o: v4(`gi${k}2`), s: v4(`gi${k}3`), tex: probeTex(`giProbe${k}`) });
  const A = probe('A'), B = probe('B');

  // the blend: 1 inside, 0 at the faces, linear over blend_distance
  const weight = (P) => {
    const d = P.h.xyz.sub(abs(positionWorld.sub(P.c.xyz)));
    const w = clamp(min(min(d.x, d.y), d.z).div(max(P.c.w, 1e-4)), 0, 1);
    return select(P.h.w.greaterThan(0), w, float(0));
  };
  // r187's getParallaxCorrectNormal, from the capture point
  const boxProject = (P, dir) => {
    const n = normalize(dir);
    const rbmax = P.c.xyz.add(P.h.xyz).sub(positionWorld).div(n);
    const rbmin = P.c.xyz.sub(P.h.xyz).sub(positionWorld).div(n);
    const t = vec3(select(n.x.greaterThan(0), rbmax.x, rbmin.x), select(n.y.greaterThan(0), rbmax.y, rbmin.y),
      select(n.z.greaterThan(0), rbmax.z, rbmin.z));
    const hit = positionWorld.add(n.mul(min(min(t.x, t.y), t.z)));
    return hit.sub(P.o.xyz);
  };
  const flag = (P, bit) => fract(P.o.w.div(bit * 2)).greaterThanEqual(0.5);

  // r187's EnvironmentNode builds envNode in two contexts: radiance (getUV
  // the world reflection, getTextureLevel the roughness) and irradiance
  // (getUV the world normal, level 1)
  mat.envNode = Fn((builder) => {
    const ctx = builder.context;
    const diffuse = ctx.getUV() === normalWorld;
    // everything the contexts give is evaluated here, before any branch: a node first built inside
    // an If is assigned inside it, and the sky sample below would read it unassigned
    const envTex = builder.material.envMap || (builder.scene && builder.scene.environment);
    const sky = (envTex ? pmremTexture(envTex).rgb : vec3(0)).toVar();
    const dir = ctx.getUV().toVar();
    const level = float(ctx.getTextureLevel()).toVar();
    const one = (P) => {
      const d = diffuse ? dir : select(flag(P, 1), boxProject(P, dir), dir);
      // r187's own PMREMNode samples it (flip, rotation, roughness to mip), with the probe's last mip in
      // place of the one it would take from the texture
      const pm = pmremTexture(P.tex, d, level);
      pm.updateFromTexture = function (t) { this._texture.value = t; };
      pm._maxLod = P.s.z;
      return pm.rgb.mul(P.h.w);
    };
    let wA = weight(A), wB = weight(B);
    if (diffuse) {
      wA = select(flag(A, 2), wA, float(0));
      wB = select(flag(B, 2), wB, float(0));
    }
    const wa = wA.toVar(), wb = wB.toVar();
    const sum = wa.add(wb).toVar();
    const probes = vec3(0).toVar();
    If(wa.greaterThan(0), () => { probes.addAssign(one(A).mul(wa)); });
    If(wb.greaterThan(0), () => { probes.addAssign(one(B).mul(wb)); });
    return mix(sky, probes.div(max(sum, 1e-4)), min(sum, 1));
  })();

  gridShading({ TSL, THREE, mat, props, sentinel, plain });
}

// The light probe grid (LightProbeGrid3D): r187's LightProbeGridNode, which
// adds the grid's L2 SH irradiance at the surface to the lighting's
// irradiance. three.c has no 3D textures, so the atlas is 2D: probe (ix, iy,
// iz)'s group g is texel (iz * nx + ix, g * ny + iy). Each group is read for
// the two z slices around the point with the hardware's bilinear filter in x
// and y (sample coordinates clamped to texel centres inside the slice, as
// r187's uvw remap does), and the slices are mixed by hand: 14 fetches where
// r187's 3D texture takes 7. Under the plain lighting model (effects detail Very Low: the "plain" part
// ran first and set ctx.plain) only the first three groups are read, the SH's first two bands (L1): 6
// fetches, the light's direction and amount without its finer shape.
//
//   giGridMin  vec4  the grid's min corner, intensity (0 = no grid)
//   giGridMax  vec4  the grid's max corner, normal offset (in probe spacings: r187's 0.5)
//   giGridRes  vec4  probes along x, y, z, inner fade distance (0 for hard boundaries)
//   giGrid     the atlas (half float RGBA, linear, clamped)
function gridShading({ TSL, THREE, mat, props, sentinel, plain }) {
  const { Fn, If, uniform, texture, vec2, vec3, vec4, float, floor, clamp, min, max, mix, positionWorld, normalWorld,
    sharedUniformGroup } = TSL;
  const v4 = (name) => {
    const s = [sentinel(), sentinel(), sentinel(), sentinel()];
    const u = uniform(new THREE.Vector4(...s)).setName(name);
    props['ext.' + name] = { kind: 'vec4', value: s };
    return u;
  };
  // The two grids sit side by side, bottom aligned. Clustered terrain
  // already binds all sixteen fragment textures on baseline WebGPU.
  const atlas = new THREE.DataTexture(new Uint16Array(4 * 4 * 4), 4, 4, THREE.RGBAFormat, THREE.HalfFloatType);
  atlas.name = 'ext.giGrid';
  atlas.magFilter = atlas.minFilter = THREE.LinearFilter;
  atlas.generateMipmaps = false;
  atlas.wrapS = atlas.wrapT = THREE.ClampToEdgeWrapping;
  atlas.needsUpdate = true;
  const grid = name => ({ gmin: v4(name+'Min'), gmax: v4(name+'Max'), gres: v4(name+'Res') });
  const local = grid('giGrid'), outer = grid('giOuter');
  const visibility = v4('giVisibility');
  const sample = ({gmin, gmax, gres}, offset, size, bias) => {
    const res = gres.xyz.toVar();
    const lo = gmin.xyz.toVar(), hi = gmax.xyz.toVar();
    const range = hi.sub(lo);
    const spacing = range.div(max(res.sub(1), 1));
    // offset along the normal, then the position in probe units
    const p = positionWorld.add(normalWorld.mul(spacing).mul(gmax.w));
    const g = clamp(p.sub(lo).div(range), 0, 1).mul(res.sub(1)).toVar();
    const z0 = floor(min(g.z, res.z.sub(1))).toVar();
    const z1 = min(z0.add(1), res.z.sub(1));
    const fz = g.z.sub(z0);
    const slice = (z, k) => {
      const uv = vec2(z.mul(res.x).add(g.x).add(0.5).add(offset), float(k).mul(res.y).add(g.y).add(0.5)).div(size);
      return texture(atlas, uv).level(0);
    };
    const groups = plain ? 3 : 7;
    const s = Array.from({length: groups}, () => vec4(0).toVar());
    If(bias.lessThan(0), () => {
      for (let k = 0; k < groups; k++) s[k].assign(mix(slice(z0, k), slice(z1, k), fz));
    }).Else(() => {
      // Interpolate only the corners with a clear line to the offset sample.
      const base = floor(g).toVar(), t = g.sub(base).toVar();
      const total = float(0).toVar();
      TSL.Loop({ start: TSL.int(0), end: TSL.int(8), name: 'corner' }, ({corner}) => {
        const i = float(corner);
        const bit = vec3(i.mod(2), floor(i.div(2)).mod(2), floor(i.div(4))).toVar();
        const idx = min(base.add(bit), res.sub(1)).toVar();
        const w = mix(vec3(1).sub(t), t, bit).toVar();
        const weight = w.x.mul(w.y).mul(w.z).toVar();
        const d = p.sub(lo.add(idx.mul(spacing))).toVar();
        const a = TSL.abs(d).toVar();
        const major = max(a.x, max(a.y, a.z)).toVar();
        // Face order and camera axes match giproj. Store four depths per texel.
        const dir = vec3(0).toVar();
        If(a.x.equal(major), () => {
          dir.assign(vec3(d.z.mul(TSL.sign(d.x)), d.y.negate(), TSL.select(d.x.lessThan(0), 1, 0)));
        }).ElseIf(a.y.equal(major), () => {
          dir.assign(vec3(d.x, d.z.mul(TSL.sign(d.y)).negate(), TSL.select(d.y.lessThan(0), 3, 2)));
        }).Else(() => {
          dir.assign(vec3(d.x.mul(TSL.sign(d.z)).negate(), d.y.negate(), TSL.select(d.z.lessThan(0), 5, 4)));
        });
        const xy = clamp(floor(dir.xy.div(max(major, 1e-6)).add(1).mul(2)), 0, 3).toVar();
        const u = idx.z.mul(res.x).add(idx.x).add(offset).add(0.5).toVar();
        const v = res.y.mul(7).add(idx.y.mul(24)).add(dir.z.mul(4)).add(xy.y).add(0.5);
        const depths = texture(atlas, vec2(u,v).div(size)).level(0).toVar();
        If(major.lessThanEqual(depths.element(TSL.int(xy.x)).add(bias)).and(weight.greaterThan(0)), () => {
          total.addAssign(weight);
          for (let k = 0; k < groups; k++) {
            const uv = vec2(u, res.y.mul(k).add(idx.y).add(0.5)).div(size);
            s[k].addAssign(texture(atlas, uv).level(0).mul(weight));
          }
        });
      });
      for (const coeff of s) coeff.divAssign(max(total, 1e-6));
    });
    for (let k = groups; k < 7; k++) s.push(vec4(0));
    const sh = [
      s[0].xyz, vec3(s[0].w, s[1].x, s[1].y), vec3(s[1].z, s[1].w, s[2].x), s[2].yzw,
      s[3].xyz, vec3(s[3].w, s[4].x, s[4].y), vec3(s[4].z, s[4].w, s[5].x), s[5].yzw, s[6].xyz,
    ];
    // r187 getShIrradianceAt, on the nine values (its array form trips Tint's WGSL lowering)
    const n = normalWorld.toVar();
    const x = n.x, y = n.y, z = n.z;
    const irr = sh[0].mul(0.886227)
      .add(sh[1].mul(2.0 * 0.511664).mul(y)).add(sh[2].mul(2.0 * 0.511664).mul(z)).add(sh[3].mul(2.0 * 0.511664).mul(x))
      .add(sh[4].mul(2.0 * 0.429043).mul(x).mul(y)).add(sh[5].mul(2.0 * 0.429043).mul(y).mul(z))
      .add(sh[6].mul(z.mul(z).mul(0.743125).sub(0.247708))).add(sh[7].mul(2.0 * 0.429043).mul(x).mul(z))
      .add(sh[8].mul(0.429043).mul(x.mul(x).sub(y.mul(y))));
    return irr.max(vec3(0)).mul(gmin.w);
  };
  const irradiance = Fn(() => {
    const result = vec3(0).toVar();
    const weight = float(1).toVar();
    const width = local.gres.x.mul(local.gres.z);
    const size = visibility.zw;
    // Compute distance at the actual receiver. The normal bias belongs
    // only to the SH lookup, otherwise rotating a surface moves the seam.
    If(local.gres.w.greaterThan(0), () => {
      const edge = min(positionWorld.sub(local.gmin.xyz), local.gmax.xyz.sub(positionWorld)).toVar();
      const depth = min(edge.x, min(edge.y, edge.z));
      weight.assign(TSL.smoothstep(0, local.gres.w, depth));
    });
    If(local.gmin.w.greaterThan(0).and(weight.greaterThan(0)), () => {
      result.assign(sample(local, 0, size, visibility.x).mul(weight));
    });
    If(weight.lessThan(1).and(outer.gmin.w.greaterThan(0)), () => {
      result.addAssign(sample(outer, width, size, visibility.y).mul(float(1).sub(weight)));
    });
    return result;
  })();

  // a lighting part: one more LightingNode in the material's lightings. (The capture's material may
  // be a plain one the renderer turns into a node material by copying its own properties, so this is
  // an own property calling whatever came before: the prototype's, or another part's.)
  const prev = Object.prototype.hasOwnProperty.call(mat, 'setupMaterialLightings') ? mat.setupMaterialLightings : null;
  mat.setupMaterialLightings = function (builder) {
    const base = prev ? prev.call(this, builder) : Object.getPrototypeOf(this).setupMaterialLightings.call(this, builder);
    return [...base, new THREE.IrradianceNode(irradiance)];
  };
}
