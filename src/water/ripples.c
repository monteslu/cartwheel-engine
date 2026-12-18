/* Water3D's interactive ripple layer (cartwheel/water.h): a height field on a
 * grid over the water, stepped on the fixed clock, that splashes, wakes and
 * rain write into. The drawn water reads it as a half-float texture (red:
 * the ripple's height in metres, green: foam), so GL and WebGPU draw the same
 * thing and no compute is needed.
 *
 * A second, fine layer (collar_cells over a square collar_size wide, 4 cm cells by default) holds the collars,
 * the rings of bubbles where something stands through the surface (cw_water_collar): the grid's cells are far wider
 * than a leg. It is foam only (no wave equation), kept around the grid's follow point or cw_water_collar_follow's.
 *
 * The simulation is + - * and integer hashes only, in a fixed order, so every
 * host steps the same bits. The ripple height is for looks: bodies float on
 * the Gerstner and optional spectral waves (cw_water_height_at), so gameplay never depends on
 * the grid's resolution or the quality preset. */
#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "cartwheel/math.h"
#include "cartwheel/particles.h"
#include "cartwheel/render3d.h"
#include "cartwheel/platform.h"
#include "cartwheel/quality.h"
#include "cartwheel/water.h"
#include "water_internal.h"
#include "render/quality_internal.h"

#define SPONGE 6

static uint16_t to_half_signed(float f) {
  uint32_t x;
  memcpy(&x, &f, 4);
  uint32_t sign = (x >> 16) & 0x8000u, mant = x & 0x7fffffu;
  int e = (int)((x >> 23) & 0xffu) - 127 + 15;
  if (e >= 31) return (uint16_t)(sign | 0x7bffu);
  if (e <= 0) {
    if (e < -10) return (uint16_t)sign;
    mant |= 0x800000u;
    return (uint16_t)(sign | (mant >> (14 - e)));
  }
  uint32_t h = ((uint32_t)e << 10) | (mant >> 13), rem = mant & 0x1fffu;
  if (rem > 0x1000u || (rem == 0x1000u && (h & 1))) h++;
  return (uint16_t)(sign | h);
}

/* the grid's size: cells along the longer side of the ripple area, the quality
 * scaling them (Low a half) */
static bool dims(const water3d *d, int *nx, int *nz, float *ax, float *az) {
  int n = d->ripple_cells;
  if (n < 4) return false;
  int q = cw__quality_effects(); /* src/render/quality.c */
  if (q <= CW_QUALITY_LOW) n /= 2; /* (Very Low as Low: a coarser grid loses the wakes, the ripples' point there) */
  else if (q == CW_QUALITY_MEDIUM) n = n * 3 / 4;
  if (n < 8) n = 8;
  if (n > 512) n = 512;
  float sx = d->ripple_size[0] > 0.01f ? d->ripple_size[0] : d->size[0];
  float sz = d->ripple_size[1] > 0.01f ? d->ripple_size[1] : d->size[1];
  if (sx < 0.01f) sx = 0.01f;
  if (sz < 0.01f) sz = 0.01f;
  *nx = sx >= sz ? n : (int)ceilf((float)n * sx / sz);
  *nz = sz >= sx ? n : (int)ceilf((float)n * sz / sx);
  if (*nx < 4) *nx = 4;
  if (*nz < 4) *nz = 4;
  *ax = sx, *az = sz;
  return true;
}

static void fine_free(water3d *d) {
  struct water_fine *g = &d->fine;
  cw_free(g->c);
  if (g->tex) t3_release(g->tex);
  memset(g, 0, sizeof *g);
}

static void coarse_free(water3d *d) {
  cw_free(d->rip_h);
  cw_free(d->rip_v);
  cw_free(d->rip_f);
  cw_free(d->rip_depth);
  d->rip_depth = NULL;
  if (d->rip_tex) t3_release(d->rip_tex);
  d->rip_h = d->rip_v = d->rip_f = NULL;
  d->rip_tex = NULL;
  d->rip_nx = d->rip_nz = 0;
}

void cw__ripples_free(water3d *d) {
  fine_free(d);
  coarse_free(d);
}

static void alloc_grid(water3d *d, int nx, int nz, float ax, float az) {
  coarse_free(d);
  size_t n = (size_t)nx * (size_t)nz;
  d->rip_h = cw_calloc(n, sizeof(float), CW_MEM_RENDER);
  d->rip_v = cw_calloc(n, sizeof(float), CW_MEM_RENDER);
  d->rip_f = cw_calloc(n, sizeof(float), CW_MEM_RENDER);
  d->rip_nx = nx, d->rip_nz = nz;
  d->rip_ax = ax, d->rip_az = az;
  d->rip_awake = true; /* the first upload writes the empty field */
  d->rip_upload = true;
  d->rip_cells_built = d->ripple_cells;
  d->rip_quality = cw__quality_effects();
  d->rip_tex = t3_data_texture_new_typed(nx, nz, NULL, T3_HALF_FLOAT_TYPE);
  d->rip_tex->mag_filter = T3_LINEAR;
  d->rip_tex->min_filter = T3_LINEAR;
  d->rip_tex->wrap_s = d->rip_tex->wrap_t = T3_CLAMP_TO_EDGE;
}

/* world (x, z) to the grid's continuous cell coordinates (false: off the grid) */
static bool to_cell(cw_node n, const water3d *d, float x, float z, float *cx, float *cz) {
  t3_mat4 inv;
  t3_mat4_invert(&inv, cw_node3d_global_transform(n));
  t3_vec3 p = t3_vec3_apply_mat4((t3_vec3){ x, 0, z }, &inv);
  float u = (p.x - d->ripple_center[0]) / d->rip_ax + 0.5f, v = (p.z - d->ripple_center[1]) / d->rip_az + 0.5f;
  *cx = u * (float)d->rip_nx - 0.5f;
  *cz = v * (float)d->rip_nz - 0.5f;
  return true;
}

/* a smooth round dent in a field of nx x nz cells of cwx x cwz metres: depth metres at the centre, radius metres,
 * foam 0..1 (false: nothing of it on the field) */
static bool stamp_field(float *h, float *fo, int nx, int nz, float cwx, float cwz, float cx, float cz, float radius, float depth, float foam) {
  float rx = radius / cwx, rz = radius / cwz;
  int i0 = (int)floorf(cx - rx), i1 = (int)ceilf(cx + rx), j0 = (int)floorf(cz - rz), j1 = (int)ceilf(cz + rz);
  if (i1 < 0 || j1 < 0 || i0 >= nx || j0 >= nz) return false;
  if (i0 < 1) i0 = 1;
  if (j0 < 1) j0 = 1;
  if (i1 > nx - 2) i1 = nx - 2;
  if (j1 > nz - 2) j1 = nz - 2;
  for (int j = j0; j <= j1; j++)
    for (int i = i0; i <= i1; i++) {
      float dx = ((float)i - cx) / rx, dz = ((float)j - cz) / rz;
      float q = dx * dx + dz * dz;
      if (q >= 1.0f) continue;
      float w = (1.0f - q) * (1.0f - q);
      size_t k = (size_t)j * (size_t)nx + (size_t)i;
      h[k] -= depth * w;
      float f = foam * w;
      if (f > fo[k]) fo[k] = f;
    }
  return true;
}
static void stamp(water3d *d, float cx, float cz, float radius, float depth, float foam) {
  if (!d->rip_h) return;
  if (stamp_field(d->rip_h, d->rip_f, d->rip_nx, d->rip_nz, d->rip_ax / (float)d->rip_nx, d->rip_az / (float)d->rip_nz, cx, cz, radius, depth, foam))
    d->rip_awake = true;
}

/* world (x, z) to water-local (x, z) */
static void to_local(cw_node n, float x, float z, float *lx, float *lz) {
  t3_mat4 inv;
  t3_mat4_invert(&inv, cw_node3d_global_transform(n));
  t3_vec3 p = t3_vec3_apply_mat4((t3_vec3){ x, 0, z }, &inv);
  *lx = p.x, *lz = p.z;
}
/* the fine layer's cell coordinates of water-local (x, z) */
static void fine_cell(const struct water_fine *g, float lx, float lz, float *cx, float *cz) {
  *cx = (lx - g->cx) / g->cell + 0.5f * (float)g->n - 0.5f;
  *cz = (lz - g->cz) / g->cell + 0.5f * (float)g->n - 0.5f;
}

/* a pcg-style integer hash, then a float in [0, 1) */
static uint32_t hash(uint32_t v) {
  v = v * 747796405u + 2891336453u;
  uint32_t w = ((v >> ((v >> 28u) + 4u)) ^ v) * 277803737u;
  return (w >> 22u) ^ w;
}
static float unit(uint32_t h) { return (float)(h >> 8) * (1.0f / 16777216.0f); }

/* Finite, expanding jet. At each cross section the speed falls as the
 * radius grows, keeping the axial momentum flux approximately constant.
 * Tangential speed vanishes on the axis. */
typedef struct jet_axis { float x, z, speed; } jet_axis;

static bool axis_of(const cw_propeller_jet *j, jet_axis *a) {
  if (!j || !isfinite(j->x) || !isfinite(j->z) || !(j->radius >= 0.01f && j->radius <= 100) ||
      !(j->depth >= 0 && j->depth <= 1e4f) || !(fabsf(j->swirl) <= 1)) return false;
  float speed = sqrtf(j->vx*j->vx + j->vz*j->vz);
  if (!(speed > 0 && speed <= 200)) return false;
  *a = (jet_axis){j->vx/speed, j->vz/speed, speed};
  return true;
}

static t3_vec3 jet_flow(const cw_propeller_jet *j, jet_axis a, float dx, float dz, float depth) {
  float s = a.x*dx + a.z*dz;
  if (!(s >= 0 && s < 24*j->radius)) return (t3_vec3){0};
  float radius = j->radius + s*0.18f;
  float side = (a.x*dz - a.z*dx)/radius, up = (j->depth-depth)/radius;
  float r2 = side*side + up*up;
  if (!(r2 < 1)) return (t3_vec3){0};
  float speed = a.speed * (j->radius/radius) * (1-r2)*(1-r2) * (1-cw_smoothstep(16,24,s/j->radius));
  float roll = speed*j->swirl*j->radius/radius;
  return (t3_vec3){a.x*speed + a.z*up*roll, side*roll, a.z*speed - a.x*up*roll};
}

t3_vec3 cw_water_jet_velocity(const cw_propeller_jet *jet, float x, float z, float depth) {
  jet_axis a;
  if (!axis_of(jet, &a) || !(depth >= 0)) return (t3_vec3){0};
  return jet_flow(jet, a, x-jet->x, z-jet->z, depth);
}

static void transfer(water3d *d, int x, int z, float fx, float fz) {
  int nx=d->rip_nx, nz=d->rip_nz, k=z*nx+x;
  int i = x+(fx > 0 ? 1 : -1), b = z+(fz > 0 ? 1 : -1);
  if (i > 0 && i < nx-1) {
    d->rip_h[k] -= fabsf(fx);
    d->rip_h[z*nx+i] += fabsf(fx);
  }
  if (b > 0 && b < nz-1) {
    d->rip_h[k] -= fabsf(fz);
    d->rip_h[b*nx+x] += fabsf(fz);
  }
}

bool cw_waterfall_evaluate(const cw_waterfall *f, cw_waterfall_impact *out) {
  if (!f || !out || !isfinite(f->lip.x) || !isfinite(f->lip.z) ||
      !(f->width>=0.01f && f->width<=100) || !(f->discharge>=0 && f->discharge<=10000) ||
      !(fabsf(f->wind_x)<=200 && fabsf(f->wind_z)<=200)) return false;
  float drop=f->lip.y-f->pool_y, speed2=f->vx*f->vx+f->vz*f->vz;
  if (!(drop>0 && drop<=1000 && speed2>=0.0001f && speed2<=40000)) return false;
  float flight=sqrtf(2*drop/9.81f), down=9.81f*flight;
  float thickness=f->discharge/(f->width*sqrtf(speed2+down*down));
  /* Rebound and entrainment are visual estimates. Thin sheets lose
   * more of their energy to breakup before they reach the pool. */
  float rebound=down*sqrtf(thickness/(thickness+0.035f));
  *out=(cw_waterfall_impact){
    .center={f->lip.x+flight*f->vx,f->pool_y,f->lip.z+flight*f->vz},
    .velocity={f->vx,-down,f->vz}, .flight=flight, .thickness=thickness,
    .spray_speed=fminf(18,0.44f*rebound), .mist_speed=fminf(6,0.19f*rebound)
  };
  return true;
}

static void plume(cw_node node, t3_vec3 center, float radius, t3_vec3 direction, float speed, t3_vec3 gravity) {
  if (!cw_node_is(node,"GPUParticles3D")) return;
  cw_node_set(node,"emitting",cw_val_bool(speed>0));
  if (!(speed>0)) return;
  cw_node3d_set_position(node,center);
  cw_node_set(node,"emission_radius",cw_val_float(radius));
  cw_node_set(node,"direction",cw_val_vec3(direction.x,direction.y,direction.z));
  cw_node_set(node,"speed_min",cw_val_float(0.2f*speed));
  cw_node_set(node,"speed_max",cw_val_float(speed));
  cw_node_set(node,"gravity",cw_val_vec3(gravity.x,gravity.y,gravity.z));
}

void cw_waterfall_step(cw_node water, const cw_waterfall *f, cw_node spray, cw_node mist) {
  cw_waterfall_impact hit;
  water3d *d=cw__water_data(water);
  if (!d || !cw_waterfall_evaluate(f,&hit)) return;
  float speed=sqrtf(f->vx*f->vx+f->vz*f->vz), ax=f->vx/speed, az=f->vz/speed;
  uint32_t seed=hash((uint32_t)cw_tree_tick(cw_node_tree(water)) ^ f->seed);
  /* Sample the width on each emission tick. Existing world-space
   * droplets keep their own trajectories when the emitter moves. */
  float radius=CW_CLAMP(0.18f+3*hit.thickness,0.18f,1.6f);
  float side=(unit(seed)-0.5f)*f->width;
  t3_vec3 p={hit.center.x-az*side,hit.center.y,hit.center.z+ax*side};
  plume(spray,p,radius,(t3_vec3){0.18f*ax,1,0.18f*az},hit.spray_speed,(t3_vec3){0,-9.81f,0});
  plume(mist,hit.center,fminf(2.5f,0.23f*f->width+radius*0.5f),
        (t3_vec3){0.25f*ax,1,0.25f*az},hit.mist_speed,(t3_vec3){0.5f*f->wind_x,-0.65f,0.5f*f->wind_z});
  if (!d->rip_h || !f->discharge) return;
  int nx=d->rip_nx, nz=d->rip_nz;
  float cx,cz;
  to_cell(water,d,hit.center.x,hit.center.z,&cx,&cz);
  const t3_mat4 *m=cw_node3d_global_transform(water);
  float xx=m->e[0]*d->rip_ax/nx, xz=m->e[2]*d->rip_ax/nx;
  float zx=m->e[8]*d->rip_az/nz, zz=m->e[10]*d->rip_az/nz;
  float det=xx*zz-xz*zx;
  if (!(fabsf(det)>1e-10f && isfinite(det) && isfinite(cx) && isfinite(cz))) return;
  float reach=0.5f*f->width+radius;
  float rx=reach*(fabsf(zz)+fabsf(zx))/fabsf(det), rz=reach*(fabsf(xx)+fabsf(xz))/fabsf(det);
  int x0=(int)CW_CLAMP(cx-rx,1,nx-2), x1=(int)CW_CLAMP(cx+rx+1,1,nx-2);
  int z0=(int)CW_CLAMP(cz-rz,1,nz-2), z1=(int)CW_CLAMP(cz+rz+1,1,nz-2);
  float strength=hit.spray_speed*0.17f, dt=(float)cw_fixed_dt();
  for (int j=z0;j<=z1;j++) for (int i=x0;i<=x1;i++) {
    float x=(i-cx)*xx+(j-cz)*zx, z=(i-cx)*xz+(j-cz)*zz;
    float along=ax*x+az*z, edge=fmaxf(0,fabsf(ax*z-az*x)-0.5f*f->width);
    float q=(along*along+edge*edge)/(radius*radius);
    if (!(q<1)) continue;
    int k=j*nx+i;
    float churn=unit(hash(seed^(uint32_t)k));
    float w=strength*(1-q)*(1-q)*(0.35f+1.3f*churn);
    /* Push away from the line on both sides. Pair every debit with
     * an equal credit, even where the follow window clips the sheet. */
    float push=(along>=0 ? 1 : -1)*fminf(0.025f,w*dt);
    float u=(zz*ax-zx*az)/det, v=(xx*az-xz*ax)/det;
    float norm=fabsf(u)+fabsf(v);
    if (!(norm>0 && isfinite(norm))) continue;
    transfer(d,i,j,push*(u/norm),push*(v/norm));
    d->rip_f[k]=fmaxf(d->rip_f[k],fminf(1,1.8f*w));
    d->rip_awake=true;
  }
}

void cw_water_propeller(cw_node water, const cw_propeller_jet *jet, float foam) {
  water3d *d = cw__water_data(water);
  jet_axis a;
  if (!d || !d->rip_h || !axis_of(jet, &a) || !isfinite(foam)) return;
  int nx = d->rip_nx, nz = d->rip_nz;
  float cx, cz;
  to_cell(water, d, jet->x, jet->z, &cx, &cz);
  const t3_mat4 *m = cw_node3d_global_transform(water);
  float xx = m->e[0]*d->rip_ax/nx, xz = m->e[2]*d->rip_ax/nx;
  float zx = m->e[8]*d->rip_az/nz, zz = m->e[10]*d->rip_az/nz;
  float det = xx*zz-xz*zx;
  if (!(fabsf(det) > 1e-10f && isfinite(cx) && isfinite(cz))) return;
  float reach = jet->radius * 25;
  float rx = reach * (fabsf(zz)+fabsf(zx))/fabsf(det);
  float rz = reach * (fabsf(xx)+fabsf(xz))/fabsf(det);
  int x0 = (int)CW_CLAMP(cx-rx,1,nx-2), x1 = (int)CW_CLAMP(cx+rx+1,1,nx-2);
  int z0 = (int)CW_CLAMP(cz-rz,1,nz-2), z1 = (int)CW_CLAMP(cz+rz+1,1,nz-2);
  uint32_t seed = hash((uint32_t)cw_tree_tick(cw_node_tree(water)) ^ jet->seed);
  float dt = (float)cw_fixed_dt();
  for (int z = z0; z <= z1; z++) for (int x = x0; x <= x1; x++) {
    float dx = (x-cx)*xx + (z-cz)*zx, dz = (x-cx)*xz + (z-cz)*zz;
    t3_vec3 flow = jet_flow(jet, a, dx, dz, 0);
    float speed = flow.x*a.x + flow.z*a.z;
    if (!(speed > 0)) continue;
    int k = z*nx+x;
    /* Transfer water to downstream neighbours in pairs. No net height
     * injection, even near the edge of the interactive field. */
    float churn = 0.6f + unit(hash(seed ^ (uint32_t)k))*0.8f;
    float gain = CW_MIN(0.04f, 0.16f*jet->radius)*dt*churn/det;
    float fx = CW_CLAMP((zz*flow.x-zx*flow.z)*gain,-0.02f,0.02f);
    float fz = CW_CLAMP((xx*flow.z-xz*flow.x)*gain,-0.02f,0.02f);
    transfer(d,x,z,fx,fz);
    float bubbles = CW_CLAMP(foam*speed*churn*0.22f,0,1);
    d->rip_f[k] = fmaxf(d->rip_f[k],bubbles);
    d->rip_awake = true;
  }
}

/* the pool of splash particle emitters (the children of splash_fx): one is
 * moved to the splash and restarted */
static void splash_fx(cw_node n, water3d *d, float x, float y, float z) {
  if (!d->splash_fx || !*d->splash_fx) return;
  cw_node root = cw_node_get(n, d->splash_fx);
  if (!cw_node_valid(root)) return;
  int kids = cw_node_child_count(root);
  cw_node e = root;
  if (kids > 0) e = cw_node_child(root, (int)(d->fx_next++ % (uint32_t)kids));
  if (!cw_node_is(e, "GPUParticles3D")) return;
  cw_node3d_set_position(e, (t3_vec3){ x, y, z });
  cw_particles_restart(e);
  cw_node_set(e, "emitting", cw_val_bool(true));
}

void cw_water_splash(cw_node water, float x, float z, float radius, float depth, float foam) {
  water3d *d = cw__water_data(water);
  if (!d || !d->rip_h) return;
  float cx, cz;
  to_cell(water, d, x, z, &cx, &cz);
  stamp(d, cx, cz, radius > 0.05f ? radius : 0.05f, depth, foam);
  /* the particles: only a splash that is a splash */
  if (depth >= d->splash_fx_min) {
    cw_water_sample s;
    double t = cw_water_time(water);
    cw_water_sample_at(water, x, z, t, &s);
    splash_fx(water, d, x, s.height, z);
  }
}

void cw_water_wake(cw_node water, float x, float z, float vx, float vz, float radius, float depth, float foam) {
  water3d *d = cw__water_data(water);
  if (!d || !d->rip_h) return;
  float dt = (float)cw_fixed_dt();
  float cx, cz;
  /* two dents along the path the body swept this tick, so a fast body leaves a continuous trough */
  for (int k = 0; k < 2; k++) {
    float back = 0.5f * (float)k * dt;
    to_cell(water, d, x - vx * back, z - vz * back, &cx, &cz);
    stamp(d, cx, cz, radius > 0.05f ? radius : 0.05f, depth, foam);
  }
}

void cw_water_collar(cw_node water, float x, float z, float radius, float vx, float vz, float foam) {
  water3d *d = cw__water_data(water);
  if (!d || !d->fine.c) return;
  struct water_fine *g = &d->fine;
  if (radius < 0.005f) radius = 0.005f;
  float lx, lz, cx, cz;
  to_local(water, x, z, &lx, &lz);
  fine_cell(g, lx, lz, &cx, &cz);
  /* the ring: from the object's side out to a width that grows with its size (a leg 7 cm, a hull 13 to 20 cm) and with
   * its speed; its bubbles thin round a still object (a meniscus, a few per cent brighter) and thick round a moving one,
   * thickest ahead of it. Foam only: the ring adds no water (held at a height each tick it would pour water in, and the
   * swell round a held leg would rise without end); a moving body's bow wave and trough are its wake's */
  float sp = sqrtf(vx * vx + vz * vz), ux = sp > 0.01f ? vx / sp : 0, uz = sp > 0.01f ? vz / sp : 0;
  float width = 0.06f + 0.12f * radius + 0.05f * (sp < 4.0f ? sp : 4.0f);
  float fo = foam * (0.45f + 0.55f * (sp < 2.0f ? sp * 0.5f : 1.0f));
  float r1 = (radius + width) / g->cell;
  int i0 = (int)floorf(cx - r1), i1 = (int)ceilf(cx + r1), j0 = (int)floorf(cz - r1), j1 = (int)ceilf(cz + r1);
  if (i1 < 1 || j1 < 1 || i0 > g->n - 2 || j0 > g->n - 2) return;
  if (i0 < 1) i0 = 1;
  if (j0 < 1) j0 = 1;
  if (i1 > g->n - 2) i1 = g->n - 2;
  if (j1 > g->n - 2) j1 = g->n - 2;
  for (int j = j0; j <= j1; j++)
    for (int i = i0; i <= i1; i++) {
      float dx = ((float)i - cx) * g->cell, dz = ((float)j - cz) * g->cell;
      float r = sqrtf(dx * dx + dz * dz);
      if (r >= radius + width) continue;
      /* across the ring: 0 at the object's side, 1 at its outer edge; the bump peaks a third of the way out */
      float t = r < radius ? 0.0f : (r - radius) / width;
      float w = t < 0.33f ? 0.4f + 0.6f * (t / 0.33f) : 1.0f - (t - 0.33f) / 0.67f;
      w = w * w * (3.0f - 2.0f * w);
      float ahead = r > 0.001f ? (dx * ux + dz * uz) / r : 0; /* 1 ahead, -1 behind */
      size_t k = (size_t)j * (size_t)g->n + (size_t)i;
      float ff = fo * w * (1.0f + 0.3f * ahead * (sp < 2.0f ? sp * 0.5f : 1.0f));
      if (ff > g->c[k]) g->c[k] = ff;
    }
  g->awake = true;
}

float cw_water_ripple_at(cw_node water, float x, float z) {
  water3d *d = cw__water_data(water);
  if (!d || !d->rip_h) return 0;
  float cx, cz;
  to_cell(water, d, x, z, &cx, &cz);
  int i = (int)floorf(cx), j = (int)floorf(cz);
  float fx = cx - (float)i, fz = cz - (float)j;
  if (i < 0 || j < 0 || i >= d->rip_nx - 1 || j >= d->rip_nz - 1) return 0;
  const float *h = d->rip_h + (size_t)j * (size_t)d->rip_nx + (size_t)i;
  int w = d->rip_nx;
  float a = h[0] + (h[1] - h[0]) * fx, b = h[w] + (h[w + 1] - h[w]) * fx;
  return a + (b - a) * fz;
}

uint32_t cw_water_ripple_hash(cw_node water) {
  water3d *d = cw__water_data(water);
  if (!d || !d->rip_h) return 0;
  size_t n = (size_t)d->rip_nx * (size_t)d->rip_nz;
  uint32_t h = CW_HASH32_INIT;
  h = cw_hash32(d->rip_h, n * sizeof(float), h);
  h = cw_hash32(d->rip_f, n * sizeof(float), h);
  if (d->fine.c) {
    size_t m = (size_t)d->fine.n * (size_t)d->fine.n;
    h = cw_hash32(d->fine.c, m * sizeof(float), h);
  }
  return h;
}

/* shift a field by (sx, sz) whole cells: the cell that was at (i + sx, j + sz) is now at (i, j), cells coming in flat */
static void shift_field(float *f, int nx, int nz, int sx, int sz) {
  if (abs(sx) >= nx || abs(sz) >= nz) {
    memset(f, 0, (size_t)nx * (size_t)nz * sizeof(float));
    return;
  }
  int cols = nx - abs(sx);
  /* rows walked so nothing is read after it is written */
  for (int jj = 0; jj < nz; jj++) {
    int j = sz >= 0 ? jj : nz - 1 - jj;
    float *dst = f + (size_t)j * (size_t)nx;
    int src_j = j + sz;
    if (src_j < 0 || src_j >= nz) {
      memset(dst, 0, (size_t)nx * sizeof(float));
      continue;
    }
    const float *src = f + (size_t)src_j * (size_t)nx;
    if (sx >= 0) {
      memmove(dst, src + sx, (size_t)cols * sizeof(float));
      memset(dst + cols, 0, (size_t)(nx - cols) * sizeof(float));
    } else {
      memmove(dst - sx, src, (size_t)cols * sizeof(float));
      memset(dst, 0, (size_t)(nx - cols) * sizeof(float));
    }
  }
}

static void fine_follow(water3d *d, float lx, float lz) {
  struct water_fine *g = &d->fine;
  if (!g->c) return;
  int sx = (int)floorf((lx - g->cx) / g->cell + 0.5f), sz = (int)floorf((lz - g->cz) / g->cell + 0.5f);
  if (!sx && !sz) return;
  shift_field(g->c, g->n, g->n, sx, sz);
  g->cx += (float)sx * g->cell, g->cz += (float)sz * g->cell;
  g->upload = true;
}

void cw_water_collar_follow(cw_node water, float x, float z) {
  water3d *d = cw__water_data(water);
  if (!d || !d->fine.c) return;
  float lx, lz;
  to_local(water, x, z, &lx, &lz);
  fine_follow(d, lx, lz);
  d->fine.own = true;
}

void cw_water_ripple_follow(cw_node water, float x, float z) {
  water3d *d = cw__water_data(water);
  if (!d) return;
  if (d->fine.c && !d->fine.own) {
    float lx, lz;
    to_local(water, x, z, &lx, &lz);
    fine_follow(d, lx, lz);
  }
  if (!d->rip_h) return;
  t3_mat4 inv;
  t3_mat4_invert(&inv, cw_node3d_global_transform(water));
  t3_vec3 p = t3_vec3_apply_mat4((t3_vec3){ x, 0, z }, &inv);
  float cell_x = d->rip_ax / (float)d->rip_nx, cell_z = d->rip_az / (float)d->rip_nz;
  /* whole cells only, so the field stays in step with the world */
  int sx = (int)floorf((p.x - d->ripple_center[0]) / cell_x + 0.5f), sz = (int)floorf((p.z - d->ripple_center[1]) / cell_z + 0.5f);
  if (!sx && !sz) return;
  shift_field(d->rip_h, d->rip_nx, d->rip_nz, sx, sz);
  shift_field(d->rip_v, d->rip_nx, d->rip_nz, sx, sz);
  shift_field(d->rip_f, d->rip_nx, d->rip_nz, sx, sz);
  d->ripple_center[0] += (float)sx * cell_x;
  d->ripple_center[1] += (float)sz * cell_z;
  d->rip_upload = true;
}

/* one fixed tick of a field's wave equation, foam spread and fade (the field's cell size cell): its energy left */
/* Sample the live river opening or the last complete rectangular floor.
 * The field may move independently of the water node. */
static void ripple_depths(water3d *d) {
  int nx = d->rip_nx, nz = d->rip_nz;
  if (!d->shallow_ripples || (!d->river && (!d->floor_depth || d->floor_map_size < 2))) {
    if (d->rip_depth) cw_free(d->rip_depth);
    d->rip_depth = NULL;
    return;
  }
  if (!d->rip_depth) d->rip_depth = cw_alloc((size_t)nx*nz*sizeof(float), CW_MEM_RENDER);
  for (int j = 0; j < nz; j++) {
    float z = d->ripple_center[1] + ((j+0.5f)/nz-0.5f)*d->rip_az;
    for (int i = 0; i < nx; i++) {
      float x = d->ripple_center[0] + ((i+0.5f)/nx-0.5f)*d->rip_ax;
      float depth = 0;
      if (d->river) depth = cw__river_aperture(d, x, z);
      else {
        float u = x/CW_MAX(0.01f,d->size[0])+0.5f, v = z/CW_MAX(0.01f,d->size[1])+0.5f;
        if (u >= 0 && u < 1 && v >= 0 && v < 1)
          depth = d->floor_depth[(int)(v*d->floor_nz)*d->floor_n + (int)(u*d->floor_n)];
      }
      int k = j*nx+i;
      d->rip_depth[k] = depth;
      if (depth <= 0) d->rip_h[k] = d->rip_v[k] = d->rip_f[k] = 0;
    }
  }
}

/* Symmetric face coefficient for div(g depth grad(height)). The shallower
 * side controls the face so land and closed obstacles reflect the wave. */
static float face(float a, float b, float max_speed2) {
  return fminf(max_speed2, 9.81f*fminf(a,b));
}

static float step_field(const water3d *d, float *h, float *v, float *f, int nx, int nz, float cell) {
  float dt = (float)cw_fixed_dt();
  /* wave equation: v += K lap(h); damp; h += v. K = (c dt / dx)^2, kept under the stability limit */
  float c = d->ripple_speed;
  float kk = (c * dt / cell) * (c * dt / cell);
  if (kk > 0.4f) kk = 0.4f;
  float damp = 1.0f - d->ripple_damping * dt;
  if (damp < 0) damp = 0;
  float fdecay = 1.0f - d->foam_fade * dt;
  if (fdecay < 0) fdecay = 0;
  float energy = 0;
  const float *depth = d->rip_depth;
  float dx = d->rip_ax/nx, dz = d->rip_az/nz;
  float kx = (dt/dx)*(dt/dx), kz = (dt/dz)*(dt/dz);
  float max_speed2 = fminf(c*c,0.8f/(kx+kz));
  if (d->foam_spread > 0) {
    /* foam widens as it fades: a wake's trail opens behind a boat. Diffusion, one sweep in a fixed order. */
    float sp = d->foam_spread * dt / cell;
    float kf = sp * sp + sp * 0.25f;
    if (kf > 0.2f) kf = 0.2f;
    for (int j = 1; j < nz - 1; j++)
      for (int i = 1; i < nx - 1; i++) {
        size_t k = (size_t)j * (size_t)nx + (size_t)i;
        if (depth && depth[k] <= 0) continue;
        f[k] += kf * (f[k - 1] + f[k + 1] + f[k - (size_t)nx] + f[k + (size_t)nx] - 4.0f * f[k]);
      }
  }
  for (int j = 1; j < nz - 1; j++)
    for (int i = 1; i < nx - 1; i++) {
      size_t k = (size_t)j * (size_t)nx + (size_t)i;
      if (depth) {
        float a = depth[k];
        if (a <= 0) continue;
        float fx = face(a,depth[k-1],max_speed2)*(h[k-1]-h[k]) + face(a,depth[k+1],max_speed2)*(h[k+1]-h[k]);
        float fz = face(a,depth[k-nx],max_speed2)*(h[k-nx]-h[k]) + face(a,depth[k+nx],max_speed2)*(h[k+nx]-h[k]);
        v[k] = (v[k] + kx*fx + kz*fz)*damp;
        continue;
      }
      float lap = h[k - 1] + h[k + 1] + h[k - (size_t)nx] + h[k + (size_t)nx] - 4.0f * h[k];
      v[k] = (v[k] + kk * lap) * damp;
    }
  for (int j = 0; j < nz; j++)
    for (int i = 0; i < nx; i++) {
      size_t k = (size_t)j * (size_t)nx + (size_t)i;
      int m = i < j ? i : j;
      int m2 = (nx - 1 - i) < (nz - 1 - j) ? (nx - 1 - i) : (nz - 1 - j);
      if (m2 < m) m = m2;
      float s = 1.0f;
      if (m < SPONGE) s = m == 0 ? 0.0f : 0.55f + 0.45f * ((float)m / (float)SPONGE);
      h[k] = (h[k] + v[k]) * s;
      v[k] *= s;
      if (depth && depth[k] > 0) {
        /* Limit crest-to-trough height to 78% of local depth and turn
         * excess crest energy into short-lived foam. */
        float limit = 0.39f*depth[k];
        if (fabsf(h[k]) > limit) {
          if (h[k] > 0) f[k] = fmaxf(f[k], d->breaker_foam*fminf(1, (h[k]-limit)/fmaxf(0.001f, limit)));
          h[k] = CW_CLAMP(h[k],-limit,limit);
          v[k] *= 0.35f;
        }
      }
      f[k] *= fdecay;
      float a = h[k] < 0 ? -h[k] : h[k];
      energy += a + (v[k] < 0 ? -v[k] : v[k]) + f[k];
    }
  return energy;
}

/* the fine layer: made, remade or freed as its properties and the quality ask (off at effects Low and under) */
static void fine_dims(water3d *d) {
  struct water_fine *g = &d->fine;
  int q = cw__quality_effects();
  int n = q <= CW_QUALITY_LOW ? 0 : d->collar_cells;
  if (n > 512) n = 512;
  if (n < 16 || d->collar_size < 0.1f) {
    if (g->c) fine_free(d);
    return;
  }
  if (g->c && g->built == d->collar_cells && g->quality == q && g->cell == d->collar_size / (float)n) return;
  float cx = g->c ? g->cx : d->ripple_center[0], cz = g->c ? g->cz : d->ripple_center[1];
  bool own = g->own;
  fine_free(d);
  g->own = own;
  size_t m = (size_t)n * (size_t)n;
  g->c = cw_calloc(m, sizeof(float), CW_MEM_RENDER);
  g->n = n, g->built = d->collar_cells, g->quality = q;
  g->cell = d->collar_size / (float)n;
  g->cx = cx, g->cz = cz;
  g->awake = g->upload = true;
  g->tex = t3_data_texture_new_typed(n, n, NULL, T3_HALF_FLOAT_TYPE);
  g->tex->mag_filter = T3_LINEAR;
  g->tex->min_filter = T3_LINEAR;
  g->tex->wrap_s = g->tex->wrap_t = T3_CLAMP_TO_EDGE;
}

/* one fixed tick: rain, then the wave equation */
void cw__ripples_step(cw_node n, water3d *d, uint32_t tick) {
  fine_dims(d);
  if (d->fine.c && d->fine.awake) {
    /* a collar's bubbles fade as foam does when they are no longer stamped (no spread: they hug what made them) */
    struct water_fine *g = &d->fine;
    float fdecay = 1.0f - d->foam_fade * (float)cw_fixed_dt(), e = 0;
    if (fdecay < 0) fdecay = 0;
    for (int k = 0; k < g->n * g->n; k++) g->c[k] *= fdecay, e += g->c[k];
    g->upload = true;
    if (e < 1e-4f) {
      memset(g->c, 0, (size_t)g->n * (size_t)g->n * sizeof(float));
      g->awake = false;
    }
  }
  int nx, nz;
  float ax, az;
  if (!dims(d, &nx, &nz, &ax, &az)) {
    if (d->rip_h) coarse_free(d);
    return;
  }
  if (!d->rip_h || d->rip_nx != nx || d->rip_nz != nz || d->rip_ax != ax || d->rip_az != az) alloc_grid(d, nx, nz, ax, az);
  float dt = (float)cw_fixed_dt();
  /* rain: drops per second over the whole area, positions from a hash of the tick */
  if (d->rain > 0) {
    d->rain_acc += d->rain * dt;
    uint32_t k = 0;
    while (d->rain_acc >= 1.0f && k < 64) {
      d->rain_acc -= 1.0f;
      uint32_t h = hash(tick * 2654435761u + k * 40503u + 12345u);
      float cx = unit(h) * (float)nx, cz = unit(hash(h ^ 0x9e3779b9u)) * (float)nz;
      float amt = 0.5f + unit(hash(h + 77u));
      stamp(d, cx, cz, d->rain_size * amt, d->rain_strength * amt, 0.0f);
      k++;
    }
  }
  if (!d->rip_awake) return;
  float *h = d->rip_h, *v = d->rip_v, *f = d->rip_f;
  ripple_depths(d);
  float energy = step_field(d, h, v, f, nx, nz, ax / (float)nx);
  /* asleep when the field is flat: the next upload writes the last (empty) frame, then no more */
  if (energy < 1e-6f * (float)(nx * nz)) {
    memset(h, 0, (size_t)nx * (size_t)nz * sizeof(float));
    memset(v, 0, (size_t)nx * (size_t)nz * sizeof(float));
    memset(f, 0, (size_t)nx * (size_t)nz * sizeof(float));
    d->rip_awake = false;
    d->rip_upload = true;
  } else {
    d->rip_upload = true;
  }
  (void)n;
}

static void upload_field(t3_texture *t, const float *h, const float *f, size_t n) {
  uint16_t *p = (uint16_t *)t->pixels;
  for (size_t k = 0; k < n; k++) {
    p[k * 4] = to_half_signed(h[k]);
    p[k * 4 + 1] = to_half_signed(f[k] > 1.0f ? 1.0f : f[k]);
    p[k * 4 + 2] = 0;
    p[k * 4 + 3] = 0x3c00;
  }
  t->version++;
}

/* the field as the texture (red: height, green: foam), when it changed */
void cw__ripples_upload(water3d *d) {
  if (d->fine.tex && d->fine.upload) {
    d->fine.upload = false;
    /* (red: the collars' bubbles) */
    size_t m = (size_t)d->fine.n * (size_t)d->fine.n;
    uint16_t *p = (uint16_t *)d->fine.tex->pixels;
    for (size_t k = 0; k < m; k++) p[k * 4] = to_half_signed(d->fine.c[k] > 1.0f ? 1.0f : d->fine.c[k]), p[k * 4 + 1] = p[k * 4 + 2] = 0, p[k * 4 + 3] = 0x3c00;
    d->fine.tex->version++;
  }
  if (!d->rip_tex || !d->rip_h) return;
  if (!d->rip_upload) return;
  d->rip_upload = false;
  upload_field(d->rip_tex, d->rip_h, d->rip_f, (size_t)d->rip_nx * (size_t)d->rip_nz);
}
