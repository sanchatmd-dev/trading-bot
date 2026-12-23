// Stage B of the Linux rehearsal: the wrong unit is refused, the right worker starts and idles, the start test
// runs again while the worker is up, one whole job is submitted, and the worker stops.
// Design: docs/design/small-research-run/linux-rehearsal.md, section 6. Nothing here is a permission.
//
// run.mjs calls stageB on a disposable Linux machine only, and hands over its child process tools. The frame of the
// stage and its world are in stage-tools.mjs. The order of the steps is that of the run on the server (README.md of
// the design, section 4.1): start test, worker start, idle time, SUBMIT, READ. The start test runs once more
// directly before SUBMIT, so the files are still warm.
// The release allows this with a live worker: both hold the maintenance lock as shared (db.js:111-123), PLAN
// repeats its lock tries while the worker holds the scheduler row (submit-source.mjs, locked), and an idle
// worker has no research unit and no storage record, so the clean start of the start test holds.
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {buildSmallRunStartProgram} from '../start-test-source.mjs';
import {buildSmallRunProgram} from '../submit-source.mjs';
import {STEPS_B,blockFigures,faultTry,idleValue,jobFinal,jobValue,judgeIdle,judgeJob,judgeRows,judgeStart,
 judgeStop,judgeStore,judgeSubmit,judgeWorker,judgeWrongUnit,readLimitMs,stepsValue,stopTimeoutMs,stopValue,
 storeChanges,storeValue,submitValue,tellingLines,timeValue,workerLogFacts,workerValue,
 wrongUnitValue} from './lines.mjs';
import {POLL_MS,READ_EVERY_MS,createStage,openStageWorld,sleep,tailText} from './stage-tools.mjs';
import {WORKER_UNIT,modeArgument,planArgument,storageNames} from './world.mjs';

// Below the 20 minutes of the workflow step, so the driver can still stop the worker and write its lines.
const DRIVER_LIMIT_MS=1140000;
const JOB_WAIT_MS=930000;
// Kept free after the wait for the job: the stop of the worker (at most 90 s) and the end check.
const AFTER_JOB_MS=150000;
const IDLE_MS=20000;

/** Stage B. tools: the child process and release checks of run.mjs. It ends the process: exit 0 means PASS. */
export async function stageB(env,tools){
 const {checkSource,sourceClean,requireSource,researchUnits,failure}=tools;
 const needed=['SMALL_RUN_RELEASE','TEST_DATABASE_URL','RUNNER_TEMP','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS'];
 const stage=createStage({name:'B',steps:STEPS_B,limitMs:DRIVER_LIMIT_MS,env,tools});
 const {base,logs,packages,values,begin,record}=stage;
 const workerLog=path.join(logs,'worker.log');

 let release=null,world=null,packagePyc=null,argument=null,planHash=null,plan=null,submit=null;
 let decision=null,before=null,runId=null,since=0,workerStarted=false;
 const starts={first:null,second:null};

 const sameCounts=report=>JSON.stringify(report.counts_before)===JSON.stringify(report.counts_after);
 const startTest=async(name,key)=>{
  since=Date.now();
  const result=await world.program(name,buildSmallRunStartProgram({testSourceHash:world.db.sourceHash}),argument,
   320000);
  starts[key]=result.report;
  const verdict=judgeStart(result,'S');
  if(verdict!=='NONE'){
   const tries=(result.report?.tries??[]).map(faultTry);
   const evaluator=result.report?.tries?.length?await world.evaluatorLines():[];
   throw failure(verdict,{message:['exit',result.exit,'sqlstate',result.report?.plan?.sqlstate,...tries].join(' '),
    log:[...evaluator,...tellingLines(result.stderr)]});
  }
  if(result.report.plan?.contract_hash!==planHash)throw failure('HASH_DIFFERS');
  if(!sameCounts(result.report.plan))throw failure('ROWS_CHANGED');
 };
 const readRows=async()=>{
  const rows=async(sql,params=[runId])=>(await world.reader.db.query(sql,params)).rows;
  const [job]=await rows('SELECT status,phase,evaluations_started evaluations,created_at created,updated_at updated,'+
   'diagnostic FROM quant_jobs WHERE run_id=$1');
  const [found]=await rows('SELECT f.status,f.attempts,f.runtime_used_ms used,f.stop_reason,f.diagnostic,'+
   "(f.contract->'budget'->>'chunk_bars')::int chunk_bars "+
   'FROM quant_research_foundation r JOIN quant_foundation_jobs f ON f.job_id=r.job_id WHERE r.run_id=$1');
  const [{n:steps}]=await rows('SELECT count(*)::int n FROM quant_job_steps WHERE run_id=$1');
  const chunks=await rows('SELECT step_id,next_bar,unit_name FROM quant_research_chunks WHERE run_id=$1');
  const events=await rows('SELECT event,count(*)::int n FROM audit WHERE trade_id=$1 AND event LIKE '+
   "'quant.research.%' GROUP BY event");
  const count=event=>events.find(row=>row.event==='quant.research.'+event)?.n??0;
  const [io]=await rows('SELECT (SELECT count(*)::int FROM quant_io_launches) launches,'+
   '(SELECT count(*)::int FROM quant_io_ledgers) ledgers',[]);
  return {job,found,steps,chunks,audit:{queued:count('queued'),prepared:count('prepared'),finished:count('finished')},
   launches:io.launches,ledgers:io.ledgers,unitMax:world.watch.peak(),watched:figures().blocks};
 };
 const jobLines=rows=>{values.RH_B_JOB=jobValue(rows);values.RH_B_STEPS=stepsValue(rows);};
 const figures=()=>blockFigures(world.watch.units(),{runId,since});
 const timeLine=rows=>{
  values.RH_B_TIME=timeValue({job:rows.job?rows.job.updated-rows.job.created:null,used:rows.found?.used,
   plan:plan?.elapsed_ms,submit:submit?.elapsed_ms,...figures()});
 };
 const storeNow=()=>storeChanges(before,storageNames(world.storageRoot));

 try{
  if(needed.some(name=>!env[name]))throw failure('ENVIRONMENT');
  release=fs.realpathSync(env.SMALL_RUN_RELEASE);
  const chosen=tailText(path.join(base,'start-file'),16).trim();
  if(!['S','C'].includes(chosen))throw failure('START_FILE_MISSING');
  decision=chosen;
  stage.setFile(decision);

  begin('SOURCE');
  const source=await checkSource(release,packages);
  requireSource(source);
  packagePyc=source.packagePyc;

  begin('WORLD');
  world=await openStageWorld({stage,tools,env,release,decision});
  before=storageNames(world.storageRoot);

  begin('PLAN');
  argument=planArgument(world.db,'rehearsal-'+randomUUID());
  const planned=await world.program('plan',buildSmallRunProgram({testSourceHash:world.db.sourceHash}),argument,120000);
  plan=planned.report;
  if(planned.exit!==0||plan?.outcome!=='PLANNED'||plan.bars?.count!==5250)
   throw failure(plan?.refusal??(planned.timedOut?'PROGRAM_TIMEOUT':'PLAN_FAILED'),
    {message:'exit '+planned.exit+' sqlstate '+plan?.sqlstate,log:tellingLines(planned.stderr)});
  if(!sameCounts(plan))throw failure('ROWS_CHANGED');
  planHash=plan.contract_hash;
  await world.makePayload(argument);

  begin('START_ONE');
  await startTest('start-one','first');
  values.RH_B_SUBMIT=submitValue(starts);

  begin('WRONG_UNIT');
  const wrongLog=path.join(logs,'worker-wrong.log');
  await world.writeUnit('control-group',wrongLog);
  await world.systemctl(['start',WORKER_UNIT]);
  const ended=await world.waitUnit(state=>state.ActiveState==='failed'||state.ActiveState==='inactive'||
   workerLogFacts(tailText(wrongLog)).ready);
  const facts=workerLogFacts(tailText(wrongLog));
  const wrong={state:ended.ActiveState,exit:Number(ended.ExecMainStatus),ready:facts.ready,named:facts.refusedUnit};
  values.RH_B_WRONGUNIT=wrongUnitValue(wrong);
  if(ended.ActiveState!=='failed')await world.systemctl(['stop',WORKER_UNIT],100000);
  const wrongVerdict=judgeWrongUnit(wrong);
  if(wrongVerdict!=='NONE')throw failure(wrongVerdict,{message:'state '+wrong.state+' exit '+wrong.exit});

  begin('WORKER');
  await world.writeUnit('mixed',workerLog);
  const asked=Date.now();
  workerStarted=true;
  const begun=await world.systemctl(['start',WORKER_UNIT]);
  if(begun.exit!==0)throw failure('WORKER_START_FAILED',{log:tellingLines(begun.stderr)});
  const up=await world.waitUnit(state=>state.ActiveState==='failed'||state.ActiveState==='inactive'||
   workerLogFacts(tailText(workerLog)).ready);
  const startMs=Date.now()-asked,read=workerLogFacts(tailText(workerLog));
  const worker={ready:read.ready,lock:read.lock,state:up.ActiveState,killMode:up.KillMode,
   stopMs:stopTimeoutMs(up.TimeoutStopUSec),startMs};
  values.RH_B_WORKER=workerValue(worker);
  const workerVerdict=judgeWorker(worker);
  if(workerVerdict!=='NONE')throw failure(workerVerdict,{message:'state '+up.ActiveState+' result '+up.Result});

  begin('IDLE');
  const askedBefore=world.health.asked(),idleUntil=Date.now()+IDLE_MS;
  world.watch.reset();
  let active=true;
  while(Date.now()<idleUntil){
   await sleep(POLL_MS);
   active=active&&(await world.showWorker()).ActiveState==='active';
  }
  const stored=storeNow(),listed=await researchUnits();
  const idle={active,asked:world.health.asked()-askedBefore,units:Math.max(world.watch.peak(),listed.length),
   records:stored.records+stored.pending+stored.locks};
  values.RH_B_IDLE=idleValue(idle);
  const idleVerdict=judgeIdle(idle);
  if(idleVerdict!=='NONE')throw failure(idleVerdict);

  begin('START_TWO');
  await startTest('start-two','second');
  values.RH_B_SUBMIT=submitValue(starts);

  begin('SUBMIT');
  world.watch.reset();
  const smallRun=buildSmallRunProgram({testSourceHash:world.db.sourceHash});
  const sent=await world.program('submit',smallRun,modeArgument(argument,'SUBMIT',planHash),130000);
  submit=sent.report;
  values.RH_B_SUBMIT=submitValue({...starts,outcome:submit?.outcome,
   hashEqual:submit?submit.contract_hash===planHash:undefined});
  const submitVerdict=judgeSubmit(sent,planHash);
  if(submitVerdict!=='NONE')throw failure(submitVerdict,{message:'exit '+sent.exit+' sqlstate '+submit?.sqlstate,
   log:tellingLines(sent.stderr)});
  runId=submit.run_id;

  begin('WAIT');
  const until=Date.now()+Math.min(JOB_WAIT_MS,stage.left()-AFTER_JOB_MS);
  const readArgument=modeArgument(argument,'READ',planHash);
  let failures=0,finalSince=null,seen=null;
  for(;;){
   await sleep(READ_EVERY_MS);
   const answer=await world.program('read',smallRun,readArgument,readLimitMs(until,Date.now()),5000);
   if(answer.exit===0&&answer.report){
    failures=0;seen=answer.report;
    if(jobFinal(seen))break;
    // A job that ended but whose second row does not follow is judged by the rows after one minute.
    if(!['QUEUED','RUNNING'].includes(seen.job_status)){
     finalSince??=Date.now();
     if(Date.now()-finalSince>60000)break;
    }
   }else if(++failures>=3)throw failure(answer.report?.refusal??'READ_FAILED',
    {message:'exit '+answer.exit+' sqlstate '+answer.report?.sqlstate,log:tellingLines(answer.stderr)});
   const state=(await world.showWorker()).ActiveState;
   if(state!=='active')throw failure('WORKER_DIED',{message:'state '+state});
   if(Date.now()>=until)throw failure('JOB_TIMEOUT',
    {message:'job '+seen?.job_status+' foundation '+seen?.foundation_status});
  }

  begin('DATABASE');
  const rows=await readRows();
  jobLines(rows);
  timeLine(rows);
  const jobVerdict=judgeJob(rows);
  if(jobVerdict!=='NONE')throw failure(jobVerdict,{message:['job',rows.job?.status,rows.job?.diagnostic,'foundation',
   rows.found?.status,rows.found?.stop_reason,rows.found?.diagnostic].join(' '),log:await world.evaluatorLines()});
  const rowsVerdict=judgeRows(rows);
  if(rowsVerdict!=='NONE')throw failure(rowsVerdict,{message:values.RH_B_STEPS});
  // The times of the first and of the slowest block and the gap before them are what this stage measures.
  const measured=figures();
  if(![measured.gap,measured.first,measured.slowest].every(Number.isFinite))
   throw failure('MEASUREMENT_MISSING',{message:'blocks '+measured.blocks});

  begin('STORAGE');
  const changes=storeNow();
  values.RH_B_STORE=storeValue(changes);
  const storeVerdict=judgeStore(changes);
  if(storeVerdict!=='NONE')throw failure(storeVerdict);
 }catch(error){record(error);}

 // After a fault the rows and times that exist are still written, so the lines show how far the job came.
 if(runId&&!values.RH_B_JOB){
  try{const rows=await readRows();jobLines(rows);timeLine(rows);}catch{}
 }
 if(workerStarted){
  try{
   begin('STOP');
   const names=storageNames(world.storageRoot),asked=Date.now();
   await world.systemctl(['stop',WORKER_UNIT],100000);
   const ms=Date.now()-asked,state=await world.showWorker(),units=await world.settledUnits();
   const source=await checkSource(release,packages);
   const stopped={ms,state:state.ActiveState,result:state.Result,units:units.length,
    store:storageNames(world.storageRoot)===names,source:sourceClean(source,packagePyc)};
   values.RH_B_STOP=stopValue(stopped);
   const verdict=judgeStop(stopped);
   if(verdict!=='NONE')throw failure(verdict,{message:values.RH_B_STOP});
   requireSource(source,packagePyc);
  }catch(error){record(error);}
 }
 // The end check reports what stayed before anything is removed.
 if(before){
  try{
   begin('END');
   const units=await world.settledUnits(),state=(await world.showWorker()).ActiveState,changes=storeNow();
   values.RH_B_STORE??=storeValue(changes);
   if(units.length)throw failure('UNITS_LEFT');
   if(state==='active')throw failure('STOP_FAILED');
   if(changes.records+changes.pending+changes.locks)throw failure('STORE_CHANGED');
   requireSource(await checkSource(release,packages),packagePyc);
  }catch(error){record(error);}
 }
 try{
  begin('CLEANUP');
  await world?.close();
 }catch(error){record(failure('CLEANUP_FAILED',{message:String(error?.code)+' '+String(error?.message)}));}
 stage.finish();
}
