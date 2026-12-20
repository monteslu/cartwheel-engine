// A single insertion, deletion, substitution or adjacent transposition.
// Never treat a near match as a successful lookup.
function nearby(a,b) {
  if(Math.abs(a.length-b.length)>1) return false;
  if(a.length>b.length) return nearby(b,a);
  let i=0;
  while(i<a.length && a[i]===b[i]) i++;
  if(a.length<b.length) return a.slice(i)===b.slice(i+1);
  return i<a.length && (a.slice(i+1)===b.slice(i+1) ||
    (a[i]===b[i+1] && a[i+1]===b[i] && a.slice(i+2)===b.slice(i+2)));
}

export function spellings(query,names) {
  const key=query.toLowerCase();
  if(key.length<3 || key.length>256) return [];
  return [...new Set(names)].filter(name=>nearby(key,name.toLowerCase())).sort().slice(0,5);
}
