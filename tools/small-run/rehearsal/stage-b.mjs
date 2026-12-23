// Stage B of the Linux rehearsal: the wrong unit is refused, the right worker starts and idles, the start test
// runs again while the worker is up, one whole job is submitted, and the worker stops.
// Design: docs/design/small-research-run/linux-rehearsal.md, section 6. Nothing here is a permission.
//
// run.mjs calls stageB on a disposable Linux machine only, and hands over its child process tools. The order of
// the steps is that of the run on the server (README.md of the design, section 4.1): start test, worker start,
// idle time, SUBMIT, READ. The start test runs once more directly before SUBMIT, so the files are still warm.
// The release allows this with a live worker: both hold the maintenance lock as shared (db.js:111-123), PLAN
// repeats its lock tries while the worker holds the scheduler row (submit-source.mjs, locked), and an idle
// worker has no research unit and no storage record, so the clean start of the start test holds.
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildSmallRunStartProgram} from '../start-test-source.mjs';
import {buildSmallRunProgram} from '../submit-source.mjs';
import {STEPS_B,blockFigures,faultTry,faultValue,formatLines,idleValue,jobFinal,jobValue,judgeIdle,judgeJob,
 judgeRows,judgeStart,judgeStop,judgeStore,judgeSubmit,judgeWorker,judgeWrongUnit,parseShow,readLimitMs,
 statusValue,stepsValue,stopTimeoutMs,stopValue,storeChanges,storeValue,submitValue,tellingLines,timeValue,
 workerLogFacts,workerValue,wrongUnitValue} from './lines.mjs';
import {WORKER_UNIT,createWorldDatabase,diskDevice,dropWorldDatabase,modeArgument,openReader,payloadProgram,
 planArgument,pythonPath,startHealthPage,storageNames,syntheticScript,unitText,writeStandIn,writeStartFiles,
 writeWorldConfig} from './world.mjs';

const PYTHON='/usr/bin/python3.12';
// Below the 20 minutes of the workflow step, so the driver can still stop the worker and write its lines.
const DRIVER_LIMIT_MS=1140000;
const JOB_WAIT_MS=930000;
// Kept free after the wait for the job: the stop of the worker (at most 90 s) and the end check.
const AFTER_JOB_MS=150000;
const POLL_MS=500;
const READ_EVERY_MS=5000;
const UNIT_WAIT_MS=60000;
const IDLE_MS=20000;
const CACHE_IMPORTS='import robot_quant.research_chunk, robot_quant.bridge_replay, robot_quant.paper_state, '+
 'robot_quant.spt_custom_evaluator';
const EVALUATE='import json, sys; from robot_quant.research_chunk import evaluate_chunk; '+
 'evaluate_chunk(json.load(sys.stdin))';
const UNIT_FOLDER=/^robot-quant-[a-z0-9-]+\.service$/;

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

/** The control group folders of the research units, below the group of the user manager and its slices. */
async function unitFolders(fsp,folder,depth=0,found=[]){
 let entries;
 try{entries=await fsp.readdir(folder,{withFileTypes:true});}
 catch(error){if(depth&&error.code==='ENOENT')return found;throw error;}
 for(const entry of entries){
  if(!entry.isDirectory())continue;
  const full=path.join(folder,entry.name);
  if(UNIT_FOLDER.test(entry.name))found.push({name:entry.name,full});
  else if(entry.name.endsWith('.slice')&&depth<3)await unitFolders(fsp,full,depth+1,found);
 }
 return found;
}

/** Watches the research units every intervalMs. Each block gets its own control group, also when the worker uses
 * one unit name for the blocks of a candidate, so a new folder is a new block. units: {name,from,to}, the times
 * of the first tick that saw it and of the first tick that did not. peak: the most units with a process at once.
 */
export function unitWatch({root,fsp=fs.promises,now=Date.now,intervalMs=100}){
 const units=new Map();
 let peak=0,stopped=false,wake=null,loop=null;
 const tick=async()=>{
  const folders=await unitFolders(fsp,root),at=now(),present=new Set();
  let loaded=0;
  for(const {name,full} of folders){
   try{
    const key=name+':'+(await fsp.stat(full,{bigint:true})).ino;
    present.add(key);
    if(!units.has(key))units.set(key,{name,from:at,to:null});
    if(/^populated 1$/m.test(await fsp.readFile(path.join(full,'cgroup.events'),'utf8')))loaded++;
   }catch{/* The group went away while it was read. */}
  }
  for(const [key,unit] of units)if(unit.to===null&&!present.has(key))unit.to=at;
  peak=Math.max(peak,loaded);
 };
 const run=async()=>{
  while(!stopped){
   try{await tick();}catch{/* A missed tick shows as a longer block or a missing value. */}
   if(stopped)break;
   await new Promise(resolve=>{const timer=setTimeout(resolve,intervalMs);wake=()=>{clearTimeout(timer);resolve();};});
  }
 };
 return {tick,start(){loop??=run();},async stop(){stopped=true;wake?.();await loop;},
  units:()=>[...units.values()].map(unit=>({...unit})),peak:()=>peak,reset(){peak=0;}};
}

/** The end of a log file, at most 64 KiB. A missing file is an empty log. */
export function tailText(file,maxBytes=65536){
 let handle=null;
 try{
  handle=fs.openSync(file,'r');
  const size=fs.fstatSync(handle).size,length=Math.min(size,maxBytes),data=Buffer.alloc(length);
  const read=fs.readSync(handle,data,0,length,size-length);
  return data.subarray(0,read).toString('utf8');
 }catch{return '';}
 finally{if(handle!==null)fs.closeSync(handle);}
}

/** Stage B. tools: the child process and release checks of run.mjs. It ends the process: exit 0 means PASS. */
export async function stageB(env,tools){
 const {run,must,checkSource,sourceClean,requireSource,researchUnits,say,failure,children}=tools;
 const needed=['SMALL_RUN_RELEASE','TEST_DATABASE_URL','RUNNER_TEMP','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS'];
 const base=path.join(fs.realpathSync(env.RUNNER_TEMP),'rh');
 const dir=path.join(base,'b'),logs=path.join(dir,'logs'),packages=path.join(base,'packages');
 fs.mkdirSync(logs,{recursive:true,mode:0o700});
 const linesFile=path.join(base,'B.lines'),workerLog=path.join(logs,'worker.log');
 const unitFile=path.join(os.homedir(),'.config','systemd','user',WORKER_UNIT);
 const values={},started=Date.now();
 let step='START',first=null,decision=null,unitWritten=false,currentLog=workerLog;
 const statusOf=state=>statusValue({...state,file:decision},STEPS_B);
 const write=()=>{
  values.RH_B_STATUS??=statusOf(first?{step:first.step,result:first.code}:{step,result:'INCOMPLETE'});
  const {text,invalid}=formatLines('B',values);
  fs.writeFileSync(linesFile+'.tmp',text);
  fs.renameSync(linesFile+'.tmp',linesFile);
  return invalid;
 };
 const update=()=>{delete values.RH_B_STATUS;return write();};
 const begin=name=>{step=name;update();say('B step '+name);};
 // The first fault names the step and the code of the status line.
 const record=error=>{
  const code=typeof error?.code==='string'?error.code:'EXCEPTION';
  say('B fault '+step);
  if(first)return;
  first={step,code};
  values.RH_B_FAULT=faultValue({step,name:error?.name,code,message:error?.message,
   log:[...tellingLines(tailText(currentLog)).slice(0,3),...(error?.log??[])]});
  update();
 };
 const halt=code=>{
  record(failure(code));
  // After an earlier fault record() writes nothing, so the values that were set since the last step are written here.
  update();
  for(const child of children)child.kill('SIGKILL');
  if(unitWritten)spawnSync('systemctl',['--user','stop','--no-block',WORKER_UNIT],{timeout:10000});
  process.exit(1);
 };
 for(const name of ['SIGINT','SIGTERM','SIGHUP'])process.on(name,()=>halt('STOPPED'));
 for(const name of ['uncaughtException','unhandledRejection'])process.on(name,error=>{
  record(error);
  halt('EXCEPTION');
 });
 const limit=setTimeout(()=>halt('DRIVER_TIME_LIMIT'),DRIVER_LIMIT_MS);
 values.RH_B_FAULT='none';
 update();

 let release=null,world=null,device=null,reader=null,health=null,watch=null,config=null,files=null,startFile=null;
 let before=null,storageRoot=null,packagePyc=null,argument=null,payload=null,planHash=null,plan=null,submit=null;
 let runId=null,since=0,workerStarted=false;
 const starts={first:null,second:null};

 const systemctl=(args,timeoutMs=30000)=>run('systemctl',['--user',...args],{timeoutMs});
 const showWorker=async()=>parseShow((await systemctl(['show',WORKER_UNIT,
  '--property=LoadState,ActiveState,SubState,KillMode,TimeoutStopUSec,Result,ExecMainStatus'],15000)).stdout);
 // The unit of the worker with one stop mode. A failed state of an earlier unit is cleared.
 const writeUnit=async(killMode,logFile)=>{
  fs.mkdirSync(path.dirname(unitFile),{recursive:true});
  fs.writeFileSync(unitFile,unitText({node:process.execPath,release,envFile:config.envFile,logFile,
   devicePath:device.devicePath,killMode}),{mode:0o600});
  unitWritten=true;currentLog=logFile;
  await must('WORKER_START_FAILED','systemctl',['--user','daemon-reload'],{timeoutMs:30000});
  await systemctl(['reset-failed',WORKER_UNIT]);
 };
 // Asks the unit every half second until done, at most 60 s. The last answer is returned.
 const waitUnit=async done=>{
  const until=Date.now()+UNIT_WAIT_MS;
  for(;;){
   const state=await showWorker();
   if(done(state)||Date.now()>=until)return state;
   await sleep(POLL_MS);
  }
 };
 // One run of a program of the release tools, with the settings of the worker and the start file.
 const program=async(name,text,input,timeoutMs,graceMs=60000)=>{
  const result=await run(process.execPath,['--input-type=module','-',input],{input:text,cwd:release,
   env:{...config.env,QUANT_RESEARCH_PYTHON:startFile,PATH:env.PATH},timeoutMs,graceMs});
  fs.writeFileSync(path.join(logs,name+'.out'),result.stdout);
  fs.writeFileSync(path.join(logs,name+'.err'),result.stderr);
  const lines=result.stdout.split('\n').filter(Boolean);
  let report=null;
  if(lines.length===1)try{report=JSON.parse(lines[0]);}catch{}
  return {...result,report};
 };
 const sameCounts=report=>JSON.stringify(report.counts_before)===JSON.stringify(report.counts_after);
 // The first block once more outside a unit, on the synthetic data of this world. Only the error lines are kept.
 const evaluatorLines=async()=>{
  if(!payload)return ['Error: no input for the evaluator'];
  const ran=await run(PYTHON,['-c',EVALUATE],{input:payload,cwd:dir,timeoutMs:30000,env:{PATH:env.PATH,
   PYTHONPATH:pythonPath(release,packages),PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1'}});
  return ran.exit===0?['Error: the evaluator answers outside a unit']:tellingLines(ran.stderr).slice(0,4);
 };
 const startTest=async(name,key)=>{
  since=Date.now();
  const result=await program(name,buildSmallRunStartProgram({testSourceHash:world.sourceHash}),argument,320000);
  starts[key]=result.report;
  const verdict=judgeStart(result,'S');
  if(verdict!=='NONE'){
   const tries=(result.report?.tries??[]).map(faultTry);
   const evaluator=result.report?.tries?.length?await evaluatorLines():[];
   throw failure(verdict,{message:['exit',result.exit,'sqlstate',result.report?.plan?.sqlstate,...tries].join(' '),
    log:[...evaluator,...tellingLines(result.stderr)]});
  }
  if(result.report.plan?.contract_hash!==planHash)throw failure('HASH_DIFFERS');
  if(!sameCounts(result.report.plan))throw failure('ROWS_CHANGED');
 };
 const readRows=async()=>{
  const rows=async(sql,params=[runId])=>(await reader.db.query(sql,params)).rows;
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
   launches:io.launches,ledgers:io.ledgers,unitMax:watch.peak(),watched:figures().blocks};
 };
 const jobLines=rows=>{values.RH_B_JOB=jobValue(rows);values.RH_B_STEPS=stepsValue(rows);};
 const figures=()=>blockFigures(watch.units(),{runId,since});
 const timeLine=rows=>{
  values.RH_B_TIME=timeValue({job:rows.job?rows.job.updated-rows.job.created:null,used:rows.found?.used,
   plan:plan?.elapsed_ms,submit:submit?.elapsed_ms,...figures()});
 };
 const storeNow=()=>storeChanges(before.names,storageNames(storageRoot));
 const settledUnits=async()=>{
  let units=await researchUnits();
  // The manager removes a finished unit a moment after its client has left, so a unit gets about 3 s to go.
  for(let again=0;units.length&&again<15;again++){await sleep(200);units=await researchUnits();}
  return units;
 };

 try{
  if(needed.some(name=>!env[name]))throw failure('ENVIRONMENT');
  release=fs.realpathSync(env.SMALL_RUN_RELEASE);
  const chosen=tailText(path.join(base,'start-file'),16).trim();
  if(!['S','C'].includes(chosen))throw failure('START_FILE_MISSING');
  decision=chosen;

  begin('SOURCE');
  const source=await checkSource(release,packages);
  requireSource(source);
  packagePyc=source.packagePyc;

  begin('WORLD');
  storageRoot=path.join(dir,'storage');
  const workDir=path.join(dir,'seed');
  for(const folder of [storageRoot,workDir])fs.mkdirSync(folder,{recursive:true,mode:0o700});
  writeStandIn(packages,(await syntheticScript(release)).sourceHash);
  device=diskDevice(dir);
  try{world=await createWorldDatabase({release,adminUrl:env.TEST_DATABASE_URL,storageRoot,workDir});}
  catch(error){throw failure('WORLD_FAILED',{message:String(error?.code)+' '+String(error?.message)});}
  health=await startHealthPage();
  files=writeStartFiles({dir:path.join(dir,'start'),release,interpreter:PYTHON,packages});
  startFile=files[decision];
  config=await writeWorldConfig({dir,release,world,storageRoot,device,healthUrl:health.url,
   runtime:{xdg:env.XDG_RUNTIME_DIR,bus:env.DBUS_SESSION_BUS_ADDRESS},startFile});
  if(decision==='C')await must('CACHE_FILL_FAILED',PYTHON,['-c',CACHE_IMPORTS],{cwd:dir,env:{PATH:env.PATH,
   PYTHONPATH:pythonPath(release,packages),PYTHONNOUSERSITE:'1',PYTHONPYCACHEPREFIX:files.cacheFull}});
  reader=await openReader({release,url:world.databaseUrl});
  before={names:storageNames(storageRoot)};
  const uid=process.getuid();
  watch=unitWatch({root:'/sys/fs/cgroup/user.slice/user-'+uid+'.slice/user@'+uid+'.service'});
  watch.start();

  begin('PLAN');
  argument=planArgument(world,'rehearsal-'+randomUUID());
  const planned=await program('plan',buildSmallRunProgram({testSourceHash:world.sourceHash}),argument,120000);
  plan=planned.report;
  if(planned.exit!==0||plan?.outcome!=='PLANNED'||plan.bars?.count!==5250)
   throw failure(plan?.refusal??(planned.timedOut?'PROGRAM_TIMEOUT':'PLAN_FAILED'),
    {message:'exit '+planned.exit+' sqlstate '+plan?.sqlstate,log:tellingLines(planned.stderr)});
  if(!sameCounts(plan))throw failure('ROWS_CHANGED');
  planHash=plan.contract_hash;
  const made=await run(process.execPath,['--input-type=module','-',argument],{input:payloadProgram(world.sourceHash),
   cwd:release,env:{...config.env,QUANT_RESEARCH_PYTHON:startFile,PATH:env.PATH},timeoutMs:60000,maxBytes:8388608});
  payload=made.exit===0?made.stdout:null;

  begin('START_ONE');
  await startTest('start-one','first');
  values.RH_B_SUBMIT=submitValue(starts);

  begin('WRONG_UNIT');
  const wrongLog=path.join(logs,'worker-wrong.log');
  await writeUnit('control-group',wrongLog);
  await systemctl(['start',WORKER_UNIT]);
  const ended=await waitUnit(state=>state.ActiveState==='failed'||state.ActiveState==='inactive'||
   workerLogFacts(tailText(wrongLog)).ready);
  const facts=workerLogFacts(tailText(wrongLog));
  const wrong={state:ended.ActiveState,exit:Number(ended.ExecMainStatus),ready:facts.ready,named:facts.refusedUnit};
  values.RH_B_WRONGUNIT=wrongUnitValue(wrong);
  if(ended.ActiveState!=='failed')await systemctl(['stop',WORKER_UNIT],100000);
  const wrongVerdict=judgeWrongUnit(wrong);
  if(wrongVerdict!=='NONE')throw failure(wrongVerdict,{message:'state '+wrong.state+' exit '+wrong.exit});

  begin('WORKER');
  await writeUnit('mixed',workerLog);
  const asked=Date.now();
  workerStarted=true;
  const begun=await systemctl(['start',WORKER_UNIT]);
  if(begun.exit!==0)throw failure('WORKER_START_FAILED',{log:tellingLines(begun.stderr)});
  const up=await waitUnit(state=>state.ActiveState==='failed'||state.ActiveState==='inactive'||
   workerLogFacts(tailText(workerLog)).ready);
  const startMs=Date.now()-asked,read=workerLogFacts(tailText(workerLog));
  const worker={ready:read.ready,lock:read.lock,state:up.ActiveState,killMode:up.KillMode,
   stopMs:stopTimeoutMs(up.TimeoutStopUSec),startMs};
  values.RH_B_WORKER=workerValue(worker);
  const workerVerdict=judgeWorker(worker);
  if(workerVerdict!=='NONE')throw failure(workerVerdict,{message:'state '+up.ActiveState+' result '+up.Result});

  begin('IDLE');
  const askedBefore=health.asked(),idleUntil=Date.now()+IDLE_MS;
  watch.reset();
  let active=true;
  while(Date.now()<idleUntil){
   await sleep(POLL_MS);
   active=active&&(await showWorker()).ActiveState==='active';
  }
  const stored=storeNow(),listed=await researchUnits();
  const idle={active,asked:health.asked()-askedBefore,units:Math.max(watch.peak(),listed.length),
   records:stored.records+stored.pending+stored.locks};
  values.RH_B_IDLE=idleValue(idle);
  const idleVerdict=judgeIdle(idle);
  if(idleVerdict!=='NONE')throw failure(idleVerdict);

  begin('START_TWO');
  await startTest('start-two','second');
  values.RH_B_SUBMIT=submitValue(starts);

  begin('SUBMIT');
  watch.reset();
  const smallRun=buildSmallRunProgram({testSourceHash:world.sourceHash});
  const sent=await program('submit',smallRun,modeArgument(argument,'SUBMIT',planHash),130000);
  submit=sent.report;
  values.RH_B_SUBMIT=submitValue({...starts,outcome:submit?.outcome,
   hashEqual:submit?submit.contract_hash===planHash:undefined});
  const submitVerdict=judgeSubmit(sent,planHash);
  if(submitVerdict!=='NONE')throw failure(submitVerdict,{message:'exit '+sent.exit+' sqlstate '+submit?.sqlstate,
   log:tellingLines(sent.stderr)});
  runId=submit.run_id;

  begin('WAIT');
  const until=Math.min(Date.now()+JOB_WAIT_MS,started+DRIVER_LIMIT_MS-AFTER_JOB_MS);
  const readArgument=modeArgument(argument,'READ',planHash);
  let failures=0,finalSince=null,seen=null;
  for(;;){
   await sleep(READ_EVERY_MS);
   const answer=await program('read',smallRun,readArgument,readLimitMs(until,Date.now()),5000);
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
   const state=(await showWorker()).ActiveState;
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
   rows.found?.status,rows.found?.stop_reason,rows.found?.diagnostic].join(' '),log:await evaluatorLines()});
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
   const names=storageNames(storageRoot),asked=Date.now();
   await systemctl(['stop',WORKER_UNIT],100000);
   const ms=Date.now()-asked,state=await showWorker(),units=await settledUnits();
   const source=await checkSource(release,packages);
   const stopped={ms,state:state.ActiveState,result:state.Result,units:units.length,
    store:storageNames(storageRoot)===names,source:sourceClean(source,packagePyc)};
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
   const units=await settledUnits(),state=(await showWorker()).ActiveState,changes=storeNow();
   values.RH_B_STORE??=storeValue(changes);
   if(units.length)throw failure('UNITS_LEFT');
   if(state==='active')throw failure('STOP_FAILED');
   if(changes.records+changes.pending+changes.locks)throw failure('STORE_CHANGED');
   requireSource(await checkSource(release,packages),packagePyc);
  }catch(error){record(error);}
 }
 try{
  begin('CLEANUP');
  await watch?.stop();
  if(unitWritten){
   await systemctl(['stop',WORKER_UNIT],100000);
   await systemctl(['reset-failed',WORKER_UNIT]);
   fs.rmSync(unitFile,{force:true});
   await systemctl(['daemon-reload']);
  }
  if(world){
   const units=await researchUnits();
   if(units.length)await systemctl(['stop',...units]);
  }
  await health?.close();
  await reader?.close();
  if(world)await dropWorldDatabase({release,adminUrl:env.TEST_DATABASE_URL,name:world.name});
 }catch(error){record(failure('CLEANUP_FAILED',{message:String(error?.code)+' '+String(error?.message)}));}
 clearTimeout(limit);

 step='DONE';
 const finalStatus=()=>statusOf(first?{step:first.step,result:first.code}:{step:'DONE',result:'NONE'});
 values.RH_B_STATUS=finalStatus();
 if(write().length){
  first??={step:'DONE',code:'LINE_INVALID'};
  values.RH_B_STATUS=finalStatus();
  write();
 }
 say('B '+(first?'FAIL':'PASS'));
 // A connection or a timer that is left over must not keep the step open.
 process.exit(first?1:0);
}
