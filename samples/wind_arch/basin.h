/* A static apron fits under the signed-field outcrop. Graded spacing
 * near the valley gives way to a broad, irregular skyline. Bake diffuse
 * light and haze once, leaving the streaming budget for the arch. */
static float clamp01(float x) { return fmaxf(0,fminf(1,x)); }
static float ramp(float x,float a,float b) { return fade(clamp01((x-a)/(b-a))); }
static t3_color mix_rgb(t3_color a,t3_color b,float t) {
  return (t3_color){a.r+(b.r-a.r)*t,a.g+(b.g-a.g)*t,a.b+(b.b-a.b)*t};
}

static float apron(float x,float z) {
  float r=sqrtf(x*x+z*z);
  float a=noise3(.075f*x,.02f*z,.06f*z),b=noise3(.22f*x,.19f*z,9.6f);
  float h=-.22f+.96f*a+.47f*b+.17f*noise3(.63f*x,2,.64f*z);
  h+=(1.67f-.32f*a-.27f*b-.035f*z)*(1-ramp(r,13,23));
  h-=.7f*ramp(r,16,28);
  h+=ramp(r,15,52)*(3.4f*a+1.2f*b-2);
  if(r>43) {
    float u=.006f*x+.048f*a,v=.006f*z+.032f*b;
    float ridge=1-fabsf(noise3(u,v,4.34f));
    float crag=noise3(2.3f*u,3.7f*v,2.2f);
    h+=ramp(r,43,124)*(8*ridge*ridge+7*crag+3*a-3);
    h+=ramp(r,90,270)*(33*ridge*ridge+16*crag+22*noise3(.012f*x,.012f*z,1.5f)-5);
  }
  return h;
}

static float spacing(float t) {
  float u=t*t;
  return t*(34+40*u+348*u*u*u);
}

/* Keep the grit finer than the larger flecks in the vertex colors.
 * The projection bends with the local relief and changing soil. */
static t3_texture *grit;
static void make_grit(void) {
  enum { S=512 };
  uint8_t *texels=malloc(S*S*4);
  if(!texels) return;
  for(int i=0;i<S*S;i++) {
    float fine=value(i+1140);
    float grain=noise3((i%S)*.35f,9,(i/S)*.33f);
    float a=.81f+.105f*fine+.07f*grain;
    texels[i*4]=(uint8_t)(255*clamp01(a+.03f*grain));
    texels[i*4+1]=(uint8_t)(255*clamp01(a));
    texels[i*4+2]=(uint8_t)(255*clamp01(a-.03f*grain));
    texels[i*4+3]=255;
  }
  grit=t3_texture_new(S,S,texels);
  grit->wrap_s=grit->wrap_t=T3_REPEAT;
  free(texels);
}

static void landscape_mesh(t3_vec3 *position,t3_color *color,int n,uint16_t *index,int at) {
  t3_geometry *g=t3_geometry_new();
  t3_attribute *pos=t3_attribute_new(T3_FLOAT32,position,n,3);
  t3_attribute *rgb=t3_attribute_new(T3_FLOAT32,color,n,3);
  t3_attribute *idx=t3_attribute_new(T3_UINT16,index,at,1);
  t3_geometry_set_attribute(g,T3_ATTR_POSITION,pos);
  t3_geometry_set_attribute(g,T3_ATTR_COLOR,rgb);
  t3_geometry_set_index(g,idx);
  t3_release(pos); t3_release(rgb); t3_release(idx);
  t3_material *m=t3_mesh_basic_material_new(0xffffff);
  m->vertex_colors=true;
  if(grit) {
    float *uv=malloc(n*2*sizeof(float));
    for(int i=0;i<n;i++) {
      t3_vec3 p=position[i];
      float bend=noise3(.25f*p.x,p.y*.16f,.22f*p.z);
      uv[i*2]=(p.x+.72f*bend+.37f*p.y)/8;
      uv[i*2+1]=(p.z-.59f*bend+.64f*p.y)/8;
    }
    t3_attribute *tex=t3_attribute_new(T3_FLOAT32,uv,n,2);
    free(uv);
    t3_geometry_set_attribute(g,T3_ATTR_UV,tex);
    t3_release(tex);
    t3_material_set_map(m,grit);
  }
  t3_mesh *mesh=t3_mesh_new(g,m);
  t3_object_add(&scene->base,mesh);
  t3_release(mesh); t3_release(m); t3_release(g);
}

/* Scatter eroded fragments on the same vertices as the soil. A broad
 * patch mask and a skewed size distribution keep the talus irregular. */
static void talus(t3_vec3 *ground,t3_color *soil,int side,int rows) {
  enum { COUNT=1250, RING=7, V=3*RING+1 };
  static t3_vec3 p[V*COUNT];
  static t3_color c[V*COUNT];
  static uint16_t indices[COUNT*RING*15];
  int count=0,at=0;
  for(int k=0;k<rows*side && count<COUNT;k++) {
    t3_vec3 o=ground[k];
    float r2=o.x*o.x+o.z*o.z;
    if(r2<39 || r2>1156 || value(k+1234)<.71f) continue;
    float patch=noise3(.20f*o.x,6,.20f*o.z);
    if(patch+.37f*value(k+833)<.05f) continue;
    float t=.5f+.5f*value(k+187);
    float size=.066f+.86f*t*t*t*t*t*(.8f+.52f*patch);
    float h=size*(.55f+.35f*value(k+571));
    float yaw=value(k+1324)*3.14f,cs=cosf(yaw),sn=sinf(yaw);
    float tint=value(k+8942);
    t3_color stone={.32f+.15f*tint,.174f+.106f*tint,.109f+.096f*tint};
    float sun=visibility(t3_v3(o.x,o.y+h,o.z));
    int start=count++*V;
    for(int j=0;j<3;j++) for(int i=0;i<RING;i++) {
      int b=start+j*RING+i;
      float a=(i+.18f*value(99691+b))*6.2831853f/RING;
      float d=size*(j==2?.69f:1)*(.96f+.32f*value(37024+b));
      float u=cosf(a)*d,v=sinf(a)*d*.69f;
      float x=u*cs-v*sn,z=v*cs+u*sn;
      float y=h*((j==0?-1:j==1?.32f:.79f)+.22f*value(82930+b));
      p[b]=t3_v3(o.x+x,o.y+y,o.z+z);
      float light=(.06f+.045f*j+sun*clamp01((-.81f*x+.38f*z+.65f*y)/size))*(j==0?.15f:1)*(.94f+.31f*value(b+184));
      c[b]=(t3_color){stone.r*light,stone.g*light,stone.b*light+.018f};
      int next=start+j*RING+(i+1)%RING;
      indices[at++]=b; indices[at++]=j==2?start+V-1:b+RING; indices[at++]=next;
      if(j<2) { indices[at++]=next; indices[at++]=b+RING; indices[at++]=next+RING; }
    }
    p[start+V-1]=t3_v3(o.x,o.y+h,o.z);
    c[start+V-1]=(t3_color){stone.r*(.24f+.62f*sun),stone.g*(.24f+.54f*sun),stone.b*(.32f+.46f*sun)};
    int span=(int)(size*8)+1;
    for(int row=-span;row<=span;row++) for(int col=-span;col<=span;col++) {
      int idx=(k/side+row)*side+(k%side+col+side)%side;
      if(idx<0 || idx>=rows*side) continue;
      float x=ground[idx].x-o.x-.5f*h,z=ground[idx].z-o.z+.26f*h;
      float shade=.24f+.76f*ramp((x*x+z*z)/(size*size),.34f,2.25f);
      soil[idx].r*=shade; soil[idx].g*=shade; soil[idx].b*=.3f+.7f*shade;
    }
  }
  if(count) landscape_mesh(p,c,count*V,indices,at);
}

/* Grass grows along damp seams. The root shadows are part of the soil
 * colors and the sunlit blade tips pick up straw and jade tones. */
static void grass(t3_vec3 *ground,t3_color *soil,int n) {
  enum { MAX=18000 };
  static t3_vec3 p[3*MAX];
  static t3_color c[3*MAX];
  static uint16_t idx[3*MAX];
  int at=0;
  for(int k=0;k<n && at<3*MAX;k++) {
    t3_vec3 o=ground[k];
    float r=o.x*o.x+o.z*o.z;
    if(r<48 || r>1390 || soil[k].g<soil[k].r*.79f || value(k+9413)<-.19f) continue;
    float growth=noise3(.46f*o.x,.36f*o.z,1.6f)+.55f*value(k+1476);
    if(growth<-.22f) continue;
    float h=.20f+.16f*growth;
    int blades=6+(int)(7*growth);
    float light=clamp01(.28f+soil[k].g*5);
    for(int b=0;b<blades && at<3*MAX;b++,at+=3) {
      float x=o.x+.13f*value(at+238),z=o.z+.14f*value(at+3181);
      float a=3.14f*value(at+78),u=.026f*sinf(a),v=.026f*cosf(a);
      float l=h*(1+.65f*value(at+855)),t=light*(.85f+.35f*value(at+383));
      p[at]=t3_v3(x-u,o.y-.085f,z-v);
      p[at+1]=t3_v3(x+u,o.y-.085f,z+v);
      p[at+2]=t3_v3(x+.56f*l*value(at+819),o.y+l,z+.51f*l*value(at+221));
      c[at]=c[at+1]=(t3_color){.028f,.038f,.008f};
      c[at+2]=(t3_color){(.48f+.33f*value(at+143))*t,.54f*t,.11f*t};
      for(int j=0;j<3;j++) idx[at+j]=at+j;
    }
    soil[k].r*=.56f; soil[k].g*=.68f; soil[k].b*=.59f;
  }
  if(at) landscape_mesh(p,c,at,idx,at);
}

static void add_basin(void) {
  enum { SIDE=512,ROWS=124,N=SIDE*ROWS };
  static t3_vec3 position[N];
  static t3_color color[N];
  static uint16_t index[6*SIDE*(ROWS-1)];
  int at=0;
  for(int j=0;j<ROWS;j++) for(int i=0;i<SIDE;i++) {
    int k=j*SIDE+i, next=j*SIDE+(i+1)%SIDE;
    float theta=(i+.29f*value(k+190)+.22f*(j%2))*(6.2831853f/SIDE);
    float radius=spacing((j+(j?.24f*value(k+71421):0))/(ROWS-1));
    float x=cosf(theta)*radius,z=sinf(theta)*radius;
    position[k]=t3_v3(x,apron(x,z),z);
    if(j) {
      index[at++]=k-SIDE; index[at++]=next; index[at++]=k;
      index[at++]=k-SIDE; index[at++]=next-SIDE; index[at++]=next;
    }
  }
  for(int j=0;j<ROWS;j++) for(int i=0;i<SIDE;i++) {
    int k=j*SIDE+i;
    t3_vec3 p=position[k];
    t3_vec3 dz=t3_vec3_sub(position[j*SIDE+(i+1)%SIDE],position[j*SIDE+(i+SIDE-1)%SIDE]);
    t3_vec3 dx=t3_vec3_sub(position[k+(j<ROWS-1)*SIDE],position[k-(j>0)*SIDE]);
    if (!j) dz=t3_v3(-dx.z,0,dx.x);
    t3_vec3 n=t3_vec3_normalize(t3_vec3_cross(dz,dx));
    float r=sqrtf(p.x*p.x+p.z*p.z);
    float grain=value(54135+k);
    float pools=noise3(.29f*p.x,5,.26f*p.z)+.25f*grain;
    float dry=ramp(pools-.08f*p.y,-.42f,.42f);
    float sun=clamp01(t3_vec3_dot(n,t3_v3(-.74f,.55f,.39f)))*(r<25?visibility(p):1);
    if(r>38 && sun>0) {
      for(float t=4;t<85;t*=2) {
        float rise=apron(p.x-.74f*t,p.z+.39f*t)-p.y;
        sun*=.28f+.72f*ramp(.55f-rise/t,-.09f,.18f);
        if(sun<.04f) break;
      }
    }
    float ao=.64f+.36f*ramp(r,12,16);
    float light=ao*(.13f+.08f*n.y+.94f*sun)*(1.14f+.087f*grain);
    t3_color c=mix_rgb((t3_color){.15f,.205f,.058f},(t3_color){.49f,.29f,.128f},dry);
    c=mix_rgb(c,(t3_color){.31f,.203f,.158f},ramp(r,30,110));
    c=mix_rgb(c,(t3_color){.93f,.93f,.99f},ramp(p.y+14*n.y+grain*4,30,40));
    c=(t3_color){c.r*light,.88f*c.g*light+.012f,c.b*.77f*light+.03f};
    float mist=1-expf(-.0044f*fmaxf(0,r-30)*expf(-.011f*p.y));
    color[k]=mix_rgb(c,(t3_color){.53f,.647f,.837f},mist);
  }
  grass(position,color,N);
  make_grit();
  talus(position,color,SIDE,ROWS);
  landscape_mesh(position,color,N,index,at);
  t3_release(grit); grit=NULL;
}
