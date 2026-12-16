import {DARK,pseudoMoves,moveFrom,moveTo,kindAt} from '../vendor/jieqi/standard/reference/src/index.js';

// Shared between offline distillation and live inference. Side-relative,
// horizontally folded squares and attacks. Never read an arbiter layout.
export function encode(pos,ids,material) {
  const b=pos.board, us=pos.turn;
  let n=0,ourDark=0,theirDark=0;
  material.fill(0);
  for(let p=0;p<90;p++) if(b[p]) {
    const t=Math.abs(b[p]), ours=b[p]*us>0, x=p%9;
    const row=ours===(us>0)?Math.floor(p/9):9-Math.floor(p/9);
    ids[n++]=1+(ours?0:400)+(t-1)*50+row*5+Math.min(x,8-x);
    if(t===DARK) { if(ours) ourDark++; else theirDark++; }
    else if(t>1) material[(ours?0:6)+t-2]++;
  }
  for(let i=0;i<2;i++) {
    const side=i?-us:us, pool=pos.pools[side>0?0:1];
    let count=0;
    for(let t=2;t<=7;t++) count+=pool[t];
    const ratio=count?(i?theirDark:ourDark)/count:0;
    for(let t=2;t<=7;t++) material[6*i+t-2]+=ratio*pool[t];
    const caps=pseudoMoves(b,side,true,[],pos.confined);
    for(const m of caps) {
      const f=moveFrom(m),v=Math.abs(b[moveTo(m)]);
      const attacker=kindAt(b,f)+(Math.abs(b[f])===DARK?7:0);
      ids[n++]=801+112*i+(attacker-1)*8+v-1;
    }
  }
  return n;
}
