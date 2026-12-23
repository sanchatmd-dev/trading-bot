// Stage C1 of the Linux rehearsal: the lines, the judges and the order of the cases. No release folder, no database
// and no systemd. The case functions run here against a stand-in world only to show that their code is whole; what
// the release does is shown by the run on Linux.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {COUNT_FACTS_FIELDS,COUNT_FACTS_SQL,JOB_FACTS_FIELDS,JOB_FACTS_SQL,
 parseJobFacts} from '../tools/small-run/job-facts.mjs';
import {CODES,KEYS,formatLines,leftCounts} from '../tools/small-run/rehearsal/lines.mjs';
import {CASES_C1,JUDGE_CODES,STEPS_C1,answerWord,c1Lines,cancelValue,differentFields,existingValue,factsFromRows,
 figuresOf,holdsNoId,idleGroupsValue,judgeCancelBefore,judgeCancelBetween,judgeCancelInside,judgeExisting,
 judgeIdlePaused,judgeIdleQueued,judgeIdleRunning,judgeKilled,judgeLostAfter,judgeLostBefore,judgeSql,judgeStopCase,
 judgeWait,killedValue,lineKeyOf,lostValue,numbersAreNumbers,sqlValue,stopCaseValue,waitValue,
 wordOf} from '../tools/small-run/rehearsal/lines-c1.mjs';
import {NEEDS,freezeUnit,newContext,orMissed,runC1} from '../tools/small-run/rehearsal/stage-c1.mjs';
import {createCases} from '../tools/small-run/rehearsal/stage-tools.mjs';
import {storageView} from '../tools/small-run/rehearsal/world.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const source=name=>fs.readFile(path.join(root,'tools/small-run/rehearsal',name),'utf8');

test('the steps, the cases and their waits are one list',()=>{
 assert.equal(CASES_C1.length,13);
 assert.deepEqual([CASES_C1[0],CASES_C1.at(-1)],['LOST_BEFORE','IDLE_RUNNING']);
 assert.deepEqual(Object.keys(NEEDS).sort(),[...CASES_C1].sort());
 const keys=new Set(KEYS.C1.map(([key])=>key));
 for(const name of CASES_C1)assert.ok(keys.has(lineKeyOf(name)),name);
});

test('every step name that is begun and every code of a fault is listed',async()=>{
 const stage=await source('stage-c1.mjs');
 for(const [,name] of stage.matchAll(/begin\('([A-Z_]+)'\)/g))assert.ok(STEPS_C1.includes(name),name);
 const codes=[...stage.matchAll(/(?:fault|failure)\('([A-Z_]+)'/g),...stage.matchAll(/code:'([A-Z_]+)'/g),
  ...stage.matchAll(/judged\(ctx,'[A-Z_]+',\{\},'([A-Z_]+)'\)/g)].map(found=>found[1]);
 assert.ok(codes.length>8);
 for(const value of [...codes,...JUDGE_CODES])assert.ok(CODES.includes(value),value);
 assert.deepEqual(['NONE','MOMENT_MISSED','FREEZE_FAILED','JOB_TIMEOUT'].map(wordOf),['OK','MISSED','MISSED','WRONG']);
});

// One good set of figures for each case.
const cancelBase={exit:0,answer:'CANCELLED',job:'CANCELLED',found:'CANCELLED',stop:'NONE',units:0,left:0,ms:4000,
 attempts:1,auditCancelled:1,auditFinished:0};
const GOOD={
 before:{...cancelBase,evaluations:0,steps:0,unitRows:0,hit:true},
 inside:{...cancelBase,steps:2,unitRows:1},
 between:{...cancelBase,steps:2,unitRows:0},
 queued:{...cancelBase,queued:true,attempts:0,steps:0,unitRows:0,chunks:0},
 paused:{...cancelBase,paused:true,workerState:'inactive',workerResult:'success',unitRows:1,steps:1},
 running:{...cancelBase,exit:3,answer:'SMALL_RUN_CANCEL_NOT_FINAL',found:'STOPPING',stop:'CANCELLED',unitRows:1,
  steps:3,ms:120500,left:2},
 wait:{job:'NO_VALID_CANDIDATE',phase:'COMPLETE',found:'SUCCEEDED',jobAttempts:1,attempts:1,evaluations:21,steps:21,
  candidateSteps:21,chunks:22,withoutStep:0,unitRows:0,reason:'NO_VALID_TRAIN_VALIDATION_CANDIDATE',holdout:false,
  auditQueued:1,auditPrepared:1,auditFinished:1,auditCancelled:0,reads:18,lockWaits:0,readMax:12,jobMs:85364,
  used:84780,min:700,mid:805,max:900,units:0,left:0},
 stop:{job:'FAILED',phase:'CANDIDATE',found:'CANCELLED',diag:'RESEARCH_INTERRUPTED',
  foundDiag:'RESEARCH_INTERRUPTED',stop:'NONE',attempts:1,steps:3,unitRows:1,units:0,left:0,state:'inactive',
  result:'success',ms:61,auditFinished:0},
 killed:{result:'signal',job:'RUNNING',found:'RUNNING',attempts:1,unitRows:1,locks:0,temps:0,records:0,ready:1,
  pendDirs:0,pendFiles:1,other:0,unitMs:700,lock2:'NOT_NEEDED',laterJob:'RUNNING',laterFound:'STOPPING',
  laterStop:'LEASE_EXPIRED',afterMs:31000,heldMs:10000,sameLeft:true},
 lostBefore:{lines:0,rows:0,cancelExit:2,refusal:'SMALL_RUN_JOB_NOT_FOUND',waits:2,countsEqual:true,units:0,left:0},
 lostAfter:{lines:0,rows:1,job:'NO_VALID_CANDIDATE',found:'SUCCEEDED',attempts:1,evaluations:21,steps:21,ms:85000,
  units:0,left:0},
 existing:{exit:0,outcome:'EXISTING',run:true,facts:true,counts:true,units:0,left:0,ms:900},
 sql:{zero:true,open:true,done:true,cancelled:true,counts:true,numbers:true,maxMs:3}
};

// judge, good figures, then one wrong value and the code that it gives.
const RULES=[
 [judgeCancelBefore,GOOD.before,[['evaluations',1,'MOMENT_MISSED'],['hit',false,'MOMENT_MISSED'],
  ['exit',2,'CANCEL_WRONG'],['answer','ALREADY_FINAL','CANCEL_WRONG'],['job','RUNNING','ENDED_OTHERWISE'],
  ['found','STOPPING','ENDED_OTHERWISE'],['stop','CANCELLED','ENDED_OTHERWISE'],['attempts',2,'ENDED_OTHERWISE'],
  ['steps',1,'ENDED_OTHERWISE'],['unitRows',1,'ENDED_OTHERWISE'],['auditCancelled',0,'ENDED_OTHERWISE'],
  ['auditFinished',1,'ENDED_OTHERWISE'],['units',1,'UNITS_LEFT'],['left',1,'LEFTOVER_WRONG']]],
 [judgeCancelInside,GOOD.inside,[['unitRows',0,'ENDED_OTHERWISE'],['unitRows',2,'ENDED_OTHERWISE'],
  ['steps',0,'ENDED_OTHERWISE'],['ms',30001,'ENDED_OTHERWISE'],['exit',3,'CANCEL_WRONG'],
  ['auditCancelled',0,'ENDED_OTHERWISE'],['units',1,'UNITS_LEFT'],['left',1,'LEFTOVER_WRONG']]],
 [judgeCancelBetween,GOOD.between,[['unitRows',1,'MOMENT_MISSED'],['steps',0,'ENDED_OTHERWISE'],
  ['auditCancelled',2,'ENDED_OTHERWISE'],['job','FAILED','ENDED_OTHERWISE'],['left',1,'LEFTOVER_WRONG']]],
 [judgeIdleQueued,GOOD.queued,[['queued',false,'ENDED_OTHERWISE'],['exit',2,'CANCEL_WRONG'],
  ['attempts',1,'ENDED_OTHERWISE'],['steps',1,'ENDED_OTHERWISE'],['chunks',1,'ENDED_OTHERWISE'],
  ['unitRows',1,'ENDED_OTHERWISE'],['auditCancelled',0,'ENDED_OTHERWISE'],['units',1,'UNITS_LEFT'],
  ['left',1,'LEFTOVER_WRONG']]],
 [judgeIdlePaused,GOOD.paused,[['paused',false,'PAUSE_NOT_SEEN'],['workerState','failed','STOP_FAILED'],
  ['workerResult','signal','STOP_FAILED'],['found','PAUSED','ENDED_OTHERWISE'],['unitRows',2,'ENDED_OTHERWISE'],
  ['units',1,'UNITS_LEFT'],['left',1,'LEFTOVER_WRONG']]],
 [judgeIdleRunning,GOOD.running,[['exit',0,'CANCEL_WRONG'],['answer','CANCELLED','CANCEL_WRONG'],
  ['found','CANCELLED','ENDED_OTHERWISE'],['stop','LEASE_EXPIRED','ENDED_OTHERWISE'],
  ['unitRows',0,'ENDED_OTHERWISE'],['ms',60000,'ENDED_OTHERWISE'],['units',1,'UNITS_LEFT'],
  ['left',0,'LEFTOVER_WRONG']]],
 [judgeWait,GOOD.wait,[['fault','JOB_TIMEOUT','JOB_TIMEOUT'],['fault','WORKER_DIED','WORKER_DIED'],
  ['job','FAILED','ENDED_OTHERWISE'],['phase','CANDIDATE','ENDED_OTHERWISE'],['found','CANCELLED','ENDED_OTHERWISE'],
  ['jobAttempts',2,'ENDED_OTHERWISE'],['attempts',2,'ENDED_OTHERWISE'],['evaluations',20,'ENDED_OTHERWISE'],
  ['steps',20,'ENDED_OTHERWISE'],['candidateSteps',20,'ENDED_OTHERWISE'],['chunks',21,'ENDED_OTHERWISE'],
  ['withoutStep',1,'ENDED_OTHERWISE'],['unitRows',1,'ENDED_OTHERWISE'],['reason','OTHER','ENDED_OTHERWISE'],
  ['holdout',true,'ENDED_OTHERWISE'],['auditQueued',0,'ENDED_OTHERWISE'],['auditPrepared',0,'ENDED_OTHERWISE'],
  ['auditFinished',0,'ENDED_OTHERWISE'],['auditCancelled',1,'ENDED_OTHERWISE'],['lockWaits',1,'ENDED_OTHERWISE'],
  ['reads',9,'READS_WRONG'],['used',60000,'ENDED_OTHERWISE'],['units',1,'UNITS_LEFT'],['left',1,'LEFTOVER_WRONG']]],
 [judgeStopCase,GOOD.stop,[['unitRows',0,'MOMENT_MISSED'],['state','failed','STOP_FAILED'],
  ['result','signal','STOP_FAILED'],['ms',90001,'STOP_FAILED'],['job','RUNNING','ENDED_OTHERWISE'],
  ['phase','PREPARE','ENDED_OTHERWISE'],['diag','OTHER','ENDED_OTHERWISE'],['foundDiag',null,'ENDED_OTHERWISE'],
  ['found','STOPPING','ENDED_OTHERWISE'],['stop','CANCELLED','ENDED_OTHERWISE'],['attempts',2,'ENDED_OTHERWISE'],
  ['auditFinished',1,'ENDED_OTHERWISE'],['units',1,'UNITS_LEFT'],['left',1,'LEFTOVER_WRONG']]],
 [judgeKilled,GOOD.killed,[['ready',0,'MOMENT_MISSED'],['unitRows',0,'MOMENT_MISSED'],
  ['result','exit-code','ENDED_OTHERWISE'],['job','FAILED','ENDED_OTHERWISE'],['found','STOPPING','ENDED_OTHERWISE'],
  ['attempts',2,'ENDED_OTHERWISE'],['locks',1,'LEFTOVER_WRONG'],['temps',1,'LEFTOVER_WRONG'],
  ['records',1,'LEFTOVER_WRONG'],['pendDirs',1,'LEFTOVER_WRONG'],['pendFiles',0,'LEFTOVER_WRONG'],
  ['other',1,'LEFTOVER_WRONG'],['unitMs',undefined,'UNITS_LEFT'],['unitMs',35001,'UNITS_LEFT'],
  ['lock2','FAILED','WORKER_LOCK_WRONG'],['laterStop','CANCELLED','LEASE_NOT_SEEN'],
  ['afterMs',40001,'LEASE_NOT_SEEN'],['laterFound','CANCELLED','ENDED_OTHERWISE'],
  ['laterJob','FAILED','ENDED_OTHERWISE'],['heldMs',9000,'ENDED_OTHERWISE'],['sameLeft',false,'LEFTOVER_WRONG']]],
 [judgeLostBefore,GOOD.lostBefore,[['lines',1,'ENDED_OTHERWISE'],['rows',1,'ENDED_OTHERWISE'],
  ['cancelExit',0,'CANCEL_WRONG'],['refusal','SMALL_RUN_LOCK_TIMEOUT','CANCEL_WRONG'],['waits',0,'CANCEL_WRONG'],
  ['countsEqual',false,'COUNTS_DIFFER'],['units',1,'UNITS_LEFT'],['left',1,'LEFTOVER_WRONG']]],
 [judgeLostAfter,GOOD.lostAfter,[['fault','JOB_TIMEOUT','JOB_TIMEOUT'],['lines',1,'ENDED_OTHERWISE'],
  ['rows',0,'ENDED_OTHERWISE'],['job','FAILED','ENDED_OTHERWISE'],['found','CANCELLED','ENDED_OTHERWISE'],
  ['attempts',2,'ENDED_OTHERWISE'],['evaluations',20,'ENDED_OTHERWISE'],['steps',20,'ENDED_OTHERWISE'],
  ['units',1,'UNITS_LEFT'],['left',1,'LEFTOVER_WRONG']]],
 [judgeExisting,GOOD.existing,[['exit',2,'ENDED_OTHERWISE'],['outcome','SUBMITTED','ENDED_OTHERWISE'],
  ['run',false,'ENDED_OTHERWISE'],['facts',false,'FACTS_DIFFER'],['counts',false,'COUNTS_DIFFER'],
  ['units',1,'UNITS_LEFT'],['left',1,'LEFTOVER_WRONG']]],
 [judgeSql,GOOD.sql,[['zero',false,'FACTS_DIFFER'],['open',undefined,'FACTS_DIFFER'],['done',false,'FACTS_DIFFER'],
  ['cancelled',false,'FACTS_DIFFER'],['counts',false,'COUNTS_DIFFER'],['numbers',false,'FACTS_DIFFER']]]
];

test('each judge accepts its good figures and names the code of each single wrong value',()=>{
 for(const [judge,good,wrong] of RULES){
  assert.equal(judge(good),'NONE',judge.name);
  for(const [name,value,expected] of wrong){
   assert.equal(judge({...good,[name]:value}),expected,judge.name+' '+name+'='+value);
   assert.ok(JUDGE_CODES.includes(expected),expected);
  }
 }
});

const RECORD_OK={SQL:{...GOOD.sql,word:'OK'},WAIT:{...GOOD.wait,word:'OK'},
 CANCEL_BEFORE:{...GOOD.before,word:'OK'},CANCEL_INSIDE:{...GOOD.inside,word:'OK'},
 CANCEL_BETWEEN:{...GOOD.between,word:'OK'},IDLE_QUEUED:{...GOOD.queued,word:'OK'},
 IDLE_PAUSED:{...GOOD.paused,word:'OK'},IDLE_RUNNING:{...GOOD.running,word:'OK'},STOP:{...GOOD.stop,word:'OK'},
 KILLED:{...GOOD.killed,word:'OK'},LOST_BEFORE:{...GOOD.lostBefore,word:'OK'},
 LOST_AFTER:{...GOOD.lostAfter,word:'OK'},EXISTING:{...GOOD.existing,word:'OK'}};

const invalidOf=lines=>formatLines('C1',{RH_C1_STATUS:'PASS',RH_C1_FAULT:'none',...lines}).invalid;

test('the lines of good cases have the forms of the design',()=>{
 const lines=c1Lines(RECORD_OK);
 assert.deepEqual(invalidOf(lines),[]);
 assert.equal(lines.RH_C1_SQL,'OK,ZERO:EQ,OPEN:EQ,DONE:EQ,CANCELLED:EQ,COUNTS:EQ,NUMBERS:1,MAXMS:3');
 assert.equal(lines.RH_C1_WAIT,'OK,JOB:NO_VALID_CANDIDATE,PHASE:COMPLETE,FOUND:SUCCEEDED,ATT:1,EVAL:21,STEPS:21,'+
  'READS:18,LOCKWAITS:0,READMAX:12,JOBMS:85364,USED:84780,REST:584,MIN:700,MID:805,MAX:900,UNITS:0,LEFT:0');
 assert.equal(lines.RH_C1_CANCEL,'BEFORE:OK/0/CANCELLED/CANCELLED/CANCELLED/NONE/1/0/0/0/4000,'+
  'INSIDE:OK/0/CANCELLED/CANCELLED/CANCELLED/NONE/1/2/1/0/4000,'+
  'BETWEEN:OK/0/CANCELLED/CANCELLED/CANCELLED/NONE/1/2/0/0/4000');
 assert.equal(lines.RH_C1_IDLE,'QUEUED:OK/0/CANCELLED/CANCELLED/CANCELLED/NONE/0/0/0/0/4000,'+
  'PAUSED:OK/0/CANCELLED/CANCELLED/CANCELLED/NONE/1/1/1/0/4000,'+
  'RUNNING:OK/3/SMALL_RUN_CANCEL_NOT_FINAL/CANCELLED/STOPPING/CANCELLED/1/3/1/2/120500');
 assert.equal(lines.RH_C1_STOP,'OK,JOB:FAILED,PHASE:CANDIDATE,FOUND:CANCELLED,DIAG:RESEARCH_INTERRUPTED,ATT:1,'+
  'STEPS:3,UNITROWS:1,UNITS:0,LEFT:0,RESULT:success,MS:61');
 assert.equal(lines.RH_C1_KILLED,'OK,RESULT:signal,JOB:RUNNING,FOUND:RUNNING,ATT:1,UNITROWS:1,LOCKS:0,TEMPS:0,'+
  'RECORDS:0,READY:1,PENDDIRS:0,PENDFILES:1,UNITMS:700,LOCK2:NOT_NEEDED,LATER:RUNNING/STOPPING/LEASE_EXPIRED,'+
  'AFTERMS:31000,HELDMS:10000');
 assert.equal(lines.RH_C1_LOST,'BEFORE:OK,LINES:0,ROWS:0,CANCEL:2/SMALL_RUN_JOB_NOT_FOUND,WAITS:2,COUNTS:EQ,'+
  'UNITS:0,LEFT:0,AFTER:OK,LINES:0,ROWS:1,JOB:NO_VALID_CANDIDATE,FOUND:SUCCEEDED,ATT:1,EVAL:21,STEPS:21,MS:85000,'+
  'UNITS:0,LEFT:0');
 assert.equal(lines.RH_C1_EXISTING,'OK,EXIT:0,OUTCOME:EXISTING,RUN:EQ,FACTS:EQ,COUNTS:EQ,MS:900,UNITS:0,LEFT:0');
});

test('a case that was not reached or has no figures is written as NA',()=>{
 assert.deepEqual(c1Lines({}),{});
 assert.deepEqual(c1Lines({WAIT:{word:'WRONG'},CANCEL_INSIDE:{word:'MISSED'},LOST_AFTER:{word:'WRONG'}}),{
  RH_C1_WAIT:'WRONG,JOB:NA,PHASE:NA,FOUND:NA,ATT:NA,EVAL:NA,STEPS:NA,READS:NA,LOCKWAITS:NA,READMAX:NA,JOBMS:NA,'+
   'USED:NA,REST:NA,MIN:NA,MID:NA,MAX:NA,UNITS:NA,LEFT:NA',
  RH_C1_CANCEL:'BEFORE:NA,INSIDE:MISSED/NA/NA/NA/NA/NA/NA/NA/NA/NA/NA,BETWEEN:NA',
  RH_C1_LOST:'BEFORE:NA,AFTER:WRONG,LINES:NA,ROWS:NA,JOB:NA,FOUND:NA,ATT:NA,EVAL:NA,STEPS:NA,MS:NA,UNITS:NA,'+
   'LEFT:NA'});
 for(const build of [sqlValue,waitValue,stopCaseValue,killedValue,existingValue,cancelValue,idleGroupsValue,
  lostValue])assert.match(build({}),/^[A-Za-z0-9_.,:/<>-]+$/,build.name);
 assert.equal(figuresOf(null).job,undefined);
 assert.equal(answerWord(null),null);
 assert.equal(answerWord({refusal:'SMALL_RUN_JOB_NOT_FOUND',outcome:'REFUSED'}),'SMALL_RUN_JOB_NOT_FOUND');
 assert.equal(answerWord({refusal:null,outcome:'CANCELLED'}),'CANCELLED');
});

test('the longest values stay inside the caps of the lines',()=>{
 const big=999999999,long='INSUFFICIENT_OR_GAPPED_RESEARCH_DATASET';
 const group={word:'MISSED',exit:255,answer:long,job:'NO_VALID_CANDIDATE',found:'SUCCEEDED',
  stop:'HEALTH_UNAVAILABLE',attempts:99,steps:999,unitRows:99,left:99,ms:big};
 const wide={word:'MISSED',job:'NO_VALID_CANDIDATE',phase:'SENSITIVITY',found:'SUCCEEDED',attempts:99,
  evaluations:999,steps:999,reads:999,lockWaits:999,readMax:big,jobMs:big,used:0,min:big,mid:big,max:big,
  diag:'QUANT_IO_READINESS_CLEANUP_FAILED',unitRows:99,units:99,left:99,result:'start-limit-hit',ms:big,locks:99,
  temps:99,records:99,ready:99,pendDirs:99,pendFiles:99,unitMs:big,lock2:'NOT_ELIGIBLE_OWNER',
  laterJob:'NO_VALID_CANDIDATE',laterFound:'SUCCEEDED',laterStop:'HEALTH_UNAVAILABLE',afterMs:big,heldMs:big,
  lines:99,rows:99,cancelExit:255,refusal:long,waits:999,countsEqual:false,exit:255,outcome:'SUBMITTED',run:false,
  facts:false,counts:false,zero:false,open:false,done:false,cancelled:false,numbers:false,maxMs:big};
 const record=Object.fromEntries(CASES_C1.map(name=>[name,/^(CANCEL|IDLE)_/.test(name)?group:wide]));
 assert.deepEqual(invalidOf(c1Lines(record)),[]);
});

const RUN_ID='0b6f3a52-1111-4222-8333-944455556666',HASH='a'.repeat(64);
// Rows of the single tables, as SELECT * gives them.
function directRows({runId=RUN_ID,status='NO_VALID_CANDIDATE',found='SUCCEEDED',steps=3,unit=false,binding=true,
 phase='COMPLETE',attempts=1,stop=null,diag=null,evaluations=steps,result=null,events=['queued']}={}){
 const done=Array.from({length:steps},(_,at)=>({step_id:'candidate:'+at,kind:'CANDIDATE',
  completed_at:'1000'+[0,7,9,9,9][Math.min(at,4)]+at}));
 const chunks=[...(binding?[{step_id:'prepare:dataset',unit_name:null,unit_token:null,
  parameters:{dataset_sha256:'b'.repeat(64),references:{raw:{dataset_id:'c'.repeat(64)},
   sidecar:{sha256:'d'.repeat(64)}}}}]:[]),
  ...done.map(row=>({step_id:row.step_id,unit_name:null,unit_token:null})),
  ...(unit?[{step_id:'candidate:open',unit_name:'robot-quant-u.service',unit_token:'t'}]:[])];
 return {job:{run_id:runId,owner_id:'owner-1',bot_id:'owner-1',status,phase,attempt:attempts,
   evaluations_started:evaluations,diagnostic:diag,contract_hash:HASH,created_at:'1000',updated_at:'86000',
   deadline:'901000',result},
  link:{run_id:runId,job_id:runId,contract_hash:HASH},
  found:{job_id:runId,status:found,attempts,runtime_used_ms:'84500',stop_reason:stop,diagnostic:diag},
  steps:done,chunks,audit:events.map(name=>({event:'quant.research.'+name}))};
}
// The row that JOB_FACTS_SQL gives for these facts: whole numbers as text.
const sqlRow=facts=>Object.fromEntries(JOB_FACTS_FIELDS.map(name=>[name,typeof facts[name]==='number'?
 String(facts[name]):name==='holdout_evaluated'&&facts[name]!==null?String(facts[name]):facts[name]]));

test('the facts from the single tables are the parsed facts of the job read',()=>{
 const rows=directRows({result:{completion_reason:'NO_VALID_TRAIN_VALIDATION_CANDIDATE',candidate_count:21,
  selected_dimensions:3,covered_dimensions:3,holdout_evaluated:false}});
 const expected=factsFromRows(rows);
 assert.deepEqual(Object.keys(expected).sort(),[...JOB_FACTS_FIELDS].sort());
 assert.deepEqual(differentFields(parseJobFacts([sqlRow(expected)]),expected),[]);
 assert.equal(expected.candidate_count,21);
 assert.equal(expected.holdout_evaluated,false);
 assert.equal(expected.chunks,4);
 assert.equal(expected.chunks_without_step,0);
 assert.equal(expected.audit_queued,1);
 assert.equal(factsFromRows({job:null}),null);
 assert.deepEqual(differentFields(null,null),[]);
 assert.deepEqual(differentFields(null,expected),['row']);
 assert.deepEqual(differentFields({...expected,steps:9},expected),['steps']);
 assert.equal(numbersAreNumbers(expected),true);
 assert.equal(numbersAreNumbers({...expected,used_ms:'84500'}),false);
 assert.equal(holdsNoId(expected,rows),true);
 assert.equal(holdsNoId({...expected,dataset_sha256:RUN_ID},rows),false);
 const running=factsFromRows(directRows({status:'RUNNING',found:'RUNNING',steps:0,unit:true,binding:false}));
 assert.deepEqual([running.chunks_with_unit,running.chunks_without_step,running.first_step_at,running.gap_mid_ms,
  running.candidate_count,running.holdout_evaluated,running.dataset_sha256],[1,1,null,null,null,null,null]);
});

test('the shortest, median and longest gap follow the discrete percentile',()=>{
 const rows={job:directRows().job,steps:[100,900,1000,1600].map((time,at)=>({step_id:'s'+at,completed_at:time}))};
 const facts=factsFromRows(rows);
 assert.deepEqual([facts.first_step_at,facts.gap_min_ms,facts.gap_mid_ms,facts.gap_max_ms],[100,100,600,800]);
});

/* A stand-in world. It answers as the design says the release does, so every case can be good. */
async function standIn(t,{signalExit=0,secondCloses=false,unclean=null,failRead=false}={}){
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'rehearsal-c1-'));
 t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 const rows=new Map(),state={clock:1000000,worlds:0,gate:null,frozen:false,unitGone:false,world:null,signals:[]};
 const tick=async ms=>{state.clock+=ms;};
 const byRun=id=>[...rows.values()].find(row=>row.runId===id);
 const direct=row=>row?directRows(row):{job:null};
 const ended=row=>Object.assign(row,{status:'NO_VALID_CANDIDATE',phase:'COMPLETE',found:'SUCCEEDED',steps:21,
  evaluations:21,unit:false,binding:true,events:['queued','prepared','finished'],
  result:{completion_reason:'NO_VALID_TRAIN_VALIDATION_CANDIDATE',candidate_count:21,holdout_evaluated:false}});
 const counts=()=>{
  const made={...Object.fromEntries(COUNT_FACTS_FIELDS.map(name=>[name,rows.size+1]))};
  return made;
 };
 const report=(row,extra)=>({run_id:row?.runId??null,contract_hash:HASH,refusal:null,retries:{lock:1},...extra});
 const reply=(exit,made)=>({exit,timedOut:false,stdout:made?JSON.stringify(made)+'\n':'',stderr:'',report:made});

 function cancel(world,key,gate){
  const row=rows.get(key);
  if(!row)return reply(2,report(null,{outcome:'REFUSED',refusal:'SMALL_RUN_JOB_NOT_FOUND'}));
  row.events=[...row.events,'cancelled'];
  if(!world.workerUp&&['RUNNING','STOPPING'].includes(row.found)){
   state.clock+=120000;
   Object.assign(row,{status:'CANCELLED',found:'STOPPING',stop:'CANCELLED'});
   return reply(3,report(row,{outcome:'UNKNOWN',refusal:'SMALL_RUN_CANCEL_NOT_FINAL'}));
  }
  Object.assign(row,{status:'CANCELLED',found:'CANCELLED',stop:null});
  if(gate?.text.startsWith('BEGIN'))Object.assign(row,{steps:0,evaluations:0,unit:false});
  if(gate?.text.startsWith('LOCK')){
   Object.assign(row,{steps:2,evaluations:3,unit:state.frozen});
   state.unitGone=state.frozen;
   state.frozen=false;
  }
  return reply(0,report(row,{outcome:'CANCELLED'}));
 }

 function submit(world,key){
  const old=rows.get(key);
  if(old)return reply(0,report(old,{outcome:'EXISTING'}));
  const up=world.workerUp;
  const row={key,runId:randomUUID(),status:up?'RUNNING':'QUEUED',found:up?'RUNNING':'QUEUED',
   phase:!up?'CANDIDATES':state.gate?.text.startsWith('BEGIN')?'PREPARE':'CANDIDATE',attempts:up?1:0,steps:0,
   unit:false,binding:false,events:['queued'],reads:0,looks:0};
  rows.set(key,row);
  state.unitGone=false;
  // The worker is inside a block when it is killed.
  if(state.step==='KILLED'){
   Object.assign(row,{unit:true});
   writeBlock(world);
  }
  return reply(0,report(row,{outcome:'SUBMITTED'}));
 }
 // The block of the killed worker has its readiness record and its pending file on disk.
 let writes=Promise.resolve();
 function writeBlock(world){
  const records=path.join(world.storageRoot,'.storage-reservations');
  writes=fs.mkdir(records,{recursive:true}).then(()=>Promise.all([
   fs.writeFile(path.join(records,randomUUID()+'.json'),'{"purpose":"quant-io-readiness-v1"}'),
   fs.writeFile(path.join(world.storageRoot,'.pending-'+randomUUID()),'x')]));
 }

 function send(world,mode,key,{url}={}){
  const gate=url?state.gate:null;
  let done,kill=()=>{};
  if(mode==='SUBMIT'&&gate){
   // A held SUBMIT ends only when the driver kills it; before the commit no row exists.
   done=new Promise(resolve=>{kill=()=>resolve(reply(null,null));});
   if(gate.hold==='ANSWER')submit(world,key);
  }else if(mode==='CANCEL'&&gate){
   done=new Promise(resolve=>{
    kill=()=>resolve(reply(null,null));
    gate.released.then(()=>resolve(cancel(world,key,gate)));
   });
  }else done=Promise.resolve(mode==='SUBMIT'?submit(world,key):cancel(world,key,null));
  return {child:{kill:()=>kill()},done};
 }

 const open=async number=>{
  const storageRoot=path.join(folder,'w'+number);
  await fs.mkdir(storageRoot,{recursive:true});
  state.worlds=number;
  state.unitGone=false;
  rows.clear();
  let killed=false;
  const world={storageRoot,before:{names:[],records:[]},workerUp:false,db:{databaseUrl:'postgres://x'},
   plan:async()=>({planHash:HASH,ms:1}),
   send:(mode,key,options)=>send(world,mode,key,options),
   facts:async key=>{
    const row=rows.get(key);
    if(row&&row.status==='RUNNING'&&world.workerUp&&!killed&&row.found==='RUNNING'){
     row.reads++;
     row.steps=Math.min(row.reads,20);
     row.binding=true;
     if(row.reads>=12)ended(row);
    }
    return {facts:factsFromRows(direct(row)),ms:4,lockWait:false};
   },
   now:async key=>{
    const row=rows.get(key);
    if(!row)return null;
    if(row.phase==='PREPARE')return {job:row.status,phase:row.phase,found:row.found,steps:0,step_id:null};
    row.looks++;
    // A read that fails inside the wait for the moment between two blocks.
    if(failRead&&state.step==='CANCEL_BETWEEN'&&row.looks>2)
     throw Object.assign(new Error('read'),{code:'JOB_FACTS_INVALID'});
    return {job:row.status,phase:row.phase,found:row.found,steps:row.looks,step_id:'candidate:0',next_bar:2000,
     unit_name:row.looks%2?'robot-quant-u.service':null};
   },
   reader:{counts:async()=>JSON.stringify(counts()),db:{transaction:async work=>work(),
    query:async(sql,params)=>{
     if(sql.startsWith('SET'))return {rows:[]};
     if(sql.includes('pg_locks'))return {rows:[{n:1}]};
     if(sql===COUNT_FACTS_SQL)
      return {rows:[Object.fromEntries(Object.entries(counts()).map(([name,value])=>[name,String(value)]))]};
     if(sql===JOB_FACTS_SQL){
      const facts=factsFromRows(direct(rows.get(params[0])));
      return {rows:facts?[sqlRow(facts)]:[]};
     }
     if(sql.includes('idempotency_key'))return {rows:rows.has(params[0])?[direct(rows.get(params[0])).job]:[]};
     const found=direct(byRun(params[0]));
     const table=/FROM (\w+)/.exec(sql)[1];
     return {rows:{quant_research_foundation:[found.link],quant_foundation_jobs:[found.found],
      quant_job_steps:found.steps,quant_research_chunks:found.chunks,audit:found.audit}[table]};
    }}},
   settledUnits:async()=>[],
   left:()=>leftCounts(world.before,storageView(storageRoot)),
   // unclean: {after,code} makes the first proof after that case fail.
   clean:async()=>{
    if(unclean&&!unclean.done&&state.step===unclean.after){unclean.done=true;return unclean.code;}
    return true;
   },
   close:async()=>{},
   health:{set:ok=>{
    if(ok)return;
    for(const row of rows.values())if(row.found==='RUNNING')row.found='PAUSED';
   }},
   showWorker:async()=>({ActiveState:world.workerUp?'active':killed?'failed':'inactive',
    Result:killed?'signal':'success',MainPID:'4242'}),
   waitUnit:async()=>world.showWorker(),
   startWorker:async()=>{
    world.workerUp=true;
    if(killed){
     // A later start leaves less of the wait for the lease, so the case of a closed row ends sooner.
     state.clock+=secondCloses?44500:30000;
     for(const row of rows.values())if(row.found==='RUNNING')
      Object.assign(row,secondCloses?{found:'CANCELLED',status:'CANCELLED'}:{found:'STOPPING',stop:'LEASE_EXPIRED'});
    }
    return {pid:4242,ms:500,lock:'NOT_NEEDED'};
   },
   stopWorker:async()=>{
    world.workerUp=false;
    for(const row of rows.values())if(row.found==='RUNNING'&&!killed)Object.assign(row,{status:'FAILED',
     phase:'CANDIDATE',found:'CANCELLED',diag:'RESEARCH_INTERRUPTED',unit:true,steps:2,evaluations:3});
    return {ms:61,state:'inactive',result:'success',units:0};
   },
   systemctl:async args=>{
    state.signals.push(args[2]);
    if(args[2]==='--signal=STOP'&&signalExit===0)state.frozen=true;
    if(args[2]==='--signal=CONT')state.frozen=false;
    return {exit:signalExit};
   },
   markKilled:()=>{killed=true;world.workerUp=false;state.unitGone=true;}
  };
  state.world=world;
  return world;
 };
 const deps={sleep:tick,now:()=>state.clock,
  processes:async()=>{
   await writes;
   return state.unitGone?[]:[{pid:5,state:state.frozen?'T':'R'}];
  },
  kill:pid=>{assert.equal(pid,4242);state.world.markKilled();},
  gate:async({text,hold})=>{
   let release;
   const released=new Promise(resolve=>{release=resolve;});
   state.gate={text,hold,released};
   return {url:'postgres://gate',held:async()=>{},release,drop(){},close:async()=>{state.gate=null;}};
  }};
 return {state,deps,open};
}

async function drive(t,options){
 const made=await standIn(t,options);
 const faults=[],steps=[];
 const stage={values:{},update(){},begin:name=>{steps.push(name);made.state.step=name;},left:()=>1e9,
  record:error=>faults.push({code:error.code,message:error.message})};
 const cases=createCases({stage,open:made.open});
 await runC1(newContext(made.deps),cases,stage);
 await cases.drop();
 return {counts:cases.counts(),values:stage.values,faults,steps,state:made.state};
}

test('the cases run in their order in three worlds and every line says OK',async t=>{
 const {counts,values,faults,steps,state}=await drive(t);
 assert.deepEqual(faults,[]);
 assert.deepEqual(counts,{ok:13,wrong:0,missed:0});
 assert.deepEqual(steps,[...CASES_C1]);
 assert.equal(state.worlds,3);
 assert.deepEqual(invalidOf(values),[]);
 for(const [key] of KEYS.C1.slice(1,-1))assert.match(values[key],/^(OK|BEFORE:OK|QUEUED:OK)[,/]/,key);
 assert.match(values.RH_C1_LOST,/AFTER:OK,/);
 assert.match(values.RH_C1_CANCEL,/INSIDE:OK\/.*BETWEEN:OK\//);
 assert.match(values.RH_C1_IDLE,/PAUSED:OK\/.*RUNNING:OK\/3\//);
});

test('a unit that cannot be frozen is a missed moment: the case runs once more and the next case runs',async t=>{
 const {counts,values,faults,state}=await drive(t,{signalExit:1});
 assert.deepEqual(counts,{ok:12,wrong:0,missed:1});
 assert.deepEqual(faults.map(found=>found.code),['FREEZE_FAILED']);
 assert.match(values.RH_C1_CANCEL,/INSIDE:MISSED\/NA\/.*BETWEEN:OK\//);
 // World 2 twice for the two attempts, a third one for BETWEEN, then the world of KILLED.
 assert.equal(state.worlds,5);
});

test('a second worker that closes the row is another end, and IDLE_RUNNING then has no row',async t=>{
 const {counts,values,faults}=await drive(t,{secondCloses:true});
 assert.deepEqual(counts,{ok:11,wrong:1,missed:0});
 assert.deepEqual(faults.map(found=>found.code),['LEASE_NOT_SEEN','NOT_CLEAN']);
 assert.match(values.RH_C1_KILLED,/^WRONG,RESULT:signal,.*LATER:CANCELLED\/CANCELLED\/NONE,/);
 assert.match(faults[0].message,/^WRONG,RESULT:signal,/);
 assert.match(values.RH_C1_IDLE,/RUNNING:NA$/);
});

test('a world that is not clean after a good case is a fault, not a silent new world',async t=>{
 // The stand-in asks its step, so the proof after IDLE_QUEUED is the one before WAIT.
 const {counts,faults,state}=await drive(t,{unclean:{after:'WAIT',code:'WORKER_DIED'}});
 assert.deepEqual(faults.map(found=>[found.code,found.message]),[['WORKER_DIED','not clean before WAIT']]);
 assert.deepEqual(counts,{ok:13,wrong:0,missed:0});
 assert.equal(state.worlds,4);
});

test('the world of the killed worker is closed without a proof',async t=>{
 const {faults}=await drive(t,{unclean:{after:'IDLE_RUNNING',code:'NOT_CLEAN'}});
 assert.deepEqual(faults,[]);
});

test('a read that fails inside a wait for a moment is the reason of the case, not a missed moment',async t=>{
 const failed=await drive(t,{failRead:true});
 assert.deepEqual([failed.counts,failed.faults.map(found=>found.code)],
  [{ok:12,wrong:1,missed:0},['JOB_FACTS_INVALID']]);
});

test('only the code of the wait itself means that the moment did not come',async()=>{
 const ran=code=>Promise.reject(Object.assign(new Error(code),{code}));
 assert.equal(await orMissed(ran('MOMENT_MISSED'),'MOMENT_MISSED'),false);
 assert.equal(await orMissed(ran('ENDED_OTHERWISE'),'ENDED_OTHERWISE',null),null);
 assert.equal(await orMissed(Promise.resolve('unit'),'MOMENT_MISSED'),'unit');
 await assert.rejects(orMissed(ran('JOB_FACTS_INVALID'),'MOMENT_MISSED'),{code:'JOB_FACTS_INVALID'});
 const stage=await source('stage-c1.mjs');
 assert.doesNotMatch(stage,/\.catch\(\(\)=>(false|null)\)/);
});

test('a unit that never appears gives no frozen unit within the limit',async()=>{
 let clock=0;
 const ctx=newContext({now:()=>clock,sleep:async ms=>{clock+=ms;},processes:async()=>[]});
 const world={now:async()=>({unit_name:'robot-quant-u.service'}),systemctl:async()=>assert.fail('no signal')};
 assert.equal(await freezeUnit(ctx,world,'key'),null);
 assert.ok(clock>=10000);
});
