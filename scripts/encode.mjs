// Decode Jieqifish v1 selfplay records. Only the mover's two pools enter features.
import {readFileSync,writeFileSync} from 'node:fs';
import {Position,isLegalMove} from '../vendor/jieqi/standard/reference/src/index.js';
import {encode} from '../src/features.mjs';
const raw=readFileSync(process.argv[2]);
if(raw.length%64) throw Error('incomplete data');
const result=Buffer.alloc(raw.length/64*256);
const pos=new Position(), ids=new Uint16Array(160),mat=new Float32Array(12);
let game=0,max=0;
for(let k=0;k<raw.length;k+=64) {
  const dst=k*4;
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
  const n=encode(pos,ids,mat);
  if(n>96) throw Error('too many features');
  max=Math.max(n,max);
  for(let i=0;i<n;i++) result.writeUInt16LE(ids[i],dst+i*2);
  for(let i=0;i<12;i++) result.writeFloatLE(mat[i],dst+192+i*4);
  result.writeFloatLE(raw.readInt16LE(k+48)/400,dst+240);
  result.writeFloatLE(raw[k+50]/2,dst+244);
  result.writeFloatLE(game,dst+248);
}
writeFileSync(process.argv[3],result);
console.log({game,max,positions:raw.length/64});
