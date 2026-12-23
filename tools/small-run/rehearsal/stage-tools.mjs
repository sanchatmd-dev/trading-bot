// What stages B, C1 and C2 of the Linux rehearsal share: the frame of a stage, one world with its worker unit,
// the watch on the research units, a gate in front of the database and the order of the cases.
// Design: docs/design/small-research-run/linux-rehearsal.md, section 6. Nothing here is a permission.
//
// The child process tools and the release checks come from run.mjs. Only the outer world is disturbed: no
// program text of the release tools and no product module is changed.
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {JOB_FACTS_SQL,parseJobFacts} from '../job-facts.mjs';
import {buildSmallRunStartProgram} from '../start-test-source.mjs';
import {buildSmallRunProgram} from '../submit-source.mjs';
import {CANDIDATE_END_BAR,CASE_WORDS,LEFT_SUMMED,faultValue,formatLines,judgeWorker,leftCounts,leftSum,parseShow,
 statusValue,stopTimeoutMs,tellingLines,workerLogFacts} from './lines.mjs';
import {WORKER_UNIT,createWorldDatabase,diskDevice,dropWorldDatabase,keptArgument,modeArgument,openReader,
 payloadProgram,planArgument,pythonPath,removeNamed,startHealthPage,storageView,syntheticScript,unitText,
 writeStandIn,writeStartFiles,writeWorldConfig} from './world.mjs';

export const PYTHON='/usr/bin/python3.12';
export const POLL_MS=500;
export const READ_EVERY_MS=5000;
export const UNIT_WAIT_MS=60000;
export const CACHE_IMPORTS='import robot_quant.research_chunk, robot_quant.bridge_replay, robot_quant.paper_state, '+
 'robot_quant.spt_custom_evaluator';
export const EVALUATE='import json, sys; from robot_quant.research_chunk import evaluate_chunk; '+
 'evaluate_chunk(json.load(sys.stdin))';
const UNIT_FOLDER=/^robot-quant-[a-z0-9-]+\.service$/;

export const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// The same form as failure() of run.mjs, for the parts that have no stage.
const fault=(code,{message=code,log=[]}={})=>Object.assign(new Error(message),{code,log});

/** The control group folders of the research units, below the group of the user manager and its slices. */
export async function unitFolders(fsp,folder,depth=0,found=[]){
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

/** The processes of one research unit with their state letter. An empty list when its group is gone. */
export async function unitProcesses(root,name,{fsp=fs.promises}={}){
 const wanted=name.endsWith('.service')?name:name+'.service';
 const unit=(await unitFolders(fsp,root)).find(folder=>folder.name===wanted);
 if(!unit)return [];
 let listed;
 try{listed=await fsp.readFile(path.join(unit.full,'cgroup.procs'),'utf8');}
 catch(error){if(['ENOENT','ENODEV'].includes(error.code))return [];throw error;}
 const found=[];
 for(const pid of listed.split(/\s+/).filter(Boolean)){
  try{
   const stat=await fsp.readFile('/proc/'+pid+'/stat','utf8');
   found.push({pid:Number(pid),state:stat.charAt(stat.lastIndexOf(')')+2)});
  }catch{/* The process ended while it was read. */}
 }
 return found;
}

/** Runs test until it gives a truthy value and returns it. The code names the wait that ran out. */
export async function waitFor(test,{limitMs,everyMs=100,code}){
 const until=Date.now()+limitMs;
 for(;;){
  const value=await test();
  if(value)return value;
  if(Date.now()>=until)throw fault(code);
  await sleep(everyMs);
 }
}

/** A TCP gate in front of the database. The first client chunk that holds text is held once: REQUEST keeps it
 * from the server until release(), ANSWER sends it and keeps what the server answers. drop() ends the server side
 * of the held connection. A client that dies while it is held leaves the server side open until drop() or
 * close(). Every other message and connection passes. url names a server on this machine without TLS.
 */
export async function databaseGate({url,text,hold}){
 if(!['REQUEST','ANSWER'].includes(hold)||!text)throw fault('GATE_PATH_WRONG');
 const target=new URL(url);
 const address={host:target.hostname.replace(/^\[|\]$/g,''),port:Number(target.port||5432)};
 const mark=Buffer.from(text,'utf8'),sockets=new Set();
 let held=null,seen=null;
 const fired=new Promise(resolve=>{seen=resolve;});
 const server=net.createServer(client=>{
  const upstream=net.connect(address);
  const link={client,upstream,holding:null,chunks:[],gone:false};
  for(const socket of [client,upstream]){
   sockets.add(socket);
   socket.on('error',()=>{/* The close event follows. */});
   socket.on('close',()=>sockets.delete(socket));
  }
  client.on('data',chunk=>{
   if(link.holding==='REQUEST'){link.chunks.push(chunk);return;}
   if(!held&&chunk.includes(mark)){
    held=link;link.holding=hold;
    if(hold==='REQUEST'){link.chunks.push(chunk);seen();return;}
    upstream.write(chunk);seen();return;
   }
   upstream.write(chunk);
  });
  upstream.on('data',chunk=>{
   if(link.holding==='ANSWER')link.chunks.push(chunk);
   else if(!link.gone)client.write(chunk);
  });
  client.on('close',()=>{link.gone=true;if(!link.holding)upstream.destroy();});
  upstream.on('close',()=>{if(!link.holding)client.end();});
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const gate=new URL(url);
 gate.hostname='127.0.0.1';
 gate.port=String(server.address().port);
 return {url:gate.toString(),
  async held(limitMs){
   let timer=null;
   try{await Promise.race([fired,new Promise((resolve,reject)=>{
    timer=setTimeout(()=>reject(fault('GATE_NOT_HELD')),limitMs);})]);}
   finally{clearTimeout(timer);}
  },
  release(){
   const link=held;
   if(!link?.holding)return;
   const to=link.holding==='REQUEST'?link.upstream:link.client;
   link.holding=null;
   for(const chunk of link.chunks.splice(0))if(!to.destroyed&&!to.writableEnded)to.write(chunk);
   if(link.gone)link.upstream.end();
   else if(link.upstream.destroyed)link.client.end();
  },
  drop(){
   if(!held)return;
   held.holding=null;held.chunks.length=0;
   held.upstream.destroy();held.client.destroy();
  },
  close:()=>new Promise(resolve=>{
   server.close(()=>resolve());
   for(const socket of sockets)socket.destroy();
  })};
}

/** The frame of one stage: the line file $RUNNER_TEMP/rh/<name>.lines, the status and fault lines, the signals and
 * the limit of the whole driver. tail() is added to the status line, and AGAIN:n after it when repeated() was called
 * n times for a case that ran once more. The first fault names the step and the code.
 */
export function createStage({name,steps,limitMs,env,tools,tail=()=>''}){
 const {say,failure,children}=tools;
 const base=path.join(fs.realpathSync(env.RUNNER_TEMP),'rh');
 const dir=path.join(base,name.toLowerCase()),logs=path.join(dir,'logs'),packages=path.join(base,'packages');
 fs.mkdirSync(logs,{recursive:true,mode:0o700});
 const linesFile=path.join(base,name+'.lines'),statusKey='RH_'+name+'_STATUS',faultKey='RH_'+name+'_FAULT';
 const values={},started=Date.now(),halts=[];
 let step='START',first=null,file=null,currentLog='',again=0;
 const statusOf=state=>statusValue({...state,file},steps)+tail()+(again?',AGAIN:'+again:'');
 const write=()=>{
  values[statusKey]??=statusOf(first?{step:first.step,result:first.code}:{step,result:'INCOMPLETE'});
  const {text,invalid}=formatLines(name,values);
  fs.writeFileSync(linesFile+'.tmp',text);
  fs.renameSync(linesFile+'.tmp',linesFile);
  return invalid;
 };
 const update=()=>{delete values[statusKey];return write();};
 const begin=next=>{step=next;update();say(name+' step '+step);};
 const record=error=>{
  const code=typeof error?.code==='string'?error.code:'EXCEPTION';
  say(name+' fault '+step);
  if(first)return;
  first={step,code};
  values[faultKey]=faultValue({step,name:error?.name,code,message:error?.message,
   log:[...tellingLines(tailText(currentLog)).slice(0,3),...(error?.log??[])]});
  update();
 };
 const halt=code=>{
  record(failure(code));
  // After an earlier fault record() writes nothing, so the values that were set since the last step are written here.
  update();
  for(const child of children)child.kill('SIGKILL');
  for(const action of halts)action();
  process.exit(1);
 };
 for(const signal of ['SIGINT','SIGTERM','SIGHUP'])process.on(signal,()=>halt('STOPPED'));
 for(const event of ['uncaughtException','unhandledRejection'])process.on(event,error=>{
  record(error);
  halt('EXCEPTION');
 });
 const limit=setTimeout(()=>halt('DRIVER_TIME_LIMIT'),limitMs);
 values[faultKey]='none';
 update();
 const finish=()=>{
  clearTimeout(limit);
  step='DONE';
  const finalStatus=()=>statusOf(first?{step:first.step,result:first.code}:{step:'DONE',result:'NONE'});
  values[statusKey]=finalStatus();
  if(write().length){
   first??={step:'DONE',code:'LINE_INVALID'};
   values[statusKey]=finalStatus();
   write();
  }
  say(name+' '+(first?'FAIL':'PASS'));
  // A connection or a timer that is left over must not keep the step open.
  process.exit(first?1:0);
 };
 return {base,dir,logs,packages,values,begin,update,record,halt,finish,first:()=>first,
  left:()=>limitMs-(Date.now()-started),setFile(word){file=word;},setLog(logFile){currentLog=logFile;},
  onHalt(action){halts.push(action);},repeated(){again++;update();}};
}

// One light read to find a moment inside a job. The unit name stays in the driver.
const NOW_SQL='SELECT q.status AS job_status,q.phase AS phase,f.status AS foundation_status,f.stop_reason AS stop_reason,'+
 '(SELECT count(*)::int FROM quant_job_steps s WHERE s.run_id=q.run_id) AS steps,c.step_id,c.next_bar,c.unit_name '+
 'FROM quant_jobs q LEFT JOIN quant_research_foundation r ON r.run_id=q.run_id '+
 'LEFT JOIN quant_foundation_jobs f ON f.job_id=r.job_id '+
 'LEFT JOIN LATERAL (SELECT step_id,next_bar,unit_name FROM quant_research_chunks x WHERE x.run_id=q.run_id '+
 "AND x.step_id LIKE 'candidate:%' AND (x.unit_name IS NOT NULL OR x.next_bar<$2) "+
 'ORDER BY (x.unit_name IS NULL),x.step_id LIMIT 1) c ON TRUE '+
 'WHERE q.idempotency_key=$1 ORDER BY q.created_at,q.run_id LIMIT 1';
// What must be empty before a world serves the next case.
const CLEAN_SQL="SELECT (SELECT count(*)::int FROM quant_jobs WHERE status IN ('QUEUED','RUNNING')) AS jobs,"+
 "(SELECT count(*)::int FROM quant_foundation_jobs WHERE status NOT IN ('CANCELLED','SUCCEEDED')) AS open_rows,"+
 '(SELECT count(*)::int FROM quant_io_launches) AS launches';

const sameCounts=report=>JSON.stringify(report.counts_before)===JSON.stringify(report.counts_after);

/** One world: folders, stand-in, database, health page, start files, settings, reader and the unit watch. folder is
 * empty for the folder of the stage, else a folder below it. A world that cannot be opened leaves no database, page
 * or reader behind. decision: S or C, the start file that stage A chose.
 */
export async function openStageWorld({stage,tools,env,release,decision,folder=''}){
 const {run,launch,must,researchUnits,failure}=tools;
 const {packages}=stage;
 const dir=folder?path.join(stage.dir,folder):stage.dir,logs=path.join(dir,'logs');
 fs.mkdirSync(logs,{recursive:true,mode:0o700});
 const unitFile=path.join(os.homedir(),'.config','systemd','user',WORKER_UNIT);
 const storageRoot=path.join(dir,'storage'),workDir=path.join(dir,'seed');
 const uid=()=>process.getuid();
 let db=null,health=null,reader=null,watch=null,device=null,files=null,startFile=null,config=null,before=null;
 try{
  for(const each of [storageRoot,workDir])fs.mkdirSync(each,{recursive:true,mode:0o700});
  writeStandIn(packages,(await syntheticScript(release)).sourceHash);
  device=diskDevice(dir);
  try{db=await createWorldDatabase({release,adminUrl:env.TEST_DATABASE_URL,storageRoot,workDir});}
  catch(error){throw failure('WORLD_FAILED',{message:String(error?.code)+' '+String(error?.message)});}
  health=await startHealthPage();
  files=writeStartFiles({dir:path.join(dir,'start'),release,interpreter:PYTHON,packages});
  startFile=files[decision];
  config=await writeWorldConfig({dir,release,world:db,storageRoot,device,healthUrl:health.url,
   runtime:{xdg:env.XDG_RUNTIME_DIR,bus:env.DBUS_SESSION_BUS_ADDRESS},startFile});
  if(decision==='C')await must('CACHE_FILL_FAILED',PYTHON,['-c',CACHE_IMPORTS],{cwd:dir,env:{PATH:env.PATH,
   PYTHONPATH:pythonPath(release,packages),PYTHONNOUSERSITE:'1',PYTHONPYCACHEPREFIX:files.cacheFull}});
  reader=await openReader({release,url:db.databaseUrl});
  before=storageView(storageRoot);
  watch=unitWatch({root:'/sys/fs/cgroup/user.slice/user-'+uid()+'.slice/user@'+uid()+'.service'});
  watch.start();
 }catch(error){
  try{await health?.close();}catch{}
  try{await reader?.close();}catch{}
  try{if(db)await dropWorldDatabase({release,adminUrl:env.TEST_DATABASE_URL,name:db.name});}catch{}
  throw error;
 }

 const world={dir,logs,storageRoot,db,reader,health,watch,files,startFile,device,config,before,
  workerLog:path.join(logs,'worker.log'),workerUp:false};
 let unitWritten=false,haltSet=false,payload=null,planned=null,planText=null,sent=0,started=0,workers=0;

 const systemctl=(args,timeoutMs=30000)=>run('systemctl',['--user',...args],{timeoutMs});
 const showWorker=async()=>parseShow((await systemctl(['show',WORKER_UNIT,
   '--property=LoadState,ActiveState,SubState,KillMode,TimeoutStopUSec,Result,ExecMainStatus,MainPID'],15000)).stdout);
 // The unit of the worker with one stop mode. A failed state of an earlier unit is cleared.
 const writeUnit=async(killMode,logFile)=>{
  fs.mkdirSync(path.dirname(unitFile),{recursive:true});
  fs.writeFileSync(unitFile,unitText({node:process.execPath,release,envFile:config.envFile,logFile,
   devicePath:device.devicePath,killMode}),{mode:0o600});
  unitWritten=true;world.workerLog=logFile;stage.setLog(logFile);
  if(!haltSet){
   haltSet=true;
   stage.onHalt(()=>{spawnSync('systemctl',['--user','stop','--no-block',WORKER_UNIT],{timeout:10000});});
  }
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
 const settledUnits=async()=>{
  let units=await researchUnits();
  // The manager removes a finished unit a moment after its client has left, so a unit gets about 3 s to go.
  for(let again=0;units.length&&again<15;again++){await sleep(200);units=await researchUnits();}
  return units;
 };
 // The input of the first block of one PLAN argument, for evaluatorLines.
 const makePayload=async argument=>{
  const made=await run(process.execPath,['--input-type=module','-',argument],{input:payloadProgram(db.sourceHash),
   cwd:release,env:{...config.env,QUANT_RESEARCH_PYTHON:startFile,PATH:env.PATH},timeoutMs:60000,maxBytes:8388608});
  payload=made.exit===0?made.stdout:null;
 };
 // The first block once more outside a unit, on the synthetic data of this world. Only the error lines are kept.
 const evaluatorLines=async()=>{
  if(!payload)return ['Error: no input for the evaluator'];
  const ran=await run(PYTHON,['-c',EVALUATE],{input:payload,cwd:dir,timeoutMs:30000,env:{PATH:env.PATH,
   PYTHONPATH:pythonPath(release,packages),PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1'}});
  return ran.exit===0?['Error: the evaluator answers outside a unit']:tellingLines(ran.stderr).slice(0,4);
 };
 // One run of a program of the release tools, with the settings of the worker and the start file.
 const launchProgram=(name,text,input,{timeoutMs,graceMs=60000,env:overlay={}}={})=>{
  const {child,done}=launch(process.execPath,['--input-type=module','-',input],{input:text,cwd:release,
   env:{...config.env,QUANT_RESEARCH_PYTHON:startFile,PATH:env.PATH,...overlay},timeoutMs,graceMs});
  return {child,done:done.then(result=>{
   fs.writeFileSync(path.join(logs,name+'.out'),result.stdout);
   fs.writeFileSync(path.join(logs,name+'.err'),result.stderr);
   const lines=result.stdout.split('\n').filter(Boolean);
   let report=null;
   if(lines.length===1)try{report=JSON.parse(lines[0]);}catch{}
   return {...result,report};
  })};
 };
 const program=(name,text,input,timeoutMs,graceMs)=>launchProgram(name,text,input,{timeoutMs,graceMs}).done;
 const plan=async()=>{
  if(planned)return planned;
  const argument=planArgument(db,'rehearsal-'+randomUUID()),asked=Date.now();
  const result=await program('plan',buildSmallRunProgram({testSourceHash:db.sourceHash}),argument,120000);
  const report=result.report;
  if(result.exit!==0||report?.outcome!=='PLANNED'||report.bars?.count!==5250)
   throw failure(report?.refusal??(result.timedOut?'PROGRAM_TIMEOUT':'PLAN_FAILED'),
    {message:'exit '+result.exit+' sqlstate '+report?.sqlstate,log:tellingLines(result.stderr)});
  if(!sameCounts(report))throw failure('ROWS_CHANGED');
  planText=argument;
  planned={planHash:report.contract_hash,ms:Date.now()-asked};
  return planned;
 };
 const send=(mode,key,{url,timeoutMs}={})=>{
  if(!planned)throw failure('PLAN_FAILED',{message:'no plan before '+mode});
  return launchProgram(mode.toLowerCase()+'-'+(++sent),buildSmallRunProgram({testSourceHash:db.sourceHash}),
   modeArgument(planArgument(db,key),mode,planned.planHash),
   {timeoutMs:timeoutMs??(mode==='SUBMIT'?130000:90000),env:url?{DATABASE_URL:url}:{}});
 };
 const startTest=async({kept,env:overlay={}}={})=>{
  const argument=planText??planArgument(db,'rehearsal-'+randomUUID());
  const {exit,timedOut,report,stderr}=await launchProgram('start-'+(++started),
   buildSmallRunStartProgram({testSourceHash:db.sourceHash}),kept?keptArgument(argument,kept):argument,
   {timeoutMs:Math.max(1000,Math.min(320000,stage.left()-60000)),env:overlay}).done;
  return {exit,timedOut,report,stderr};
 };
 const startWorker=async({locks=['NOT_NEEDED']}={})=>{
  // A new log file for each start, so the ready line of an earlier worker is not read.
  const logFile=path.join(logs,'worker-'+(++workers)+'.log');
  await writeUnit('mixed',logFile);
  const asked=Date.now();
  world.workerUp=true;
  const begun=await systemctl(['start',WORKER_UNIT]);
  if(begun.exit!==0)throw failure('WORKER_START_FAILED',{log:tellingLines(begun.stderr)});
  const up=await waitUnit(state=>state.ActiveState==='failed'||state.ActiveState==='inactive'||
   workerLogFacts(tailText(logFile)).ready);
  const ms=Date.now()-asked,read=workerLogFacts(tailText(logFile));
  const verdict=judgeWorker({ready:read.ready,lock:locks.includes(read.lock)?'NOT_NEEDED':read.lock,
   state:up.ActiveState,killMode:up.KillMode,stopMs:stopTimeoutMs(up.TimeoutStopUSec)});
  if(verdict!=='NONE')throw failure(verdict,{message:'state '+up.ActiveState+' result '+up.Result});
  return {pid:Number(up.MainPID),ms,lock:read.lock,state:up.ActiveState};
 };
 const stopWorker=async()=>{
  const asked=Date.now();
  await systemctl(['stop',WORKER_UNIT],100000);
  const ms=Date.now()-asked,shown=await showWorker(),units=await settledUnits();
  world.workerUp=shown.ActiveState==='active';
  return {ms,state:shown.ActiveState,result:shown.Result,units:units.length};
 };
 const facts=async key=>{
  const asked=Date.now();
  try{
   const rows=await reader.db.transaction(async()=>{
    await reader.db.query('SET TRANSACTION READ ONLY');
    await reader.db.query("SET LOCAL lock_timeout='100ms'");
    return (await reader.db.query(JOB_FACTS_SQL,[key])).rows;
   });
   return {facts:parseJobFacts(rows),ms:Date.now()-asked,lockWait:false};
  }catch(error){
   if(error.code!=='55P03')throw error;
   return {facts:null,ms:Date.now()-asked,lockWait:true};
  }
 };
 const now=async key=>{
  const [row]=(await reader.db.query(NOW_SQL,[key,CANDIDATE_END_BAR])).rows;
  return row?{job:row.job_status,phase:row.phase,found:row.foundation_status,stop:row.stop_reason,steps:row.steps,
   step_id:row.step_id,next_bar:row.next_bar,unit_name:row.unit_name}:null;
 };
 const left=()=>leftCounts(world.before,storageView(storageRoot));
 const clean=async({worker=false,allow}={})=>{
  if((await settledUnits()).length)return 'UNITS_LEFT';
  const [row]=(await reader.db.query(CLEAN_SQL)).rows;
  if(row.jobs||row.open_rows||row.launches)return 'NOT_CLEAN';
  const counts=left();
  if(allow?LEFT_SUMMED.some(name=>counts[name]!==(allow[name]??0)):leftSum(counts))return 'LEFTOVER_WRONG';
  const active=(await showWorker()).ActiveState==='active';
  if(active!==worker)return active?'WORKER_STILL_ACTIVE':'WORKER_DIED';
  return true;
 };
 const close=async()=>{
  await watch.stop();
  if(unitWritten){
   await systemctl(['stop',WORKER_UNIT],100000);
   await systemctl(['reset-failed',WORKER_UNIT]);
   fs.rmSync(unitFile,{force:true});
   await systemctl(['daemon-reload']);
   unitWritten=false;world.workerUp=false;
  }
  const units=await researchUnits();
  if(units.length)await systemctl(['stop',...units]);
  await health.close();
  await reader.close();
  await dropWorldDatabase({release,adminUrl:env.TEST_DATABASE_URL,name:db.name});
 };
 return Object.assign(world,{systemctl,showWorker,writeUnit,waitUnit,settledUnits,makePayload,evaluatorLines,
  launchProgram,program,plan,send,startTest,startWorker,stopWorker,facts,now,clean,left,close});
}

/** The order of the cases of one stage. open(n) makes the world n. A case gives {word,code,values}; OK is as
 * wanted, WRONG another end or a throw, MISSED a moment that was not hit: the case runs once more in a new world.
 * After a case that is not OK the world is closed, unless the result or the error says keep. dirty in a result or an
 * error says that the case leaves its world unclean by design (a killed worker), so nothing of it is reported.
 *
 * Nothing is removed without a word (packet, rules 2 and 7): a world that passed a case is proven clean before the
 * next case and before drop(), and every close records the units and leftovers that it finds before it removes them.
 * A leftover that stays after a world is closed is thrown, and the stage ends with it. lastLeft is the number of
 * leftovers that the last close found, or null when that close did not reach the count.
 */
export function createCases({stage,open}){
 let current=null,made=0,lastLeft=null,dirty=false;
 const counts={ok:0,wrong:0,missed:0};
 const world=async()=>{
  current??=await open(++made);
  return current;
 };
 const closeCurrent=async()=>{
  if(!current)return;
  const closing=current,byDesign=dirty;
  current=null;dirty=false;lastLeft=null;
  // The stage keeps its first fault, so after a case fault this adds no line.
  const report=(code,message)=>{if(!byDesign)stage.record(fault(code,{message}));};
  try{
   if(closing.workerUp&&(await closing.stopWorker()).state==='active')throw fault('WORKER_STILL_ACTIVE');
   const units=await closing.settledUnits();
   if(units.length){
    report('UNITS_LEFT','units before the close of a world '+units.length);
    await closing.systemctl(['stop',...units]);
    if((await closing.settledUnits()).length)throw fault('UNITS_LEFT');
   }
   const found=closing.left();
   lastLeft=leftSum(found);
   if(lastLeft){
    report('LEFTOVER_WRONG','left before the removal '+
     LEFT_SUMMED.filter(name=>found[name]).map(name=>name+' '+found[name]).join(' '));
    removeNamed(closing.storageRoot,storageView(closing.storageRoot),closing.before);
    if(leftSum(closing.left()))throw fault('LEFTOVER_WRONG');
   }
  }finally{await closing.close();}
 };
 const close=async()=>{
  try{await closeCurrent();}
  catch(error){stage.record(error);throw error;}
 };
 // True when the current world is clean. Else the code of World.clean, or of its throw, is recorded.
 const proven=async before=>{
  let state;
  try{state=await current.clean({worker:current.workerUp});}
  catch(error){state=typeof error?.code==='string'?error.code:'EXCEPTION';}
  if(state===true)return true;
  stage.record(fault(state,{message:'not clean before '+before}));
  return false;
 };
 /** Closes the current world after its proof. */
 const drop=async()=>{
  if(current&&!dirty)await proven('the close of the world');
  await close();
 };
 /** open:false gives fn the current world or null; prove:false takes the current world as it is. */
 const run=async(name,needMs,fn,{open:opens=true,prove=true}={})=>{
  stage.begin(name);
  for(let attempt=1;;attempt++){
   // Each attempt needs its own time, else only the limit of the driver ends it, without a clean-up.
   if(stage.left()<needMs+60000){
    if(attempt>1)counts.missed++;
    stage.record(fault('NO_TIME'));
    return {word:null,code:'NO_TIME',values:null};
   }
   if(attempt>1)stage.repeated?.();
   // A world that is dirty by design serves no case that wants a proven one.
   if(prove&&current&&(dirty||!await proven(name)))await close();
   let result;
   try{result=await fn(opens?await world():current,attempt);}
   catch(error){result={word:'WRONG',code:typeof error?.code==='string'?error.code:'EXCEPTION',values:null,error};}
   if(current&&(result?.dirty||result?.error?.dirty))dirty=true;
   const said=CASE_WORDS.includes(result?.word)?result.word:null;
   if(said==='OK'){counts.ok++;return result;}
   if(said==='MISSED'&&attempt===1){await close();continue;}
   if(said)counts[said.toLowerCase()]++;
   const code=result?.code&&result.code!=='NONE'?result.code:said==='MISSED'?'MOMENT_MISSED':'CASE_WRONG';
   stage.record(result?.error??fault(code,{message:result?.message,log:result?.log}));
   if(!(result?.keep||result?.error?.keep))await close();
   return result;
  }
 };
 return {run,world,drop,current:()=>current,counts:()=>({...counts}),lastLeft:()=>lastLeft};
}
