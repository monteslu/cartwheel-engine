// Synthetic sign controls for the benchmark scorer.
const boxes=w=>[0,1,2].map(i=>[600+i*10,480,w,w/3]);
export const plan={version:1,near:boxes(384),far:boxes(192)};
export function frame(file,fault) {
    const [,view,index,version]=file.match(/render\/(near|far)-(\d)-(\w+)\.png/);
    const [x,y,w,h]=plan[view][index];
    const rgba=Buffer.alloc(1920*1080*4,Buffer.from([48,48,48,255]));
    const rect=(x,y,w,h,v)=>{
      for(let row=y;row<y+h;row++) rgba.fill(v,(row*1920+x)*4,(row*1920+x+w)*4);
    };
    rect(fault==='still'?100:x-500,50,40,80,128);
    if(!(version==='before'&&index==='1'&&fault!=='stable')) {
      rect(x,y,w,h,96);
      if(fault!=='blank'&&!(fault==='deleted'&&version==='after')) {
        rect(x+w/3,y+8,8,h-16,255);
        rect(x+w/2,y+8,8,h-16,255);
      }
    }
    if(fault==='relit'&&version==='after') rect(100,200,400,90,220);
    return {w:1920,h:1080,rgba};
}
