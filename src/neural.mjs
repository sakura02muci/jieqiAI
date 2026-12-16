import {readFileSync} from 'node:fs';
import {encode} from './features.mjs';
const weights=new Float32Array(JSON.parse(readFileSync(new URL('./value-v7.json',import.meta.url),'utf8')));
if(weights.length!==1039*32+1 || !weights.every(Number.isFinite)) throw Error('invalid v7 weights');
const ids=new Uint16Array(512), material=new Float32Array(12), hidden=new Float32Array(32);
// One synchronous pass, returning a signed expected score for the mover.
export function neural(pos) {
  if(pos.layout) throw Error('project the position before evaluating it');
  const n=encode(pos,ids,material);
  for(let j=0;j<32;j++) hidden[j]=weights[1037*32+j];
  for(let i=0;i<n;i++) {
    const offset=ids[i]*32;
    for(let j=0;j<32;j++) hidden[j]+=weights[offset+j];
  }
  for(let i=0;i<12;i++) if(material[i]) {
    const offset=(1025+i)*32;
    for(let j=0;j<32;j++) hidden[j]+=weights[offset+j]*material[i];
  }
  let logit=weights[1039*32];
  for(let j=0;j<32;j++) logit+=Math.max(0,hidden[j])*weights[1038*32+j];
  return Math.tanh(logit/2);
}
