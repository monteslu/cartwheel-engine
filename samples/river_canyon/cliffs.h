/* Two continuous rock faces. Bake a height field at 16 samples per downstream metre,
 * then use every fourth sample for geometry. The reflected and refracted
 * passes reuse the same light and colour without extra lights or draws. */
enum { W = 2048, H = 384, STRIDE = W+1, STEP = 4 };
static float clamp01(float x) { return fmaxf(0,fminf(1,x)); }

static float lattice(int x,int y) {
  uint32_t a=(uint32_t)x*0x9e3779b9u+(uint32_t)y*0x85ebca6bu;
  a=(a^(a>>16))*0x7feb352du;
  a=(a^(a>>15))*0x846ca68bu;
  return (float)((a^(a>>16))>>8)/16777216;
}
static float grain(float x,float y) {
  int i=(int)floorf(x), j=(int)floorf(y);
  float u=x-i, v=y-j;
  u*=u*(3-2*u);
  v*=v*(3-2*v);
  float a=lattice(i,j), b=lattice(i+1,j);
  float c=lattice(i,j+1), d=lattice(i+1,j+1);
  return (a+(b-a)*u)*(1-v)+(c+(d-c)*u)*v;
}

static float brow(float z,int side) {
  float h=8+9*grain(z*.12f,side*37)+3*grain(z*.47f,side*14)+1.3f*grain(z*1.7f,side);
  return side>0 && fabsf(z+22)<2.5f ? fmaxf(12,h) : h;
}

static float setback(float y,float z,int side) {
  float t=z+side*112;
  float bed=y+.36f*cw_sin(t*.57f)+.13f*grain(.88f*t,.41f*y)+.07f*z;
  float ledge=clamp01((grain(.27f*t,bed*.86f)-.44f)*5);
  float fault=clamp01((grain(.41f*t+bed*.03f,.07f*y)-.45f)*6);
  float strata=.15f*grain(t*.7f,bed*3)+.08f*grain(t*2,bed*6);
  float offset=.25f+.17f*y+1.7f*fault+1.05f*ledge+strata+
         1.2f*grain(.16f*t,.3f*y)+.07f*grain(t*5,bed*7);
  if (side>0) {
    float lip=clamp01((3-fabsf(z+22))*1.3f)*clamp01((11.7f-y)*2);
    float shelf=clamp01((y-6)*.22f);
    offset+=lip*(.67f+.58f*ledge+.75f*fault+.18f*grain(z*2,y)+strata-offset)*(.55f+.45f*shelf);
  }
  return offset;
}

static float cliff_y(int j,float top) {
  return -4+(top+4)*((float)j/H);
}

/* Occlusion from overhangs, soft directional shadows and diffuse bounce
 * from the opposite wall and river. X increases away from the channel. */
static V rock_light(const float *field,int i,int j,float y,float z,float dy,int side) {
  const float *p=field+j*STRIDE+i;
  float slope=(*p-p[STRIDE])/dy, along=(*p-p[1])*16;
  float inv=1/sqrtf(1+slope*slope+along*along);
  float diffuse=clamp01((-side*.59f+slope*.74f-along*.32f)*inv);
  float occlusion=0, shadow=0;
  for (int k=2;k<=64 && j+k<=H;k*=2) {
    float rise=k*dy;
    float lip=(*p-p[k*STRIDE])/rise;
    occlusion+=clamp01(lip)*.13f;
    int offset=(int)(rise*7);
    if (i>=offset)
      shadow=fmaxf(shadow,clamp01(((*p-p[k*STRIDE-offset])/rise+side*.8f)*3));
  }
  float sky=(.25f+.21f*slope*inv)*(1-occlusion);
  float bounce=.13f*(1-occlusion)*clamp01(1-y*.045f)*(.72f+.28f*inv);
  float sun=diffuse*(1-shadow)*1.7f;
  float seam=.55f*grain(z*.39f,y*1.9f)+.45f*grain(z*.83f,y*7);
  float fleck=grain(z*11,y*13);
  float pigment=(.48f+.67f*seam+.29f*fleck)*(.38f+.62f*clamp01(y+.24f));
  float ochre=grain(z*.19f,y*.46f);
  return XYZ(pigment*(.59f+.2f*ochre)*(sky*.71f+sun+bounce),
             pigment*(.105f+.125f*ochre)*(sky+sun*.86f+bounce*.76f),
             pigment*(.045f+.059f*ochre)*(sky*1.65f+sun*.64f+bounce*.54f));
}

/* Parallelize in columns. The lighting pass reads neighboring heights,
 * so finish both edges of the height field before shading any texels. */
typedef struct { float *field; uint8_t *rgba; int side; } cliff_bake;
static void cliff_heights(int begin,int end,int worker,void *ctx) {
  (void)worker;
  cliff_bake *bake=ctx;
  float *field=bake->field;
  int side=bake->side;
  for (int i=begin;i<end;i++) {
    float z=i/16.f-60, top=brow(z,side);
    /* Beyond the swim limit the two walls overlap at different depths,
     * hiding the far edge of the water plane behind a bend. */
    float bend=clamp01((z-(side>0?50:52))/4);
    float base=width(z)+side*mid(z)-(side>0?15:10)*bend*bend*(3-2*bend);
    for (int j=0;j<=H;j++) {
      float y=cliff_y(j,top);
      field[j*STRIDE+i]=base+setback(y,z,side);
    }
  }
}

static void cliff_colors(int begin,int end,int worker,void *ctx) {
  (void)worker;
  const cliff_bake *bake=ctx;
  const float *field=bake->field;
  uint8_t *rgba=bake->rgba;
  int side=bake->side;
  for (int i=begin;i<end;i++) {
    float z=i/16.f-60, top=brow(z,side);
    for (int j=0;j<H;j++) {
      float y=cliff_y(j,top);
      V c=rock_light(field,i,j,y,z,(top+4)/H,side);
      uint8_t *px=rgba+4*(j*W+i);
      px[0]=(uint8_t)(255*clamp01(c.x));
      px[1]=(uint8_t)(255*clamp01(c.y));
      px[2]=(uint8_t)(255*clamp01(c.z));
      px[3]=255;
    }
  }
}

static void cliff(int side) {
  float *field=malloc(STRIDE*(H+1)*sizeof(float));
  uint8_t *rgba=malloc(W*H*4);
  enum { COLS=W/STEP+1, ROWS=H/STEP+1, N=COLS*ROWS };
  CW_STATIC_ASSERT(N <= 65536, "cliff indices must fit in 16 bits");
  V *vertices=malloc(N*sizeof(V));
  float *uv=malloc(2*N*sizeof(float));
  uint16_t *idx=malloc(6*(COLS-1)*(ROWS-1)*sizeof(uint16_t));
  if (!field || !rgba || !vertices || !uv || !idx) abort();
  cliff_bake bake={field,rgba,side};
  cw_parallel_for(W+1,32,cliff_heights,&bake);
  cw_parallel_for(W,32,cliff_colors,&bake);
  int at=0;
  for (int i=0;i<=W;i+=STEP) {
    float z=i/16.f-60, top=brow(z,side);
    for (int j=0;j<=H;j+=STEP) {
      int a=(j/STEP)*COLS+i/STEP;
      vertices[a]=XYZ(side*field[j*STRIDE+i],cliff_y(j,top),z);
      uv[2*a]=(float)i/W;
      uv[2*a+1]=(float)j/H;
      if (i==W || j==H) continue;
      int b=a+(side>0?1:COLS), c=a+1+COLS, d=a+(side>0?COLS:1);
      idx[at++]=a; idx[at++]=b; idx[at++]=c;
      idx[at++]=a; idx[at++]=c; idx[at++]=d;
    }
  }
  terrain_hash=cw_hash32(vertices,N*sizeof(V),terrain_hash);
  t3_geometry *g=t3_geometry_new();
  t3_attribute *p=t3_attribute_new(T3_FLOAT32,vertices,N,3);
  t3_attribute *u=t3_attribute_new(T3_FLOAT32,uv,N,2);
  t3_attribute *ix=t3_attribute_new(T3_UINT16,idx,at,1);
  t3_geometry_set_attribute(g,T3_ATTR_POSITION,p);
  t3_geometry_set_attribute(g,T3_ATTR_UV,u);
  t3_geometry_set_index(g,ix);
  t3_release(p); t3_release(u); t3_release(ix);
  t3_texture *map=t3_data_texture_new(W,H,rgba);
  map->generate_mipmaps=true;
  map->min_filter=T3_LINEAR_MIPMAP_LINEAR;
  map->mag_filter=T3_LINEAR;
  map->flip_y=false;
  t3_material *m=t3_mesh_basic_material_new(0xffffff);
  t3_material_set_texture(m,T3_MAP,map);
  t3_mesh *mesh=t3_mesh_new(g,m);
  cw_node wall=cw_node_new("Node3D",side>0?"East":"West");
  cw_node_add_child(root,wall);
  cw_node3d_set_object(wall,&mesh->base);
  t3_release(mesh); t3_release(m); t3_release(map); t3_release(g);
  free(field); free(vertices); free(uv); free(idx); free(rgba);
}
