// The result lines of stage C1 of the Linux rehearsal: ends of a job. Pure code: no file, no process.
// Design: docs/design/small-research-run/linux-rehearsal.md. Nothing here is a permission.
//
// Each case gives figures, a judge that returns a code, and a place in one line. NONE means as wanted,
// MOMENT_MISSED and FREEZE_FAILED mean that the moment was not hit, every other code is another end. A value that
// was not reached is NA. The judged values of a case are all in its line.
import {JOB_FACTS_FIELDS} from '../job-facts.mjs';
import {CANDIDATES,FOUNDATION_STATES,JOB_STATES,LOCK_LABELS,OUTCOMES,PHASES,STOP_LIMIT_MS,STOP_REASONS,
 UNIT_RESULTS,code,equal,flag,whole,word} from './lines.mjs';

/** The fixed step names of stage C1, in their order. */
export const STEPS_C1=Object.freeze(['START','SOURCE','WORLD','LOST_BEFORE','IDLE_QUEUED','WAIT','EXISTING',
 'LOST_AFTER','SQL','CANCEL_BEFORE','CANCEL_INSIDE','CANCEL_BETWEEN','IDLE_PAUSED','STOP','KILLED','IDLE_RUNNING','END',
 'CLEANUP','DONE']);

/** The cases of the stage: the steps between WORLD and END. PASS needs every one of them as wanted. */
export const CASES_C1=Object.freeze(STEPS_C1.slice(STEPS_C1.indexOf('LOST_BEFORE'),STEPS_C1.indexOf('END')));

const MISSED_CODES=['MOMENT_MISSED','FREEZE_FAILED'];
/** The word of a case by the code of its judge. */
export const wordOf=result=>result==='NONE'?'OK':MISSED_CODES.includes(result)?'MISSED':'WRONG';
// The first rule that does not hold names the code.
const firstFault=rules=>rules.find(([holds])=>!holds)?.[1]??'NONE';

const ANSWER_WORDS=[...OUTCOMES,'CANCELLED','ALREADY_FINAL'];
const answer=value=>value===null||value===undefined?'NA':ANSWER_WORDS.includes(value)?value:code(value);
/** What a CANCEL said: the refusal code, else the outcome. */
export const answerWord=report=>report?answer(report.refusal??report.outcome):null;

const STOP_WORDS=['NONE',...STOP_REASONS];
/** The stop reason of a row: NONE when the row holds none, undefined without a row. */
export const stopWord=facts=>facts?facts.stop_reason??'NONE':undefined;

/** The facts of the job read under the names that the judges and lines use. Without a row every value is NA. */
export function figuresOf(facts){
 if(!facts)return {};
 return {job:facts.job_status,phase:facts.phase,found:facts.foundation_status,stop:stopWord(facts),
  jobAttempts:facts.job_attempts,attempts:facts.attempts,evaluations:facts.evaluations,steps:facts.steps,
  candidateSteps:facts.candidate_steps,chunks:facts.chunks,withoutStep:facts.chunks_without_step,
  unitRows:facts.chunks_with_unit,reason:facts.completion_reason,holdout:facts.holdout_evaluated,
  auditQueued:facts.audit_queued,auditPrepared:facts.audit_prepared,auditFinished:facts.audit_finished,
  auditCancelled:facts.audit_cancelled,jobMs:facts.updated_at-facts.created_at,used:facts.used_ms,
  min:facts.gap_min_ms,mid:facts.gap_mid_ms,max:facts.gap_max_ms,diag:facts.job_diagnostic,
  foundDiag:facts.foundation_diagnostic};
}

// SQL: the two texts of job-facts.mjs against direct reads of the same snapshot.

const NUMBER_FIELDS=Object.freeze(['job_attempts','evaluations','created_at','updated_at','deadline','attempts',
 'used_ms','candidate_count','selected_dimensions','covered_dimensions','steps','candidate_steps','chunks',
 'chunks_without_step','chunks_with_unit','audit_queued','audit_prepared','audit_finished','audit_cancelled',
 'first_step_at','gap_min_ms','gap_mid_ms','gap_max_ms']);

const number=value=>value===null||value===undefined?null:Number(value);
const label=value=>value===null||value===undefined?null:/^[A-Z][A-Z0-9_]{0,79}$/.test(value)?value:'OTHER';

/** The shortest, median and longest distance between steps, in their order of completion. */
function gapFigures(steps){
 const times=steps.map(row=>Number(row.completed_at)).sort((a,b)=>a-b);
 const gaps=times.slice(1).map((time,at)=>time-times[at]).sort((a,b)=>a-b);
 return {first_step_at:times.length?times[0]:null,gap_min_ms:gaps.length?gaps[0]:null,
  // percentile_disc(0.5) takes the first value at or above half of the values.
  gap_mid_ms:gaps.length?gaps[Math.ceil(gaps.length/2)-1]:null,gap_max_ms:gaps.length?gaps.at(-1):null};
}

/** The facts that JOB_FACTS_SQL must give, made from the rows of the single tables. job null gives null.
 * rows: {job,link,found,steps,chunks,audit} as SELECT * gives them.
 */
export function factsFromRows({job,link,found,steps=[],chunks=[],audit=[]}){
 if(!job)return null;
 const result=job.result??null;
 const binding=chunks.find(row=>row.step_id==='prepare:dataset')?.parameters??null;
 const done=new Set(steps.map(row=>row.step_id));
 const events=name=>audit.filter(row=>row.event==='quant.research.'+name).length;
 return {
  job_status:job.status,phase:job.phase,job_attempts:number(job.attempt),evaluations:number(job.evaluations_started),
  job_diagnostic:label(job.diagnostic),contract_hash:job.contract_hash,created_at:number(job.created_at),
  updated_at:number(job.updated_at),deadline:number(job.deadline),
  foundation_status:found?.status??null,attempts:number(found?.attempts),used_ms:number(found?.runtime_used_ms),
  stop_reason:found?.stop_reason??null,foundation_diagnostic:label(found?.diagnostic),linked:!!link,
  link_equal:!!link&&link.contract_hash===job.contract_hash,completion_reason:label(result?.completion_reason),
  candidate_count:number(result?.candidate_count),selected_dimensions:number(result?.selected_dimensions),
  covered_dimensions:number(result?.covered_dimensions),
  holdout_evaluated:result?.holdout_evaluated===undefined||result===null?null:String(result.holdout_evaluated)==='true',
  steps:steps.length,candidate_steps:steps.filter(row=>row.kind==='CANDIDATE').length,chunks:chunks.length,
  chunks_without_step:chunks.filter(row=>row.step_id!=='prepare:dataset'&&!done.has(row.step_id)).length,
  chunks_with_unit:chunks.filter(row=>(row.unit_name??null)!==null||(row.unit_token??null)!==null).length,
  dataset_sha256:binding?.dataset_sha256??null,raw_dataset_hash:binding?.references?.raw?.dataset_id??null,
  sidecar_sha256:binding?.references?.sidecar?.sha256??null,
  audit_queued:events('queued'),audit_prepared:events('prepared'),audit_finished:events('finished'),
  audit_cancelled:events('cancelled'),...gapFigures(steps)};
}

/** The fields in which two results of the job read differ. A missing row is compared as a whole. */
export function differentFields(facts,expected){
 if(facts===null||expected===null)return facts===expected?[]:['row'];
 return JOB_FACTS_FIELDS.filter(name=>!Object.is(facts[name],expected[name]));
}

/** Whether every number field of the facts is a number or null. */
export const numbersAreNumbers=facts=>!facts||
 NUMBER_FIELDS.every(name=>facts[name]===null||typeof facts[name]==='number');

/** Whether no fact repeats a run id, job id, owner id, Bot id or unit name of the rows. */
export function holdsNoId(facts,{job,found,chunks=[]}){
 const ids=[job?.run_id,job?.owner_id,job?.bot_id,found?.job_id,
  ...chunks.flatMap(row=>[row.unit_name,row.unit_token])].filter(value=>typeof value==='string'&&value);
 return !facts||!Object.values(facts).some(value=>ids.includes(value));
}

export const sqlValue=v=>[v.word??'NA','ZERO:'+equal(v.zero),'OPEN:'+equal(v.open),'DONE:'+equal(v.done),
 'CANCELLED:'+equal(v.cancelled),'COUNTS:'+equal(v.counts),'NUMBERS:'+flag(v.numbers),'MAXMS:'+whole(v.maxMs)]
 .join(',');
export const judgeSql=v=>firstFault([
 [[v.zero,v.open,v.done,v.cancelled].every(part=>part===true),'FACTS_DIFFER'],
 [v.counts===true,'COUNTS_DIFFER'],
 [v.numbers===true,'FACTS_DIFFER']]);

// WAIT: the job read every 5 s during a whole job.

export const waitValue=v=>[v.word??'NA','JOB:'+word(JOB_STATES,v.job),'PHASE:'+word(PHASES,v.phase),
 'FOUND:'+word(FOUNDATION_STATES,v.found),'ATT:'+whole(v.attempts),'EVAL:'+whole(v.evaluations),
 'STEPS:'+whole(v.steps),'READS:'+whole(v.reads),'LOCKWAITS:'+whole(v.lockWaits),'READMAX:'+whole(v.readMax),
 'JOBMS:'+whole(v.jobMs),'USED:'+whole(v.used),'REST:'+whole(v.jobMs-v.used),'MIN:'+whole(v.min),
 'MID:'+whole(v.mid),'MAX:'+whole(v.max),'UNITS:'+whole(v.units),'LEFT:'+whole(v.left)].join(',');

/** The end of a clean job (submitAndWait of the design): both rows final, 21 candidates, one attempt. */
const cleanEnd=v=>v.job==='NO_VALID_CANDIDATE'&&v.phase==='COMPLETE'&&v.found==='SUCCEEDED'&&v.jobAttempts===1&&
 v.attempts===1&&v.evaluations===CANDIDATES&&v.steps===CANDIDATES&&v.candidateSteps===CANDIDATES&&
 v.chunks===CANDIDATES+1&&v.withoutStep===0&&v.unitRows===0&&v.reason==='NO_VALID_TRAIN_VALIDATION_CANDIDATE'&&
 v.holdout===false&&v.auditQueued===1&&v.auditPrepared===1&&v.auditFinished===1&&v.auditCancelled===0;

export const judgeWait=v=>v.fault??firstFault([
 [cleanEnd(v),'ENDED_OTHERWISE'],
 [v.lockWaits===0,'ENDED_OTHERWISE'],
 [v.reads>=10,'READS_WRONG'],
 [v.jobMs-v.used<=15000,'ENDED_OTHERWISE'],...nothingLeft(v)]);

// CANCEL: one group per case, word/exit/answer/job/foundation/stop/attempts/steps/unit rows/leftovers/ms.

const cancelGroup=v=>!v?'NA':[v.word??'NA',whole(v.exit),answer(v.answer),word(JOB_STATES,v.job),
 word(FOUNDATION_STATES,v.found),word(STOP_WORDS,v.stop),whole(v.attempts),whole(v.steps),whole(v.unitRows),
 whole(v.left),whole(v.ms)].join('/');

export const cancelValue=record=>['BEFORE:'+cancelGroup(record.CANCEL_BEFORE),
 'INSIDE:'+cancelGroup(record.CANCEL_INSIDE),'BETWEEN:'+cancelGroup(record.CANCEL_BETWEEN)].join(',');
export const idleGroupsValue=record=>['QUEUED:'+cancelGroup(record.IDLE_QUEUED),
 'PAUSED:'+cancelGroup(record.IDLE_PAUSED),'RUNNING:'+cancelGroup(record.IDLE_RUNNING)].join(',');

// The end that every accepted CANCEL has: both rows final, the answer CANCELLED and no leftover.
const cancelled=v=>[
 [v.exit===0&&v.answer==='CANCELLED','CANCEL_WRONG'],
 [v.job==='CANCELLED'&&v.found==='CANCELLED'&&v.stop==='NONE','ENDED_OTHERWISE']];
const nothingLeft=v=>[[v.units===0,'UNITS_LEFT'],[v.left===0,'LEFTOVER_WRONG']];

/** CANCEL before the first block: a candidate that was already evaluated means that the moment was missed. */
export const judgeCancelBefore=v=>v.hit===false||v.evaluations>0?'MOMENT_MISSED':firstFault([...cancelled(v),
 [v.attempts===1&&v.evaluations===0&&v.steps===0&&v.unitRows===0&&v.auditCancelled===1&&v.auditFinished===0,
  'ENDED_OTHERWISE'],...nothingLeft(v)]);
/** CANCEL inside a block: the one chunk row keeps its unit name. The freeze has proven the moment, and only the
 * checkpoint commit clears the name (quant-research-foundation.js:323), so a row without it is another end.
 */
export const judgeCancelInside=v=>firstFault([...cancelled(v),
 [v.unitRows===1&&v.steps>=1&&v.auditCancelled===1&&v.ms<=30000,'ENDED_OTHERWISE'],...nothingLeft(v)]);
/** CANCEL between blocks: a row with a unit means that the cancel fell inside a block. */
export const judgeCancelBetween=v=>v.unitRows>=1?'MOMENT_MISSED':firstFault([...cancelled(v),
 [v.unitRows===0&&v.steps>=1&&v.auditCancelled===1,'ENDED_OTHERWISE'],...nothingLeft(v)]);

export const judgeIdleQueued=v=>firstFault([
 [v.queued===true,'ENDED_OTHERWISE'],...cancelled(v),
 [v.attempts===0&&v.steps===0&&v.unitRows===0&&v.chunks===0&&v.auditCancelled===1,'ENDED_OTHERWISE'],
 ...nothingLeft(v)]);
export const judgeIdlePaused=v=>firstFault([
 [v.paused===true,'PAUSE_NOT_SEEN'],
 [v.workerState==='inactive'&&v.workerResult==='success','STOP_FAILED'],...cancelled(v),
 [v.unitRows===0||v.unitRows===1,'ENDED_OTHERWISE'],...nothingLeft(v)]);
/** CANCEL without a worker on a row of a dead worker: not final, so it is not as a clean CANCEL. */
export const judgeIdleRunning=v=>firstFault([
 [v.exit===3&&v.answer==='SMALL_RUN_CANCEL_NOT_FINAL','CANCEL_WRONG'],
 [v.job==='CANCELLED'&&v.found==='STOPPING'&&v.stop==='CANCELLED'&&v.attempts===1&&v.unitRows===1,
  'ENDED_OTHERWISE'],
 [v.ms>=119000,'ENDED_OTHERWISE'],
 [v.units===0,'UNITS_LEFT'],[v.left===2,'LEFTOVER_WRONG']]);

// STOP of the worker inside a block.

export const stopCaseValue=v=>[v.word??'NA','JOB:'+word(JOB_STATES,v.job),'PHASE:'+word(PHASES,v.phase),
 'FOUND:'+word(FOUNDATION_STATES,v.found),'DIAG:'+code(v.diag),'ATT:'+whole(v.attempts),'STEPS:'+whole(v.steps),
 'UNITROWS:'+whole(v.unitRows),'UNITS:'+whole(v.units),'LEFT:'+whole(v.left),
 'RESULT:'+word(UNIT_RESULTS,v.result),'MS:'+whole(v.ms)].join(',');
export const judgeStopCase=v=>v.unitRows===0?'MOMENT_MISSED':firstFault([
 [v.state==='inactive'&&v.result==='success'&&v.ms<=STOP_LIMIT_MS,'STOP_FAILED'],
 [v.job==='FAILED'&&v.phase==='CANDIDATE'&&v.diag==='RESEARCH_INTERRUPTED'&&v.found==='CANCELLED'&&
  v.foundDiag==='RESEARCH_INTERRUPTED'&&v.stop==='NONE'&&v.attempts===1&&v.unitRows===1&&v.auditFinished===0,
  'ENDED_OTHERWISE'],
 ...nothingLeft(v)]);

// KILLED: the worker is killed inside a block and a second worker is started.

export const killedValue=v=>[v.word??'NA','RESULT:'+word(UNIT_RESULTS,v.result),'JOB:'+word(JOB_STATES,v.job),
 'FOUND:'+word(FOUNDATION_STATES,v.found),'ATT:'+whole(v.attempts),'UNITROWS:'+whole(v.unitRows),
 'LOCKS:'+whole(v.locks),'TEMPS:'+whole(v.temps),'RECORDS:'+whole(v.records),'READY:'+whole(v.ready),
 'PENDDIRS:'+whole(v.pendDirs),'PENDFILES:'+whole(v.pendFiles),'UNITMS:'+whole(v.unitMs),
 'LOCK2:'+word(LOCK_LABELS,v.lock2),
 'LATER:'+word(JOB_STATES,v.laterJob)+'/'+word(FOUNDATION_STATES,v.laterFound)+'/'+word(STOP_WORDS,v.laterStop),
 'AFTERMS:'+whole(v.afterMs),'HELDMS:'+whole(v.heldMs)].join(',');
export const judgeKilled=v=>!(v.unitRows===1&&v.ready===1)?'MOMENT_MISSED':firstFault([
 [v.result==='signal'&&v.job==='RUNNING'&&v.found==='RUNNING'&&v.attempts===1,'ENDED_OTHERWISE'],
 [v.locks===0&&v.temps===0&&v.records===0&&v.pendDirs===0&&v.pendFiles===1&&v.other===0,'LEFTOVER_WRONG'],
 [v.unitMs<=35000,'UNITS_LEFT'],
 [v.lock2==='NOT_NEEDED'||v.lock2==='ADOPTED','WORKER_LOCK_WRONG'],
 [v.laterStop==='LEASE_EXPIRED'&&v.afterMs<=40000,'LEASE_NOT_SEEN'],
 [v.laterFound==='STOPPING'&&v.laterJob==='RUNNING'&&v.heldMs>=10000,'ENDED_OTHERWISE'],
 [v.sameLeft===true,'LEFTOVER_WRONG']]);

// SUBMIT_LOST before and after the commit.

const lostBeforeValue=v=>!v?'BEFORE:NA':['BEFORE:'+(v.word??'NA'),'LINES:'+whole(v.lines),'ROWS:'+whole(v.rows),
 'CANCEL:'+whole(v.cancelExit)+'/'+code(v.refusal),'WAITS:'+whole(v.waits),
 'COUNTS:'+equal(v.countsEqual),'UNITS:'+whole(v.units),'LEFT:'+whole(v.left)].join(',');
const lostAfterValue=v=>!v?'AFTER:NA':['AFTER:'+(v.word??'NA'),'LINES:'+whole(v.lines),'ROWS:'+whole(v.rows),
 'JOB:'+word(JOB_STATES,v.job),'FOUND:'+word(FOUNDATION_STATES,v.found),'ATT:'+whole(v.attempts),
 'EVAL:'+whole(v.evaluations),'STEPS:'+whole(v.steps),'MS:'+whole(v.ms),'UNITS:'+whole(v.units),
 'LEFT:'+whole(v.left)].join(',');
export const lostValue=record=>lostBeforeValue(record.LOST_BEFORE)+','+lostAfterValue(record.LOST_AFTER);

export const judgeLostBefore=v=>firstFault([
 [v.lines===0&&v.rows===0,'ENDED_OTHERWISE'],
 [v.cancelExit===2&&v.refusal==='SMALL_RUN_JOB_NOT_FOUND'&&v.waits>=1,'CANCEL_WRONG'],
 [v.countsEqual===true,'COUNTS_DIFFER'],...nothingLeft(v)]);
export const judgeLostAfter=v=>v.fault??firstFault([
 [v.lines===0&&v.rows===1,'ENDED_OTHERWISE'],
 [v.job==='NO_VALID_CANDIDATE'&&v.found==='SUCCEEDED'&&v.attempts===1&&v.evaluations===CANDIDATES&&
  v.steps===CANDIDATES,'ENDED_OTHERWISE'],...nothingLeft(v)]);

// EXISTING: SUBMIT with a used key.

export const existingValue=v=>[v.word??'NA','EXIT:'+whole(v.exit),'OUTCOME:'+word(OUTCOMES,v.outcome),
 'RUN:'+equal(v.run),'FACTS:'+equal(v.facts),'COUNTS:'+equal(v.counts),'MS:'+whole(v.ms),'UNITS:'+whole(v.units),
 'LEFT:'+whole(v.left)].join(',');
export const judgeExisting=v=>firstFault([
 [v.exit===0&&v.outcome==='EXISTING'&&v.run===true,'ENDED_OTHERWISE'],
 [v.facts===true,'FACTS_DIFFER'],
 [v.counts===true,'COUNTS_DIFFER'],...nothingLeft(v)]);

/** The line key that holds a case. */
export function lineKeyOf(name){
 if(name.startsWith('CANCEL_'))return 'RH_C1_CANCEL';
 if(name.startsWith('IDLE_'))return 'RH_C1_IDLE';
 if(name.startsWith('LOST_'))return 'RH_C1_LOST';
 return 'RH_C1_'+name;
}

/** The lines of all cases that have figures. A line without any figures is left out, so it is written as NA. */
export function c1Lines(record){
 const made={SQL:v=>sqlValue(v.SQL),WAIT:v=>waitValue(v.WAIT),CANCEL:cancelValue,IDLE:idleGroupsValue,
  STOP:v=>stopCaseValue(v.STOP),KILLED:v=>killedValue(v.KILLED),LOST:lostValue,
  EXISTING:v=>existingValue(v.EXISTING)};
 const lines={};
 for(const name of CASES_C1){
  if(!record[name])continue;
  const key=lineKeyOf(name);
  lines[key]=made[key.slice('RH_C1_'.length)](record);
 }
 return lines;
}

/** Every code that a judge of this stage can give. */
export const JUDGE_CODES=Object.freeze(['NONE','MOMENT_MISSED','FREEZE_FAILED','ENDED_OTHERWISE','READS_WRONG',
 'FACTS_DIFFER','COUNTS_DIFFER','LEFTOVER_WRONG','CANCEL_WRONG','PAUSE_NOT_SEEN','LEASE_NOT_SEEN','UNITS_LEFT',
 'STOP_FAILED','WORKER_LOCK_WRONG','WORKER_DIED','JOB_TIMEOUT']);
