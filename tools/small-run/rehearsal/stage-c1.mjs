// Stage C1 of the Linux rehearsal: the ends of a job that the lanes of the small run may meet.
// Design: docs/design/small-research-run/linux-rehearsal.md, section 6. Nothing here is a permission.
//
// run.mjs calls stageC1 on a disposable Linux machine only. The frame of the stage, the worlds and the order of the
// cases are in stage-tools.mjs, the lines and judges in lines-c1.mjs. Only the outer world is disturbed: a gate in
// front of the database, signals to processes, the health page and the worker unit. No program text changes.
// World 1: LOST_BEFORE, IDLE_QUEUED, WAIT, EXISTING, LOST_AFTER. World 2: the three CANCEL cases, IDLE_PAUSED and
// STOP. World 3: KILLED and IDLE_RUNNING. A job does not skip its data set phase when the folder exists, so a second
// job in one world behaves as the first one.
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {COUNT_FACTS_SQL,JOB_FACTS_SQL,parseCountFacts,parseJobFacts} from '../job-facts.mjs';
import {JOB_STATES,KEYS,judgeSubmit,leftSum,tellingLines} from './lines.mjs';
import {CASES_C1,STEPS_C1,answerWord,c1Lines,differentFields,factsFromRows,figuresOf,holdsNoId,judgeCancelBefore,
 judgeCancelBetween,judgeCancelInside,judgeExisting,judgeIdlePaused,judgeIdleQueued,judgeIdleRunning,judgeKilled,
 judgeLostAfter,judgeLostBefore,judgeSql,judgeStopCase,judgeWait,lineKeyOf,numbersAreNumbers,stopWord,
 wordOf} from './lines-c1.mjs';
import {READ_EVERY_MS,createCases,createStage,databaseGate,openStageWorld,sleep,tailText,unitProcesses,
 waitFor} from './stage-tools.mjs';

// Below the 25 minutes of the workflow step, so the driver can still stop the worker and write its lines.
const DRIVER_LIMIT_MS=1440000;
/** The waits of each case together. A case does not start when less than this and 60 s is left. */
export const NEEDS=Object.freeze({LOST_BEFORE:90000,IDLE_QUEUED:90000,WAIT:340000,EXISTING:60000,LOST_AFTER:340000,
 SQL:10000,CANCEL_BEFORE:130000,CANCEL_INSIDE:130000,CANCEL_BETWEEN:130000,IDLE_PAUSED:150000,STOP:170000,
 KILLED:200000,IDLE_RUNNING:220000});

const COMMIT_MARK='COMMIT\0';
const BEGIN_MARK='BEGIN ISOLATION LEVEL SERIALIZABLE';
const LOCK_MARK='LOCK TABLE quant_foundation_scheduler';
const WAITING_SQL='SELECT count(*)::int AS n FROM pg_locks l JOIN pg_class c ON c.oid=l.relation '+
 "WHERE NOT l.granted AND c.relname='quant_foundation_scheduler'";

const userRoot=()=>'/sys/fs/cgroup/user.slice/user-'+process.getuid()+'.slice/user@'+process.getuid()+'.service';
/** The outer tools of the cases. The tests replace them. */
export const DEPS=Object.freeze({gate:databaseGate,processes:name=>unitProcesses(userRoot(),name),
 kill:pid=>process.kill(pid,'SIGKILL'),sleep,now:Date.now});

const fault=(code,{message=code,log=[]}={})=>Object.assign(new Error(message),{code,log});
/** A wait that ran out has its own code, and only that code means that the moment did not come. Another error of the
 * wait, such as a failed read, stays the reason of the case.
 */
export const orMissed=(waiting,code,value=false)=>waiting.catch(error=>{
 if(error?.code===code)return value;
 throw error;
});
const newKey=()=>'rehearsal-'+randomUUID();
const answerLines=text=>String(text).split('\n').filter(Boolean).length;
const isFinal=facts=>!!facts&&JOB_STATES.slice(2).includes(facts.job_status)&&
 ['CANCELLED','SUCCEEDED'].includes(facts.foundation_status);

/** The facts of one job; a lock wait of the read is tried again for about 2 s. */
async function readFacts(ctx,world,key){
 for(let attempt=0;;attempt++){
  const read=await world.facts(key);
  if(!read.lockWait||attempt>=20)return read.facts;
  await ctx.deps.sleep(100);
 }
}

/** The two reads of job-facts.mjs and the single tables, in one snapshot. ms is the slowest of the two. */
async function readSqlRows(world,key){
 const {db}=world.reader;
 return db.transaction(async()=>{
  const query=async(sql,params)=>(await db.query(sql,params)).rows;
  await query('SET TRANSACTION READ ONLY');
  let asked=Date.now();
  const rows=await query(JOB_FACTS_SQL,[key]),jobMs=Date.now()-asked;
  asked=Date.now();
  const counted=await query(COUNT_FACTS_SQL),countMs=Date.now()-asked;
  const [job]=await query('SELECT * FROM quant_jobs WHERE idempotency_key=$1',[key]);
  const of=async(table,column,value)=>job?query('SELECT * FROM '+table+' WHERE '+column+'=$1',[value]):[];
  const [link]=await of('quant_research_foundation','run_id',job?.run_id);
  const [found]=link?await query('SELECT * FROM quant_foundation_jobs WHERE job_id=$1',[link.job_id]):[];
  const direct={job:job??null,link,found,steps:await of('quant_job_steps','run_id',job?.run_id),
   chunks:await of('quant_research_chunks','run_id',job?.run_id),audit:await of('audit','trade_id',job?.run_id)};
  return {rows,counted,direct,counts:JSON.parse(await world.reader.counts()),ms:Math.max(jobMs,countMs)};
 },{isolation:'REPEATABLE READ'});
}

/** One part of the SQL case: ZERO, OPEN, DONE or CANCELLED. A fault is kept for the SQL case, not for this case. */
async function sqlPart(ctx,world,key,part){
 const sql=ctx.sql;
 try{
  const read=await readSqlRows(world,key),facts=parseJobFacts(read.rows);
  const different=differentFields(facts,factsFromRows(read.direct));
  sql[part]=different.length===0;
  if(different.length)sql.error??=part+' differs '+different.join(' ');
  sql.numbers=(sql.numbers??true)&&numbersAreNumbers(facts)&&holdsNoId(facts,read.direct);
  sql.maxMs=Math.max(sql.maxMs??0,read.ms);
  if(part==='zero'||part==='done'){
   const counted=parseCountFacts(read.counted);
   sql.counts=(sql.counts??true)&&Object.keys(counted).every(name=>counted[name]===read.counts[name]);
  }
 }catch(error){
  sql[part]=false;
  sql.error??=part+' '+String(error.code)+' '+String(error.message);
 }
}

const ensureWorker=async world=>{if(!world.workerUp)await world.startWorker();};

/** SUBMIT of one new key, which must store a new job with the contract hash of PLAN. */
async function submit(world,key){
 const {planHash}=await world.plan();
 const run=await world.send('SUBMIT',key).done;
 const verdict=judgeSubmit(run,planHash);
 if(verdict!=='NONE')throw fault(verdict,{message:'submit exit '+run.exit+' sqlstate '+run.report?.sqlstate,
  log:tellingLines(run.stderr)});
 return run.report;
}

/** CANCEL, or the wait for a CANCEL that was sent before, with the time from from to its end. */
async function cancel(ctx,world,key,{sent,from=ctx.deps.now(),...options}={}){
 const result=await (sent??world.send('CANCEL',key,options)).done;
 return {result,ms:ctx.deps.now()-from};
}

/** What a CANCEL left: its answer, the rows, the leftovers and the research units. */
async function cancelFigures(ctx,world,key,{result,ms}){
 const units=(await world.settledUnits()).length;
 const facts=await readFacts(ctx,world,key);
 return {exit:result.exit,answer:answerWord(result.report),...figuresOf(facts),left:leftSum(world.left()),units,ms};
}

async function withGate(ctx,world,text,hold,body){
 const gate=await ctx.deps.gate({url:world.db.databaseUrl,text,hold});
 try{return await body(gate);}
 finally{await gate.close();}
}

/** The result of a judged case. Its line is the message of the fault line when the case is not as wanted. */
function judged(ctx,name,values,result,{log=[],keep=false}={}){
 const word=wordOf(result);
 ctx.record[name]={...values,word};
 return {word,code:result,values,log,keep,message:c1Lines(ctx.record)[lineKeyOf(name)]};
}

/** Reads the job every 5 s until both rows are final. A dead worker or the limit ends the wait with a fault. */
async function followJob(ctx,world,key,{limitMs=300000,onRead}={}){
 const until=ctx.deps.now()+limitMs,seen={facts:null,reads:0,lockWaits:0,readMax:0};
 for(;;){
  const read=await world.facts(key);
  seen.reads++;
  seen.readMax=Math.max(seen.readMax,read.ms);
  if(read.lockWait)seen.lockWaits++;
  else seen.facts=read.facts;
  await onRead?.(seen.facts);
  if(isFinal(seen.facts))return seen;
  if((await world.showWorker()).ActiveState!=='active')return {...seen,fault:'WORKER_DIED'};
  if(ctx.deps.now()>=until)return {...seen,fault:'JOB_TIMEOUT'};
  await ctx.deps.sleep(READ_EVERY_MS);
 }
}

const jobSteps=(world,key)=>async()=>(await world.now(key))?.steps>=1;

async function lostBefore(ctx,world){
 const key=newKey();
 await world.plan();
 const before=await world.reader.counts();
 await sqlPart(ctx,world,key,'zero');
 const seen=await withGate(ctx,world,COMMIT_MARK,'REQUEST',async gate=>{
  const sent=world.send('SUBMIT',key,{url:gate.url});
  let cancelling=null;
  try{
   await gate.held(30000);
   sent.child.kill('SIGKILL');
   const killed=await sent.done;
   // An empty read is no proof while the old session lives: the server still holds the whole transaction.
   const rows=await readFacts(ctx,world,key)?1:0;
   cancelling=world.send('CANCEL',key,{timeoutMs:60000});
   // The judge reads the lock retries of CANCEL, so a lock wait that was not seen here is not a fault yet.
   await orMissed(waitFor(async()=>(await world.reader.db.query(WAITING_SQL)).rows[0].n>0,
    {limitMs:10000,everyMs:50,code:'CANCEL_WRONG'}),'CANCEL_WRONG');
   await ctx.deps.sleep(1500);
   gate.drop();
   const answered=await cancelling.done;
   return {lines:answerLines(killed.stdout),rows,cancelExit:answered.exit,refusal:answered.report?.refusal,
    waits:answered.report?.retries?.lock,log:tellingLines(answered.stderr)};
  }finally{
   sent.child.kill('SIGKILL');
   cancelling?.child.kill('SIGKILL');
  }
 });
 const {log,...values}={...seen,countsEqual:await world.reader.counts()===before,
  units:(await world.settledUnits()).length,left:leftSum(world.left())};
 return judged(ctx,'LOST_BEFORE',values,judgeLostBefore(values),{log});
}

async function idleQueued(ctx,world){
 const key=newKey();
 await world.plan();
 if(world.workerUp)await world.stopWorker();
 await submit(world,key);
 const row=await world.now(key);
 const sent=await cancel(ctx,world,key,{timeoutMs:60000});
 const values={queued:row?.job==='QUEUED'&&row.found==='QUEUED',...await cancelFigures(ctx,world,key,sent)};
 await sqlPart(ctx,world,key,'cancelled');
 return judged(ctx,'IDLE_QUEUED',values,judgeIdleQueued(values),{log:tellingLines(sent.result.stderr)});
}

async function waitCase(ctx,world){
 const key=newKey();
 await world.plan();
 await ensureWorker(world);
 const report=await submit(world,key);
 let open=false;
 const seen=await followJob(ctx,world,key,{onRead:async facts=>{
  if(open||facts?.job_status!=='RUNNING'||!(facts.steps>=1))return;
  open=true;
  await sqlPart(ctx,world,key,'open');
 }});
 // A job that did not end has no done part: the SQL line says NA for it.
 if(isFinal(seen.facts))await sqlPart(ctx,world,key,'done');
 const values={...figuresOf(seen.facts),reads:seen.reads,lockWaits:seen.lockWaits,readMax:seen.readMax,
  fault:seen.fault,units:(await world.settledUnits()).length,left:leftSum(world.left())};
 const result=judgeWait(values);
 if(result==='NONE')ctx.wait={world,key,runId:report.run_id};
 return judged(ctx,'WAIT',values,result);
}

async function existingCase(ctx,world){
 await world.plan();
 await ensureWorker(world);
 let {key,runId}=ctx.wait?.world===world?ctx.wait:{key:null,runId:null};
 // Without the job of WAIT the case stores its own job and cancels it, then repeats SUBMIT.
 if(!key){
  key=newKey();
  runId=(await submit(world,key)).run_id;
  await cancel(ctx,world,key,{timeoutMs:90000});
 }
 const counts=await world.reader.counts(),facts=await readFacts(ctx,world,key);
 const asked=ctx.deps.now();
 const again=await world.send('SUBMIT',key,{timeoutMs:130000}).done;
 const ms=ctx.deps.now()-asked;
 const values={exit:again.exit,outcome:again.report?.outcome,run:again.report?.run_id===runId,
  facts:JSON.stringify(await readFacts(ctx,world,key))===JSON.stringify(facts),
  counts:await world.reader.counts()===counts,units:(await world.settledUnits()).length,left:leftSum(world.left()),
  ms};
 return judged(ctx,'EXISTING',values,judgeExisting(values),{log:tellingLines(again.stderr)});
}

async function lostAfter(ctx,world){
 const key=newKey();
 await world.plan();
 await ensureWorker(world);
 const stored=await withGate(ctx,world,COMMIT_MARK,'ANSWER',async gate=>{
  const sent=world.send('SUBMIT',key,{url:gate.url});
  try{
   await gate.held(30000);
   // The commit is done on the server; the client does not know it.
   const row=await orMissed(waitFor(()=>readFacts(ctx,world,key),{limitMs:5000,code:'ENDED_OTHERWISE'}),
    'ENDED_OTHERWISE',null);
   sent.child.kill('SIGKILL');
   return {lines:answerLines((await sent.done).stdout),rows:row?1:0};
  }finally{sent.child.kill('SIGKILL');}
 });
 const seen=stored.rows?await followJob(ctx,world,key):{facts:null};
 const facts=figuresOf(seen.facts);
 const values={...stored,...facts,ms:facts.jobMs,fault:seen.fault,units:(await world.settledUnits()).length,
  left:leftSum(world.left())};
 return judged(ctx,'LOST_AFTER',values,judgeLostAfter(values));
}

async function sqlCase(ctx){
 const values={...ctx.sql};
 return judged(ctx,'SQL',values,judgeSql(values),{log:values.error?['Error: '+values.error]:[]});
}

/** The claim set the phase PREPARE and no candidate row is there, or the job went past that moment. */
const claimedOrPast=row=>!!row&&(row.steps>0||!!row.step_id||(row.found==='RUNNING'&&row.phase==='PREPARE'));

async function cancelBefore(ctx,world){
 const key=newKey();
 await world.plan();
 await ensureWorker(world);
 // Held at BEGIN, so no transaction is open and no server limit runs while the job is claimed.
 return withGate(ctx,world,BEGIN_MARK,'REQUEST',async gate=>{
  const sent=world.send('CANCEL',key,{url:gate.url,timeoutMs:90000});
  try{
   await gate.held(30000);
   const submitting=submit(world,key);
   submitting.catch(()=>{});
   const hit=await orMissed(waitFor(async()=>claimedOrPast(await world.now(key)),
    {limitMs:40000,everyMs:20,code:'MOMENT_MISSED'}),'MOMENT_MISSED');
   const from=ctx.deps.now();
   gate.release();
   const done=await cancel(ctx,world,key,{sent,from});
   await submitting;
   const values={...await cancelFigures(ctx,world,key,done),hit:!!hit};
   return judged(ctx,'CANCEL_BEFORE',values,judgeCancelBefore(values),{log:tellingLines(done.result.stderr)});
  }finally{sent.child.kill('SIGKILL');}
 });
}

const signalUnit=(world,unit,signal)=>world.systemctl(['kill','--kill-whom=all','--signal='+signal,unit]);

/** Whether every process of a unit is stopped, asked for about 200 ms. */
async function allStopped(ctx,unit){
 for(let look=0;look<20;look++){
  const found=await ctx.deps.processes(unit);
  if(found.length&&found.every(each=>each.state==='T'))return true;
  await ctx.deps.sleep(10);
 }
 return false;
}

/** Freezes the unit of a running block within 10 s, so the block cannot end by itself. null without one. */
export async function freezeUnit(ctx,world,key,limitMs=10000){
 const until=ctx.deps.now()+limitMs;
 while(ctx.deps.now()<until){
  const unit=(await world.now(key))?.unit_name;
  if(unit&&(await ctx.deps.processes(unit)).length){
   if((await signalUnit(world,unit,'STOP')).exit===0&&await allStopped(ctx,unit))return unit;
   await signalUnit(world,unit,'CONT');
  }
  await ctx.deps.sleep(10);
 }
 return null;
}

async function thaw(ctx,world,unit){
 if((await ctx.deps.processes(unit)).length)await signalUnit(world,unit,'CONT');
}

/** The held CANCEL is not sent: its client dies and the server side ends. */
async function abandon(sent,gate){
 sent.child.kill('SIGKILL');
 await sent.done;
 gate.drop();
}

/** A running job with a finished step and a CANCEL that waits before its table lock. */
async function withHeldCancel(ctx,world,body){
 const key=newKey();
 await world.plan();
 await ensureWorker(world);
 await submit(world,key);
 await waitFor(jobSteps(world,key),{limitMs:60000,code:'JOB_TIMEOUT'});
 return withGate(ctx,world,LOCK_MARK,'REQUEST',async gate=>{
  const sent=world.send('CANCEL',key,{url:gate.url,timeoutMs:90000});
  try{
   // The transaction is open here and the server ends an idle one after 20 s.
   await gate.held(15000);
   return await body({key,gate,sent});
  }finally{sent.child.kill('SIGKILL');}
 });
}

/** Releases the held CANCEL at once and judges what it left. */
async function releaseAndJudge(ctx,world,{key,gate,sent},name,judge,extra){
 const from=ctx.deps.now();
 gate.release();
 const done=await cancel(ctx,world,key,{sent,from});
 await extra?.();
 const values=await cancelFigures(ctx,world,key,done);
 return judged(ctx,name,values,judge(values),{log:tellingLines(done.result.stderr)});
}

async function cancelInside(ctx,world){
 return withHeldCancel(ctx,world,async held=>{
  const unit=await freezeUnit(ctx,world,held.key);
  if(!unit){
   await abandon(held.sent,held.gate);
   return judged(ctx,'CANCEL_INSIDE',{},'FREEZE_FAILED');
  }
  const gone=()=>orMissed(waitFor(async()=>!(await ctx.deps.processes(unit)).length,
   {limitMs:40000,code:'UNITS_LEFT'}),'UNITS_LEFT');
  try{return await releaseAndJudge(ctx,world,held,'CANCEL_INSIDE',judgeCancelInside,gone);}
  finally{await thaw(ctx,world,unit);}
 });
}

async function cancelBetween(ctx,world){
 return withHeldCancel(ctx,world,async held=>{
  let last=(await world.now(held.key)).steps;
  // Right after the commit of a whole candidate: one step more and no chunk row with a unit.
  const hit=await orMissed(waitFor(async()=>{
   const row=await world.now(held.key),between=row.steps>last&&!row.unit_name;
   last=row.steps;
   return between;
  },{limitMs:10000,everyMs:5,code:'MOMENT_MISSED'}),'MOMENT_MISSED');
  if(!hit){
   await abandon(held.sent,held.gate);
   return judged(ctx,'CANCEL_BETWEEN',{},'MOMENT_MISSED');
  }
  return releaseAndJudge(ctx,world,held,'CANCEL_BETWEEN',judgeCancelBetween);
 });
}

async function idlePaused(ctx,world){
 const key=newKey();
 await world.plan();
 await ensureWorker(world);
 await submit(world,key);
 await waitFor(async()=>{const row=await world.now(key);return !!row&&(row.next_bar>=1000||row.steps>=1);},
  {limitMs:60000,code:'JOB_TIMEOUT'});
 world.health.set(false);
 try{
  await waitFor(async()=>(await world.now(key))?.found==='PAUSED',{limitMs:20000,code:'PAUSE_NOT_SEEN'});
  const stopped=await world.stopWorker();
  const before=await readFacts(ctx,world,key);
  const sent=await cancel(ctx,world,key,{timeoutMs:60000});
  const values={...await cancelFigures(ctx,world,key,sent),workerState:stopped.state,workerResult:stopped.result,
   paused:before?.job_status==='RUNNING'&&before.foundation_status==='PAUSED'&&before.attempts===1};
  values.units+=stopped.units;
  return judged(ctx,'IDLE_PAUSED',values,judgeIdlePaused(values),{log:tellingLines(sent.result.stderr)});
 }finally{world.health.set(true);}
}

async function stopCase(ctx,world){
 const key=newKey();
 await world.plan();
 await ensureWorker(world);
 await submit(world,key);
 await waitFor(async()=>{
  const row=await world.now(key);
  return !!(row&&row.next_bar>=1000&&row.unit_name&&(await ctx.deps.processes(row.unit_name)).length);
 },{limitMs:60000,everyMs:10,code:'JOB_TIMEOUT'});
 const stopped=await world.stopWorker();
 const facts=await readFacts(ctx,world,key);
 const values={...figuresOf(facts),state:stopped.state,result:stopped.result,ms:stopped.ms,units:stopped.units,
  left:leftSum(world.left())};
 return judged(ctx,'STOP',values,judgeStopCase(values));
}

/** A block inside the supervised call: its readiness record is there, no storage lock and the unit has a process. */
async function killMoment(ctx,world,key){
 const row=await world.now(key);
 if(!(row?.next_bar>=1000&&row.unit_name))return null;
 const counts=world.left();
 if(!(counts.ready===1&&counts.held===0))return null;
 return (await ctx.deps.processes(row.unit_name)).length?row.unit_name:null;
}

/** 10 s of one read each second: how long the rows stayed as later says, with the worker active. */
async function heldFor(ctx,world,key,later){
 const from=ctx.deps.now();
 for(let second=0;second<10;second++){
  await ctx.deps.sleep(1000);
  const facts=await readFacts(ctx,world,key);
  const same=facts&&['job_status','foundation_status','stop_reason'].every(name=>facts[name]===later?.[name]);
  if(!same||(await world.showWorker()).ActiveState!=='active')return second*1000;
 }
 return ctx.deps.now()-from;
}

/** What follows the kill: the dead worker and its rows, the end of the unit, then a second worker. */
async function afterKill(ctx,world,key,unit,killed){
 const {now}=ctx.deps;
 await world.waitUnit(state=>state.ActiveState==='failed'||state.ActiveState==='inactive');
 const {Result:result}=await world.showWorker();
 const rows=await readFacts(ctx,world,key);
 const gone=await orMissed(waitFor(async()=>!(await ctx.deps.processes(unit)).length,
  {limitMs:40000,code:'UNITS_LEFT'}),'UNITS_LEFT');
 const unitMs=gone?now()-killed:undefined,first=world.left();
 const second=await world.startWorker({locks:['NOT_NEEDED','ADOPTED']});
 const expired=await orMissed(waitFor(async()=>(await readFacts(ctx,world,key))?.stop_reason==='LEASE_EXPIRED',
  {limitMs:Math.max(1000,45000-(now()-killed)),everyMs:500,code:'LEASE_NOT_SEEN'}),'LEASE_NOT_SEEN');
 const afterMs=expired?now()-killed:undefined,later=await readFacts(ctx,world,key);
 const heldMs=await heldFor(ctx,world,key,later);
 await world.stopWorker();
 return {result,job:rows?.job_status,found:rows?.foundation_status,attempts:rows?.attempts,
  unitRows:rows?.chunks_with_unit,locks:first.held+first.locks,temps:first.temps,records:first.records,
  ready:first.ready,pendDirs:first.pendDirs,pendFiles:first.pendFiles,other:first.other+first.removed,unitMs,
  lock2:second.lock,laterJob:later?.job_status,laterFound:later?.foundation_status,laterStop:stopWord(later),
  afterMs,heldMs,sameLeft:JSON.stringify(world.left())===JSON.stringify(first)};
}

async function killedCase(ctx,world){
 const key=newKey();
 await world.plan();
 await ensureWorker(world);
 const pid=Number((await world.showWorker()).MainPID);
 // A pid of 0 or 1 would reach far more than the worker.
 if(!(pid>1))throw fault('WORKER_DIED',{message:'no main process of the worker'});
 await submit(world,key);
 const unit=await orMissed(waitFor(()=>killMoment(ctx,world,key),{limitMs:60000,everyMs:5,code:'MOMENT_MISSED'}),
  'MOMENT_MISSED',null);
 if(!unit)return judged(ctx,'KILLED',{},'MOMENT_MISSED');
 const killed=ctx.deps.now();
 ctx.deps.kill(pid);
 world.workerUp=false;
 ctx.killed={world,key};
 try{
  const values=await afterKill(ctx,world,key,unit,killed);
  const result=judgeKilled(values);
  // IDLE_RUNNING needs the open row of this world. From the kill on, the world is dirty by design.
  return {...judged(ctx,'KILLED',values,result,{keep:result!=='MOMENT_MISSED'}),dirty:true};
 }catch(error){
  error.keep=true;
  error.dirty=true;
  throw error;
 }
}

async function idleRunning(ctx,world){
 const none={word:null,code:'NOT_CLEAN',values:null};
 if(!world||ctx.killed?.world!==world)return none;
 const {key}=ctx.killed;
 if(world.workerUp)await world.stopWorker();
 const row=await readFacts(ctx,world,key);
 if(!['RUNNING','STOPPING'].includes(row?.foundation_status))return none;
 const sent=await cancel(ctx,world,key,{timeoutMs:200000});
 const values=await cancelFigures(ctx,world,key,sent);
 return judged(ctx,'IDLE_RUNNING',values,judgeIdleRunning(values),{log:tellingLines(sent.result.stderr)});
}

const CASE_RUNS=Object.freeze({LOST_BEFORE:lostBefore,IDLE_QUEUED:idleQueued,WAIT:waitCase,EXISTING:existingCase,
 LOST_AFTER:lostAfter,SQL:sqlCase,CANCEL_BEFORE:cancelBefore,CANCEL_INSIDE:cancelInside,
 CANCEL_BETWEEN:cancelBetween,IDLE_PAUSED:idlePaused,STOP:stopCase,KILLED:killedCase,IDLE_RUNNING:idleRunning});

/** What the cases hand to each other. */
export const newContext=(deps=DEPS)=>({deps,record:{},sql:{},wait:null,killed:null});

/** Writes the lines of all cases that have figures. */
function publish(ctx,stage){
 for(const [key] of KEYS.C1)if(!/_(STATUS|FAULT)$/.test(key))delete stage.values[key];
 Object.assign(stage.values,c1Lines(ctx.record));
 stage.update();
}

/** The cases in their order. A world is closed after LOST_AFTER, after STOP and by the stage at the end. */
export async function runC1(ctx,cases,stage){
 const one=async(name,options)=>{
  const result=await cases.run(name,NEEDS[name],world=>{
   delete ctx.record[name];
   return CASE_RUNS[name](ctx,world);
  },options);
  // A case that threw has no figures: its line still says how it ended.
  if(!ctx.record[name]&&result?.word)ctx.record[name]={word:result.word};
  publish(ctx,stage);
 };
 for(const name of CASES_C1){
  // SQL has no world of its own; IDLE_RUNNING takes the world that KILLED left as it is.
  await one(name,['SQL','IDLE_RUNNING'].includes(name)?{open:false,prove:false}:undefined);
  if(name==='LOST_AFTER'||name==='STOP')await cases.drop();
 }
}

/** Stage C1. tools: the child process and release checks of run.mjs. It ends the process: exit 0 means PASS. */
export async function stageC1(env,tools){
 const {checkSource,requireSource,researchUnits,failure}=tools;
 const needed=['SMALL_RUN_RELEASE','TEST_DATABASE_URL','RUNNER_TEMP','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS'];
 let cases=null,release=null,packagePyc=null;
 const tail=()=>{
  const {ok,wrong,missed}=cases?.counts()??{ok:0,wrong:0,missed:0};
  return ',OK:'+ok+',WRONG:'+wrong+',MISSED:'+missed;
 };
 const stage=createStage({name:'C1',steps:STEPS_C1,limitMs:DRIVER_LIMIT_MS,env,tools,tail});
 try{
  if(needed.some(name=>!env[name]))throw failure('ENVIRONMENT');
  release=fs.realpathSync(env.SMALL_RUN_RELEASE);
  const decision=tailText(path.join(stage.base,'start-file'),16).trim();
  if(!['S','C'].includes(decision))throw failure('START_FILE_MISSING');
  stage.setFile(decision);

  stage.begin('SOURCE');
  const source=await checkSource(release,stage.packages);
  requireSource(source);
  packagePyc=source.packagePyc;

  stage.begin('WORLD');
  cases=createCases({stage,open:made=>openStageWorld({stage,tools,env,release,decision,folder:'w'+made})});
  await cases.world();
  await runC1(newContext(),cases,stage);
 }catch(error){stage.record(error);}
 if(cases){
  try{
   stage.begin('END');
   await cases.drop();
   if((await researchUnits()).length)throw failure('UNITS_LEFT');
  }catch(error){stage.record(error);}
 }
 if(packagePyc!==null){
  try{
   stage.begin('CLEANUP');
   requireSource(await checkSource(release,stage.packages),packagePyc);
  }catch(error){stage.record(error);}
 }
 // Each case that is not as wanted has recorded its fault; this holds also when one was not counted.
 if(cases&&cases.counts().ok!==CASES_C1.length)stage.record(failure('CASE_WRONG'));
 stage.finish();
}
