// The result lines of stage C2 of the Linux rehearsal: disturbances. Pure code: no file, no process.
// Design: docs/design/small-research-run/linux-rehearsal.md. Nothing here is a permission.
//
// Each case has one builder and one judge, both of the same object of seen values v. A value that was not reached
// is NA. Every value that a judge reads stands in the line of its case, so the line tells why a case is not OK.
// A judge answers NONE or one code of CODES. Release lines are named where a wanted value follows from one.
import {BLOCKS_PER_CANDIDATE,CANDIDATES,CASE_WORDS,FOUNDATION_STATES,JOB_STATES,KEYS,LOCK_LABELS,PHASES,STOP_REASONS,
 UNIT_STATES,code,equal,jobFinal,whole,word} from './lines.mjs';

/** The fixed step names of stage C2, in their order. */
export const STEPS_C2=Object.freeze(['START','SOURCE','WORLD','DISK','LATE','UNPROVEN','KEPT','PAUSE','PAUSE_LATE',
 'COLD','END','CLEANUP','DONE']);
/** The cases that must all be OK for a passed stage. */
export const CASES_C2=Object.freeze(['DISK','LATE','UNPROVEN','KEPT','PAUSE','PAUSE_LATE','COLD']);
/** The outcomes of CANCEL (submit-source.mjs, cancelSmallRun). */
export const CANCEL_OUTCOMES=Object.freeze(['CANCELLED','ALREADY_FINAL','REFUSED','UNKNOWN']);
export const COLD_ENDS=Object.freeze(['FIRST','FAILED','PAUSED']);
export const START_WORDS=Object.freeze(['OK','READY','BLOCK']);
/** The row must stay as it is at least this long while the health page is bad. */
export const HELD_MS=15000;

const BLOCKS=CANDIDATES*BLOCKS_PER_CANDIDATE;
const said=v=>word(CASE_WORDS,v.word);
const rows=(job,found)=>word(JOB_STATES,job)+'/'+word(FOUNDATION_STATES,found);
const CAPS=Object.fromEntries(KEYS.C2);

/** The line of one case. why: the reason of a WRONG line, added as WHY. A value above its cap would be written as
 * INVALID, so the reason is left out when it does not fit beside the longest values.
 */
export function caseLine(key,text,why){
 const line=why?text+',WHY:'+code(why):text;
 return line.length<=CAPS[key]?line:text;
}

/** The short word of the cause of a storage refusal (io-controls.js:64-74): all of them have the same code. */
export const DISK_CAUSES=Object.freeze({storage_device_mismatch:'DEVICE',filesystem_stat:'STAT',
 filesystem_resolve:'RESOLVE',storage_identity_invalid:'IDENTITY'});
const causeWord=cause=>cause===null?'NA':Object.hasOwn(DISK_CAUSES,cause)?DISK_CAUSES[cause]:'OTHER';

/** The three refusals of the start test. tryCode is the code of the last try (start-test-source.mjs, startFault). */
export const REFUSALS=Object.freeze({
 // io-controls.js:72, before any process: process-supervisor.js:88
 DISK:Object.freeze({exit:2,refusal:'SMALL_RUN_START_STORAGE',tries:1,tryCode:'QUANT_IO_STORAGE_DEVICE_MISMATCH',
  cause:'storage_device_mismatch',seen:0,ready:0,pendFiles:0}),
 // The first try may miss the gate, the second one refuses (start-test-source.mjs, startTry).
 LATE:Object.freeze({exit:2,refusal:'SMALL_RUN_START_GATE',tries:2,tryCode:'QUANT_IO_GATE_FAILED',
  seen:2,ready:0,pendFiles:0}),
 // process-supervisor.js:192 rejects before the pending file and the record are removed.
 UNPROVEN:Object.freeze({exit:3,refusal:'SMALL_RUN_START_STOP_UNPROVEN',tries:1,
  tryCode:'QUANT_PROCESS_STOP_UNCONFIRMED',seen:1,ready:1,pendFiles:1})
});

export const refusalValue=v=>said(v)+',EXIT:'+whole(v.exit)+',CODE:'+code(v.refusal)+
 ',TRIES:'+whole(v.tries)+'/'+code(v.tryCode)+',SEEN:'+whole(v.seen)+',UNITS:'+whole(v.units)+
 ',READY:'+whole(v.ready)+',PENDFILES:'+whole(v.pendFiles)+',OTHER:'+whole(v.other)+
 ',COUNTS:'+equal(v.countsEqual)+(v.cause===undefined?'':',CAUSE:'+causeWord(v.cause));

/** wanted: one entry of REFUSALS. fault names an output without the form of the start test. */
export function judgeRefusal(v,wanted){
 if(v.fault)return v.fault;
 if(v.refusal!==wanted.refusal)return v.refusal??'ENDED_OTHERWISE';
 if(v.exit!==wanted.exit)return 'EXIT_MISMATCH';
 if(v.tries!==wanted.tries||v.tryCode!==wanted.tryCode||v.seen!==wanted.seen)return 'ENDED_OTHERWISE';
 if(wanted.cause&&v.cause!==wanted.cause)return 'ENDED_OTHERWISE';
 if(v.units!==0)return 'UNITS_LEFT';
 if(v.ready!==wanted.ready||v.pendFiles!==wanted.pendFiles||v.other!==0)return 'LEFTOVER_WRONG';
 return v.countsEqual===true?'NONE':'COUNTS_DIFFER';
}

export const keptCaseValue=v=>said(v)+',LOCK:'+word(LOCK_LABELS,v.lock)+
 ',START:'+whole(v.exit)+'/'+word(START_WORDS,v.start)+',HASH:'+equal(v.hashEqual)+',TRIES:'+whole(v.tries)+
 ',JOB:'+word(JOB_STATES,v.job)+',FOUND:'+word(FOUNDATION_STATES,v.found)+',ATT:'+whole(v.attempts)+
 ',STEPS:'+whole(v.steps)+',DIRS:'+whole(v.dirs)+',ATR:'+whole(v.atr)+',OTHER:'+whole(v.other)+
 ',KEPT:'+equal(v.kept)+',LEFT:'+whole(v.left)+',MS:'+whole(v.ms);

/** v.verdict is that of judgeStart for the start test with the kept leftovers. */
export function judgeKeptCase(v){
 if(v.lock!=='NOT_NEEDED')return 'WORKER_LOCK_WRONG';
 if(v.verdict!=='NONE')return v.verdict??'BAD_OUTPUT';
 if(v.hashEqual!==true)return 'HASH_DIFFERS';
 if(v.tries!==3)return 'BAD_OUTPUT';
 if(v.job!=='NO_VALID_CANDIDATE'||v.found!=='SUCCEEDED'||v.attempts!==1)return 'JOB_NOT_PASSED';
 if(v.steps!==CANDIDATES)return 'ROWS_WRONG';
 if(v.dirs!==1||v.atr!==1||v.other!==0)return 'STORE_WRONG';
 if(v.kept!==true)return 'STORE_CHANGED';
 return v.left===0?'NONE':'LEFTOVER_WRONG';
}

export const pauseValue=v=>said(v)+',JOB:'+word(JOB_STATES,v.job)+',PHASE:'+word(PHASES,v.phase)+
 ',FOUND:'+word(FOUNDATION_STATES,v.found)+',ATT:'+whole(v.jobAttempts)+'/'+whole(v.attempts)+
 ',EVAL:'+whole(v.evaluations)+',STEPS:'+whole(v.steps)+',CHUNKS:'+whole(v.chunks)+
 ',ROWBLOCKS:'+whole(v.rowBlocks)+',WATCHED:'+whole(v.watched)+',UMAX:'+whole(v.unitMax)+
 ',UNITROWS:'+whole(v.unitRows)+
 ',AUDIT:'+whole(v.auditQueued)+'/'+whole(v.auditPrepared)+'/'+whole(v.auditFinished)+',BAD:'+whole(v.bad)+
 ',PAUSEMS:'+whole(v.pauseMs)+',JOBMS:'+whole(v.jobMs)+',USED:'+whole(v.used)+',REST:'+whole(v.rest)+
 ',UNITS:'+whole(v.units)+',LEFT:'+whole(v.left);

/** The rows are those of a clean run; only the attempts show the pause. An interrupted block is one more unit, so
 * the watch may see one block more than the rows hold. The times are measurements without a bar.
 */
export function judgePause(v){
 if(v.unitMax>1)return 'UNITS_TWO';
 if(v.job!=='NO_VALID_CANDIDATE'||v.phase!=='COMPLETE'||v.found!=='SUCCEEDED')return 'JOB_NOT_PASSED';
 // quant-foundation-scheduler.js:197 and quant-research-foundation.js:190: the second claim counts 2 in both rows.
 if(v.jobAttempts!==2||v.attempts!==2||v.bad!==1)return 'ENDED_OTHERWISE';
 if(!(v.evaluations===CANDIDATES&&v.steps===CANDIDATES&&v.chunks===CANDIDATES+1&&v.rowBlocks===BLOCKS&&
  v.unitRows===0&&v.auditQueued===1&&v.auditPrepared===1&&v.auditFinished===1&&!(v.watched>BLOCKS+1)))
  return 'ROWS_WRONG';
 if(v.units!==0)return 'UNITS_LEFT';
 if(v.left!==0)return 'LEFTOVER_WRONG';
 const measured=[v.pauseMs,v.jobMs,v.used,v.rest].every(Number.isFinite);
 return measured&&v.watched>0&&v.unitMax===1?'NONE':'MEASUREMENT_MISSING';
}

/** STOP is the stop reason of the row after CANCEL: a PAUSED row is cancelled without one (quant-research.js:201). */
export const pauseLateValue=v=>said(v)+',SEEN:'+word(FOUNDATION_STATES,v.seen)+',HELDMS:'+whole(v.heldMs)+
 ',JOB:'+word(JOB_STATES,v.job)+',ATT:'+whole(v.attempts)+',ASKED:'+whole(v.asked)+
 ',CANCEL:'+whole(v.cancelExit)+'/'+word(CANCEL_OUTCOMES,v.cancelOutcome)+
 ',AFTER:'+rows(v.afterJob,v.afterFound)+',STOP:'+(v.stop===null?'NONE':word(STOP_REASONS,v.stop))+
 ',UNITROWS:'+whole(v.unitRows)+',UNITS:'+whole(v.units)+',LEFT:'+whole(v.left)+',MS:'+whole(v.ms);

export function judgePauseLate(v){
 if(v.seen!=='PAUSED')return 'PAUSE_NOT_SEEN';
 if(!(v.heldMs>=HELD_MS))return 'ROWS_CHANGED';
 if(v.job!=='RUNNING'||v.attempts!==1)return 'ENDED_OTHERWISE';
 if(!(v.asked>0))return 'MEASUREMENT_MISSING';
 if(v.cancelExit!==0||v.cancelOutcome!=='CANCELLED'||v.afterJob!=='CANCELLED'||v.afterFound!=='CANCELLED'||
  v.stop!==null)return 'CANCEL_WRONG';
 // A pause inside a block leaves the unit name in its chunk row. It is no proof of a living unit.
 if(!(v.unitRows<=1))return 'ROWS_WRONG';
 if(v.units!==0)return 'UNITS_LEFT';
 return v.left===0?'NONE':'LEFTOVER_WRONG';
}

// A paused job has no diagnostic: its word is the stop reason of the pause, which CODES does not hold.
const coldCode=value=>STOP_REASONS.includes(value)?value:code(value);

export const coldCaseValue=v=>said(v)+',END:'+word(COLD_ENDS,v.end)+',CODE:'+coldCode(v.code)+
 ',PREPMS:'+whole(v.prepMs)+',FIRST:'+whole(v.firstMs)+',SECOND:'+whole(v.secondMs)+
 ',AFTER:'+rows(v.afterJob,v.afterFound)+',UNITS:'+whole(v.units)+',LEFT:'+whole(v.left);

/** A measurement without a time bar: all three ends pass when both rows are final and nothing is left. A job
 * whose first block ran or paused is then cancelled, so another job status means that it ended by itself.
 */
export function judgeColdCase(v){
 if(!COLD_ENDS.includes(v.end)||!jobFinal({job_status:v.afterJob,foundation_status:v.afterFound}))
  return 'ENDED_OTHERWISE';
 if(v.end!=='FAILED'&&v.afterJob!=='CANCELLED')return 'ENDED_OTHERWISE';
 if(v.units!==0)return 'UNITS_LEFT';
 return v.left===0?'NONE':'LEFTOVER_WRONG';
}

export const endValue=v=>'UNITS:'+whole(v.units)+',WORKER:'+word(UNIT_STATES,v.worker)+',LEFT:'+whole(v.left)+
 ',DATABASES:'+whole(v.databases)+',SOURCE:'+equal(v.source);

/** The end check after all worlds are closed. left is that of the last world. */
export function judgeEnd(v){
 if(v.units!==0)return 'UNITS_LEFT';
 if(v.worker!=='inactive')return 'WORKER_STILL_ACTIVE';
 if(v.left!==0)return 'LEFTOVER_WRONG';
 if(v.databases!==0)return 'CLEANUP_FAILED';
 return v.source===true?'NONE':'SOURCE_DIRTY';
}
