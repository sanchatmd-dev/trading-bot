// The driver of the Linux rehearsal of the small research run.
// Design: docs/design/small-research-run/linux-rehearsal.md, section 6. Nothing here is a permission.
//
//   node tools/small-run/rehearsal/run.mjs A
//   node tools/small-run/rehearsal/run.mjs B     (after A passed; its steps are in stage-b.mjs)
//   node tools/small-run/rehearsal/run.mjs C1    (after B passed; ends of a job, stage-c1.mjs)
//   node tools/small-run/rehearsal/run.mjs C2    (after B passed; disturbances, stage-c2.mjs)
//
// It runs on a disposable Linux machine only. It prints step names and fixed codes, keeps the output of its
// child processes in files under RUNNER_TEMP, and writes the result lines of a stage to RUNNER_TEMP/rh/<stage>.lines
// after every step. The line file is written also when a step fails or the driver is stopped. Exit 0 means PASS.
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {buildSmallRunStartProgram} from '../start-test-source.mjs';
import {buildSmallRunProgram} from '../submit-source.mjs';
import {cleanValue,coldValue,faultValue,formatLines,judgeKept,judgeStart,keptValue,majorsValue,planValue,
 refuseValue,runnerValue,slowestWarm,sourceValue,startFileFor,startValue,statusValue,tellingLines} from './lines.mjs';
import {createWorldDatabase,diskDevice,dropWorldDatabase,keptArgument,openReader,payloadProgram,planArgument,
 pythonPath,startHealthPage,storageNames,syntheticScript,writeKeptLeftovers,writeStandIn,writeStartFiles,
 writeWorldConfig} from './world.mjs';

const RELEASE_COMMIT='e57963548381768c038986ce1abcc7848f41c6d2';
const RELEASE_TREE='8dc0cb066cea07012984485c8845196569f1cc4b';
const PYTHON='/usr/bin/python3.12';
// Below the limit of the workflow step, so the driver can still write its lines. It does not clean up then.
const DRIVER_LIMIT_MS=540000;
const CACHE_IMPORTS='import robot_quant.research_chunk, robot_quant.bridge_replay, robot_quant.paper_state, '+
 'robot_quant.spt_custom_evaluator';
const EVALUATE='import json, sys; from robot_quant.research_chunk import evaluate_chunk; '+
 'evaluate_chunk(json.load(sys.stdin))';
// Faults of the start test that do not say what the evaluator did: it may have refused the input.
const EVALUATOR_FAULTS=['EVALUATION_FAILED','INVALID_EVALUATION_RESPONSE','QUANT_IO_TELEMETRY_UNAVAILABLE'];

const say=text=>process.stdout.write('REHEARSAL '+text+'\n');
const failure=(code,{message=code,log=[]}={})=>Object.assign(new Error(message),{code,log});
const children=new Set();

/** One child process without a shell, with a time limit and an output cap. done never rejects. */
function launch(file,args,{input='',env=process.env,cwd,timeoutMs=60000,graceMs=0,maxBytes=1048576}={}){
 let child;
 const ended=new Promise(resolve=>{
  const chunks={out:[],err:[]},sizes={out:0,err:0},timers=[];
  let timedOut=false,done=false;
  const finish=(exit,problem='')=>{
   if(done)return;
   done=true;timers.forEach(clearTimeout);children.delete(child);
   resolve({exit,timedOut,stdout:Buffer.concat(chunks.out).toString('utf8'),
    stderr:Buffer.concat(chunks.err).toString('utf8')+problem});
  };
  try{child=spawn(file,args,{env,cwd,shell:false,stdio:['pipe','pipe','pipe']});}
  catch(error){finish(null,'\nError: spawn '+error.code);return;}
  children.add(child);
  timers.push(setTimeout(()=>{
   timedOut=true;
   child.kill(graceMs?'SIGTERM':'SIGKILL');
   if(graceMs)timers.push(setTimeout(()=>child.kill('SIGKILL'),graceMs));
  },timeoutMs));
  for(const [name,stream] of [['out',child.stdout],['err',child.stderr]])stream.on('data',data=>{
   if(sizes[name]<maxBytes){chunks[name].push(data);sizes[name]+=data.length;}
  });
  child.on('error',error=>finish(null,'\nError: spawn '+error.code));
  child.on('close',exit=>finish(exit));
  child.stdin.on('error',()=>{});
  child.stdin.end(input);
 });
 // The promise runs its body at once, so child is set here unless the spawn itself threw.
 return {child,done:ended};
}
const run=(...args)=>launch(...args).done;

async function must(code,file,args,options){
 const result=await run(file,args,options);
 if(result.exit!==0)throw failure(code,{message:code+' exit '+result.exit,log:tellingLines(result.stderr)});
 return result;
}

/** The Python cache folders below a folder and the entries inside them. */
function countCaches(folder){
 let count=0;
 for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
  if(!entry.isDirectory())continue;
  if(entry.name==='__pycache__')count+=1+fs.readdirSync(path.join(folder,entry.name)).length;
  else count+=countCaches(path.join(folder,entry.name));
 }
 return count;
}

/** The release is the pinned commit, holds nothing but its installed packages and no Python cache folder. A wheel
 * may ship cache files, so the package folder is only compared with its first count.
 */
async function checkSource(release,packages){
 const git=async args=>(await must('GIT_FAILED','git',['-C',release,...args])).stdout.trim();
 const head=await git(['rev-parse','HEAD'])===RELEASE_COMMIT;
 const tree=await git(['rev-parse','HEAD^{tree}'])===RELEASE_TREE;
 const lines=(await git(['status','--porcelain','--ignored'])).split('\n').filter(Boolean);
 return {head,tree,status:lines.every(line=>line.trim()==='!! node_modules/'),
  pyc:countCaches(path.join(release,'quant_lab')),packagePyc:countCaches(packages)};
}

const sourceClean=(source,packagePyc)=>source.head&&source.tree&&source.status&&source.pyc===0&&
 source.packagePyc===packagePyc;

function requireSource(source,packagePyc=source.packagePyc){
 if(!source.head||!source.tree)throw failure('RELEASE_MISMATCH');
 if(!source.status)throw failure('SOURCE_DIRTY');
 if(!sourceClean(source,packagePyc))throw failure('PYCACHE_PRESENT');
}

async function researchUnits(){
 const listed=await must('UNIT_LIST_FAILED','systemctl',
  ['--user','list-units','--all','--plain','--no-legend','robot-quant-*'],{timeoutMs:15000});
 return listed.stdout.split('\n').map(line=>line.trim().split(/\s+/)[0]).filter(Boolean);
}

async function stageA(env){
 const needed=['SMALL_RUN_RELEASE','TEST_DATABASE_URL','RUNNER_TEMP','XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS'];
 const base=path.join(fs.realpathSync(env.RUNNER_TEMP),'rh');
 const dir=path.join(base,'a'),logs=path.join(dir,'logs'),packages=path.join(base,'packages');
 fs.mkdirSync(logs,{recursive:true,mode:0o700});
 const linesFile=path.join(base,'A.lines');
 const values={};
 let step='START',first=null,decision=null;
 const status=()=>statusValue(first?{step:first.step,result:first.code,file:decision}:
  {step,result:'INCOMPLETE',file:decision});
 const write=()=>{
  values.RH_A_STATUS??=status();
  const {text,invalid}=formatLines('A',values);
  fs.writeFileSync(linesFile+'.tmp',text);
  fs.renameSync(linesFile+'.tmp',linesFile);
  return invalid;
 };
 const update=()=>{values.RH_A_STATUS=status();return write();};
 const begin=name=>{step=name;update();say('A step '+name);};
 // The first fault names the step and the code of the status line.
 const record=error=>{
  const code=typeof error?.code==='string'?error.code:'EXCEPTION';
  say('A fault '+step);
  if(first)return;
  first={step,code};
  values.RH_A_FAULT=faultValue({step,name:error?.name,code,message:error?.message,log:error?.log??[]});
  update();
 };
 const halt=code=>{
  record(failure(code));
  update();
  for(const child of children)child.kill('SIGKILL');
  process.exit(1);
 };
 for(const name of ['SIGINT','SIGTERM','SIGHUP'])process.on(name,()=>halt('STOPPED'));
 for(const name of ['uncaughtException','unhandledRejection'])process.on(name,error=>{
  record(error);
  halt('EXCEPTION');
 });
 const limit=setTimeout(()=>halt('DRIVER_TIME_LIMIT'),DRIVER_LIMIT_MS);
 values.RH_A_FAULT='none';
 update();

 let release=null,world=null,reader=null,health=null,files=null,before=null,storageRoot=null,packagePyc=null;
 try{
  if(needed.some(name=>!env[name]))throw failure('ENVIRONMENT');
  release=fs.realpathSync(env.SMALL_RUN_RELEASE);

  begin('RUNNER');
  const uid=process.getuid();
  const controllers=fs.readFileSync('/sys/fs/cgroup/user.slice/user-'+uid+'.slice/user@'+uid+
   '.service/cgroup.controllers','utf8').trim().split(/\s+/);
  const ext4=fs.statfsSync(dir).type===0xEF53;
  let device=null,deviceFault=null;
  try{device=diskDevice(dir);}catch(error){deviceFault=error;}
  values.RH_A_RUNNER=runnerValue({controllers,ext4,part:device?.part});
  const versions={node:process.versions.node,kernel:os.release(),
   systemd:(await run('systemctl',['--version'])).stdout.split('\n')[0].split(' ')[1],
   python:(await run(PYTHON,['--version'])).stdout};
  values.RH_A_MAJORS=majorsValue(versions);
  const admin=await openReader({release,url:env.TEST_DATABASE_URL});
  try{values.RH_A_MAJORS=majorsValue({...versions,pg:await admin.version()});}finally{await admin.close();}
  if(!['cpu','io','memory','pids'].every(name=>controllers.includes(name)))throw failure('CONTROLLERS_MISSING');
  if(!ext4)throw failure('FS_NOT_EXT4');
  if(deviceFault)throw deviceFault;

  begin('SOURCE');
  const source=await checkSource(release,packages);
  values.RH_A_SOURCE=sourceValue(source);
  requireSource(source);
  packagePyc=source.packagePyc;

  begin('PYTHON');
  const {sourceHash}=await syntheticScript(release);
  writeStandIn(packages,sourceHash);
  const python=(code,paths)=>run(PYTHON,['-c',code],{cwd:dir,env:{PATH:env.PATH,PYTHONDONTWRITEBYTECODE:'1',
   PYTHONNOUSERSITE:'1',...(paths?{PYTHONPATH:paths}:{})}});
  const bare=await python('import pydantic',null);
  const found=await python('import sys, pydantic; sys.stdout.write(pydantic.__file__)',pythonPath(release,packages));
  const packaged=found.exit===0&&found.stdout.startsWith(packages+'/');
  values.RH_A_SOURCE=sourceValue({...source,bare:bare.exit===0,packaged});
  if(!packaged)throw failure('PYDANTIC_MISSING',{log:tellingLines(found.stderr)});
  const standIn=await python('import sys, robot_quant.spt_evaluator as t; sys.stdout.write(t.SOURCE_HASH)',
   pythonPath(release,packages));
  if(standIn.exit!==0||standIn.stdout!==sourceHash)
   throw failure('STANDIN_MISSING',{log:tellingLines(standIn.stderr)});

  begin('WORLD');
  storageRoot=path.join(dir,'storage');
  const workDir=path.join(dir,'seed');
  for(const folder of [storageRoot,workDir])fs.mkdirSync(folder,{recursive:true,mode:0o700});
  try{world=await createWorldDatabase({release,adminUrl:env.TEST_DATABASE_URL,storageRoot,workDir});}
  catch(error){throw failure('WORLD_FAILED',{message:String(error?.code)+' '+String(error?.message)});}
  health=await startHealthPage();
  files=writeStartFiles({dir:path.join(base,'start'),release,interpreter:PYTHON,packages});
  const config=await writeWorldConfig({dir,release,world,storageRoot,device,healthUrl:health.url,
   runtime:{xdg:env.XDG_RUNTIME_DIR,bus:env.DBUS_SESSION_BUS_ADDRESS},startFile:files.S});
  await must('CACHE_FILL_FAILED',PYTHON,['-c',CACHE_IMPORTS],{cwd:dir,env:{PATH:env.PATH,
   PYTHONPATH:pythonPath(release,packages),PYTHONNOUSERSITE:'1',PYTHONPYCACHEPREFIX:files.cacheFull}});
  reader=await openReader({release,url:world.databaseUrl});
  before={names:storageNames(storageRoot),rows:await reader.counts()};

  const argument=planArgument(world,'rehearsal-'+randomUUID());
  const program=async(name,text,startFile,timeoutMs,input=argument)=>{
   const result=await run(process.execPath,['--input-type=module','-',input],{input:text,cwd:release,
    env:{...config.env,QUANT_RESEARCH_PYTHON:startFile,PATH:env.PATH},timeoutMs,graceMs:60000});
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
   const made=await run(process.execPath,['--input-type=module','-',argument],{input:payloadProgram(world.sourceHash),
    cwd:release,env:{...config.env,QUANT_RESEARCH_PYTHON:files.S,PATH:env.PATH},timeoutMs:60000,maxBytes:8388608});
   if(made.exit!==0)return ['Error: no input for the evaluator',...tellingLines(made.stderr)];
   const ran=await run(PYTHON,['-c',EVALUATE],{input:made.stdout,cwd:dir,timeoutMs:30000,env:{PATH:env.PATH,
    PYTHONPATH:pythonPath(release,packages),PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1'}});
   return ran.exit===0?['Error: the evaluator answers outside a unit']:tellingLines(ran.stderr);
  };

  begin('PLAN');
  const plan=await program('plan',buildSmallRunProgram({testSourceHash:world.sourceHash}),files.S,120000);
  if(plan.exit!==0||plan.report?.outcome!=='PLANNED'||plan.report.bars?.count!==5250)
   throw failure(plan.report?.refusal??(plan.timedOut?'PROGRAM_TIMEOUT':'PLAN_FAILED'),
    {message:'exit '+plan.exit+' sqlstate '+plan.report?.sqlstate,log:tellingLines(plan.stderr)});
  const hashes=[plan.report.contract_hash];
  let countsEqual=sameCounts(plan.report);
  const planLine=()=>{values.RH_A_PLAN=planValue({plans:hashes.length,
   hashEqual:hashes.every(value=>value===hashes[0]),countsEqual,bars:plan.report.bars.count});};
  planLine();

  const startText=buildSmallRunStartProgram({testSourceHash:world.sourceHash});
  for(const [name,startFile,key] of [['S',files.S,'RH_A_S'],['N',files.N,'RH_A_N'],['C',files.C,'RH_A_C'],
   ['COLD',files.S,null]]){
   begin('START_'+name);
   if(name==='COLD'){
    await must('DROP_FAILED','sync',[]);
    await must('DROP_FAILED','sudo',['-n','sysctl','-w','vm.drop_caches=3']);
   }
   const result=await program('start-'+name,startText,startFile,320000);
   if(key)values[key]=startValue(result.report);
   else values.RH_A_S=coldValue(values.RH_A_S??'NA',result.report);
   if(result.report?.plan?.ok===true){
    hashes.push(result.report.plan.contract_hash);
    countsEqual=countsEqual&&sameCounts(result.report.plan);
    planLine();
   }
   if(name==='S'){
    decision=startFileFor(slowestWarm(result.report));
    if(decision)fs.writeFileSync(path.join(base,'start-file'),decision+'\n');
   }
   const verdict=judgeStart(result,name);
   if(verdict!=='NONE'){
    const tries=(result.report?.tries??[]).map(entry=>[entry.n,entry.code,entry.phase,entry.cause].join(':'));
    const evaluator=name==='S'&&result.exit===2&&
     (result.report?.tries??[]).some(entry=>EVALUATOR_FAULTS.includes(entry.code))?await evaluatorLines():[];
    record(failure(verdict,{message:['exit',result.exit,'sqlstate',result.report?.plan?.sqlstate,
     ...tries].join(' '),log:[...evaluator,...tellingLines(result.stderr)]}));
    // After an exit other than 0 or 2 the state is not known: no further process starts.
    if(result.exit!==0&&result.exit!==2)break;
   }
   update();
  }
  if(!first){
   if(hashes.length!==5||!hashes.every(value=>value===hashes[0]))throw failure('HASH_DIFFERS');
   if(!countsEqual)throw failure('ROWS_CHANGED');

   begin('REFUSE');
   const calls={PATH:env.PATH,PYTHONPATH:pythonPath(release,null)};
   const call=(args,paths=calls)=>run(files.S,args,{cwd:release,env:paths});
   const module=await call(['-m','robot_quant.research_engine']);
   const extra=await call(['-m','robot_quant.research_chunk','extra']);
   const other=await call(['-m','robot_quant.research_chunk'],{...calls,PYTHONPATH:release+'/quant_lab/src'});
   values.RH_A_REFUSE=refuseValue({module:module.exit,args:extra.exit,path:other.exit});
   if([module,extra,other].some(result=>result.exit!==64))throw failure('REFUSE_WRONG_EXIT');

   // Leftovers of stopped jobs: refused without kept, started with it. They are removed before the end check.
   begin('KEPT');
   const leftovers=writeKeptLeftovers(storageRoot),runs={};
   try{
    for(const [name,input] of [['without',argument],['kept',keptArgument(argument,leftovers.kept)]]){
     const result=await program('start-'+name,startText,files.S,320000,input);
     runs[name]=result;
     values.RH_A_KEPT=keptValue(runs);
     const verdict=judgeKept(result,name==='kept');
     // A fault ends the case, so no second process follows a state that is not known.
     if(verdict!=='NONE')throw failure(verdict,{message:['exit',result.exit,'sqlstate',
      result.report?.plan?.sqlstate].join(' '),log:tellingLines(result.stderr)});
     if(result.report.plan?.contract_hash!==hashes[0])throw failure('HASH_DIFFERS');
     if(!sameCounts(result.report.plan))throw failure('ROWS_CHANGED');
     update();
    }
   }finally{leftovers.remove();}
  }
 }catch(error){record(error);}

 // The end check runs after a fault too, so the line shows what stayed. It reports before anything is removed.
 if(before){
  try{
   begin('END');
   let units=await researchUnits();
   // The manager removes a finished unit a moment after its client has left, so a unit gets about 3 s to go.
   for(let again=0;units.length&&again<15;again++){
    await new Promise(resolve=>setTimeout(resolve,200));
    units=await researchUnits();
   }
   const store=storageNames(storageRoot)===before.names,rows=await reader.counts()===before.rows;
   const source=await checkSource(release,packages);
   const cacheEmpty=fs.readdirSync(files.cacheNone).length===0;
   values.RH_A_CLEAN=cleanValue({store,units:units.length,rows,source:sourceClean(source,packagePyc),cacheEmpty});
   if(!store)throw failure('STORE_CHANGED');
   if(units.length)throw failure('UNITS_LEFT');
   if(!rows)throw failure('ROWS_CHANGED');
   requireSource(source,packagePyc);
   if(!cacheEmpty)throw failure('CACHE_N_NOT_EMPTY');
  }catch(error){record(error);}
 }
 try{
  begin('CLEANUP');
  if(world){
   const units=await researchUnits();
   if(units.length)await run('systemctl',['--user','stop',...units],{timeoutMs:30000});
  }
  await health?.close();
  await reader?.close();
  if(world)await dropWorldDatabase({release,adminUrl:env.TEST_DATABASE_URL,name:world.name});
 }catch(error){record(failure('CLEANUP_FAILED',{message:String(error?.code)+' '+String(error?.message)}));}
 clearTimeout(limit);

 const finalStatus=()=>statusValue(first?{step:first.step,result:first.code,file:decision}:
  {step:'DONE',result:'NONE',file:decision});
 values.RH_A_STATUS=finalStatus();
 if(write().length){
  first??={step:'DONE',code:'LINE_INVALID'};
  values.RH_A_STATUS=finalStatus();
  write();
 }
 say('A '+(first?'FAIL':'PASS'));
 // A connection or a timer that is left over must not keep the step open.
 process.exit(first?1:0);
}

const stage=process.argv[2];
// The module and the function of each later stage.
const LATER={B:['./stage-b.mjs','stageB'],C1:['./stage-c1.mjs','stageC1'],C2:['./stage-c2.mjs','stageC2']};
if(stage!=='A'&&!Object.hasOwn(LATER,stage??'')){say('USAGE run.mjs A|B|C1|C2');process.exitCode=1;}
else if(process.platform!=='linux'){say('REFUSED NOT_LINUX');process.exitCode=1;}
else if(stage==='A')await stageA(process.env);
else{
 const [module,name]=LATER[stage];
 await (await import(module))[name](process.env,
  {run,launch,must,checkSource,sourceClean,requireSource,researchUnits,say,failure,children});
}
