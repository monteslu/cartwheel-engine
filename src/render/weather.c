#include "cartwheel/weather.h"
#include "cartwheel/math.h"
#include <math.h>

cw_weather cw_weather_default(void) {
  return (cw_weather){ .seed = 1337, .front_size = 1000, .wind_x = 8, .wind_z = 3,
    .temperature = 14, .humidity = 0.72f, .variation = 0.85f, .intensity = 24, .convection = 0.25f };
}

static uint32_t mix_bits(uint32_t x) {
  x ^= x >> 16;
  x *= 0x7feb352du;
  x ^= x >> 15;
  x *= 0x846ca68bu;
  return x ^ (x >> 16);
}

/* Interpolate hashed lattice values. Keep the integer part in double
 * until after flooring so half-metre motion still matters far from zero. */
static float lattice(double x, double z, uint32_t seed) {
  double ix = floor(x), iz = floor(z);
  float u = (float)(x - ix), v = (float)(z - iz);
  u = u*u*(3-2*u);
  v = v*v*(3-2*v);
  uint32_t a = (uint32_t)(int64_t)ix, b = (uint32_t)(int64_t)iz;
  float rows[2];
  for (int i = 0; i < 2; i++) {
    uint32_t key = mix_bits(b + (uint32_t)i + 0x9e3779b9u) ^ seed;
    float l = (float)(mix_bits(key ^ mix_bits(a)) >> 8);
    float r = (float)(mix_bits(key ^ mix_bits(a+1)) >> 8);
    rows[i] = l + u*(r-l);
  }
  return (rows[0] + v*(rows[1]-rows[0])) * (1.0f/8388608.0f) - 1;
}

cw_weather_sample cw_weather_at(const cw_weather *w, double x, double z, double seconds) {
  cw_weather_sample s = {0};
  if (!w) return s;
  double scale = CW_MAX(1.0, w->front_size);
  double u = (x - seconds*w->wind_x) / scale, v = (z - seconds*w->wind_z) / scale;
  if (!(fabs(u) < 1e15 && fabs(v) < 1e15 && fabs(seconds) < 1e16)) return s;
  uint32_t seed = (uint32_t)w->seed;
  float front = 0;
  if (w->variation > 0) {
    double bend = lattice(u*0.63, v*0.63, seed ^ 0x217ba739u);
    front = 0.68f*lattice(u + 0.65*bend, v - 0.38*bend, seed)
          + 0.23f*lattice(1.71*u - 1.31*v, 1.31*u + 1.71*v, seed + 31)
          + 0.09f*lattice(2.08*u + 4.14*v, 2.08*v - 4.14*u, seed + 73);
    front *= CW_CLAMP(w->variation, 0, 1);
  }
  s.temperature = w->temperature - 6*front;
  s.humidity = CW_CLAMP(w->humidity + 0.65f*front, 0, 1);
  s.cloud = cw_smoothstep(0.48f, 0.98f, s.humidity);
  float storm = cw_smoothstep(0.8f, 1, s.humidity);
  float rate = CW_MAX(0, w->intensity)*storm;
  float liquid = cw_smoothstep(-1, 2, s.temperature);
  float thunder = CW_CLAMP(w->convection, 0, 1)*storm;
  s.snow = rate*(1-liquid);
  s.hail = rate*liquid*0.45f*cw_smoothstep(0.65f, 1, thunder);
  s.rain = rate*liquid - s.hail;
  float haze = cw_smoothstep(0.6f, 1, s.humidity);
  s.visibility = 3.912f / (0.00012f + 0.002f*haze*haze + 0.00018f*rate + 0.00038f*s.snow);
  /* One possible discharge per two-second interval. No mutable RNG, even
   * when sampling a storm from many positions or replaying backwards. */
  double window = floor(seconds / 2);
  uint32_t id = mix_bits((uint32_t)(int64_t)window ^ mix_bits(seed) ^ 0x59bc8421u);
  if (rate > 0 && (id >> 16) < 32768*thunder*thunder) {
    float age = (float)(seconds - 2*window) - (id & 65535u)*(1.65f/65536);
    if (age >= 0 && age < 0.31f) {
      s.strike = id ? id : 1;
      s.flash = cw_exp(-24*age);
      if (age > 0.105f) s.flash += 0.55f*cw_exp(-32*(age-0.105f));
    }
  }
  return s;
}

float cw_weather_accumulate(cw_weather_ground *g, const cw_weather_sample *s, float exposure, double seconds) {
  if (!g || !s || !(seconds > 0)) return 0;
  float hours = (float)(seconds / 3600), t = hours * CW_CLAMP(exposure, 0, 1);
  g->ice += t*(s->snow + s->hail);
  g->water += t*s->rain;
  float transfer = CW_CLAMP(hours * 0.35f*s->temperature, -g->water, g->ice);
  g->ice -= transfer;
  g->water += transfer;
  float evap = hours*(1-s->humidity)*(0.15f + 0.06f*CW_MAX(0, s->temperature));
  float lost = CW_MAX(g->water - 4, CW_MIN(g->water, evap));
  g->water -= lost;
  g->wetness = CW_CLAMP(g->water, 0, 1);
  return lost;
}

typedef struct station {
  cw_weather model;
  cw_weather_sample current;
  cw_weather_ground ground;
  float exposure, time_scale, flash_energy;
  double elapsed, drift_x, drift_z;
  const char *fog, *clouds, *surface, *light, *rain, *snow, *hail;
} station;

bool cw_weather_read(cw_node node, cw_weather_sample *sample, cw_weather_ground *ground) {
  station *st = cw_node_data(node, "Weather3D");
  if (!st) return false;
  if (sample) *sample = st->current;
  if (ground) *ground = st->ground;
  return true;
}

static void station_init(cw_node node, void *data) {
  (void)node;
  station *st = data;
  st->model = cw_weather_default();
  st->time_scale = st->exposure = 1;
  st->flash_energy = 5;
  st->fog = st->clouds = st->surface = st->light = st->rain = st->snow = st->hail = cw_intern("");
}

static void emit_drops(cw_node n, const char *path, const cw_weather *w, float rate, float fall, float size) {
  if (!path || !*path) return;
  cw_node p = cw_node_get(n, path);
  if (!cw_node_is(p, "GPUParticles3D")) return;
  cw_node_set(p, "emitting", cw_val_bool(rate > 0.01f));
  if (rate <= 0.01f) return;
  float speed = sqrtf(fall*fall + w->wind_x*w->wind_x + w->wind_z*w->wind_z);
  cw_node_set(p, "direction", cw_val_vec3(w->wind_x/speed, -fall/speed, w->wind_z/speed));
  cw_node_set(p, "speed_min", cw_val_float(speed*0.9f));
  cw_node_set(p, "speed_max", cw_val_float(speed*1.1f));
  cw_node_set(p, "size", cw_val_float(size*sqrtf(CW_MIN(2, rate/10))));
}

static void station_fixed(cw_node n, void *data, double dt) {
  station *st = data;
  double seconds = dt*CW_MAX(0, st->time_scale);
  st->elapsed += seconds;
  t3_vec3 pos = cw_node3d_global_position(n);
  uint32_t last = st->current.strike;
  /* A changed wind affects future displacement only. */
  st->drift_x += seconds*st->model.wind_x;
  st->drift_z += seconds*st->model.wind_z;
  cw_weather local = st->model;
  local.wind_x = local.wind_z = 0;
  cw_weather_sample s = cw_weather_at(&local, pos.x - st->drift_x, pos.z - st->drift_z, st->elapsed);
  st->current = s;
  cw_weather_accumulate(&st->ground, &s, st->exposure, seconds);
  if (st->fog && *st->fog && s.visibility > 0) {
    cw_node f = cw_node_get(n, st->fog);
    if (cw_node_is(f, "HeightFog")) cw_node_set(f, "density", cw_val_float(3.912f/s.visibility));
  }
  if (st->clouds && *st->clouds) {
    cw_node f = cw_node_get(n, st->clouds);
    if (cw_node_is(f, "HeightFog")) {
      cw_node_set(f, "cloud_coverage", cw_val_float(s.cloud));
      cw_node_set(f, "cloud_wind", cw_val_vec2(st->model.wind_x*st->time_scale, st->model.wind_z*st->time_scale));
    }
  }
  if (st->surface && *st->surface) {
    cw_node m = cw_node_get(n, st->surface);
    if (cw_node_is(m, "WeatheredSurface3D")) cw_node_set(m, "rain", cw_val_float(st->ground.wetness));
  }
  if (st->light && *st->light) {
    cw_node l = cw_node_get(n, st->light);
    if (cw_node_is(l, "Light3D")) cw_node_set(l, "energy", cw_val_float(st->flash_energy*s.flash));
  }
  emit_drops(n, st->rain, &st->model, s.rain, 9, 0.026f);
  emit_drops(n, st->snow, &st->model, s.snow, 1.3f, 0.075f);
  emit_drops(n, st->hail, &st->model, s.hail, 15, 0.06f);
  if (s.strike && s.strike != last) {
    cw_value id = cw_val_int(s.strike);
    cw_emit(n, "lightning", &id, 1);
  }
}

#define MODEL(field, ty, lo, hi, text) \
  { .name = #field, .type = ty, .flags = CW_PROP_DEFAULT, .offset = offsetof(station, model.field), \
    .size = sizeof(((cw_weather *)0)->field), .min = lo, .max = hi, .doc = text }
#define OUTPUT(name_, field, text) \
  { .name = name_, .type = CW_T_FLOAT, .flags = CW_PROP_READONLY | CW_PROP_EDITOR, \
    .offset = offsetof(station, field), .size = sizeof(float), .doc = text }
#define PATH(field, text) CW_PROP_FIELD(station, field, CW_T_STRING, CW_PROP_DEFAULT, text)
static const cw_prop station_props[] = {
  MODEL(seed, CW_T_INT, -2147483647, 2147483647, "Seed shared by all stations on a front."),
  MODEL(front_size, CW_T_FLOAT, 1, 1e7, "Weather feature size in metres."),
  MODEL(wind_x, CW_T_FLOAT, -500, 500, "Wind along X in m/s."),
  MODEL(wind_z, CW_T_FLOAT, -500, 500, "Wind along Z in m/s."),
  MODEL(temperature, CW_T_FLOAT, -100, 100, "Background temperature in degrees Celsius."),
  MODEL(humidity, CW_T_FLOAT, 0, 1, "Background relative humidity."),
  MODEL(variation, CW_T_FLOAT, 0, 1, "Moving front strength. Zero selects uniform conditions."),
  MODEL(intensity, CW_T_FLOAT, 0, 1000, "Peak rainfall in mm per hour."),
  MODEL(convection, CW_T_FLOAT, 0, 1, "Storm strength at saturation. High values bring hail and lightning."),
  CW_PROP_FIELD_RANGE(station, exposure, CW_T_FLOAT, 0, 1, "Share of precipitation that reaches the ground."),
  CW_PROP_FIELD_RANGE(station, time_scale, CW_T_FLOAT, 0, 3600, "Weather seconds per fixed simulation second."),
  CW_PROP_FIELD_RANGE(station, flash_energy, CW_T_FLOAT, 0, 1e6, "Peak lightning light energy."),
  PATH(fog, "HeightFog driven by humidity and precipitation."),
  PATH(clouds, "Volumetric HeightFog driven by cloud coverage and wind."),
  PATH(surface, "WeatheredSurface3D driven by accumulated liquid water."),
  PATH(light, "Dedicated Light3D for lightning flashes."),
  PATH(rain, "GPUParticles3D for rain streaks."),
  PATH(snow, "GPUParticles3D for drifting snow."),
  PATH(hail, "GPUParticles3D for hailstones."),
  OUTPUT("cloud", current.cloud, "Local cloud coverage."),
  OUTPUT("visibility", current.visibility, "Horizontal visibility in metres."),
  OUTPUT("rain_rate", current.rain, "Rainfall in mm per hour."),
  OUTPUT("snow_rate", current.snow, "Snow water equivalent in mm per hour."),
  OUTPUT("hail_rate", current.hail, "Hail water equivalent in mm per hour."),
  OUTPUT("flash", current.flash, "Lightning envelope."),
  OUTPUT("wetness", ground.wetness, "Retained liquid saturation."),
  OUTPUT("ice", ground.ice, "Snow and ice water equivalent in mm."),
  CW_PROP_END,
};

void cw__register_weather_types(void) {
  static const char *const signals[] = { "lightning", NULL };
  static cw_node_type type = {
    .name = "Weather3D", .parent = "Node3D", .data_size = sizeof(station), .props = station_props,
    .doc = "A fixed-tick weather station driving fog, wet surfaces, precipitation and lightning.",
    .init = station_init, .fixed_update = station_fixed, .signals = signals,
  };
  cw_node_type_register(&type);
}
