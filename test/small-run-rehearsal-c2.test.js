// Stage C2 of the Linux rehearsal: the lines and rules of the disturbances, and the flow of each case against a
// world that only answers. No release folder, no database, no systemd: the proof of the cases is the Linux run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {CODES,KEYS,leftCounts,leftSum,valuePattern} from '../tools/small-run/rehearsal/lines.mjs';
import {CASES_C2,REFUSALS,STEPS_C2,caseLine,coldCaseValue,endValue,judgeColdCase,judgeEnd,judgeKeptCase,judgePause,
  judgePauseLate,judgeRefusal,keptCaseValue,pauseLateValue,pauseValue,refusalValue} from
  '../tools/small-run/rehearsal/lines-c2.mjs';
import {PLAN_C2,SHIM_TEXT,coldCase,diskCase,keptCase,lateCase,lateStartText,lined,pauseCase,pauseLateCase,runPlan,
  startUnitsSeen,unprovenCase} from '../tools/small-run/rehearsal/stage-c2.mjs';
import {storageView} from '../tools/small-run/rehearsal/world.mjs';

const caps=Object.fromEntries(KEYS.C2);
const fits=(key,value)=>{
  assert.match(value,valuePattern(caps[key]),key+' '+value.length+' '+value);
};
const longest=CODES.reduce((a,b)=>a.length>=b.length?a:b);

const goodRefusal=name=>({word:'OK',...REFUSALS[name],fault:null,units:0,other:0,countsEqual:true});
const goodKept=()=>({word:'OK',lock:'NOT_NEEDED',exit:0,start:'OK',verdict:'NONE',hashEqual:true,tries:3,
  job:'NO_VALID_CANDIDATE',found:'SUCCEEDED',attempts:1,steps:21,dirs:1,atr:1,other:0,kept:true,left:0,ms:85364});
const goodPause=()=>({word:'OK',job:'NO_VALID_CANDIDATE',phase:'COMPLETE',found:'SUCCEEDED',jobAttempts:2,attempts:2,
  evaluations:21,steps:21,chunks:22,rowBlocks:105,watched:106,unitMax:1,unitRows:0,auditQueued:1,auditPrepared:1,
  auditFinished:1,bad:1,pauseMs:6000,jobMs:92000,used:85000,rest:7000,units:0,left:0});
const goodLate=()=>({word:'OK',seen:'PAUSED',heldMs:15000,job:'RUNNING',attempts:1,asked:12,cancelExit:0,
  cancelOutcome:'CANCELLED',afterJob:'CANCELLED',afterFound:'CANCELLED',stop:null,unitRows:1,units:0,left:0,ms:900});
const goodCold=()=>({word:'OK',end:'FIRST',code:'NONE',prepMs:9000,firstMs:26000,secondMs:700,
  afterJob:'CANCELLED',afterFound:'CANCELLED',units:0,left:0});
const goodEnd=()=>({units:0,worker:'inactive',left:0,databases:0,source:true});

test('each line of C2 has its wanted form, and NA for every value that was not reached',()=>{
  assert.equal(refusalValue(goodRefusal('DISK')),'OK,EXIT:2,CODE:SMALL_RUN_START_STORAGE,'+
    'TRIES:1/QUANT_IO_STORAGE_DEVICE_MISMATCH,SEEN:0,UNITS:0,READY:0,PENDFILES:0,OTHER:0,COUNTS:EQ,CAUSE:DEVICE');
  assert.equal(refusalValue(goodRefusal('UNPROVEN')),'OK,EXIT:3,CODE:SMALL_RUN_START_STOP_UNPROVEN,'+
    'TRIES:1/QUANT_PROCESS_STOP_UNCONFIRMED,SEEN:1,UNITS:0,READY:1,PENDFILES:1,OTHER:0,COUNTS:EQ');
  assert.equal(refusalValue({word:'WRONG'}),
    'WRONG,EXIT:NA,CODE:NA,TRIES:NA/NA,SEEN:NA,UNITS:NA,READY:NA,PENDFILES:NA,OTHER:NA,COUNTS:NA');
  assert.equal(keptCaseValue(goodKept()),'OK,LOCK:NOT_NEEDED,START:0/OK,HASH:EQ,TRIES:3,JOB:NO_VALID_CANDIDATE,'+
    'FOUND:SUCCEEDED,ATT:1,STEPS:21,DIRS:1,ATR:1,OTHER:0,KEPT:EQ,LEFT:0,MS:85364');
  assert.equal(keptCaseValue({word:'WRONG'}),'WRONG,LOCK:NA,START:NA/NA,HASH:NA,TRIES:NA,JOB:NA,FOUND:NA,ATT:NA,'+
    'STEPS:NA,DIRS:NA,ATR:NA,OTHER:NA,KEPT:NA,LEFT:NA,MS:NA');
  assert.equal(pauseValue(goodPause()),'OK,JOB:NO_VALID_CANDIDATE,PHASE:COMPLETE,FOUND:SUCCEEDED,ATT:2/2,EVAL:21,'+
    'STEPS:21,CHUNKS:22,ROWBLOCKS:105,WATCHED:106,UMAX:1,UNITROWS:0,AUDIT:1/1/1,BAD:1,PAUSEMS:6000,JOBMS:92000,'+
    'USED:85000,REST:7000,UNITS:0,LEFT:0');
  assert.match(pauseValue({word:'MISSED'}),/^MISSED,JOB:NA,.*AUDIT:NA\/NA\/NA,BAD:NA,.*REST:NA,UNITS:NA,LEFT:NA$/);
  assert.equal(pauseLateValue(goodLate()),'OK,SEEN:PAUSED,HELDMS:15000,JOB:RUNNING,ATT:1,ASKED:12,'+
    'CANCEL:0/CANCELLED,AFTER:CANCELLED/CANCELLED,STOP:NONE,UNITROWS:1,UNITS:0,LEFT:0,MS:900');
  assert.equal(pauseLateValue({word:'WRONG'}),'WRONG,SEEN:NA,HELDMS:NA,JOB:NA,ATT:NA,ASKED:NA,CANCEL:NA/NA,'+
    'AFTER:NA/NA,STOP:NA,UNITROWS:NA,UNITS:NA,LEFT:NA,MS:NA');
  assert.equal(coldCaseValue(goodCold()),'OK,END:FIRST,CODE:NONE,PREPMS:9000,FIRST:26000,SECOND:700,'+
    'AFTER:CANCELLED/CANCELLED,UNITS:0,LEFT:0');
  assert.equal(coldCaseValue({word:'WRONG'}),
    'WRONG,END:NA,CODE:NA,PREPMS:NA,FIRST:NA,SECOND:NA,AFTER:NA/NA,UNITS:NA,LEFT:NA');
  assert.match(coldCaseValue({...goodCold(),end:'PAUSED',code:'HEALTH_UNAVAILABLE'}),
    /^OK,END:PAUSED,CODE:HEALTH_UNAVAILABLE,/);
  assert.equal(endValue(goodEnd()),'UNITS:0,WORKER:inactive,LEFT:0,DATABASES:0,SOURCE:EQ');
  assert.equal(endValue({}),'UNITS:NA,WORKER:NA,LEFT:NA,DATABASES:NA,SOURCE:NA');
});

test('the longest values of every line stay inside its limit',()=>{
  const big=999999999;
  const numbers=(names,value=big)=>Object.fromEntries(names.map(name=>[name,value]));
  const refusal={word:'WRONG',refusal:longest,tryCode:longest,countsEqual:false,
    ...numbers(['exit','tries','seen','units','ready','pendFiles','other'],999)};
  // Only the line of DISK holds a cause. It stays inside its limit also with the longest codes.
  fits('RH_C2_DISK',refusalValue({...refusal,cause:'storage_identity_invalid'}));
  for(const name of ['DISK','LATE','UNPROVEN'])fits('RH_C2_'+name,refusalValue(refusal));
  fits('RH_C2_KEPT',keptCaseValue({word:'MISSED',lock:'NOT_ELIGIBLE_OWNER',start:'BLOCK',hashEqual:false,
    job:'NO_VALID_CANDIDATE',found:'CANCELLED',kept:false,
    ...numbers(['exit','tries','attempts','steps','dirs','atr','other','left'],999),ms:big}));
  fits('RH_C2_PAUSE',pauseValue({word:'MISSED',job:'NO_VALID_CANDIDATE',phase:'SENSITIVITY',found:'CANCELLED',
    ...numbers(['jobAttempts','attempts','evaluations','steps','chunks','rowBlocks','watched','unitMax','unitRows',
      'auditQueued','auditPrepared','auditFinished','bad','units','left'],999),
    ...numbers(['pauseMs','jobMs','used','rest'],9999999)}));
  fits('RH_C2_PAUSE_LATE',pauseLateValue({word:'MISSED',seen:'CANCELLED',job:'NO_VALID_CANDIDATE',
    cancelOutcome:'ALREADY_FINAL',afterJob:'NO_VALID_CANDIDATE',afterFound:'CANCELLED',stop:'HEALTH_UNAVAILABLE',
    ...numbers(['attempts','asked','cancelExit','unitRows','units','left'],999),...numbers(['heldMs','ms'])}));
  fits('RH_C2_COLD',coldCaseValue({word:'MISSED',end:'PAUSED',code:longest,
    ...numbers(['prepMs','firstMs','secondMs']),afterJob:'NO_VALID_CANDIDATE',afterFound:'CANCELLED',
    units:999,left:999}));
  fits('RH_C2_CLEAN',endValue({units:999,worker:'deactivating',left:999,databases:999,source:false}));
});

test('a WRONG line ends with its reason, and the reason is left out where it would break the line',()=>{
  assert.equal(caseLine('RH_C2_COLD','WRONG,END:NA','JOB_TIMEOUT'),'WRONG,END:NA,WHY:JOB_TIMEOUT');
  assert.equal(caseLine('RH_C2_COLD','WRONG,END:NA','nothing listed'),'WRONG,END:NA,WHY:OTHER');
  assert.equal(caseLine('RH_C2_COLD','OK,END:FIRST',undefined),'OK,END:FIRST');
  const full='x'.repeat(caps.RH_C2_COLD);
  assert.equal(caseLine('RH_C2_COLD',full,'JOB_TIMEOUT'),full);
  for(const [name] of KEYS.C2)fits(name,caseLine(name,'WRONG',longest));
});

/** Each row: one changed value and the code that the judge gives for it. */
function each(judge,good,rows){
  assert.equal(judge(good()),'NONE');
  for(const [change,expected] of rows){
    const verdict=judge({...good(),...change});
    assert.equal(verdict,expected,JSON.stringify(change));
    assert.ok(CODES.includes(verdict),verdict);
  }
}

test('a refusal of the start test is OK only with every wanted value',()=>{
  for(const name of ['DISK','LATE','UNPROVEN']){
    const wanted=REFUSALS[name],judge=v=>judgeRefusal(v,wanted);
    each(judge,()=>goodRefusal(name),[
      [{fault:'PROGRAM_TIMEOUT'},'PROGRAM_TIMEOUT'],[{fault:'NO_OUTPUT'},'NO_OUTPUT'],
      [{refusal:null},'ENDED_OTHERWISE'],[{refusal:'SMALL_RUN_START_READY_SLOW'},'SMALL_RUN_START_READY_SLOW'],
      [{exit:0},'EXIT_MISMATCH'],[{tries:wanted.tries+1},'ENDED_OTHERWISE'],[{tryCode:null},'ENDED_OTHERWISE'],
      [{seen:wanted.seen+1},'ENDED_OTHERWISE'],[{units:1},'UNITS_LEFT'],[{ready:wanted.ready+1},'LEFTOVER_WRONG'],
      [{pendFiles:wanted.pendFiles+1},'LEFTOVER_WRONG'],[{other:1},'LEFTOVER_WRONG'],
      [{countsEqual:false},'COUNTS_DIFFER'],[{countsEqual:undefined},'COUNTS_DIFFER'],
      // The same code with another cause is not the refusal for another device.
      ...(wanted.cause?[[{cause:'filesystem_resolve'},'ENDED_OTHERWISE'],[{cause:null},'ENDED_OTHERWISE']]:[])]);
  }
});

test('the rules of KEPT, PAUSE, PAUSE_LATE, COLD and the end check',()=>{
  each(judgeKeptCase,goodKept,[
    [{lock:'ADOPTED'},'WORKER_LOCK_WRONG'],[{verdict:'SMALL_RUN_START_NOT_CLEAN'},'SMALL_RUN_START_NOT_CLEAN'],
    [{verdict:undefined},'BAD_OUTPUT'],[{hashEqual:false},'HASH_DIFFERS'],[{tries:2},'BAD_OUTPUT'],
    [{job:'FAILED'},'JOB_NOT_PASSED'],[{found:'CANCELLED'},'JOB_NOT_PASSED'],[{attempts:2},'JOB_NOT_PASSED'],
    [{steps:20},'ROWS_WRONG'],[{dirs:0},'STORE_WRONG'],[{atr:2},'STORE_WRONG'],[{other:1},'STORE_WRONG'],
    [{kept:false},'STORE_CHANGED'],[{left:1},'LEFTOVER_WRONG']]);
  each(judgePause,goodPause,[
    [{unitMax:2},'UNITS_TWO'],[{job:'FAILED'},'JOB_NOT_PASSED'],[{phase:'CANDIDATE'},'JOB_NOT_PASSED'],
    [{found:'PAUSED'},'JOB_NOT_PASSED'],[{jobAttempts:1},'ENDED_OTHERWISE'],[{attempts:1},'ENDED_OTHERWISE'],
    [{bad:2},'ENDED_OTHERWISE'],[{evaluations:22},'ROWS_WRONG'],[{steps:20},'ROWS_WRONG'],[{chunks:21},'ROWS_WRONG'],
    [{rowBlocks:104},'ROWS_WRONG'],[{unitRows:1},'ROWS_WRONG'],[{auditQueued:0},'ROWS_WRONG'],
    [{auditPrepared:2},'ROWS_WRONG'],[{auditFinished:0},'ROWS_WRONG'],[{watched:107},'ROWS_WRONG'],
    [{watched:0},'MEASUREMENT_MISSING'],[{unitMax:0},'MEASUREMENT_MISSING'],[{pauseMs:undefined},'MEASUREMENT_MISSING'],
    [{used:null},'MEASUREMENT_MISSING'],
    // What a release after a pause left behind.
    [{units:1},'UNITS_LEFT'],[{units:undefined},'UNITS_LEFT'],[{left:1},'LEFTOVER_WRONG'],
    [{left:undefined},'LEFTOVER_WRONG']]);
  assert.equal(judgePause({...goodPause(),watched:105}),'NONE');
  each(judgePauseLate,goodLate,[
    [{seen:'RUNNING'},'PAUSE_NOT_SEEN'],[{heldMs:14999},'ROWS_CHANGED'],[{heldMs:undefined},'ROWS_CHANGED'],
    [{job:'FAILED'},'ENDED_OTHERWISE'],[{attempts:2},'ENDED_OTHERWISE'],[{asked:0},'MEASUREMENT_MISSING'],
    [{cancelExit:2},'CANCEL_WRONG'],[{cancelOutcome:'ALREADY_FINAL'},'CANCEL_WRONG'],
    [{afterJob:'RUNNING'},'CANCEL_WRONG'],
    [{afterFound:'PAUSED'},'CANCEL_WRONG'],[{stop:'CANCELLED'},'CANCEL_WRONG'],[{unitRows:2},'ROWS_WRONG'],
    [{units:1},'UNITS_LEFT'],[{left:1},'LEFTOVER_WRONG']]);
  assert.equal(judgePauseLate({...goodLate(),unitRows:0}),'NONE');
  each(judgeColdCase,goodCold,[
    [{end:undefined},'ENDED_OTHERWISE'],[{afterJob:'RUNNING'},'ENDED_OTHERWISE'],
    [{afterFound:'STOPPING'},'ENDED_OTHERWISE'],[{units:1},'UNITS_LEFT'],[{left:1},'LEFTOVER_WRONG'],
    // A job that failed by itself after its first block, or after a pause.
    [{afterJob:'FAILED'},'ENDED_OTHERWISE'],[{end:'PAUSED',afterJob:'FAILED'},'ENDED_OTHERWISE']]);
  assert.equal(judgeColdCase({...goodCold(),end:'FAILED',afterJob:'FAILED',firstMs:undefined}),'NONE');
  assert.equal(judgeColdCase({...goodCold(),end:'PAUSED'}),'NONE');
  each(judgeEnd,goodEnd,[
    [{units:1},'UNITS_LEFT'],[{worker:'active'},'WORKER_STILL_ACTIVE'],[{worker:undefined},'WORKER_STILL_ACTIVE'],
    [{left:undefined},'LEFTOVER_WRONG'],[{databases:1},'CLEANUP_FAILED'],[{source:false},'SOURCE_DIRTY']]);
});

test('every step and every code of stage C2 is listed, and the plan runs the seven cases in their order',()=>{
  const read=name=>fs.readFileSync(new URL('../tools/small-run/rehearsal/'+name,import.meta.url),'utf8');
  const driver=read('stage-c2.mjs'),lines=read('lines-c2.mjs');
  const codes=[...driver.matchAll(/(?:fault|failure|must)\('([A-Z0-9_]+)'/g),...driver.matchAll(/code:'([A-Z0-9_]+)'/g),
    ...lines.matchAll(/(?:return|\?|:) ?'([A-Z0-9]+_[A-Z0-9_]+)'(?=[;:\n])/g)].map(match=>match[1]);
  assert.ok(codes.length>30);
  for(const name of codes)assert.ok(CODES.includes(name),name);
  for(const [,name] of driver.matchAll(/begin\('([A-Z_]+)'\)/g))assert.ok(STEPS_C2.includes(name),name);
  assert.deepEqual(PLAN_C2.map(entry=>entry.name),[...CASES_C2]);
  assert.deepEqual(STEPS_C2.slice(3,10),[...CASES_C2]);
  // The line file has its own order of the same keys (lines.mjs).
  assert.deepEqual(KEYS.C2.slice(1,8).map(([key])=>key).sort(),CASES_C2.map(name=>'RH_C2_'+name).sort());
  assert.deepEqual(PLAN_C2.filter(entry=>entry.close).map(entry=>entry.name),['UNPROVEN','KEPT']);
});

test('the start file of LATE and the systemctl of UNPROVEN change one thing each',()=>{
  assert.equal(lateStartText('/r/start/python-S'),
    '#!/bin/sh\n/usr/bin/sleep 4\nexec \'/r/start/python-S\' "$@"\n');
  assert.equal(SHIM_TEXT,'#!/bin/sh\ncase "$*" in *LoadState,ActiveState,SubState,ControlGroup*) exit 1;; esac\n'+
    'exec /usr/bin/systemctl "$@"\n');
  const units=[{name:'robot-quant-starttest-a.service',from:10},{name:'robot-quant-starttest-b.service',from:30},
    {name:'robot-quant-run-c.service',from:30}];
  assert.deepEqual(startUnitsSeen(units,20),[units[1]]);
});

/** A folder of the test that may hold read-only files. */
function temporary(t){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'small-run-c2-'));
  t.after(()=>{
    for(const name of fs.readdirSync(folder,{recursive:true}))fs.chmodSync(path.join(folder,name),0o700);
    fs.rmSync(folder,{recursive:true,force:true});
  });
  return folder;
}

/** A world that only answers, with a real storage folder. extra replaces parts of it. */
function fakeWorld(t,extra={}){
  const dir=temporary(t),storageRoot=path.join(dir,'storage');
  fs.mkdirSync(path.join(storageRoot,'.storage-reservations'),{recursive:true});
  const log=[];
  const world={dir,storageRoot,log,startFile:'/r/start/python-S',device:{device:'8:0'},workerUp:false,
    before:storageView(storageRoot),
    plan:async()=>({planHash:'a'.repeat(64),ms:1}),
    watch:{list:[],tick:async()=>{},reset(){},units(){return this.list;},peak:()=>1},
    health:{count:0,badCount:0,set(ok){log.push('health '+ok);},failNext(){this.badCount++;},
      bad(){return this.badCount;},
      asked(){return this.count;}},
    settledUnits:async()=>[],
    left(){return leftCounts(this.before,storageView(storageRoot));},
    showWorker:async()=>({ActiveState:'active'}),
    async startWorker(){this.workerUp=true;log.push('start worker');return {pid:1,ms:1,lock:'NOT_NEEDED'};},
    async stopWorker(){this.workerUp=false;log.push('stop worker');return {state:'inactive'};},
    send(mode){
      log.push('send '+mode);
      const report=mode==='SUBMIT'?{outcome:'SUBMITTED',contract_hash:'a'.repeat(64),
        run_id:'11111111-2222-3333-4444-555555555555'}:{outcome:'CANCELLED'};
      return {done:Promise.resolve({exit:0,timedOut:false,stderr:'',report})};
    },
    ...extra};
  return world;
}

function fakeContext(extra={}){
  const calls=[];
  let time=1000;
  return {calls,env:{PATH:'/usr/bin'},clock:()=>time,sleep:async ms=>{time+=ms;},cgroupRoot:'/none',
    otherDisk:()=>({device:'7:0',devicePath:'/dev/loop0'}),processes:async()=>[],
    tools:{must:async(code,file,args)=>{calls.push([file,...args].join(' '));}},...extra};
}

const startReport=(wanted,cause=wanted.cause??null)=>({exit:wanted.exit,timedOut:false,stderr:'',report:{
  refusal:wanted.refusal,counts_equal:true,
  tries:Array.from({length:wanted.tries},()=>({code:wanted.tryCode,cause}))}});
const unit=(name,from,to=null)=>({name,from,to});

/** Runs one case body as runPlan does and gives the result and its line. */
async function once(ctx,world,name,body){
  const entry=PLAN_C2.find(item=>item.name===name),stage={values:{},update(){}},key='RH_C2_'+name;
  const result=await lined({stage,key,build:entry.build,judge:entry.judge,body:(each,v)=>body(ctx,each,v)})(world);
  return {result,line:stage.values[key]};
}

/** A case that throws: its code and the line that was still written. */
async function thrown(ctx,world,name,body,code){
  const entry=PLAN_C2.find(item=>item.name===name),stage={values:{},update(){}},key='RH_C2_'+name;
  const run=lined({stage,key,build:entry.build,judge:entry.judge,body:(each,v)=>body(ctx,each,v)});
  await assert.rejects(run(world),{code});
  fits(key,stage.values[key]);
  return stage.values[key];
}

test('DISK and LATE run one start test with one changed setting and read what it left',async t=>{
  const changed=[['DISK',diskCase,'QUANT_IO_CONTROLS_FILE'],['LATE',lateCase,'QUANT_RESEARCH_PYTHON']];
  for(const [name,body,overlay] of changed){
    const ctx=fakeContext(),wanted=REFUSALS[name];
    let given=null;
    const world=fakeWorld(t,{async startTest({env}){
      given=env;
      this.watch.list=Array.from({length:wanted.seen},(_,n)=>unit('robot-quant-starttest-'+n+'.service',ctx.clock()));
      return startReport(wanted);
    }});
    const {result,line}=await once(ctx,world,name,body);
    assert.deepEqual([result.word,result.code],['OK','NONE'],line);
    assert.match(line,/^OK,EXIT:2,CODE:SMALL_RUN_START_/);
    assert.deepEqual(Object.keys(given),[overlay]);
    assert.ok(given[overlay].startsWith(world.dir));
    assert.equal(ctx.calls.length,name==='LATE'?2:0);
  }
  // The code alone does not show that the other device number was refused.
  const unread=fakeWorld(t,{startTest:async()=>startReport(REFUSALS.DISK,'filesystem_resolve')});
  const wrong=await once(fakeContext(),unread,'DISK',diskCase);
  assert.deepEqual([wrong.result.word,wrong.result.code],['WRONG','ENDED_OTHERWISE'],wrong.line);
  assert.match(wrong.line,/,COUNTS:EQ,CAUSE:RESOLVE,WHY:ENDED_OTHERWISE$/);
  // The line is written also for a case that threw, with its reason.
  const none=fakeContext({otherDisk:()=>null});
  assert.match(await thrown(none,fakeWorld(t),'DISK',diskCase,'NO_SECOND_DISK'),
    /^WRONG,EXIT:NA,.*,COUNTS:NA,WHY:NO_SECOND_DISK$/);
});

test('UNPROVEN reports the two files that stayed and then removes them by name',async t=>{
  const ctx=fakeContext(),wanted=REFUSALS.UNPROVEN;
  const pending='.pending-11111111-2222-3333-4444-555555555555';
  const world=fakeWorld(t,{async startTest({env}){
    assert.ok(env.PATH.startsWith(path.join(this.dir,'shim')+':'));
    fs.writeFileSync(path.join(this.storageRoot,pending),'x');
    fs.writeFileSync(path.join(this.storageRoot,'.storage-reservations','11111111-2222-3333-4444-555555555555.json'),
      JSON.stringify({purpose:'quant-io-readiness-v1',pendingName:pending}));
    this.watch.list=[unit('robot-quant-starttest-a.service',ctx.clock())];
    return startReport(wanted);
  }});
  const {result,line}=await once(ctx,world,'UNPROVEN',unprovenCase);
  assert.deepEqual([result.word,result.code],['OK','NONE'],line);
  assert.match(line,/,READY:1,PENDFILES:1,OTHER:0,/);
  assert.equal(leftSum(world.left()),0);
});

const finalFacts=(extra={})=>({job_status:'NO_VALID_CANDIDATE',phase:'COMPLETE',foundation_status:'SUCCEEDED',
  job_attempts:1,attempts:1,evaluations:21,steps:21,chunks:22,chunks_with_unit:0,audit_queued:1,audit_prepared:1,
  audit_finished:1,created_at:1000,updated_at:86000,used_ms:80000,job_diagnostic:null,stop_reason:null,...extra});

/** The world of KEPT: the start test passes, and the job writes its data set folder and its ATR file. */
function keptWorld(t,extra={}){
  return fakeWorld(t,{
    async startTest({kept}){
      assert.deepEqual(kept,{locks:2,temps:0,records:1,pendingBytes:65536});
      return {exit:0,timedOut:false,stderr:'',report:{version:'small-run-start-v1',ok:true,outcome:'STARTED',
        refusal:null,plan:{contract_hash:'a'.repeat(64)},tries:[1,2,3].map(n=>({n,ok:true,ready_ms:1,row_ms:1,
          block_ms:1,cpu_ms:1,read_bytes:1,write_bytes:1,processes:1}))}};
    },
    async facts(){
      fs.mkdirSync(path.join(this.storageRoot,'b'.repeat(64)),{recursive:true});
      fs.writeFileSync(path.join(this.storageRoot,'atr14-'+'c'.repeat(64)+'.json'),'{}');
      return {facts:finalFacts(),lockWait:false};
    },...extra});
}

test('KEPT counts from the written leftovers, keeps their names and takes them away again',async t=>{
  const ctx=fakeContext(),world=keptWorld(t);
  const opened=world.before;
  const {result,line}=await once(ctx,world,'KEPT',keptCase);
  assert.deepEqual([result.word,result.code],['OK','NONE'],line);
  assert.match(line,/,DIRS:1,ATR:1,OTHER:0,KEPT:EQ,LEFT:0,MS:85000$/);
  assert.equal(world.before,opened);
  assert.equal(leftSum(world.left()),0);
  assert.deepEqual(world.log,['start worker','send SUBMIT','stop worker']);
});

test('KEPT counts after the worker stopped, and a wait that runs out keeps the end that was found',async t=>{
  // A file that appears while the worker stops is a leftover of the case.
  const late=keptWorld(t,{async stopWorker(){
    this.workerUp=false;
    fs.writeFileSync(path.join(this.storageRoot,'.pending-11111111-2222-3333-4444-555555555555'),'x');
    return {state:'inactive',units:0};
  }});
  const {result,line}=await once(fakeContext(),late,'KEPT',keptCase);
  assert.deepEqual([result.word,result.code],['WRONG','LEFTOVER_WRONG'],line);
  assert.match(line,/,LEFT:1,MS:85000,WHY:LEFTOVER_WRONG$/);
  const held=keptWorld(t,{async stopWorker(){this.workerUp=false;return {state:'inactive',units:1};}});
  assert.match(await thrown(fakeContext(),held,'KEPT',keptCase,'UNITS_LEFT'),/,LEFT:0,MS:85000,WHY:UNITS_LEFT$/);
  // No time of the driver is left, so the wait for the end of the job is cut to one second.
  const stuck=keptWorld(t,{facts:async()=>({lockWait:false,
    facts:finalFacts({job_status:'FAILED',foundation_status:'STOPPING',steps:0})})});
  const cut=await thrown(fakeContext({left:()=>0}),stuck,'KEPT',keptCase,'JOB_TIMEOUT');
  assert.match(cut,/,JOB:FAILED,FOUND:STOPPING,ATT:1,STEPS:0,DIRS:NA,.*,WHY:JOB_TIMEOUT$/);
});

test('PAUSE sees the pause and the second attempt and reads the rows of the whole job',async t=>{
  const ctx=fakeContext(),rows=[{job:'RUNNING',found:'RUNNING',steps:1},{job:'RUNNING',found:'PAUSED',steps:1}];
  const facts=[finalFacts({job_status:'RUNNING',foundation_status:'RUNNING',attempts:2,job_attempts:2}),
    finalFacts({attempts:2,job_attempts:2})];
  const chunks=[{step_id:'prepare:dataset',next_bar:0,unit_name:null},
    ...Array.from({length:21},(_,n)=>({step_id:'candidate:'+n,next_bar:4850,unit_name:null}))];
  const world=fakeWorld(t,{now:async()=>rows.shift(),
    facts:async()=>({facts:facts.shift(),lockWait:false}),
    reader:{db:{query:async sql=>({rows:sql.includes('chunk_bars')?[{chunk_bars:1000}]:chunks})}}});
  world.watch.list=Array.from({length:106},(_,n)=>
    unit('robot-quant-11111111-2222-3333-4444-555555555555-'+n+'.service',n,n+1));
  const {result,line}=await once(ctx,world,'PAUSE',pauseCase);
  assert.deepEqual([result.word,result.code],['OK','NONE'],line);
  assert.match(line,/ATT:2\/2,.*ROWBLOCKS:105,WATCHED:106,.*BAD:1,.*JOBMS:85000,USED:80000,REST:5000,UNITS:0,LEFT:0$/);
  // The pause is never seen: the line holds the end of the job that was read after the wait ran out.
  const unseen=fakeWorld(t,{now:async()=>({job:'RUNNING',found:'RUNNING',steps:1}),
    facts:async()=>({facts:finalFacts({job_status:'FAILED',foundation_status:'STOPPING',steps:1}),lockWait:false}),
    settledUnits:async()=>['robot-quant-run-a.service'],
    reader:{db:{query:async()=>({rows:[]})}}});
  const cut=await thrown(fakeContext({left:()=>0}),unseen,'PAUSE',pauseCase,'PAUSE_NOT_SEEN');
  assert.match(cut,/^WRONG,JOB:FAILED,PHASE:COMPLETE,FOUND:STOPPING,.*,UNITS:1,LEFT:0,WHY:PAUSE_NOT_SEEN$/);
  // A job that ended before the pause is a moment that was not hit.
  const over=fakeWorld(t,{now:async()=>({job:'NO_VALID_CANDIDATE',steps:0})});
  const missed=await once(ctx,over,'PAUSE',pauseCase);
  assert.equal(missed.result.word,'MISSED');
  assert.match(missed.line,/^MISSED,JOB:NA,/);
});

test('PAUSE_LATE holds the paused row for 15 s, cancels it and sets the health page good again',async t=>{
  const ctx=fakeContext(),rows=[{job:'RUNNING',found:'RUNNING',steps:0,next_bar:1000},
    {job:'RUNNING',found:'PAUSED',steps:0,next_bar:1000}];
  let cancelled=false,locked=true;
  const world=fakeWorld(t,{now:async()=>rows.shift(),facts:async()=>{
    // The first read of the paused row meets a lock. It is read again and is no sign of a changed row.
    if(locked){locked=false;return {facts:null,lockWait:true};}
    world.health.count++;
    return {lockWait:false,facts:cancelled?finalFacts({job_status:'CANCELLED',foundation_status:'CANCELLED',
      chunks_with_unit:1}):finalFacts({job_status:'RUNNING',foundation_status:'PAUSED'})};
  }});
  const send=world.send.bind(world);
  world.send=mode=>{
    if(mode==='CANCEL')cancelled=true;
    return send(mode);
  };
  const {result,line}=await once(ctx,world,'PAUSE_LATE',pauseLateCase);
  assert.deepEqual([result.word,result.code],['OK','NONE'],line);
  assert.match(line,/^OK,SEEN:PAUSED,HELDMS:15000,JOB:RUNNING,ATT:1,.*CANCEL:0\/CANCELLED,.*UNITROWS:1,/);
  assert.deepEqual(world.log.filter(entry=>entry.startsWith('health')),['health false','health true']);
});

test('COLD warms, drops the page cache, finds the end of the first block and cancels the job',async t=>{
  const ctx=fakeContext(),rows=[{job:'RUNNING',found:'RUNNING',steps:0,next_bar:0},
    {job:'RUNNING',found:'RUNNING',steps:0,next_bar:1000}];
  const world=fakeWorld(t,{now:async()=>rows.shift(),
    startTest:async()=>({exit:2,timedOut:false,stderr:'',report:{version:'small-run-start-v1',ok:false,
      outcome:'REFUSED',refusal:'SMALL_RUN_START_BLOCK_SLOW',tries:[]}}),
    facts:async()=>({facts:finalFacts({job_status:'CANCELLED',foundation_status:'CANCELLED'}),lockWait:false})});
  const name=n=>'robot-quant-11111111-2222-3333-4444-555555555555-'+n+'.service';
  world.watch.list=[unit(name(1),9000,35000),unit(name(2),36000,36700)];
  const {result,line}=await once(ctx,world,'COLD',coldCase);
  assert.deepEqual([result.word,result.code],['OK','NONE'],line);
  assert.match(line,/^OK,END:FIRST,CODE:NONE,PREPMS:8000,FIRST:26000,SECOND:700,AFTER:CANCELLED\/CANCELLED,/);
  assert.deepEqual(ctx.calls,['sync','sudo -n sysctl -w vm.drop_caches=3']);
  assert.deepEqual(world.log,['start worker','send SUBMIT','send CANCEL','stop worker']);
});

/** The world of COLD for one end: rows are the answers of the watch, last is every read of the job. */
function coldWorld(t,rows,last){
  const world=fakeWorld(t,{now:async()=>rows.shift(),
    startTest:async()=>({exit:2,timedOut:false,stderr:'',report:{version:'small-run-start-v1',ok:false,
      outcome:'REFUSED',refusal:'SMALL_RUN_START_BLOCK_SLOW',tries:[]}}),
    facts:async()=>({facts:finalFacts(last),lockWait:false})});
  const name=n=>'robot-quant-11111111-2222-3333-4444-555555555555-'+n+'.service';
  world.watch.list=[unit(name(1),9000,35000),unit(name(2),36000,36700)];
  return world;
}

test('COLD reads the reason of a pause and the failure of a job, and keeps them when a wait runs out',async t=>{
  // The job fails after its first block: the diagnostic is published and the case is not OK.
  const failed=coldWorld(t,[{job:'RUNNING',found:'RUNNING',steps:0,next_bar:1000}],
    {job_status:'FAILED',foundation_status:'CANCELLED',job_diagnostic:'EVALUATION_TIMED_OUT'});
  const after=await once(fakeContext(),failed,'COLD',coldCase);
  assert.deepEqual([after.result.word,after.result.code],['WRONG','ENDED_OTHERWISE'],after.line);
  assert.match(after.line,/^WRONG,END:FIRST,CODE:EVALUATION_TIMED_OUT,.*,WHY:ENDED_OTHERWISE$/);
  // The reason of a pause is read while the row is STOPPING; a PAUSED row has none.
  const paused=coldWorld(t,[{job:'RUNNING',found:'RUNNING',steps:0,next_bar:0},
    {job:'RUNNING',found:'STOPPING',stop:'LEASE_EXPIRED',steps:0,next_bar:0},
    {job:'RUNNING',found:'PAUSED',stop:null,steps:0,next_bar:0}],
    {job_status:'CANCELLED',foundation_status:'CANCELLED'});
  const reason=await once(fakeContext(),paused,'COLD',coldCase);
  assert.deepEqual([reason.result.word,reason.result.code],['OK','NONE'],reason.line);
  assert.match(reason.line,/^OK,END:PAUSED,CODE:LEASE_EXPIRED,/);
  // A stop that is not confirmed leaves the row STOPPING for good.
  const stuck=coldWorld(t,[{job:'FAILED',found:'STOPPING',steps:0,next_bar:0}],
    {job_status:'FAILED',foundation_status:'STOPPING',job_diagnostic:'QUANT_PROCESS_STOP_UNCONFIRMED'});
  const cut=await thrown(fakeContext({left:()=>0}),stuck,'COLD',coldCase,'JOB_TIMEOUT');
  assert.match(cut,/^WRONG,END:FAILED,CODE:QUANT_PROCESS_STOP_UNCONFIRMED,.*,FIRST:26000,SECOND:700,/);
  assert.match(cut,/,AFTER:FAILED\/STOPPING,UNITS:NA,LEFT:NA,WHY:JOB_TIMEOUT$/);
});

test('the plan writes one line for each case and closes the worlds that serve no further case',async()=>{
  const log=[],stage={values:{},update(){}};
  const cases={drop:async()=>{log.push('drop');},run:async(name,needMs)=>{log.push(name+' '+needMs);},
    current:()=>null};
  await runPlan({},stage,cases);
  assert.deepEqual(log,['DISK 60000','LATE 60000','UNPROVEN 60000','drop','KEPT 360000','drop','PAUSE 360000',
    'PAUSE_LATE 140000','COLD 260000']);
});

test('what a case left is recorded before its world is dropped or serves the next case',async()=>{
  const answers=[true,'LEFTOVER_WRONG',Object.assign(new Error('x'),{code:'READ_FAILED'})],log=[];
  const world={workerUp:true,async clean({worker}){
    const answer=answers.shift();
    log.push('clean '+worker);
    if(answer instanceof Error)throw answer;
    return answer;
  }};
  const stage={values:{},update(){},record:error=>{log.push('record '+error.code);}};
  const cases={current:()=>world,drop:async()=>{log.push('drop');},run:async name=>{log.push(name);}};
  await runPlan({},stage,cases,[{name:'PAUSE'},{name:'PAUSE_LATE'},{name:'KEPT',close:true}]);
  assert.deepEqual(log,['PAUSE','clean true','PAUSE_LATE','clean true','record LEFTOVER_WRONG','KEPT','clean true',
    'record READ_FAILED','drop']);
});
