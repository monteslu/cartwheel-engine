// The reviewer projects the sign bounds and captures a stable reference
// with the same camera, lights and backend. Compare sign-local pixels so
// lateral movement alone cannot count as a flicker.
export async function gradeRender(plan,read) {
  if(plan?.version!==1) throw Error('Missing sign sweep');
  let near;
  for(const view of ['near','far']) {
    const boxes=plan[view];
    if(!Array.isArray(boxes)||boxes.length!==3) throw Error('Expected three sign bounds per view');
    let prior,first,backdrop,moving=0;
    for(const [frame,box] of boxes.entries()) {
      if(!Array.isArray(box)||box.length!==4||!box.every(Number.isInteger))
        throw Error('Invalid sign bounds');
      const [x,y,w,h]=box;
      if(x<4||y<4||w<96||h<32||x+w>1916||y+h>1076||w>1200||h>600||
         (frame&&(y!==boxes[0][1]||w!==boxes[0][2]||h!==boxes[0][3]||
           Math.abs(x-boxes[frame-1][0])<2)))
        throw Error('Expected a lateral sign sweep');
      if(!frame) {
        if(view==='near') near=w;
        else if(w*1.5>near) throw Error('Missing distant sign view');
      } else if(frame===2&&(x-boxes[1][0])*(boxes[1][0]-boxes[0][0])<=0)
        throw Error('Camera reversed during sweep');
      const images=[];
      for(const version of ['reference','before','after']) {
        const img=await read('render/'+view+'-'+frame+'-'+version+'.png');
        if(img.w!==1920||img.h!==1080) throw Error('Expected 1080p sign sweep');
        images.push(img.rgba);
      }
      const [ref,before,after]=images;
      const delta=(a,b,i)=>Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
      const mask=new Uint8Array(w*h);
      let changed=0,wall=0,edges=0,reversals=0;
      for(let py=0,i=0;py<1080;py++) for(let px=0;px<1920;px++,i+=4) {
        const dx=px-x,dy=py-y;
        if(dx<0||dy<0||dx>=w||dy>=h) {
          if(delta(ref,before,i)>12||delta(ref,after,i)>12) wall++;
          if(backdrop&&delta(ref,backdrop,i)>16&&
             (py<y||py>=y+h||px<boxes[frame-1][0]||px>=boxes[frame-1][0]+w)) moving++;
          continue;
        }
        if(delta(ref,after,i)>16) changed++;
        if(dx<2||dy<2||dx>=w-2||dy>=h-2) continue;
        if(Math.abs(ref[i]-ref[i-4])+Math.abs(ref[i+1]-ref[i-3])+Math.abs(ref[i+2]-ref[i-2])>100) edges++;
        const p=dy*w+dx;
        mask[p]=Number(delta(ref,before,i)>40);
        if(frame===2&&first[p]===mask[p]&&prior[p]!==mask[p]) reversals++;
      }
      if(wall>200) throw Error('Wall or lighting changed at '+view+' '+frame);
      if(changed>w*h*.002) throw Error('Repaired sign differs at '+view+' '+frame);
      if(edges<h) throw Error('Reference lacks contrasting sign detail');
      if(frame===2&&reversals<w*h*.01) throw Error('No original flicker at '+view);
      if(!frame) first=mask;
      prior=mask;
      backdrop=ref;
    }
    if(moving<100) throw Error('No camera motion outside sign at '+view);
  }
  return {ok:true,frames:18};
}
