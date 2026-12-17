import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';

async function batch(task,inputs){
  const child=spawn(resolve('external/fish-belief'+(process.platform==='win32'?'.exe':'')),[task],
    {env:{...process.env,JIEQI_NET:resolve('external/jieqifish.jnn')},windowsHide:true});
  const out=[],err=[];
  child.stdout.on('data',x=>out.push(x)); child.stderr.on('data',x=>err.push(x));
  const done=new Promise((done,reject)=>{
    child.on('error',reject);
    child.stdin.on('error',reject);
    child.on('close',c=>c===0?done():reject(Error(Buffer.concat(err).toString()||'worker '+c)));
  });
  child.stdin.end(inputs.map(x=>JSON.stringify(x)).join('\n')+'\n');
  await done;
  const result=Buffer.concat(out).toString().trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(result.length,inputs.length);
  return result;
}

export async function run(task,inputs){
  const size=Math.ceil(inputs.length/4);
  const jobs=[];
  for(let i=0;i<inputs.length;i+=size)jobs.push(batch(task,inputs.slice(i,i+size)));
  return (await Promise.all(jobs)).flat();
}
