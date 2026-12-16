import {DARK,moveFrom,moveTo,kindAt,pseudoMoves,pieceMoves,generalInDanger} from '../vendor/jieqi/standard/reference/src/index.js';
const fold=(p,s)=>(s>0?Math.floor(p/9):9-Math.floor(p/9))*5+Math.min(p%9,8-p%9);
const val=[0,10,2,3,5,8,6,1,4];
export function context(pos){
  const attacked=new Uint8Array(90);
  for(const m of pseudoMoves(pos.board,-pos.turn,true,[],pos.confined)) attacked[moveTo(m)]=1;
  return attacked;
}
// Public-board policy. For a dark mover only the occupation of its
// destination is known, so no bonuses for attacks of a guessed identity.
export function describe(pos,m,attacked) {
  const b=pos.board,s=pos.turn,a=moveFrom(m),z=moveTo(m);
  const t=Math.abs(b[a]),v=Math.abs(b[z]),k=kindAt(b,a)+(t===DARK?7:0);
  const p=b[a],target=b[z];
  b[z]=p;b[a]=0;
  let threat=0,recap=0,check=0;
  const caps=pseudoMoves(b,-s,true,[],pos.confined);
  for(const r of caps) if(moveTo(r)===z) recap=1;
  if(t!==DARK) {
    check=Number(generalInDanger(b,-s,pos.confined));
    caps.length=0;
    pieceMoves(b,z,caps,true,pos.confined);
    for(const r of caps) threat=Math.max(threat,val[Math.abs(b[moveTo(r)])]);
  }
  b[z]=target;b[a]=p;
  const f=fold(a,s),to=fold(z,s);
  return [1+50*k+f,801+50*k+to,1601+18*k+2*v+recap,1901+4*k+2*attacked[a]+recap,
    2001+22*k+2*threat+recap,2401+2*k+check,2501+2*v+check,2601+50*f+to];
}
