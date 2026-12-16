import {modes} from '../src/jep-ismcts.mjs';
import {spawn} from 'node:child_process';
import {EngineRegistry} from '../vendor/jieqi/shared/server/engines.js';
import assert from 'node:assert/strict';
for (const [mode,port] of [['gui',7700],['arena',7701]]) {
  const child=spawn(process.execPath,['scripts/start.mjs',mode],{windowsHide:true,stdio:'inherit'});
  try {
    let ready=false;
    for(let i=0;i<40 && !ready;i++){
      await new Promise(r=>setTimeout(r,150));
      const reply=await fetch('http://127.0.0.1:'+port+'/').catch(()=>null);
      ready=reply?.ok;
    }
    assert.ok(ready);
    const registry=new EngineRegistry();
    for(const version of modes) {
      const info=await registry.hello('course/'+version);
      assert.equal(info.version,version);
    }
    console.log(mode,'ready with',modes.length,'engines');
  } finally {
    child.kill();
  }
}
