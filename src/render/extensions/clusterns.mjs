// the "clusterns" shading part (cartwheel/shading.h, cartwheel/lighting.h): the clustered lights of a scene none of
// whose clustered lights casts a shadow. The same loop as "cluster" (cluster_part.mjs) without the shadow lookup, which
// such a scene never takes: the same light, and a program that holds fewer registers. Materials carry it in place of
// "cluster" while no clustered light of the scene casts a shadow.
import { apply as applyPart } from './cluster_part.mjs';
export const name = 'clusterns';
export const apply = (ctx) => applyPart(ctx, undefined, { shadows: false });
