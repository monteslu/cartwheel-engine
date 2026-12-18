/* Keep the rooted blades in a single dynamic batch. Only their tips move.
 * All motion uses fixed ticks, including the recovery after contact. */
enum { PATCHES = 104, BLADES = 42, SNAGS = 3, PIECES = 2*SNAGS };
typedef struct {
  V site, bend, velocity;
  int first;
} rushes;
static rushes patches[PATCHES];
static V tips[PATCHES][BLADES];
static t3_attribute *stems; /* owned by the reed mesh */
static cw_wind breeze;
static cw_action clear_snag, restore_bank;
static uint8_t bank_save[256];
static cw_save_store store;
static uint32_t cleared, floating, touches, restore_ticks;
static float contact, flow_bend;
static uint32_t nearby, reachable, clear_held;
static cw_node pieces[PIECES];
static V anchors[SNAGS], fragments[PIECES], kick[PIECES];
static float angle[PIECES];
static const float snag_z[SNAGS]={-35, -8, 26};

static void save_bank(void) {
  if (cw_save_write(&store,"snags",1,&cleared,sizeof cleared)) cw_save_commit();
  else cw_warn("river_canyon: unable to save cleared snags");
}

static void place_snags(void) {
  floating=0;
  for (int i=0;i<PIECES;i++) {
    fragments[i]=anchors[i/2];
    fragments[i].x+=(i%2?.44f:-.44f);
    angle[i]=0;
    cw_node_set(pieces[i],"visible",cw_val_bool(!(cleared & (1u<<(i/2)))));
  }
}

static void load_bank(void) {
  cw_save_open(&store,bank_save,sizeof bank_save,NULL,NULL);
  cw_save_read(&store,"snags",1,&cleared,sizeof cleared,NULL,NULL);
  place_snags();
}

static void bank_init(void) {
  clear_snag=action("clear_snag","key:e, pad:west");
  restore_bank=action("restore_bank","key:b, pad:east");
  for (int i=0;i<SNAGS;i++) {
    float z=snag_z[i];
    anchors[i]=XYZ(mid(z)+(i%2?-1.85f:1.85f),0,z);
    for (int j=0;j<2;j++) {
      char name[32];
      int id=2*i+j;
      snprintf(name,sizeof name,"Snag%d",id);
      cw_node n=pieces[id]=cw_node_new("Node3D",name);
      cw_node_add_child(root,n);
      driftwood(n,id+LOGS);
      cw_node3d_set_scale(n,XYZ(1.24f,.62f,1.24f));
    }
  }
  load_bank();
  breeze=cw_wind_default();
  breeze.strength=.25f;
  breeze.direction[0]=.21f;
  breeze.direction[1]=.98f;
  for (int i=0;i<PATCHES;i++) {
    /* Include the shallow edges of the three clumps holding fallen wood.
     * Keep the rest just inside the wet bank along the whole reach. */
    V p;
    if (i<SNAGS*4) {
      p=anchors[i/4];
      p.x+=(i%4<2?-.85f:.85f);
      p.z+=(i%2?-.17f:.17f);
    } else {
      float z=-50+(i-SNAGS*4)*1.09f;
      p=XYZ(mid(z)+(i%2?1:-1)*(width(z)-.52f),0,z);
    }
    patches[i].site=p;
    patches[i].first=count;
    reeds(p.x,p.z);
    for (int j=0;j<BLADES;j++) {
      V *blade=pos+patches[i].first+6*j;
      tips[i][j]=blade[2];
    }
  }
  t3_mesh *mesh=finish_mesh();
  stems=mesh->geometry->attributes[T3_ATTR_POSITION];
  stems->usage=T3_DYNAMIC_DRAW;
  cw_node n=cw_node_new("Node3D","Rushes");
  cw_node_add_child(root,n);
  cw_node3d_set_object(n,&mesh->base);
  t3_release(mesh);
  /* Extend the submerged roots to the bed in a separate static batch.
   * A single triangle from the floor would leave the blade thread-thin
   * at the surface in deep water. */
  const V *points=stems->array;
  for (int i=0;i<PATCHES;i++) for (int j=0;j<BLADES;j++) {
    const V *blade=points+patches[i].first+6*j;
    V a=blade[0], b=blade[1], c=b, d=a;
    c.y=d.y=-channel(a.x,a.z)-.3f;
    V color=XYZ(.09f,.21f,.031f);
    band(a,b,c,d,color);
    band(d,c,b,a,color);
  }
  mesh=finish_mesh();
  n=cw_node_new("Node3D","RushRoots");
  cw_node_add_child(root,n);
  cw_node3d_set_object(n,&mesh->base);
  t3_release(mesh);
  cw_debug_u32("canyon.nearby",&nearby);
  cw_debug_u32("canyon.reachable",&reachable);
  cw_debug_u32("canyon.clear_held",&clear_held);
  cw_debug_u32("canyon.cleared",&cleared);
  cw_debug_u32("canyon.floating",&floating);
  cw_debug_u32("canyon.touches",&touches);
  cw_debug_f32("canyon.push",&contact);
  cw_debug_f32("canyon.flow_bend",&flow_bend);
  cw_debug_f32_array("canyon.bend",&patches[0].bend.x,3);
  cw_debug_f32_array("canyon.fragment",&fragments[0].x,3);
}

static float push(V site,V mover,float radius,V *target) {
  float x=site.x-mover.x, z=site.z-mover.z;
  float d=sqrtf(x*x+z*z);
  if (d>=radius) return 0;
  float strength=1-d/radius;
  float scale=.86f*strength/fmaxf(.05f,d);
  target->x+=x*scale;
  target->z+=z*scale;
  return strength;
}

static void rush_tick(float dt) {
  float *vertices=t3_attribute_f32(stems);
  float previous=contact;
  contact=flow_bend=0;
  for (int i=0;i<PATCHES;i++) {
    rushes *r=&patches[i];
    V p=r->site;
    V target=cw_wind_lean(&breeze,p.x,p.z,1,1,1,tick*dt);
    target.y=0;
    cw_river_sample current;
    if (cw_water_river_at(water,p.x,p.z,&current)) {
      V flow=t3_vec3_scale(current.current,.073f);
      target=t3_vec3_add(target,flow);
      flow_bend=fmaxf(flow_bend,fabsf(flow.z));
    }
    if (sub<.6f) contact=fmaxf(contact,push(p,eye,1.68f,&target));
    for (int k=0;k<LOGS;k++) push(p,drift[k],.94f,&target);
    for (int k=0;k<PIECES;k++)
      if (floating & (1u<<k)) push(p,fragments[k],.73f,&target);
    V accel=t3_vec3_sub(t3_vec3_scale(t3_vec3_sub(target,r->bend),92),t3_vec3_scale(r->velocity,15));
    r->velocity=t3_vec3_add(r->velocity,t3_vec3_scale(accel,dt));
    r->bend=t3_vec3_add(r->bend,t3_vec3_scale(r->velocity,dt));
    float b2=r->bend.x*r->bend.x+r->bend.z*r->bend.z;
    float scale=1/sqrtf(1+b2);
    for (int j=0;j<BLADES;j++) {
      V v=tips[i][j];
      float h=(v.y+.16f)*scale;
      V tip=XYZ(v.x+r->bend.x*h,h-.16f,v.z+r->bend.z*h);
      /* reeds emits the tip third on the front and second on the back. */
      int at=r->first+j*6;
      memcpy(vertices+3*(at+2),&tip,3*sizeof(float));
      memcpy(vertices+3*(at+4),&tip,3*sizeof(float));
    }
  }
  stems->version++;
  if (previous==0 && contact>0) touches++;
}

static void bank_tick(float dt,double time) {
  uint32_t previous_reach=reachable;
  nearby=reachable=0;
  clear_held=cw_action_pressed(0,clear_snag);
  if (cw_action_pressed(0,restore_bank)) {
    if (++restore_ticks==120) {
      cleared=0;
      place_snags();
      save_bank();
    }
  } else restore_ticks=0;
  for (int i=0;i<SNAGS;i++) {
    V p=anchors[i];
    float x=eye.x-p.x, z=eye.z-p.z;
    if (cleared & (1u<<i)) continue;
    if (sub>=.5f) continue;
    float distance2=x*x+z*z;
    bool in_range=distance2<2.8f*2.8f;
    if (in_range) {
      reachable|=1u<<i;
      if (!clear_held && !(previous_reach & (1u<<i)))
        cw_debug_note("decision",0,"clear_snag","in range without held input");
    }
    if (in_range && clear_held) {
      cw_debug_note("decision",0,"clear_snag","cleared while in range");
      cleared|=1u<<i;
      floating|=3u<<(2*i);
      kick[2*i]=XYZ(-1.15f,1.4f,0);
      kick[2*i+1]=XYZ(1.15f,1.85f,0);
      cw_water_splash(water,p.x,p.z,.9f,.17f,1);
      save_bank();
    } else if (distance2<5.5f*5.5f && z<.8f) nearby=1u<<i;
  }
  for (int i=0;i<PIECES;i++) {
    V *p=&fragments[i];
    float surface=cw_water_height_at(water,p->x,p->z,time)+.07f;
    if (floating & (1u<<i)) {
      cw_river_sample sample;
      if (!cw_water_river_at(water,p->x,p->z,&sample) || p->z>52) {
        cw_node_set(pieces[i],"visible",cw_val_bool(false));
        floating&=~(1u<<i);
        continue;
      }
      V v=sample.current;
      v.x+=kick[i].x;
      kick[i].x*=1-1.9f*dt;
      kick[i].y+=((surface-p->y)*44-6*kick[i].y)*dt;
      p->x+=v.x*dt;
      p->z+=v.z*dt;
      p->y+=kick[i].y*dt;
      angle[i]+=(i%2?1:-1)*dt*(.42f+.18f*v.z);
      cw_water_wake(water,p->x,p->z,v.x,v.z,.25f,.05f,.45f);
    } else p->y=surface;
    cw_node3d_set_position(pieces[i],*p);
    cw_node3d_set_rotation(pieces[i],XYZ(0,angle[i],1.5707963f));
  }
  rush_tick(dt);
}

static const char *const snag_prompt="Hold {clear_snag} to break the snag";
static const char *const restore_prompt="Hold {restore_bank} to restore snags";

static bool warm_prompts(void *user) {
  (void)user;
#if !CW_CART
  /* Native timing control. Warmup precedes the cart's first env request. */
  if (getenv("CW_TEST_COLD_PROMPTS")) return true;
#endif
  cw_font font=cw_ui_font_sans();
  cw_prompt_text_size(font,snag_prompt,0,26);
  cw_prompt_text_size(font,restore_prompt,0,26);
  return true;
}

static void bank_prompt(void) {
  bool restoring=restore_ticks>0 && restore_ticks<120;
  if (!restoring && !nearby) return;
  cw_r2d_begin(NULL);
  cw_r2d_round_rect(cw_rect_make(438,627,404,60),14,8,cw_rgba(.015f,.065f,.079f,.94f));
  cw_prompt_text(cw_ui_font_sans(),restoring?restore_prompt:snag_prompt,0,cw_v2(640,640),26,CW_WHITE,CW_ALIGN_CENTER);
  if (restoring) cw_r2d_rect(cw_rect_make(460,679,360*restore_ticks/120.f,4),cw_rgba(.3f,1,.78f,1));
  cw_r2d_end();
}
