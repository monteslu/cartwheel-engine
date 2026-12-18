/* Alpine Lake. Terrain, submerged shelf and shoreline all sample the same basin. */
#include "cartwheel/debug.h"
#include "cartwheel/input.h"
#include "cartwheel/noise.h"
#include "cartwheel/platform.h"
#include "cartwheel/render3d.h"
#include "cartwheel/scene_file.h"
#include "cartwheel/water.h"
#include <math.h>
#include <stdlib.h>

typedef t3_vec3 V;
#define P(x,y,z) ((V){(x),(y),(z)})
#define TAU 6.28318530718f
static cw_node root, camera;
static cw_action viewpoint;
static float lift;
static cw_noise detail, ridge;
static int32_t ticks, trees, valid, wide;
static uint32_t seed = 9173;
static float rand01(void) {
  seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5;
  return (float)(seed >> 8) / 16777216;
}
static float sat(float x) { return fminf(1,fmaxf(x,0)); }
static V tint(V c,float v) { return t3_vec3_scale(c,v); }
static V mix(V a,V b,float f) { return t3_vec3_add(tint(a,1-f),tint(b,f)); }
static float grain(float x,float z) { return cw_noise_2d(&detail,x,z); }

static float basin(float x,float z) {
  float bank = hypotf((x-20)*1.19f,z+7)-55 + 8*grain(x*.044f,z*.044f);
  float shelf = .18f*bank + .15f*grain(x*.34f,z*.34f);
  float hills = fmaxf(0,bank-4)*(.11f+.24f*grain(x*.029f,z*.029f));
  return fmaxf(-13,shelf+hills);
}
static float land(float x,float z) {
  float d = hypotf(x,z);
  float near = basin(x,z);
  if (d<90) return near;
  float lift = .32f + 1.13f*expf(-.00011f*(x+79)*(x+79)) + .76f*grain(x*.006f,z*.006f);
  float crags = cw_noise_2d(&ridge,x+.12f*z,z*.73f);
  float mountain = 10 + (d-90)*(.046f+.18f*lift+.103f*crags);
  return near+(mountain-near)*sat((d-90)/60);
}

/* Keep the index buffer shared across each continuous surface. */
typedef struct { V *pos,*rgb; uint32_t *ix; int n,k; } Batch;
static Batch batch(int n,int triangles) {
  return (Batch){malloc(sizeof(V)*n),malloc(sizeof(V)*n),malloc(sizeof(uint32_t)*3*triangles),0,0};
}
static int vertex(Batch *b,V p,V color) {
  b->pos[b->n]=p;
  b->rgb[b->n]=color;
  return b->n++;
}
static void tri(Batch *b,int i,int j,int k) {
  b->ix[b->k++]=i; b->ix[b->k++]=j; b->ix[b->k++]=k;
}
/* Sixteen sprays of needles. Branch cards vary independently down the stem. */
enum { TILE=256, ATLAS=TILE*4 };
static void stroke(uint8_t *px, int tile, float x, float y, float dx, float dy, float radius, float light) {
  int steps=1+(int)(2*hypotf(dx,dy));
  for(int i=0;i<=steps;i++) {
    float f=(float)i/steps;
    float u=x+dx*f,v=y+dy*f;
    float r=radius*(1-.56f*f);
    for(int a=(int)(u-r);a<=u+r;a++) for(int b=(int)(v-r);b<=v+r;b++) {
      if(a<2 || b<2 || a>=TILE-2 || b>=TILE-2) continue;
      uint8_t *p=px+4*((tile/4*TILE+b)*ATLAS+tile%4*TILE+a);
      float value=light*(.75f+.25f*f);
      if(p[0]<value) {
        p[0]=p[1]=p[2]=(uint8_t)value;
        p[3]=255;
      }
    }
  }
}
static t3_texture *spruce(void) {
  uint8_t *px=calloc(ATLAS*ATLAS,4);
  uint32_t state=seed;
  for(int tile=0;tile<16;tile++) {
    /* Leave sky between the secondary twigs even after mip filtering.
     * A displaced leader gives each crown its own silhouette. */
    float bend=40*(rand01()-.5f);
    stroke(px,tile,128,252,bend,-240,4,112);
    for(int i=0;i<15;i++) {
      float f=(i+.8f*rand01())/15,side=i%2?1:-1;
      float x=128+bend*f,y=252-f*240;
      float dx=side*(.52f+.48f*rand01())*(108-94*f);
      float dy=-(15+rand01()*59)*(1-.66f*f);
      float light=126+69*rand01();
      stroke(px,tile,x,y,dx,dy,2.6f,light*.68f);
      for(int j=0;j<10;j++) {
        float q=(j+rand01())/10;
        float len=(12+22*rand01())*(1-.42f*f);
        float lean=(rand01()-.21f)*len*side;
        float u=x+q*dx,v=y+q*dy;
        stroke(px,tile,u,v,lean,-len,1.9f,light);
        for(int k=0;k<10;k++) {
          float t=rand01(),w=(rand01()-.5f)*17;
          float h=4+9*rand01();
          stroke(px,tile,u+t*lean,v-t*len,w,-h,.84f,light+58*t);
        }
      }
    }
  }
  /* Transparent texels still contribute RGB to the mip chain. */
  for(int i=0;i<ATLAS*ATLAS;i++)
    if(!px[i*4+3]) px[i*4]=px[i*4+1]=px[i*4+2]=162;
  seed=state;
  t3_texture *tx=t3_texture_new(ATLAS,ATLAS,px);
  free(px);
  return tx;
}

/* Rose quartz and dark mica. Derive the albedo and slopes from one height
 * field. Blend opposite edges, then warp the projection in world space. */
static t3_texture *granite_map,*granite_normal;
static void make_granite(void) {
  enum { N=512 };
  float *field=malloc(N*N*sizeof(float));
  uint8_t *rgb=malloc(N*N*4),*normal=malloc(N*N*4);
  uint32_t state=seed;
  for(int j=0;j<N;j++) for(int i=0;i<N;i++) {
    float u=(float)i/N,v=(float)j/N;
    float x=u*23,z=v*23;
    float a=u*u*(3-2*u),d=v*v*(3-2*v);
    float h=(1-d)*((1-a)*grain(x,z)+a*grain(x-23,z))
            +d*((1-a)*grain(x,z-23)+a*grain(x-23,z-23));
    float flake=rand01()-.5f;
    field[j*N+i]=h+.21f*flake;
    float value=sat(.49f+.81f*h+.53f*flake);
    int k=4*(j*N+i);
    rgb[k]=(uint8_t)(255*value);
    rgb[k+1]=(uint8_t)(24+214*value);
    rgb[k+2]=(uint8_t)(39+201*value);
    rgb[k+3]=255;
  }
  seed=state;
  for(int j=0;j<N;j++) for(int i=0;i<N;i++) {
    float dx=field[j*N+(i+1)%N]-field[j*N+(i+N-1)%N];
    float dy=field[((j+1)%N)*N+i]-field[((j+N-1)%N)*N+i];
    V n=t3_vec3_normalize(P(-dx,dy,.43f));
    int k=4*(j*N+i);
    normal[k]=(uint8_t)(127.5f*(1+n.x));
    normal[k+1]=(uint8_t)(127.5f*(1+n.y));
    normal[k+2]=(uint8_t)(127.5f*(1+n.z));
    normal[k+3]=255;
  }
  t3_texture *map=t3_texture_new(N,N,rgb),*nm=t3_texture_new(N,N,normal);
  free(field); free(rgb); free(normal);
  map->wrap_s=map->wrap_t=nm->wrap_s=nm->wrap_t=T3_REPEAT;
  granite_map=map;
  granite_normal=nm;
}
static void granite(t3_geometry *g, t3_material *m, const Batch *b) {
  t3_material_set_map(m,granite_map);
  t3_material_set_texture(m,T3_NORMAL_MAP,granite_normal);
  float *uv=malloc(b->n*2*sizeof(float));
  for(int i=0;i<b->n;i++) {
    V v=b->pos[i];
    uv[2*i]=.48f*v.x-.24f*v.z+.18f*v.y+.19f*sinf(1.13f*v.z);
    uv[2*i+1]=.39f*v.z+.17f*v.x-.37f*v.y+.13f*cosf(v.x*.93f);
  }
  t3_attribute *a=t3_attribute_new(T3_FLOAT32,uv,b->n,2);
  t3_geometry_set_attribute(g,T3_ATTR_UV,a);
  t3_release(a); free(uv);
}

enum Surface { ROCK, LAND, LEAVES, PLAIN };
static void submit(Batch b,const char *name,enum Surface surface) {
  bool leaves=surface==LEAVES;
  t3_geometry *g=t3_geometry_new();
  t3_attribute *p=t3_attribute_new(T3_FLOAT32,b.pos,b.n,3);
  t3_attribute *c=t3_attribute_new(T3_FLOAT32,b.rgb,b.n,3);
  t3_attribute *i=t3_attribute_new(T3_UINT32,b.ix,b.k,1);
  t3_geometry_set_attribute(g,T3_ATTR_POSITION,p);
  t3_geometry_set_attribute(g,T3_ATTR_COLOR,c);
  t3_geometry_set_index(g,i);
  t3_release(p); t3_release(c); t3_release(i);
  if (leaves) {
    float *uv=malloc(2*b.n*sizeof(float));
    for(int n=0;n<b.n;n+=4) {
      int tile=(int)(rand01()*16);
      for(int j=0;j<4;j++) {
        uv[2*(n+j)]=(tile%4+(j&1))*.25f;
        uv[2*(n+j)+1]=(tile/4+(j>>1))*.25f;
      }
    }
    t3_attribute *a=t3_attribute_new(T3_FLOAT32,uv,b.n,2);
    t3_geometry_set_attribute(g,T3_ATTR_UV,a);
    t3_release(a); free(uv);
  }
  if(leaves) {
    /* Shade each spray as a bowed fan. Vary the normal across the
     * branch so a whole card never catches the same highlight. */
    V *normals=malloc(b.n*sizeof(V));
    for(int j=0;j<b.n;j+=4) {
      V across=t3_vec3_normalize(t3_vec3_sub(b.pos[j+1],b.pos[j]));
      V along=t3_vec3_normalize(t3_vec3_sub(b.pos[j+2],b.pos[j]));
      V up=t3_vec3_normalize(t3_vec3_cross(across,along));
      for(int k=0;k<4;k++) {
        V bend=t3_vec3_add(tint(across,k&1?.93f:-.93f),tint(along,k&2?.92f:-.25f));
        normals[j+k]=t3_vec3_normalize(t3_vec3_add(up,bend));
      }
    }
    t3_attribute *normal=t3_attribute_new(T3_FLOAT32,normals,b.n,3);
    t3_geometry_set_attribute(g,T3_ATTR_NORMAL,normal);
    t3_release(normal); free(normals);
  } else t3_geometry_compute_vertex_normals(g);
  t3_material *m=t3_mesh_standard_material_new(0xffffff);
  m->vertex_colors=true;
  m->roughness=leaves?.88f:.72f;
  if (surface==ROCK || surface==LAND) {
    granite(g,m,&b);
    m->normal_scale=(t3_vec2){.51f,.51f};
    m->roughness=surface==LAND?.93f:.58f;
  }
  free(b.pos); free(b.rgb); free(b.ix);
  if (leaves) {
    t3_texture *tx=spruce();
    t3_material_set_map(m,tx);
    t3_release(tx);
    m->alpha_test=.25f;
    m->side=T3_DOUBLE_SIDE;
  }

  t3_mesh *mesh=t3_mesh_new(g,m);
  mesh->base.cast_shadow=mesh->base.receive_shadow=true;
  cw_node n=cw_node_new("Node3D",name);
  cw_node_add_child(root,n);
  cw_node3d_set_object(n,&mesh->base);
  t3_release(mesh); t3_release(m); t3_release(g);
}
static void terrain(void) {
  enum { N=580,M=460 };
  Batch b=batch((N+1)*(M+1),2*N*M);
  for (int j=0;j<=M;j++) for (int i=0;i<=N;i++) {
    float u=2.f*i/N-1,v=(float)j/M;
    float x=u*(20+410*u*u),z=62-v*(54+420*v*v);
    float y=land(x,z);
    float slope=hypotf(land(x+.35f,z)-y,land(x,z+.35f)-y)/.35f;
    float patch=grain(x*.24f,z*.24f);
    V granite=mix(P(.12f,.14f,.16f),P(.44f,.38f,.28f),sat(.54f+patch));
    V moss=mix(P(.024f,.067f,.015f),P(.23f,.29f,.055f),sat(.48f+grain(x*.12f,z*.12f)));
    V c=mix(granite,moss,sat((y-.18f)*2)*sat(2-2*slope)*sat((54-y)*.09f));
    float snow=sat((y-56+17*patch)*.06f)*sat(2.5f-1.7f*slope);
    c=mix(c,P(.93f,.96f,1),snow);
    c=tint(c,(.49f+.44f*rand01())*(.36f+.64f*sat(y*2)));
    int k=vertex(&b,P(x,y,z),tint(c,1.95f));
    if(i && j) {
      tri(&b,k-N-2,k-N-1,k);
      tri(&b,k-N-2,k,k-1);
    }
  }
  submit(b,"Cirque",LAND);
}
/* Fractured granite. Compress the lower half into the beach and darken
 * minerals inside the splash zone. Higher tessellation on the near shelf. */
static void scree(void) {
  enum { LIMIT=1200, SIDES=58, ROWS=32 };
  Batch b=batch(240*(2+SIDES*ROWS)+LIMIT*62,240*SIDES*(2*ROWS)+LIMIT*120);
  int dense=0;
  int count=0;
  for(int i=0;i<12400 && count<LIMIT;i++) {
    bool near=i<1800;
    float x=near?-15+rand01()*15:rand01()*155-77;
    float z=near?16+rand01()*25:rand01()*129-85;
    float y=basin(x,z);
    if(!near && z>13 && x>-19 && x<6) continue;
    if(fabsf(y)>(near?.95f:1.3f) || grain(.34f*x,.34f*z)<-.24f) continue;
    float size=rand01(),r=.045f+(near?.77f:1.4f)*size*size*size;
    float aspect=.45f+.72f*rand01(),height=.36f+rand01()*.59f;
    float axis=rand01()*TAU,ca=cosf(axis),sa=sinf(axis);
    V base=mix(P(.045f,.06f,.062f),P(.19f,.175f,.152f),rand01());
    int sides=near && r>.18f && z>26 && dense<240?SIDES:10;
    int rows=sides==SIDES?ROWS:6;
    if(sides==SIDES) dense++;
    int top=vertex(&b,P(x,y+r*height,z),base);
    for(int j=1;j<=rows;j++) {
      float theta=.5f*TAU*j/(rows+1);
      float v=cosf(theta),radius=powf(sinf(theta),.69f);
      for(int k=0;k<sides;k++) {
        float a=k*TAU/sides;
        float u=cosf(a)*radius,w=sinf(a)*radius;
        float f=r*(1+.33f*grain(u+.69f*v+x,w-.6f*v+z));
        float h=y+f*(height*v+.15f*w+.018f*grain(17*u+x,17*w+v));
        float px=x+f*(u*ca-w*aspect*sa),pz=z+f*(w*aspect*ca+u*sa);
        float damp=.24f+.76f*sat((h-.035f)*9);
        V c=tint(base,(.67f+.43f*grain(px*7,pz*7)+.58f*rand01())*damp);
        int q=vertex(&b,P(px,h,pz),tint(c,2.24f)),next=k==sides-1?q+1-sides:q+1;
        if(j==1) tri(&b,top,next,q);
        else {
          tri(&b,q-sides,next-sides,q);
          tri(&b,q,next-sides,next);
        }
      }
    }
    int bottom=vertex(&b,P(x,y-height*r,z),tint(base,.2f));
    for(int k=0;k<sides;k++) tri(&b,bottom,bottom-sides+k,bottom-sides+(k+1)%sides);
    count++;
  }
  submit(b,"Moraine",ROCK);
}

static void reeds(void) {
  enum { CLUMPS=2300, BLADES=22 };
  Batch b=batch(CLUMPS*BLADES*3,CLUMPS*BLADES);
  int total=0;
  for(int i=0;i<23000 && total<CLUMPS;i++) {
    float x=rand01()*16-19,z=rand01()*28+13;
    float y=basin(x,z);
    if(y<.055f || y>1.8f || grain(x*.81f,z*.81f)<-.06f) continue;
    float h=.07f+.32f*rand01();
    V c=mix(P(.052f,.12f,.009f),P(.23f,.31f,.058f),rand01());
    for(int j=0;j<BLADES;j++) {
      float a=rand01()*TAU;
      float dx=cosf(a)*h,dz=sinf(a)*h;
      float r=rand01()*.55f;
      V foot=P(x+r*dx,y-.07f,z+r*dz);
      V tip=P(foot.x+dx*.51f,y+h*(1-r)*(.5f+.7f*rand01()),foot.z+dz*.37f);
      float w=h*(.015f+.034f*rand01());
      int k=vertex(&b,P(foot.x-w,foot.y,foot.z),tint(c,.22f));
      vertex(&b,P(foot.x+w,foot.y,foot.z),tint(c,.48f));
      vertex(&b,tip,tint(c,1+rand01()*.7f));
      tri(&b,k,k+1,k+2);
    }
    total++;
  }
  submit(b,"Sedge",PLAIN);
}

static void spray(Batch *b,V base,V tip,V span,V c) {
  int k=vertex(b,t3_vec3_sub(base,span),tint(c,.44f));
  vertex(b,t3_vec3_add(base,span),tint(c,.44f));
  vertex(b,t3_vec3_sub(tip,span),tint(c,1.48f));
  vertex(b,t3_vec3_add(tip,span),tint(c,1.48f));
  tri(b,k,k+1,k+3); tri(b,k,k+3,k+2);
}

static void forest(void) {
  enum { LIMIT=1700, BRANCHES=70 };
  Batch b=batch(LIMIT*BRANCHES*4,LIMIT*BRANCHES*2);
  enum { SPRAYS=228000, SHRUBS=2600, STEMS=13 };
  Batch tips=batch((SPRAYS+SHRUBS*STEMS)*4,(SPRAYS+SHRUBS*STEMS)*2);
  Batch stems=batch(LIMIT*12,LIMIT*12);
  for(int i=0;i<8000 && trees<LIMIT;i++) {
    float x=rand01()*200-100,z=rand01()*148-102;
    float y=land(x,z);
    if(y<.58f || y>30 || fabsf(x)>(50-z)*1.4f || grain(x*.07f,z*.07f)<-.37f) continue;
    /* Open a swath of low growth toward the pass and vary the
     * canopy height over groups of trees along the shore. */
    float grove=grain(x*.049f,z*.049f);
    float pass=expf(-.0018f*(x-12)*(x-12));
    float h=(4+rand01()*14)*(.77f+.67f*grove)*(1-.66f*pass);
    float width=h*(.123f+rand01()*.125f);
    V green=mix(P(.032f,.15f,.072f),P(.18f,.36f,.075f),rand01());
    float a=rand01()*TAU;
    for(int j=0;j<6;j++) {
      float t=a+j*TAU/6;
      V offset=P(.013f*h*cosf(t),0,.013f*h*sinf(t));
      int k=vertex(&stems,t3_vec3_add(P(x,y-.44f,z),offset),P(.047f,.022f,.013f));
      vertex(&stems,t3_vec3_add(P(x,y+h,z),tint(offset,.025f)),P(.17f,.094f,.049f));
      int next=j==5?k-10:k+2;
      tri(&stems,k,k+1,next); tri(&stems,k+1,next+1,next);
    }
    bool nearby=hypotf(x,z-40)<107;
    float skirt=.09f+.18f*rand01();
    for(int j=0;j<BRANCHES;j++) {
      float f=(j+rand01())/BRANCHES;
      float r=width*powf(1-f,.61f)*(.38f+rand01()*.85f);
      a+=2.16f+rand01()*.45f;
      float dx=cosf(a)*r,dz=sinf(a)*r;
      V base=P(x,y+(skirt+(1-skirt)*f)*h,z);
      V tip=P(x+dx,base.y+r*(.67f*f-.61f+.32f*(r/width-.5f)),z+dz);
      V c=tint(green,(1.16f+.83f*f)*(.85f+.7f*rand01()));
      V span=P(-dz*.58f,r*(rand01()-.5f)*.83f,dx*.58f);
      bool close=nearby && r>.26f && tips.n+12<=SPRAYS*4;
      spray(&b,base,tip,close?tint(span,.48f):span,c);
      if(close) {
        /* Drooping side shoots break the flat outline of long boughs.
         * Preserve the random stream for the surrounding trees. */
        uint32_t state=seed;
        for(int k=0;k<3;k++) {
          float side=(j+k)%2?1:-1;
          float f0=.12f+.15f*k+.14f*rand01();
          V from=mix(base,tip,f0);
          /* Sequence the draws explicitly across native and Wasm compilers. */
          float across=side*(.57f+.41f*rand01())*(1-.6f*f0);
          float along=f0+.19f+.27f*rand01();
          V to=t3_vec3_add(mix(base,tip,along),tint(span,across));
          to.y-=r*(.04f+.28f*rand01());
          V spread=P(-side*dx*.13f-dz*.09f,r*(.1f+.18f*rand01()),-side*dz*.13f+dx*.09f);
          spray(&tips,from,to,spread,tint(c,.82f+.72f*rand01()));
        }
        seed=state;
      }
    }
    trees++;
  }
  submit(stems,"Trunks",PLAIN);
  submit(b,"Spruce",LEAVES);
  uint32_t state=seed;
  /* Low, sunlit clusters follow the contour above the wet margin. */
  int shrubs=0;
  for(int i=0;i<48000 && shrubs<SHRUBS;i++) {
    float x=rand01()*144-68,z=rand01()*138-84;
    float y=land(x,z);
    if(hypotf(x+6.3f,z-38)<13 || y<.14f || y>3.7f || grain(x*.28f,z*.28f)<-.16f) continue;
    float h=.28f+1.16f*rand01();
    V c=mix(P(.048f,.14f,.013f),P(.24f,.35f,.042f),rand01());
    V base=P(x,y-.17f,z);
    for(int j=0;j<STEMS;j++) {
      float a=TAU*rand01(),r=.18f+.85f*rand01();
      float dx=cosf(a)*h,dz=sinf(a)*h;
      V tip=P(x+dx*r,y+h*(1.23f-r)*(.49f+.54f*rand01()),z+dz*r);
      spray(&tips,base,tip,P(-.35f*dz,h*.21f,.35f*dx),tint(c,.88f+.63f*rand01()));
    }
    shrubs++;
  }
  submit(tips,"Shoots",LEAVES);
  seed=state;
}

static void init(void *user) {
  (void)user;
  root=cw_node_get(cw_tree_root(cw_scene_app_tree()),"Root");
  camera=cw_node_get(root,"Camera");
  detail=cw_noise_default();
  detail.frequency=1;
  detail.fractal=CW_NOISE_FRACTAL_FBM;
  detail.octaves=4;
  ridge=detail;
  ridge.frequency=.0055f;
  ridge.fractal=CW_NOISE_FRACTAL_RIDGED;
  ridge.octaves=7;
  viewpoint=cw_action_add("viewpoint",.5f);
  cw_action_bind_text(viewpoint,"key:space, pad:south");
  lift=0;
  trees=valid=wide=ticks=0;
  seed=9173;
  make_granite();
  terrain();
  forest();
  scree();
  t3_release(granite_map); t3_release(granite_normal);
  granite_map=granite_normal=NULL;
  reeds();
  enum { N=512 };
  float *depth=malloc(N*N*sizeof(float));
  for(int j=0;j<N;j++) for(int i=0;i<N;i++)
    depth[j*N+i]=fmaxf(0,-basin((i+.5f)*176/N-88,(j+.5f)*176/N-88));
  valid=cw_water_set_floor_depth(cw_node_get(root,"Water"),depth,N,N);
  free(depth);
  cw_debug_i32("lake.depth",&valid);
  cw_debug_i32("lake.trees",&trees);
  cw_debug_i32("lake.tick",&ticks);
  cw_debug_i32("lake.wide",&wide);
  cw_debug_f32("lake.lift",&lift);
}
static void fixed(void *user,double dt) {
  (void)user;
  if (++ticks==2 && cw_test_env("ALPINE_WIDE")) { wide=1; lift=1; }
  if (cw_action_just_pressed(0,viewpoint)) wide=!wide;
  lift=sat(lift+(wide?1:-1)*(float)dt*.32f);
  float t=lift*lift*(3-2*lift);
  V eye=mix(P(-6.3f,1.76f,38),P(8,12,47),t);
  /* Swing over the water to keep the closest branches out of the lens. */
  eye.z-=12*t*(1-t);
  cw_node3d_set_position(camera,eye);
  cw_node3d_look_at(camera,P(0,1,-50),P(0,1,0));
}
cw_app_desc cw_main(int argc,char **argv) {
  (void)argc; (void)argv;
  static cw_app_desc app={.title="Alpine Lake",.width=1920,.height=1080,.debug=true,.init=init,.fixed_update=fixed};
  return cw_scene_app("main.cwscene",&app);
}
