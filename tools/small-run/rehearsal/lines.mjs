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
 C:[['RH_C_STATUS',80],['RH_C_PAUSE',120],['RH_C_CANCEL',120],['RH_C_STOPRUN',120],['RH_C_DEVICE',80],
  ['RH_C_GATE',120],['RH_C_UNPROVEN',120],['RH_C_CLEAN',80],['RH_C_FAULT',900]]
});

/** The fixed step names of stage A, in their order. */
export const STEPS_A=Object.freeze(['START','RUNNER','SOURCE','PYTHON','WORLD','PLAN','START_S','START_N','START_C',
 'START_COLD','REFUSE','KEPT','END','CLEANUP','DONE']);

/** Every code that a line may hold. Another code is written as OTHER. */
export const CODES=Object.freeze([
 // the driver
 'NONE','INCOMPLETE','STOPPED','EXCEPTION','ENVIRONMENT','VERSIONS_FAILED','CONTROLLERS_MISSING','FS_NOT_EXT4',
 'DEVICE_UNKNOWN','GIT_FAILED','RELEASE_MISMATCH','SOURCE_DIRTY','PYCACHE_PRESENT','PYDANTIC_MISSING',
 'STANDIN_MISSING','WORLD_FAILED','CACHE_FILL_FAILED','NO_OUTPUT','BAD_OUTPUT','PROGRAM_TIMEOUT','EXIT_MISMATCH',
 'PLAN_FAILED','HASH_DIFFERS','DROP_FAILED','REFUSE_WRONG_EXIT','STORE_CHANGED','UNITS_LEFT','UNIT_LIST_FAILED',
 'ROWS_CHANGED','MEASUREMENT_MISSING','KEPT_NOT_REFUSED',
 'CACHE_N_NOT_EMPTY','CLEANUP_FAILED','LINE_INVALID','DRIVER_TIME_LIMIT',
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
 'RESEARCH_DATASET_CHANGED'
]);

export const code=value=>value===null||value===undefined?'NA':CODES.includes(value)?value:'OTHER';
export const whole=value=>Number.isFinite(value)?String(Math.max(0,Math.round(value))):'NA';
const kib=bytes=>Number.isFinite(bytes)?whole(bytes/1024):'NA';
const equal=value=>value===true?'EQ':value===false?'NE':'NA';
const flag=value=>value===true?'1':value===false?'0':'NA';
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

export const statusValue=({step,result,file=null})=>
 [result==='NONE'?'PASS':'FAIL',STEPS_A.includes(step)?step:'OTHER',code(result),'FILE:'+(file??'NA')].join(',');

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
