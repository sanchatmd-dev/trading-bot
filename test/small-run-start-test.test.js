// Small research run: the start test and the start file, with stand-ins for every outside part. No release
// folder, no database, no systemd. The real path is proven only by the Linux rehearsal.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {SMALL_RUN_LIBRARY} from '../tools/small-run/submit-source.mjs';
import {SMALL_RUN_START_LIBRARY,SMALL_RUN_START_MAIN,SMALL_RUN_START_PROGRAM,
  buildSmallRunStartProgram} from '../tools/small-run/start-test-source.mjs';
import {START_FILE_MODE,buildStartFile} from '../tools/small-run/start-file.mjs';

// The functions of the program text, loaded without a main call.
const library=await import('data:text/javascript,'+encodeURIComponent(
  SMALL_RUN_LIBRARY+SMALL_RUN_START_LIBRARY+'export {startSmallRun,startCheckKept,START_LIMITS};\n'));
const MARKER='PRIVATE-MARKER-41aa';
const RESULT_KEYS=['n','ok','code','phase','cause','ready_ms','row_ms','block_ms','cpu_ms','throttled_ms','read_bytes',
  'write_bytes','processes','released'];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const ROWS=[{time:1000,open:'100'},{time:61000,open:'100'}];
const COUNTS={quant_jobs:1,audit:0};

const held=()=>({contract:{source:MARKER,dataset:{bar_count:5250,start_time:1000},
  model:{data_profile:'closed-ohlcv-atr14-v1',price_tick:0.01,quantity_step:0.001},plan:{candidates:[{rr:1.5},{rr:2}]}},
  dataset_sha256:'c'.repeat(64),first_block:ROWS});
const goodAnswer=rows=>({checkpoint:{version:'research-chunk-v1',identity:'a'.repeat(64),integrity:'b'.repeat(64),
  next_bar:rows.length,last_time:rows.at(-1).time},result:null});
const fault=(code,stopped=true,phase,cause)=>({code,stopped,...(phase?{ioDiagnostic:{phase,cause}}:{})});
const exists=async target=>fs.stat(target).then(()=>true,()=>false);

/** A temporary storage folder, a fake budget and a fake evaluator. steps describes each call in order. */
async function world(t,{steps=[],units='',unitsAfter,groups={},ledgerFolder=true,recordName=randomUUID}={}){
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-start-'));
  t.after(()=>fs.rm(base,{recursive:true,force:true}));
  const root=path.join(base,'storage'),ledger=path.join(root,'.storage-reservations');
  const cgroupRoot=path.join(base,'cgroup'),controls=path.join(base,'io.json');
  await fs.mkdir(root);
  if(ledgerFolder)await fs.mkdir(ledger);
  await fs.mkdir(cgroupRoot);
  await fs.writeFile(controls,JSON.stringify({device:'8:0'}));
  const calls=[],released=[],commands=[];
  let active=0,listed=0;
  const budget={root,reserve:async options=>{
    await fs.mkdir(ledger,{recursive:true});
    const record=path.join(ledger,recordName()+'.json');
    await fs.writeFile(record,JSON.stringify({...options,createdAt:1}));
    return {release:async()=>{released.push(record);await fs.rm(record);}};
  }};
  const runQuantProcess=async options=>{
    const step=steps[calls.length]??{};
    calls.push(options);
    assert.equal(active,0,'two calls at once');
    active++;
    try{
      if(step.never)await new Promise(()=>{});
      const reservation=step.reserve===false?null:await options.storageBudget.reserve(
        {diskBytes:4096,tempBytes:4096,pendingName:'.pending-'+randomUUID(),purpose:'quant-io-readiness-v1'});
      const ready=reservation&&step.ready!==false?path.join(root,await newestPending(ledger)):null;
      if(ready)await fs.writeFile(ready,Buffer.alloc(4096,81));
      if(step.waitForAbort&&!options.signal.aborted)
        await new Promise(resolve=>options.signal.addEventListener('abort',resolve,{once:true}));
      await sleep(step.ms??15);
      await step.during?.({root,ledger});
      if(ready&&step.keep!==true)await fs.rm(ready);
      if(step.release!==false&&step.keep!==true)await reservation?.release();
      if(step.error)throw Object.assign(new Error(step.error.code),step.error);
      return step.answer??goodAnswer(options.payload.rows);
    }finally{active--;}
  };
  const run=async(file,args)=>{
    commands.push([file,...args]);
    if(args[1]==='list-units')return {code:0,stdout:listed++===0?units:unitsAfter??units};
    return {code:0,stdout:'ControlGroup='+(groups[args[2]]??'')+'\n'};
  };
  const seams={platform:'linux',env:{QUANT_RESEARCH_PYTHON:process.execPath,QUANT_IO_CONTROLS_FILE:controls},
    cgroupRoot,run,uuid:randomUUID,rowCounts:async()=>COUNTS,
    modules:async()=>({runQuantProcess,validateIoControls:value=>value,assertQuantStorageOwner:async()=>{},
      pendingMetadata:contract=>({bars:contract.dataset.bar_count}),
      datasetBindingParameters:(contract,input)=>({input}),
      materializeExecutionContract:(contract,parameters)=>({execution:true,parameters})})};
  const deps={db:{},service:{datasetStore:{root},storageBudget:budget}};
  const controller=new AbortController();
  const start=(extra={})=>library.startSmallRun(held(),deps,controller.signal,
    {counts:COUNTS,...extra,seams:{...seams,...extra.seams},
      limits:{sampleMs:2,groupQueryMs:1,unitSettleMs:40,unitPollMs:5,...extra.limits}});
  return {base,root,ledger,cgroupRoot,calls,released,commands,controller,start,budget};
}

async function newestPending(ledger){
  for(const name of await fs.readdir(ledger)){
    if(!name.endsWith('.json'))continue;
    const value=JSON.parse(await fs.readFile(path.join(ledger,name),'utf8'));
    if(value.purpose==='quant-io-readiness-v1')return value.pendingName;
  }
  throw new Error('no readiness record');
}

test('three good tries give STARTED with every number and nothing left',async t=>{
  const w=await world(t,{steps:[{ms:40},{ms:40},{ms:40}]});
  const result=await w.start();
  assert.equal(result.refusal,null);
  assert.deepEqual([result.ok,result.outcome,result.exit],[true,'STARTED',0]);
  assert.equal(result.tries.length,3);
  for(const [index,entry] of result.tries.entries()){
    assert.deepEqual(Object.keys(entry),RESULT_KEYS);
    assert.deepEqual([entry.n,entry.ok,entry.code,entry.released],[index+1,true,null,true]);
    assert.ok(Number.isInteger(entry.ready_ms)&&entry.ready_ms>=0&&entry.ready_ms<=1500);
    assert.ok(entry.block_ms>=30);
  }
  assert.deepEqual(result.storage,{records_before:0,records_after:0,pending_before:0,pending_after:0,locks_after:0,
    equal:true});
  assert.deepEqual(result.units,{before:0,after:0});
  assert.equal(result.counts_equal,true);
  assert.deepEqual(await fs.readdir(w.root),['.storage-reservations']);
  assert.ok(!JSON.stringify(result).includes(MARKER)&&!JSON.stringify(result).includes(w.base));
});

test('the call has the options of the worker and the payload of the first block',async t=>{
  const w=await world(t);
  await w.start();
  assert.equal(w.calls.length,3);
  const {payload,unitName,storageBudget,signal,ioControls,...rest}=w.calls[0];
  assert.deepEqual(rest,{module:'robot_quant.research_chunk',python:undefined,timeoutMs:30000,limits:undefined,
    ioTerminalProtocol:'quant-io-terminal-v1'});
  assert.ok('python' in w.calls[0]&&'limits' in w.calls[0]);
  assert.match(unitName,/^robot-quant-starttest-[a-f0-9-]{36}\.service$/);
  assert.equal(new Set(w.calls.map(call=>call.unitName)).size,3);
  assert.equal(signal,w.controller.signal);
  assert.deepEqual(ioControls,{device:'8:0'});
  assert.deepEqual(Object.keys(storageBudget),['root','reserve']);
  assert.equal(storageBudget.root,w.budget.root);
  assert.deepEqual(Object.keys(payload),['contract','parameters','kind','rows','checkpoint']);
  const zero='0'.repeat(64);
  assert.deepEqual(payload.contract,{execution:true,parameters:{input:{dataset_sha256:'c'.repeat(64),references:{
    raw:{dataset_id:zero,sha256:zero,metadata:{bars:5250}},
    sidecar:{sha256:zero,bar_count:5250,first_time:1000,profile:'closed-ohlcv-atr14-v1',price_tick:'0.01',
      quantity_step:'0.001'}}}}});
  assert.deepEqual([payload.parameters,payload.kind,payload.rows,payload.checkpoint],[{rr:1.5},'CANDIDATE',ROWS,null]);
});

test('the first try may miss the gate or the time limit when the stop is proven',async t=>{
  for(const code of ['QUANT_IO_GATE_FAILED','EVALUATION_TIMED_OUT']){
    const w=await world(t,{steps:[{error:fault(code,true,'counters_readback','gate_timeout')}]});
    const result=await w.start();
    assert.deepEqual([result.outcome,result.exit,result.tries.length],['STARTED',0,3],code);
    assert.deepEqual([result.tries[0].ok,result.tries[0].code,result.tries[0].phase,result.tries[0].cause],
      [false,code,'counters_readback','gate_timeout']);
  }
});

test('each fault has its refusal and its exit',async t=>{
  const cases=[
    ['gate in try 2',[{},{error:fault('QUANT_IO_GATE_FAILED')}],'SMALL_RUN_START_GATE',2,2],
    ['another fault in try 1',[{error:fault('EVALUATION_FAILED')}],'SMALL_RUN_START_PROCESS',2,1],
    ['time limit in try 3',[{},{},{error:fault('EVALUATION_TIMED_OUT')}],'SMALL_RUN_START_PROCESS',2,3],
    ['disk check',[{reserve:false,error:fault('QUANT_IO_STORAGE_DEVICE_MISMATCH',true,'storage_check',
      'storage_device_mismatch')}],'SMALL_RUN_START_STORAGE',2,1],
    ['reservation',[{reserve:false,error:fault('STORAGE_CAPACITY_EXCEEDED',true,'readiness_reservation',
      'reservation_failed')}],'SMALL_RUN_START_STORAGE',2,1],
    ['stop not proven',[{keep:true,error:fault('QUANT_PROCESS_STOP_UNCONFIRMED',false)}],
      'SMALL_RUN_START_STOP_UNPROVEN',3,1],
    ['no stop proof in try 1',[{error:fault('QUANT_IO_GATE_FAILED',false)}],'SMALL_RUN_START_STOP_UNPROVEN',3,1],
    ['cleaning failed',[{keep:true,error:fault('QUANT_IO_READINESS_CLEANUP_FAILED')}],'SMALL_RUN_START_CLEANUP',3,1],
    ['a record stays',[{},{},{release:false}],'SMALL_RUN_START_LEFTOVER',3,3],
    ['a ready file stays',[{keep:true}],'SMALL_RUN_START_LEFTOVER',3,3],
    ['a wrong answer',[{answer:{checkpoint:{version:'research-chunk-v1'},result:null}}],
      'SMALL_RUN_START_RESPONSE',2,1]
  ];
  for(const [name,steps,refusal,exit,tries] of cases){
    const w=await world(t,{steps});
    const result=await w.start();
    assert.deepEqual([result.refusal,result.exit,result.tries.length,result.outcome],
      [refusal,exit,tries,exit===2?'REFUSED':'UNKNOWN'],name);
    assert.equal(w.calls.length,tries,name);
  }
});

test('an unknown code, phase or cause is written as OTHER',async t=>{
  const w=await world(t,{steps:[{error:fault('SOMETHING /home/x',true,'somewhere','because')}]});
  const result=await w.start();
  assert.deepEqual([result.tries[0].code,result.tries[0].phase,result.tries[0].cause],['OTHER','OTHER','OTHER']);
});

test('the answer is checked as the worker checks it',async t=>{
  const changes={version:{version:'research-chunk-v2'},identity:{identity:'x'},integrity:{integrity:1},
    'next bar':{next_bar:1},'last time':{last_time:1000},'a large checkpoint':{extra:'x'.repeat(1048576)}};
  for(const [name,change] of Object.entries(changes)){
    const answer=goodAnswer(ROWS);
    Object.assign(answer.checkpoint,change);
    const w=await world(t,{steps:[{answer}]});
    assert.equal((await w.start()).refusal,'SMALL_RUN_START_RESPONSE',name);
  }
  const w=await world(t,{steps:[{answer:{...goodAnswer(ROWS),result:{}}}]});
  assert.equal((await w.start()).refusal,'SMALL_RUN_START_RESPONSE');
});

test('a slow warm block refuses after all three tries, and a late ready file comes first',async t=>{
  const slow=await world(t);
  const block=await slow.start({limits:{blockMs:-1}});
  assert.deepEqual([block.refusal,block.exit,block.tries.length],['SMALL_RUN_START_BLOCK_SLOW',2,3]);
  const late=await world(t);
  const ready=await late.start({limits:{blockMs:-1,readyMs:-1}});
  assert.deepEqual([ready.refusal,ready.exit,ready.tries.length],['SMALL_RUN_START_READY_SLOW',2,3]);
  const absent=await world(t,{steps:[{},{ready:false},{}]});
  assert.equal((await absent.start()).refusal,'SMALL_RUN_START_READY_SLOW');
  // The first try is not judged by its times.
  const first=await world(t,{steps:[{ready:false}]});
  assert.equal((await first.start()).outcome,'STARTED');
});

test('the counters of the unit are read from its control group',async t=>{
  const w=await world(t,{steps:[{ms:80},{ms:80},{ms:80}]});
  const group=path.join(w.cgroupRoot,'app.slice','unit');
  await fs.mkdir(group,{recursive:true});
  await fs.writeFile(path.join(group,'io.stat'),'8:16 rbytes=9 wbytes=9\n8:0 rbytes=2048 wbytes=4096 rios=1 wios=1\n');
  await fs.writeFile(path.join(group,'cpu.stat'),'usage_usec 1234567\nnr_throttled 3\nthrottled_usec 45000\n');
  await fs.writeFile(path.join(group,'pids.current'),'1\n');
  const result=await w.start({seams:{run:async(file,args)=>args[1]==='list-units'?{code:0,stdout:''}:
    {code:0,stdout:'ControlGroup=/app.slice/unit\n'}}});
  const entry=result.tries[1];
  assert.deepEqual([entry.read_bytes,entry.write_bytes,entry.cpu_ms,entry.throttled_ms,entry.processes],
    [2048,4096,1235,45,1]);
  assert.ok(Number.isInteger(entry.row_ms)&&entry.row_ms>=0);
});

test('nothing starts outside a fit environment',async t=>{
  const cases={
    'not Linux':{seams:{platform:'win32'}},
    'no Python path':{seams:{env:{}}},
    'a relative Python path':{seams:{env:{QUANT_RESEARCH_PYTHON:'python3'}}},
    'no controls file':{seams:{env:{QUANT_RESEARCH_PYTHON:process.execPath}}}
  };
  for(const [name,extra] of Object.entries(cases)){
    const w=await world(t);
    const result=await w.start(extra);
    assert.deepEqual([result.refusal,result.exit,result.tries.length],['SMALL_RUN_START_ENVIRONMENT',2,0],name);
    assert.equal(w.calls.length,0,name);
    assert.deepEqual([result.storage.equal,result.units.before,result.counts_equal],[null,null,true],name);
  }
});

const record=(pendingName,extra={})=>JSON.stringify({diskBytes:4096,tempBytes:4096,pendingName,createdAt:1,...extra});

test('a known dataset record with its empty pending folder passes and stays',async t=>{
  const w=await world(t);
  const pending='.pending-'+randomUUID(),name=randomUUID()+'.json';
  await fs.mkdir(path.join(w.root,pending));
  await fs.writeFile(path.join(w.ledger,name),record(pending));
  const result=await w.start();
  assert.equal(result.refusal,null);
  assert.deepEqual([result.storage.records_before,result.storage.pending_before,result.storage.records_after],[1,1,1]);
  assert.equal(await fs.readFile(path.join(w.ledger,name),'utf8'),record(pending));
  assert.ok(await exists(path.join(w.root,pending)));
  assert.ok(!JSON.stringify(result).includes(pending));
});

test('an unclean store or an unknown unit refuses before any process',async t=>{
  const pending='.pending-'+randomUUID();
  const ledgerFile=async(w,text,name=randomUUID()+'.json')=>fs.writeFile(path.join(w.ledger,name),text);
  const cases={
    'a readiness record':async w=>ledgerFile(w,record(pending,{purpose:'quant-io-readiness-v1'})),
    'a record that is no JSON':async w=>ledgerFile(w,'{'),
    'a half written record':async w=>ledgerFile(w,record(pending),randomUUID()+'.json.tmp'),
    'a storage lock':async w=>fs.mkdir(path.join(w.root,'.storage-lock')),
    'a pending folder with one byte':async w=>{
      await fs.mkdir(path.join(w.root,pending));
      await fs.writeFile(path.join(w.root,pending,'part'),'x');
      await ledgerFile(w,record(pending));
    },
    'a pending folder without a record':async w=>fs.mkdir(path.join(w.root,pending)),
    'a pending file':async w=>{await fs.writeFile(path.join(w.root,pending),'');await ledgerFile(w,record(pending));}
  };
  for(const [name,change] of Object.entries(cases)){
    const w=await world(t);
    await change(w);
    const result=await w.start();
    assert.deepEqual([result.refusal,result.exit],['SMALL_RUN_START_NOT_CLEAN',2],name);
    assert.equal(w.calls.length,0,name);
    assert.equal(result.storage.equal,true,name);
  }
});

/** The leftovers of stopped jobs: a lock folder of a crash, a temporary record, a record whose pending folder
 * holds 100 bytes, and a record without a folder. kept names exactly this state.
 */
async function leftovers(t,{steps}={}){
  const w=await world(t,{steps});
  const at={lock:'.storage-lock.new-'+randomUUID(),temp:randomUUID()+'.json.tmp',pending:'.pending-'+randomUUID(),
    first:randomUUID()+'.json',second:randomUUID()+'.json'};
  await fs.mkdir(path.join(w.root,at.lock));
  await fs.writeFile(path.join(w.ledger,at.temp),'{"cut');
  await fs.mkdir(path.join(w.root,at.pending));
  await fs.writeFile(path.join(w.root,at.pending,'part'),'x'.repeat(100));
  await fs.writeFile(path.join(w.ledger,at.first),record(at.pending));
  await fs.writeFile(path.join(w.ledger,at.second),record('.pending-'+randomUUID()));
  return {w,at,kept:{locks:1,temps:1,records:2,pendingBytes:100}};
}
const names=async w=>[(await fs.readdir(w.root)).sort(),(await fs.readdir(w.ledger)).sort()];
const refusedClean=async(w,extra,name)=>{
  const result=await w.start(extra);
  assert.deepEqual([result.refusal,result.exit,result.tries.length,w.calls.length,result.storage.equal],
    ['SMALL_RUN_START_NOT_CLEAN',2,0,0,true],name);
};

test('the leftovers that kept names pass and stay',async t=>{
  const {w,kept}=await leftovers(t);
  const before=await names(w);
  const result=await w.start({kept});
  assert.deepEqual([result.refusal,result.outcome,result.tries.length],[null,'STARTED',3]);
  // records counts every name in the record folder, so the temporary record counts too.
  assert.deepEqual(result.storage,{records_before:3,records_after:3,pending_before:1,pending_after:1,locks_after:1,
    equal:true});
  assert.deepEqual(await names(w),before);
});

test('the largest leftovers and a full pending folder pass',async t=>{
  const w=await world(t);
  for(const kind of ['new','old'])await fs.mkdir(path.join(w.root,'.storage-lock.'+kind+'-'+randomUUID()));
  for(let n=0;n<4;n++){
    const pending='.pending-'+randomUUID();
    await fs.writeFile(path.join(w.ledger,randomUUID()+'.json'),record(pending));
    await fs.mkdir(path.join(w.root,pending));
    // A folder may hold as many bytes as its record reserves, and no more.
    if(n<2)await fs.writeFile(path.join(w.root,pending,'part'),'x'.repeat(4096));
  }
  assert.equal((await w.start({kept:{locks:2,temps:0,records:4,pendingBytes:8192}})).refusal,null);
  const temps=await world(t);
  const pending='.pending-'+randomUUID(),first=randomUUID()+'.json';
  await fs.writeFile(path.join(temps.ledger,first),record(pending));
  // One temporary record beside its record, and one alone.
  await fs.link(path.join(temps.ledger,first),path.join(temps.ledger,first+'.tmp'));
  await fs.writeFile(path.join(temps.ledger,randomUUID()+'.json.tmp'),'');
  assert.equal((await temps.start({kept:{locks:0,temps:2,records:1,pendingBytes:0}})).refusal,null);
});

test('one wrong name in the storage folder refuses before any process',async t=>{
  const swapLock=next=>async(w,at)=>{await fs.rmdir(path.join(w.root,at.lock));await fs.mkdir(path.join(w.root,next));};
  const swapTemp=next=>async(w,at)=>fs.rename(path.join(w.ledger,at.temp),path.join(w.ledger,next));
  const rewrite=text=>async(w,at)=>fs.writeFile(path.join(w.ledger,at.second),text);
  const other=()=>'.pending-'+randomUUID();
  const cases={
    'a held lock in place of the crash folder':swapLock('.storage-lock'),
    'another lock name':swapLock('.storage-lock.tmp-'+randomUUID()),
    'a crash name without a full id':swapLock('.storage-lock.new-'+'a'.repeat(8)),
    'a crash name with text after the id':swapLock('.storage-lock.new-'+randomUUID()+'x'),
    'a temporary name with text before the id':swapTemp('x-'+randomUUID()+'.json.tmp'),
    'a record with an unknown key':rewrite(record(other(),{other:1})),
    'a record file above 4096 bytes':rewrite(record(other())+' '.repeat(4096)),
    'a held lock beside the crash folder':async w=>fs.mkdir(path.join(w.root,'.storage-lock')),
    'a crash name that is a file':async(w,at)=>{
      await fs.rmdir(path.join(w.root,at.lock));
      await fs.writeFile(path.join(w.root,at.lock),'');
    },
    'a temporary name without a full id':swapTemp('abc.json.tmp'),
    'a temporary name of another kind':swapTemp(randomUUID()+'.tmp'),
    'a temporary record that is a folder':async(w,at)=>{
      await fs.rm(path.join(w.ledger,at.temp));
      await fs.mkdir(path.join(w.ledger,at.temp));
    },
    'a readiness record':rewrite(record('.pending-'+randomUUID(),{purpose:'quant-io-readiness-v1'})),
    'a record that is no JSON':rewrite('{'),
    'a pending folder without a record':async w=>fs.mkdir(path.join(w.root,'.pending-'+randomUUID())),
    'a pending folder that two records name':async(w,at)=>fs.writeFile(path.join(w.ledger,at.second),record(at.pending)),
    'a pending file':async(w,at)=>{
      const pending=other();
      await fs.writeFile(path.join(w.root,pending),'');
      // The record that has no folder names the file, so only this one rule is broken.
      await fs.writeFile(path.join(w.ledger,at.second),record(pending));
    }
  };
  for(const [name,change] of Object.entries(cases)){
    const {w,at,kept}=await leftovers(t);
    await change(w,at);
    await refusedClean(w,{kept},name);
  }
});

test('a link in place of a real folder or file is not followed',async t=>{
  const cases={
    'the crash lock folder':(w,at)=>path.join(w.root,at.lock),
    'the temporary record':(w,at)=>path.join(w.ledger,at.temp),
    'a record':(w,at)=>path.join(w.ledger,at.second),
    'the pending folder':(w,at)=>path.join(w.root,at.pending),
    'a file in the pending folder':(w,at)=>path.join(w.root,at.pending,'part')
  };
  for(const [name,place] of Object.entries(cases)){
    const {w,at,kept}=await leftovers(t);
    const target=place(w,at);
    // No link is made: lstat of the seam reports one, while stat still sees what is there.
    const lstat=async full=>full===target?{isDirectory:()=>false,isFile:()=>false,size:0}:fs.lstat(full);
    await refusedClean(w,{kept,seams:{fsp:{...fs,lstat}}},name);
  }
});

test('the smaller of the two reserved values bounds a pending folder',async t=>{
  const cases=[['the disk value above',{diskBytes:8192,tempBytes:4096},'SMALL_RUN_START_NOT_CLEAN'],
    ['the temporary value above',{diskBytes:4096,tempBytes:8192},'SMALL_RUN_START_NOT_CLEAN'],
    ['both values above',{diskBytes:8192,tempBytes:8192},null]];
  for(const [name,values,refusal] of cases){
    const w=await world(t),pending='.pending-'+randomUUID();
    await fs.mkdir(path.join(w.root,pending));
    await fs.writeFile(path.join(w.root,pending,'part'),'x'.repeat(5000));
    await fs.writeFile(path.join(w.ledger,randomUUID()+'.json'),record(pending,values));
    assert.equal((await w.start({kept:{locks:0,temps:0,records:1,pendingBytes:5000}})).refusal,refusal,name);
  }
});

test('the bytes of sub folders count, and a folder nested too deep refuses',async t=>{
  const nested=async(depth,bytes)=>{
    const w=await world(t),pending='.pending-'+randomUUID();
    const folder=path.join(w.root,pending,...Array(depth).fill('sub'));
    await fs.mkdir(folder,{recursive:true});
    if(bytes)await fs.writeFile(path.join(folder,'part'),'x'.repeat(bytes));
    await fs.writeFile(path.join(w.ledger,randomUUID()+'.json'),record(pending));
    return w;
  };
  const kept=pendingBytes=>({locks:0,temps:0,records:1,pendingBytes});
  for(const depth of [1,4])
    assert.equal((await (await nested(depth,100)).start({kept:kept(100)})).refusal,null,'depth '+depth);
  await refusedClean(await nested(1,100),{kept:kept(0)},'bytes in a sub folder');
  await refusedClean(await nested(5,0),{kept:kept(0)},'five sub folders');
});

test('a pending folder above the bytes of its record refuses, also when the sum fits',async t=>{
  const {w,at,kept}=await leftovers(t);
  await fs.writeFile(path.join(w.root,at.pending,'part'),'x'.repeat(4097));
  await refusedClean(w,{kept:{...kept,pendingBytes:4097}},'one byte above');
});

test('one count of kept that does not fit refuses before any process',async t=>{
  const changes={'one lock less':{locks:0},'one lock more':{locks:2},'one temporary record less':{temps:0},
    'one temporary record more':{temps:2},'one record less':{records:1},'one record more':{records:3},
    'one byte less':{pendingBytes:99},'one byte more':{pendingBytes:101}};
  for(const [name,change] of Object.entries(changes)){
    const {w,kept}=await leftovers(t);
    await refusedClean(w,{kept:{...kept,...change}},name);
  }
  // A kept of zeros names the number of records too.
  const w=await world(t);
  await fs.writeFile(path.join(w.ledger,randomUUID()+'.json'),record('.pending-'+randomUUID()));
  await refusedClean(w,{kept:{locks:0,temps:0,records:0,pendingBytes:0}},'zeros');
});

test('without kept the rule stays: no leftover, and any number of records without bytes',async t=>{
  const many=await world(t);
  for(let n=0;n<5;n++)await fs.writeFile(path.join(many.ledger,randomUUID()+'.json'),record('.pending-'+randomUUID()));
  assert.equal((await many.start()).refusal,null);
  assert.equal((await many.start({kept:null})).refusal,null);
  const cases={
    'a lock folder of a crash':async w=>fs.mkdir(path.join(w.root,'.storage-lock.old-'+randomUUID())),
    'a temporary record':async w=>fs.writeFile(path.join(w.ledger,randomUUID()+'.json.tmp'),'')
  };
  for(const [name,change] of Object.entries(cases)){
    const w=await world(t);
    await change(w);
    await refusedClean(w,{},name);
  }
  const {w}=await leftovers(t);
  await refusedClean(w,{},'all leftovers');
});

test('the end check compares the names of the leftovers, not only their number',async t=>{
  const lockName=()=>'.storage-lock.new-'+randomUUID();
  const cases={
    'a kept lock folder gets another name':async(w,at)=>
      fs.rename(path.join(w.root,at.lock),path.join(w.root,lockName())),
    'a kept lock folder goes':async(w,at)=>fs.rmdir(path.join(w.root,at.lock)),
    'a lock folder comes':async w=>fs.mkdir(path.join(w.root,lockName())),
    'a held lock stays':async w=>fs.mkdir(path.join(w.root,'.storage-lock')),
    'a kept temporary record gets another name':async(w,at)=>
      fs.rename(path.join(w.ledger,at.temp),path.join(w.ledger,randomUUID()+'.json.tmp')),
    'a kept temporary record goes':async(w,at)=>fs.rm(path.join(w.ledger,at.temp)),
    'a kept pending folder goes':async(w,at)=>fs.rm(path.join(w.root,at.pending),{recursive:true})
  };
  for(const [name,change] of Object.entries(cases)){
    let state;
    const made=await leftovers(t,{steps:[{},{},{during:async()=>change(made.w,state)}]});
    state=made.at;
    const result=await made.w.start({kept:made.kept});
    assert.deepEqual([result.refusal,result.exit,result.tries.length,result.storage.equal],
      ['SMALL_RUN_START_LEFTOVER',3,3,false],name);
  }
});

test('kept is closed: four whole numbers inside their limits',()=>{
  const good={locks:1,temps:1,records:4,pendingBytes:268435456};
  for(const value of [good,{locks:0,temps:0,records:0,pendingBytes:0},{...good,locks:2,temps:0},
    {...good,locks:0,temps:2}])assert.equal(library.startCheckKept(value),value);
  const bad={'null':null,'a list':[1,1,1,1],'a word':'kept','one key less':{locks:1,temps:1,records:4},
    'one key more':{...good,other:0},'another key':{locks:1,temps:1,records:4,bytes:0},
    'a text number':{...good,records:'1'},'a negative number':{...good,records:-1},
    'a fraction':{...good,pendingBytes:1.5},'too many locks':{...good,locks:3,temps:0},
    'too many temporary records':{...good,locks:0,temps:3},'too many records':{...good,records:5},
    'too many bytes':{...good,pendingBytes:268435457},'locks and temporary records above 2':{...good,locks:2,temps:1}};
  for(const [name,value] of Object.entries(bad))
    assert.throws(()=>library.startCheckKept(value),{code:'SMALL_RUN_INPUT_INVALID'},name);
});

test('only a masked stub without a process is accepted as a unit',async t=>{
  const stub='robot-quant-old.service';
  const line=stub+' masked inactive dead '+stub+'\n';
  const good=await world(t,{units:line});
  const passed=await good.start();
  assert.deepEqual([passed.refusal,passed.units.before,passed.units.after],[null,1,1]);
  const empty=await world(t,{units:line,groups:{[stub]:'/app.slice/old'}});
  await fs.mkdir(path.join(empty.cgroupRoot,'app.slice','old'),{recursive:true});
  await fs.writeFile(path.join(empty.cgroupRoot,'app.slice','old','cgroup.events'),'populated 0\nfrozen 0\n');
  assert.equal((await empty.start()).refusal,null);
  const refused={'a masked but active line':stub+' masked active running '+stub+'\n',
    'a loaded unit':stub+' loaded inactive dead x\n','the same name twice':line+line};
  for(const [name,units] of Object.entries(refused)){
    const w=await world(t,{units,unitsAfter:''});
    const result=await w.start();
    assert.deepEqual([result.refusal,w.calls.length],['SMALL_RUN_START_NOT_CLEAN',0],name);
  }
  const busy=await world(t,{units:line,unitsAfter:line,groups:{[stub]:'/app.slice/old'}});
  await fs.mkdir(path.join(busy.cgroupRoot,'app.slice','old'),{recursive:true});
  await fs.writeFile(path.join(busy.cgroupRoot,'app.slice','old','cgroup.events'),'populated 1\n');
  // An unknown process is also there at the end, so the state is reported as not known.
  assert.equal((await busy.start()).refusal,'SMALL_RUN_START_LEFTOVER');
});

test('a unit or a changed row count at the end is a leftover',async t=>{
  const unit=await world(t,{unitsAfter:'robot-quant-starttest-x.service loaded active running x\n'});
  const left=await unit.start();
  assert.deepEqual([left.refusal,left.exit,left.units.after],['SMALL_RUN_START_LEFTOVER',3,1]);
  const rows=await world(t);
  const changed=await rows.start({seams:{rowCounts:async()=>({quant_jobs:2,audit:0})}});
  assert.deepEqual([changed.refusal,changed.counts_equal],['SMALL_RUN_START_LEFTOVER',false]);
  const failed=await world(t);
  const unreadable=await failed.start({seams:{rowCounts:async()=>{throw new Error('gone');}}});
  assert.equal(unreadable.refusal,'SMALL_RUN_START_LEFTOVER');
});

test('a missing record folder before and an empty one after are equal',async t=>{
  const w=await world(t,{ledgerFolder:false});
  const result=await w.start();
  assert.deepEqual([result.refusal,result.storage.equal],[null,true]);
  assert.ok(await exists(w.ledger));
});

test('an abort waits for the running call and keeps its reason',async t=>{
  const w=await world(t,{steps:[{waitForAbort:true,ms:30,error:fault('RESEARCH_INTERRUPTED')}]});
  const running=w.start();
  while(!w.calls.length)await sleep(2);
  w.controller.abort('SMALL_RUN_TIME_LIMIT');
  const result=await running;
  assert.deepEqual([result.refusal,result.exit,result.tries.length,w.calls.length],['SMALL_RUN_TIME_LIMIT',3,1,1]);
  assert.equal(result.tries[0].released,true);
  assert.equal(result.storage.equal,true);
});

test('a call that does not settle after an abort is an unproven stop',async t=>{
  const w=await world(t,{steps:[{never:true}]});
  const running=w.start({limits:{settleMs:30}});
  while(!w.calls.length)await sleep(2);
  w.controller.abort('SMALL_RUN_START_INTERRUPTED');
  const result=await running;
  assert.deepEqual([result.refusal,result.exit,result.tries.length],['SMALL_RUN_START_STOP_UNPROVEN',3,1]);
});

test('the test itself never releases and never removes a record',async t=>{
  const w=await world(t,{steps:[{keep:true,error:fault('QUANT_PROCESS_STOP_UNCONFIRMED',false)}]});
  await w.start();
  assert.equal(w.released.length,0);
  assert.equal((await fs.readdir(w.ledger)).length,1);
  assert.doesNotMatch(SMALL_RUN_START_LIBRARY,/\.(rm|unlink|rmdir|writeFile)\(|stopQuantUnit|'--user','(stop|kill)'/);
  // The one release call of the text is the call that the product makes through the view.
  assert.equal(SMALL_RUN_START_LIBRARY.split('.release()').length-1,1);
});

test('the time limits are the ones of the contract',()=>{
  assert.deepEqual({...library.START_LIMITS},{programMs:240000,settleMs:45000,endCheckMs:10000,sampleMs:20,
    groupQueryMs:100,commandMs:5000,unitSettleMs:2500,unitPollMs:200,readyMs:1500,blockMs:3500,processMs:30000,
    checkpointBytes:1048576,samplerStopMs:1000});
});

test('a counter read that never ends does not hold a try',async t=>{
  const w=await world(t,{steps:[{ms:40},{ms:40},{ms:40}]});
  let hanging=0;
  const readFile=(file,...args)=>{
    if(!String(file).endsWith('io.stat'))return fs.readFile(file,...args);
    hanging++;
    return new Promise(()=>{});
  };
  const result=await w.start({limits:{samplerStopMs:30},seams:{fsp:{...fs,readFile},
    run:async(file,args)=>args[1]==='list-units'?{code:0,stdout:''}:{code:0,stdout:'ControlGroup=/app.slice/unit\n'}}});
  assert.ok(hanging>0);
  // The hang can come before the sampler saw the ready file, so no time and no bar is judged here.
  assert.deepEqual(result.tries.map(entry=>[entry.n,entry.ok,entry.released]),[[1,true,true],[2,true,true],[3,true,true]]);
  assert.deepEqual([result.storage.equal,result.counts_equal],[true,true]);
});

test('a unit that the manager removes a moment later is no leftover',async t=>{
  const w=await world(t);
  let listed=0;
  const line='robot-quant-starttest-x.service loaded inactive dead x\n';
  const result=await w.start({seams:{run:async(file,args)=>args[1]==='list-units'?
    {code:0,stdout:++listed===2||listed===3?line:''}:{code:0,stdout:'ControlGroup=\n'}}});
  assert.deepEqual([result.refusal,result.units.after,listed],[null,0,4]);
});

test('a reservation without a release, another record name and a hanging end check are leftovers',async t=>{
  const dropped=await world(t,{steps:[{release:false,during:async({ledger})=>{
    for(const name of await fs.readdir(ledger))await fs.rm(path.join(ledger,name));
  }}]});
  const unreleased=await dropped.start();
  assert.deepEqual([unreleased.refusal,unreleased.storage.equal,unreleased.tries[0].released],
    ['SMALL_RUN_START_LEFTOVER',true,false]);
  const pending='.pending-'+randomUUID();
  // Only the known record gets another name. The record of the fake budget starts with the same digit here, so a
  // looser match would take it too.
  const renamed=await world(t,{recordName:()=>'0f'+randomUUID().slice(2),steps:[{during:async({ledger})=>{
    for(const name of await fs.readdir(ledger))
      if(name==='0'.repeat(8)+'.json')await fs.rename(path.join(ledger,name),path.join(ledger,randomUUID()+'.json'));
  }}]});
  await fs.mkdir(path.join(renamed.root,pending));
  await fs.writeFile(path.join(renamed.ledger,'0'.repeat(8)+'.json'),record(pending));
  const changed=await renamed.start();
  assert.deepEqual([changed.refusal,changed.storage.records_after,changed.storage.equal],
    ['SMALL_RUN_START_LEFTOVER',1,false]);
  const hanging=await world(t);
  const late=await hanging.start({seams:{rowCounts:()=>new Promise(()=>{})},limits:{endCheckMs:100}});
  assert.equal(late.refusal,'SMALL_RUN_START_LEFTOVER');
});

test('a refusal before the first process names its check in one fixed word',async t=>{
  const owner=await world(t);
  const modules=async()=>({validateIoControls:value=>value,
    assertQuantStorageOwner:async()=>{throw new Error(MARKER);}});
  const foreign=await owner.start({seams:{modules}});
  assert.deepEqual([foreign.refusal,foreign.why,foreign.tries.length],
    ['SMALL_RUN_START_ENVIRONMENT','STORAGE_OWNER',0]);
  const cases=[['PLATFORM',{platform:'win32'}],['PYTHON_PATH',{env:{}}],
    ['IO_CONTROLS',{env:{QUANT_RESEARCH_PYTHON:process.execPath}}],
    ['UNIT_LIST',{run:async()=>({code:1,stdout:''})}]];
  for(const [why,seams] of cases){
    const w=await world(t);
    assert.equal((await w.start({seams})).why,why);
  }
  const unclean=await world(t);
  await fs.mkdir(path.join(unclean.root,'.storage-lock'));
  assert.equal((await unclean.start()).why,'STORAGE_CONTENT');
  const broken=await world(t);
  const thrown=await broken.start({seams:{modules:async()=>{throw new TypeError(MARKER);}}});
  assert.deepEqual([thrown.refusal,thrown.why,thrown.exit],['SMALL_RUN_FAILED','ENVIRONMENT_TypeError_none',3]);
  assert.ok(!JSON.stringify(thrown).includes(MARKER));
});

test('the program hears of the first process before it starts',async t=>{
  const good=await world(t);
  const seen=[];
  await good.start({began:()=>seen.push(good.calls.length)});
  assert.deepEqual(seen,[0]);
  const refusedEarly=await world(t);
  await refusedEarly.start({seams:{platform:'win32'},began:()=>seen.push('early')});
  assert.deepEqual(seen,[0]);
});

/** Runs one program text as the sender does and returns its output. */
function program(text,argument,env={}){
  const clean={...process.env,...env};
  for(const name of ['NODE_TEST_CONTEXT','NODE_OPTIONS','NODE_ENV','PINE_BRIDGE_ENV','DATABASE_URL'])delete clean[name];
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--input-type=module','-',argument],
      {env:clean,stdio:['pipe','pipe','pipe'],timeout:60000});
    let stdout='',stderr='';
    child.stdout.on('data',data=>{stdout+=data;});
    child.stderr.on('data',data=>{stderr+=data;});
    child.on('error',reject);
    child.on('close',code=>resolve({code,stdout,stderr}));
    child.stdin.end(text);
  });
}

const OUTPUT_KEYS=['counts_equal','elapsed_ms','ok','outcome','plan','refusal','storage','tries','units','version'];

test('the program prints one line and refuses a wrong input or environment',async()=>{
  const plan={mode:'PLAN',request_key:'small-run-key-1',contract_hash:null,engine_hash:'b'.repeat(64),
    template:{start_time:1,end_time:2,warmup_bars:3,budget:4,seed:5,source_hash:'a'.repeat(64),
      input_lock_hash:'a'.repeat(64),contract_hash:null},
    request:{start_time:1,end_time:2,warmup_bars:3,budget:4,seed:5,deadline_seconds:900}};
  const cases=[['not JSON','SMALL_RUN_INPUT_INVALID'],
    [JSON.stringify({mode:'READ',request_key:'small-run-key-1',contract_hash:'a'.repeat(64)}),'SMALL_RUN_INPUT_INVALID'],
    [JSON.stringify(plan),'SMALL_RUN_ENVIRONMENT']];
  for(const [argument,refusal] of cases){
    const result=await program(SMALL_RUN_START_PROGRAM,argument);
    assert.equal(result.stderr,'');
    assert.equal(result.code,2);
    assert.equal(result.stdout.split('\n').length,2);
    const output=JSON.parse(result.stdout);
    assert.deepEqual(Object.keys(output),OUTPUT_KEYS);
    assert.deepEqual([output.version,output.ok,output.outcome,output.refusal,output.tries],
      ['small-run-start-v1',false,'REFUSED',refusal,[]]);
  }
});

test('the program takes kept out of the input and refuses a wrong form of it',async()=>{
  const plan={mode:'PLAN',request_key:'small-run-key-1',contract_hash:null,engine_hash:'b'.repeat(64),
    template:{start_time:1,end_time:2,warmup_bars:3,budget:4,seed:5,source_hash:'a'.repeat(64),
      input_lock_hash:'a'.repeat(64),contract_hash:null},
    request:{start_time:1,end_time:2,warmup_bars:3,budget:4,seed:5,deadline_seconds:900}};
  const good={locks:2,temps:0,records:1,pendingBytes:65536};
  // The environment is checked after the input, so this refusal says that the input passed.
  const cases=[[good,'SMALL_RUN_ENVIRONMENT'],[null,'SMALL_RUN_INPUT_INVALID'],[{},'SMALL_RUN_INPUT_INVALID'],
    [{...good,locks:3},'SMALL_RUN_INPUT_INVALID'],[{...good,temps:1},'SMALL_RUN_INPUT_INVALID']];
  for(const [kept,refusal] of cases){
    const result=await program(SMALL_RUN_START_PROGRAM,JSON.stringify({...plan,kept}));
    const output=JSON.parse(result.stdout);
    assert.deepEqual([result.code,result.stderr,output.refusal,Object.keys(output)],[2,'',refusal,OUTPUT_KEYS]);
  }
});

/** The program with stand-ins for the release and for the start test. body is the text of startSmallRun. */
function stubbed(body,{programMs=240000,testHash=null}={}){
  const library=buildSmallRunStartProgram({testSourceHash:testHash}).slice(0,-SMALL_RUN_START_MAIN.length)
    .replace('programMs:240000,','programMs:'+programMs+',');
  return library+[
    'openSmallRun=async()=>({close:async()=>{}});',
    "planSmallRun=async(input,deps,state)=>{Object.assign(state.report,{ok:true,outcome:'PLANNED'});",
    ' return {report:state.report,held:{}};};',
    'startSmallRun=async(held,deps,signal,options)=>{'+body+'};',
    SMALL_RUN_START_MAIN].join('\n');
}
const DONE="{ok:true,outcome:'STARTED',refusal:null,why:null,exit:0,tries:[],storage:{},units:{},counts_equal:true}";
const PLAN_INPUT=JSON.stringify({mode:'PLAN',request_key:'small-run-key-1',contract_hash:null,engine_hash:'b'.repeat(64),
  template:{start_time:1,end_time:2,warmup_bars:3,budget:4,seed:5,source_hash:'a'.repeat(64),
    input_lock_hash:'a'.repeat(64),contract_hash:null},
  request:{start_time:1,end_time:2,warmup_bars:3,budget:4,seed:5,deadline_seconds:900}});
// A start test that ends only when it is told to stop, as the real one does.
const WAIT='options.began();await new Promise(resolve=>{const keep=setInterval(()=>{},1000);'+
  "signal.addEventListener('abort',()=>{clearInterval(keep);resolve();},{once:true});EVENT});"+
  "return {ok:false,outcome:'UNKNOWN',refusal:signal.reason,why:null,exit:3,tries:[],storage:{},units:{},"+
  'counts_equal:true};';

test('a signal, the time limit and a crash end the program with one line and exit 3',async()=>{
  const cases=[
    ['time limit',stubbed(WAIT.replace('EVENT',''),{programMs:200}),'SMALL_RUN_TIME_LIMIT'],
    ['signal',stubbed(WAIT.replace('EVENT',"setTimeout(()=>process.emit('SIGTERM'),20);")),
      'SMALL_RUN_START_INTERRUPTED'],
    ['uncaught error',stubbed(WAIT.replace('EVENT',"setTimeout(()=>{throw new Error('x');},20);")),
      'SMALL_RUN_START_INTERRUPTED'],
    ['unhandled rejection',stubbed(WAIT.replace('EVENT',"void Promise.reject(new Error('x'));")),
      'SMALL_RUN_START_INTERRUPTED'],
    ['signal before the first process',stubbed("process.emit('SIGINT');return "+DONE+';'),
      'SMALL_RUN_START_INTERRUPTED'],
    ['lost lock',stubbed('options.began();process.exit(1);'),'SMALL_RUN_START_INTERRUPTED']
  ];
  for(const [name,text,refusal] of cases){
    const result=await program(text,PLAN_INPUT);
    assert.equal(result.stdout.split('\n').length,2,name);
    const output=JSON.parse(result.stdout);
    assert.deepEqual([result.code,output.outcome,output.refusal,result.stderr],[3,'UNKNOWN',refusal,''],name);
    assert.deepEqual(Object.keys(output),OUTPUT_KEYS,name);
  }
});

test('PLAN gets the input without kept, and the start test gets kept or null',async()=>{
  const body="return {ok:true,outcome:'STARTED',refusal:null,why:null,exit:0,tries:[options.kept],storage:{},"+
    'units:{},counts_equal:true};';
  const text=stubbed(body).replace(SMALL_RUN_START_MAIN,[
    'planSmallRun=async(input,deps,state)=>{',
    " Object.assign(state.report,{ok:true,outcome:'PLANNED',input_keys:Object.keys(input)});",
    ' return {report:state.report,held:{}};};',
    SMALL_RUN_START_MAIN].join('\n'));
  const kept={locks:1,temps:1,records:2,pendingBytes:100};
  const keys=Object.keys(JSON.parse(PLAN_INPUT));
  for(const [argument,expected] of [[PLAN_INPUT,null],[JSON.stringify({...JSON.parse(PLAN_INPUT),kept}),kept]]){
    const result=await program(text,argument);
    const output=JSON.parse(result.stdout);
    assert.deepEqual([result.code,output.tries,output.plan.input_keys],[0,[expected],keys]);
  }
});

test('a PLAN that ends unknown gives exit 3 and starts no test',async()=>{
  const text=stubbed("throw new Error('started');").replace(SMALL_RUN_START_MAIN,[
    'planSmallRun=async(input,deps,state)=>{state.exit=3;',
    " Object.assign(state.report,{ok:false,outcome:'UNKNOWN',refusal:'SMALL_RUN_ROLLBACK_MISSING'});",
    ' return {report:state.report,held:null};};',
    SMALL_RUN_START_MAIN].join('\n'));
  const result=await program(text,PLAN_INPUT);
  assert.deepEqual([result.code,result.stderr,result.stdout.split('\n').length],[3,'',2]);
  const output=JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(output),OUTPUT_KEYS);
  assert.deepEqual([output.ok,output.outcome,output.refusal,output.tries],
    [false,'UNKNOWN','SMALL_RUN_ROLLBACK_MISSING',[]]);
});

test('only a test build writes the word of the refusing check, and never into the line',async()=>{
  const body="return {ok:false,outcome:'REFUSED',refusal:'SMALL_RUN_START_NOT_CLEAN',why:'UNIT_LIST',exit:2,"+
    'tries:[],storage:{},units:{},counts_equal:true};';
  const server=await program(stubbed(body),PLAN_INPUT);
  assert.deepEqual([server.code,server.stderr],[2,'']);
  const build=await program(stubbed(body,{testHash:'e'.repeat(64)}),PLAN_INPUT);
  assert.deepEqual([build.code,build.stderr],[2,'Error: small-run-start UNIT_LIST\n']);
  for(const result of [server,build])assert.deepEqual(Object.keys(JSON.parse(result.stdout)),OUTPUT_KEYS);
});

test('the program text is complete, plain and syntactically valid',async()=>{
  assert.equal(SMALL_RUN_START_PROGRAM,SMALL_RUN_LIBRARY+SMALL_RUN_START_LIBRARY+SMALL_RUN_START_MAIN);
  for(const piece of ['`','${','__','TODO','\r'])assert.ok(!SMALL_RUN_START_LIBRARY.includes(piece),piece);
  const statics=[...SMALL_RUN_START_PROGRAM.matchAll(/^\s*import\s[^(]*?from\s+'([^']+)'/gm)].map(match=>match[1]);
  assert.deepEqual(statics,['node:fs','node:path','node:child_process','node:crypto']);
  const dynamic=[...SMALL_RUN_START_PROGRAM.matchAll(/import\(([^)]*)\)/g)].map(match=>match[1]);
  assert.ok(dynamic.length>=13);
  for(const specifier of dynamic)assert.match(specifier,/^'\.\/src\/[a-z0-9/.-]+\.js'$/);
  const checked=await new Promise(resolve=>{
    const child=spawn(process.execPath,['--input-type=module','--check','-'],{stdio:['pipe','ignore','pipe']});
    let stderr='';
    child.stderr.on('data',data=>{stderr+=data;});
    child.on('close',code=>resolve({code,stderr}));
    child.stdin.end(SMALL_RUN_START_PROGRAM);
  });
  assert.deepEqual(checked,{code:0,stderr:''});
});

test('only the test build holds another accepted script hash',()=>{
  assert.equal(buildSmallRunStartProgram(),SMALL_RUN_START_PROGRAM);
  const built=buildSmallRunStartProgram({testSourceHash:'e'.repeat(64)});
  assert.equal(built,SMALL_RUN_START_PROGRAM.replace('const ACCEPTED_SOURCE_HASH=null;',
    "const ACCEPTED_SOURCE_HASH='"+'e'.repeat(64)+"';"));
  assert.notEqual(built,SMALL_RUN_START_PROGRAM);
  assert.throws(()=>buildSmallRunStartProgram({testSourceHash:'x'}),/Invalid test script hash/);
});

const VALUES={release:'/srv/release',interpreter:'/usr/bin/python3.12',packages:'/srv/packages'};

test('the start file accepts one call of one release and takes no value from outside',()=>{
  const {text,sha256}=buildStartFile(VALUES);
  assert.equal(text,['#!/bin/sh',
    "[ \"$#\" -eq 2 ] && [ \"$1\" = '-m' ] && [ \"$2\" = 'robot_quant.research_chunk' ] || exit 64",
    "[ \"${PYTHONPATH:-}\" = '/srv/release/quant_lab/src:/srv/release' ] || exit 64",
    'unset PYTHONHOME PYTHONSTARTUP PYTHONPYCACHEPREFIX PYTHONOPTIMIZE PYTHONINSPECT PYTHONWARNINGS',
    "export PYTHONPATH='/srv/release/quant_lab/src:/srv/release:/srv/packages'",
    'export PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1',
    "exec '/usr/bin/python3.12' -m robot_quant.research_chunk",''].join('\n'));
  assert.equal(sha256,createHash('sha256').update(text).digest('hex'));
  assert.equal(START_FILE_MODE,0o500);
  const cached=buildStartFile({...VALUES,cachePrefix:'/srv/cache'}).text.split('\n');
  assert.equal(cached[6],"export PYTHONPYCACHEPREFIX='/srv/cache'");
  assert.equal(cached.length,text.split('\n').length+1);
});

test('the start file refuses a value that is not a plain absolute path',()=>{
  const bad=['relative/path','/','/a b',"/a'b",'/a$b','/a/../b','/a/b/','/a//b','/a/./b','C:\\release','/a\nb',null,7];
  for(const name of ['release','interpreter','packages','cachePrefix'])for(const value of bad){
    if(name==='cachePrefix'&&value===null)continue;
    assert.throws(()=>buildStartFile({...VALUES,[name]:value}),{code:'SMALL_RUN_START_FILE_INVALID'},name+' '+value);
  }
  assert.throws(()=>buildStartFile(),{code:'SMALL_RUN_START_FILE_INVALID'});
});
