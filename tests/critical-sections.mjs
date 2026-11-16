import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {webcrypto} from 'node:crypto';
import {loadRuntime} from '../dist/runtime.mjs';

globalThis.crypto??=webcrypto;
const runtime=await loadRuntime({persist:false,read:async p=>new Response(await readFile(new URL('../dist/'+p,import.meta.url)))});
const {module,base,manifest}=runtime,data=0x800000,stack=runtime.memorySize-0x10000;
const view=()=>new DataView(module.HEAPU8.buffer,base);
const slots=new Map(manifest.imports.map(i=>[i.name,i.slot]));
let calls=0;
function call(name,...args) {
  args.forEach((v,i)=>view().setUint32(stack+i*4,v>>>0,true));module._web_set_register(4,stack);
  const status=module._web_run(slots.get(name),2000);
  assert.equal(status,0,`${name} at ${args[0]?.toString(16)}: ${module.UTF8ToString(module._web_error())}`);
  const regs=new Uint32Array(module.HEAPU8.buffer,module._web_registers(),8);
  assert.equal(regs[4],stack+args.length*4);calls++;return regs[0];
}
const fields=address=>[4,8,12].map(offset=>view().getUint32(address+offset,true));
function reject(name,address,message) {
  view().setUint32(stack,address,true);module._web_set_register(4,stack);
  assert.equal(module._web_run(slots.get(name),2000),1);
  assert.match(module.UTF8ToString(module._web_error()),message);calls++;
}
try {
  // More simultaneously live objects than the old 512-entry host table,
  // followed by repeated deletion/reuse as race resources come and go.
  const sections=Array.from({length:4096},(_,i)=>data+i*32);
  for(const address of sections) {
    module.HEAPU8.fill(0xa5,base+address,base+address+32);
    call('InitializeCriticalSection',address);
  }
  for(let round=0;round<3;round++) {
    for(const address of sections) {
      assert.deepEqual(fields(address),[0xffffffff,0,0]);
      call('EnterCriticalSection',address);call('EnterCriticalSection',address);
      assert.deepEqual(fields(address),[1,2,1]);
      call('LeaveCriticalSection',address);
      assert.deepEqual(fields(address),[0,1,1]);
      call('LeaveCriticalSection',address);
      assert.deepEqual(fields(address),[0xffffffff,0,0]);
      call('DeleteCriticalSection',address);
      assert.deepEqual(Array.from(module.HEAPU8.subarray(base+address+24,base+address+32)),Array(8).fill(0xa5));
      if(round<2)call('InitializeCriticalSection',address);
    }
  }
  reject('EnterCriticalSection',data,/Uninitialized critical section/);
  call('InitializeCriticalSection',data);
  reject('LeaveCriticalSection',data,/release by a non-owner/);
  call('EnterCriticalSection',data);
  reject('DeleteCriticalSection',data,/Deleting an owned critical section/);
  assert.deepEqual(fields(data),[0,1,1],'Rejected deletion preserves ownership');
  call('LeaveCriticalSection',data);call('DeleteCriticalSection',data);
  // A real pthread must stay blocked until the recursive owner releases its
  // final acquisition. Another independent section remains usable meanwhile.
  const section=data,independent=data+32,out=data+64;
  module.HEAPU8.set(Buffer.from('KERNEL32\0'),base+out);
  const kernel=call('GetModuleHandleA',out);
  module.HEAPU8.set(Buffer.from('GetExitCodeThread\0'),base+out);
  slots.set('GetExitCodeThread',call('GetProcAddress',kernel,out));
  call('InitializeCriticalSection',section);call('InitializeCriticalSection',independent);
  call('EnterCriticalSection',section);call('EnterCriticalSection',section);
  const worker=call('CreateThread',0,0,slots.get('EnterCriticalSection'),section,0,out);
  assert(worker);const tid=view().getUint32(out,true);
  const stillBlocked=()=>{
    assert.equal(call('GetExitCodeThread',worker,out+4),1);
    assert.equal(view().getUint32(out+4,true),259);
    assert.equal(call('WaitForSingleObject',worker,0),258);
  };
  await new Promise(resolve=>setTimeout(resolve,20));stillBlocked();
  call('EnterCriticalSection',independent);call('LeaveCriticalSection',independent);
  call('LeaveCriticalSection',section);
  await new Promise(resolve=>setTimeout(resolve,20));stillBlocked();
  assert.deepEqual(fields(section),[0,1,1]);
  call('LeaveCriticalSection',section);
  assert.equal(call('WaitForSingleObject',worker,1000),0);
  assert.deepEqual(fields(section),[0,1,tid],'The waiting worker becomes the owner');
  assert.equal(call('CloseHandle',worker),1);
  call('DeleteCriticalSection',independent);
  // End this guest process with its final worker's acquisition; never delete
  // an owned section or release it from the wrong thread.
  console.log(`${calls} critical-section calls passed (4096 live locks, recursive ownership, repeated reuse, native-thread contention)`);
}finally{runtime.dispose();}
