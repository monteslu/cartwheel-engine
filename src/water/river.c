/* Prescribed-discharge channels. The depth grid and all transport belong to
 * the fixed clock. Drawing only reads the resulting fields. */
#include "water_internal.h"
#include "cartwheel/math.h"
#include <math.h>
#include <string.h>

typedef struct {
  float initial, h, u, v, wake, blocked;
  double bed[3], load[3], delta[3];
} cell;

typedef struct cw_river {
  int nx, nz, mx, mz;
  float dx, dz, q, erosion;
  double elapsed;
  cw_waves spectrum;
  cell *cells;
  float *authored;
  struct { int slot; float blocked; } *pending;
  float (*samples)[16];
  int capacity;
  cw_river_stats stats;
  t3_texture *flow, *floor;
  bool dirty;
} river;

static float sat(float v) { return fminf(1, fmaxf(0, v)); }

cw_waves cw_water_wind_spectrum(float wind, float heading, float fetch) {
  cw_waves w = { .speed = 1 };
  if (!(wind > 0 && wind <= 100 && fetch > 0 && fetch <= 1e7f && isfinite(heading))) return w;
  /* Fetch-limited significant height and peak period. Integrate a k^-3
   * omnidirectional spectrum over logarithmic bands, preserving total variance. */
  float scale = wind * wind / 9.81f;
  if (scale < 1e-5f) return w;
  float reach = fetch / scale;
  float hs = scale * fminf(0.21f, 0.0016f * sqrtf(reach));
  float peak = scale * fminf(8, 0.012f * cw_pow(reach, 0.66f));
  float energy[4] = {0}, sum = 0;
  static const float spread[] = {-9, 14, -27, 39};
  for (int i = 0; i < 4; ++i) {
    float moment = 0;
    for (int j = 0; j < 12; ++j) {
      float k = 0.55f * cw_pow(2, (float)i + ((float)j + 0.5f) / 12);
      float e = cw_exp(-1.25f / (k * k)) / (k * k);
      energy[i] += e;
      moment += k * e;
    }
    sum += energy[i];
    w.wave[i] = (cw_water_wave){ heading + spread[i], peak * energy[i] / moment, 0, 0.46f };
  }
  w.count = 4;
  for (int i = 0; i < 4; ++i) w.wave[i].amplitude = hs * sqrtf(energy[i] / (8 * sum));
  return w;
}

static float aperture(const cell *c) { return c->h * (1 - c->blocked); }

static void route(river *r) {
  /* Partition Q by section conveyance. A sheltered cell in the lee of
   * a rock can reverse. The rest of the section carries its lost flux. */
  float last[512] = {0};
  r->stats.max_speed = r->stats.max_flux_error = 0;
  for (int j = 0; j < r->nz; ++j) {
    cell *row = r->cells + j*r->nx;
    double weight = 0, open = 0;
    for (int i = 0; i < r->nx; ++i) {
      cell *c = row+i;
      float h = aperture(c);
      if (!j) c->wake = 0;
      else {
        const cell *up = row+i-r->nx;
        c->wake = !up->h ? 1 : fmaxf(up->blocked, 0.62f*up->wake);
      }
      c->v = h ? h * cw_pow(h, 2.0f/3.0f) : 0;
      open += c->v;
      weight += c->v * (1 - 1.32f*c->wake);
    }
    double flux = 0;
    for (int i = 0; i < r->nx; ++i) {
      cell *c = row+i;
      float h = aperture(c);
      double q = r->q * c->v * (weight > open*0.25 ? (1 - 1.32f*c->wake)/weight : 1/open);
      c->v = h ? (float)(q/(r->dx*h)) : 0;
      /* A change in cumulative flux between adjacent sections is
       * cross-channel transport. Bound the lateral turn at abrupt steps. */
      flux += r->dx*h*c->v;
      float turn = j && h ? (last[i] - (float)flux) / (r->dz*h) : 0;
      float limit = 0.8f * (float)(r->q/open) * sqrtf(h) / r->dx;
      c->u = i == r->nx-1 || !aperture(row+i+1) ? 0 : fminf(limit, fmaxf(-limit, turn));
      last[i] = (float)flux;
      r->stats.max_speed = fmaxf(r->stats.max_speed, sqrtf(c->u*c->u + c->v*c->v));
    }
    r->stats.max_flux_error = fmaxf(r->stats.max_flux_error, (float)fabs(flux - r->q));
  }
  r->dirty = true;
}

static void budget(river *r) {
  cw_river_stats *s = &r->stats;
  double area = (double)r->dx*r->dz, volume = 0;
  memset(s->bed, 0, sizeof s->bed);
  memset(s->suspended, 0, sizeof s->suspended);
  s->hash = 2166136261u;
  for (int i = 0; i < r->nx*r->nz; ++i) {
    const cell *c = r->cells+i;
    volume += aperture(c) * area;
    if (c->blocked > 0) {
      uint32_t bits;
      memcpy(&bits, &c->blocked, sizeof bits);
      s->hash = (s->hash ^ bits)*16777619u;
    }
    for (int k = 0; k < 3; ++k) {
      s->bed[k] += area*c->bed[k];
      s->suspended[k] += area*c->load[k];
    }
    float values[] = {c->h,c->u,c->v,(float)c->load[0],(float)c->load[1],(float)c->load[2],
                      (float)c->bed[0],(float)c->bed[1],(float)c->bed[2]};
    for (int k = 0; k < 9; ++k) {
      uint32_t bits;
      memcpy(&bits, values+k, sizeof bits);
      s->hash = (s->hash ^ bits)*16777619u;
    }
  }
  s->turbidity = sat((float)((s->suspended[0]+0.35*s->suspended[1])*250/volume));
}

static void transport(river *r) {
  /* Inventory is equivalent solid thickness. Exchange and transfer from
   * old stocks only. No cell may spend an incoming deposit in this step. */
  static const double threshold[] = {0.12,0.55,1.8}, settling[] = {0.002,0.04,0.45};
  double dt = r->erosion / 8.0, area = (double)r->dx*r->dz;
  for (int n = 0; n < r->nx*r->nz; ++n) {
    cell *c = r->cells+n;
    if (!aperture(c)) continue;
    double speed = sqrt(c->u*c->u+c->v*c->v);
    for (int k = 0; k < 3; ++k) {
      double excess = speed - threshold[k];
      double lift = fmin(c->bed[k], fmax(0, excess)*dt*0.00004/(k+1));
      double drop = fmin(c->load[k], c->load[k]*settling[k]*dt/c->h);
      drop = fmin(drop, fmax(0, c->h-0.02)/3);
      c->bed[k] += drop-lift;
      c->load[k] += lift-drop;
      double dx = fabs(c->u)*dt/r->dx, dz = fabs(c->v)*dt/r->dz;
      double available = c->load[k]/fmax(1, dx+dz);
      int x = n%r->nx + (c->u > 0 ? 1 : -1);
      int z = n + (c->v > 0 ? r->nx : -r->nx);
      if (x >= 0 && x < r->nx && aperture(&r->cells[n-n%r->nx+x])) {
        r->cells[n-n%r->nx+x].delta[k] += available*dx;
        c->delta[k] -= available*dx;
      }
      if (z < 0 || z >= r->nx*r->nz) {
        r->stats.exported[k] += area*available*dz;
        c->delta[k] -= available*dz;
      } else if (aperture(&r->cells[z])) {
        r->cells[z].delta[k] += available*dz;
        c->delta[k] -= available*dz;
      }
    }
  }
  for (int n = 0; n < r->nx*r->nz; ++n) {
    cell *c = r->cells+n;
    if (!c->initial) continue;
    double depth = c->initial + 0.30;
    for (int k = 0; k < 3; ++k) {
      c->load[k] = fmax(0, c->load[k]+c->delta[k]);
      c->delta[k] = 0;
      depth -= c->bed[k];
    }
    c->h = (float)depth;
  }
}

static void shore(water3d *d) {
  river *r = d->river;
  int nx = r->mx > r->nx ? r->mx : r->nx, nz = r->mz > r->nz ? r->mz : r->nz;
  float *m = cw_alloc((size_t)nx*nz*sizeof(float), CW_MEM_RENDER);
  for (int j = 0; j < nz; ++j)
    for (int i = 0; i < nx; ++i) {
      float u = ((float)i+0.5f)/(float)nx, v = ((float)j+0.5f)/(float)nz;
      float depth = r->cells[(int)(v*r->nz)*r->nx+(int)(u*r->nx)].h;
      float a = r->authored ? r->authored[(int)(v*r->mz)*r->mx+(int)(u*r->mx)] : 1;
      /* Shoaling in the shallows, followed by depth-limited breaking. */
      float shoal = 1 + 0.16f*sat(1-depth/4);
      m[j*nx+i] = a*shoal*sat(depth/1.3f);
    }
  cw__water_upload_mask(d,m,nx,nz);
  cw_free(m);
}

void cw__river_mask(water3d *d, const float *mask, int nx, int nz) {
  river *r = d->river;
  float *copy = NULL;
  if (mask && nx > 0 && nz > 0) {
    size_t bytes = (size_t)nx*nz*sizeof(float);
    copy = cw_alloc(bytes,CW_MEM_RENDER);
    memcpy(copy,mask,bytes);
  }
  cw_free(r->authored);
  r->authored = copy;
  r->mx = copy ? nx : 0;
  r->mz = copy ? nz : 0;
  shore(d);
}

void cw__river_destroy(water3d *d) {
  river *r = d->river;
  if (!r) return;
  if (r->floor) t3_release(r->floor);
  if (r->flow) t3_release(r->flow);
  cw_free(r->samples);
  cw_free(r->pending);
  cw_free(r->authored);
  cw_free(r->cells);
  cw_free(r);
  d->river = NULL;
}

bool cw_water_set_river(cw_node water, const cw_river_desc *desc) {
  water3d *d = cw__water_data(water);
  if (!d) return false;
  river *old = d->river;
  if (!desc) {
    if (old) cw__water_upload_mask(d,old->authored,old->mx,old->mz);
    cw__river_destroy(d);
    return true;
  }
  int nx = desc->nx, nz = desc->nz;
  if (!desc->depth || nx < 2 || nz < 2 || nx > 512 || nz > 512 ||
      !(desc->discharge >= 0 && desc->discharge <= 1e6f) ||
      !(desc->erosion >= 0 && desc->erosion <= 1e4f) ||
      !(desc->wind >= 0 && desc->wind <= 100) ||
      (desc->wind && (!(desc->fetch > 0 && desc->fetch <= 1e7f) || !isfinite(desc->heading))) ||
      !(d->size[0] >= 0.1f && d->size[0] <= 1e7f && d->size[1] >= 0.1f && d->size[1] <= 1e7f)) return false;
  for (int j = 0; j < nz; ++j) {
    bool wet = false;
    for (int i = 0; i < nx; ++i) {
      float h = desc->depth[j*nx+i];
      if (!(h >= 0 && h <= 10000)) return false;
      if (h > 0) wet = true;
    }
    if (!wet) return false;
  }
  river *r = cw_calloc(1,sizeof *r,CW_MEM_RENDER);
  r->nx = nx; r->nz = nz;
  r->dx = d->size[0]/nx; r->dz = d->size[1]/nz;
  r->q = desc->discharge;
  r->erosion = desc->erosion;
  r->spectrum = cw_water_wind_spectrum(desc->wind,desc->heading,desc->fetch);
  r->cells = cw_calloc((size_t)nx*nz,sizeof(cell),CW_MEM_RENDER);
  for (int n = 0; n < nx*nz; ++n) {
    cell *c = r->cells+n;
    if (!desc->depth[n]) continue;
    c->initial = c->h = fmaxf(0.02f,desc->depth[n]);
    c->bed[0] = 0.06; c->bed[1] = 0.15; c->bed[2] = 0.09;
  }
  if (old) {
    r->authored = old->authored; old->authored = NULL;
    r->mx = old->mx; r->mz = old->mz;
    cw__river_destroy(d);
  } else {
    r->authored = d->mask; d->mask = NULL;
    r->mx = d->mask_nx; r->mz = d->mask_nz;
  }
  d->river = r;
  route(r);
  budget(r);
  shore(d);
  return true;
}

/* Rasterize in local coordinates. A 4x4 footprint softens changes as a
 * hull crosses cell edges. Combine hulls at each sample before averaging.
 * Only cells inside hull bounds need a 16-float buffer. Slot zero is empty. */
bool cw_water_river_obstacles(cw_node water, const cw_river_obstacle *obs, int count) {
  water3d *d = cw__water_data(water);
  if (!d || !d->river || count < 0 || (count && !obs)) return false;
  river *r = d->river;
  int cells = r->nx*r->nz;
  if (!r->pending) {
    if (!count) return true;
    r->pending = cw_alloc((size_t)cells*sizeof *r->pending, CW_MEM_RENDER);
  }
  memset(r->pending, 0, (size_t)cells*sizeof *r->pending);
  int used = 0;
  for (int i = 0; i < count; i++) {
    const cw_river_obstacle *o = obs+i;
    if (!isfinite(o->x) || !isfinite(o->z) || !isfinite(o->yaw) ||
        !(o->half_x > 0 && o->half_x <= 1e7f && o->half_z > 0 && o->half_z <= 1e7f) ||
        !(o->blockage >= 0 && o->blockage <= 1)) return false;
    if (!o->blockage) continue;
    float sn, cs;
    cw_sincos(fmodf(o->yaw, 2*CW_PI), &sn, &cs);
    float rx = fabsf(cs)*o->half_x + fabsf(sn)*o->half_z;
    float rz = fabsf(sn)*o->half_x + fabsf(cs)*o->half_z;
    int x0 = (int)CW_CLAMP((o->x-rx)/r->dx + r->nx*0.5f, 0, r->nx);
    int z0 = (int)CW_CLAMP((o->z-rz)/r->dz + r->nz*0.5f, 0, r->nz);
    int x1 = (int)CW_CLAMP((o->x+rx)/r->dx + r->nx*0.5f + 1, 0, r->nx);
    int z1 = (int)CW_CLAMP((o->z+rz)/r->dz + r->nz*0.5f + 1, 0, r->nz);
    for (int z = z0; z < z1; z++) for (int x = x0; x < x1; x++) {
      int at = z*r->nx+x;
      if (!r->cells[at].h) continue;
      if (!r->pending[at].slot) {
        if (used == r->capacity) {
          r->capacity = CW_MIN(cells, used ? 2*used : 32);
          r->samples = cw_realloc(r->samples, (size_t)r->capacity*sizeof *r->samples, CW_MEM_RENDER);
        }
        memset(r->samples[used], 0, sizeof *r->samples);
        r->pending[at].slot = ++used;
      }
      float *samples = r->samples[r->pending[at].slot-1];
      for (int b = 0; b < 4; b++) for (int a = 0; a < 4; a++) {
        float dx = (x + (a+0.5f)*0.25f - r->nx*0.5f)*r->dx - o->x;
        float dz = (z + (b+0.5f)*0.25f - r->nz*0.5f)*r->dz - o->z;
        float u = (cs*dx - sn*dz)/o->half_x, v = (sn*dx + cs*dz)/o->half_z;
        if (u*u + v*v <= 1) samples[b*4+a] = fmaxf(samples[b*4+a], o->blockage);
      }
    }
  }
  bool changed = false;
  for (int j = 0; j < r->nz; j++) {
    bool open = false;
    for (int i = j*r->nx; i < (j+1)*r->nx; i++) {
      if (r->pending[i].slot) {
        const float *samples = r->samples[r->pending[i].slot-1];
        double sum = 0;
        for (int k = 0; k < 16; k++) sum += samples[k];
        r->pending[i].blocked = (float)(sum/16);
      }
      changed |= r->pending[i].blocked != r->cells[i].blocked;
      if (r->pending[i].blocked < 1 && r->cells[i].h) open = true;
    }
    if (!open) return false;
  }
  if (changed) {
    for (int i = 0; i < cells; i++) r->cells[i].blocked = r->pending[i].blocked;
    route(r);
    budget(r);
  }
  return true;
}

bool cw_water_set_discharge(cw_node water, float q) {
  water3d *d = cw__water_data(water);
  if (!d || !d->river || !(q >= 0 && q <= 1e6f)) return false;
  d->river->q = q;
  route(d->river);
  budget(d->river);
  return true;
}

void cw__river_step(water3d *d, double dt) {
  river *r = d->river;
  if (!r || !(dt > 0 && dt <= 1)) return;
  r->elapsed += dt;
  while (r->elapsed + 1e-10 >= 0.125) {
    r->elapsed -= 0.125;
    r->stats.steps++;
    if (r->erosion > 0) {
      transport(r);
      route(r);
      budget(r);
      shore(d);
    }
  }
}

void cw__river_waves(const water3d *d, cw_waves *w) {
  if (d->river && d->river->spectrum.count) *w = d->river->spectrum;
}

/* A regular grid aliases short crossing waves into diagonal rows. Fade
 * unresolved wind bands after preparing Q so the horizontal displacement
 * and the slopes fade along with height. Physics keeps the full spectrum. */
void cw__river_filter_surface(water3d *d) {
  if (!d->river || !d->river->spectrum.count || d->built_mode != 0) return;
  float spacing = fmaxf(d->built_size[0], d->built_size[1]) / d->built_sub;
  for (int i = 0; i < d->river->spectrum.count; ++i) {
    float samples = d->river->spectrum.wave[i].wavelength / spacing;
    float t = sat((samples - 2.5f) / 4);
    d->ev.a[i] *= t*t*(3 - 2*t);
  }
}

static const cell *lookup(const river *r, float x, float z, float *u, float *v) {
  float i = x/r->dx+0.5f*r->nx, j = z/r->dz+0.5f*r->nz;
  if (!(i >= 0 && i < r->nx && j >= 0 && j < r->nz)) return NULL;
  const cell *c = r->cells+(int)j*r->nx+(int)i;
  if (!aperture(c)) return NULL;
  i = fmaxf(i-0.5f,0); j = fmaxf(j-0.5f,0);
  int a = (int)i, b = (int)j;
  float fx = i-a, fz = j-b;
  *u = *v = 0;
  for (int k = 0; k < 4; ++k) {
    int col = a+(k&1), row = b+(k>>1);
    const cell *p = r->cells+CW_MIN(row,r->nz-1)*r->nx+CW_MIN(col,r->nx-1);
    float weight = (k&1 ? fx : 1-fx)*(k&2 ? fz : 1-fz);
    *u += weight*p->u; *v += weight*p->v;
  }
  return c;
}

float cw__river_aperture(const water3d *d, float x, float z) {
  const river *r = d->river;
  float i = x/r->dx + 0.5f*r->nx, j = z/r->dz + 0.5f*r->nz;
  if (!(i >= 0 && i < r->nx && j >= 0 && j < r->nz)) return 0;
  return aperture(&r->cells[(int)j*r->nx + (int)i]);
}

void cw__river_velocity(const water3d *d, float x, float z, float *v) {
  float u, w;
  if (d->river && lookup(d->river,x,z,&u,&w)) { v[0] += u; v[2] += w; }
}

bool cw_water_river_at(cw_node water, float x, float z, cw_river_sample *out) {
  water3d *d = cw__water_data(water);
  if (!out) return false;
  *out = (cw_river_sample){0};
  if (!d || !d->river) return false;
  const t3_mat4 *m = cw_node3d_global_transform(water);
  t3_mat4 inv;
  t3_mat4_invert(&inv,m);
  t3_vec3 p = t3_vec3_apply_mat4((t3_vec3){x,m->e[13],z},&inv);
  float u,v;
  const cell *c = lookup(d->river,p.x,p.z,&u,&v);
  if (!c) return false;
  out->depth = c->h;
  out->blockage = c->blocked;
  out->bed_change = c->initial-c->h;
  for (int k = 0; k < 3; ++k) out->suspended[k] = (float)c->load[k];
  out->current = (t3_vec3){m->e[0]*u+m->e[8]*v,m->e[1]*u+m->e[9]*v,m->e[2]*u+m->e[10]*v};
  return true;
}

bool cw_water_river_stats(cw_node water, cw_river_stats *out) {
  water3d *d = cw__water_data(water);
  if (!d || !d->river || !out) return false;
  *out = d->river->stats;
  return true;
}

float cw__river_mud(const water3d *d) { return d->river ? d->river->stats.turbidity : 0; }

t3_texture *cw__river_flow(water3d *d) {
  river *r = d->river;
  if (!r) return NULL;
  if (!r->flow) {
    uint8_t *pixels = cw_calloc((size_t)r->nx*r->nz,4,CW_MEM_RENDER);
    r->flow = t3_data_texture_new(r->nx,r->nz,pixels);
    cw_free(pixels);
    r->floor = t3_data_texture_new_typed(r->nx,r->nz,NULL,T3_HALF_FLOAT_TYPE);
    r->floor->wrap_s = r->floor->wrap_t = T3_CLAMP_TO_EDGE;
    r->floor->min_filter = r->floor->mag_filter = T3_LINEAR;
    r->flow->wrap_s = r->flow->wrap_t = T3_CLAMP_TO_EDGE;
    r->flow->min_filter = r->flow->mag_filter = T3_LINEAR;
  }
  if (r->dirty) {
    uint8_t *p = r->flow->pixels;
    uint16_t *floor_pixels = (uint16_t *)r->floor->pixels;
    for (int i = 0; i < r->nx*r->nz; ++i) {
      const cell *c = r->cells+i;
      uint16_t depth = cw__water_half(c->h);
      floor_pixels[4*i] = floor_pixels[4*i+1] = floor_pixels[4*i+2] = depth;
      floor_pixels[4*i+3] = 0x3c00;
      /* Water2 subtracts the X offset and adds Z. */
      p[4*i] = (uint8_t)(255*sat(0.5f+c->u/8)+0.5f);
      p[4*i+1] = (uint8_t)(255*sat(0.5f-c->v/8)+0.5f);
      p[4*i+3] = 255;
    }
    r->floor->version++;
    r->flow->version++;
    r->dirty = false;
  }
  return r->flow;
}

t3_texture *cw__river_floor(water3d *d) {
  /* Both maps are refreshed in one pass by cw__river_flow. */
  return d->river->floor;
}

bool cw_water_swim_velocity(cw_node water, float x, float z, t3_vec3 stroke,
                            float response, float dt, t3_vec3 *velocity) {
  cw_river_sample p;
  if (!velocity || !(response > 0 && isfinite(response)) || !(dt > 0 && isfinite(dt)) ||
      !cw_water_river_at(water,x,z,&p)) return false;
  float blend = 1 - cw_exp(-dt/response);
  velocity->x += (p.current.x + stroke.x - velocity->x)*blend;
  velocity->z += (p.current.z + stroke.z - velocity->z)*blend;
  return true;
}
