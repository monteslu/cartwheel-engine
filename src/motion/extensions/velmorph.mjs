// Morph velocity uses r187's current position after morphing and skinning.
// A separate texture supplies last frame's local shape before skinning.
// Its rows are 1024 texels wide (VEL_INST_W in velocity.c).
export const name = 'velmorph';

export async function apply({ TSL, THREE, mat, props, sentinel, features }) {
  const { uniform, sharedUniformGroup, textureLoad, attribute, positionLocal, vertexIndex, instanceIndex,
    varying, vec4, mat4, ivec2, int } = TSL;
  const frame = sharedUniformGroup('velFrame', 0, THREE.NodeUpdateType.RENDER);
  function matrix(n, group) {
    const value = Array.from({length:16}, () => sentinel());
    const u = uniform(new THREE.Matrix4().fromArray(value)).setName(n);
    if (group) u.setGroup(group);
    props['ext.'+n] = {kind:'mat4',value};
    return u;
  }
  function texture(n) {
    const t = new THREE.DataTexture(new Float32Array(64), 8, 2, THREE.RGBAFormat, THREE.FloatType);
    t.name = 'ext.'+n;
    t.magFilter = t.minFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    return t;
  }
  const index = int(vertexIndex);
  let previous = textureLoad(texture('velMorph'), ivec2(index.mod(1024), index.div(1024))).xyz;
  const instanced = features.includes('instbig') || features.includes('inst');
  if (instanced || features.includes('skin')) {
    const value = [sentinel(), sentinel(), sentinel(), sentinel()];
    props['ext.velInfo'] = {kind:'vec4', value};
    const info = uniform(new THREE.Vector4(...value)).setName('velInfo');
    const transforms = texture(instanced ? 'velInst' : 'velBones'), width = int(info.x);
    const column = k => textureLoad(transforms, ivec2(k.mod(width), k.div(width)));
    const pose = k => mat4(column(k),column(k.add(1)),column(k.add(2)),column(k.add(3)));
    if (instanced) {
      const k = int(info.y).add(int(instanceIndex).mul(4));
      previous = pose(k).mul(vec4(previous, 1)).xyz;
    } else {
      const rest = matrix('velBind').mul(vec4(previous,1));
      const indices = attribute('skinIndex','uvec4'), weights = attribute('skinWeight','vec4');
      const joint = component => {
        const k = int(info.y).add(int(info.z)).add(int(indices[component]).mul(4));
        return pose(k).mul(rest).mul(weights[component]);
      };
      previous = joint('x').add(joint('y')).add(joint('z')).add(joint('w')).xyz;
    }
  }
  const now = matrix('velModel').mul(vec4(positionLocal, 1));
  const then = matrix('velPrevModel').mul(vec4(previous, 1));
  const a = varying(matrix('velViewProj',frame).mul(now), 'vVelNow');
  const b = varying(matrix('velPrevViewProj',frame).mul(then), 'vVelBefore');
  mat.outputNode = vec4(a.xy.div(a.w).sub(b.xy.div(b.w)).mul(0.5), 0, 1);
}
