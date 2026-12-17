// CPU orthographic inspection of the welded collision triangles.
// Cyan fronts, orange backs. Depth test the wire edges with their faces.
import { writePng } from './png.mjs';

export function collisionPreview(path,vertices,indices) {
  const size=1024;
  const points=new Float64Array(vertices.length);
  let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
  for(let i=0;i<vertices.length;i+=3) {
    const x=vertices[i],y=vertices[i+1],z=vertices[i+2];
    const u=points[i]=0.8*x-0.6*z;
    const v=points[i+1]=0.3*x-Math.sqrt(0.75)*y+0.4*z;
    points[i+2]=Math.sqrt(0.75)*(0.6*x+0.8*z)+0.5*y;
    left=Math.min(left,u);
    right=Math.max(right,u);
    top=Math.min(top,v);
    bottom=Math.max(bottom,v);
  }
  const scale=size*0.9/Math.max(right-left,bottom-top);
  for(let i=0;i<points.length;i+=3) {
    points[i]=(points[i]-(left+right)/2)*scale+size/2;
    points[i+1]=(points[i+1]-(top+bottom)/2)*scale+size/2;
    points[i+2]*=scale;
  }
  const depth=new Float64Array(size*size).fill(-Infinity);
  const pixels=new Uint8Array(size*size*3);
  for(let i=0;i<depth.length;i++) {
    pixels[i*3]=9;
    pixels[i*3+1]=17;
    pixels[i*3+2]=31;
  }
  for(let k=0;k<indices.length;k+=3) {
    const a=indices[k]*3,b=indices[k+1]*3,c=indices[k+2]*3;
    const x=points[a],y=points[a+1],z=points[a+2];
    const u=points[b]-x,v=points[b+1]-y,w=points[b+2]-z;
    const r=points[c]-x,s=points[c+1]-y,t=points[c+2]-z;
    const det=u*s-v*r;
    if(!det) continue;
    const nx=v*t-w*s,ny=w*r-u*t;
    const light=0.58+0.42*Math.abs((0.4*nx+0.6*ny+0.69*det)/Math.hypot(nx,ny,det));
    const color=det<0 ? [54,225,245] : [255,135,52];
    const h1=Math.abs(det)/Math.hypot(r,s),h2=Math.abs(det)/Math.hypot(u,v);
    const h3=Math.abs(det)/Math.hypot(r-u,s-v);
    const x0=Math.floor(Math.min(x,x+u,x+r)),x1=Math.ceil(Math.max(x,x+u,x+r));
    const y0=Math.floor(Math.min(y,y+v,y+s)),y1=Math.ceil(Math.max(y,y+v,y+s));
    for(let j=y0;j<y1;j++) for(let i=x0;i<x1;i++) {
      const dx=i+0.5-x,dy=j+0.5-y;
      const l=(dx*s-dy*r)/det,m=(dy*u-dx*v)/det,n=1-l-m;
      if(l<0 || m<0 || n<0) continue;
      const pos=j*size+i,d=z+l*w+m*t;
      if(d<=depth[pos]) continue;
      depth[pos]=d;
      const shade=light*(Math.min(l*h1,m*h2,n*h3)<0.85?0.48:1);
      for(let ch=0;ch<3;ch++) pixels[3*pos+ch]=Math.round(shade*color[ch]);
    }
  }
  const rgba=new Uint8Array(size*size);
  for(let y=0;y<size;y+=2) for(let x=0;x<size;x+=2) {
    const dst=y*size+x*2;
    for(let ch=0;ch<3;ch++) {
      const src=(y*size+x)*3+ch;
      rgba[dst+ch]=(pixels[src]+pixels[src+3]+pixels[src+3*size]+pixels[src+3*size+3]+2)>>2;
    }
    rgba[dst+3]=255;
  }
  writePng(path,size/2,size/2,rgba);
}
