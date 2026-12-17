import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const dir=process.argv[2]??'output/fish11-replay';
const read=f=>readFileSync(f,'utf8').trim();
const trace=read(dir+'/trace.jsonl').split('\n').map(JSON.parse);
const {checks}=JSON.parse(read(dir+'/probe.json'));
assert.equal(checks.length,trace.length);
const pairs=[];
for(const [i,r] of trace.entries()){
  assert.equal(r.pick,checks[i].probe.move);
  for(const c of r.cases){
    if(c.replies.length!==2)continue;
    const values=c.replies.map(reply=>{
      let informed=0,blind=0;
      for(const b of reply.branches){
        const pooled=b.rows[0][1].map((_,j)=>b.rows.reduce((s,[p,q])=>s+p*q[j],0));
        informed+=b.p*b.rows.reduce((s,[p,q])=>s+p*Math.max(...q),0);
        blind+=b.p*Math.max(...pooled);
      }
      return {informed,blind};
    });
    const worst=k=>Math.min(...values.map(v=>v[k]));
    const gain=worst('informed')-worst('blind');
    assert.ok(gain>=-1e-10);
    assert.ok(Math.abs(values[0].informed-values[0].blind-c.gain)<1e-10);
    pairs.push({i,capture:c.capture,gain,replySensitivity:values[0].informed-worst('informed')});
  }
}
const mean=k=>pairs.reduce((s,p)=>s+p[k],0)/pairs.length;
const summary={twoReplies:pairs.length,positive:pairs.filter(v=>v.gain>1e-9).length,
  meanGain:mean('gain'),sensitive:pairs.filter(v=>v.replySensitivity>1e-9).length,
  meanReplySensitivity:mean('replySensitivity')};
console.log(summary);
writeFileSync(dir+'/sensitivity.json',JSON.stringify({summary,pairs},null,2)+'\n');
