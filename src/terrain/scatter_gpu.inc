/* One invocation per candidate. Fixed slots preserve stratum order across
 * workgroups and adapters. Only newly visible cells enter this pass. */
static const char scatter_wgsl[] =
  "struct Params {\n"
  "  seed:u32, layers:u32, k:u32, total:u32,\n"
  "  nx:u32, nz:u32, dmw:u32, dmh:u32,\n"
  "  cell:f32, spacing:f32, rate:f32, minCos:f32,\n"
  "  base:f32, sy:f32, ox:u32, oz:u32,\n"
  "  stride:u32, maskStart:u32, step:f32, pad:u32,\n"
  "  cells:array<vec2u>,\n"
  "}\n"
  "struct Site { pos:vec3f, h:u32, normal:vec3f, alive:u32 }\n"
  "@group(0) @binding(0) var<storage,read> p:Params;\n"
  "@group(0) @binding(1) var<storage,read> field:array<u32>;\n"
  "@group(0) @binding(2) var<storage,read_write> sites:array<Site>;\n"
  "fn mix32(v:u32)->u32 {\n"
  "  var h=v;\n"
  "  h=(h^(h>>16u))*0x7FEB352Du;\n"
  "  h=(h^(h>>15u))*0x846CA68Bu;\n"
  "  return h^(h>>16u);\n"
  "}\n"
  "fn unit(h:u32)->f32 { return f32(h>>8u)*(1.0/16777216.0); }\n"
  "fn offset(i:vec2u)->u32 { return ((i.y-p.oz)*p.stride+i.x-p.ox)*2u; }\n"
  "@compute @workgroup_size(64)\n"
  "fn place(@builtin(global_invocation_id) id:vec3u) {\n"
  "  let n=id.x;\n"
  "  if(n>=p.total){return;}\n"
  "  sites[n].alive=0u;\n"
  "  let cell=p.cells[n/(p.k*p.k)];\n"
  "  let i=n%p.k;\n"
  "  let j=(n/p.k)%p.k;\n"
  "  let key=(cell.x*73856093u)^(cell.y*19349663u);\n"
  "  let h=mix32(mix32(mix32(mix32(p.seed)^key)^i)^j);\n"
  "  let h2=mix32(h^0x68E31DA4u);\n"
  "  let h3=mix32(h2^0xB5297A4Du);\n"
  "  let xz=vec2f(cell)*p.cell+(vec2f(f32(i),f32(j))+vec2f(unit(h),unit(h2)))*p.step;\n"
  "  let size=vec2u(p.nx-1u,p.nz-1u);\n"
  "  if(any(xz>=vec2f(size)*p.spacing)){return;}\n"
  "  let f=min(xz/p.spacing,vec2f(size));\n"
  "  var rate=p.rate;\n"
  "  if(p.dmw!=0u){\n"
  "    let dims=vec2u(p.dmw,p.dmh);\n"
  "    let uv=min(vec2u(f/vec2f(size)*vec2f(dims)),dims-1u);\n"
  "    let a=uv.y*p.dmw+uv.x;\n"
  "    let b=(field[p.maskStart+a/4u]>>((a%4u)*8u))&255u;\n"
  "    rate*=f32(b)/255.0;\n"
  "  }\n"
  "  if(unit(h3)>=rate){return;}\n"
  "  let c=field[offset(min(vec2u(f+0.5),size))+1u];\n"
  "  if((c&4u)!=0u){return;}\n"
  "  let layer=select(c>>27u,(c>>22u)&31u,((c>>14u)&255u)>127u);\n"
  "  if(p.layers!=0u && (p.layers&(1u<<layer))==0u){return;}\n"
  "  let xy=min(vec2u(f),size-1u);\n"
  "  let q=f-vec2f(xy);\n"
  "  let a=offset(xy);\n"
  "  let b=a+2u*p.stride;\n"
  "  let y=vec4f(f32(field[a]),f32(field[a+2u]),f32(field[b]),f32(field[b+2u]));\n"
  "  let m=y*p.sy;\n"
  "  let lower=q.x+q.y<=1.0;\n"
  "  let d=select(m.ww-m.zy,m.yz-m.xx,lower);\n"
  "  let norm=normalize(vec3f(-d.x,p.spacing,-d.y));\n"
  "  if(norm.y<p.minCos){return;}\n"
  "  let t=select(y.w+(1.0-q.x)*(y.z-y.w)+(1.0-q.y)*(y.y-y.w),\n"
  "               y.x+q.x*(y.y-y.x)+q.y*(y.z-y.x),lower);\n"
  "  sites[n]=Site(vec3f(xz.x,p.base+t*p.sy,xz.y),h3,norm,1u);\n"
  "}\n"
;

typedef struct sc_params {
  uint32_t seed,layers,k,total,nx,nz,dmw,dmh;
  float cell,spacing,rate,min_cos,base,sy;
  uint32_t ox,oz,stride,mask_start;
  float step;
  uint32_t pad,cells[256][2];
} sc_params;

static void gpu_drop(tr_scatter *s) {
  if (s->gpu_pipeline) wgpuComputePipelineRelease(s->gpu_pipeline);
  if (s->gpu_layout) wgpuBindGroupLayoutRelease(s->gpu_layout);
}

static bool gpu_start(gen_job *j) {
  tr_scatter *s=j->s;
  const cw_scatter_def *d=&s->def;
  const cw_terrain *t=j->t;
  float want=d->density*(s->cell*s->cell);
  if (!(want>0) || !cw__wgpu_on() || !d->gpu_distribution || s->gpu_disabled) return false;
  int k=(int)ceilf(sqrtf(fminf(want,(float)CELL_MAX)));
  if (k*k>CELL_MAX) k=(int)sqrtf((float)CELL_MAX);
  int n=CW_MIN(j->n,CW_MIN(256,65536/(k*k)));
  float sp=t->def.vertex_spacing;
  sc_params p={.seed=d->seed,.layers=d->layers,.k=k,.total=n*k*k,.nx=t->nx,.nz=t->nz,
               .dmw=s->dm?d->dm_w:0,.dmh=s->dm?d->dm_h:0,.cell=s->cell,.step=s->cell/k,
               .spacing=sp,.rate=want/(k*k),.min_cos=d->min_slope_cos,.base=t->def.origin.y+t->def.min_height,.sy=t->sy};
  int x0=t->nx-1,z0=t->nz-1,x1=0,z1=0;
  for (int i=0;i<n;i++) {
    int x=j->list[i]->cx,z=j->list[i]->cz;
    p.cells[i][0]=x; p.cells[i][1]=z;
    x0=CW_MIN(x0,(int)(x*s->cell/sp)); z0=CW_MIN(z0,(int)(z*s->cell/sp));
    x1=CW_MAX(x1,(int)ceilf((x+1)*s->cell/sp)); z1=CW_MAX(z1,(int)ceilf((z+1)*s->cell/sp));
  }
  /* Include the neighboring samples on all edges for interpolation. */
  x0=CW_MAX(x0-1,0); z0=CW_MAX(z0-1,0);
  x1=CW_MIN(x1+1,t->nx-1); z1=CW_MIN(z1+1,t->nz-1);
  p.ox=x0; p.oz=z0; p.stride=x1-x0+1;
  uint64_t samples=(uint64_t)p.stride*(z1-z0+1), mask=(uint64_t)p.dmw*p.dmh;
  if (samples>2097152 || mask>4194304) return false;
  p.mask_start=(uint32_t)(2*samples);
  size_t bytes=4*(p.mask_start+(mask+3)/4);
  if (!s->gpu_pipeline) {
    cw__wg_slot slots[]={{CW_WB_STORAGE_RO,WGPUShaderStage_Compute},{CW_WB_STORAGE_RO,WGPUShaderStage_Compute},
                         {CW_WB_STORAGE,WGPUShaderStage_Compute}};
    s->gpu_layout=cw__wg_layout(slots,3);
    WGPUPipelineLayout layout=cw__wg_pipeline_layout(&s->gpu_layout,1);
    WGPUShaderModule shader=cw__wgpu_shader("scatter sites",scatter_wgsl);
    if (shader) {
      s->gpu_pipeline=cw__wg_compute("scatter sites",shader,"place",layout);
      wgpuShaderModuleRelease(shader);
    }
    wgpuPipelineLayoutRelease(layout);
    if (!s->gpu_pipeline) { s->gpu_disabled=true; return false; }
  }
  uint32_t *field=cw_calloc(1,bytes,CW_MEM_RENDER);
  int a=0;
  for (int z=z0;z<=z1;z++) for (int x=x0;x<=x1;x++) {
    int at=tr_idx(t,x,z);
    field[a++]=t->h[at]; field[a++]=t->ctl[at];
  }
  if (mask) memcpy(field+p.mask_start,s->dm,(size_t)mask);
  size_t result=p.total*sizeof(sc_site);
  WGPUBufferUsage in=WGPUBufferUsage_Storage|WGPUBufferUsage_CopyDst;
  WGPUBuffer args=cw__wg_buffer(sizeof p,in,"scatter cells");
  WGPUBuffer land=cw__wg_buffer(bytes,in,"scatter ground");
  WGPUBuffer out=cw__wg_buffer(result,WGPUBufferUsage_Storage|WGPUBufferUsage_CopySrc,"scatter sites");
  cw__wg_write(args,0,&p,sizeof p);
  cw__wg_write(land,0,field,bytes);
  cw_free(field);
  cw__wg_entry entries[]={{.buffer=args},{.buffer=land},{.buffer=out}};
  WGPUBindGroup group=cw__wg_group(s->gpu_layout,entries,3);
  WGPUCommandEncoder enc=wgpuDeviceCreateCommandEncoder(cw__wgpu_device(),NULL);
  WGPUComputePassEncoder pass=wgpuCommandEncoderBeginComputePass(enc,NULL);
  wgpuComputePassEncoderSetPipeline(pass,s->gpu_pipeline);
  wgpuComputePassEncoderSetBindGroup(pass,0,group,0,NULL);
  cw__wg_dispatch(pass,p.total);
  wgpuComputePassEncoderEnd(pass);
  wgpuComputePassEncoderRelease(pass);
  j->rb=cw__wg_readback_new(result,1,"scatter placement");
  cw__wg_readback_request(j->rb,enc,out,0,0);
  WGPUCommandBuffer cb=wgpuCommandEncoderFinish(enc,NULL);
  wgpuQueueSubmit(cw__wgpu_queue(),1,&cb);
  wgpuCommandBufferRelease(cb);
  wgpuCommandEncoderRelease(enc);
  wgpuBindGroupRelease(group);
  wgpuBufferRelease(args); wgpuBufferRelease(land); wgpuBufferRelease(out);
  j->n=n;
  j->candidates=k*k;
  j->frame=cw_frame_index();
  return true;
}
