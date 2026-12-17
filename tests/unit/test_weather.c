#include "cartwheel/weather.h"
#include "test.h"

static void fronts(void) {
  cw_weather w = cw_weather_default();
  int dry = 0, wet = 0;
  for (int i = 0; i < 5000; i++) {
    double t = i*0.25, x = 1000000000000.0 - 13*i, z = -300000000000.0;
    cw_weather_sample a = cw_weather_at(&w, x, z, t);
    cw_weather_sample b = cw_weather_at(&w, x - w.wind_x*t, z - w.wind_z*t, 0);
    CHECK(a.humidity == b.humidity && a.rain == b.rain);
    CHECK(a.cloud >= 0 && a.cloud <= 1 && a.visibility > 0);
    CHECK(a.rain >= 0 && a.rain <= w.intensity);
    dry += a.rain == 0;
    wet += a.rain > 1;
    FOLD(a.humidity);
    FOLD(a.visibility);
  }
  CHECK(dry > 500 && wet > 100);
  cw_weather_sample a = cw_weather_at(&w, 1, 20, 5);
  w.seed++;
  CHECK(a.temperature != cw_weather_at(&w, 1, 20, 5).temperature);
}

static void storm(void) {
  cw_weather w = cw_weather_default();
  w.variation = 0;
  w.humidity = w.convection = 1;
  int strikes = 0;
  uint32_t prev = 0;
  for (int i = 0; i < 7200; i++) {
    cw_weather_sample s = cw_weather_at(&w, 0, 0, i/60.0);
    CHECK(s.hail > 0 && s.rain > 0 && s.snow == 0);
    CHECK(fabsf(s.rain + s.hail - w.intensity) < 1e-4f);
    CHECK((s.flash > 0) == (s.strike != 0) && s.flash <= 1);
    if (s.strike && s.strike != prev) strikes++;
    prev = s.strike;
    FOLD(s.strike);
    FOLD(s.flash);
  }
  CHECK(strikes > 10 && strikes < 55);
  w.temperature = -10;
  cw_weather_sample snow = cw_weather_at(&w, 0, 0, 0);
  CHECK(snow.snow == w.intensity && snow.hail == 0 && snow.rain == 0);
  w.humidity = 0.25f;
  cw_weather_sample dry = cw_weather_at(&w, 0, 0, 0);
  CHECK(dry.visibility > snow.visibility*10 && dry.snow == 0);
}

static void ground(void) {
  cw_weather_ground g = {0};
  cw_weather_sample s = { .rain = 12, .humidity = 1, .temperature = 10 };
  cw_weather_accumulate(&g, &s, 0, 3600);
  CHECK(g.water == 0);
  float lost = cw_weather_accumulate(&g, &s, 0.5f, 3600);
  CHECK(g.water == 4 && g.wetness == 1 && lost == 2);
  s.rain = 0;
  s.snow = 3;
  s.temperature = -15;
  cw_weather_accumulate(&g, &s, 1, 3600);
  CHECK(g.ice == 7 && g.water == 0 && g.wetness == 0);
  s.snow = 0;
  s.temperature = 24;
  s.humidity = 0.2f;
  for (int i = 0; i < 3600; i++) {
    lost += cw_weather_accumulate(&g, &s, 1, 5);
    CHECK(g.water >= 0 && g.ice >= 0 && g.wetness >= 0 && g.wetness <= 1);
    FOLD(g.ice);
    FOLD(g.wetness);
  }
  CHECK(g.water == 0 && g.ice == 0 && fabsf(lost - 9) < 0.002f);
}

CW_TEST_SUITE("weather", { "fronts", fronts }, { "storm", storm }, { "ground", ground })
