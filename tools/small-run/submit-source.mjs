// The server program of the small research run: PLAN, SUBMIT, READ and CANCEL.
// Contract: docs/design/small-research-run/request-sheet.md, section 7. Nothing here is a permission.
//
// This file only holds text. The server tool sends SMALL_RUN_PROGRAM to
//   node --input-type=module - <input>
// with the release folder as working directory and the environment of the research worker.
// Therefore the text is complete in itself: it imports node built-ins only, and it loads the
// modules of the release with await import('./src/...') after its reporter is active.
//
// SMALL_RUN_LIBRARY holds functions and constants only (for the start test of package 4).
// SMALL_RUN_PROGRAM is the library plus the one main call.
// The text is written with String.raw, so it must not contain a backtick or a dollar-brace.
import {checkSmallRunInput} from './request.mjs';

const HEAD=String.raw`import fs from 'node:fs';

const REPORT_VERSION='small-run-report-v1';
const ACCEPTED_SOURCE_HASH=null;
const INPUT_MAX_BYTES=4096;
const LOCK_TIMEOUT_MS=1000;
const LIMITS={lockWaitMs:500,lockTotalMs:30000,cancelLockTotalMs:120000,cancelFinalMs:120000,pollMs:1000,
 processMs:{PLAN:90000,SUBMIT:120000,READ:60000,CANCEL:300000}};
const COUNT_TABLES=['quant_jobs','quant_foundation_owners','quant_foundation_jobs','quant_research_foundation',
 'quant_research_chunks','quant_job_steps'];
const SCHEMA_TABLES=[...COUNT_TABLES,'audit','quant_foundation_scheduler','quant_research_executor_mode',
 'quant_io_ledgers','quant_io_launches','quant_storage_namespace','pine_market_bars','pine_deployments'];
// A coded refusal of the product has a stable code and an integer status. Driver and system errors have no status.
const PRODUCT_CODE=/^[A-Z][A-Z0-9_]{2,80}$/;
// The job deadline of the request sheet. The contract hash does not cover it.
const DEADLINE_MS=900000;
// Codes after which the state is not known or not final: exit 3.
const UNKNOWN_CODES=['SMALL_RUN_ROLLBACK_MISSING','SMALL_RUN_COUNTS_CHANGED','SMALL_RUN_OUTCOME_UNKNOWN',
 'SMALL_RUN_CANCEL_NOT_FINAL','SMALL_RUN_TIME_LIMIT'];
const PLAN_ROLLBACK=new Error('PLAN_ROLLBACK');

const KEY_JOB_SELECT='SELECT q.run_id,q.owner_id,q.status job_status,q.contract_hash,'+
 "q.contract->'input_lock'->>'lock_hash' input_lock_hash,q.contract->>'engine_hash' engine_hash,"+
 'f.status foundation_status FROM quant_jobs q '+
 'LEFT JOIN quant_research_foundation r ON r.run_id=q.run_id '+
 'LEFT JOIN quant_foundation_jobs f ON f.job_id=r.job_id ';
const KEY_SQL=KEY_JOB_SELECT+'WHERE q.idempotency_key=$1 ORDER BY q.created_at,q.run_id';
const RUN_SQL=KEY_JOB_SELECT+'WHERE q.run_id=$1';
const STORED_SQL='SELECT q.status job_status,q.contract,q.contract_hash,r.contract_hash link_hash,'+
 'f.status foundation_status,q.created_at,q.deadline,f.deadline_at,'+
 "f.contract->'budget'->>'max_runtime_ms' max_runtime_ms FROM quant_jobs q "+
 'JOIN quant_research_foundation r ON r.run_id=q.run_id '+
 'JOIN quant_foundation_jobs f ON f.job_id=r.job_id WHERE q.run_id=$1';
const IDLE_SQL="SELECT (EXISTS(SELECT 1 FROM quant_jobs WHERE status IN ('QUEUED','RUNNING'))"+
 " OR EXISTS(SELECT 1 FROM quant_foundation_jobs WHERE status IN ('QUEUED','PAUSED','RUNNING','STOPPING'))"+
 " OR EXISTS(SELECT 1 FROM quant_io_launches WHERE state<>'STOP_PROVEN')"+
 " OR EXISTS(SELECT 1 FROM quant_io_ledgers WHERE pg_catalog.jsonb_typeof(state->'operations') IS DISTINCT FROM 'array')"+
 " OR EXISTS(SELECT 1 FROM quant_io_ledgers l,LATERAL pg_catalog.jsonb_array_elements("+
 "CASE WHEN pg_catalog.jsonb_typeof(l.state->'operations')='array' THEN l.state->'operations' ELSE '[]'::jsonb END) op"+
 " WHERE COALESCE(op->>'status','') NOT IN ('SETTLED','CRASHED'))) busy";
const TEMPLATE_SQL='SELECT owner_id,bot_id,deployment_id,contract_hash,contract FROM quant_jobs '+
 "WHERE status='NO_VALID_CANDIDATE' AND contract->>'version'=$1 "+
 "AND contract->'dataset'->>'start_time'=$2 AND contract->'dataset'->>'end_time'=$3 "+
 "AND contract->'dataset'->>'warmup_bars'=$4 AND contract->'plan'->>'requested_budget'=$5 "+
 "AND contract->'plan'->>'seed'=$6 AND contract->>'source_hash'=$7 LIMIT 2";
const BARS_SQL='SELECT bar_time,bar,provenance,content_hash FROM pine_market_bars '+
 "WHERE broker='binance-global' AND symbol='BTCUSDT' AND timeframe='1' "+
 'AND bar_time>$1 AND bar_time<=$2 ORDER BY bar_time LIMIT 1000';

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const refuse=code=>{throw Object.assign(new Error(code),{code,smallRun:true});};
const isRefusal=error=>typeof error?.code==='string'&&PRODUCT_CODE.test(error.code)&&Number.isInteger(error.status);
const publicCode=error=>error?.smallRun===true||isRefusal(error)?error.code:'SMALL_RUN_FAILED';
// The SQLSTATE of a server fault only. The server always sends a severity with the code.
const publicSqlstate=error=>error?.smallRun!==true&&typeof error?.severity==='string'&&
 typeof error.code==='string'&&/^[0-9A-Z]{5}$/.test(error.code)?error.code:null;
const retryable=error=>error?.code==='40001'||error?.code==='40P01';
const canonicalText=value=>Array.isArray(value)?'['+value.map(canonicalText).join(',')+']':
 value!==null&&typeof value==='object'?'{'+Object.keys(value).sort()
  .map(key=>JSON.stringify(key)+':'+canonicalText(value[key])).join(',')+'}':JSON.stringify(value);
`;

const BODY=String.raw`
function newState(mode){
 return {mode,phase:'OPEN',uncertain:false,exit:3,report:{version:REPORT_VERSION,ok:false,mode,outcome:null,
  refusal:null,sqlstate:null,contract_hash:null,engine_hash:null,input_lock_hash:null,run_id:null,job_status:null,
  foundation_status:null,confirmed_by_read:false,counts_before:null,counts_after:null,
  bars:{count:null,first_time:null,last_time:null,gaps:null,content_digest:null,dataset_sha256:null,
   hashes_equal:null,steps_equal:null},retries:{lock:0,serialization:0},elapsed_ms:0}};
}

function succeeded(state,outcome){
 Object.assign(state.report,{ok:true,outcome,refusal:null,sqlstate:null});
 state.exit=0;
}

// Exit 2: refused and this call wrote nothing. Exit 3: unknown or not final.
function failed(state,error){
 const report=state.report;
 Object.assign(report,{ok:false,refusal:publicCode(error),sqlstate:publicSqlstate(error)});
 let exit=2;
 if(state.mode==='READ')exit=report.refusal==='SMALL_RUN_JOB_NOT_FOUND'?2:3;
 else if(report.refusal!=='SMALL_RUN_NOT_STORED'&&
  (UNKNOWN_CODES.includes(report.refusal)||state.uncertain||state.phase==='COMMITTING'))exit=3;
 state.exit=exit;
 report.outcome=exit===2?'REFUSED':'UNKNOWN';
}

function applyRow(report,row){
 for(const name of ['run_id','job_status','foundation_status','contract_hash','input_lock_hash','engine_hash'])
  report[name]=row[name]??null;
}

/** The environment, the database, the schema and the service of the release in the working folder (C3). */
async function openSmallRun({limits={}}={}){
 const env=process.env;
 if(env.PINE_BRIDGE_ENV!=='staging'||env.PAPER_TRADING!=='true'||env.QUANT_RESEARCH_ENABLED!=='1'||
  env.QUANT_RESEARCH_FOUNDATION_ENABLED!=='1'||!env.DATABASE_URL||!env.QUANT_STORAGE_LIMITS_FILE||
  !env.QUANT_RESEARCH_DATASET_ROOT)refuse('SMALL_RUN_ENVIRONMENT');
 const [{PostgresDatabase},{Store},{PineBridgeService},research,{validateBar},{config},{D},{canonical,hash},
  {contentDigest,RESEARCH_V2_VERSIONS}]=await Promise.all([
  import('./src/postgres/db.js'),import('./src/postgres/store.js'),import('./src/postgres/pine-bridge.js'),
  import('./src/postgres/quant-research.js'),import('./src/postgres/pine-bridge-market.js'),
  import('./src/config.js'),import('./src/money.js'),import('./src/pine-bridge/source.js'),
  import('./src/quant-research/research-contract-v2.js')]);
 let db;
 try{db=new PostgresDatabase();}catch{refuse('SMALL_RUN_ENVIRONMENT');}
 try{
  // One connection holds the maintenance lock, so the work needs a second one.
  if(db.pool.options.max<2)refuse('SMALL_RUN_ENVIRONMENT');
  try{await db.runtimeLock();}
  catch(error){
   if(error?.message==='Database maintenance in progress')refuse('SMALL_RUN_MAINTENANCE');
   throw error;
  }
  try{await db.verifySchema();}
  catch(error){if(publicSqlstate(error))throw error;refuse('SMALL_RUN_SCHEMA_REQUIRED');}
  const missing=await db.query("SELECT count(*)::int n FROM unnest($1::text[]) t WHERE to_regclass('public.'||t) IS NULL",
   [SCHEMA_TABLES]);
  if(missing.rows[0].n!==0)refuse('SMALL_RUN_SCHEMA_REQUIRED');
  let service;
  try{
   service=new research.QuantResearchService({pineService:new PineBridgeService(new Store(db),
    {defaultRisk:config.defaultRisk}),foundation:true,
    ...(ACCEPTED_SOURCE_HASH===null?{}:{supportedSourceHash:ACCEPTED_SOURCE_HASH})});
  }catch{refuse('SMALL_RUN_ENVIRONMENT');}
  return {db,service,D,canonical,hash,validateBar,contentDigest,engineHash:()=>research.engineHash(true),
   TERMINAL:research.TERMINAL,researchVersion:RESEARCH_V2_VERSIONS.contract,
   limits:{...LIMITS,...limits,processMs:{...LIMITS.processMs,...limits.processMs}},close:()=>db.close()};
 }catch(error){
  try{await db.close();}catch{}
  throw error;
 }
}

/** One SERIALIZABLE transaction that starts with the scheduler lock (C5 steps 1 and 2), with the retry rule C7.
 * Each try is a new transaction. The work sets state.phase to COMMITTING as its last step when it wants a commit.
 */
async function locked(deps,state,totalMs,work){
 // Inside a transaction of the caller the database layer opens no BEGIN and no COMMIT of its own.
 if(deps.db.isTransaction)refuse('SMALL_RUN_FAILED');
 const started=Date.now(),retries=state.report.retries;
 for(;;){
  state.phase='OPEN';
  try{
   return await deps.db.transaction(async()=>{
    await deps.db.query("SET LOCAL lock_timeout='"+LOCK_TIMEOUT_MS+"ms'");
    await deps.db.query('LOCK TABLE quant_foundation_scheduler IN EXCLUSIVE MODE');
    return work();
   },{isolation:'SERIALIZABLE'});
  }catch(error){
   // Every lock wait lies before the commit, so 55P03 proves that this try wrote nothing.
   if(error?.code==='55P03'){
    if(Date.now()-started+deps.limits.lockWaitMs+LOCK_TIMEOUT_MS>totalMs)refuse('SMALL_RUN_LOCK_TIMEOUT');
    retries.lock++;
    await sleep(deps.limits.lockWaitMs);
    continue;
   }
   if(retryable(error)&&retries.serialization<2){retries.serialization++;continue;}
   throw error;
  }
 }
}

function readOnly(deps,work){
 if(deps.db.isTransaction)refuse('SMALL_RUN_FAILED');
 return deps.db.transaction(async()=>{
  await deps.db.query('SET TRANSACTION READ ONLY');
  return work();
 },{isolation:'REPEATABLE READ'});
}

async function rowCounts(deps){
 const sql='SELECT '+COUNT_TABLES.map(table=>'(SELECT count(*)::int FROM '+table+') '+table).join(',')+
  ",(SELECT count(*)::int FROM audit WHERE event LIKE 'quant.research.%') audit";
 return (await deps.db.query(sql)).rows[0];
}

async function checkEngine(input,deps,report){
 report.engine_hash=await deps.engineHash();
 if(report.engine_hash!==input.engine_hash)refuse('SMALL_RUN_ENGINE_HASH_MISMATCH');
}

/** Owner and enqueue body, rebuilt from the one stored run (C4). Call it inside the locked transaction. */
async function templateRequest(input,deps){
 const {template,request}=input;
 const rows=(await deps.db.query(TEMPLATE_SQL,[deps.researchVersion,String(template.start_time),
  String(template.end_time),String(template.warmup_bars),String(template.budget),String(template.seed),
  template.source_hash])).rows;
 if(!rows.length)refuse('SMALL_RUN_TEMPLATE_NOT_FOUND');
 if(rows.length>1)refuse('SMALL_RUN_TEMPLATE_AMBIGUOUS');
 const row=rows[0],contract=row.contract,digest=deps.hash(deps.canonical(contract));
 if(digest!==row.contract_hash||(template.contract_hash!==null&&digest!==template.contract_hash))
  refuse('SMALL_RUN_TEMPLATE_INVALID');
 if(contract.input_lock?.lock_hash!==template.input_lock_hash)refuse('SMALL_RUN_INPUT_LOCK_MISMATCH');
 const grid=values=>({min:values[0],max:values[values.length-1],step:deps.D(values[1]).minus(values[0]).toNumber()});
 const domains=contract.input_lock.domains;
 return {owner:row.owner_id,body:{bot_id:row.bot_id,deployment_id:row.deployment_id,
  parameter_slots:contract.input_lock.selection.bindings.map(binding=>({slot:binding.slot,input_id:binding.input_id,
   min:binding.search_domain.min,max:binding.search_domain.max,step:binding.search_domain.step})),
  bridge_domains:{atr_multiplier:grid(domains.atr_multiplier),rr:grid(domains.rr)},
  dataset:{start_time:request.start_time,end_time:request.end_time,warmup_bars:request.warmup_bars},
  budget:request.budget,seed:request.seed,deadline_seconds:request.deadline_seconds}};
}

/** C5 steps 3 to 7: key, idle gate, template, the real enqueue and the read back. */
async function storeJob(input,deps,report){
 const found=(await deps.db.query(KEY_SQL,[input.request_key])).rows;
 if(input.mode==='PLAN'){if(found.length)refuse('SMALL_RUN_KEY_USED');}
 else if(found.length>1)refuse('SMALL_RUN_KEY_AMBIGUOUS');
 const previous=found[0];
 if(!previous&&(await deps.db.query(IDLE_SQL)).rows[0].busy)refuse('SMALL_RUN_NOT_IDLE');
 const {owner,body}=await templateRequest(input,deps);
 const job=await deps.service.enqueue(owner,body,input.request_key);
 // The key belongs to another job: a new row would be a second job with this key. The throw rolls it back.
 if(previous&&job.run_id!==previous.run_id)refuse('IDEMPOTENCY_CONFLICT');
 const stored=(await deps.db.query(STORED_SQL,[job.run_id])).rows[0];
 if(!stored||deps.hash(deps.canonical(stored.contract))!==stored.contract_hash||stored.link_hash!==stored.contract_hash)
  refuse('SMALL_RUN_FAILED');
 report.contract_hash=stored.contract_hash;
 report.input_lock_hash=stored.contract.input_lock.lock_hash;
 if(report.input_lock_hash!==input.template.input_lock_hash)refuse('SMALL_RUN_INPUT_LOCK_MISMATCH');
 if(!previous&&(stored.job_status!=='QUEUED'||stored.foundation_status!=='QUEUED'))refuse('SMALL_RUN_FAILED');
 // The contract hash does not cover the deadline of a new job, so it is checked on its own.
 if(!previous&&(stored.deadline-stored.created_at!==DEADLINE_MS||stored.deadline_at!==stored.deadline||
  Number(stored.max_runtime_ms)!==DEADLINE_MS))refuse('SMALL_RUN_FAILED');
 if(input.contract_hash!==null&&input.contract_hash!==stored.contract_hash)refuse('SMALL_RUN_CONTRACT_HASH_MISMATCH');
 return {existing:!!previous,run_id:job.run_id,job_status:stored.job_status,
  foundation_status:stored.foundation_status,contract:stored.contract,contract_hash:stored.contract_hash};
}

/** The bar check of C6, with the tests of the worker when it prepares the dataset. Returns the first block. */
async function checkBars(deps,contract,bars){
 const {dataset,model}=contract,rows=[];
 let after=dataset.start_time-1;
 Object.assign(bars,{count:0,gaps:0,hashes_equal:true,steps_equal:true});
 while(rows.length<dataset.bar_count){
  const page=(await deps.db.query(BARS_SQL,[after,dataset.end_time])).rows;
  if(!page.length)break;
  for(const row of page){
   const inPlace=row.bar_time===dataset.start_time+rows.length*60000;
   if(!inPlace)bars.gaps++;
   const sameHash=deps.hash(deps.canonical(row.bar))===row.content_hash;
   if(!sameHash)bars.hashes_equal=false;
   if(!inPlace||row.bar?.time!==row.bar_time||row.provenance?.profile!==model.data_profile||!sameHash)
    refuse('VERIFIED_MARKET_DATA_REQUIRED');
   try{deps.validateBar(row.bar);}catch{refuse('VERIFIED_MARKET_DATA_REQUIRED');}
   if(!deps.D(row.bar.price_tick).eq(model.price_tick)||!deps.D(row.bar.quantity_step).eq(model.quantity_step)){
    bars.steps_equal=false;
    refuse('MARKET_METADATA_MISMATCH');
   }
   rows.push(row);
   bars.count=rows.length;
   bars.first_time=rows[0].bar_time;
   bars.last_time=row.bar_time;
  }
  after=page[page.length-1].bar_time;
 }
 if(rows.length!==dataset.bar_count)refuse('INSUFFICIENT_OR_GAPPED_RESEARCH_DATASET');
 bars.content_digest=deps.contentDigest(rows);
 if(bars.content_digest!==dataset.content_digest)refuse('RESEARCH_DATASET_CHANGED');
 bars.dataset_sha256=deps.hash(deps.canonical(rows.map(row=>(
  {bar:row.bar,content_hash:row.content_hash,provenance:row.provenance}))));
 return rows.slice(0,1000).map(({bar})=>({time:bar.time,open:bar.open,high:bar.high,low:bar.low,close:bar.close,
  volume:bar.volume,atr14:bar.atr14}));
}

/** PLAN: the real enqueue, always rolled back. Only report may be printed. held stays in memory. */
async function planSmallRun(input,deps,state=newState('PLAN')){
 const report=state.report,started=Date.now();
 let held=null;
 try{
  checkSmallRunInput(input);
  if(input.mode!=='PLAN')refuse('SMALL_RUN_INPUT_INVALID');
  await checkEngine(input,deps,report);
  report.counts_before=await readOnly(deps,()=>rowCounts(deps));
  let kept=null;
  try{
   await locked(deps,state,deps.limits.lockTotalMs,async()=>{
    kept=await storeJob(input,deps,report);
    throw PLAN_ROLLBACK;
   });
   refuse('SMALL_RUN_ROLLBACK_MISSING');
  }catch(error){if(error!==PLAN_ROLLBACK)throw error;}
  // No lock is held from here on.
  const firstBlock=await readOnly(deps,async()=>{
   report.counts_after=await rowCounts(deps);
   if(canonicalText(report.counts_after)!==canonicalText(report.counts_before))refuse('SMALL_RUN_COUNTS_CHANGED');
   return checkBars(deps,kept.contract,report.bars);
  });
  held={contract:kept.contract,contract_hash:kept.contract_hash,dataset_sha256:report.bars.dataset_sha256,
   first_block:firstBlock};
  succeeded(state,'PLANNED');
 }catch(error){failed(state,error);}
 report.elapsed_ms=Date.now()-started;
 return {report,held};
}

/** SUBMIT: the same path with a commit. A lost commit answer is solved by a read, never by a second submit. */
async function submitSmallRun(input,deps,state){
 const report=state.report;
 try{
  await checkEngine(input,deps,report);
  let kept=null;
  try{
   await locked(deps,state,deps.limits.lockTotalMs,async()=>{
    kept=await storeJob(input,deps,report);
    state.phase='COMMITTING';
   });
   Object.assign(report,{run_id:kept.run_id,job_status:kept.job_status,foundation_status:kept.foundation_status});
   succeeded(state,kept.existing?'EXISTING':'SUBMITTED');
  }catch(error){
   if(state.phase!=='COMMITTING'||retryable(error))throw error;
   await confirmSubmit(input,deps,state,kept);
  }
 }catch(error){failed(state,error);}
}

// The new transaction takes the same lock, so it waits for the old session and sees the final state.
async function confirmSubmit(input,deps,state,kept){
 let rows;
 try{
  rows=await locked(deps,state,deps.limits.lockTotalMs,async()=>
   (await deps.db.query(KEY_SQL,[input.request_key])).rows);
 }catch{refuse('SMALL_RUN_OUTCOME_UNKNOWN');}
 if(!rows.length)refuse('SMALL_RUN_NOT_STORED');
 const row=rows.find(item=>item.contract_hash===input.contract_hash);
 if(!row)refuse('SMALL_RUN_OUTCOME_UNKNOWN');
 applyRow(state.report,row);
 state.report.confirmed_by_read=true;
 // The lost commit may belong to a repeated call, or another writer may have stored the same request first.
 succeeded(state,kept.existing||row.run_id!==kept.run_id?'EXISTING':'SUBMITTED');
}

async function readSmallRun(input,deps,state){
 try{
  const rows=await locked(deps,state,deps.limits.lockTotalMs,async()=>
   (await deps.db.query(KEY_SQL,[input.request_key])).rows);
  if(!rows.length)refuse('SMALL_RUN_JOB_NOT_FOUND');
  const row=rows.find(item=>item.contract_hash===input.contract_hash);
  if(!row)refuse('SMALL_RUN_CONTRACT_HASH_MISMATCH');
  applyRow(state.report,row);
  succeeded(state,'FOUND');
 }catch(error){failed(state,error);}
}

async function cancelSmallRun(input,deps,state){
 const report=state.report;
 try{
  let target=null,wasOpen=false;
  // A lost commit answer: once more. A final job is not changed by the second call.
  for(let attempt=0;attempt<2;attempt++){
   try{
    await locked(deps,state,deps.limits.cancelLockTotalMs,async()=>{
     const rows=(await deps.db.query(KEY_SQL,[input.request_key])).rows
      .filter(row=>row.contract_hash===input.contract_hash);
     if(!rows.length)refuse('SMALL_RUN_JOB_NOT_FOUND');
     if(rows.length>1)refuse('SMALL_RUN_KEY_AMBIGUOUS');
     target=rows[0];
     const open=!deps.TERMINAL.has(target.job_status);
     await deps.service.get(target.owner_id,target.run_id,true);
     wasOpen=wasOpen||open;
     state.phase='COMMITTING';
    });
    break;
   }catch(error){
    if(state.phase!=='COMMITTING'||retryable(error))throw error;
    state.uncertain=true;
   }
  }
  state.uncertain=true;
  // The status of the transaction is old now. Only a later read may fill it.
  applyRow(report,{...target,job_status:null,foundation_status:null});
  const started=Date.now();
  for(;;){
   let row=null;
   try{row=(await deps.db.query(RUN_SQL,[target.run_id])).rows[0];}catch{}
   if(row){
    applyRow(report,row);
    if(deps.TERMINAL.has(row.job_status)&&['CANCELLED','SUCCEEDED'].includes(row.foundation_status)){
     succeeded(state,wasOpen&&row.job_status==='CANCELLED'?'CANCELLED':'ALREADY_FINAL');
     return;
    }
   }
   if(Date.now()-started+deps.limits.pollMs>deps.limits.cancelFinalMs)refuse('SMALL_RUN_CANCEL_NOT_FINAL');
   await sleep(deps.limits.pollMs);
  }
 }catch(error){failed(state,error);}
}

/** The whole program: reporter first, then input, release and one mode (C9). limits is for tests only. */
async function runSmallRunProgram({limits={}}={}){
 const started=Date.now(),state=newState(null),report=state.report;
 let printed=false;
 const print=()=>{
  process.exitCode=state.exit;
  if(printed)return;
  printed=true;
  report.elapsed_ms=Date.now()-started;
  try{fs.writeSync(1,canonicalText(report)+'\n');}catch{}
 };
 const unknown=error=>{
  if(!printed){
   Object.assign(report,{ok:false,outcome:'UNKNOWN',refusal:publicCode(error),sqlstate:publicSqlstate(error)});
   state.exit=3;
  }
  print();
 };
 const crash=error=>{unknown(error);process.exit(state.exit);};
 process.on('uncaughtException',crash);
 process.on('unhandledRejection',crash);
 process.on('exit',()=>unknown(null));
 // The one report line is the only output. No module of the release may print beside it.
 for(const name of ['log','info','warn','error','debug'])console[name]=()=>{};

 let input=null;
 try{
  const text=process.argv[2];
  if(typeof text!=='string'||Buffer.byteLength(text)>INPUT_MAX_BYTES)refuse('SMALL_RUN_INPUT_INVALID');
  input=JSON.parse(text);
  if(['PLAN','SUBMIT','READ','CANCEL'].includes(input?.mode))state.mode=report.mode=input.mode;
  checkSmallRunInput(input);
 }catch{
  failed(state,{code:'SMALL_RUN_INPUT_INVALID',smallRun:true});
  print();
  return;
 }
 const total={...LIMITS.processMs,...limits.processMs}[input.mode];
 const timer=setTimeout(()=>crash({code:'SMALL_RUN_TIME_LIMIT',smallRun:true}),total);
 let deps=null;
 try{deps=await openSmallRun({limits});}
 catch(error){
  failed(state,error);
  print();
  clearTimeout(timer);
  return;
 }
 const run={PLAN:planSmallRun,SUBMIT:submitSmallRun,READ:readSmallRun,CANCEL:cancelSmallRun}[input.mode];
 await run(input,deps,state);
 print();
 try{await deps.close();}catch{}
 clearTimeout(timer);
}
`;

/** Functions and constants of the program, without a main call. */
export const SMALL_RUN_LIBRARY=HEAD+'\n'+checkSmallRunInput.toString().replace(/\r\n/g,'\n')+'\n'+BODY;
export const SMALL_RUN_MAIN='await runSmallRunProgram();\n';
/** The library plus the main call: the text that the server tool sends to node. */
export const SMALL_RUN_PROGRAM=SMALL_RUN_LIBRARY+SMALL_RUN_MAIN;

/** For tests only: one constant, the accepted script hash, because the release refuses a synthetic script.
 * The production text holds null there. No input and no setting of the program can change it.
 */
export function buildSmallRunProgram({testSourceHash=null}={}){
 if(testSourceHash===null)return SMALL_RUN_PROGRAM;
 if(typeof testSourceHash!=='string'||!/^[a-f0-9]{64}$/.test(testSourceHash))throw new Error('Invalid test script hash');
 return SMALL_RUN_PROGRAM.replace('const ACCEPTED_SOURCE_HASH=null;',
  "const ACCEPTED_SOURCE_HASH='"+testSourceHash+"';");
}
