// The only place that turns soak data into public text.
//
// Every value is built from closed word lists and numbers. A word that is not in its list becomes `other`, an
// empty value becomes `none`. The one exception is LS_FAULT, which holds an error text after every character
// outside a small set has been replaced.

import {delaysOf,percentile,SWEEP_OFFSETS,upperBoundZero} from './classify.mjs';

/** One line per cell of set sweep or csweep: LS_C01 for the first offset and so on. */
const CELL_KEYS=SWEEP_OFFSETS.map((_,index)=>'LS_C'+String(index+1).padStart(2,'0'));

const SWEEP_LINES=Object.freeze([['LS_ENV',200],['LS_SETUP',300],['LS_STAGE',80],['LS_COUNT',160],['LS_LEAK',240],
  ['LS_RATE',160],['LS_CASES',240],['LS_PROOF',300],['LS_STOPMS',160],...CELL_KEYS.map(key=>[key,260]),
  ['LS_FIRST',700],['LS_VERDICT',160],['LS_FAULT',900]]);

export const SETS=Object.freeze({
  smoke:Object.freeze([['LS_ENV',200],['LS_SETUP',300],['LS_STAGE',80],['LS_J1',420],['LS_J2',420],
    ['LS_RESTART',120],['LS_STORE',200],['LS_SMOKE',60],['LS_FAULT',900]]),
  plain:Object.freeze([['LS_ENV',200],['LS_SETUP',300],['LS_STAGE',80],['LS_COUNT',160],['LS_LEAK',240],
    ['LS_RATE',160],['LS_CASES',240],['LS_PROOF',300],['LS_OFFSET',160],['LS_REG',300],['LS_STOPMS',160],
    ['LS_FIRST',700],['LS_VERDICT',160],['LS_FAULT',900]]),
  control:Object.freeze([['LS_ENV',200],['LS_SETUP',300],['LS_STAGE',80],['LS_CA',420],['LS_CB',420],
    ['LS_CONTROL',60],['LS_FAULT',900]]),
  sweep:SWEEP_LINES,
  // The lines of sweep and two more, directly after the case counters.
  csweep:Object.freeze(SWEEP_LINES.flatMap(line=>
    line[0]==='LS_CASES'?[line,['LS_CRASH',260],['LS_LEFT',260]]:[line])),
});

/** Set-up parts in the order in which the driver runs them. */
export const PARTS=Object.freeze(['guard','release','sysctl','delegate','device','dirs','health','files','database',
  'schema','guards','storage','seed','raw','policy','authorize','dryrun','unit','warm','probe']);

/** Steps of a cycle. */
export const STEPS=Object.freeze(['enqueue','start','claim','signal','answer','end','settle','idle','stop','exit',
  'result','line','terminal','restart','watch','collect','bench','cleanup','newworld','proof']);

// The words below are copied from the product sources of the tested release.
const STATUS=['QUEUED','RUNNING','PAUSED','STOPPING','CANCELLED','SUCCEEDED'];
const PROOFS=['MEASURED_FINAL_SETTLED','UNKNOWN_FINAL_CHARGED','NO_START_PROVEN','UNCONFIRMED'];
const IO_REASONS=['COMPLETE','STOP_REQUESTED','ALREADY_STOPPING','STOP_UNCONFIRMED','UNKNOWN','WRITEBACK_PENDING',
  'COMMIT_BARRIER_FAILED','COMMIT_BARRIER_TIMEOUT','MEMORY_STAT_INVALID','FREEZE_UNVERIFIED','NOT_FROZEN',
  'CGROUP_EMPTY','QUANT_IO_TELEMETRY_UNAVAILABLE','POST_EXIT_UNKNOWN','POST_EXIT_TAIL_OBSERVED'];
const REASONS=[...IO_REASONS,'PROFILE_STOP_REQUESTED','PROFILE_COMPUTE_DEADLINE','QUANT_PROFILE_POLICY_MISMATCH',
  'QUANT_IO_LAUNCH_CONFIGURATION_REQUIRED','PROFILE_DEADLINE_NEAR','PROFILE_V2_DISABLED','QUANT_IO_LAUNCH_UNCERTAIN',
  'PROFILE_ENROLLMENT_DENIED','PROFILE_ENROLLMENT_TICKET_INVALID'];
export const WORDS=Object.freeze({
  status:STATUS,
  diagnostic:['AUTHORIZATION_REVOKED','DEADLINE_EXCEEDED','PROFILE_ATTEMPT_EXHAUSTED','CAPACITY_POLICY_MISMATCH',
    'INTEGRITY_FAILED','RESEARCH_INTERRUPTED','DATASET_CANCELLED','QUANT_IO_LEASE_LOST','FOUNDATION_LEASE_LOST',
    'QUANT_IO_ACCOUNTING_UNAVAILABLE',...REASONS],
  proof:PROOFS,
  reason:REASONS,
  runError:[...REASONS.filter(code=>code!=='COMPLETE'&&code!=='UNKNOWN'),'QUANT_IO_LEASE_LOST',
    'FOUNDATION_LEASE_LOST','OTHER'],
  terminalReason:IO_REASONS,
  stage:['NO_HANDLE','PRECHECK','PRE_FREEZE','FREEZE','BARRIER','DRAIN','QUIESCENCE','SNAPSHOT','COMMIT','STOP',
    'CLEANUP','POST_EXIT','SETTLE','FALLBACK','DONE'],
  startAbort:['STOP_PROVEN_NO_SPAWN','CAS_SKIPPED','CAS_FAILED'],
  cleanup:['DONE','NOT_RUN','FAILED'],
  cleanupCause:['NONE','NO_IDENTITY','LSTAT_FAILED','SCRATCH_MISMATCH','UNLINK_FAILED','RELEASE_LOCKED','RELEASE_FAILED'],
  lockBreak:['NOT_RUN','NOT_NEEDED','ADOPTED','NOT_ELIGIBLE_FORM','NOT_ELIGIBLE_OWNER','OWNER_ALIVE','OWNER_UNKNOWN',
    'TOKEN_CHANGED','FAILED'],
  launch:['INTENT_RECORDED','STARTING','SPAWNED','RELEASED','STOP_PROVEN'],
  operation:['RESERVED','ACTIVE','STOP_REQUIRED','SETTLED','CRASHED','CRASHED_UNCONFIRMED'],
  childCode:['QUANT_IO_TELEMETRY_UNAVAILABLE','QUANT_IO_READINESS_CONFIGURATION_REQUIRED',
    'QUANT_IO_STORAGE_DEVICE_MISMATCH','QUANT_PROFILE_PAYLOAD_INVALID','FOUNDATION_OUTPUT_TOO_LARGE',
    'QUANT_PROFILE_WORKER_FAILED','PROFILE_OPEN_BAR','PROFILE_RAW_UNSUPPORTED','DATASET_CANCELLED',
    'INVALID_RESEARCH_SIDECAR','RESEARCH_SIDECAR_HASH_MISMATCH','UNKNOWN'],
  signal:['SIGABRT','SIGALRM','SIGBUS','SIGFPE','SIGHUP','SIGILL','SIGINT','SIGKILL','SIGPIPE','SIGQUIT','SIGSEGV',
    'SIGTERM','SIGTRAP','SIGUSR1','SIGUSR2','SIGXCPU','SIGXFSZ'],
  unit:['clean','unclean','active','failed','unknown'],
  unitResult:['success','exit-code','signal','core-dump','timeout','resources','start-limit-hit','oom-kill','watchdog',
    'protocol'],
  leak:['readrec','readfile','lock','unit','openlaunch','openop','openjob','store_CRASHNAME','store_TMP',
    'store_PENDING_OTHER','store_ORPHAN_FOLDER','store_UNKNOWN','dsearly'],
  label:['F1','F2S','F2N','F1F2','F3','F4','F5','LOCK',
    'UNLINK_NONE','UNLINK_NO_IDENTITY','UNLINK_LSTAT_FAILED','UNLINK_SCRATCH_MISMATCH','UNLINK_UNLINK_FAILED',
    'UNLINK_RELEASE_LOCKED','UNLINK_RELEASE_FAILED','UNLINK_UNKNOWN','NO_START','CRASH','NO_LINE','NO_DIAG','OTHER',
    'STORE_OTHER_CRASHNAME','STORE_OTHER_TMP','STORE_OTHER_PENDING_OTHER','STORE_OTHER_ORPHAN_FOLDER',
    'STORE_OTHER_UNKNOWN','DATASET_EARLY'],
  verdict:['PASS','PASS_WITH_EARLY_STOP','PASS_LOW_MARGIN','SMALL_N','LEAK','BROKEN','DEVIATION','LATE','EARLY_STOP',
    'CONTROL_OK','CONTROL_BLIND','NOT_DONE','MEASURED'],
  stepWord:[...PARTS,...STEPS],
});

/** The case counters of LS_CASES. A label counts under the first name it starts with. */
export const CASE_GROUPS=Object.freeze(['F1F2','F1','F2S','F2N','F3','F4','F5','LOCK','UNLINK','NO_START','CRASH',
  'NO_LINE','NO_DIAG','OTHER','STORE_OTHER','DATASET_EARLY']);
export const caseGroup=label=>CASE_GROUPS.find(name=>label===name||label.startsWith(name+'_'))??'OTHER';

const num=value=>Number.isFinite(value)?String(Math.round(value)):'none';
const word=(value,list)=>value===null||value===undefined||value===''?'none':list.includes(value)?value:'other';
const yn=value=>value===true?'yes':value===false?'no':'none';
const pct=value=>value===null?'none':(value*100).toFixed(2)+'pct';
const list=(values,words)=>values?.length?values.map(value=>word(value,words)).join('.'):'none';
const count=(object,name)=>num(object?.[name]??0);

/** Joins tokens with commas and drops the tokens that no longer fit. */
function fit(tokens,cap){
  let text='';
  for(const token of tokens){
    const next=text?text+','+token:token;
    if(next.length>cap)break;
    text=next;
  }
  return text||'none';
}

export function cleanFault(text,cap=900){
  return String(text).replace(/[^A-Za-z0-9_.,:/-]/g,'_').replace(/_+/g,'_').slice(0,cap)||'none';
}

// A PostgreSQL error is printed with the name `error`.
const ERROR_LINE=/^(?:Uncaught )?(?:[A-Za-z]*Error|error)(?: \[[A-Z0-9_]+\])?(?::|$)/;
const ERROR_FIELD=/^(?:code|phase|cause|filesystem_marker|syscall|constraint|detail): /;

/**
 * The lines at the end of a log that say why a process ended: the last error line, its fields and the place it
 * came from. A log without an error gives its last three lines.
 */
export function tellingLines(text){
  const lines=String(text).split('\n').map(line=>line.trim()).filter(Boolean);
  const at=lines.findLastIndex(line=>ERROR_LINE.test(line));
  if(at<0)return lines.slice(-3);
  const rest=lines.slice(at+1),place=rest.find(line=>line.startsWith('at '));
  return [lines[at],...rest.filter(line=>ERROR_FIELD.test(line)).slice(0,5),...(place?[place]:[])]
    .map(line=>line.replace(/[\s,{]+$/,''));
}

function faultText(fault){
  if(!fault)return 'none';
  const log=(fault.log??[]).slice(0,7).map(line=>String(line).slice(0,150));
  return cleanFault([`step_${fault.step??'none'}`,fault.name??'none',fault.code??'none',
    String(fault.message??'').slice(0,300),...(log.length?['log',...log]:[])].join(','));
}

const envTokens=env=>[`systemd_${num(env.systemd)}`,`kernel_${num(env.kernel)}`,`node_${num(env.node)}`,
  `cpus_${num(env.cpus)}`,`memgb_${num(env.memoryGb)}`,`ext4_${yn(env.ext4)}`,`dirtyexpire_${num(env.expire)}`,
  `writeback_${num(env.writeback)}`,`io_${yn(env.io)}`,'standin:srchash,health,sysctl'];

const setupTokens=setup=>PARTS.map(part=>`${part}_${word(setup?.[part]??'todo',['ok','fail','todo'])}`);

/** One stop of the worker: what was wanted and what was seen. */
export function recordTokens(record,{tries}={}){
  if(!record)return ['not_run'];
  const terminal=record.terminal??{},stop=terminal.stop??{};
  return [
    `job_${word(record.jobStatus,WORDS.status)}`,
    `diag_${word(record.diagnostic,WORDS.diagnostic)}`,
    `spawn_${yn(record.spawned)}`,
    `off_${num(record.late===true?null:record.offsetMs)}`,
    `leak_${list(record.leakItems,WORDS.leak)}`,
    `case_${word(record.label,WORDS.label)}`,
    `rr_${num(record.readinessRecords)}`,
    `launch_${list(record.launches,WORDS.launch)}`,
    `unit_${word(record.unit,WORDS.unit)}`,
    `broken_${word(record.broken,WORDS.stepWord)}`,
    `dev_${word(record.deviation,WORDS.stepWord)}`,
    `proof_${word(terminal.proof,WORDS.proof)}`,
    `stage_${word(terminal.terminalStage,WORDS.stage)}`,
    `atsig_${word(record.launchAtSignal,WORDS.launch)}`,
    `late_${yn(record.late)}`,
    `answer_${word(record.answer,WORDS.status)}`,
    `att_${num(record.attempts)}`,
    `res_${record.hasResult===true?'set':'none'}`,
    `reg_${num(record.regMs)}`,
    `stopms_${num(stop.stopMs)}`,
    ...(tries===undefined?[]:[`tries_${num(tries)}`]),
    `reason_${word(terminal.reason,WORDS.reason)}`,
    `clean_${word(stop.cleanup,WORDS.cleanup)}`,
    `cause_${word(stop.cleanupCause,WORDS.cleanupCause)}`,
  ];
}

const restartTokens=restart=>!restart?['not_run']:[`ready_${yn(restart.ready)}`,`watch_${yn(restart.quiet)}`,
  `job_${word(restart.jobStatus,WORDS.status)}`,`att_${num(restart.attempts)}`,`newlaunch_${num(restart.newLaunches)}`,
  `active_${yn(restart.active)}`,`unit_${word(restart.unit,WORDS.unit)}`];

const storeTokens=stores=>['a','b','c'].map(name=>{
  const items=stores?.[name];
  return `${name}_${!items?'none':items.length?list(items,WORDS.leak):'ok'}`;
});

const countTokens=c=>['full','short','term','cancel','restart','broken','dev','late','worlds','miss',
  'at_none','at_intent','at_spawned','at_released'].map(name=>`${name}_${count(c,name)}`);

const leakTokens=leaks=>[...['readrec','readfile','lock','unit','openlaunch','openop','openjob','store','dsearly',
  'uncleanunit','dsleft','dsover'].map(name=>`${name}_${count(leaks,name)}`),
  `first_${word(leaks?.firstRecordFrom,['probe','job'])}`];

// Early stops never have a started unit, so they are a share of all SIGTERM stops, not of the bound's number.
function rateTokens(rate,counts){
  const tokens=[];
  for(const kind of ['term','cancel']){
    const {leaks=0,n=0}=rate?.[kind]??{};
    tokens.push(`${kind}_${num(leaks)}of${num(n)}`,`${kind}_ub_${pct(leaks?null:upperBoundZero(n))}`);
  }
  tokens.push(`early_${num(rate?.early??0)}of${num(counts?.term??0)}`,`nospawn_${num(rate?.nospawn??0)}`);
  return tokens;
}

const caseTokens=cases=>CASE_GROUPS.map(name=>`${name}_${count(cases,name)}`);

function proofTokens(proof){
  return [...PROOFS.map(name=>`${name}_${count(proof?.proofs,name)}`),`NO_RUN_${count(proof?.proofs,'NO_RUN')}`,
    ...WORDS.stage.filter(name=>proof?.stages?.[name]).map(name=>`at_${name}_${num(proof.stages[name])}`)];
}

const spread=(name,values,points=['min',50,95,99,'max'])=>points.map(point=>{
  const value=!values?.length?null:point==='min'?Math.min(...values):point==='max'?Math.max(...values):
    percentile(values,point);
  return `${name}${typeof point==='number'?'p'+point:point}_${num(value)}`;
});

const offsetTokens=offsets=>[`term_n_${num(offsets?.term?.length??0)}`,...spread('term_',offsets?.term),
  `cancel_n_${num(offsets?.cancel?.length??0)}`,...spread('cancel_',offsets?.cancel,['min',50,'max'])];

const regTokens=reg=>[
  `bench_n_${num(reg?.bench?.length??0)}`,...spread('bench_',reg?.bench,[50,95,99,'max']),
  `show_p95_${num(reg?.show?.length?percentile(reg.show,95):null)}`,
  `margin_min_atmost_${num(reg?.margins?.length?Math.min(...reg.margins):null)}`,
  `margin_p5_atmost_${num(reg?.margins?.length?percentile(reg.margins,5):null)}`,
  `reg_n_${num(reg?.cycles?.length??0)}`,...spread('reg_',reg?.cycles,[50,95,99,'max']),
];

const stopMsTokens=values=>[`n_${num(values?.length??0)}`,...spread('',values)];

function firstTokens(first){
  if(!first)return ['none'];
  const record=first.record,terminal=record.terminal??{},stop=terminal.stop??{};
  return [
    `cycle_${num(first.cycle)}`,`kind_${word(record.kind,['cancel','term'])}`,
    `case_${word(record.label,WORDS.label)}`,`leak_${list(record.leakItems,WORDS.leak)}`,
    `off_${num(record.offsetMs)}`,`atsig_${word(record.launchAtSignal,WORDS.launch)}`,
    `spawn_${yn(record.spawned)}`,`reg_${num(record.regMs)}`,`margin_${num(record.marginMs)}`,
    `gone_${num(record.goneMs)}`,`unit6s_${num(record.unitsLater)}`,
    `job_${word(record.jobStatus,WORDS.status)}`,`diag_${word(record.diagnostic,WORDS.diagnostic)}`,
    `launch_${list(record.launches,WORDS.launch)}`,`ops_${list(record.operations,WORDS.operation)}`,
    `proof_${word(terminal.proof,WORDS.proof)}`,`reason_${word(terminal.reason,WORDS.reason)}`,
    `runerr_${word(terminal.runError,WORDS.runError)}`,
    `termreason_${word(terminal.terminalReason,WORDS.terminalReason)}`,
    `stage_${word(terminal.terminalStage,WORDS.stage)}`,`abort_${word(terminal.startAbort,WORDS.startAbort)}`,
    `closed_${yn(stop.launcherClosed)}`,`registered_${yn(stop.startRegistered)}`,
    `excluded_${yn(stop.pendingStartsExcluded)}`,`stopped_${yn(stop.physicalStopped)}`,
    `clean_${word(stop.cleanup,WORDS.cleanup)}`,`cause_${word(stop.cleanupCause,WORDS.cleanupCause)}`,
    `lockbreak_${word(stop.lockBreak,WORDS.lockBreak)}`,`stopms_${num(stop.stopMs)}`,
    `cleanupms_${num(stop.cleanupMs)}`,`child_${word(terminal.childCode,WORDS.childCode)}`,
    `exit_${num(terminal.exitStatus)}`,`sig_${word(terminal.exitSignal,WORDS.signal)}`,
    `rrfrom_${word(record.recordFrom,['probe','job'])}`,
    `rfsize_${list(record.readinessFileSizes,['0','small','4096','other'])}`,
    `unit_${word(record.unit,WORDS.unit)}`,`unitresult_${word(record.unitResult,WORDS.unitResult)}`,
  ];
}

const verdictTokens=verdict=>[
  `term_${word(verdict?.term?.verdict??'NOT_DONE',WORDS.verdict)}_n_${num(verdict?.term?.n??0)}`,
  `cancel_${word(verdict?.cancel?.verdict??'NOT_DONE',WORDS.verdict)}_n_${num(verdict?.cancel?.n??0)}`,
  `asday_${num(verdict?.asday??0)}of${num(verdict?.cycles??0)}`,
  `early_${num(verdict?.early??0)}`,`nospawn_${num(verdict?.nospawn??0)}`,
];

const sweepTokens=(sweep,set)=>[
  `${set}_${word(sweep?.verdict??'NOT_DONE',WORDS.verdict)}_n_${num(sweep?.n??0)}`,
  `cells_${num(sweep?.cells??0)}of${delaysOf(set).length}`,`over_${num(sweep?.over??0)}`,
  `early_${num(sweep?.early??0)}`,...(set==='csweep'?[`crash_${num(sweep?.crash??0)}`]:[]),
  `asday_${num(sweep?.asday??0)}of${num(sweep?.cycles??0)}`,
];

function crashTokens(crash){
  const of=name=>num(crash?.[name]??0);
  return [...['stops','new','old','adopted','ds0','ds1','ds2'].map(name=>`${name}_${of(name)}`),
    `crash_with_ds_${of('withDs')}of${num((crash?.ds1??0)+(crash?.ds2??0))}`,`settled_${of('settled')}`,
    `charged_${of('charged')}`,...spread('run_',crash?.runMs,[50])];
}

// The tokens of LS_LEFT and the counter behind each.
const LEFT=[['n','n'],['today_ok','todayOk'],['clean','clean'],['rec','rec'],['crash','crash'],
  ['tmp_alone','tmpAlone'],['tmp_pair','tmpPair'],['raw','raw'],['side','side'],['side_part','sidePart'],
  ['raw_only','rawOnly'],['two_forms','twoForms'],['max_raw','maxRaw'],['max_side','maxSide'],
  ['max_crash','maxCrash'],['max_tmp','maxTmp'],['other','other']];
const leftTokens=left=>LEFT.map(([token,name])=>`${token}_${num(left?.[name]??0)}`);

/** A cell that no record reached has n_0 and none for every other number. */
function cellTokens(offset,cell,set){
  const reached=!!cell?.seen;
  const of=name=>`${name==='spawned'?'spawn':name}_${num(reached?cell[name]:null)}`;
  return [`at_${offset}`,`n_${num(reached?cell.n:0)}`,
    ...['spawned','over','early','leak','dsleft',...(set==='csweep'?['ok','com']:[]),'rel'].map(of),
    ...spread('off_',cell?.offsets,[50,'max']),...spread('stop_',cell?.stopMs,[50,'max'])];
}

const VALUES={
  ...Object.fromEntries(CELL_KEYS.map((key,index)=>[key,(state,set)=>
    cellTokens(delaysOf(set)[index],state.cells?.[index],set)])),
  LS_CRASH:state=>crashTokens(state.crash),
  LS_LEFT:state=>leftTokens(state.left),
  LS_ENV:state=>envTokens(state.env??{}),
  LS_SETUP:state=>setupTokens(state.setup),
  LS_STAGE:state=>[`stage_${word(state.stage?.word,WORDS.stepWord)}`,`cycle_${num(state.stage?.cycle??0)}`],
  LS_J1:state=>recordTokens(state.j1),
  LS_J2:state=>recordTokens(state.j2,{tries:state.tries??0}),
  LS_RESTART:state=>restartTokens(state.restart),
  LS_STORE:state=>storeTokens(state.stores),
  LS_SMOKE:state=>[word(state.smoke?.verdict??'NOT_DONE',WORDS.verdict),
    `step_${word(state.smoke?.step,WORDS.stepWord)}`],
  LS_COUNT:state=>countTokens(state.counts),
  LS_LEAK:state=>leakTokens(state.leaks),
  LS_RATE:state=>rateTokens(state.rate,state.counts),
  LS_CASES:state=>caseTokens(state.cases),
  LS_PROOF:state=>proofTokens(state.proof),
  LS_OFFSET:state=>offsetTokens(state.offsets),
  LS_REG:state=>regTokens(state.reg),
  LS_STOPMS:state=>stopMsTokens(state.stopMs),
  LS_FIRST:state=>firstTokens(state.first),
  LS_VERDICT:(state,set)=>set==='sweep'||set==='csweep'?sweepTokens(state.sweep,set):verdictTokens(state.verdict),
  LS_CA:state=>recordTokens(state.ca),
  LS_CB:state=>recordTokens(state.cb),
  LS_CONTROL:state=>[word(state.control?.verdict??'NOT_DONE',WORDS.verdict),
    `a_${word(state.control?.a,WORDS.label)}`,`b_${word(state.control?.b,WORDS.label)}`],
};

export const linePattern=(key,cap)=>new RegExp(`^${key}=[A-Za-z0-9_.,:${key==='LS_FAULT'?'/':''}-]{1,${cap}}$`);

/** The lines of one set, in the order in which the workflow publishes them. */
export function render(set,state){
  return SETS[set].map(([key,cap])=>{
    let value;
    try{value=key==='LS_FAULT'?faultText(state.fault):fit(VALUES[key](state,set),cap);}catch{value='other';}
    const line=`${key}=${value}`;
    return linePattern(key,cap).test(line)?line:`${key}=other`;
  });
}
