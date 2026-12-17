// An odd row stride exercises byte addressing across packed GPU words.
import {writePng} from '../../tools/lib/png.mjs';
import {fileURLToPath} from 'node:url';
const pixels=Buffer.alloc(127*127*4,255);
for (let z=0;z<127;z++) for (let x=0;x<127;x++) {
  const a=0.21*x+0.13*z+1.5*Math.sin(z*0.43);
  const b=0.35*z-0.27*x+1.3*Math.sin(x*0.31);
  const v=170+51*Math.sin(a)+33*Math.cos(b);
  pixels.fill(v,4*(z*127+x),4*(z*127+x)+3);
}
writePng(fileURLToPath(new URL('../foliage_field/assets/meadow.png',import.meta.url)),127,127,pixels);
