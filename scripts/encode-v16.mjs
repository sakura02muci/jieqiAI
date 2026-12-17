// Versioned v16 training data with actor-relative pool-composition features.
import {readFileSync,writeFileSync} from 'node:fs';
import {Position,isLegalMove} from '../vendor/jieqi/standard/reference/src/index.js';
import {encode} from '../src/features.mjs';

const raw=readFileSync(process.argv[2]??'external/v7train.jqd');
if(raw.length%64)throw Error('incomplete self-play records');
const records=raw.length/64,out=Buffer.alloc(records*352);
const pos=new Position(),ids=new Uint16Array(160),mat=new Float32Array(12);
let game=0,max=0,ply=0;
const legacy=readFileSync(process.argv[4]??'external/v7train.bin');
if(legacy.length!==records*256)throw Error('different dataset');
for(let k=0;k<raw.length;k+=64){
 const dst=k/64*352,black=raw[k+44]&1;
 if(raw[k+63]!==1||raw[k+50]>2)throw Error('invalid record '+k);
 pos.turn=black?-1:1;
 if(!raw.readUInt16LE(k+46)){game++;ply=0;}
 if(raw.readUInt16LE(k+46)!==ply++)throw Error('discontinuous game');
 pos.board.fill(0);let j=0;
 for(let p=0;p<90;p++)if(raw[k+(p>>3)]&(1<<(p%8))){
  const n=(raw[k+12+(j>>1)]>>(4*(j%2)))&15;
  pos.board[p]=(n&8?-1:1)*((n&7)+1);j++;
 }
 for(let i=0;i<2;i++){
  const index=i?(black?2:3):(black?1:0);
  const bits=raw.readUInt32LE(k+28+4*index);
  for(let t=2;t<=7;t++)pos.pools[i][t]=(bits>>(4*(t-1)))&15;
 }
 if(!isLegalMove(pos,raw.readUInt16LE(k+52)))throw Error('illegal teacher move '+k);
 const n=encode(pos,ids,mat);
 if(n>96)throw Error('feature overflow '+n);
 max=Math.max(max,n);
 for(let i=0;i<n;i++)out.writeUInt16LE(ids[i],dst+i*2);
 for(let i=0;i<12;i++)out.writeFloatLE(mat[i],dst+192+i*4);
 for(let i=0;i<2;i++){
  const pool=pos.pools[i^black],total=Array.from(pool).reduce((a,b)=>a+b,0);
  for(let t=2;t<=7;t++)out.writeFloatLE(total?pool[t]/total:0,dst+240+(i*6+t-2)*4);
 }
 out.writeFloatLE(raw.readInt16LE(k+48)/400,dst+336);
 out.writeFloatLE(raw[k+50]/2,dst+340);
 out.writeFloatLE(game,dst+344);
 const old=k*4;
 if(!legacy.subarray(old,old+240).equals(out.subarray(dst,dst+240))||
    !legacy.subarray(old+240,old+252).equals(out.subarray(dst+336,dst+348)))
   throw Error('mismatched features or labels '+k);
}
writeFileSync(process.argv[3]??'external/v16train.bin',out);
console.log({format:'v16/352',records,games:game,features:max,bytes:out.length});
