/* Seeded moving fronts and surface water. World units are metres.
 * Use one ground record per stationary patch, including patches outside
 * the camera. The Weather3D scene node runs one such station. */
#ifndef CW_WEATHER_H
#define CW_WEATHER_H
#include "scene.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef struct cw_weather {
  int seed;
  float front_size;       /* characteristic width in metres */
  float wind_x, wind_z;    /* translation in m/s */
  float temperature;      /* Celsius, at the base of the front */
  float humidity;         /* background relative humidity, 0..1 */
  float variation;        /* strength of the moving fronts, 0..1 */
  float intensity;        /* precipitation at saturation, mm per hour */
  float convection;       /* thunderstorm potential, 0..1 */
} cw_weather;

typedef struct cw_weather_sample {
  float temperature, humidity, cloud;  /* Celsius, relative humidity and coverage */
  float rain, snow, hail;              /* mm water equivalent per hour */
  float visibility;                    /* horizontal range at 2% contrast, metres */
  float flash;                         /* 0..1 lightning envelope */
  uint32_t strike;                     /* nonzero event ID during the flash */
} cw_weather_sample;

typedef struct cw_weather_ground {
  float water, ice;        /* liquid and frozen water equivalent in mm */
  float wetness;           /* 0..1, saturated at 1 mm of liquid */
} cw_weather_ground;

/* A temperate moving front. Set variation to zero for uniform conditions. */
cw_weather cw_weather_default(void);
/* Pure fixed-time query, independent of camera and sample order. Supply
 * absolute XZ metres and elapsed seconds. Typical front size is 1000 m. */
cw_weather_sample cw_weather_at(const cw_weather *weather, double x, double z, double seconds);
/* Advance one patch, initially zero. Exposure scales incoming precipitation
 * from 0 (covered) to 1 (open). Returns runoff and evaporation in mm. */
float cw_weather_accumulate(cw_weather_ground *ground, const cw_weather_sample *sample, float exposure, double seconds);
/* Read the latest fixed tick of a Weather3D node. Either output can be NULL. */
bool cw_weather_read(cw_node node, cw_weather_sample *sample, cw_weather_ground *ground);

#ifdef __cplusplus
}
#endif
#endif
