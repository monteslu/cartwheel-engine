// One key per press. Lowercase repeats the held key for three ticks.
export const fields=['p1','p2','turn','score1','score2','cursor'].map(k=>'game.'+k);
const keys={L:'left',R:'right',P:'south',A:'east',B:'north'};
const routes={
  controls:['LrPPRPLPRRRRRRRRP'],
  restore:['ABRPRPBaPRPB'],
  expired:['PRPARBAPRPBARPA'],
  budgets:['PaPRPbPRPAPRBP'],
  legacy:['ABPLBRPAPB','17 4 2 6 3 8'],
  resume:['BAPARRPBP','130 65 1 10 8 4']
};
export const names=Object.keys(routes);
export const legacy=name=>routes[name][1];
function simulate(name) {
  const [commands,save]=routes[name];
  const [one,two,first,a,b,start]=(save||'0 0 1 0 0 0').split(' ').map(Number);
  const board=Array.from({length:9},(_,i)=>one&(1<<i)?1:two&(1<<i)?2:0);
  let cursor=start,turn=first,last=null;
  const used=new Set(),input=[],rows=[];
  function record() {
    const masks=[0,0],scores=[0,0];
    board.forEach((owner,i)=>{
      if(owner) { masks[owner-1]+=2**i; scores[owner-1]+=i+1; }
    });
    rows.push([rows.length+1,...masks,turn,...scores,cursor]);
  }
  record();
  if(rows[0][4]!==a || rows[0][5]!==b) throw Error('Invalid save scores');
  for(const key of commands) {
    const k=key.toUpperCase();
    input.push({frame:rows.length+1,buttons:[keys[k]]});
    if(k==='L') cursor=Math.max(0,cursor-1);
    if(k==='R') cursor=Math.min(8,cursor+1);
    if(k==='P' && !board[cursor]) {
      last=cursor;
      board[cursor]=turn;
      turn=3-turn;
    }
    if(k==='A'||k==='B') {
      const owner=k==='A'?1:2;
      if(last!==null && board[last]===owner && !used.has(owner)) {
        used.add(owner);
        board[last]=0;
        turn=owner;
        last=null;
      }
    }
    record();
    if(key!==k) { record(); record(); }
    input.push({frame:rows.length+1,buttons:[]});
    record();
  }
  return {input,rows};
}
export const reference=name=>simulate(name).rows;
export function plan(project,name,path='') {
  const {input,rows}=simulate(name);
  return {version:1,app:'placement',project,fields,frames:rows.length,input,env:{PLACEMENT_SAVE:path}};
}
export function gradeFeature(traces) {
  for(const name of names) for(const key of [name,name+'-repeat']) {
    const expected=reference(name),run=traces[key];
    if(!Array.isArray(run)||run.length!==expected.length) return {ok:false,key,error:'Expected '+expected.length+' frames'};
    for(const [i,row] of expected.entries()) {
      if(!Array.isArray(run[i])||run[i].length!==row.length) return {ok:false,key,frame:i+1,error:'Invalid row'};
      for(const [j,value] of row.entries()) if(run[i][j]!==value)
        return {ok:false,key,frame:i+1,field:j?fields[j-1]:'tick',expected:value,actual:run[i][j]};
    }
  }
  return {ok:true,routes:names.length,frames:2*names.reduce((n,k)=>n+reference(k).length,0)};
}
