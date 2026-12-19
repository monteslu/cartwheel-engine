import {check} from './playtest.mjs';

// Reports before owner attribution still have useful byte totals. When
// attribution is present, check it against the same frame's two subtotals.
export function assetOwners(row,bytes,textures,geometry,context){
  if(row.ownerCount===undefined && row.largest===undefined) return;
  const {ownerCount,largest}=row;
  const natural=n=>Number.isSafeInteger(n) && n>=0;
  const verify=ok=>check(ok,'Invalid asset owner evidence','INCOMPLETE_REPORT',context);
  verify(natural(bytes) && natural(textures) && natural(geometry) && textures+geometry===bytes &&
    natural(ownerCount) && Array.isArray(largest) && largest.length===Math.min(4,ownerCount));
  const paths=new Set();
  let previous;
  for(const item of largest){
    verify(typeof item?.path==='string' && item.path.length && !paths.has(item.path) &&
      natural(item.textures) && natural(item.geometry) && natural(item.bytes) && item.bytes>0 &&
      item.bytes===item.textures+item.geometry && item.textures<=textures && item.geometry<=geometry);
    if(previous) verify(item.bytes<previous.bytes || (item.bytes===previous.bytes &&
      Buffer.compare(Buffer.from(previous.path),Buffer.from(item.path))<0));
    textures-=item.textures;
    geometry-=item.geometry;
    previous=item;
    paths.add(item.path);
  }
  const remaining=ownerCount-largest.length;
  const otherBytes=textures+geometry;
  verify(remaining ? otherBytes>=remaining && otherBytes<=remaining*previous.bytes : otherBytes===0);
  return {ownerCount,largest,otherBytes};
}
