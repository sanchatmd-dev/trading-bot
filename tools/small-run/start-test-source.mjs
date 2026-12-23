// The start test of the small research run: the first block of the stored contract runs three times in the
// real evaluator units, and nothing is published.
// Design: docs/design/small-research-run/linux-rehearsal.md, section 4. Nothing here is a permission.
//
// This file only holds text. The sender gives SMALL_RUN_START_PROGRAM to
//   node --input-type=module - <PLAN input>
// with the release folder as working directory and the environment that the research worker will get.
// The PLAN input of the start test may hold one more key, kept: the leftovers of stopped jobs that may be in the
// storage folder, as counts {locks, temps, records, pendingBytes}. The program takes it out before PLAN reads
// the input, so the input of PLAN, SUBMIT, READ and CANCEL stays as it is.
// The text is SMALL_RUN_LIBRARY of submit-source.mjs, then the functions below, then one main call.
// PLAN runs first in the same process and hands the stored contract over in memory only.
//
// The text is written with String.raw, so it must not contain a backtick or a dollar-brace.
import {SMALL_RUN_MAIN,buildSmallRunProgram} from './submit-source.mjs';

/** Functions of the start test. They use names of SMALL_RUN_LIBRARY and add their own with the word start. */
export const SMALL_RUN_START_LIBRARY=String.raw`
import startPath from 'node:path';
import {execFile as startExecFile} from 'node:child_process';
import {randomUUID as startUuid} from 'node:crypto';

const START_VERSION='small-run-start-v1';
const START_TRIES=3;
const START_LIMITS=Object.freeze({programMs:240000,settleMs:45000,endCheckMs:10000,sampleMs:20,groupQueryMs:100,
 commandMs:5000,unitSettleMs:2500,unitPollMs:200,readyMs:1500,blockMs:3500,processMs:30000,checkpointBytes:1048576,
 samplerStopMs:1000});
const START_ZERO='0'.repeat(64);
// Codes after which the state is not known: exit 3. Every other refusal code gives exit 2.
const START_UNKNOWN=['SMALL_RUN_START_STOP_UNPROVEN','SMALL_RUN_START_CLEANUP','SMALL_RUN_START_LEFTOVER',
 'SMALL_RUN_START_INTERRUPTED','SMALL_RUN_TIME_LIMIT','SMALL_RUN_FAILED'];
// Fixed word lists for the report. A value outside its list is reported as OTHER.
const START_CODES=['QUANT_PROCESS_STOP_UNCONFIRMED','QUANT_IO_READINESS_CLEANUP_FAILED','QUANT_IO_GATE_FAILED',
 'QUANT_IO_TELEMETRY_UNAVAILABLE','EVALUATION_TIMED_OUT','RESEARCH_INTERRUPTED','EVALUATION_OUTPUT_TOO_LARGE',
 'QUANT_PYTHON_UNAVAILABLE','EVALUATION_FAILED','INVALID_EVALUATION_RESPONSE','INVALID_QUANT_PROCESS_REQUEST',
 'INVALID_QUANT_PROCESS_LIMITS','INVALID_QUANT_PROCESS_PAYLOAD','RESEARCH_REQUEST_TOO_LARGE',
 'QUANT_OS_ISOLATION_REQUIRED','QUANT_IO_ISOLATION_REQUIRED','QUANT_IO_READINESS_CONFIGURATION_REQUIRED',
 'QUANT_IO_STORAGE_DEVICE_MISMATCH','STORAGE_CAPACITY_EXCEEDED','STORAGE_LOCKED','STORAGE_LOCK_LOST',
 'STORAGE_ACCOUNTING_FAILED','STORAGE_UNKNOWN_ARTIFACT','STORAGE_UNSAFE_PATH','STORAGE_BUDGET_CONFIGURATION_REQUIRED'];
const START_PHASES=['launcher','unit_registration','limits_readback','counters_readback','stdin_release','monitor',
 'terminal','terminal_readback','terminal_ack','response','cleanup','stop','storage_check','readiness_reservation'];
const START_CAUSES=['reservation_failed','spawn_failed','cleanup_failed','close_before_ack','launcher_exit',
 'stop_unconfirmed','response_invalid','early_stdout','output_too_large','interrupted','process_timeout','gate_timeout',
 'unit_not_ready','identity_changed','gate_unknown','telemetry_failed','stdin_failed','counter_regression',
 'launcher_error','filesystem_read','filesystem_stat','filesystem_resolve','storage_device_mismatch',
 'storage_identity_invalid','limits_mismatch','counter_row_missing','counter_parse','identity_invalid','invalid_group',
 'unknown'];
const START_PENDING=/^\.pending-(?:[a-f0-9-]+|atr14-[a-f0-9-]+\.json)$/;
const START_RECORD_KEYS=['diskBytes','tempBytes','pendingName','createdAt','purpose'];
// What a job that was stopped hard can leave: a lock folder of a crash and a record that never got its name.
const START_LOCK_LEFT=/^\.storage-lock\.(?:new|old)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const START_TEMP_RECORD=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.json\.tmp$/;
// The largest value of each count of kept. Locks and temporary records together are at most 2.
const START_KEPT_MAX=Object.freeze({locks:2,temps:2,records:4,pendingBytes:268435456});

const startWord=(list,value)=>typeof value!=='string'?null:list.includes(value)?value:'OTHER';
// A refusal with one fixed word that names the check. The word is not part of the report of the program.
const startRefuse=(code,why)=>{throw Object.assign(new Error(code),{code,smallRun:true,why});};
const startPlain=(value,fallback)=>typeof value==='string'&&/^[A-Za-z0-9_]{1,60}$/.test(value)?value:fallback;

function startCommand(file,args,timeoutMs){
 return new Promise(resolve=>{
  startExecFile(file,args,{timeout:timeoutMs,killSignal:'SIGKILL',maxBuffer:262144,windowsHide:true},
   (error,stdout)=>resolve({code:error?1:0,stdout:String(stdout??'')}));
 });
}

async function startModules(){
 const [supervisor,controls,retention,research]=await Promise.all([
  import('./src/quant-research/process-supervisor.js'),import('./src/quant-research/io-controls.js'),
  import('./src/postgres/quant-storage-retention.js'),import('./src/quant-research/research-contract-v2.js')]);
 return {runQuantProcess:supervisor.runQuantProcess,validateIoControls:controls.validateIoControls,
  assertQuantStorageOwner:retention.assertQuantStorageOwner,pendingMetadata:research.pendingMetadata,
  datasetBindingParameters:research.datasetBindingParameters,
  materializeExecutionContract:research.materializeExecutionContract};
}

/** The parts that the test replaces. There is no setting of the environment that replaces one. */
function startSeams(deps){
 return {platform:process.platform,env:process.env,fsp:fs.promises,cgroupRoot:'/sys/fs/cgroup',run:startCommand,
  modules:startModules,uuid:startUuid,now:()=>Date.now(),
  rowCounts:()=>readOnly(deps,()=>rowCounts(deps))};
}

/** The sorted names of the storage folder and of its record folder. A missing record folder is an empty list. */
async function startNames(fsp,root){
 const names=(await fsp.readdir(root)).filter(name=>name!=='.storage-reservations').sort();
 let records=[];
 try{records=(await fsp.readdir(startPath.join(root,'.storage-reservations'))).sort();}
 catch(error){if(error?.code!=='ENOENT')throw error;}
 return {names,records};
}

async function startRecord(fsp,root,name){
 if(!/^[a-f0-9-]+\.json$/.test(name))return null;
 const filename=startPath.join(root,'.storage-reservations',name),stat=await fsp.lstat(filename);
 if(!stat.isFile()||stat.size>4096)return null;
 let value;
 try{value=JSON.parse(await fsp.readFile(filename,'utf8'));}catch{return null;}
 const safe=item=>Number.isSafeInteger(item)&&item>=0;
 // The readiness purpose, the only purpose of the release, refuses: it marks a process that did not end well.
 if(!value||typeof value!=='object'||Object.keys(value).some(key=>!START_RECORD_KEYS.includes(key))||
  !safe(value.diskBytes)||!safe(value.tempBytes)||!safe(value.createdAt)||value.purpose!==undefined||
  typeof value.pendingName!=='string'||!START_PENDING.test(value.pendingName))return null;
 return value;
}

async function startBytes(fsp,folder,depth=0){
 let bytes=0;
 for(const name of await fsp.readdir(folder)){
  const full=startPath.join(folder,name),stat=await fsp.lstat(full);
  if(stat.isDirectory()&&depth<4)bytes+=await startBytes(fsp,full,depth+1);
  else if(stat.isFile())bytes+=stat.size;
  else return Infinity;
 }
 return bytes;
}

/** The key kept of the input: exactly its four counts, each a whole number inside its limit. */
function startCheckKept(value){
 const names=Object.keys(START_KEPT_MAX);
 if(value===null||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==names.length||
  !names.every(name=>Object.hasOwn(value,name)&&Number.isSafeInteger(value[name])&&value[name]>=0&&
   value[name]<=START_KEPT_MAX[name])||value.locks+value.temps>2)refuse('SMALL_RUN_INPUT_INVALID');
 return value;
}

/** Clean start of the storage folder: no held lock, only known records without a purpose, and only pending folders
 * that one record names. kept says how many leftovers are there, and each count must fit exactly. Without kept
 * there is no lock folder of a crash, no temporary record and no byte in a pending folder, and the number of
 * records is free.
 */
async function startCleanStorage(fsp,root,listing,kept){
 const expected=kept??{locks:0,temps:0,records:null,pendingBytes:0};
 const locks=listing.names.filter(name=>name.startsWith('.storage-lock'));
 if(locks.length!==expected.locks)return false;
 for(const name of locks)
  if(!START_LOCK_LEFT.test(name)||!(await fsp.lstat(startPath.join(root,name))).isDirectory())return false;
 const records=[];
 let temps=0;
 for(const name of listing.records){
  if(START_TEMP_RECORD.test(name)){
   // Its text may be cut off, so it is not read.
   if(!(await fsp.lstat(startPath.join(root,'.storage-reservations',name))).isFile())return false;
   temps++;
   continue;
  }
  const record=await startRecord(fsp,root,name);
  if(!record)return false;
  records.push(record);
 }
 if(temps!==expected.temps||(expected.records!==null&&records.length!==expected.records))return false;
 let pendingBytes=0;
 for(const name of listing.names.filter(item=>item.startsWith('.pending-'))){
  const full=startPath.join(root,name),stat=await fsp.lstat(full);
  const owners=records.filter(record=>record.pendingName===name);
  if(!stat.isDirectory()||owners.length!==1)return false;
  const bytes=await startBytes(fsp,full);
  if(bytes>Math.min(owners[0].diskBytes,owners[0].tempBytes))return false;
  pendingBytes+=bytes;
 }
 return pendingBytes===expected.pendingBytes;
}

function startGroupPath(cgroupRoot,group){
 const base=startPath.resolve(cgroupRoot),location=startPath.resolve(base,'.'+group);
 return group.startsWith('/')&&location.startsWith(base+startPath.sep)?location:null;
}

async function startEmptyGroup(seams,unit){
 const shown=await seams.run('systemctl',['--user','show',unit,'--property=ControlGroup'],START_LIMITS.commandMs);
 const match=shown.code===0?shown.stdout.match(/^ControlGroup=(.*)$/m):null;
 if(!match)return false;
 const group=match[1].trim();
 if(!group)return true;
 const location=startGroupPath(seams.cgroupRoot,group);
 if(!location)return false;
 try{return /^populated 0$/m.test(await seams.fsp.readFile(startPath.join(location,'cgroup.events'),'utf8'));}
 catch{return false;}
}

/** The research units of the user manager. Only a masked stub with no process is accepted. */
async function startUnits(seams){
 const listed=await seams.run('systemctl',['--user','list-units','--all','--plain','--no-legend','robot-quant-*'],
  START_LIMITS.commandMs);
 if(listed.code!==0)throw new Error('START_UNIT_LIST_FAILED');
 const lines=listed.stdout.split('\n').map(line=>line.trim()).filter(Boolean);
 const names=lines.map(line=>line.split(/\s+/)[0]),accepted=[];
 let refused=0;
 for(const line of lines){
  const [name,load,active,sub]=line.split(/\s+/);
  if(load==='masked'&&active==='inactive'&&sub==='dead'&&names.filter(item=>item===name).length===1&&
   await startEmptyGroup(seams,name))accepted.push(name);
  else refused++;
 }
 return {total:lines.length,refused,accepted:accepted.sort()};
}

async function startEnvironment(seams){
 const refused=why=>startRefuse('SMALL_RUN_START_ENVIRONMENT',why);
 const env=seams.env,python=env.QUANT_RESEARCH_PYTHON;
 if(seams.platform!=='linux')refused('PLATFORM');
 if(!python||!startPath.isAbsolute(python))refused('PYTHON_PATH');
 try{
  if(!(await seams.fsp.stat(python)).isFile())refused('PYTHON_FILE');
  await seams.fsp.access(python,fs.constants.X_OK);
 }catch{refused('PYTHON_FILE');}
 const modules=await seams.modules();
 let ioControls;
 try{ioControls=modules.validateIoControls(JSON.parse(await seams.fsp.readFile(env.QUANT_IO_CONTROLS_FILE,'utf8')));}
 catch{refused('IO_CONTROLS');}
 return {modules,ioControls};
}

/** The evaluator input of one block. The zero names are never opened, because nothing is published. */
function startPayload(held,modules){
 const contract=held.contract,{dataset,model}=contract;
 const references={raw:{dataset_id:START_ZERO,sha256:START_ZERO,metadata:modules.pendingMetadata(contract)},
  sidecar:{sha256:START_ZERO,bar_count:dataset.bar_count,first_time:dataset.start_time,profile:model.data_profile,
   price_tick:String(model.price_tick),quantity_step:String(model.quantity_step)}};
 const parameters=modules.datasetBindingParameters(contract,{references,dataset_sha256:held.dataset_sha256});
 const execution=modules.materializeExecutionContract(contract,parameters);
 return {contract:execution,parameters:contract.plan.candidates[0],kind:'CANDIDATE',rows:held.first_block,
  checkpoint:null};
}

// The answer checks of the worker for one block that does not end the candidate.
function startCheckAnswer(answer,rows){
 const state=answer?.checkpoint,hex=/^[a-f0-9]{64}$/;
 if(!state||state.version!=='research-chunk-v1'||!hex.test(state.identity)||!hex.test(state.integrity)||
  state.next_bar!==rows.length||state.last_time!==rows[rows.length-1].time||answer.result||
  Buffer.byteLength(JSON.stringify(state))>START_LIMITS.checkpointBytes)refuse('SMALL_RUN_START_RESPONSE');
}

/** Reads the ready file and the kernel counters of one unit until stop(). A value never seen stays null. */
function startSampler(seams,limits,root,unit,device,probe){
 const values={ready_ms:null,row_ms:null,cpu_ms:null,throttled_ms:null,read_bytes:null,write_bytes:null,
  processes:null};
 let stopped=false,group=null,querying=false,queried=0,wake=null;
 const read=async name=>{try{return await seams.fsp.readFile(startPath.join(group,name),'utf8');}catch{return null;}};
 const field=(text,name)=>{const match=text.match(new RegExp('(?:^|[ \\n])'+name+'[ =](\\d+)'));
  return match?Number(match[1]):null;};
 const sample=async()=>{
  if(probe.t0===null)return;
  if(values.ready_ms===null&&probe.pendingName){
   try{
    const stat=await seams.fsp.lstat(startPath.join(root,probe.pendingName));
    if(stat.isFile()&&stat.size>=4096)values.ready_ms=Math.max(0,Math.round(stat.mtimeMs-probe.t0));
   }catch{}
  }
  if(!group&&!querying&&seams.now()-queried>=limits.groupQueryMs){
   querying=true;queried=seams.now();
   void seams.run('systemctl',['--user','show',unit,'--property=ControlGroup'],START_LIMITS.commandMs).then(shown=>{
    const match=shown.code===0?shown.stdout.match(/^ControlGroup=(\/.+)$/m):null;
    if(match)group=startGroupPath(seams.cgroupRoot,match[1].trim());
   },()=>{}).finally(()=>{querying=false;});
  }
  if(!group)return;
  const disk=await read('io.stat');
  const line=disk?.split('\n').find(item=>item.startsWith(device+' '));
  if(line){
   const readBytes=field(line,'rbytes'),writeBytes=field(line,'wbytes');
   if(readBytes!==null&&writeBytes!==null){
    if(values.row_ms===null)values.row_ms=Math.max(0,seams.now()-probe.t0);
    values.read_bytes=Math.max(values.read_bytes??0,readBytes);
    values.write_bytes=Math.max(values.write_bytes??0,writeBytes);
   }
  }
  const cpu=await read('cpu.stat');
  if(cpu){
   const usage=field(cpu,'usage_usec'),throttled=field(cpu,'throttled_usec');
   if(usage!==null)values.cpu_ms=Math.max(values.cpu_ms??0,Math.round(usage/1000));
   if(throttled!==null)values.throttled_ms=Math.max(values.throttled_ms??0,Math.round(throttled/1000));
  }
  const tasks=Number.parseInt(await read('pids.current'),10);
  if(Number.isSafeInteger(tasks))values.processes=Math.max(values.processes??0,tasks);
 };
 const loop=(async()=>{
  while(!stopped){
   try{await sample();}catch{}
   if(stopped)break;
   await new Promise(resolve=>{const timer=setTimeout(resolve,limits.sampleMs);wake=()=>{clearTimeout(timer);resolve();};});
  }
 })();
 return {values,stop:async()=>{stopped=true;wake?.();await loop;}};
}

/** Waits for the call. After an abort it waits at most settleMs more; null means that it has not settled. */
function startSettle(call,signal,settleMs){
 return new Promise(resolve=>{
  let timer=null;
  const arm=()=>{timer??=setTimeout(()=>resolve(null),settleMs);};
  if(signal.aborted)arm();else signal.addEventListener('abort',arm,{once:true});
  void call.then(result=>{clearTimeout(timer);signal.removeEventListener('abort',arm);resolve(result);});
 });
}

function startFault(error,reserved){
 if(error?.code==='QUANT_PROCESS_STOP_UNCONFIRMED'||(reserved&&error?.stopped!==true))
  return 'SMALL_RUN_START_STOP_UNPROVEN';
 if(error?.code==='QUANT_IO_READINESS_CLEANUP_FAILED')return 'SMALL_RUN_START_CLEANUP';
 const phase=error?.ioDiagnostic?.phase;
 if(phase==='storage_check'||phase==='readiness_reservation')return 'SMALL_RUN_START_STORAGE';
 if(error?.code==='QUANT_IO_GATE_FAILED')return 'SMALL_RUN_START_GATE';
 return 'SMALL_RUN_START_PROCESS';
}

const startAbortCode=signal=>typeof signal.reason==='string'?signal.reason:'SMALL_RUN_TIME_LIMIT';

/** One call of the evaluator with the options of the worker. The view of the budget only records moments. */
async function startTry(context,n){
 const {seams,limits,budget,root,modules,ioControls,payload,signal,tries}=context;
 const probe={t0:null,pendingName:null,reserved:false,released:false};
 const view={root:budget.root,reserve:async options=>{
  const reservation=await budget.reserve(options);
  probe.t0=seams.now();probe.pendingName=options.pendingName;probe.reserved=true;
  return {release:async()=>{await reservation.release();probe.released=true;}};
 }};
 const unit='robot-quant-starttest-'+seams.uuid()+'.service';
 const sampler=startSampler(seams,limits,root,unit,ioControls.device,probe);
 const call=(async()=>modules.runQuantProcess({payload,module:'robot_quant.research_chunk',signal,
  python:undefined,timeoutMs:START_LIMITS.processMs,limits:undefined,ioControls,
  ioTerminalProtocol:'quant-io-terminal-v1',storageBudget:view,unitName:unit}))()
  .then(answer=>({answer}),error=>({error}));
 const settled=await startSettle(call,signal,limits.settleMs);
 const ended=seams.now();
 // A disk read that hangs must not hold back the end check and the line.
 let bound;
 await Promise.race([sampler.stop(),new Promise(resolve=>{bound=setTimeout(resolve,limits.samplerStopMs);})]);
 clearTimeout(bound);
 const error=settled?.error,{ready_ms,row_ms,...counters}=sampler.values;
 const entry={n,ok:false,code:startWord(START_CODES,error?.code),
  phase:startWord(START_PHASES,error?.ioDiagnostic?.phase),cause:startWord(START_CAUSES,error?.ioDiagnostic?.cause),
  ready_ms,row_ms,block_ms:probe.t0===null||!settled?null:Math.max(0,ended-probe.t0),...counters,
  released:probe.released};
 tries.push(entry);
 context.probes.push(probe);
 if(!settled)refuse('SMALL_RUN_START_STOP_UNPROVEN');
 if(error){
  const fault=startFault(error,probe.reserved);
  if(START_UNKNOWN.includes(fault))refuse(fault);
  if(signal.aborted)refuse(startAbortCode(signal));
  // The first try may miss the gate or the time limit when the stop is proven.
  if(n===1&&error.stopped===true&&
   (error.code==='QUANT_IO_GATE_FAILED'||error.code==='EVALUATION_TIMED_OUT'))return entry;
  refuse(fault);
 }
 if(signal.aborted)refuse(startAbortCode(signal));
 startCheckAnswer(settled.answer,payload.rows);
 entry.ok=true;
 return entry;
}

/** After the last process, always: the same storage names and units as before, the same row counts and a release
 * for each reservation. A read that fails counts as a leftover.
 */
async function startEndCheck(context,result){
 const {seams,limits,root,before,counts,probes}=context;
 let ok=probes.every(probe=>!probe.reserved||probe.released);
 if(before.storage!==null){
  try{
   const now=await startNames(seams.fsp,root);
   result.storage.records_after=now.records.length;
   result.storage.pending_after=now.names.filter(name=>name.startsWith('.pending-')).length;
   result.storage.locks_after=now.names.filter(name=>name.startsWith('.storage-lock')).length;
   result.storage.equal=before.storage!==false&&canonicalText(now)===canonicalText(before.storage);
  }catch{result.storage.equal=false;}
  ok=ok&&result.storage.equal;
 }
 if(before.units!==null){
  try{
   const same=now=>before.units!==false&&now.refused===0&&
    canonicalText(now.accepted)===canonicalText(before.units.accepted);
   let now=await startUnits(seams);
   // The manager removes a finished unit a moment after its client has left, so a differing list is read again.
   const until=seams.now()+limits.unitSettleMs;
   while(before.units!==false&&!same(now)&&seams.now()<until){
    await new Promise(resolve=>setTimeout(resolve,limits.unitPollMs));
    now=await startUnits(seams);
   }
   result.units.after=now.total;
   ok=ok&&same(now);
  }catch{ok=false;}
 }
 try{result.counts_equal=canonicalText(await seams.rowCounts())===canonicalText(counts);}
 catch{result.counts_equal=false;}
 return ok&&result.counts_equal;
}

/** The start test on the contract of one PLAN. counts are the row counts that PLAN read before its transaction.
 * kept is the checked key of the input, or null. began is called just before the first process. why names the
 * check that refused. seams is for tests only.
 */
async function startSmallRun(held,deps,signal,
 {counts,kept=null,began=()=>{},seams:replaced={},limits:bounds={}}={}){
 const seams={...startSeams(deps),...replaced},limits={...START_LIMITS,...bounds};
 const result={ok:false,outcome:'UNKNOWN',refusal:null,why:null,exit:3,tries:[],
  storage:{records_before:null,records_after:null,pending_before:null,pending_after:null,locks_after:null,equal:null},
  units:{before:null,after:null},counts_equal:null};
 const before={storage:null,units:null};
 const context={seams,limits,signal,counts,tries:result.tries,probes:[],before,root:null};
 let step='ENVIRONMENT';
 try{
  const {modules,ioControls}=await startEnvironment(seams);
  const root=deps.service.datasetStore.root;
  Object.assign(context,{modules,ioControls,root,budget:deps.service.storageBudget});
  try{await modules.assertQuantStorageOwner(deps.db,root);}
  catch{startRefuse('SMALL_RUN_START_ENVIRONMENT','STORAGE_OWNER');}
  before.storage=false;
  let clean=false,check='STORAGE_READ';
  try{
   const listing=await startNames(seams.fsp,root);
   before.storage=listing;
   result.storage.records_before=listing.records.length;
   result.storage.pending_before=listing.names.filter(name=>name.startsWith('.pending-')).length;
   before.units=false;
   check='UNIT_LIST';
   const units=await startUnits(seams);
   before.units=units;
   result.units.before=units.total;
   check=units.refused!==0?'UNIT_REFUSED':'STORAGE_CONTENT';
   clean=units.refused===0&&await startCleanStorage(seams.fsp,root,listing,kept);
  }catch{}
  if(!clean)startRefuse('SMALL_RUN_START_NOT_CLEAN',check);
  step='PAYLOAD';
  context.payload=startPayload(held,modules);
  step='TRY';
  began();
  let slowReady=false,slowBlock=false;
  for(let n=1;n<=START_TRIES;n++){
   if(signal.aborted)refuse(startAbortCode(signal));
   const entry=await startTry(context,n);
   if(n===1)continue;
   if(entry.ready_ms===null||entry.ready_ms>limits.readyMs)slowReady=true;
   if(entry.block_ms===null||entry.block_ms>limits.blockMs)slowBlock=true;
  }
  if(slowReady)refuse('SMALL_RUN_START_READY_SLOW');
  if(slowBlock)refuse('SMALL_RUN_START_BLOCK_SLOW');
 }catch(error){
  result.refusal=error?.smallRun===true?error.code:'SMALL_RUN_FAILED';
  result.why=error?.smallRun===true?error.why??null:
   step+'_'+startPlain(error?.name,'Error')+'_'+startPlain(error?.code,'none');
 }
 let timer;
 const clean=await Promise.race([startEndCheck(context,result).catch(()=>false),
  new Promise(resolve=>{timer=setTimeout(()=>resolve(false),limits.endCheckMs);})]);
 clearTimeout(timer);
 if(!clean)result.why??='END_storage_'+result.storage.equal+'_units_'+result.units.after+'_rows_'+result.counts_equal;
 if(result.refusal===null&&signal.aborted)result.refusal=startAbortCode(signal);
 // The first exit 3 code stays. A leftover replaces only an exit 2 code or no code.
 if(!clean&&!START_UNKNOWN.includes(result.refusal))result.refusal='SMALL_RUN_START_LEFTOVER';
 result.exit=result.refusal===null?0:START_UNKNOWN.includes(result.refusal)?3:2;
 result.ok=result.exit===0;
 result.outcome=result.exit===0?'STARTED':result.exit===2?'REFUSED':'UNKNOWN';
 return result;
}

function startWrite(text){
 const data=Buffer.from(text);
 let at=0;
 for(let attempt=0;attempt<1000&&at<data.length;attempt++){
  try{at+=fs.writeSync(1,data,at);}catch(error){if(error.code!=='EAGAIN')return;}
 }
}

/** The whole program: reporter first, then input, PLAN and the start test. One JSON line is the only output. */
async function runSmallRunStartProgram(){
 const started=Date.now(),state=newState('PLAN');
 const output={version:START_VERSION,ok:false,outcome:'UNKNOWN',refusal:null,plan:null,tries:[],
  storage:{records_before:null,records_after:null,pending_before:null,pending_after:null,locks_after:null,equal:null},
  units:{before:null,after:null},counts_equal:null,elapsed_ms:0};
 let exit=3,printed=false,testing=false;
 const print=()=>{
  process.exitCode=exit;
  if(printed)return;
  printed=true;
  output.elapsed_ms=Date.now()-started;
  startWrite(canonicalText(output)+'\n');
 };
 const unknown=code=>{
  if(!printed){Object.assign(output,{ok:false,outcome:'UNKNOWN',refusal:output.refusal??code});exit=3;}
  print();
 };
 const controller=new AbortController();
 const stop=code=>{
  if(controller.signal.aborted)return;
  controller.abort(code);
  // Before the first process there is nothing to wait for and nothing to check.
  if(!testing){unknown(code);process.exit(exit);}
 };
 const interrupted=()=>stop('SMALL_RUN_START_INTERRUPTED');
 for(const name of ['SIGTERM','SIGINT','SIGHUP','uncaughtException','unhandledRejection'])process.on(name,interrupted);
 // A lost maintenance lock ends the process inside the product code. This handler still prints the line.
 process.on('exit',()=>unknown('SMALL_RUN_START_INTERRUPTED'));
 for(const name of ['log','info','warn','error','debug'])console[name]=()=>{};
 const timer=setTimeout(()=>stop('SMALL_RUN_TIME_LIMIT'),START_LIMITS.programMs);

 let deps=null;
 const finish=async()=>{
  print();
  if(deps){
   let bound;
   // 240 s, 45 s, 1 s for the sampler, 10 s and these 3 s stay below the outer limit of 320 s of the caller.
   try{await Promise.race([deps.close(),new Promise(resolve=>{bound=setTimeout(resolve,3000);})]);}catch{}
   clearTimeout(bound);
  }
  clearTimeout(timer);
  // A call that has not settled would keep the process open.
  process.exit(exit);
 };
 const planEnd=()=>{
  Object.assign(output,{plan:state.report,refusal:state.report.refusal,outcome:state.report.outcome});
  exit=state.exit;
 };

 let input=null,kept=null;
 try{
  const text=process.argv[2];
  if(typeof text!=='string'||Buffer.byteLength(text)>INPUT_MAX_BYTES)refuse('SMALL_RUN_INPUT_INVALID');
  input=JSON.parse(text);
  // Only the start test knows kept, so PLAN gets the closed input that it knows.
  if(Object.hasOwn(input,'kept')){kept=startCheckKept(input.kept);delete input.kept;}
  checkSmallRunInput(input);
  if(input.mode!=='PLAN')refuse('SMALL_RUN_INPUT_INVALID');
 }catch{
  Object.assign(output,{refusal:'SMALL_RUN_INPUT_INVALID',outcome:'REFUSED'});
  exit=2;
  return finish();
 }
 try{deps=await openSmallRun();}
 catch(error){failed(state,error);planEnd();return finish();}
 const {held}=await planSmallRun(input,deps,state);
 output.plan=state.report;
 if(!held){planEnd();return finish();}
 const result=await startSmallRun(held,deps,controller.signal,
  {counts:state.report.counts_before,kept,began:()=>{testing=true;}});
 const {exit:code,why,...report}=result;
 // Only a test build names the refusing check on stderr. The build for the server writes the one line only.
 if(ACCEPTED_SOURCE_HASH!==null&&why)try{fs.writeSync(2,'Error: small-run-start '+why+'\n');}catch{}
 Object.assign(output,report);
 exit=code;
 return finish();
}
`;

export const SMALL_RUN_START_MAIN='await runSmallRunStartProgram();\n';

const withStart=program=>program.slice(0,-SMALL_RUN_MAIN.length)+SMALL_RUN_START_LIBRARY+SMALL_RUN_START_MAIN;

/** The text that the sender gives to node: the library of PLAN, the start test and one main call. */
export const SMALL_RUN_START_PROGRAM=withStart(buildSmallRunProgram());

/** For tests only, with the rule of buildSmallRunProgram: one constant, the accepted script hash. */
export function buildSmallRunStartProgram({testSourceHash=null}={}){
 return withStart(buildSmallRunProgram({testSourceHash}));
}
