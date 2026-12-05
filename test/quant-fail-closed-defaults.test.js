import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {QuantFoundationScheduler} from '../src/postgres/quant-foundation-scheduler.js';
import {QuantResearchFoundationWorker,assertQuantHealthRecoveryPool,QUANT_HEALTH_RECOVERY_MINIMUM_POOL,
 QUANT_PROFILE_TERMINAL_LOG_REASONS,QUANT_PROFILE_RUN_ERRORS} from '../src/postgres/quant-research-foundation.js';
import {QUANT_IO_DIAGNOSTIC_REASONS,QUANT_IO_TERMINAL_STAGES,QUANT_IO_CLEANUP_STATES,
 QUANT_IO_CLEANUP_CAUSES,QUANT_IO_LOCK_BREAK_STATES,QUANT_IO_START_ABORTS} from '../src/postgres/quant-io-runtime.js';
import {prepareEnrollmentAttempt} from '../src/postgres/quant-profile-enrollment.js';
import {createProfileEnrollmentTicketAuthority} from '../src/postgres/quant-profile-enrollment-ticket.js';
import {profileV2Fixture} from './helpers/profile-v2-fixture.js';
import {canonical,hash} from '../src/pine-bridge/source.js';
import {PROFILE_CHILD_DIAGNOSTIC_VERSION} from '../src/quant-research/profile-child-diagnostic.js';

test('actual worker catch logs sanitized child evidence once without changing parent reason or proof',async()=>{
 for(const parentCode of ['PROFILE_ENROLLMENT_DENIED','private/path']){
  const {worker,job,logs}=profileTerminalLogFixture();
  const error=Object.assign(new Error('private message'),{code:parentCode,terminal:{proof:'UNCONFIRMED'}});
  worker.profileRuntimeV2={run:async({onChildDiagnostic})=>{
   onChildDiagnostic({version:PROFILE_CHILD_DIAGNOSTIC_VERSION,code:'PROFILE_OPEN_BAR',byteCount:17,byteCountExact:true,
    closeObserved:true,exitStatusKnown:true,exitStatus:1,exitSignalKnown:true,exitSignal:null,
    childKernelStatusKnown:true,proof:'MEASURED_FINAL_SETTLED',path:'/private/secret',message:'private'});
   throw error;
  }};
  await assert.rejects(worker.runProfileV2(job,{}),value=>value===error);
  assert.equal(logs.length,1);assert.equal(logs[0].proof,'UNCONFIRMED');
  assert.equal(logs[0].reason,parentCode==='PROFILE_ENROLLMENT_DENIED'?parentCode:'UNKNOWN');
  assert.equal(logs[0].childDiagnostic.code,'PROFILE_OPEN_BAR');
  assert.equal(logs[0].childDiagnostic.childKernelStatusKnown,false);assert.doesNotMatch(JSON.stringify(logs),/private|secret/);
 }
});

// --- A: worker pool rule for health recovery ---------------------------------------------------------------------
const pool=(poolMax,recoveryEnabled=true)=>()=>assertQuantHealthRecoveryPool({recoveryEnabled,poolMax});

test('health recovery needs 4 pool connections for every worker and no pool check without recovery',()=>{
 assert.equal(QUANT_HEALTH_RECOVERY_MINIMUM_POOL,4);
 for(const max of [1,2,3])assert.throws(pool(max),/PG_POOL_SIZE at least 4 /);
 for(const max of [4,5,50])assert.doesNotThrow(pool(max));
 for(const max of [1,2,3,4])assert.doesNotThrow(pool(max,false));
 // BACKFILL, PROFILE V1 and legacy research (V2 and PREFLIGHT off) starve the probe at 3 as well: no flag changes the rule.
 for(const flags of [{},{profileV2Enabled:false,preflightEnabled:false},{profileV2Enabled:true},{preflightEnabled:true}])
  assert.throws(()=>assertQuantHealthRecoveryPool({recoveryEnabled:true,poolMax:3,...flags}),/PG_POOL_SIZE at least 4 /);
 assert.throws(pool(3),{message:'Health recovery requires PG_POOL_SIZE at least 4 for runtime lock, two scheduler transactions and independent probe'});
});

test('health recovery refuses a pool size that is not a usable number',()=>{
 for(const max of [undefined,null,NaN,0,-1])assert.throws(pool(max),/PG_POOL_SIZE at least 4 /);
 assert.throws(()=>assertQuantHealthRecoveryPool(),/PG_POOL_SIZE at least 4 /,'an omitted recoveryEnabled still checks');
});

test('the worker entry point runs the shared pool rule right after recoveryEnabled and before the recovery probe',()=>{
 // quant-research-main.js runs top-level side effects (config, database, systemd), so it is checked from source.
 // Comments are removed first, so a commented-out call cannot satisfy the check.
 const code=fs.readFileSync(new URL('../src/postgres/quant-research-main.js',import.meta.url),'utf8')
  .replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'');
 assert.match(code,/const recoveryEnabled=!!process\.env\.QUANT_HEALTH_RECOVERY_FILE;\s*assertQuantHealthRecoveryPool\(\{recoveryEnabled,poolMax:db\.pool\.options\.max\}\);\s*const researchProbeDb=/);
 assert.doesNotMatch(code,/options\.max\s*[<>]/);
});

// --- B: the scheduler claims PROFILE V2 only with an explicit flag ------------------------------------------------
const jobRow=(contract,id)=>({job_id:id,owner_id:contract.owner_id,contract,contract_hash:hash(canonical(contract)),
 status:'QUEUED',attempts:0,next_bar:0,deadline_at:1000000});
function schedulerOver(rows,options){
 const db={transaction:async callback=>callback(),query:async(sql,args=[])=>{
  if(sql.includes("status IN ('RUNNING','STOPPING')")||sql.includes('AND (deadline_at'))return {rows:[]};
  if(sql.includes('SELECT j.*'))return {rows:rows.filter(row=>['QUEUED','PAUSED'].includes(row.status)).slice(0,1)};
  if(sql.startsWith("UPDATE quant_foundation_jobs SET status='CANCELLED'")){
   Object.assign(rows.find(row=>row.job_id===args[0]),{status:'CANCELLED',diagnostic:args[1]});return {rows:[]};
  }
  if(sql.includes('RETURNING service_counter'))return {rows:[{service_counter:1}]};
  if(sql.startsWith("UPDATE quant_foundation_jobs SET status='RUNNING'")){
   const row=rows.find(row=>row.job_id===args[0]);Object.assign(row,{status:'RUNNING',lease_token:args[2]});return {rows:[row]};
  }
  return {rows:[]};
 }};
 return new QuantFoundationScheduler({db,authorize:async()=>({ok:true}),health:async()=>({ok:true}),clock:()=>0,...options});
}

test('a scheduler built without profileV2Enabled refuses a PROFILE V2 claim with PROFILE_V2_DISABLED',async()=>{
 const {policy,contract}=profileV2Fixture(2000);
 const legacy={version:'quant-foundation-v1',owner_id:'owner-b',kind:'BACKTEST',budget:{max_runtime_ms:900000}};
 const rows=[jobRow(contract,'profile'),jobRow(legacy,'legacy')];
 const scheduler=schedulerOver(rows,{capacityPolicy:policy});
 assert.equal(scheduler.profileV2Enabled,false);
 const claimed=await scheduler.claim('worker');
 assert.equal(claimed.job_id,'legacy','only the PROFILE V2 row is refused; the next row still claims');
 assert.equal(rows[0].status,'CANCELLED');assert.equal(rows[0].diagnostic,'PROFILE_V2_DISABLED');
 assert.equal(rows[1].status,'RUNNING');
 // Positive control: the same row and policy claim once the flag is an explicit true.
 const enabledRows=[jobRow(contract,'profile')];
 const enabled=schedulerOver(enabledRows,{capacityPolicy:policy,profileV2Enabled:true});
 assert.equal(enabled.profileV2Enabled,true);
 assert.equal((await enabled.claim('worker')).job_id,'profile');assert.equal(enabledRows[0].status,'RUNNING');
});

test('only an explicit true enables PROFILE V2 on a scheduler',()=>{
 for(const value of [undefined,false,null,'true',1,'1',{}])assert.equal(schedulerOver([],{profileV2Enabled:value}).profileV2Enabled,false);
 assert.equal(schedulerOver([],{profileV2Enabled:true}).profileV2Enabled,true);
});

// --- C: one source for the diagnostic reasons ---------------------------------------------------------------------
const profileReasons=['PROFILE_STOP_REQUESTED','PROFILE_COMPUTE_DEADLINE','QUANT_PROFILE_POLICY_MISMATCH',
 'QUANT_IO_LAUNCH_CONFIGURATION_REQUIRED','PROFILE_DEADLINE_NEAR','PROFILE_V2_DISABLED','QUANT_IO_LAUNCH_UNCERTAIN',
 'PROFILE_ENROLLMENT_DENIED','PROFILE_ENROLLMENT_TICKET_INVALID'];

test('the worker terminal log reasons are the I/O diagnostic reasons plus the nine PROFILE reasons',()=>{
 assert.deepEqual([...QUANT_IO_DIAGNOSTIC_REASONS],['COMPLETE','STOP_REQUESTED','ALREADY_STOPPING','STOP_UNCONFIRMED','UNKNOWN',
  'WRITEBACK_PENDING','COMMIT_BARRIER_FAILED','COMMIT_BARRIER_TIMEOUT','MEMORY_STAT_INVALID','FREEZE_UNVERIFIED','NOT_FROZEN',
  'CGROUP_EMPTY','QUANT_IO_TELEMETRY_UNAVAILABLE','POST_EXIT_UNKNOWN','POST_EXIT_TAIL_OBSERVED']);
 assert.deepEqual([...QUANT_PROFILE_TERMINAL_LOG_REASONS],[...QUANT_IO_DIAGNOSTIC_REASONS,...profileReasons]);
 assert.equal(QUANT_PROFILE_TERMINAL_LOG_REASONS.length,24);
 assert.equal(new Set(QUANT_PROFILE_TERMINAL_LOG_REASONS).size,24);
 assert.ok(Object.isFrozen(QUANT_IO_DIAGNOSTIC_REASONS)&&Object.isFrozen(QUANT_PROFILE_TERMINAL_LOG_REASONS));
});

function profileTerminalLogFixture(){
 const policy={terminal:{runtime_max_ms:30000}};
 const logs=[],worker=Object.create(QuantResearchFoundationWorker.prototype);
 const job={foundation:{job_id:'job-1',lease_token:'token-1',owner_id:'owner-1',deadline_at:1000000,
  contract:{capacity:{policy_hash:hash(canonical(policy))}}}};
 Object.assign(worker,{profileV2Enabled:true,capacityPolicy:policy,clock:()=>0,
  profileOperations:new Map(),terminalLog:line=>logs.push(JSON.parse(line))});
 return {worker,job,logs};
}

const parentEnrollmentRefusals=[
 {code:'PROFILE_ENROLLMENT_DENIED',reject:()=>prepareEnrollmentAttempt({enrollment:{enabled:false}})},
 {code:'PROFILE_ENROLLMENT_TICKET_INVALID',reject:()=>{
  let hashReads=0;
  const authority=createProfileEnrollmentTicketAuthority({readExecutableHash:async()=>{hashReads++;return 'f'.repeat(64);},
   releaseGuard:()=>authority,isTransaction:()=>false});
  try{authority.assert(Object.freeze({}),{});}finally{assert.equal(hashReads,0);}
 }}
];

for(const refusal of parentEnrollmentRefusals)test('parent enrollment refusal '+refusal.code+' survives actual worker catch',async()=>{
 let error;
 // These are real exported helper refusals. The runtime boundary below is isolated, not a full completion integration.
 await assert.rejects(async()=>refusal.reject(),value=>{assert.equal(value.code,refusal.code);error=value;return true;});
 for(const proof of ['MEASURED_FINAL_SETTLED','UNKNOWN_FINAL_CHARGED','UNCONFIRMED']){
  const {worker,job,logs}=profileTerminalLogFixture();
  Object.assign(error,{terminal:{proof,status:'private status'},path:'/private/enrollment-path'});
  worker.profileRuntimeV2={run:async({onTerminalDiagnostic})=>{
   onTerminalDiagnostic({proof:'MEASURED_FINAL_SETTLED',reason:'COMPLETE',drainMs:23,barrierMs:2,
    message:'private authorization diagnostic',path:'/private/diagnostic-path'});
   throw error;
  }};
  await assert.rejects(worker.runProfileV2(job,{}),value=>value===error);
  assert.equal(logs.length,1);
  const {elapsedMs,...record}=logs[0];
  // F0: `reason` is still the run error; runError and terminalReason are the additive fields.
  assert.deepEqual(record,{jobId:'job-1',proof,reason:refusal.code,drainMs:23,barrierMs:2,runError:refusal.code,
   terminalReason:proof==='MEASURED_FINAL_SETTLED'?'COMPLETE':'UNKNOWN'});
  assert.ok(Number.isSafeInteger(elapsedMs)&&elapsedMs>=0);
  assert.doesNotMatch(JSON.stringify(logs),/private|authorization diagnostic/);
  assert.equal(worker.profileOperations.size,0);
 }
});

test('PROFILE V2 thrown launch uncertainty retains its safe code, terminal proof and timings',async()=>{
 for(const proof of ['MEASURED_FINAL_SETTLED','UNKNOWN_FINAL_CHARGED','UNCONFIRMED']){
  const {worker,job,logs}=profileTerminalLogFixture();
  const error=Object.assign(new Error('private message /private/error-path'),{
   code:'QUANT_IO_LAUNCH_UNCERTAIN',terminal:{proof,status:'private status'},path:'/private/path'});
  worker.profileRuntimeV2={run:async({onTerminalDiagnostic})=>{
   onTerminalDiagnostic({proof:'MEASURED_FINAL_SETTLED',reason:'COMPLETE',drainMs:32099,barrierMs:2,
    message:'private diagnostic',path:'/private/diagnostic-path'});
   throw error;
  }};
  await assert.rejects(worker.runProfileV2(job,{}),value=>value===error);
  assert.equal(logs.length,1);
  const {elapsedMs,...record}=logs[0];
  assert.deepEqual(record,{jobId:'job-1',proof,reason:'QUANT_IO_LAUNCH_UNCERTAIN',drainMs:32099,barrierMs:2,
   runError:'QUANT_IO_LAUNCH_UNCERTAIN',terminalReason:proof==='MEASURED_FINAL_SETTLED'?'COMPLETE':'UNKNOWN'});
  assert.ok(Number.isSafeInteger(elapsedMs)&&elapsedMs>=0);
  assert.doesNotMatch(JSON.stringify(logs),/private/);
  assert.equal(worker.profileOperations.size,0);
 }
});

test('PROFILE V2 error logs exclude arbitrary codes, messages and paths; COMPLETE needs measured proof',async()=>{
 for(const code of ['arbitrary error /private/code-path',undefined,'COMPLETE']){
  const {worker,job,logs}=profileTerminalLogFixture();
  const error=Object.assign(new Error('private message /private/message-path'),{
   code,terminal:{proof:'UNKNOWN_FINAL_CHARGED'},path:'/private/path'});
  worker.profileRuntimeV2={run:async({onTerminalDiagnostic})=>{
   onTerminalDiagnostic({proof:'UNKNOWN_FINAL_CHARGED',reason:'COMPLETE',drainMs:-1,barrierMs:'private'});
   throw error;
  }};
  await assert.rejects(worker.runProfileV2(job,{}),value=>value===error);
  assert.equal(logs.length,1);
  const {elapsedMs,...record}=logs[0];
  assert.deepEqual(record,{jobId:'job-1',proof:'UNKNOWN_FINAL_CHARGED',reason:'UNKNOWN',runError:'OTHER',terminalReason:'UNKNOWN'});
  assert.ok(Number.isSafeInteger(elapsedMs)&&elapsedMs>=0);
  assert.doesNotMatch(JSON.stringify(logs),/private|arbitrary/);
 }
 for(const proof of ['MEASURED_FINAL_SETTLED','UNKNOWN_FINAL_CHARGED','UNCONFIRMED']){
  const {worker,job,logs}=profileTerminalLogFixture();
  const answer={status:'CANCELLED',proof};
  worker.profileRuntimeV2={run:async()=>answer};
  assert.equal(await worker.runProfileV2(job,{}),answer);
  assert.equal(logs.length,1);
  assert.equal(logs[0].proof,proof);
  assert.equal(logs[0].reason,proof==='MEASURED_FINAL_SETTLED'?'COMPLETE':'UNKNOWN');
 }
});

// --- F0: additive terminal diagnostic fields ------------------------------------------------------------------------
const f0Stages=['NO_HANDLE','PRECHECK','PRE_FREEZE','FREEZE','BARRIER','DRAIN','QUIESCENCE','SNAPSHOT','COMMIT','STOP','CLEANUP',
 'POST_EXIT','SETTLE','FALLBACK','DONE'];
const f0CleanupStates=['DONE','NOT_RUN','FAILED'];
const f0CleanupCauses=['NONE','NO_IDENTITY','LSTAT_FAILED','SCRATCH_MISMATCH','UNLINK_FAILED','RELEASE_LOCKED','RELEASE_FAILED'];

test('F0 enums are the fixed frozen lists and the run-error list is the log reasons plus two lease codes',()=>{
 assert.deepEqual([...QUANT_IO_TERMINAL_STAGES],f0Stages);
 assert.deepEqual([...QUANT_IO_CLEANUP_STATES],f0CleanupStates);
 assert.deepEqual([...QUANT_IO_CLEANUP_CAUSES],f0CleanupCauses);
 for(const list of [QUANT_IO_TERMINAL_STAGES,QUANT_IO_CLEANUP_STATES,QUANT_IO_CLEANUP_CAUSES,QUANT_PROFILE_RUN_ERRORS])
  assert.ok(Object.isFrozen(list)&&new Set(list).size===list.length);
 assert.deepEqual([...QUANT_PROFILE_RUN_ERRORS],[...QUANT_PROFILE_TERMINAL_LOG_REASONS.filter(code=>code!=='COMPLETE'&&code!=='UNKNOWN'),
  'QUANT_IO_LEASE_LOST','FOUNDATION_LEASE_LOST']);
 for(const code of ['QUANT_IO_LEASE_LOST','FOUNDATION_LEASE_LOST','PROFILE_STOP_REQUESTED','PROFILE_COMPUTE_DEADLINE','QUANT_IO_LAUNCH_UNCERTAIN'])
  assert.ok(QUANT_PROFILE_RUN_ERRORS.includes(code),code);
 assert.equal(QUANT_PROFILE_RUN_ERRORS.includes('COMPLETE'),false);assert.equal(QUANT_PROFILE_RUN_ERRORS.includes('UNKNOWN'),false);
});

const stopRecord={launcherClosed:true,startRegistered:true,pendingStartsExcluded:true,physicalStopped:true,cleanup:'FAILED',
 cleanupCause:'RELEASE_LOCKED',stopMs:12,cleanupMs:34};
async function f0Record({diagnostic,error=null,answer={status:'CANCELLED',proof:'UNCONFIRMED'}}){
 const {worker,job,logs}=profileTerminalLogFixture();
 worker.profileRuntimeV2={run:async({onTerminalDiagnostic})=>{
  if(diagnostic)onTerminalDiagnostic(diagnostic);
  if(error)throw error;
  return answer;
 }};
 if(error)await assert.rejects(worker.runProfileV2(job,{}),value=>value===error);else await worker.runProfileV2(job,{});
 assert.equal(logs.length,1);
 const {elapsedMs,...record}=logs[0];
 assert.ok(Number.isSafeInteger(elapsedMs)&&elapsedMs>=0);
 return record;
}

test('F0 log: the J1 shape keeps reason as the run error and adds terminalReason, runError, terminalStage and stop',async()=>{
 const record=await f0Record({diagnostic:{proof:'UNCONFIRMED',reason:'STOP_UNCONFIRMED',elapsedMs:5,terminalStage:'CLEANUP',stop:stopRecord},
  error:Object.assign(new Error('x'),{code:'QUANT_IO_LEASE_LOST',terminal:{proof:'UNCONFIRMED'}})});
 assert.deepEqual(record,{jobId:'job-1',proof:'UNCONFIRMED',reason:'UNKNOWN',runError:'QUANT_IO_LEASE_LOST',
  terminalReason:'STOP_UNCONFIRMED',terminalStage:'CLEANUP',stop:stopRecord});
 // PROFILE_STOP_REQUESTED is both a log reason and a run error.
 const stopped=await f0Record({diagnostic:{proof:'UNCONFIRMED',reason:'STOP_UNCONFIRMED',terminalStage:'STOP'},
  error:Object.assign(new Error('x'),{code:'PROFILE_STOP_REQUESTED',terminal:{proof:'UNCONFIRMED'}})});
 assert.equal(stopped.reason,'PROFILE_STOP_REQUESTED');assert.equal(stopped.runError,'PROFILE_STOP_REQUESTED');
 assert.equal(stopped.terminalReason,'STOP_UNCONFIRMED');
});

test('F0 log: a run that did not throw has no runError; a terminal that never reported has no terminal fields',async()=>{
 const measured=await f0Record({diagnostic:{proof:'MEASURED_FINAL_SETTLED',reason:'COMPLETE',terminalStage:'DONE'},
  answer:{status:'CANCELLED',proof:'MEASURED_FINAL_SETTLED'}});
 assert.equal(Object.hasOwn(measured,'runError'),false);
 assert.deepEqual(measured,{jobId:'job-1',proof:'MEASURED_FINAL_SETTLED',reason:'COMPLETE',terminalReason:'COMPLETE',terminalStage:'DONE'});
 const none=await f0Record({diagnostic:null,error:Object.assign(new Error('x'),{code:'PROFILE_V2_DISABLED'})});
 assert.deepEqual(none,{jobId:'job-1',proof:'UNCONFIRMED',reason:'PROFILE_V2_DISABLED',runError:'PROFILE_V2_DISABLED'});
});

test('F0 log: runError, terminalReason, terminalStage and every stop field fall back or drop outside their allowlist',async()=>{
 for(const code of ['arbitrary /private/code',undefined,null,42,'COMPLETE','UNKNOWN','complete','RUNTIME_EXCEEDED',''])
  assert.equal((await f0Record({diagnostic:null,error:Object.assign(new Error('x'),{code})})).runError,'OTHER',String(code));
 for(const code of QUANT_PROFILE_RUN_ERRORS)
  assert.equal((await f0Record({diagnostic:null,error:Object.assign(new Error('x'),{code})})).runError,code);
 // terminalReason is checked against the I/O reasons only; a PROFILE-only reason and anything else is UNKNOWN.
 for(const [reason,expected] of [['STOP_UNCONFIRMED','STOP_UNCONFIRMED'],['WRITEBACK_PENDING','WRITEBACK_PENDING'],
  ['PROFILE_STOP_REQUESTED','UNKNOWN'],['/private/reason','UNKNOWN'],[undefined,'UNKNOWN'],[7,'UNKNOWN']])
  assert.equal((await f0Record({diagnostic:{proof:'UNCONFIRMED',reason}})).terminalReason,expected,String(reason));
 // COMPLETE needs the measured proof, as for reason.
 assert.equal((await f0Record({diagnostic:{proof:'UNKNOWN_FINAL_CHARGED',reason:'COMPLETE'}})).terminalReason,'UNKNOWN');
 for(const stage of ['/private/stage','done',undefined,null,5,{}])
  assert.equal(Object.hasOwn(await f0Record({diagnostic:{proof:'UNCONFIRMED',reason:'UNKNOWN',terminalStage:stage}}),'terminalStage'),false);
 const dirty={launcherClosed:'yes',startRegistered:1,pendingStartsExcluded:true,physicalStopped:false,cleanup:'/private/cleanup',
  cleanupCause:'unlink failed at /private/path',stopMs:-1,cleanupMs:600001,unitName:'robot-quant-x.service',pid:4242,launcherCode:255,
  message:'private'};
 const record=await f0Record({diagnostic:{proof:'UNCONFIRMED',reason:'UNKNOWN',stop:dirty}});
 assert.deepEqual(record.stop,{pendingStartsExcluded:true,physicalStopped:false});
 assert.doesNotMatch(JSON.stringify(record),/private|robot-quant/);
 assert.doesNotMatch(JSON.stringify(record.stop),/4242|255/);
 const bounds=await f0Record({diagnostic:{proof:'UNCONFIRMED',reason:'UNKNOWN',stop:{stopMs:0,cleanupMs:600000}}});
 assert.deepEqual(bounds.stop,{stopMs:0,cleanupMs:600000});
 for(const stop of [{},null,'x',7,{unitName:'robot-quant-x.service'}])
  assert.equal(Object.hasOwn(await f0Record({diagnostic:{proof:'UNCONFIRMED',reason:'UNKNOWN',stop}}),'stop'),false,JSON.stringify(stop));
});

test('F0 log: the record key set and every value class are fixed, so no path, pid or text can leak',async()=>{
 const keys=['jobId','proof','reason','runError','terminalReason','terminalStage','stop','drainMs','elapsedMs','barrierMs','childDiagnostic'];
 const record=await f0Record({diagnostic:{proof:'UNCONFIRMED',reason:'STOP_UNCONFIRMED',terminalStage:'CLEANUP',drainMs:3,barrierMs:4,
  stop:{...stopRecord,path:'/private/path',pid:4242},path:'/private/diagnostic',pid:4242,unitName:'robot-quant-x.service'},
  error:Object.assign(new Error('/private/message'),{code:'/private/code',terminal:{proof:'UNCONFIRMED'},path:'/private/error-path',pid:4242})});
 assert.deepEqual(Object.keys(record).sort(),[...keys].filter(key=>key!=='childDiagnostic'&&key!=='elapsedMs').sort());
 assert.deepEqual(Object.keys(record.stop).sort(),['cleanup','cleanupCause','cleanupMs','launcherClosed','pendingStartsExcluded',
  'physicalStopped','startRegistered','stopMs']);
 assert.equal(record.runError,'OTHER');assert.ok(QUANT_IO_DIAGNOSTIC_REASONS.includes(record.terminalReason));
 assert.ok(QUANT_IO_TERMINAL_STAGES.includes(record.terminalStage));
 assert.ok(QUANT_IO_CLEANUP_STATES.includes(record.stop.cleanup));assert.ok(QUANT_IO_CLEANUP_CAUSES.includes(record.stop.cleanupCause));
 for(const flag of ['launcherClosed','startRegistered','pendingStartsExcluded','physicalStopped'])assert.equal(typeof record.stop[flag],'boolean');
 for(const field of ['stopMs','cleanupMs'])assert.ok(Number.isSafeInteger(record.stop[field])&&record.stop[field]>=0&&record.stop[field]<=600000);
 assert.doesNotMatch(JSON.stringify(record),/private|robot-quant/);
});

// --- F2/F3 (P2): lockBreak beside the stop proof, startAbort at the top level, and the worker start-up break ------------------
test('F3 enums: the lock break and start abort lists are fixed and frozen',()=>{
 assert.deepEqual([...QUANT_IO_LOCK_BREAK_STATES],['NOT_RUN','NOT_NEEDED','ADOPTED','NOT_ELIGIBLE_FORM','NOT_ELIGIBLE_OWNER',
  'OWNER_ALIVE','OWNER_UNKNOWN','TOKEN_CHANGED','FAILED']);
 assert.deepEqual([...QUANT_IO_START_ABORTS],['STOP_PROVEN_NO_SPAWN','CAS_SKIPPED','CAS_FAILED']);
 for(const list of [QUANT_IO_LOCK_BREAK_STATES,QUANT_IO_START_ABORTS])assert.ok(Object.isFrozen(list)&&new Set(list).size===list.length);
});

test('F3 log: stop.lockBreak and startAbort pass only from their lists; any other value is dropped',async()=>{
 for(const lockBreak of QUANT_IO_LOCK_BREAK_STATES){
  const record=await f0Record({diagnostic:{proof:'UNKNOWN_FINAL_CHARGED',reason:'UNKNOWN',stop:{...stopRecord,lockBreak}}});
  assert.equal(record.stop.lockBreak,lockBreak);
 }
 for(const lockBreak of ['adopted','ADOPTED ','/private/path',undefined,null,7,{},['ADOPTED'],'']){
  const record=await f0Record({diagnostic:{proof:'UNKNOWN_FINAL_CHARGED',reason:'UNKNOWN',stop:{...stopRecord,lockBreak}}});
  assert.equal(Object.hasOwn(record.stop,'lockBreak'),false,String(lockBreak));
 }
 for(const startAbort of QUANT_IO_START_ABORTS){
  const record=await f0Record({diagnostic:{proof:'UNKNOWN_FINAL_CHARGED',reason:'UNKNOWN',startAbort}});
  assert.equal(record.startAbort,startAbort);
 }
 for(const startAbort of ['stop_proven_no_spawn','NO_SPAWN','/private/path',undefined,null,1,{},true]){
  const record=await f0Record({diagnostic:{proof:'UNKNOWN_FINAL_CHARGED',reason:'UNKNOWN',startAbort}});
  assert.equal(Object.hasOwn(record,'startAbort'),false,String(startAbort));
 }
 // A lockBreak alone makes the stop block; a run without either field has neither.
 const only=await f0Record({diagnostic:{proof:'UNKNOWN_FINAL_CHARGED',reason:'UNKNOWN',stop:{lockBreak:'ADOPTED'}}});
 assert.deepEqual(only.stop,{lockBreak:'ADOPTED'});
 const none=await f0Record({diagnostic:{proof:'UNKNOWN_FINAL_CHARGED',reason:'UNKNOWN'}});
 assert.equal(Object.hasOwn(none,'startAbort'),false);assert.equal(Object.hasOwn(none,'stop'),false);
});

test('F3 log: the record key set with the new fields is fixed and carries no path, pid or text',async()=>{
 const keys=['jobId','proof','reason','runError','terminalReason','terminalStage','stop','startAbort','drainMs','barrierMs'];
 const record=await f0Record({diagnostic:{proof:'UNKNOWN_FINAL_CHARGED',reason:'UNKNOWN',terminalStage:'FALLBACK',drainMs:1,barrierMs:2,
  startAbort:'STOP_PROVEN_NO_SPAWN',stop:{...stopRecord,lockBreak:'OWNER_ALIVE',lockBreakCause:'/private/cause',failStop:true,pid:4242}},
  error:Object.assign(new Error('/private/message'),{code:'QUANT_IO_LAUNCH_UNCERTAIN',terminal:{proof:'UNKNOWN_FINAL_CHARGED'}})});
 assert.deepEqual(Object.keys(record).sort(),keys.sort());
 assert.deepEqual(Object.keys(record.stop).sort(),['cleanup','cleanupCause','cleanupMs','launcherClosed','lockBreak',
  'pendingStartsExcluded','physicalStopped','startRegistered','stopMs']);
 assert.doesNotMatch(JSON.stringify(record),/private|4242|failStop/);
});

test('the worker entry point breaks a dead storage lock at start-up, after the storage owner check and the device check, before prepareCgroupIo (F2e)',()=>{
 // quant-research-main.js runs top-level side effects, so it is checked from source with comments removed.
 const code=fs.readFileSync(new URL('../src/postgres/quant-research-main.js',import.meta.url),'utf8')
  .split('\n').filter(line=>!line.trim().startsWith('//')).join('\n');
 const at=text=>{const index=code.indexOf(text);assert.ok(index>=0,text);return index;};
 const unit=at('if(foundation)await assertQuantWorkerUnit('),owner=at('await assertQuantStorageOwner(db,'),device=at('await assertIoStorageDevice(service.storageBudget.root,ioControls.device)'),
  proof=at('otherBootProof=STORAGE_OTHER_BOOT_PROOF'),adopt=at("adoptDeadLock({mode:'STARTUP'"),line=at('storage lock at startup'),
  stop=at('startupLock.failStop===true)throw'),cgroup=at('await prepareCgroupIo(');
 assert.ok(unit<owner&&owner<device&&device<proof&&proof<adopt&&adopt<line&&line<stop&&stop<cgroup,'order');
 // The proof is set only inside the successful device check, and never without I/O controls.
 assert.ok(code.includes('if(ioControls)try{await assertIoStorageDevice(service.storageBudget.root,ioControls.device);otherBootProof=STORAGE_OTHER_BOOT_PROOF;}catch{}'));
 // The worker unit check is unconditional in foundation mode, and runs before any F2e step (a disabled guard changes this text).
 assert.equal(code.split('assertQuantWorkerUnit(').length,2,'one call site of the unit check');
 assert.equal(code.split('if(foundation)await assertQuantWorkerUnit(process.env.QUANT_WORKER_UNIT,').length,2,'unguarded unit check');
 assert.equal(code.split('adoptDeadLock(').length,2,'one call site');
 // The journal line carries the closed label only, and the online fail-stop handler is registered once.
 assert.ok(code.includes("console.log('Quant research storage lock at startup: '+(STORAGE_LOCK_ADOPT_LABELS.includes(startupLock.label)?startupLock.label:'FAILED'))"));
 assert.equal(code.split('setQuantIoFailStopHandler(').length,2,'one registration');
 assert.ok(code.includes('process.exitCode=1'));
});

test('the PROFILE V2 terminal log keeps every listed reason and maps any other reason to UNKNOWN',{timeout:10000},async()=>{
 const {policy,contract}=profileV2Fixture(600);
 policy.environment='staging';policy.terminal={version:'quant-io-terminal-policy-v1',runtime_max_ms:30000,terminal_drain_ms:0,tail_margin_ms:5000};
 contract.capacity.environment='staging';contract.capacity.policy_hash=hash(canonical(policy));
 const foundation={job_id:'job-1',lease_token:'token-1',owner_id:contract.owner_id,contract,status:'RUNNING',deadline_at:1000000,run_started_at:0};
 const db={query:async()=>({rows:[]}),transaction:async callback=>callback()},logs=[];
 const worker=new QuantResearchFoundationWorker({service:{db,foundation:true},health:async()=>({ok:true}),profileV2Enabled:true,
  capacityPolicy:policy,clock:()=>0,leaseMs:30,terminalLog:line=>logs.push(JSON.parse(line))});
 worker.claim=async()=>({kind:'PROFILE',foundation});
 worker.scheduler.heartbeat=async()=>{};
 worker.reconcile=async()=>{};
 let reported;
 worker.profileRuntimeV2={run:async({onTerminalDiagnostic})=>{
  onTerminalDiagnostic({proof:'MEASURED_FINAL_SETTLED',reason:reported});
  return {status:'CANCELLED',proof:'MEASURED_FINAL_SETTLED'};
 }};
 for(const reason of [...QUANT_PROFILE_TERMINAL_LOG_REASONS,'RUNTIME_EXCEEDED','FOUNDATION_LEASE_LOST','complete','']){
  reported=reason;logs.length=0;
  assert.equal(await worker.tick(),true);
  assert.equal(logs.length,1);
  assert.equal(logs[0].proof,'MEASURED_FINAL_SETTLED');
  assert.equal(logs[0].reason,QUANT_PROFILE_TERMINAL_LOG_REASONS.includes(reason)?reason:'UNKNOWN',JSON.stringify(reason));
 }
});
