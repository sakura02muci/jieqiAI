// Decode Jieqifish v1 selfplay records. Only the mover's two pools enter features.
import {readFileSync,writeFileSync} from 'node:fs';
import {Position,isLegalMove} from '../vendor/jieqi/standard/reference/src/index.js';
import {legalMoves} from '../vendor/jieqi/standard/reference/src/index.js';
import {context,describe} from '../src/policy-features.mjs';
const raw=readFileSync(process.argv[2]);
if(raw.length%64) throw Error('incomplete data');
const result=Buffer.alloc(raw.length/64*132);
const pos=new Position();
let game=0,seed=432;
function rand(k) {
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  return Math.floor(k*seed/4294967296);
}
for(let k=0;k<raw.length;k+=64) {
  const dst=k/64*132;
  if(raw[k+63]!==1 || raw[k+50]>2) throw Error('bad record');
  const black=raw[k+44]&1;
  pos.turn=black?-1:1;
  if(!raw.readUInt16LE(k+46)) game++;
  let j=0;
  pos.board.fill(0);
  for(let p=0;p<90;p++) if(raw[k+(p>>3)]&(1<<(p%8))) {
    const a=(raw[k+12+(j>>1)]>>(4*(j%2)))&15;
    pos.board[p]=(a&8?-1:1)*((a&7)+1);
    j++;
  }
  for(let i=0;i<2;i++) {
    const bits=raw.readUInt32LE(k+28+4*(i?3-black:black));
    for(let t=2;t<=7;t++) pos.pools[i][t]=(bits>>(4*(t-1)))&15;
  }
  if(!isLegalMove(pos,raw.readUInt16LE(k+52))) throw Error('bad move at '+k);
  const best=raw.readUInt16LE(k+52);
  const negatives=legalMoves(pos).filter(m=>m!==best);
  if(!negatives.length) continue;
  const features=context(pos);
  for(let i=0;i<8;i++) {
    const m=i?negatives[rand(negatives.length)]:best;
    const row=describe(pos,m,features);
    for(let j=0;j<8;j++) result.writeUInt16LE(row[j],dst+i*16+j*2);
  }
  result.writeUInt32LE(game,dst+128);
}
writeFileSync(process.argv[3],result);
console.log({game,positions:raw.length/64});
