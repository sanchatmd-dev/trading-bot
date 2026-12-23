// Stage C2 of the Linux rehearsal: disturbances. Design: docs/design/small-research-run/linux-rehearsal.md.
// Nothing here is a permission.
//
// run.mjs calls stageC2 on a disposable Linux machine only, after stage B passed, and hands over its child process
// tools. Only the outer world is disturbed: the health page, the page cache, the device number, the systemctl
// program in PATH of the start test and the start file. No program text and no module of the release is changed.
// World T has no worker and serves DISK, LATE and UNPROVEN. World K serves KEPT. World P has one live worker and
// serves PAUSE, PAUSE_LATE and COLD. COLD is the last case because it empties the page cache of the machine.
// A second job in a world behaves like the first: the data set binding is looked up by the run id
// (quant-research-foundation.js:225-226), so every job reads all bars again and only the last rename meets the
// folder that is there (dataset-store.js:107-112).
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {CASES_C2,REFUSALS,STEPS_C2,caseLine,coldCaseValue,endValue,judgeColdCase,judgeEnd,judgeKeptCase,judgePause,
 judgePauseLate,judgeRefusal,keptCaseValue,pauseLateValue,pauseValue,refusalValue} from './lines-c2.mjs';
import {JOB_STATES,barValue,blockFigures,jobFinal,judgeStart,judgeSubmit,leftSum,parseShow,rowBlocks,
 tellingLines} from './lines.mjs';
import {READ_EVERY_MS,createCases,createStage,openStageWorld,sleep,tailText,unitProcesses,
 waitFor} from './stage-tools.mjs';
import {WORKER_UNIT,ioControls,openReader,otherDisk,removeNamed,storageView,writeKeptLeftovers} from './world.mjs';

// Below the 20 minutes of the workflow step, so the driver can still close its world and write its lines.
const DRIVER_LIMIT_MS=1140000;
const HOLD_MS=15000;
const COLD_LIMIT_MS=150000;
// The job states that can only come before the end of a job.
const ENDED=JOB_STATES.slice(2);
const START_UNIT='robot-quant-starttest-';
const DATABASE_NAMES="SELECT datname FROM pg_database WHERE datname ~ '^small_run_rehearsal_[0-9a-f]{32}$'";
// The blocks of the finished candidates need the block size of the stored contract.
const CHUNK_ROWS='SELECT step_id,next_bar,unit_name FROM quant_research_chunks WHERE run_id=$1';
const CHUNK_BARS="SELECT (f.contract->'budget'->>'chunk_bars')::int AS chunk_bars FROM quant_research_foundation r "+
 'JOIN quant_foundation_jobs f ON f.job_id=r.job_id WHERE r.run_id=$1';

const fault=(code,{log=[]}={})=>Object.assign(new Error(code),{code,log});

/** The start file of LATE: four seconds, then the start file of the world. The gate waits at most three
 * (process-supervisor.js:247). The path has the plain form of start-file.mjs, so it needs no other quoting.
 */
export const lateStartText=startFile=>"#!/bin/sh\n/usr/bin/sleep 4\nexec '"+startFile+"' \"$@\"\n";

/** The systemctl of UNPROVEN: only the question that proves a stop fails (process-supervisor.js:46-48). Kill, stop
 * and every other question go to the real program, so the unit really ends.
 */
export const SHIM_TEXT='#!/bin/sh\ncase "$*" in *LoadState,ActiveState,SubState,ControlGroup*) exit 1;; esac\n'+
 'exec /usr/bin/systemctl "$@"\n';

function writeProgram(file,text){
 fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
 fs.writeFileSync(file,text,{mode:0o500});
 fs.chmodSync(file,0o500);
}

/** One case as createCases wants it. body fills v and gives MISSED when the moment was not hit. The line of the
 * case is written also when the body throws, with WRONG and the values that were reached. A WRONG line ends with
 * its reason, because the fault line of the stage holds only the first one.
 */
export function lined({stage,key,build,judge,body}){
 return async world=>{
  const v={word:'WRONG'};
  try{
   if(await body(world,v)==='MISSED'){
    v.word='MISSED';
    return {word:v.word,values:v};
   }
   const verdict=judge(v);
   v.word=verdict==='NONE'?'OK':'WRONG';
   if(verdict!=='NONE')v.why=verdict;
   return {word:v.word,code:verdict,values:v,message:build(v)};
  }catch(error){
   v.why=typeof error?.code==='string'?error.code:'EXCEPTION';
   throw error;
  }finally{
   stage.values[key]=caseLine(key,build(v),v.why);
   stage.update();
  }
 };
}

/** The limit of one wait: never past the last minute of the driver, so a wait ends before the driver is stopped. */
const within=(ctx,limitMs)=>Math.max(1000,Math.min(limitMs,(ctx.left?.()??Infinity)-60000));

/** A part of a case that may throw. The job is then read once more, so the line of the case holds the end that was
 * found. A read that fails leaves the values as they are; the first error stays the one of the case.
 */
async function orRead(world,key,fill,part){
 try{return await part();}
 catch(error){
  try{await fill((await world.facts(key)).facts);}catch{}
  throw error;
 }
}

/** Units of the start test that the watch saw first at or after since. */
export const startUnitsSeen=(units,since)=>
 units.filter(unit=>unit.name.startsWith(START_UNIT)&&unit.from>=since);

/** The units that are left: those that the manager lists, or those that still hold a process, what is more. */
async function liveUnits(ctx,world,seen){
 const listed=(await world.settledUnits()).length;
 let alive=0;
 for(const unit of seen)if((await ctx.processes(ctx.cgroupRoot,unit.name)).length)alive++;
 return Math.max(listed,alive);
}

/** One start test that must refuse, with what it left. overlay changes settings of this run only. */
async function refusalRun(ctx,world,v,overlay){
 const since=ctx.clock();
 const run=await world.startTest({env:overlay});
 const report=run.report;
 v.fault=run.timedOut?'PROGRAM_TIMEOUT':report?null:'NO_OUTPUT';
 v.exit=run.exit;
 v.refusal=report?.refusal??null;
 v.tries=report?.tries?.length;
 v.tryCode=report?.tries?.at(-1)?.code;
 v.countsEqual=report?.counts_equal??undefined;
 await world.watch.tick();
 const seen=startUnitsSeen(world.watch.units(),since);
 v.seen=seen.length;
 v.units=await liveUnits(ctx,world,seen);
 const counts=world.left();
 v.ready=counts.ready;
 v.pendFiles=counts.pendFiles;
 v.other=leftSum(counts)-counts.ready-counts.pendFiles;
 return report;
}

export async function diskCase(ctx,world,v){
 await world.plan();
 const other=ctx.otherDisk(world.device);
 if(!other)throw fault('NO_SECOND_DISK');
 const file=path.join(world.dir,'io-controls-other.json');
 fs.writeFileSync(file,JSON.stringify(ioControls(other)),{mode:0o600});
 const report=await refusalRun(ctx,world,v,{QUANT_IO_CONTROLS_FILE:file});
 // The code of the refusal is also that of a filesystem that cannot be read (io-controls.js:64-74).
 v.cause=report?.tries?.at(-1)?.cause??null;
}

export async function lateCase(ctx,world,v){
 await world.plan();
 const late=path.join(world.dir,'start','python-late');
 writeProgram(late,lateStartText(world.startFile));
 // The shell and sleep are read once outside a unit, so no disk line of the unit appears while it waits.
 await ctx.tools.must('CACHE_FILL_FAILED','/bin/sh',['-c',':']);
 await ctx.tools.must('CACHE_FILL_FAILED','/usr/bin/sleep',['0']);
 await refusalRun(ctx,world,v,{QUANT_RESEARCH_PYTHON:late});
}

export async function unprovenCase(ctx,world,v){
 await world.plan();
 const shim=path.join(world.dir,'shim');
 writeProgram(path.join(shim,'systemctl'),SHIM_TEXT);
 await refusalRun(ctx,world,v,{PATH:shim+':'+ctx.env.PATH});
 // The line holds what stayed. Then the two files go by their exact names; a rest fails the case.
 removeNamed(world.storageRoot,storageView(world.storageRoot),world.before);
 if(leftSum(world.left()))throw fault('LEFTOVER_WRONG');
}

/** A submitted job with a new request key, or the code of the refusal of SUBMIT. */
function requireSubmit(sent,planHash){
 const verdict=judgeSubmit(sent,planHash);
 if(verdict!=='NONE')throw fault(verdict,{log:tellingLines(sent.stderr)});
}

async function submit(world){
 const {planHash}=await world.plan();
 const key='rehearsal-'+randomUUID();
 const sent=await world.send('SUBMIT',key).done;
 requireSubmit(sent,planHash);
 return {key,runId:sent.report.run_id};
}

async function requireWorker(world){
 if((await world.showWorker()).ActiveState!=='active')throw fault('WORKER_DIED');
}

/** Waits until the facts fit. A worker that is meant to run and does not is named at once. */
function waitFacts(ctx,world,key,fits,{limitMs,everyMs,code}){
 return waitFor(async()=>{
  const {facts}=await world.facts(key);
  if(facts&&fits(facts))return facts;
  if(world.workerUp)await requireWorker(world);
  return null;
 },{limitMs:within(ctx,limitMs),everyMs,code});
}

const waitFinal=(ctx,world,key,limitMs,everyMs=READ_EVERY_MS)=>
 waitFacts(ctx,world,key,jobFinal,{limitMs,everyMs,code:'JOB_TIMEOUT'});

/** The first row that fits, or ended:true when the job came to its end before that. */
function waitRow(ctx,world,key,fits,{limitMs,code}){
 return waitFor(async()=>{
  const row=await world.now(key);
  if(!row)return null;
  if(fits(row))return {row,ended:false};
  return ENDED.includes(row.job)?{row,ended:true}:null;
 },{limitMs:within(ctx,limitMs),code});
}

async function ensureWorker(world){
 if(!world.workerUp)await world.startWorker();
}

/** The names that are in after and not in before, of the storage folder and of its record folder. */
function addedEntries(before,after){
 return ['names','records'].flatMap(list=>{
  const old=new Set(before[list].map(entry=>entry.name));
  return after[list].filter(entry=>!old.has(entry.name)).map(entry=>list+'/'+entry.name);
 });
}

/** The start test with its kept leftovers beside the live worker, judged as in stage B. */
async function keptStart(ctx,world,v,kept,planHash){
 const run=await world.startTest({kept});
 v.exit=run.exit;
 v.start=run.report?barValue(run.report).slice(4):undefined;
 v.tries=run.report?.tries?.length;
 v.verdict=judgeStart(run,'S');
 v.hashEqual=run.report?.plan?.contract_hash===planHash;
 // After a state that is not known no job follows.
 if(v.verdict!=='NONE')throw fault(v.verdict,{log:tellingLines(run.stderr)});
}

async function keptJob(ctx,world,v){
 const {key}=await submit(world);
 const fill=facts=>{
  v.job=facts.job_status;
  v.found=facts.foundation_status;
  v.attempts=facts.attempts;
  v.steps=facts.steps;
  v.ms=facts.updated_at-facts.created_at;
 };
 fill(await orRead(world,key,fill,()=>waitFinal(ctx,world,key,300000)));
}

export async function keptCase(ctx,world,v){
 const opened=world.before;
 const left=writeKeptLeftovers(world.storageRoot);
 try{
  // What the leftovers are is no leftover of this case, so the counts start after them.
  world.before=storageView(world.storageRoot);
  const written=addedEntries(opened,world.before);
  const {planHash}=await world.plan();
  v.lock=(await world.startWorker({locks:['NOT_NEEDED']})).lock;
  await keptStart(ctx,world,v,left.kept,planHash);
  await keptJob(ctx,world,v);
  // The release also cleans when the worker stops (process-supervisor.js:182 and 191-200), so it stops first.
  const stopped=await world.stopWorker();
  const delta=world.left();
  v.dirs=delta.dirs;
  v.atr=delta.atr;
  v.other=delta.other;
  v.left=leftSum(delta);
  const present=new Set(addedEntries(opened,storageView(world.storageRoot)));
  v.kept=written.length===4&&written.every(name=>present.has(name));
  if(stopped.state==='active')throw fault('WORKER_STILL_ACTIVE');
  if(stopped.units)throw fault('UNITS_LEFT');
 }finally{
  left.remove();
  world.before=opened;
 }
}

/** The blocks of the finished candidates from the rows of one job. */
async function rowBlocksOf(world,runId){
 const chunks=(await world.reader.db.query(CHUNK_ROWS,[runId])).rows;
 const [found]=(await world.reader.db.query(CHUNK_BARS,[runId])).rows;
 return rowBlocks(chunks,found?.chunk_bars);
}

async function pauseFigures(ctx,world,v,{runId,facts,badBefore,since}){
 v.job=facts.job_status;
 v.phase=facts.phase;
 v.found=facts.foundation_status;
 v.jobAttempts=facts.job_attempts;
 v.attempts=facts.attempts;
 v.evaluations=facts.evaluations;
 v.steps=facts.steps;
 v.chunks=facts.chunks;
 v.unitRows=facts.chunks_with_unit;
 v.auditQueued=facts.audit_queued;
 v.auditPrepared=facts.audit_prepared;
 v.auditFinished=facts.audit_finished;
 v.jobMs=facts.updated_at-facts.created_at;
 v.used=facts.used_ms;
 v.rest=v.jobMs-v.used;
 v.bad=world.health.bad()-badBefore;
 v.rowBlocks=await rowBlocksOf(world,runId);
 v.watched=blockFigures(world.watch.units(),{runId,since}).blocks;
 v.unitMax=world.watch.peak();
 // What a pause inside a block may leave behind: its unit, its readiness file and its record.
 v.units=(await world.settledUnits()).length;
 v.left=leftSum(world.left());
}

/** One bad health answer while the job runs: only the heartbeat asks then, so the answer goes to it. */
export async function pauseCase(ctx,world,v){
 await ensureWorker(world);
 await world.plan();
 world.watch.reset();
 const since=ctx.clock();
 const {key,runId}=await submit(world);
 const badBefore=world.health.bad();
 const figures=facts=>pauseFigures(ctx,world,v,{runId,facts,badBefore,since});
 return orRead(world,key,figures,async()=>{
  const first=await waitRow(ctx,world,key,row=>row.steps>=1,{limitMs:60000,code:'JOB_TIMEOUT'});
  if(first.ended)return 'MISSED';
  world.health.failNext(1);
  const paused=await waitRow(ctx,world,key,row=>row.found==='PAUSED',{limitMs:20000,code:'PAUSE_NOT_SEEN'});
  if(paused.ended)return 'MISSED';
  const at=ctx.clock();
  await waitFacts(ctx,world,key,facts=>facts.foundation_status==='RUNNING'&&facts.attempts===2,
   {limitMs:30000,everyMs:100,code:'ENDED_OTHERWISE'});
  v.pauseMs=ctx.clock()-at;
  await figures(await waitFinal(ctx,world,key,300000));
 });
}

/** Reads the paused row every second. heldMs is how long it stayed the same; the health page is still asked. A read
 * that only met a lock says nothing about the row.
 */
async function holdPaused(ctx,world,v,key){
 const first=await waitFacts(ctx,world,key,facts=>facts.foundation_status==='PAUSED',
  {limitMs:3000,everyMs:100,code:'PAUSE_NOT_SEEN'});
 const asked=world.health.asked(),from=ctx.clock();
 v.job=first.job_status;
 v.attempts=first.attempts;
 v.heldMs=0;
 const same=JSON.stringify(first);
 while(ctx.clock()-from<HOLD_MS){
  await ctx.sleep(1000);
  const {facts,lockWait}=await world.facts(key);
  if(lockWait)continue;
  if(JSON.stringify(facts)!==same)break;
  v.heldMs=ctx.clock()-from;
 }
 v.asked=world.health.asked()-asked;
}

async function cancelPaused(ctx,world,v,key){
 const at=ctx.clock();
 const sent=await world.send('CANCEL',key,{timeoutMs:60000}).done;
 v.ms=ctx.clock()-at;
 v.cancelExit=sent.exit;
 v.cancelOutcome=sent.report?.outcome;
 const {facts}=await world.facts(key);
 v.afterJob=facts?.job_status;
 v.afterFound=facts?.foundation_status;
 v.stop=facts?.stop_reason;
 v.unitRows=facts?.chunks_with_unit;
 v.units=(await world.settledUnits()).length;
 v.left=leftSum(world.left());
}

export async function pauseLateCase(ctx,world,v){
 await ensureWorker(world);
 const {key}=await submit(world);
 // Only what the case has not read itself.
 const fill=facts=>{
  v.seen??=facts.foundation_status;
  v.job??=facts.job_status;
  v.attempts??=facts.attempts;
 };
 const busy=await orRead(world,key,fill,()=>
  waitRow(ctx,world,key,row=>row.steps>=1||row.next_bar>=1000,{limitMs:60000,code:'JOB_TIMEOUT'}));
 if(busy.ended)return 'MISSED';
 world.health.set(false);
 try{
  await orRead(world,key,fill,async()=>{
   const paused=await waitRow(ctx,world,key,row=>row.found==='PAUSED',{limitMs:20000,code:'PAUSE_NOT_SEEN'});
   if(paused.ended)throw fault('PAUSE_NOT_SEEN');
   v.seen=paused.row.found;
   await holdPaused(ctx,world,v,key);
   await cancelPaused(ctx,world,v,key);
  });
 }finally{world.health.set(true);}
}

/** The units of the job blocks, in the order of their start. */
const jobUnits=(world,runId)=>world.watch.units()
 .filter(unit=>unit.name.startsWith('robot-quant-'+runId+'-')).sort((a,b)=>a.from-b.from);

const loadedMs=unit=>unit&&unit.to!==null?unit.to-unit.from:undefined;

/** How the first block ends: FIRST, FAILED or PAUSED. It fills job: claimedAt is when the row was first seen as
 * RUNNING, pausedBy the stop reason that was read while the row was STOPPING. A PAUSED row holds no reason any
 * more (quant-foundation-scheduler.js:311 and 320-321).
 */
function coldEnd(ctx,world,job,refused){
 return waitFor(async()=>{
  refused();
  const row=await world.now(job.key);
  if(!row)return null;
  if(row.found==='RUNNING')job.claimedAt??=ctx.clock();
  if(row.found==='STOPPING'&&row.stop)job.pausedBy=row.stop;
  if(row.next_bar>0||row.steps>=1)return 'FIRST';
  if(row.found==='PAUSED')return 'PAUSED';
  return ENDED.includes(row.job)?'FAILED':null;
 },{limitMs:within(ctx,COLD_LIMIT_MS),everyMs:50,code:'ENDED_OTHERWISE'});
}

/** SUBMIT runs beside the look at the rows, because the first block can start while the program still ends. */
async function coldSubmit(ctx,world,job){
 const {planHash}=await world.plan();
 let answer=null;
 const done=world.send('SUBMIT',job.key).done.then(result=>{
  job.runId=result.report?.run_id;
  return answer=result;
 });
 job.end=await coldEnd(ctx,world,job,()=>{if(answer)requireSubmit(answer,planHash);});
 requireSubmit(await done,planHash);
}

/** The rows of the job. CODE is the reason of a pause, else the diagnostic of the job: a job that was well until
 * CANCEL has none. It is read for every end, because a job can also fail after its first block
 * (quant-research-foundation.js:548).
 */
function coldFacts(v,job,facts){
 v.afterJob=facts.job_status;
 v.afterFound=facts.foundation_status;
 v.code=job.end==='PAUSED'?job.pausedBy:facts.job_diagnostic??(job.end==='FIRST'?'NONE':undefined);
}

function coldTimes(world,v,{runId,claimedAt}){
 const [first,second]=runId?jobUnits(world,runId):[];
 v.prepMs=first&&claimedAt!==undefined?first.from-claimedAt:undefined;
 v.firstMs=loadedMs(first);
 v.secondMs=loadedMs(second);
}

async function coldAfter(ctx,world,v,job){
 if(job.end==='FIRST')await waitFor(async()=>{
  const {facts}=await world.facts(job.key);
  return jobUnits(world,job.runId).filter(unit=>unit.to!==null).length>=2||(facts&&jobFinal(facts));
 },{limitMs:within(ctx,60000),code:'ENDED_OTHERWISE'});
 if(job.end!=='FAILED')await world.send('CANCEL',job.key).done;
 coldFacts(v,job,await waitFinal(ctx,world,job.key,60000,500));
}

/** A start test as on the server, then the page cache is dropped and the job is submitted. */
export async function coldCase(ctx,world,v){
 await ensureWorker(world);
 await world.plan();
 const warm=await world.startTest();
 const verdict=judgeStart(warm,'S');
 // A warm value that was not seen is no fault of a case that only warms the files.
 if(!['NONE','MEASUREMENT_MISSING'].includes(verdict))throw fault(verdict,{log:tellingLines(warm.stderr)});
 await ctx.tools.must('DROP_FAILED','sync',[]);
 await ctx.tools.must('DROP_FAILED','sudo',['-n','sysctl','-w','vm.drop_caches=3']);
 world.watch.reset();
 const job={key:'rehearsal-'+randomUUID()};
 const fill=facts=>{
  coldTimes(world,v,job);
  if(facts)coldFacts(v,job,facts);
 };
 await orRead(world,job.key,fill,async()=>{
  await coldSubmit(ctx,world,job);
  v.end=job.end;
  await coldAfter(ctx,world,v,job);
 });
 coldTimes(world,v,job);
 // The last case: the worker stops before the count, so what its stop leaves or removes is seen.
 const stopped=await world.stopWorker();
 v.units=stopped.units||(await world.settledUnits()).length;
 v.left=leftSum(world.left());
 if(stopped.state==='active')throw fault('WORKER_STILL_ACTIVE');
}

/** The cases in their order, with the time that each one needs. close: the world is closed after it. */
export const PLAN_C2=Object.freeze([
 {name:'DISK',needMs:60000,body:diskCase,build:refusalValue,judge:v=>judgeRefusal(v,REFUSALS.DISK)},
 {name:'LATE',needMs:60000,body:lateCase,build:refusalValue,judge:v=>judgeRefusal(v,REFUSALS.LATE)},
 {name:'UNPROVEN',needMs:60000,body:unprovenCase,build:refusalValue,judge:v=>judgeRefusal(v,REFUSALS.UNPROVEN),
  close:true},
 {name:'KEPT',needMs:360000,body:keptCase,build:keptCaseValue,judge:judgeKeptCase,close:true},
 {name:'PAUSE',needMs:360000,body:pauseCase,build:pauseValue,judge:judgePause},
 {name:'PAUSE_LATE',needMs:140000,body:pauseLateCase,build:pauseLateValue,judge:judgePauseLate},
 {name:'COLD',needMs:260000,body:coldCase,build:coldCaseValue,judge:judgeColdCase}
].map(Object.freeze));

/** The clean proof of the world after a case. createCases replaces a world that is not clean, and every drop
 * removes leftovers by name, so what a case left is recorded here first (packet, rules 2 and 7). Every case of
 * this stage ends with nothing left: UNPROVEN removes its two files itself.
 */
async function proveClean(stage,cases){
 const world=cases.current();
 if(!world)return;
 let state;
 try{state=await world.clean({worker:world.workerUp});}
 catch(error){state=typeof error?.code==='string'?error.code:'EXCEPTION';}
 if(state!==true)stage.record(fault(state));
}

export async function runPlan(ctx,stage,cases,plan=PLAN_C2){
 for(const {name,needMs,body,build,judge,close} of plan){
  await cases.run(name,needMs,lined({stage,key:'RH_C2_'+name,build,judge,body:(world,v)=>body(ctx,world,v)}));
  await proveClean(stage,cases);
  if(close)await cases.drop();
 }
}

async function databaseNames(release,url){
 const reader=await openReader({release,url});
 try{return (await reader.db.query(DATABASE_NAMES)).rows.map(row=>row.datname);}
 finally{await reader.close();}
}

/** After all worlds are closed. The databases are those that are new since the start of this stage. */
async function endFigures(ctx,{release,packages,packagePyc,databases,cases}){
 const {tools,env}=ctx;
 const shown=await tools.run('systemctl',['--user','show',WORKER_UNIT,'--property=ActiveState'],{timeoutMs:15000});
 const now=await databaseNames(release,env.TEST_DATABASE_URL);
 return {units:(await tools.researchUnits()).length,worker:parseShow(shown.stdout).ActiveState,
  left:cases?.lastLeft()??undefined,databases:now.filter(name=>!databases.includes(name)).length,
  source:tools.sourceClean(await tools.checkSource(release,packages),packagePyc)};
}

/** Stage C2. tools: the child process and release checks of run.mjs. It ends the process: exit 0 means PASS. */
export async function stageC2(env,tools){
 const {checkSource,requireSource,failure}=tools;
 const needed=['SMALL_RUN_RELEASE','TEST_DATABASE_URL','RUNNER_TEMP','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS'];
 let cases=null;
 const tail=()=>{
  const {ok,wrong,missed}=cases?.counts()??{ok:0,wrong:0,missed:0};
  return ',OK:'+ok+',WRONG:'+wrong+',MISSED:'+missed;
 };
 const stage=createStage({name:'C2',steps:STEPS_C2,limitMs:DRIVER_LIMIT_MS,env,tools,tail});
 const {base,packages,begin,record}=stage;
 let release=null,packagePyc=null,databases=null;
 const ctx={env,tools,clock:Date.now,sleep,otherDisk,processes:unitProcesses,cgroupRoot:'',left:stage.left};

 try{
  if(needed.some(name=>!env[name]))throw failure('ENVIRONMENT');
  release=fs.realpathSync(env.SMALL_RUN_RELEASE);
  const uid=process.getuid();
  ctx.cgroupRoot='/sys/fs/cgroup/user.slice/user-'+uid+'.slice/user@'+uid+'.service';
  const decision=tailText(path.join(base,'start-file'),16).trim();
  if(!['S','C'].includes(decision))throw failure('START_FILE_MISSING');
  stage.setFile(decision);

  begin('SOURCE');
  const source=await checkSource(release,packages);
  requireSource(source);
  packagePyc=source.packagePyc;
  databases=await databaseNames(release,env.TEST_DATABASE_URL);

  cases=createCases({stage,open:n=>openStageWorld({stage,tools,env,release,decision,folder:'w'+n})});
  begin('WORLD');
  await cases.world();
  await runPlan(ctx,stage,cases);
 }catch(error){record(error);}

 begin('END');
 try{await cases?.drop();}catch(error){record(error);}
 if(databases){
  try{
   begin('CLEANUP');
   const end=await endFigures(ctx,{release,packages,packagePyc,databases,cases});
   stage.values.RH_C2_CLEAN=endValue(end);
   const verdict=judgeEnd(end);
   if(verdict!=='NONE')throw failure(verdict,{message:stage.values.RH_C2_CLEAN});
  }catch(error){record(error);}
 }
 // A case without a verdict has its own fault; this holds also when none was recorded.
 if(!stage.first()&&cases?.counts().ok!==CASES_C2.length)record(failure('CASE_WRONG'));
 stage.finish();
}
