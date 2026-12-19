// Optional integration test using the shipped board game gallery at native
// resolution. The engine checkout and its CI do not need the image assets.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {audit} from '../tools/lib/visual.mjs';

const repo=process.argv[2]??'../cartwheel-boardgames';
const commit='a561bbb56ec7b4494dd8cc262ff579b7280652df'; // v0.13.0
const source=file=>execFileSync('git',['-C',repo,'show',commit+':'+file],{maxBuffer:16<<20});
const maps=JSON.parse(source('games/lampline/data/maps.json'));
const dir=mkdtempSync(join(tmpdir(),'cw-lampline-'));
// Left, top and width of the Europe nameplates in the pinned city order.
// Plate height is 30 pixels. The projected centers below come from a fit
// to the Europe board plane, independent of any measured dot color.
const plates=[
  [989,605,97],[1241,267,94],[626,332,90],[831,311,74],[524,647,84],[1053,383,53],
  [732,584,71],[1193,732,117],[1059,522,117],[1062,279,72],[804,477,111],[972,344,90],
  [623,623,117],[853,166,120],[723,409,86],[1226,393,90],[1088,737,88],[770,153,57],
  [647,399,70],[425,318,79],[1137,474,77],[1279,507,119],[659,507,64],[1326,633,98],
  [1023,242,54],[927,563,101],[444,723,80],[968,708,82],[777,705,98],[1277,336,87],
  [1119,572,95],[486,456,84],[1241,195,142],[672,143,84],[383,575,54],[705,258,71],
  [984,459,117],[983,145,82],[467,237,112],[794,618,90],[1107,333,92],[623,470,91]
];
const rule={radius:5,coreRadius:1,polarity:'dark',rgb:[200,90,15],tolerance:45};
function center({x,z}){
  const w=1-.0103156*z;
  return [Math.round((895.52+51.4585*x-9.8846*z)/w),Math.round((443.052+42.564*z)/w)];
}
function run(path,annotations){
  const input=source('docs/gallery/'+path+'.webp');
  execFileSync(process.env.MAGICK??'convert',['webp:-','PNG24:'+join(dir,'map.png')],{input});
  const file=join(dir,'plan.json');
  writeFileSync(file,JSON.stringify({version:1,...annotations,frames:[{frame:1,actual:'map.png'}]}));
  try{return audit(file).frames[0];}
  catch(e){console.error(path,e.details?.issues??e.message);throw e;}
}
try{
  let total=0;
  for(const [index,map] of maps.entries()){
    const markers=map.cities.map(city=>({name:city.name,center:center(city),...rule}));
    const row=run('maps/'+index,{markers});
    assert.equal(row.markers.length,map.cities.length);
    total+=row.markers.length;
    console.log(map.title,row.markers.length,'markers');
  }
  assert.equal(total,267);
  const labels=maps[0].cities.map((city,i)=>({
    name:city.name,box:[...plates[i],30],marker:center(city),markerCheck:rule
  }));
  for(const backend of ['gl','webgpu']){
    const row=run(backend+'/lampline',{labels});
    assert.equal(row.labels.length,42);
    assert(row.labels.every(label=>label.markerMetrics.visibleSectors>=6));
    console.log(backend,row.labels.length,'labels and markers');
  }
} finally {rmSync(dir,{recursive:true,force:true});}
