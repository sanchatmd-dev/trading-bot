// The result lines of the Linux rehearsal of the small research run. Pure code: no file, no process.
// Design: docs/design/small-research-run/linux-rehearsal.md, section 9. Nothing here is a permission.
//
// The lines are published in a public place without a login, so they hold only counts, times, versions and
// words of fixed lists. The workflow refuses a line that has another form. All keys of a stage are always
// written; a value that was not reached is NA.
import {cleanFault,tellingLines} from '../../linux-soak/lines.mjs';

export {tellingLines};

/** Key and longest value of each line, in the order of the line file. */
export const KEYS=Object.freeze({
 A:[['RH_A_MAJORS',80],['RH_A_STATUS',80],['RH_A_RUNNER',80],['RH_A_SOURCE',80],['RH_A_PLAN',80],['RH_A_S',400],
  ['RH_A_N',300],['RH_A_C',300],['RH_A_CLEAN',80],['RH_A_REFUSE',80],['RH_A_KEPT',160],['RH_A_FAULT',900]],
 B:[['RH_B_STATUS',80],['RH_B_WRONGUNIT',40],['RH_B_WORKER',120],['RH_B_IDLE',60],['RH_B_SUBMIT',80],
  ['RH_B_JOB',120],['RH_B_STEPS',120],['RH_B_TIME',160],['RH_B_STORE',120],['RH_B_STOP',80],['RH_B_FAULT',900]],
 C1:[['RH_C1_STATUS',120],['RH_C1_SQL',160],['RH_C1_WAIT',240],['RH_C1_CANCEL',400],['RH_C1_IDLE',400],
  ['RH_C1_STOP',240],['RH_C1_KILLED',400],['RH_C1_LOST',400],['RH_C1_EXISTING',120],['RH_C1_FAULT',900]],
 C2:[['RH_C2_STATUS',120],['RH_C2_PAUSE',300],['RH_C2_PAUSE_LATE',240],['RH_C2_KEPT',300],['RH_C2_COLD',240],
  ['RH_C2_DISK',200],['RH_C2_LATE',200],['RH_C2_UNPROVEN',200],['RH_C2_CLEAN',120],['RH_C2_FAULT',900]]
});

/** The fixed step names of stage A, in their order. */
export const STEPS_A=Object.freeze(['START','RUNNER','SOURCE','PYTHON','WORLD','PLAN','START_S','START_N','START_C',
 'START_COLD','REFUSE','KEPT','END','CLEANUP','DONE']);

/** The fixed step names of stage B, in their order. */
export const STEPS_B=Object.freeze(['START','SOURCE','WORLD','PLAN','START_ONE','WRONG_UNIT','WORKER','IDLE',
 'START_TWO','SUBMIT','WAIT','DATABASE','STORAGE','STOP','END','CLEANUP','DONE']);

/** Every code that a line may hold. Another code is written as OTHER. */
export const CODES=Object.freeze([
 // the driver
 'NONE','INCOMPLETE','STOPPED','EXCEPTION','ENVIRONMENT','VERSIONS_FAILED','CONTROLLERS_MISSING','FS_NOT_EXT4',
 'DEVICE_UNKNOWN','GIT_FAILED','RELEASE_MISMATCH','SOURCE_DIRTY','PYCACHE_PRESENT','PYDANTIC_MISSING',
 'STANDIN_MISSING','WORLD_FAILED','CACHE_FILL_FAILED','NO_OUTPUT','BAD_OUTPUT','PROGRAM_TIMEOUT','EXIT_MISMATCH',
 'PLAN_FAILED','HASH_DIFFERS','DROP_FAILED','REFUSE_WRONG_EXIT','STORE_CHANGED','UNITS_LEFT','UNIT_LIST_FAILED',
 'ROWS_CHANGED','MEASUREMENT_MISSING','KEPT_NOT_REFUSED',
 'CACHE_N_NOT_EMPTY','CLEANUP_FAILED','LINE_INVALID','DRIVER_TIME_LIMIT',
 // stage B
 'START_FILE_MISSING','WRONG_UNIT_STARTED','WRONG_UNIT_REASON','WORKER_START_FAILED','WORKER_NOT_READY',
 'WORKER_LOCK_WRONG','WORKER_UNIT_WRONG','WORKER_DIED','IDLE_FAILED','SUBMIT_FAILED','READ_FAILED','JOB_TIMEOUT',
 'JOB_NOT_PASSED','ROWS_WRONG','UNITS_TWO','STORE_WRONG','STOP_FAILED',
 // SUBMIT and READ
 'SMALL_RUN_KEY_AMBIGUOUS','SMALL_RUN_NOT_STORED','SMALL_RUN_OUTCOME_UNKNOWN','SMALL_RUN_JOB_NOT_FOUND',
 'IDEMPOTENCY_CONFLICT',
 // the start test
 'SMALL_RUN_START_ENVIRONMENT','SMALL_RUN_START_NOT_CLEAN','SMALL_RUN_START_RESPONSE','SMALL_RUN_START_READY_SLOW',
 'SMALL_RUN_START_BLOCK_SLOW','SMALL_RUN_START_STORAGE','SMALL_RUN_START_GATE','SMALL_RUN_START_PROCESS',
 'SMALL_RUN_START_STOP_UNPROVEN','SMALL_RUN_START_CLEANUP','SMALL_RUN_START_LEFTOVER',
 'SMALL_RUN_START_INTERRUPTED','SMALL_RUN_START_FILE_INVALID',
 // PLAN
 'SMALL_RUN_INPUT_INVALID','SMALL_RUN_ENVIRONMENT','SMALL_RUN_MAINTENANCE','SMALL_RUN_SCHEMA_REQUIRED',
 'SMALL_RUN_ENGINE_HASH_MISMATCH','SMALL_RUN_TEMPLATE_NOT_FOUND','SMALL_RUN_TEMPLATE_AMBIGUOUS',
 'SMALL_RUN_TEMPLATE_INVALID','SMALL_RUN_INPUT_LOCK_MISMATCH','SMALL_RUN_KEY_USED','SMALL_RUN_NOT_IDLE',
 'SMALL_RUN_LOCK_TIMEOUT','SMALL_RUN_ROLLBACK_MISSING','SMALL_RUN_COUNTS_CHANGED',
 'SMALL_RUN_CONTRACT_HASH_MISMATCH','SMALL_RUN_FAILED','SMALL_RUN_TIME_LIMIT',
 // the release
 'QUANT_PROCESS_STOP_UNCONFIRMED','QUANT_IO_READINESS_CLEANUP_FAILED','QUANT_IO_GATE_FAILED',
 'QUANT_IO_TELEMETRY_UNAVAILABLE','EVALUATION_TIMED_OUT','RESEARCH_INTERRUPTED','EVALUATION_OUTPUT_TOO_LARGE',
 'QUANT_PYTHON_UNAVAILABLE','EVALUATION_FAILED','INVALID_EVALUATION_RESPONSE','INVALID_QUANT_PROCESS_REQUEST',
 'INVALID_QUANT_PROCESS_LIMITS','INVALID_QUANT_PROCESS_PAYLOAD','RESEARCH_REQUEST_TOO_LARGE',
 'QUANT_OS_ISOLATION_REQUIRED','QUANT_IO_ISOLATION_REQUIRED','QUANT_IO_READINESS_CONFIGURATION_REQUIRED',
 'QUANT_IO_STORAGE_DEVICE_MISMATCH','STORAGE_CAPACITY_EXCEEDED','STORAGE_LOCKED','STORAGE_LOCK_LOST',
 'STORAGE_ACCOUNTING_FAILED','STORAGE_UNKNOWN_ARTIFACT','STORAGE_UNSAFE_PATH','STORAGE_BUDGET_CONFIGURATION_REQUIRED',
 'VERIFIED_MARKET_DATA_REQUIRED','MARKET_METADATA_MISMATCH','INSUFFICIENT_OR_GAPPED_RESEARCH_DATASET',
 'RESEARCH_DATASET_CHANGED',
 // stages C1 and C2
 'CASE_WRONG','MOMENT_MISSED','NO_TIME','NO_SECOND_DISK','GATE_NOT_HELD','GATE_PATH_WRONG','NOT_CLEAN','FREEZE_FAILED',
 'WORKER_STILL_ACTIVE','ENDED_OTHERWISE','READS_WRONG','FACTS_DIFFER','COUNTS_DIFFER','LEFTOVER_WRONG','CANCEL_WRONG',
 'PAUSE_NOT_SEEN','LEASE_NOT_SEEN','JOB_FACTS_AMBIGUOUS','JOB_FACTS_INVALID','SMALL_RUN_CANCEL_NOT_FINAL',
 'FOUNDATION_LEASE_LOST','RESEARCH_LEASE_LOST','FOUNDATION_CANCELLED','DATASET_CANCELLED','JOB_DEADLINE_EXCEEDED',
 'DEADLINE_EXCEEDED','QUANT_WORKER_FAILED','FOUNDATION_IO_UNRESOLVED'
]);

export const code=value=>value===null||value===undefined?'NA':CODES.includes(value)?value:'OTHER';
export const whole=value=>Number.isFinite(value)?String(Math.max(0,Math.round(value))):'NA';
const kib=bytes=>Number.isFinite(bytes)?whole(bytes/1024):'NA';
export const equal=value=>value===true?'EQ':value===false?'NE':'NA';
export const flag=value=>value===true?'1':value===false?'0':'NA';
const major=text=>String(text??'').match(/\d+(?:\.\d+)?/)?.[0]??'NA';

/** The pattern that the publish steps of the workflow apply to a value. */
export const valuePattern=cap=>new RegExp('^[A-Za-z0-9_.,:/<>-]{1,'+cap+'}$');

/** The line file of one stage. invalid lists the keys that did not have the public form. */
export function formatLines(stage,values){
 const keys=KEYS[stage],invalid=Object.keys(values).filter(name=>!keys.some(([key])=>key===name));
 const lines=keys.map(([key,cap])=>{
  const value=values[key]??'NA';
  if(typeof value==='string'&&valuePattern(cap).test(value))return key+'='+value;
  invalid.push(key);
  return key+'=INVALID';
 });
 return {text:lines.join('\n')+'\n',invalid};
}

export const statusValue=({step,result,file=null},steps=STEPS_A)=>
 [result==='NONE'?'PASS':'FAIL',steps.includes(step)?step:'OTHER',code(result),'FILE:'+(file??'NA')].join(',');

export const majorsValue=({node,systemd,python,pg,kernel}={})=>
 'NODE:'+major(node)+',SYSTEMD:'+major(systemd)+',PY:'+major(python)+',PG:'+major(pg)+',KERNEL:'+major(kernel);

export const runnerValue=({controllers,ext4,part}={})=>{
 const has=name=>controllers?flag(controllers.includes(name)):'NA';
 return 'IO:'+has('io')+',CPU:'+has('cpu')+',MEM:'+has('memory')+',PIDS:'+has('pids')+
  ',FS:'+(ext4===true?'EXT4':ext4===false?'OTHER':'NA')+',PART:'+flag(part);
};

export const sourceValue=({head,tree,status,pyc,packagePyc,bare,packaged}={})=>
 'HEAD:'+equal(head)+',TREE:'+equal(tree)+',STATUS:'+equal(status)+',PYC:'+whole(pyc)+
 ',PYC_PKG:'+whole(packagePyc)+',PYD_BARE:'+flag(bare)+',PYD_PKG:'+flag(packaged);

export const planValue=({plans,hashEqual,countsEqual,bars}={})=>
 'P:'+whole(plans)+',HASH:'+equal(hashEqual)+',COUNTS:'+equal(countsEqual)+',BARS:'+whole(bars);

/** n:CODE:ready:row:block:cpu:throttled:readKiB:processes of one try. */
export const tryGroup=(n,entry)=>[whole(n),entry.ok?'OK':code(entry.code),whole(entry.ready_ms),whole(entry.row_ms),
 whole(entry.block_ms),whole(entry.cpu_ms),whole(entry.throttled_ms),kib(entry.read_bytes),whole(entry.processes)]
 .join(':');

/** One try of the start test in a fault line of stage B: the values of a good try, with the written bytes at the
 * end because the result lines do not hold them, else the words that say why the try ended.
 */
export const faultTry=entry=>entry.ok?tryGroup(entry.n,entry)+':'+whole(entry.write_bytes):
 [entry.n,entry.code,entry.phase,entry.cause].join(':');

const SLOW_WORDS={SMALL_RUN_START_READY_SLOW:'READY',SMALL_RUN_START_BLOCK_SLOW:'BLOCK'};
/** Whether the start test itself met its two time bars: OK, or the bar it refused for. */
export const barValue=report=>'BAR:'+(report?.outcome==='STARTED'?'OK':SLOW_WORDS[report?.refusal]??'NA');

export const startValue=report=>report?.tries?.length?
 [barValue(report),...report.tries.map(entry=>tryGroup(entry.n,entry))].join(','):'NA';

/** The line of start file S with the cold run as a fourth group: its first try, the only cold one. */
export const coldValue=(warm,report)=>warm+','+(report?.tries?.length?tryGroup(4,report.tries[0]):'NA');

export const cleanValue=({store,units,rows,source,cacheEmpty}={})=>
 'STORE:'+equal(store)+',UNITS:'+whole(units)+',ROWS:'+equal(rows)+',SOURCE:'+equal(source)+
 ',CACHE_N:'+(cacheEmpty===true?'EMPTY':cacheEmpty===false?'USED':'NA');

export const refuseValue=({module,args,path}={})=>'MODULE:'+whole(module)+',ARGS:'+whole(args)+',PATH:'+whole(path);

// Every value of the sampler. The throttled time is not listed: a unit that was never throttled may have none.
const MEASURED=['ready_ms','row_ms','block_ms','cpu_ms','read_bytes','write_bytes','processes'];
/** Both warm tries ran and every value of them was seen. A value never seen is not a slow value. */
const measured=report=>report.tries.length===3&&
 report.tries.slice(1).every(entry=>entry.ok&&MEASURED.every(name=>Number.isFinite(entry[name])));

/** The fault of the output of one run, or null when it has the form of the start test. */
function outputFault(run){
 if(run.timedOut)return 'PROGRAM_TIMEOUT';
 const report=run.report;
 if(!report)return 'NO_OUTPUT';
 if(report.version!=='small-run-start-v1'||!Array.isArray(report.tries))return 'BAD_OUTPUT';
 const expected={STARTED:0,REFUSED:2,UNKNOWN:3}[report.outcome];
 return run.exit!==expected||(report.ok===true)!==(expected===0)?'EXIT_MISMATCH':null;
}

/** The rule of one run of the start test in stage A. NONE means that the run does not fail the stage.
 * name: S (decides the stage), N, C or COLD (measurements). run: {report,exit,timedOut}.
 */
export function judgeStart(run,name){
 const fault=outputFault(run);
 if(fault)return fault;
 const report=run.report,expected=run.exit;
 const full=()=>name==='S'&&!measured(report)?'MEASUREMENT_MISSING':'NONE';
 if(expected===0)return report.tries.length===3&&report.tries[1].ok&&report.tries[2].ok?full():'BAD_OUTPUT';
 const refusal=report.refusal;
 if(expected===2){
  // A slow result with a clean end is a measurement in every run.
  if(refusal==='SMALL_RUN_START_READY_SLOW'||refusal==='SMALL_RUN_START_BLOCK_SLOW')return full();
  if(name!=='S'){
   if(refusal==='SMALL_RUN_START_GATE')return 'NONE';
   if(refusal==='SMALL_RUN_START_PROCESS'&&report.tries.at(-1)?.code==='EVALUATION_TIMED_OUT')return 'NONE';
  }
 }
 return refusal??'BAD_OUTPUT';
}

// What a test build writes to stderr when the content of the storage folder is the check that refused.
const CONTENT_REFUSED='Error: small-run-start STORAGE_CONTENT';

/** The rule of the two runs with leftovers in the storage folder. Without kept the start test refuses before any
 * process, and for the storage content: the same code also stands for a failed unit list or a refused unit. With
 * the right kept it starts. NONE means that the run is as expected.
 */
export function judgeKept(run,withKept){
 const fault=outputFault(run);
 if(fault)return fault;
 const {outcome,refusal,tries}=run.report;
 if(withKept)return outcome==='STARTED'&&tries.length===3?'NONE':refusal??'BAD_OUTPUT';
 if(refusal==='SMALL_RUN_START_NOT_CLEAN'&&outcome==='REFUSED'&&tries.length===0&&
  String(run.stderr).split('\n').includes(CONTENT_REFUSED))return 'NONE';
 return refusal&&refusal!=='SMALL_RUN_START_NOT_CLEAN'?refusal:'KEPT_NOT_REFUSED';
}

// exit:refusal:tries of one run.
const keptRun=run=>run?.report?whole(run.exit)+':'+code(run.report.refusal??'NONE')+':'+
 whole(run.report.tries?.length):'NA';
export const keptValue=({without,kept}={})=>'WITHOUT:'+keptRun(without)+',WITH:'+keptRun(kept);

/** The slowest of the two warm blocks, or null when one of them was not measured. */
export function slowestWarm(report){
 const warm=(report?.tries??[]).filter(entry=>entry.n>=2&&entry.ok&&Number.isFinite(entry.block_ms));
 return warm.length===2?Math.max(...warm.map(entry=>entry.block_ms)):null;
}

/** Start file of the later stages: the cache form only when the planned form is above 5,000 ms. */
export const startFileFor=slowest=>Number.isFinite(slowest)?slowest>5000?'C':'S':null;

/** The line that tells why a step stopped: names, codes and the telling lines, cleaned to the public form. */
export function faultValue({step,name,code:errorCode,message,log=[]}){
 const tail=log.slice(0,7).map(line=>String(line).slice(0,150));
 return cleanFault([`step_${step??'none'}`,name??'none',errorCode??'none',String(message??'').slice(0,300),
  ...(tail.length?['log',...tail]:[])].join(','),900);
}

// Stage B: the worker unit and one whole job. The names of the release below are read from its source.
const WORKER_READY_LINE='Dedicated PostgreSQL Quant research worker started'; // quant-research-main.js:101
const LOCK_LINE=/^Quant research storage lock at startup: ([A-Z_]+)$/m; // quant-research-main.js:71
const WRONG_UNIT_CODE='QUANT_WORKER_UNIT_UNVERIFIED'; // quant-foundation-recovery.js:97-99
// storage-budget.js:19
export const LOCK_LABELS=Object.freeze(['NOT_NEEDED','ADOPTED','NOT_ELIGIBLE_FORM','NOT_ELIGIBLE_OWNER','OWNER_ALIVE',
 'OWNER_UNKNOWN','TOKEN_CHANGED','FAILED']);
export const UNIT_STATES=Object.freeze(['active','inactive','failed','activating','deactivating','reloading']);
const KILL_MODES=['mixed','control-group','process','none'];
export const UNIT_RESULTS=Object.freeze(['success','exit-code','signal','timeout','core-dump','watchdog','resources',
 'start-limit-hit','oom-kill','protocol']);
export const JOB_STATES=Object.freeze(['QUEUED','RUNNING','SUCCEEDED','NO_VALID_CANDIDATE','FAILED','CANCELLED',
 'TIMED_OUT']); // TERMINAL
export const FOUNDATION_STATES=Object.freeze(['QUEUED','RUNNING','PAUSED','STOPPING','CANCELLED','SUCCEEDED']);
export const PHASES=Object.freeze(['CANDIDATES','PREPARE','CANDIDATE','SENSITIVITY','STRESS','HOLDOUT','COMPLETE']);
export const OUTCOMES=Object.freeze(['SUBMITTED','EXISTING','REFUSED','UNKNOWN']);
export const STOP_REASONS=Object.freeze(['LEASE_EXPIRED','CANCELLED','RUNTIME_EXCEEDED','HEALTH_UNAVAILABLE']);
/** The word of one case: as wanted, another end, or a moment that was not hit. */
export const CASE_WORDS=Object.freeze(['OK','WRONG','MISSED']);
/** 3,250 warm-up bars, 1,200 search and 400 validation bars (request sheet, section 1). */
export const CANDIDATE_END_BAR=4850;
export const CANDIDATES=21;
/** A candidate is computed in blocks of at most 1,000 bars. */
export const BLOCKS_PER_CANDIDATE=5;
export const STOP_LIMIT_MS=90000;

export const word=(list,value)=>value===null||value===undefined?'NA':list.includes(value)?value:'OTHER';

/** The lines of `systemctl show` as an object (quant-foundation-recovery.js:32). */
export const parseShow=text=>Object.fromEntries(String(text).split(/\r?\n/).filter(line=>line.includes('='))
 .map(line=>{const at=line.indexOf('=');return [line.slice(0,at),line.slice(at+1)];}));

/** A time span of systemd such as "1min 30s" in ms, or null (the rule of parseQuantStopTimeout). */
export function stopTimeoutMs(value){
 if(typeof value!=='string'||!/^\d+(?:us|ms|s|min|h)(?: \d+(?:us|ms|s|min|h))*$/.test(value))return null;
 const scales={us:0.001,ms:1,s:1000,min:60000,h:3600000};
 return value.split(' ').reduce((sum,part)=>{const [,n,unit]=part.match(/^(\d+)(us|ms|s|min|h)$/);
  return sum+Number(n)*scales[unit];},0);
}

/** What the log of the worker says: the ready line, the storage lock at start and the refusal of its unit. */
export function workerLogFacts(text){
 const lines=String(text).split(/\r?\n/);
 return {ready:lines.includes(WORKER_READY_LINE),lock:String(text).replace(/\r/g,'').match(LOCK_LINE)?.[1]??null,
  refusedUnit:String(text).includes(WRONG_UNIT_CODE)};
}

export const wrongUnitValue=({exit,ready,named}={})=>'EXIT:'+whole(exit)+',READY:'+flag(ready)+',CODE:'+flag(named);
/** The wrong unit must end failed with a non-zero exit, without the ready line, and name the unit check. */
export function judgeWrongUnit({state,exit,ready,named}){
 if(ready||state!=='failed'||!(exit>0))return 'WRONG_UNIT_STARTED';
 return named?'NONE':'WRONG_UNIT_REASON';
}

export const workerValue=({ready,lock,state,killMode,stopMs,startMs}={})=>
 'READY:'+flag(ready)+',LOCK:'+word(LOCK_LABELS,lock)+',ACTIVE:'+word(UNIT_STATES,state)+
 ',KILL:'+word(KILL_MODES,killMode)+',STOPSEC:'+(Number.isFinite(stopMs)?whole(stopMs/1000):'NA')+
 ',MS:'+whole(startMs);
export function judgeWorker({ready,lock,state,killMode,stopMs}){
 if(!ready)return state==='failed'||state==='inactive'?'WORKER_START_FAILED':'WORKER_NOT_READY';
 if(lock!=='NOT_NEEDED')return 'WORKER_LOCK_WRONG';
 return state==='active'&&killMode==='mixed'&&stopMs===STOP_LIMIT_MS?'NONE':'WORKER_UNIT_WRONG';
}

export const idleValue=({active,asked,units,records}={})=>
 'ACTIVE:'+flag(active)+',HEALTH:'+whole(asked)+',UNITS:'+whole(units)+',REC:'+whole(records);
export function judgeIdle({active,asked,units,records}){
 if(!active)return 'WORKER_DIED';
 return asked>0&&units===0&&records===0?'NONE':'IDLE_FAILED';
}

/** OK, READY, BLOCK or NA of one start test of stage B. */
const startWordOf=report=>report?barValue(report).slice(4):'NA';
export const submitValue=({first,second,outcome,hashEqual}={})=>
 'S1:'+startWordOf(first)+',S2:'+startWordOf(second)+',OUT:'+word(OUTCOMES,outcome)+',HASH:'+equal(hashEqual);
/** SUBMIT must store a new job with the contract hash of PLAN. run: {report,exit,timedOut}. */
export function judgeSubmit(run,planHash){
 if(run.timedOut)return 'PROGRAM_TIMEOUT';
 const report=run.report;
 if(!report)return 'NO_OUTPUT';
 if(run.exit===0&&report.outcome==='SUBMITTED'&&report.contract_hash===planHash&&
  /^[a-f0-9-]{36}$/.test(report.run_id))return 'NONE';
 return report.refusal??'SUBMIT_FAILED';
}

/** The time limit of one READ while the driver waits for the job. It ends soon after the wait does, so the limit of
 * the whole driver does not come before the stop of the worker and the end check.
 */
export const readLimitMs=(until,now)=>Math.min(70000,Math.max(5000,until-now));

/** A job is final when both of its rows are (request sheet, C8). */
export const jobFinal=report=>JOB_STATES.slice(2).includes(report?.job_status)&&
 ['CANCELLED','SUCCEEDED'].includes(report?.foundation_status);

export const jobValue=({job,found}={})=>'STATUS:'+word(JOB_STATES,job?.status)+',PHASE:'+word(PHASES,job?.phase)+
 ',FOUND:'+word(FOUNDATION_STATES,found?.status)+',ATT:'+whole(found?.attempts);
export const judgeJob=({job,found})=>job?.status==='NO_VALID_CANDIDATE'&&job.phase==='COMPLETE'&&
 found?.status==='SUCCEEDED'&&found.attempts===1?'NONE':'JOB_NOT_PASSED';

/** The candidate rows of the chunk table, and how many of them ran to the end of the validation bars. */
export function chunkFigures(chunks=[]){
 const candidates=chunks.filter(row=>String(row.step_id).startsWith('candidate:'));
 const finished=candidates.filter(row=>row.next_bar===CANDIDATE_END_BAR&&row.unit_name===null).length;
 return {chunks:chunks.length,candidates:candidates.length,finished};
}

/** The blocks of the finished candidates, by the block size that the foundation contract stores
 * (quant-research-foundation.js:302), or null without the rows or that size.
 */
export const rowBlocks=(chunks,chunkBars)=>chunks&&Number.isInteger(chunkBars)&&chunkBars>0?
 chunkFigures(chunks).finished*Math.ceil(CANDIDATE_END_BAR/chunkBars):null;

export function stepsValue({job,found,steps,chunks,audit,launches,ledgers,unitMax}={}){
 const figures=chunks?chunkFigures(chunks):{};
 return 'EVAL:'+whole(job?.evaluations)+',STEPS:'+whole(steps)+',CHUNKS:'+whole(figures.chunks)+
  ',CAND:'+whole(figures.candidates)+',ROWBLOCKS:'+whole(rowBlocks(chunks,found?.chunk_bars))+
  ',UMAX:'+whole(unitMax)+',AUDIT:'+whole(audit?.queued)+'/'+whole(audit?.prepared)+'/'+whole(audit?.finished)+
  ',IO:'+whole(launches)+'/'+whole(ledgers);
}

/** 21 candidates of 5 blocks each, one binding row, never two units at once and no I/O ledger row. watched is the
 * number of job units that the watch saw: it may miss one, but it cannot see more than there are blocks.
 */
export function judgeRows({job,found,steps,chunks,audit,launches,ledgers,unitMax,watched}){
 if(unitMax>1)return 'UNITS_TWO';
 const figures=chunkFigures(chunks),blocks=CANDIDATES*BLOCKS_PER_CANDIDATE;
 if(!(job?.evaluations===CANDIDATES&&steps===CANDIDATES&&figures.chunks===CANDIDATES+1&&
  figures.candidates===CANDIDATES&&figures.finished===CANDIDATES&&rowBlocks(chunks,found?.chunk_bars)===blocks&&
  !(watched>blocks)&&audit.queued===1&&audit.prepared===1&&audit.finished===1&&launches===0&&ledgers===0))
  return 'ROWS_WRONG';
 // Each block is one unit, so a watch that never saw one with a process proves nothing about two at once.
 return unitMax===1?'NONE':'MEASUREMENT_MISSING';
}

/** The times of the job blocks from the unit watch. units: {name,from,to} in ms; to is null while loaded.
 * since is the moment the last start test began, runId the id of the job.
 * gap: end of the last start-test unit to the first job unit. first, mid (the median) and slowest: loaded time of a
 * job unit.
 */
export function blockFigures(units,{runId,since}){
 const jobs=units.filter(unit=>unit.name.startsWith('robot-quant-'+runId+'-')).sort((a,b)=>a.from-b.from);
 const tries=units.filter(unit=>unit.name.startsWith('robot-quant-starttest-')&&unit.from>=since&&unit.to!==null);
 const times=jobs.filter(unit=>unit.to!==null).map(unit=>unit.to-unit.from).sort((a,b)=>a-b);
 const half=times.length>>1;
 return {gap:jobs.length&&tries.length?jobs[0].from-Math.max(...tries.map(unit=>unit.to)):null,
  first:jobs.length&&jobs[0].to!==null?jobs[0].to-jobs[0].from:null,
  mid:times.length?times.length%2?times[half]:(times[half-1]+times[half])/2:null,
  slowest:times.length?times.at(-1):null,blocks:jobs.length};
}

export const timeValue=({job,used,plan,submit,gap,first,slowest,blocks,mid}={})=>
 'JOB:'+whole(job)+',USED:'+whole(used)+',PER:'+whole(used/(CANDIDATES*BLOCKS_PER_CANDIDATE))+
 ',PLAN:'+whole(plan)+',SUBMIT:'+whole(submit)+',GAP:'+whole(gap)+',FIRST:'+whole(first)+
 ',SLOWEST:'+whole(slowest)+',BLOCKS:'+whole(blocks)+',MID:'+whole(mid);

/** What changed in the storage folder between two results of storageNames. The record folder was empty before. */
export function storeChanges(before,after){
 const old=JSON.parse(before),now=JSON.parse(after);
 const pending=now.names.filter(name=>name.startsWith('.pending-')).length;
 const locks=now.names.filter(name=>name.startsWith('.storage-lock')).length;
 const added=now.names.filter(name=>!old.names.includes(name)&&!name.startsWith('.pending-')&&
  !name.startsWith('.storage-lock'));
 const dirs=added.filter(name=>/^[a-f0-9]{64}$/.test(name)).length; // dataset-store.js:107-110
 const atr=added.filter(name=>/^atr14-[a-f0-9]{64}\.json$/.test(name)).length; // research-dataset-store.js:64
 const removed=old.names.filter(name=>!now.names.includes(name)).length;
 return {dirs,atr,other:added.length-dirs-atr+removed,records:now.records.length,pending,locks};
}

export const storeValue=({dirs,atr,other,records,pending,locks}={})=>'DIRS:'+whole(dirs)+',ATR:'+whole(atr)+
 ',OTHER:'+whole(other)+',REC:'+whole(records)+',PEND:'+whole(pending)+',LOCK:'+whole(locks);
export const judgeStore=({dirs,atr,other,records,pending,locks})=>
 dirs===1&&atr===1&&other===0&&records===0&&pending===0&&locks===0?'NONE':'STORE_WRONG';

export const stopValue=({ms,state,result,units,store,source}={})=>'MS:'+whole(ms)+',STATE:'+word(UNIT_STATES,state)+
 ',RESULT:'+word(UNIT_RESULTS,result)+',UNITS:'+whole(units)+',STORE:'+equal(store)+',SRC:'+equal(source);
export function judgeStop({ms,state,result,units,store}){
 if(!(ms<=STOP_LIMIT_MS&&state==='inactive'&&result==='success'))return 'STOP_FAILED';
 if(units!==0)return 'UNITS_LEFT';
 return store?'NONE':'STORE_CHANGED';
}

// Stages C1 and C2: what a case left in the storage folder, by the closed name forms of the release
// (storage-budget.js:8, 13, 22 and 24). Data set folders and ATR files are results, not leftovers.
const CRASH_LOCK=/^\.storage-lock\.(?:new|old)-[0-9a-f-]{36}$/;
const PENDING=/^\.pending-(?:[a-f0-9-]+|atr14-[a-f0-9-]+\.json)$/;
export const LEFT_SUMMED=Object.freeze(['held','locks','temps','records','ready','pendDirs','pendFiles','other',
 'removed']);

function nameForm({name,kind}){
 if(name==='.storage-lock')return 'held';
 if(kind==='DIR'&&CRASH_LOCK.test(name))return 'locks';
 if(PENDING.test(name)&&kind!=='OTHER')return kind==='DIR'?'pendDirs':'pendFiles';
 if(kind==='DIR'&&/^[a-f0-9]{64}$/.test(name))return 'dirs'; // dataset-store.js:107-110
 if(kind==='FILE'&&/^atr14-[a-f0-9]{64}\.json$/.test(name))return 'atr'; // research-dataset-store.js:64
 return 'other';
}
const RECORD_FORMS=Object.freeze({TEMP:'temps',READY:'ready',DATA:'records',BAD:'other'});

/** What is new or gone between two results of storageView (world.mjs). */
export function leftCounts(before,after){
 const counts=Object.fromEntries([...LEFT_SUMMED,'dirs','atr'].map(name=>[name,0]));
 for(const [list,form] of [['names',nameForm],['records',entry=>RECORD_FORMS[entry.kind]??'other']]){
  const old=new Set(before[list].map(entry=>entry.name)),now=new Set(after[list].map(entry=>entry.name));
  for(const entry of after[list])if(!old.has(entry.name))counts[form(entry)]++;
  counts.removed+=before[list].filter(entry=>!now.has(entry.name)).length;
 }
 return counts;
}

/** All leftovers as one number: every form except the data set folders and the ATR files. */
export const leftSum=counts=>LEFT_SUMMED.reduce((sum,name)=>sum+counts[name],0);
