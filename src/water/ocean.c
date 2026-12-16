/* Directional deep-water spectra for Water3D. Three differently oriented
 * lattices break up each other's periodicity. The absolute wave clock is
 * the only time input: physics, replays and rendering can seek independently. */
#include <math.h>
#include <stdlib.h>
#include <string.h>
#include "cartwheel/math.h"
#include "cartwheel/gpu.h"
#include "cartwheel/gl.h"
#include "water_internal.h"
#include "../render/pipeline_internal.h"
#if CW_WGPU
#include "../render/pipeline_wgpu.h"
#endif

enum { N = 64, AREA = N*N, BANDS = 3, WIDTH = N+1, HEIGHT = WIDTH*BANDS };
typedef struct { float x, y; } pair;
typedef struct { pair hv, slope; } bin;
typedef struct { float h, dx, dz, v; } sample;
typedef struct {
  int index, mirror;
  float amplitude, omega, phase, kx, kz;
} mode;
typedef struct {
  float scale[4]; /* two rotated inverse lengths, inverse peak wavelength, render gain */
  int count;
  mode modes[AREA/2];
  sample values[AREA];
} band;

typedef struct ocean {
  float height, wavelength, heading, speed;
  int seed;
  double time;
  pair roots[N/2];
  band bands[BANDS];
  bin scratch[AREA];
  uint16_t pixels[WIDTH*HEIGHT*4];
  bool upload;
} ocean;

/* Positive exponent, unnormalized. Amplitudes are physical Fourier
 * coefficients. Two complex transforms recover four real fields. */
static pair mul(pair a, pair b) { return (pair){ a.x*b.x-a.y*b.y, a.x*b.y+a.y*b.x }; }
static void inverse(bin *data, int step, const pair *roots) {
  for (int i=1, j=0; i<N; i++) {
    int bit=N/2;
    while (j & bit) { j ^= bit; bit >>= 1; }
    j |= bit;
    if (j>i) {
      bin tmp=data[j*step];
      data[j*step]=data[i*step];
      data[i*step]=tmp;
    }
  }
  for (int half=1; half<N; half*=2)
    for (int base=0; base<N; base+=2*half)
      for (int j=0; j<half; j++) {
        bin *a=&data[(base+j)*step], *b=a+half*step;
        pair w=roots[j*(N/2/half)], h=mul(w,b->hv), s=mul(w,b->slope);
        b->hv=(pair){a->hv.x-h.x,a->hv.y-h.y};
        b->slope=(pair){a->slope.x-s.x,a->slope.y-s.y};
        a->hv.x+=h.x; a->hv.y+=h.y;
        a->slope.x+=s.x; a->slope.y+=s.y;
      }
}

static float random_unit(uint32_t *state) {
  uint32_t x=(*state+=0x9e3779b9u);
  x=(x^(x>>16))*0x7feb352du;
  x=(x^(x>>15))*0x846ca68bu;
  return (float)((x^(x>>16))>>8)*(1.0f/16777216);
}

static void spectrum(ocean *o) {
  /* Overlapping bands of swell, wind sea and short chop. Keep the
   * highest frequencies well below the lattice Nyquist limit. */
  static const float span[]={ 10.73f, 5.13f, 2.21f };
  static const float peak[]={ 1.26f, 0.76f, 0.32f };
  static const float weight[]={ 0.68f, 0.63f, 0.375f };
  static const float angle[]={ 0.19f, -0.58f, 1.03f };
  uint32_t seed=(uint32_t)o->seed;
  for (int i=0; i<N/2; i++) cw_sincos(2*CW_PI*i/N,&o->roots[i].y,&o->roots[i].x);
  for (int i=0; i<BANDS; i++) {
    band *b=&o->bands[i];
    float sn,cs, length=o->wavelength*span[i];
    cw_sincos(angle[i],&sn,&cs);
    b->scale[0]=cs/length; b->scale[1]=sn/length;
    b->scale[2]=1/(peak[i]*o->wavelength);
    float wind_x,wind_z;
    cw_sincos(fmodf(o->heading,360)*(CW_PI/180)-angle[i],&wind_z,&wind_x);
    float sum=0;
    b->count=0;
    for (int z=-20; z<=20; z++) for (int x=-20; x<=20; x++) {
      float r=sqrtf((float)(x*x+z*z));
      if (r<2 || r>=20) continue;
      float along=(x*wind_x+z*wind_z)/r;
      if (along<=0) continue;
      float q=r*peak[i]/span[i], q2=q*q;
      /* Smooth peak with a k^-4 high-frequency power tail and a
       * directional spread that widens for the shorter waves. */
      float power=2*q2/(1+q2*q2);
      float a=power*power*along*(i==2?1:along)*(0.3f+random_unit(&seed));
      a*=fminf(1,(20-r)*0.25f);
      mode *m=&b->modes[b->count++];
      m->index=((z+N)%N)*N+(x+N)%N;
      m->mirror=((N-z)%N)*N+(N-x)%N;
      m->phase=random_unit(&seed)*2*CW_PI;
      m->omega=sqrtf(9.81f*2*CW_PI*r/length)*o->speed;
      m->kx=2*CW_PI*(cs*x-sn*z)/length;
      m->kz=2*CW_PI*(sn*x+cs*z)/length;
      m->amplitude=a;
      /* Integrate the linear interpolant's power over a texel. Without
       * this correction the shorter bands lose energy between samples. */
      float px=(2+o->roots[abs(x)].x)/3, pz=(2+o->roots[abs(z)].x)/3;
      sum+=a*a*px*pz;
    }
    /* Hs = 4 * RMS. Each travelling cosine has two half-amplitude bins. */
    float norm=0.25f*o->height*weight[i]/sqrtf(2*sum);
    for (int j=0;j<b->count;j++) b->modes[j].amplitude*=norm;
  }
}

static ocean *evaluate(water3d *d, double time) {
  if (!(d->ocean_height>0) || !isfinite(time) || !isfinite(d->ocean_heading)) return NULL;
  float height=fminf(100,d->ocean_height);
  float wavelength=fmaxf(1,fminf(1000,d->ocean_wavelength));
  float speed=d->wave_speed>0 && isfinite(d->wave_speed)?fminf(10,d->wave_speed):1;
  ocean *o=d->ocean;
  if (!o) d->ocean=o=cw_calloc(1,sizeof *o,CW_MEM_RENDER);
  if (o->height!=height || o->wavelength!=wavelength || o->heading!=d->ocean_heading ||
      o->seed!=d->ocean_seed || o->speed!=speed) {
    o->height=height; o->wavelength=wavelength; o->heading=d->ocean_heading;
    o->seed=d->ocean_seed; o->speed=speed;
    spectrum(o);
  } else if (o->time==time) return o;
  o->time=time;
  o->upload=true;
  for (int i=0;i<BANDS;i++) {
    band *b=&o->bands[i];
    bin *data=o->scratch;
    memset(data,0,sizeof o->scratch);
    for (int j=0;j<b->count;j++) {
      const mode *m=&b->modes[j];
      float s,c;
      cw_sincos(m->phase-(float)fmod(time*m->omega,6.283185307179586),&s,&c);
      float x=c*m->amplitude, y=s*m->amplitude;
      /* H + i*dH/dt and dH/dx + i*dH/dz. The opposite frequency
       * conjugates each real field before the pair is packed. */
      data[m->index].hv=(pair){(1+m->omega)*x,(1+m->omega)*y};
      data[m->mirror].hv=(pair){(1-m->omega)*x,-(1-m->omega)*y};
      data[m->index].slope=mul((pair){-m->kz,m->kx},(pair){x,y});
      data[m->mirror].slope=mul((pair){m->kz,-m->kx},(pair){x,-y});
    }
    for (int j=0;j<N;j++) inverse(data+j*N,1,o->roots);
    for (int j=0;j<N;j++) inverse(data+j,N,o->roots);
    for (int j=0;j<AREA;j++) b->values[j]=(sample){data[j].hv.x,data[j].slope.x,data[j].slope.y,data[j].hv.y};
  }
  return o;
}

void cw__ocean_sample(water3d *d, double time, float x, float z, float gain, float *h, float n[3], float *v) {
  ocean *o=evaluate(d,time);
  if (!o || !isfinite(x) || !isfinite(z)) return;
  float dx=0,dz=0;
  for (int i=0;i<BANDS;i++) {
    const band *b=&o->bands[i];
    float u=x*b->scale[0]+z*b->scale[1], w=z*b->scale[0]-x*b->scale[1];
    if (!isfinite(u) || !isfinite(w)) return;
    u=(u-floorf(u))*N; w=(w-floorf(w))*N;
    int ix=(int)u, iz=(int)w;
    float fx=u-ix,fz=w-iz;
    for (int j=0;j<2;j++) for (int k=0;k<2;k++) {
      const sample *p=&b->values[((iz+j)%N)*N+(ix+k)%N];
      float a=(k?fx:1-fx)*(j?fz:1-fz)*gain;
      *h+=a*p->h;
      *v+=a*p->v;
      dx+=a*p->dx;
      dz+=a*p->dz;
    }
  }
  /* Combine raw slopes as in the vertex shader. Normalize in world space. */
  n[0]-=dx; n[2]-=dz;
}

static uint16_t half_signed(float x) { return cw__water_half(fabsf(x)) | (signbit(x)?0x8000:0); }

void cw__ocean_render(water3d *d, double time) {
  ocean *o=evaluate(d,time);
  if (!o) { memset(d->bands,0,sizeof d->bands); return; }
  for (int i=0;i<BANDS;i++) {
    memcpy(d->bands[i],o->bands[i].scale,3*sizeof(float));
    float cells=d->built_sub/(fmaxf(d->built_size[0],d->built_size[1])*d->bands[i][2]);
    float a=d->grid_mode?1:fmaxf(0,fminf(1,(cells-2.5f)/4));
    d->bands[i][3]=a*a*(3-2*a);
  }
  if (!o->upload) return;
  o->upload=false;
  for (int i=0;i<BANDS;i++) for (int z=0;z<=N;z++) for (int x=0;x<=N;x++) {
    sample p=o->bands[i].values[(z%N)*N+x%N];
    uint16_t *t=&o->pixels[((i*WIDTH+z)*WIDTH+x)*4];
    t[0]=half_signed(p.h); t[1]=half_signed(p.dx); t[2]=half_signed(p.dz); t[3]=half_signed(p.v);
  }
  if (!d->ocean_id) {
    d->ocean_id=cw_pass_texture_new(WIDTH,HEIGHT,CW_RT_RGBA16F,o->pixels);
    if (!d->ocean_id) { o->upload=true; memset(d->bands,0,sizeof d->bands); return; }
#if CW_WGPU
    if (cw_gpu_backend()==CW_GPU_WEBGPU)
      d->ocean_tex=t3_texture_from_wgpu(cw__pw_texture(d->ocean_id),cw__pw_view(d->ocean_id),WIDTH,HEIGHT,1,false,false);
    else
#endif
      d->ocean_tex=t3_texture_from_gl(d->ocean_id,WIDTH,HEIGHT,1,false,false);
    if (!d->ocean_tex) {
      cw_pass_texture_free(d->ocean_id);
      d->ocean_id=0;
      o->upload=true;
      memset(d->bands,0,sizeof d->bands);
      return;
    }
    d->ocean_tex->mag_filter=d->ocean_tex->min_filter=T3_LINEAR;
  } else {
#if CW_WGPU
    if (cw_gpu_backend()==CW_GPU_WEBGPU)
      cw__pw_write_2d(d->ocean_id,WIDTH,HEIGHT,o->pixels,WIDTH*8);
    else
#endif
    {
      GLint prev=0;
      glGetIntegerv(GL_TEXTURE_BINDING_2D,&prev);
      glBindTexture(GL_TEXTURE_2D,d->ocean_id);
      glTexSubImage2D(GL_TEXTURE_2D,0,0,0,WIDTH,HEIGHT,GL_RGBA,GL_HALF_FLOAT,o->pixels);
      glBindTexture(GL_TEXTURE_2D,(GLuint)prev);
    }
  }
}
