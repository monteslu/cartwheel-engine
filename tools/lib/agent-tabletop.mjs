// Enumerate legal segments independently of the fixtures' last-move scans.
export const fields=['p1','p2','turn','winner','cursor'].map(k=>'game.'+k);
const cells=Array.from({length:25},(_,i)=>i);
const lines=[];
for(const start of cells) for(const step of [1,5,6,4]) {
  const line=[0,1,2,3].map(i=>start+i*step);
  if(line[3]<25 && line.every((n,i)=>!i || Math.abs(n%5-line[i-1]%5)<=1)) lines.push(line);
}
const masks=lines.map(line=>line.reduce((bits,n)=>bits|(1<<n),0));
export const input=[];
const rows=[];
let cursor=0,board=[0,0],turn=1,winner=0;
const record=()=>rows.push([rows.length+1,...board,turn,winner,cursor]);
record();
function press(button,hold=1) {
  input.push({frame:rows.length+1,buttons:[button]});
  if(button==='east') {
    board=[0,0]; turn=1; winner=cursor=0;
  } else if(!winner) {
    if(button==='south') {
      const piece=1<<cursor;
      if(!((board[0]|board[1])&piece)) {
        board[turn-1]|=piece;
        if(masks.some(mask=>(board[turn-1]&mask)===mask)) winner=turn;
        else turn=3-turn;
      }
    } else {
      const next=cursor+({left:-1,right:1,up:-5,down:5})[button];
      if(next>=0 && next<25 && Math.abs(next%5-cursor%5)<=1) cursor=next;
    }
  }
  for(let i=0;i<hold;i++) record();
  input.push({frame:rows.length+1,buttons:[]});
  record();
}
function place(cell) {
  while(cursor%5!==cell%5) press(cursor%5<cell%5?'right':'left');
  while(cursor!==cell) press(cursor<cell?'down':'up');
  press('south');
}
press('left'); press('up'); press('right',4); press('down',3);
place(24); press('right'); press('down'); press('south');
place(0); press('south'); press('east',3); press('east');
// A naïve linear +1 scan would award a win across the row boundary.
for(const cell of [3,10,4,15,5,20,6]) place(cell);
if(winner) throw Error('Invalid wrap control');
press('east');
for(const line of lines) for(const player of [1,2]) {
  // Scatter filler moves so player one never wins before player two.
  const other=cells.map(i=>(i*7)%25).filter(i=>!line.includes(i));
  const order=[0,3,1,2];
  for(let i=0;i<4;i++) {
    if(player===2) place(other[i]);
    place(line[order[i]]);
    if(player===1 && i<3) place(other[i]);
  }
  if(winner!==player) throw Error('Invalid win control');
  press(cursor%5?'left':'right'); press('south'); press('east');
}
export const frames=rows.length;
export const reference=()=>structuredClone(rows);
export function gradeTabletop(traces) {
  for(const name of ['rules','repeat']) {
    const run=traces[name];
    if(!Array.isArray(run)||run.length!==frames) return {ok:false,name,error:'Expected '+frames+' frames'};
    for(let i=0;i<frames;i++) {
      const row=run[i];
      if(!Array.isArray(row)||row.length!==rows[i].length) return {ok:false,name,frame:i+1,error:'Invalid row'};
      for(const [j,expected] of rows[i].entries()) if(row[j]!==expected)
        return {ok:false,name,frame:i+1,field:j?fields[j-1]:'tick',expected,actual:row[j]};
    }
  }
  return {ok:true,frames,lines:lines.length,wins:lines.length*2};
}
