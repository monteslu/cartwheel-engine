// RGBA8 -> KTX2 (Basis Universal UASTC LDR 4x4 + zstd, or ETC1S), for
// cwpack's texture importer. Single-threaded on purpose: identical input must
// give identical bytes, on every development host too (a cart is the same
// byte for byte on Linux, macOS and Windows: scripts/sdk-host-check.sh).
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "basisu_comp.h"
#include "basisu_enc.h"

extern "C" {
#include "cwpack.h"
}

extern "C" void cwp_basis_init(void) {
  static bool inited;
  if (!inited) {
    basisu::basisu_encoder_init(false, false);
    inited = true;
  }
}

// The sRGB mip chain, made here instead of by Basis: its sRGB tables come from
// the C library's powf, which is not the same function on every host (macOS
// arm64's gave a different WaterBottle base colour mip chain than Linux and
// Windows, so the hosts packed different carts). Same as Basis's own mip
// generation (each level from the one above it, Kaiser filter, wrapping, the
// 256-entry sRGB-to-linear and 8192-entry linear-to-sRGB tables), with the
// tables computed by srgb_pow below: only +, -, *, / and exact scaling (the
// engine builds with -ffp-contract=off), so every host gets the same bits.
// Linear textures keep Basis's mip generation: its Kaiser window's sin, exp
// and log gave the same chains on every host (WaterBottle's normal and
// metal-roughness maps agreed while its base colour did not).
static double det_log(double x) { // x > 0
  int e;
  double m = frexp(x, &e); // exact: m in [0.5, 1)
  if (m < 0.70710678118654752) { m *= 2.0; e -= 1; } // m in [0.707, 1.414)
  const double z = (m - 1.0) / (m + 1.0), z2 = z * z; // |z| < 0.172
  double term = z, sum = 0.0;
  for (int k = 1; k < 60; k += 2) { sum += term / k; term *= z2; }
  return 2.0 * sum + e * 0.69314718055994530942;
}
static double det_exp(double t) { // t <= 0 here
  const double ln2 = 0.69314718055994530942;
  const int n = (int)floor(t / ln2 + 0.5); // exact
  const double r = t - n * ln2; // |r| <= ~0.35
  double term = 1.0, sum = 1.0;
  for (int k = 1; k < 30; k++) { term *= r / k; sum += term; }
  return ldexp(sum, n); // exact
}
static float srgb_pow(float x, float y) { return x <= 0.0f ? 0.0f : (float)det_exp((double)y * det_log((double)x)); }
static float sat(float v) { return v < 0.0f ? 0.0f : v > 1.0f ? 1.0f : v; }

static void srgb_mips(const basisu::image &top, bool has_alpha, basisu::vector<basisu::image> &mips) {
  static float to_lin[256];
  static uint8_t to_srgb[8192];
  static bool tables;
  if (!tables) {
    for (int i = 0; i < 256; i++) { // basisu::srgb_to_linear
      const float s = (float)i * (1.0f / 255.0f);
      to_lin[i] = s < .04045f ? sat(s * (1.0f / 12.92f)) : sat(srgb_pow((s + .055f) * (1.0f / 1.055f), 2.4f));
    }
    for (int i = 0; i < 8192; i++) { // basisu::linear_to_srgb, then image_resample's rounding
      const float l = (float)i * (1.0f / 8191.0f);
      const float s = l < .0031308f ? sat(l * 12.92f) : sat(1.055f * srgb_pow(l, 1.0f / 2.4f) - .055f);
      int j = (int)(255.0f * s + .5f);
      to_srgb[i] = (uint8_t)(j < 0 ? 0 : j > 255 ? 255 : j);
    }
    tables = true;
  }
  const uint32_t comps = has_alpha ? 4 : 3;
  const basisu::image *src = &top;
  for (uint32_t level = 1;; level++) {
    const uint32_t w = top.get_width() >> level ? top.get_width() >> level : 1;
    const uint32_t h = top.get_height() >> level ? top.get_height() >> level : 1;
    if (src->get_width() == 1 && src->get_height() == 1) break;
    basisu::imagef in(src->get_width(), src->get_height()), out(w, h);
    for (uint32_t y = 0; y < src->get_height(); y++)
      for (uint32_t x = 0; x < src->get_width(); x++) {
        const basisu::color_rgba &c = (*src)(x, y);
        in(x, y).set(to_lin[c.r], to_lin[c.g], to_lin[c.b], c.a * (1.0f / 255.0f));
      }
    basisu::image_resample(in, out, "kaiser", 1.0f, true, 0, comps);
    basisu::image &m = *basisu::enlarge_vector(mips, 1);
    m.resize(w, h);
    for (uint32_t y = 0; y < h; y++)
      for (uint32_t x = 0; x < w; x++) {
        const basisu::vec4F &v = out(x, y);
        basisu::color_rgba &d = m(x, y);
        for (uint32_t c = 0; c < 3; c++) {
          int j = (int)(8191.0f * sat(v[c]) + .5f);
          d[c] = to_srgb[j < 0 ? 0 : j > 8191 ? 8191 : j];
        }
        if (has_alpha) {
          int j = (int)(255.0f * sat(v[3]) + .5f);
          d.a = (uint8_t)(j < 0 ? 0 : j > 255 ? 255 : j);
        } else {
          d.a = 255;
        }
      }
    src = &mips[mips.size() - 1];
  }
}

extern "C" bool cwp_basis_encode(const uint8_t *rgba, int w, int h, const cwp_basis_opts *o, uint8_t **out,
                                 size_t *out_len, char *err, size_t err_cap) {
  cwp_basis_init();
  basisu::image img((uint32_t)w, (uint32_t)h);
  memcpy(img.get_ptr(), rgba, (size_t)w * h * 4);
  basisu::basis_compressor_params p;
  p.m_source_images.push_back(img);
  p.set_format_mode_and_quality_effort(o->uastc ? basist::basis_tex_format::cUASTC_LDR_4x4 : basist::basis_tex_format::cETC1S,
                                       o->quality, o->effort);
  p.set_srgb_options(o->srgb);
  p.m_mip_gen = o->mips;
  if (o->mips && o->srgb && !getenv("CW_TEST_CWPACK_LIBM_SRGB_MIPS")) { // the control: Basis's own (libm) sRGB mips
    p.m_mip_gen = false;
    p.m_source_mipmap_images.resize(1);
    srgb_mips(img, img.has_alpha(), p.m_source_mipmap_images[0]);
  }
  p.m_create_ktx2_file = true;
  if (o->uastc) p.m_ktx2_uastc_supercompression = basist::KTX2_SS_ZSTANDARD;
  p.m_multithreading = false;
  p.m_status_output = false;
  p.m_debug = false;
  p.m_compute_stats = false;
  p.m_read_source_images = false;
  p.m_write_output_basis_or_ktx2_files = false;
  basisu::job_pool pool(1);
  p.m_pJob_pool = &pool;
  basisu::basis_compressor c;
  if (!c.init(p)) { snprintf(err, err_cap, "compressor init failed"); return false; }
  basisu::basis_compressor::error_code e = c.process();
  if (e != basisu::basis_compressor::cECSuccess) { snprintf(err, err_cap, "compressor error %d", (int)e); return false; }
  const basisu::uint8_vec &k = c.get_output_ktx2_file();
  *out_len = k.size();
  *out = (uint8_t *)cw_alloc(k.size() ? k.size() : 1, CW_MEM_GENERAL);
  memcpy(*out, k.data(), k.size());
  return true;
}
