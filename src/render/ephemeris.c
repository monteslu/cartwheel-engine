/* Low precision, spherical Earth. Solar coordinates and sidereal rotation:
 * https://aa.usno.navy.mil/faq/sun_approx and https://aa.usno.navy.mil/faq/GAST
 * Lunar elements and perturbations: https://stjarnhimlen.se/comp/ppcomp.html */
#include "cartwheel/environment.h"
#include "cartwheel/math.h"
#include <math.h>

static float radians(double degrees) {
  return (float)(degrees - 360 * floor(degrees / 360)) * (CW_PI / 180);
}

/* Ecliptic to equatorial, then to the observer's local tangent plane.
 * Subtract the observer's radius before normalizing for lunar parallax. */
static t3_vec3 horizontal(float lon, float lat, float tilt, float sidereal, float phi, float yaw, float parallax) {
  float x = cw_cos(lon) * cw_cos(lat), y = cw_sin(lon) * cw_cos(lat), z = cw_sin(lat);
  float eq = y * cw_cos(tilt) - z * cw_sin(tilt), pole = y * cw_sin(tilt) + z * cw_cos(tilt);
  float east = eq * cw_cos(sidereal) - x * cw_sin(sidereal);
  float meridian = eq * cw_sin(sidereal) + x * cw_cos(sidereal);
  float south = meridian * cw_sin(phi) - pole * cw_cos(phi);
  float up = meridian * cw_cos(phi) + pole * cw_sin(phi) - parallax;
  return t3_vec3_normalize((t3_vec3){east * cw_cos(yaw) + south * cw_sin(yaw), up,
                                    south * cw_cos(yaw) - east * cw_sin(yaw)});
}

cw_sky_bodies cw_sky_ephemeris(int day, double utc, float latitude, float longitude, float north) {
  const float rad = CW_PI / 180;
  double j = day + utc / 24 - 0.5; /* J2000 starts at noon */
  float sidereal = radians(15 * (18.697375 + 24.065709824279 * j) + longitude);
  float tilt = radians(23.439 - 0.00000036 * j);
  float g = radians(357.529 + 0.98560028 * j), q = radians(280.459 + 0.98564736 * j);
  float sun = q + rad * (1.915f * cw_sin(g) + 0.020f * cw_sin(2*g));
  cw_sky_bodies b;
  b.sun = horizontal(sun, 0, tilt, sidereal, latitude * rad, north * rad, 0);

  double d = j + 1.5; /* lunar elements use 1999-12-31 */
  float node = radians(125.1228 - 0.0529538083*d), peri = radians(318.0634 + 0.1643573223*d);
  float m = radians(115.3654 + 13.0649929509*d), e = 0.0549f, inc = rad * 5.1454f;
  float a = m;
  for (int i = 0; i < 3; i++) a -= (a - e*cw_sin(a) - m) / (1 - e*cw_cos(a));
  float v = peri + cw_atan2(sqrtf(1-e*e)*cw_sin(a), cw_cos(a)-e);
  float lon = node + cw_atan2(cw_cos(inc)*cw_sin(v), cw_cos(v));
  float lat = cw_asin(cw_sin(inc)*cw_sin(v));
  float f = m + peri, elong = node + f - q, twice = 2*elong;
  lon += rad * (-1.274f*cw_sin(m-twice) + 0.658f*cw_sin(twice) - 0.186f*cw_sin(g)
                - 0.059f*cw_sin(2*m-twice) - 0.057f*cw_sin(m-twice+g) + 0.053f*cw_sin(m+twice)
                + 0.046f*cw_sin(twice-g) + 0.041f*cw_sin(m-g) - 0.035f*cw_sin(elong)
                - 0.031f*cw_sin(m+g) - 0.015f*cw_sin(2*f-twice) + 0.011f*cw_sin(m-2*twice));
  lat += rad * (-0.173f*cw_sin(f-twice) - 0.055f*cw_sin(m-f-twice) - 0.046f*cw_sin(m+f-twice)
                + 0.033f*cw_sin(f+twice) + 0.017f*cw_sin(2*m+f));
  float distance = 60.2666f*(1-e*cw_cos(a)) - 0.58f*cw_cos(m-twice) - 0.46f*cw_cos(twice);
  b.moon = horizontal(lon, lat, tilt, sidereal, latitude * rad, north * rad, 1/distance);
  b.illuminated = CW_CLAMP(0.5f - 0.5f*t3_vec3_dot(b.sun, b.moon), 0, 1);
  return b;
}
