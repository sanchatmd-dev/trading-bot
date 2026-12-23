// Small research run: PLAN, SUBMIT, READ and CANCEL on real PostgreSQL.
// The program text of tools/small-run runs as the server tool runs it: node --input-type=module - <input>,
// working folder = the release folder. The release folder comes from SMALL_RUN_RELEASE. There is no fallback to
// the work tree, because the work tree is not the release. All data is synthetic.
import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {SMALL_RUN_MAIN,buildSmallRunProgram} from '../../tools/small-run/submit-source.mjs';
import {buildSmallRunInput,SMALL_RUN_TEMPLATE,SMALL_RUN_REQUEST} from '../../tools/small-run/request.mjs';

const RELEASE=process.env.SMALL_RUN_RELEASE;
const skip=RELEASE?false:
  'SMALL_RUN_RELEASE is not set: these tests need the byte-checked source of the release and never use the work tree';
const check=(name,fn)=>test(name,{skip,timeout:420000},fn);

const MINUTE=60000;
const MARKER='PRIVATE-MARKER-7c1f';
const ZERO='0'.repeat(64);
const REPORT_KEYS=['bars','confirmed_by_read','contract_hash','counts_after','counts_before','elapsed_ms','engine_hash',
  'foundation_status','input_lock_hash','job_status','mode','ok','outcome','refusal','retries','run_id','sqlstate','version'];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const key=()=>'small-run-'+randomUUID();

let lib,admin,main,tmp,limitsFile,engineHash,program,pineSource,policy,lockHash;
const worlds=[],seeds=[];
// The runtime role of the release, as the server uses it: not a superuser, not the schema owner, no DDL.
const ROLE='small_run_rt_'+randomUUID().replaceAll('-','').slice(0,20),ROLE_PASSWORD=randomUUID().replaceAll('-','');
let roleCreated=false;

const load=relative=>import(pathToFileURL(path.join(RELEASE,relative)).href);
/** The schema owner: it seeds, changes and reads. The program never gets this address. */
const databaseUrl=name=>{const url=new URL(process.env.TEST_DATABASE_URL);url.pathname='/'+name;return url.toString();};
const roleUrl=name=>{const url=new URL(databaseUrl(name));url.username=ROLE;url.password=ROLE_PASSWORD;return url.toString();};

before(async()=>{
  if(skip)return;
  assert.ok(process.env.TEST_DATABASE_URL,'Isolated PostgreSQL required');
  const [dbModule,storeModule,pineModule,research,sourceModule,configModule,datasetModule,retention,guards,fixtures,
    scheduler]=await Promise.all([load('src/postgres/db.js'),load('src/postgres/store.js'),
    load('src/postgres/pine-bridge.js'),load('src/postgres/quant-research.js'),load('src/pine-bridge/source.js'),
    load('src/config.js'),load('src/quant-research/research-dataset-store.js'),
    load('src/postgres/quant-storage-retention.js'),load('test/helpers/quant-guard-install.mjs'),
    load('test/helpers/quant-research-fixture.mjs'),load('src/postgres/quant-foundation-scheduler.js')]);
  lib={...dbModule,...storeModule,...pineModule,...research,...sourceModule,...configModule,...datasetModule,
    ...retention,...guards,...scheduler,fixture:fixtures.fixture,fixtureSource:fixtures.source};
  tmp=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-test-'));
  limitsFile=path.join(tmp,'storage-limits.json');
  await fs.writeFile(limitsFile,JSON.stringify({diskQuotaBytes:128*1024*1024,tempQuotaBytes:64*1024*1024,freeFloorBytes:0}));
  engineHash=await lib.engineHash(true);
  admin=new lib.PostgresDatabase({connectionString:process.env.TEST_DATABASE_URL,max:2});
  await admin.query("CREATE ROLE "+ROLE+" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '"+ROLE_PASSWORD+"'");
  roleCreated=true;
  main=await seed({ownBot:true});
});

after(async()=>{
  for(const world of worlds)await world.close();
  if(admin){
    for(const name of seeds)await admin.query('DROP DATABASE IF EXISTS '+name+' WITH (FORCE)');
    if(roleCreated)await admin.query('DROP ROLE IF EXISTS '+ROLE);
    await admin.close();
  }
  if(tmp)await fs.rm(tmp,{recursive:true,force:true});
});

/** One seed database with a READY deployment, 6,600 synthetic bars and the one ended run of the selector.
 * ownBot: the Bot is its own user row under the owner, as on the server, with a locked session policy and other
 * ended rows beside the run. Without it the account is its own Bot.
 */
async function seed({ownBot}){
  const {hash,canonical}=lib;
  const name='small_run_seed_'+randomUUID().replaceAll('-','');
  await admin.query('CREATE DATABASE '+name);
  seeds.push(name);
  const db=new lib.PostgresDatabase({connectionString:databaseUrl(name),max:4});
  try{
    await db.migrate();
    for(const file of ['pine-bridge-schema.sql','quant-research-schema.sql','quant-foundation-schema.sql',
      'quant-research-foundation-schema.sql','quant-storage-schema.sql','quant-io-ledger-schema.sql',
      'quant-io-runtime-schema.sql'])await db.query(await fs.readFile(path.join(RELEASE,'src/postgres',file),'utf8'));
    await lib.installQuantGuards(db);
    await db.query("UPDATE quant_research_executor_mode SET mode='FOUNDATION'");
    const store=new lib.Store(db),pine=new lib.PineBridgeService(store,{defaultRisk:lib.config.defaultRisk});
    const email=randomUUID()+'@example.test';
    const owner=(await store.createUser({email,passwordHash:'fixture',role:'ADMIN'})).id;
    policy={...structuredClone(lib.config.defaultRisk),paperTrading:true,requireReduceOnlySell:true,
      equities:{'binance-global':1000},balances:{'binance-global':1000}};
    await store.setRisk(owner,policy);
    const bot=ownBot?(await store.createBot(owner,'Small run bot',structuredClone(policy))).id:owner;
    const now=Date.now(),f=lib.fixture(),importId=randomUUID(),deploymentId=randomUUID();
    pineSource=lib.fixtureSource+'\n// '+MARKER;
    f.analysis.effective_input_review.source_hash=hash(pineSource);
    const ids={owner,bot,email,importId,deploymentId};
    await db.prepare('INSERT INTO pine_sources VALUES(?,?,?,?,?,?,?,?,?)').run(importId,owner,bot,1,hash(pineSource),
      'Small run fixture',pineSource,JSON.stringify(f.analysis),now);
    await db.prepare('INSERT INTO pine_source_revisions VALUES(?,?,?,?,?,?)').run(importId,1,hash(pineSource),
      pineSource,JSON.stringify(f.analysis),now);
    await db.prepare('INSERT INTO pine_memberships VALUES(?,?,?,?,TRUE)').run(importId,owner,bot,1);
    const members=await db.prepare('SELECT pine_import_id,source_version,source_hash,analysis FROM pine_source_revisions WHERE pine_import_id=?').all(importId);
    const funding=(await db.prepare('SELECT COALESCE(max(id),0) cutoff FROM paper_funding WHERE user_id=?').get(bot)).cutoff;
    const snapshot={source_hash:hash(pineSource),artifact_hash:hash('fixture'),
      market:{broker:'binance-global',symbol:'BTCUSDT',timeframe:'1'},policy,policy_hash:hash(canonical(policy)),
      capital:await store.paperAccounts(bot),funding_cutoff:funding,membership:members,
      selection:lib.validateSelection(f.analysis,f.selection.signals,f.slots,f.selection.bridge)};
    const snapshotHash=hash(canonical(snapshot));
    await db.prepare("INSERT INTO pine_deployments VALUES(?,?,?,?,?,?,?,'READY',?)").run(deploymentId,owner,bot,
      importId,1,JSON.stringify(snapshot),snapshotHash,now);
    const evidence={snapshot_hash:snapshotHash,artifact_hash:snapshot.artifact_hash,source_hash:snapshot.source_hash,
      compilation_errors:0,warnings:0,reviewed_warnings:0,binding_coverage:100,source_changed_bytes:0,
      unresolved_references:0,identifier_collisions:0,duplicate_bindings:0,native_alerts_isolated:true,
      effective_inputs_reviewed:true,signals_reviewed:true,
      cases:{sl:10,tp:10,native_and_bridge:5,both_touched:5,rejected:5,capped:5,buy:1,targeted_exit:1,duplicate_delivery:1},
      decision_match_percent:100,duplicate_ledger_effects:0,unrelated_payloads:0,level_difference_ticks:0,
      execution_model:{version:'paper-close-v1',price_tick:.01,quantity_step:.001,fee_bps:10,slippage_bps:1,
        risk_percent:1,data_profile:'closed-ohlcv-atr14-v1'},
      references:{tradingview:'synthetic-fixture-only',source_review:'synthetic-fixture-only',
        paper_fixture:'synthetic-fixture-only'}};
    await db.prepare('INSERT INTO pine_bridge_evidence VALUES(?,?,?,?,?)').run(deploymentId,snapshotHash,
      JSON.stringify(evidence),hash(canonical(evidence)),now);
    const times=[],bars=[],hashes=[];
    for(let time=SMALL_RUN_TEMPLATE.start_time;time<=SMALL_RUN_TEMPLATE.end_time;time+=MINUTE){
      const bar={time,open:'100',high:'101',low:'99',close:'100',volume:'1',atr14:'2',price_tick:'0.01',quantity_step:'0.001'};
      times.push(time);bars.push(JSON.stringify(bar));hashes.push(hash(canonical(bar)));
    }
    await db.query(`INSERT INTO pine_market_bars(broker,symbol,timeframe,bar_time,bar,provenance,content_hash)
      SELECT 'binance-global','BTCUSDT','1',t,bar::jsonb,$4::jsonb,digest
      FROM unnest($1::bigint[],$2::text[],$3::text[]) AS x(t,bar,digest)`,
      [times,bars,hashes,JSON.stringify({profile:'closed-ohlcv-atr14-v1',source:'synthetic fixture'})]);
    const service=new lib.QuantResearchService({pineService:pine,supportedSourceHash:hash(pineSource),foundation:true,
      datasetStore:new lib.ResearchDatasetStore({root:tmp})});
    const body={bot_id:bot,deployment_id:deploymentId,parameter_slots:f.slots,bridge_domains:f.bridge_domains,
      dataset:{start_time:SMALL_RUN_TEMPLATE.start_time,end_time:SMALL_RUN_TEMPLATE.end_time,
        warmup_bars:SMALL_RUN_TEMPLATE.warmup_bars},budget:SMALL_RUN_TEMPLATE.budget,seed:SMALL_RUN_TEMPLATE.seed,
      deadline_seconds:900};
    const queued=await db.transaction(()=>service.enqueue(owner,body,'template-'+randomUUID()));
    await db.query("UPDATE quant_foundation_jobs SET status='SUCCEEDED' WHERE job_id=$1",[queued.run_id]);
    await db.query("UPDATE quant_jobs SET status='NO_VALID_CANDIDATE',phase='COMPLETE' WHERE run_id=$1",[queued.run_id]);
    const row=(await db.query('SELECT contract,contract_hash FROM quant_jobs WHERE run_id=$1',[queued.run_id])).rows[0];
    // Control for the privacy check: the marker really is in the stored run.
    assert.ok(row.contract.source.includes(MARKER));
    assert.ok(lockHash===undefined||lockHash===row.contract.input_lock.lock_hash);
    lockHash=row.contract.input_lock.lock_hash;
    program=buildSmallRunProgram({testSourceHash:hash(pineSource)});
    if(ownBot)await otherRows(db,{...ids,jobId:queued.run_id,contractHash:row.contract_hash});
    // The grant script of the release, after the schema and the data, as an operator runs it.
    const grants=await fs.readFile(path.join(RELEASE,'scripts/grant-postgres-runtime.sql'),'utf8');
    await db.query(grants.replaceAll(":'runtime_role'","'"+ROLE+"'"));
    return {name,ids:{...ids,jobId:queued.run_id},templateHash:row.contract_hash};
  }finally{await db.close();}
}

/** Rows that the server holds beside the selected run: the failed first try of the same request, one ended job of
 * another kind with a settled or crashed I/O ledger, and the session of the Bot with its locked policy.
 */
async function otherRows(db,{owner,bot,jobId,contractHash}){
  const failed=randomUUID(),backfill=randomUUID(),now=Date.now();
  await db.query(`INSERT INTO quant_jobs(run_id,owner_id,bot_id,deployment_id,idempotency_key,submission_hash,
    contract_hash,contract,status,created_at,updated_at,deadline) SELECT $1,owner_id,bot_id,deployment_id,$2,
    submission_hash,contract_hash,contract,'QUEUED',created_at-60000,updated_at-60000,deadline-60000
    FROM quant_jobs WHERE run_id=$3`,[failed,'failed-'+randomUUID(),jobId]);
  await db.query(`INSERT INTO quant_foundation_jobs(job_id,owner_id,idempotency_key,contract,contract_hash,status,
    created_at,deadline_at) SELECT $1,owner_id,$2,contract,contract_hash,'CANCELLED',created_at-60000,deadline_at-60000
    FROM quant_foundation_jobs WHERE job_id=$3`,[failed,'research:'+failed,jobId]);
  await db.query('INSERT INTO quant_research_foundation VALUES($1,$2,$3)',[failed,failed,contractHash]);
  // The release freezes an ended run, so its link row is written first and the run ends after it.
  await db.query("UPDATE quant_jobs SET status='FAILED' WHERE run_id=$1",[failed]);
  await db.query(`INSERT INTO quant_foundation_jobs(job_id,owner_id,idempotency_key,contract,contract_hash,status,
    created_at,deadline_at) VALUES($1,$2,$3,$4,$5,'SUCCEEDED',$6,$7)`,[backfill,owner,'backfill-'+randomUUID(),
    JSON.stringify({version:'synthetic-backfill',kind:'BACKFILL'}),'d'.repeat(64),now-120000,now-60000]);
  await ledger(db,backfill,'CRASHED','STOP_PROVEN');
  await db.query(`INSERT INTO bot_sessions(user_id,state,run_id,locked_policy,initial_capital,started_at,stopped_at,
    updated_at) VALUES($1,'RUNNING',$2,$3,'{}',$4,NULL,$4)`,[bot,randomUUID(),JSON.stringify(policy),now]);
}

/** A private copy of one seed database with its own storage root and the environment of the research worker. */
async function world(source=main){
  const name='small_run_'+randomUUID().replaceAll('-','');
  await admin.query('CREATE DATABASE '+name+' TEMPLATE '+source.name);
  const db=new lib.PostgresDatabase({connectionString:databaseUrl(name),max:4});
  const root=await fs.mkdtemp(path.join(tmp,'root-'));
  await db.transaction(()=>lib.bindQuantStorage(db,root));
  const env={...process.env,PINE_BRIDGE_ENV:'staging',PAPER_TRADING:'true',QUANT_RESEARCH_ENABLED:'1',
    QUANT_RESEARCH_FOUNDATION_ENABLED:'1',DATABASE_URL:roleUrl(name),QUANT_STORAGE_LIMITS_FILE:limitsFile,
    QUANT_RESEARCH_DATASET_ROOT:root};
  for(const variable of ['NODE_TEST_CONTEXT','NODE_OPTIONS','NODE_ENV','PG_POOL_SIZE'])delete env[variable];
  let open=true;
  const value={name,db,root,env,ids:source.ids,templateHash:source.templateHash,close:async()=>{
    if(!open)return;
    open=false;
    await db.close();
    await admin.query('DROP DATABASE IF EXISTS '+name+' WITH (FORCE)');
  }};
  worlds.push(value);
  return value;
}

function input(mode,requestKey,{contractHash=null,templateContractHash=null}={}){
  const value=buildSmallRunInput({mode,requestKey,contractHash,engineHash,templateContractHash});
  if(value.template)Object.assign(value.template,{source_hash:lib.hash(pineSource),input_lock_hash:lockHash});
  return value;
}

function assertPrivate(target,text){
  const {ids}=target;
  for(const [label,value] of Object.entries({marker:MARKER,owner:ids.owner,bot:ids.bot,email:ids.email,
    deployment:ids.deploymentId,script_import:ids.importId,storage_root:target.root,database:target.name,
    database_role:ROLE,password:ROLE_PASSWORD,url:'postgres://',
    input_name:'emaFastInput',bridge_name:'atr_multiplier',script:'indicator('}))
    assert.ok(!text.includes(value),'private value in the output: '+label);
}

/** Runs one program text the way the server tool does. */
async function execute(target,text,argument,{env=target.env}={}){
  const child=spawn(process.execPath,['--input-type=module','-',typeof argument==='string'?argument:JSON.stringify(argument)],
    {cwd:RELEASE,env,stdio:['pipe','pipe','pipe'],windowsHide:true});
  let stdout='',stderr='';
  child.stdout.on('data',chunk=>{stdout+=chunk;});
  child.stderr.on('data',chunk=>{stderr+=chunk;});
  child.stdin.on('error',()=>{});
  const guard=setTimeout(()=>child.kill(),240000);
  const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  child.stdin.end(text);
  const code=await done;
  clearTimeout(guard);
  return {code,stdout,stderr};
}

/** One run of the program: exactly one canonical line with the fixed keys and no private value. */
async function run(target,argument,{text=program,env,exit,refusal,outcome}={}){
  const result=await execute(target,text,argument,{env});
  const lines=result.stdout.split('\n').filter(Boolean);
  assert.equal(lines.length,1,'one line expected, exit '+result.code+', stderr: '+result.stderr.slice(0,2000));
  const report=JSON.parse(lines[0]);
  assert.deepEqual(Object.keys(report).sort(),REPORT_KEYS);
  assert.equal(lines[0],lib.canonical(report));
  assert.equal(report.version,'small-run-report-v1');
  assertPrivate(target,result.stdout+result.stderr);
  const got={exit:result.code,refusal:report.refusal};
  if(exit!==undefined)assert.deepEqual(got,{exit,refusal:refusal??null},lines[0]);
  if(outcome!==undefined)assert.equal(report.outcome,outcome,lines[0]);
  assert.equal(report.ok,result.code===0);
  return report;
}

const withLimits=(limits,text=program)=>{
  const changed=text.replace(SMALL_RUN_MAIN,'await runSmallRunProgram({limits:'+JSON.stringify(limits)+'});\n');
  assert.notEqual(changed,text);
  return changed;
};
/** The library with a test main: planSmallRun as package 4 calls it, plus one SQL text after the PLAN transaction.
 * That text stands for another writer, so it runs as the schema owner: the runtime role may not write a bar.
 */
const planHarness=()=>program.replace(SMALL_RUN_MAIN,`
const deps=await openSmallRun();
const original=deps.db.transaction.bind(deps.db);
const writer=async()=>{
  const {PostgresDatabase}=await import('./src/postgres/db.js');
  const owner=new PostgresDatabase({connectionString:process.env.SMALL_RUN_TEST_OWNER_URL,max:1});
  try{await owner.query(process.env.SMALL_RUN_TEST_SQL);}finally{await owner.close();}
};
deps.db.transaction=async(work,options)=>{
  try{return await original(work,options);}
  finally{if(options?.isolation==='SERIALIZABLE'&&process.env.SMALL_RUN_TEST_SQL)await writer();}
};
const result=await planSmallRun(JSON.parse(process.argv[2]),deps);
const held=result.held&&{contract_hash:result.held.contract_hash,dataset_sha256:result.held.dataset_sha256,
  contract_version:result.held.contract.version,recomputed:deps.hash(deps.canonical(result.held.contract)),
  blocks:result.held.first_block.length,first:result.held.first_block[0]};
process.stdout.write(JSON.stringify({report:result.report,held})+'\\n');
await deps.close();
`);
async function harness(target,requestKey,sql){
  const result=await execute(target,planHarness(),input('PLAN',requestKey),
    {env:sql?{...target.env,SMALL_RUN_TEST_SQL:sql,SMALL_RUN_TEST_OWNER_URL:databaseUrl(target.name)}:target.env});
  assert.equal(result.code,0,result.stderr.slice(0,2000));
  assertPrivate(target,result.stdout+result.stderr);
  return JSON.parse(result.stdout);
}

/** Row count and content digest of every public table: a write anywhere changes it. */
async function fingerprint(target){
  const tables=(await target.db.query(`SELECT table_name FROM information_schema.tables
    WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`)).rows;
  const result={};
  for(const {table_name} of tables)result[table_name]=(await target.db.query(
    `SELECT count(*)::int n,md5(COALESCE(string_agg(t::text,'|' ORDER BY t::text),'')) digest FROM public."${table_name}" t`)).rows[0];
  return result;
}
async function unchanged(target,action){
  const earlier=await fingerprint(target);
  const value=await action();
  assert.deepEqual(await fingerprint(target),earlier,'the database changed');
  return value;
}
const count=async(target,sql)=>(await target.db.query('SELECT count(*)::int n FROM '+sql)).rows[0].n;
const jobCounts=async target=>[await count(target,'quant_jobs'),await count(target,'quant_foundation_jobs'),
  await count(target,'quant_research_foundation')];
/** The job, foundation and link rows of the main seed, plus n new jobs. */
const plus=n=>[2,3,2].map(rows=>rows+n);
const statuses=async(target,runId)=>(await target.db.query(`SELECT q.status job,f.status foundation FROM quant_jobs q
  JOIN quant_research_foundation r ON r.run_id=q.run_id JOIN quant_foundation_jobs f ON f.job_id=r.job_id
  WHERE q.run_id=$1`,[runId])).rows[0];

async function plannedHash(target,requestKey){
  return (await run(target,input('PLAN',requestKey),{exit:0,outcome:'PLANNED'})).contract_hash;
}
async function submit(target,requestKey,contractHash,options={}){
  return run(target,input('SUBMIT',requestKey,{contractHash}),{exit:0,...options});
}

/** A second session that holds the lock of one statement until release(). Default: the scheduler row. */
async function holdLock(target,sql='SELECT singleton FROM quant_foundation_scheduler FOR UPDATE'){
  let release,holding;
  const held=new Promise(resolve=>{holding=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  const holder=new lib.PostgresDatabase({connectionString:databaseUrl(target.name),max:1});
  const done=holder.transaction(async()=>{
    await holder.query("SET LOCAL idle_in_transaction_session_timeout=0");
    await holder.query(sql);
    holding();
    await gate;
  });
  await held;
  return async()=>{release();await done;await holder.close();};
}
async function waitForWaiter(db){
  for(let i=0;i<1800;i++){
    const {n}=(await db.query(`SELECT count(*)::int n FROM pg_locks WHERE relation='public.quant_foundation_scheduler'::regclass
      AND NOT granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`)).rows[0];
    if(n>0)return;
    await sleep(100);
  }
  assert.fail('the program never waited for the scheduler lock');
}
/** The real scheduler claim of a live worker, with a health probe that lasts 3 s after the program starts to wait. */
async function duringSlowProbe(target,action){
  const db=new lib.PostgresDatabase({connectionString:databaseUrl(target.name),max:2});
  let started;
  const inProbe=new Promise(resolve=>{started=resolve;});
  let probes=0;
  const scheduler=new lib.QuantFoundationScheduler({db,authorize:async()=>({ok:false}),health:async()=>{
    probes++;started();
    await waitForWaiter(db);
    await sleep(3000);
    return {ok:false};
  }});
  try{
    const claim=scheduler.claim('slow-probe-worker');
    await inProbe;
    const [value,claimed]=await Promise.all([action(),claim]);
    assert.equal(claimed,null);assert.equal(probes,1);
    return value;
  }finally{await db.close();}
}

check('PLAN rolls back a successful enqueue, changes no row and gives the same contract hash twice',async()=>{
  const target=await world(),requestKey=key();
  const first=await unchanged(target,()=>run(target,input('PLAN',requestKey),{exit:0,outcome:'PLANNED'}));
  assert.deepEqual(first.counts_after,first.counts_before);
  assert.deepEqual(first.counts_before,{audit:1,quant_foundation_jobs:3,quant_foundation_owners:1,quant_job_steps:0,
    quant_jobs:2,quant_research_chunks:0,quant_research_foundation:2});
  assert.equal(first.run_id,null);assert.equal(first.job_status,null);assert.equal(first.engine_hash,engineHash);
  assert.equal(first.input_lock_hash,lockHash);assert.match(first.contract_hash,/^[a-f0-9]{64}$/);
  assert.notEqual(first.contract_hash,target.templateHash);
  const {content_digest,dataset_sha256,...bars}=first.bars;
  assert.deepEqual(bars,{count:5250,first_time:SMALL_RUN_REQUEST.start_time,last_time:SMALL_RUN_REQUEST.end_time,gaps:0,
    hashes_equal:true,steps_equal:true});
  assert.match(content_digest,/^[a-f0-9]{64}$/);assert.match(dataset_sha256,/^[a-f0-9]{64}$/);
  const second=await unchanged(target,()=>run(target,
    input('PLAN',requestKey,{contractHash:first.contract_hash,templateContractHash:target.templateHash}),
    {exit:0,outcome:'PLANNED'}));
  assert.equal(second.contract_hash,first.contract_hash);
  assert.equal(second.bars.dataset_sha256,dataset_sha256);
  // What the start test of package 4 gets in memory, and only there.
  const {report,held}=await unchanged(target,()=>harness(target,requestKey));
  assert.equal(report.ok,true);
  assert.equal(held.contract_hash,first.contract_hash);assert.equal(held.recomputed,first.contract_hash);
  assert.equal(held.contract_version,'ql3a-research-job-v2');assert.equal(held.dataset_sha256,dataset_sha256);
  assert.equal(held.blocks,1000);
  assert.deepEqual(held.first,{time:SMALL_RUN_REQUEST.start_time,open:'100',high:'101',low:'99',close:'100',volume:'1',atr14:'2'});
  await target.close();
});

check('control: a copy of the program that returns normally from PLAN is caught, and it did write',async()=>{
  const target=await world();
  const broken=program.replace('    throw PLAN_ROLLBACK;\n','');
  assert.notEqual(broken,program);
  const earlier=await jobCounts(target);
  await run(target,input('PLAN',key()),{text:broken,exit:3,refusal:'SMALL_RUN_ROLLBACK_MISSING',outcome:'UNKNOWN'});
  assert.deepEqual(await jobCounts(target),earlier.map(n=>n+1),'the broken copy committed: the sentinel is what rolls back');
  await target.close();
});

check('SUBMIT writes only with the pinned hash; a repeated key gives the same job; READ and CANCEL',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  await unchanged(target,()=>run(target,input('SUBMIT',requestKey,{contractHash:ZERO}),
    {exit:2,refusal:'SMALL_RUN_CONTRACT_HASH_MISMATCH',outcome:'REFUSED'}));
  // The right contract hash with another engine hash: SUBMIT checks the engine itself, not only PLAN.
  await unchanged(target,()=>run(target,{...input('SUBMIT',requestKey,{contractHash}),engine_hash:ZERO},
    {exit:2,refusal:'SMALL_RUN_ENGINE_HASH_MISMATCH',outcome:'REFUSED'}));
  const submitted=await submit(target,requestKey,contractHash,{outcome:'SUBMITTED'});
  assert.equal(submitted.contract_hash,contractHash);assert.equal(submitted.job_status,'QUEUED');
  assert.equal(submitted.foundation_status,'QUEUED');assert.equal(submitted.confirmed_by_read,false);
  assert.deepEqual(await jobCounts(target),plus(1));
  assert.deepEqual(await statuses(target,submitted.run_id),{job:'QUEUED',foundation:'QUEUED'});

  const repeated=await unchanged(target,()=>submit(target,requestKey,contractHash,{outcome:'EXISTING'}));
  assert.equal(repeated.run_id,submitted.run_id);
  await unchanged(target,()=>run(target,input('SUBMIT',requestKey,{contractHash:ZERO}),
    {exit:2,refusal:'SMALL_RUN_CONTRACT_HASH_MISMATCH'}));
  const otherBody=input('SUBMIT',requestKey,{contractHash});
  otherBody.request.end_time-=MINUTE;
  await unchanged(target,()=>run(target,otherBody,{exit:2,refusal:'IDEMPOTENCY_CONFLICT'}));
  await unchanged(target,()=>run(target,input('PLAN',requestKey),{exit:2,refusal:'SMALL_RUN_KEY_USED'}));
  const otherKey=key();
  await unchanged(target,()=>run(target,input('PLAN',otherKey),{exit:2,refusal:'SMALL_RUN_NOT_IDLE'}));
  await unchanged(target,()=>run(target,input('SUBMIT',otherKey,{contractHash}),{exit:2,refusal:'SMALL_RUN_NOT_IDLE'}));

  const found=await unchanged(target,()=>run(target,input('READ',requestKey,{contractHash}),{exit:0,outcome:'FOUND'}));
  assert.equal(found.run_id,submitted.run_id);assert.equal(found.job_status,'QUEUED');
  assert.equal(found.engine_hash,engineHash);assert.equal(found.input_lock_hash,lockHash);
  await unchanged(target,()=>run(target,input('READ',requestKey,{contractHash:ZERO}),
    {exit:3,refusal:'SMALL_RUN_CONTRACT_HASH_MISMATCH',outcome:'UNKNOWN'}));
  await unchanged(target,()=>run(target,input('READ',otherKey,{contractHash}),{exit:2,refusal:'SMALL_RUN_JOB_NOT_FOUND'}));
  await unchanged(target,()=>run(target,input('CANCEL',otherKey,{contractHash}),{exit:2,refusal:'SMALL_RUN_JOB_NOT_FOUND'}));
  await unchanged(target,()=>run(target,input('CANCEL',requestKey,{contractHash:ZERO}),
    {exit:2,refusal:'SMALL_RUN_JOB_NOT_FOUND'}));

  const cancelled=await run(target,input('CANCEL',requestKey,{contractHash}),{exit:0,outcome:'CANCELLED'});
  assert.equal(cancelled.run_id,submitted.run_id);assert.equal(cancelled.job_status,'CANCELLED');
  assert.equal(cancelled.foundation_status,'CANCELLED');
  assert.deepEqual(await statuses(target,submitted.run_id),{job:'CANCELLED',foundation:'CANCELLED'});
  assert.equal(await count(target,"audit WHERE event='quant.research.cancelled'"),1);
  const again=await unchanged(target,()=>run(target,input('CANCEL',requestKey,{contractHash}),
    {exit:0,outcome:'ALREADY_FINAL'}));
  assert.equal(again.job_status,'CANCELLED');
  // A repeated SUBMIT of an ended job still gives that job and writes nothing.
  const late=await unchanged(target,()=>submit(target,requestKey,contractHash,{outcome:'EXISTING'}));
  assert.equal(late.job_status,'CANCELLED');
  await target.close();
});

check('a key that another job holds makes no second job',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  const other=(await new lib.Store(target.db).createUser({email:randomUUID()+'@example.test',passwordHash:'fixture',role:'ADMIN'})).id;
  const copy=()=>target.db.query(`INSERT INTO quant_jobs(run_id,owner_id,bot_id,deployment_id,idempotency_key,submission_hash,
    contract_hash,contract,status,created_at,updated_at,deadline) SELECT $1,$2,$2,deployment_id,$3,submission_hash,
    contract_hash,contract,'CANCELLED',created_at,updated_at,deadline FROM quant_jobs WHERE status='NO_VALID_CANDIDATE'`,
    [randomUUID(),other,requestKey]);
  await copy();
  await unchanged(target,()=>run(target,input('SUBMIT',requestKey,{contractHash}),{exit:2,refusal:'IDEMPOTENCY_CONFLICT'}));
  const second=(await new lib.Store(target.db).createUser({email:randomUUID()+'@example.test',passwordHash:'fixture',role:'ADMIN'})).id;
  await target.db.query(`INSERT INTO quant_jobs(run_id,owner_id,bot_id,deployment_id,idempotency_key,submission_hash,
    contract_hash,contract,status,created_at,updated_at,deadline) SELECT $1,$2,$2,deployment_id,idempotency_key,
    submission_hash,contract_hash,contract,status,created_at,updated_at,deadline FROM quant_jobs
    WHERE idempotency_key=$3`,[randomUUID(),second,requestKey]);
  await unchanged(target,()=>run(target,input('SUBMIT',requestKey,{contractHash}),
    {exit:2,refusal:'SMALL_RUN_KEY_AMBIGUOUS'}));
  // CANCEL with the hash that both rows hold cannot name one job.
  await unchanged(target,()=>run(target,input('CANCEL',requestKey,{contractHash:target.templateHash}),
    {exit:2,refusal:'SMALL_RUN_KEY_AMBIGUOUS',outcome:'REFUSED'}));
  await target.close();
});

/** A trigger that raises one SQLSTATE for the first `times` inserts of a job. A sequence counts the tries. */
async function failInserts(target,{times,sqlstate,atCommit}){
  await target.db.query('DROP TRIGGER IF EXISTS forced_fault ON quant_jobs');
  await target.db.query('DROP SEQUENCE IF EXISTS forced_tries');
  await target.db.query('CREATE SEQUENCE forced_tries');
  // The trigger runs with the rights of the runtime role, and this sequence is newer than its grants.
  await target.db.query('GRANT USAGE ON SEQUENCE forced_tries TO '+ROLE);
  await target.db.query(`CREATE OR REPLACE FUNCTION forced_fault() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('forced_tries') <= TG_ARGV[0]::int THEN
        RAISE EXCEPTION '${MARKER} forced fault' USING ERRCODE = TG_ARGV[1];
      END IF;
      RETURN NEW;
    END $$`);
  await target.db.query((atCommit?
    'CREATE CONSTRAINT TRIGGER forced_fault AFTER INSERT ON quant_jobs DEFERRABLE INITIALLY DEFERRED':
    'CREATE TRIGGER forced_fault BEFORE INSERT ON quant_jobs')+
    ` FOR EACH ROW EXECUTE FUNCTION forced_fault('${times}','${sqlstate}')`);
}
const tries=async target=>(await target.db.query('SELECT CASE WHEN is_called THEN last_value ELSE 0 END n FROM forced_tries')).rows[0].n;

check('a new try only on 40001 and 40P01, at most twice, also at COMMIT',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);

  await failInserts(target,{times:2,sqlstate:'40001',atCommit:false});
  const planned=await run(target,input('PLAN',requestKey),{exit:0});
  assert.equal(planned.retries.serialization,2);assert.equal(Number(await tries(target)),3);
  assert.equal(planned.contract_hash,contractHash);

  await failInserts(target,{times:9,sqlstate:'40001',atCommit:false});
  const exhausted=await run(target,input('PLAN',requestKey),{exit:2,refusal:'SMALL_RUN_FAILED'});
  assert.equal(exhausted.sqlstate,'40001');assert.equal(Number(await tries(target)),3);

  await failInserts(target,{times:9,sqlstate:'23514',atCommit:false});
  const other=await run(target,input('SUBMIT',requestKey,{contractHash}),{exit:2,refusal:'SMALL_RUN_FAILED'});
  assert.equal(other.sqlstate,'23514');assert.equal(Number(await tries(target)),1,'no new try for another code');

  await failInserts(target,{times:9,sqlstate:'40P01',atCommit:true});
  const atCommit=await run(target,input('SUBMIT',requestKey,{contractHash}),{exit:3,refusal:'SMALL_RUN_FAILED'});
  assert.equal(atCommit.sqlstate,'40P01');assert.equal(Number(await tries(target)),3);
  assert.equal(atCommit.run_id,null);
  assert.deepEqual(await jobCounts(target),plus(0));

  await failInserts(target,{times:2,sqlstate:'40001',atCommit:true});
  const submitted=await submit(target,requestKey,contractHash,{outcome:'SUBMITTED'});
  assert.equal(submitted.retries.serialization,2);assert.equal(Number(await tries(target)),3);
  assert.equal(submitted.confirmed_by_read,false);
  assert.deepEqual(await jobCounts(target),plus(1));
  await target.close();
});

check('a scheduler lock that a live worker holds during a 3 s probe: PLAN, SUBMIT and CANCEL succeed, one job',async()=>{
  const target=await world(),requestKey=key();
  const planned=await duringSlowProbe(target,()=>run(target,input('PLAN',requestKey),{exit:0,outcome:'PLANNED'}));
  assert.ok(planned.retries.lock>=1,'PLAN met the lock');
  const submitted=await duringSlowProbe(target,()=>submit(target,requestKey,planned.contract_hash,{outcome:'SUBMITTED'}));
  assert.ok(submitted.retries.lock>=1,'SUBMIT met the lock');
  const cancelled=await duringSlowProbe(target,()=>run(target,
    input('CANCEL',requestKey,{contractHash:planned.contract_hash}),{exit:0,outcome:'CANCELLED'}));
  assert.ok(cancelled.retries.lock>=1,'CANCEL met the lock');
  assert.deepEqual(await jobCounts(target),plus(1));
  assert.deepEqual(await statuses(target,submitted.run_id),{job:'CANCELLED',foundation:'CANCELLED'});
  await target.close();
});

check('a lock that is held longer than the limit ends in SMALL_RUN_LOCK_TIMEOUT within the limit',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  await submit(target,requestKey,contractHash);
  const release=await holdLock(target);
  try{
    await unchanged(target,async()=>{
      const short=withLimits({lockTotalMs:3000,cancelLockTotalMs:3000});
      for(const [mode,exit] of [['PLAN',2],['SUBMIT',2],['CANCEL',2],['READ',3]]){
        const report=await run(target,input(mode,mode==='PLAN'?key():requestKey,{contractHash}),
          {text:short,exit,refusal:'SMALL_RUN_LOCK_TIMEOUT'});
        assert.ok(report.retries.lock<=1,mode+' stopped at the limit');
        assert.equal(report.sqlstate,null);
      }
      // The time of the PLAN step alone, without the start of node and of the connections.
      const result=await execute(target,planHarness().replace('await openSmallRun()','await openSmallRun({limits:{lockTotalMs:3000}})'),
        input('PLAN',key()));
      const {report,held}=JSON.parse(result.stdout);
      assert.equal(report.refusal,'SMALL_RUN_LOCK_TIMEOUT');assert.equal(held,null);
      assert.ok(report.elapsed_ms>=1000&&report.elapsed_ms<8000,'elapsed '+report.elapsed_ms);
    });
    // The process limit ends a run that would wait longer.
    await unchanged(target,()=>run(target,input('PLAN',key()),{text:withLimits({processMs:{PLAN:6000}}),
      exit:3,refusal:'SMALL_RUN_TIME_LIMIT',outcome:'UNKNOWN'}));
  }finally{await release();}
  await target.close();
});

check('a lost maintenance lock ends the process and still gives one line',async()=>{
  const target=await world();
  const release=await holdLock(target);
  try{
    const running=run(target,input('PLAN',key()),{exit:3,refusal:'SMALL_RUN_FAILED',outcome:'UNKNOWN'});
    await waitForWaiter(target.db);
    const {rows}=await target.db.query(`SELECT pg_terminate_backend(pid) ended FROM pg_locks WHERE locktype='advisory'
      AND mode='ShareLock' AND granted AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`);
    assert.equal(rows.length,1);
    await running;
  }finally{await release();}
  await target.close();
});

/** A local relay to the server that loses one COMMIT: 'answer' = the server commits, the client never learns it;
 * 'request' = the server never gets the COMMIT and keeps the session until its own time limit ends it.
 */
async function relay(target,{lose,thenUnreadable=false,beforeDrop=null}){
  const server=new URL(target.env.DATABASE_URL);
  let pending=lose,refusing=false,lost=0,hook=null;
  const sockets=new Set();
  const listener=net.createServer(client=>{
    if(refusing){client.destroy();return;}
    const upstream=net.connect(Number(server.port),server.hostname);
    sockets.add(client);sockets.add(upstream);
    let dropAnswer=false,abandoned=false;
    client.on('error',()=>{});upstream.on('error',()=>{});
    client.on('data',chunk=>{
      if(abandoned)return;
      if(pending&&chunk.includes(Buffer.from('COMMIT\0'))){
        const kind=pending;pending=null;lost++;
        if(kind==='request'){
          abandoned=true;refusing=thenUnreadable;
          // beforeDrop changes rows while the old session is still open and before the client learns of the loss.
          if(beforeDrop)hook=beforeDrop().then(()=>null,error=>error).then(error=>{client.destroy();return error;});
          else client.destroy();
          return;
        }
        dropAnswer=true;
      }
      upstream.write(chunk);
    });
    upstream.on('data',chunk=>{
      if(!dropAnswer){client.write(chunk);return;}
      refusing=thenUnreadable;client.destroy();upstream.end();
    });
    client.on('close',()=>{if(!abandoned)upstream.end();});
    upstream.on('close',()=>client.destroy());
  });
  await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const url=new URL(server);url.port=String(listener.address().port);
  return {env:{...target.env,DATABASE_URL:url.toString()},lost:()=>lost,hook:()=>hook,close:async()=>{
    for(const socket of sockets)socket.destroy();
    await new Promise(resolve=>listener.close(resolve));
  }};
}

check('a lost commit answer: SUBMIT reads the same key and never submits again',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  const line=await relay(target,{lose:'answer'});
  try{
    const report=await run(target,input('SUBMIT',requestKey,{contractHash}),{env:line.env,exit:0,outcome:'SUBMITTED'});
    assert.equal(line.lost(),1);assert.equal(report.confirmed_by_read,true);
    assert.equal(report.job_status,'QUEUED');assert.equal(report.foundation_status,'QUEUED');
    assert.equal(report.contract_hash,contractHash);
    assert.deepEqual(await jobCounts(target),plus(1));
    assert.equal(await count(target,"audit WHERE event='quant.research.queued'"),2);
  }finally{await line.close();}
  await target.close();
});

check('a lost commit answer of a repeated SUBMIT: the job existed before, so EXISTING',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  const first=await submit(target,requestKey,contractHash,{outcome:'SUBMITTED'});
  const line=await relay(target,{lose:'answer'});
  try{
    const report=await unchanged(target,()=>run(target,input('SUBMIT',requestKey,{contractHash}),
      {env:line.env,exit:0,outcome:'EXISTING'}));
    assert.equal(line.lost(),1);assert.equal(report.confirmed_by_read,true);
    assert.equal(report.run_id,first.run_id);
  }finally{await line.close();}
  await target.close();
});

check('a COMMIT that never arrived: the read waits for the old session and reports NOT_STORED',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  const line=await relay(target,{lose:'request'});
  try{
    const report=await unchanged(target,()=>run(target,input('SUBMIT',requestKey,{contractHash}),
      {env:line.env,exit:2,refusal:'SMALL_RUN_NOT_STORED',outcome:'REFUSED'}));
    assert.equal(line.lost(),1);
    assert.ok(report.retries.lock>=1,'the old session still held the lock');
    assert.equal(report.run_id,null);
  }finally{await line.close();}
  await target.close();
});

check('a lost commit and a foreign job under the key: OUTCOME_UNKNOWN, never SUBMITTED',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  const other=(await new lib.Store(target.db).createUser({email:randomUUID()+'@example.test',passwordHash:'fixture',role:'ADMIN'})).id;
  // The COMMIT never arrives, and before the program reads again a job with another contract hash holds the key.
  const line=await relay(target,{lose:'request',beforeDrop:()=>target.db.query(`INSERT INTO quant_jobs(run_id,owner_id,
    bot_id,deployment_id,idempotency_key,submission_hash,contract_hash,contract,status,created_at,updated_at,deadline)
    SELECT $1,$2,$2,deployment_id,$3,submission_hash,contract_hash,contract,'CANCELLED',created_at,updated_at,deadline
    FROM quant_jobs WHERE status='NO_VALID_CANDIDATE'`,[randomUUID(),other,requestKey])});
  try{
    const report=await run(target,input('SUBMIT',requestKey,{contractHash}),
      {env:line.env,exit:3,refusal:'SMALL_RUN_OUTCOME_UNKNOWN',outcome:'UNKNOWN'});
    assert.equal(line.lost(),1);assert.equal(await line.hook(),null);
    assert.equal(report.run_id,null);assert.equal(report.confirmed_by_read,false);
    assert.deepEqual(await jobCounts(target),[3,3,2],'only the foreign row is new');
  }finally{await line.close();}
  await target.close();
});

check('a lost answer and no later read: OUTCOME_UNKNOWN; a fault at COMMIT of another kind is read, not repeated',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  await failInserts(target,{times:9,sqlstate:'23514',atCommit:true});
  await run(target,input('SUBMIT',requestKey,{contractHash}),{exit:2,refusal:'SMALL_RUN_NOT_STORED'});
  assert.equal(Number(await tries(target)),1,'never a second submit');
  assert.deepEqual(await jobCounts(target),plus(0));
  await target.db.query('DROP TRIGGER forced_fault ON quant_jobs');

  const line=await relay(target,{lose:'answer',thenUnreadable:true});
  try{
    await run(target,input('SUBMIT',requestKey,{contractHash}),
      {env:line.env,exit:3,refusal:'SMALL_RUN_OUTCOME_UNKNOWN',outcome:'UNKNOWN'});
    assert.deepEqual(await jobCounts(target),plus(1));
  }finally{await line.close();}
  // The caller then uses READ.
  await run(target,input('READ',requestKey,{contractHash}),{exit:0,outcome:'FOUND'});
  await target.close();
});

check('CANCEL with a lost commit answer: once more, and a final job is not changed again',async()=>{
  for(const lose of ['answer','request']){
    const target=await world(),requestKey=key();
    const contractHash=await plannedHash(target,requestKey);
    const submitted=await submit(target,requestKey,contractHash);
    const line=await relay(target,{lose});
    try{
      const report=await run(target,input('CANCEL',requestKey,{contractHash}),{env:line.env,exit:0,outcome:'CANCELLED'});
      assert.equal(line.lost(),1);assert.equal(report.run_id,submitted.run_id);
      assert.deepEqual(await statuses(target,submitted.run_id),{job:'CANCELLED',foundation:'CANCELLED'});
      assert.equal(await count(target,"audit WHERE event='quant.research.cancelled'"),1,lose);
    }finally{await line.close();}
    await target.close();
  }
});

check('CANCEL with a lost commit answer and no second try: UNKNOWN, never REFUSED',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  const submitted=await submit(target,requestKey,contractHash);
  const line=await relay(target,{lose:'answer',thenUnreadable:true});
  try{
    const report=await run(target,input('CANCEL',requestKey,{contractHash}),{env:line.env,outcome:'UNKNOWN'});
    assert.equal(line.lost(),1);assert.notEqual(report.refusal,null);
    // The cancel did take effect, so an answer like "refused, nothing written" would be wrong.
    assert.deepEqual(await statuses(target,submitted.run_id),{job:'CANCELLED',foundation:'CANCELLED'});
  }finally{await line.close();}
  await run(target,input('CANCEL',requestKey,{contractHash}),{exit:0,outcome:'ALREADY_FINAL'});
  await target.close();
});

check('CANCEL of a running job: final only when the worker has stopped',async()=>{
  const target=await world();
  const db=new lib.PostgresDatabase({connectionString:databaseUrl(target.name),max:4});
  const scheduler=new lib.QuantFoundationScheduler({db,authorize:async()=>({ok:true}),health:async()=>({ok:true})});
  try{
    const first=key();
    const contractHash=await plannedHash(target,first);
    await submit(target,first,contractHash);
    const job=await scheduler.claim('running-worker');
    assert.equal(job.status,'RUNNING');
    await target.db.query("UPDATE quant_jobs SET status='RUNNING' WHERE run_id=$1",[job.job_id]);
    const open=await run(target,input('CANCEL',first,{contractHash}),
      {text:withLimits({cancelFinalMs:2000}),exit:3,refusal:'SMALL_RUN_CANCEL_NOT_FINAL',outcome:'UNKNOWN'});
    assert.equal(open.job_status,'CANCELLED');assert.equal(open.foundation_status,'STOPPING');
    await scheduler.acknowledgeStopped(job.job_id,job.lease_token);
    await unchanged(target,()=>run(target,input('CANCEL',first,{contractHash}),{exit:0,outcome:'ALREADY_FINAL'}));

    const second=key();
    await submit(target,second,contractHash);
    const running=await scheduler.claim('running-worker');
    await target.db.query("UPDATE quant_jobs SET status='RUNNING' WHERE run_id=$1",[running.job_id]);
    const cancel=run(target,input('CANCEL',second,{contractHash}),{exit:0,outcome:'CANCELLED'});
    // The worker sees the stop request and acknowledges while CANCEL reads each second.
    for(let i=0;i<1800&&(await statuses(target,running.job_id)).foundation!=='STOPPING';i++)await sleep(100);
    await sleep(1500);
    await scheduler.acknowledgeStopped(running.job_id,running.lease_token);
    const report=await cancel;
    assert.equal(report.run_id,running.job_id);assert.equal(report.foundation_status,'CANCELLED');
  }finally{await db.close();}
  await target.close();
});

/** Changes one bar of the request range and stores the matching hash, as a consistent but changed row. */
async function changedBarSql(target,change){
  const time=SMALL_RUN_REQUEST.start_time+2000*MINUTE;
  const {bar}=(await target.db.query('SELECT bar FROM pine_market_bars WHERE bar_time=$1',[time])).rows[0];
  const next={...bar,...change};
  return "UPDATE pine_market_bars SET bar='"+JSON.stringify(next)+"'::jsonb,content_hash='"+
    lib.hash(lib.canonical(next))+"' WHERE bar_time="+time;
}
/** Capital of zero that the deployment snapshot, its evidence and the current funding all agree on. */
async function removeCapital(target){
  const {hash,canonical}=lib,store=new lib.Store(target.db),{ids}=target;
  await target.db.query(`INSERT INTO paper_funding(user_id,broker,at,equity_delta,cash_delta,kind)
    VALUES($1,'binance-global',$2,-1000,-1000,'CONFIGURATION')`,[ids.bot,Date.now()]);
  const {snapshot}=(await target.db.query('SELECT snapshot FROM pine_deployments WHERE deployment_id=$1',[ids.deploymentId])).rows[0];
  snapshot.capital=await store.paperAccounts(ids.bot);
  snapshot.funding_cutoff=(await target.db.query('SELECT max(id) n FROM paper_funding WHERE user_id=$1',[ids.bot])).rows[0].n;
  const snapshotHash=hash(canonical(snapshot));
  await target.db.query('UPDATE pine_deployments SET snapshot=$2,snapshot_hash=$3 WHERE deployment_id=$1',
    [ids.deploymentId,JSON.stringify(snapshot),snapshotHash]);
  const {evidence}=(await target.db.query('SELECT evidence FROM pine_bridge_evidence WHERE deployment_id=$1',[ids.deploymentId])).rows[0];
  evidence.snapshot_hash=snapshotHash;
  await target.db.query('UPDATE pine_bridge_evidence SET snapshot_hash=$2,evidence=$3,evidence_hash=$4 WHERE deployment_id=$1',
    [ids.deploymentId,snapshotHash,JSON.stringify(evidence),hash(canonical(evidence))]);
}
const funding=(target,delta)=>target.db.query(`INSERT INTO paper_funding(user_id,broker,at,equity_delta,cash_delta,kind)
  VALUES($1,'binance-global',$2,$3,$3,'CONFIGURATION')`,[target.ids.bot,Date.now(),delta]);
const middle=SMALL_RUN_REQUEST.start_time+1000*MINUTE;

const refusals=[
  ['a Bot that is not READY','RESEARCH_DEPLOYMENT_NOT_READY',t=>t.db.query("UPDATE pine_deployments SET state='EXIT_ONLY'")],
  ['a Bot or owner that is not active','NOT_FOUND',t=>t.db.query("UPDATE users SET status='DISABLED'")],
  ['a Bot that alone is not active','NOT_FOUND',
    t=>t.db.query("UPDATE users SET status='DISABLED' WHERE id=$1",[t.ids.bot])],
  ['no deployment evidence','BRIDGE_EXECUTION_EVIDENCE_REQUIRED',t=>t.db.query('DELETE FROM pine_bridge_evidence')],
  ['a changed membership','STALE_MEMBERSHIP',t=>t.db.query('UPDATE pine_memberships SET connected=FALSE')],
  // With a session the locked policy counts; without one the saved risk profile counts.
  ['a changed locked policy','STALE_POLICY',t=>t.db.query('UPDATE bot_sessions SET locked_policy=$1',
    [JSON.stringify({...policy,maxTradesPerDay:policy.maxTradesPerDay+1})])],
  ['a changed risk profile without a session','STALE_POLICY',async t=>{
    await t.db.query('DELETE FROM bot_sessions');
    await new lib.Store(t.db).setRisk(t.ids.bot,{...policy,maxTradesPerDay:policy.maxTradesPerDay+1});
  }],
  ['changed capital','STALE_CAPITAL',t=>funding(t,5)],
  ['a new funding row with equal capital','STALE_CAPITAL',t=>funding(t,0)],
  ['no capital','RESEARCH_CAPITAL_REQUIRED',removeCapital],
  ['a missing bar','INSUFFICIENT_OR_GAPPED_RESEARCH_DATASET',
    t=>t.db.query('DELETE FROM pine_market_bars WHERE bar_time=$1',[middle])],
  ['a bar of another data profile','VERIFIED_MARKET_DATA_REQUIRED',
    t=>t.db.query(`UPDATE pine_market_bars SET provenance='{"profile":"other"}' WHERE bar_time=$1`,[middle])],
  // Only the bar check of PLAN reads the bars themselves (C6). The fourth value is what SUBMIT with the pinned hash
  // says instead; null: the contract holds the stored hashes only, so SUBMIT cannot see this change.
  ['a bar that does not fit its hash','VERIFIED_MARKET_DATA_REQUIRED',
    t=>t.db.query(`UPDATE pine_market_bars SET bar=jsonb_set(bar,'{close}','"100.5"') WHERE bar_time=$1`,[middle]),null],
  ['a bad bar with its own hash','VERIFIED_MARKET_DATA_REQUIRED',async t=>t.db.query(await changedBarSql(t,{high:'98'})),
    'SMALL_RUN_CONTRACT_HASH_MISMATCH'],
  ['a wrong price step','MARKET_METADATA_MISMATCH',async t=>t.db.query(await changedBarSql(t,{price_tick:'0.02'})),
    'SMALL_RUN_CONTRACT_HASH_MISMATCH'],
  ['a wrong quantity step','MARKET_METADATA_MISMATCH',async t=>t.db.query(await changedBarSql(t,{quantity_step:'0.002'})),
    'SMALL_RUN_CONTRACT_HASH_MISMATCH'],
  ['the wrong executor mode','RESEARCH_EXECUTOR_MODE_MISMATCH',
    t=>t.db.query("UPDATE quant_research_executor_mode SET mode='LEGACY'")],
  ['the wrong storage owner','STORAGE_DATABASE_BINDING_MISMATCH',async t=>{
    const file=path.join(t.root,'.database-owner.json');
    const marker=JSON.parse(await fs.readFile(file,'utf8'));
    await fs.writeFile(file,lib.canonical({...marker,store_id:randomUUID()}));
  }],
  ['a missing table','SMALL_RUN_SCHEMA_REQUIRED',t=>t.db.query('DROP TABLE quant_io_launches CASCADE')],
  ['two stored runs that fit the selector','SMALL_RUN_TEMPLATE_AMBIGUOUS',t=>t.db.query(`INSERT INTO quant_jobs(run_id,
    owner_id,bot_id,deployment_id,idempotency_key,submission_hash,contract_hash,contract,status,created_at,updated_at,deadline)
    SELECT $1,owner_id,bot_id,deployment_id,$2,submission_hash,contract_hash,contract,status,created_at,updated_at,deadline
    FROM quant_jobs WHERE status='NO_VALID_CANDIDATE'`,[randomUUID(),'second-'+randomUUID()])]
];

check('each refusal of a changed server state writes nothing, in PLAN or SUBMIT',async()=>{
  const clean=await world();
  const contractHash=await plannedHash(clean,key());
  await clean.close();
  for(const [index,[label,refusal,change,submitRefusal]] of refusals.entries()){
    const target=await world();
    await change(target);
    // A bar check case: PLAN as in PREP (no pinned hash yet), then SUBMIT when it can see the change.
    const runs=submitRefusal===undefined?[[index%2?'SUBMIT':'PLAN',contractHash,refusal]]:
      [['PLAN',null,refusal],...(submitRefusal?[['SUBMIT',contractHash,submitRefusal]]:[])];
    for(const [mode,pinned,expected] of runs)
      await unchanged(target,()=>run(target,input(mode,key(),{contractHash:pinned}),
        {exit:2,refusal:expected,outcome:'REFUSED'}))
        .catch(error=>{error.message=label+' ('+mode+'): '+error.message;throw error;});
    await target.close();
  }
});

check('the idle gate: every open job, launch or I/O operation refuses; ended ones do not',async()=>{
  const gates={
    'a queued research job':t=>t.db.query(`INSERT INTO quant_jobs(run_id,owner_id,bot_id,deployment_id,idempotency_key,
      submission_hash,contract_hash,contract,status,created_at,updated_at,deadline) SELECT $1,owner_id,bot_id,deployment_id,
      $2,submission_hash,contract_hash,contract,'QUEUED',created_at,updated_at,deadline FROM quant_jobs
      WHERE status='NO_VALID_CANDIDATE'`,[randomUUID(),'open-'+randomUUID()]),
    'a paused foundation job':t=>t.db.query(`INSERT INTO quant_foundation_jobs(job_id,owner_id,idempotency_key,contract,
      contract_hash,status,created_at,deadline_at) SELECT $1,owner_id,$2,contract,contract_hash,'PAUSED',created_at,deadline_at
      FROM quant_foundation_jobs WHERE job_id=$3`,[randomUUID(),'open-'+randomUUID(),t.ids.jobId]),
    'a launch that is not stopped':t=>ledger(t.db,t.ids.jobId,'SETTLED','RELEASED'),
    'an I/O operation that is not settled':t=>ledger(t.db,t.ids.jobId,'ACTIVE','STOP_PROVEN')
  };
  for(const [label,change] of Object.entries(gates)){
    const target=await world();
    await change(target);
    await unchanged(target,()=>run(target,input('PLAN',key()),{exit:2,refusal:'SMALL_RUN_NOT_IDLE'}))
      .catch(error=>{error.message=label+': '+error.message;throw error;});
    await target.close();
  }
  // Control: the same rows in an ended state do not stop the run. The seed already holds a CRASHED operation.
  const target=await world();
  await ledger(target.db,target.ids.jobId,'SETTLED','STOP_PROVEN');
  await run(target,input('PLAN',key()),{exit:0,outcome:'PLANNED'});
  await target.close();
});
async function ledger(db,job_id,operation,launch){
  const lease=randomUUID(),policyHash='a'.repeat(64);
  const state={job_id,policy_hash:policyHash,lease_token:lease,revision:0,operations:[{operation_id:'one',status:operation}]};
  await db.query('INSERT INTO quant_io_ledgers VALUES($1,$2,$3,0,$4,$5)',
    [job_id,policyHash,lease,JSON.stringify(state),'b'.repeat(64)]);
  await db.query('INSERT INTO quant_io_launches VALUES($1,$2,$3,$4,$5,$6,1)',
    [job_id,'one',lease,'unit-'+randomUUID(),'c'.repeat(64),launch]);
}

check('control: the program runs as the runtime role of the release; without UPDATE on the scheduler it gets 42501',async()=>{
  const target=await world();
  assert.equal(new URL(target.env.DATABASE_URL).username,ROLE);
  const role=(await target.db.query('SELECT rolsuper,rolcreatedb,rolcreaterole FROM pg_roles WHERE rolname=$1',[ROLE])).rows[0];
  assert.deepEqual(role,{rolsuper:false,rolcreatedb:false,rolcreaterole:false});
  const may=async()=>(await target.db.query(
    "SELECT has_table_privilege($1,'public.quant_foundation_scheduler','UPDATE') v",[ROLE])).rows[0].v;
  assert.equal(await may(),true);
  await target.db.query('REVOKE UPDATE ON quant_foundation_scheduler FROM '+ROLE);
  assert.equal(await may(),false);
  const report=await unchanged(target,()=>run(target,input('PLAN',key()),{exit:2,refusal:'SMALL_RUN_FAILED'}));
  assert.equal(report.sqlstate,'42501');
  await target.close();
});

check('a held maintenance lock and a pool of one connection have their own codes',async()=>{
  const target=await world(),requestKey=key();
  const release=await holdLock(target,"SELECT pg_advisory_xact_lock(hashtextextended('robot:maintenance',0))");
  try{
    await unchanged(target,async()=>{
      await run(target,input('PLAN',requestKey),{exit:2,refusal:'SMALL_RUN_MAINTENANCE',outcome:'REFUSED'});
      await run(target,input('READ',requestKey,{contractHash:ZERO}),{exit:3,refusal:'SMALL_RUN_MAINTENANCE'});
    });
  }finally{await release();}
  await unchanged(target,()=>run(target,input('PLAN',requestKey),
    {env:{...target.env,PG_POOL_SIZE:'1'},exit:2,refusal:'SMALL_RUN_ENVIRONMENT'}));
  await target.close();
});

check('the deadline of a new job is checked on its own: another stored value refuses and writes nothing',async()=>{
  const target=await world();
  const contractHash=await plannedHash(target,key());
  // The input rule, on the server as for the caller.
  const short=input('SUBMIT',key(),{contractHash});
  short.request.deadline_seconds=60;
  await unchanged(target,()=>run(target,short,{exit:2,refusal:'SMALL_RUN_INPUT_INVALID'}));
  // The read back: a server that stores another value than the program asked for. The contract hash stays the same.
  const changes=[
    [['quant_jobs','NEW.deadline=NEW.created_at+60000'],['quant_foundation_jobs','NEW.deadline_at=NEW.created_at+60000']],
    [['quant_foundation_jobs','NEW.deadline_at=NEW.created_at+60000']],
    [['quant_foundation_jobs',"NEW.contract=jsonb_set(NEW.contract,'{budget,max_runtime_ms}','60000')"]]
  ];
  for(const change of changes){
    for(const [table,assignment] of change){
      await target.db.query('CREATE FUNCTION forced_'+table+'() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN '+assignment+
        '; RETURN NEW; END $$');
      await target.db.query('CREATE TRIGGER forced_value BEFORE INSERT ON '+table+
        ' FOR EACH ROW EXECUTE FUNCTION forced_'+table+'()');
    }
    for(const [mode,pinned] of [['PLAN',contractHash],['SUBMIT',contractHash]]){
      const report=await unchanged(target,()=>run(target,input(mode,key(),{contractHash:pinned}),
        {exit:2,refusal:'SMALL_RUN_FAILED',outcome:'REFUSED'}));
      assert.equal(report.sqlstate,null,mode+': '+change.join());
    }
    for(const [table] of change)await target.db.query('DROP FUNCTION forced_'+table+'() CASCADE');
  }
  // Control: without the triggers the same submit passes.
  await submit(target,key(),contractHash,{outcome:'SUBMITTED'});
  await target.close();
});

check('the known limit of SUBMIT: it reads no bar, so only PLAN sees a bar that changed under its old hash',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  await target.db.query(`UPDATE pine_market_bars SET bar=jsonb_set(bar,'{close}','"100.5"') WHERE bar_time=$1`,[middle]);
  // RUN makes this PLAN directly before SUBMIT, and it refuses.
  await unchanged(target,()=>run(target,input('PLAN',requestKey,{contractHash}),
    {exit:2,refusal:'VERIFIED_MARKET_DATA_REQUIRED'}));
  // A change between that PLAN and SUBMIT passes here. Only the bar check of the worker sees it later.
  const submitted=await submit(target,requestKey,contractHash,{outcome:'SUBMITTED'});
  assert.equal(submitted.job_status,'QUEUED');
  await target.close();
});

check('CANCEL while the owner is not active answers NOT_FOUND and the job stays open',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  const submitted=await submit(target,requestKey,contractHash);
  await target.db.query("UPDATE users SET status='DISABLED' WHERE id=$1",[target.ids.owner]);
  await unchanged(target,()=>run(target,input('CANCEL',requestKey,{contractHash}),
    {exit:2,refusal:'NOT_FOUND',outcome:'REFUSED'}));
  assert.deepEqual(await statuses(target,submitted.run_id),{job:'QUEUED',foundation:'QUEUED'});
  await target.close();
});

/** The library with a test main that calls PLAN or SUBMIT inside a transaction of the caller. */
const nestedHarness=()=>program.replace(SMALL_RUN_MAIN,`
const deps=await openSmallRun();
const input=JSON.parse(process.argv[2]);
const state=newState(input.mode);
await deps.db.transaction(async()=>{
  if(input.mode==='PLAN')await planSmallRun(input,deps,state);
  else await submitSmallRun(input,deps,state);
});
process.stdout.write(JSON.stringify({report:state.report,exit:state.exit})+'\\n');
await deps.close();
`);

check('PLAN and SUBMIT refuse to run inside a transaction of the caller and write nothing',async()=>{
  const target=await world(),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  for(const mode of ['PLAN','SUBMIT']){
    const result=await unchanged(target,()=>execute(target,nestedHarness(),input(mode,requestKey,{contractHash})));
    assert.equal(result.code,0,result.stderr.slice(0,2000));
    const {report,exit}=JSON.parse(result.stdout);
    assert.deepEqual([report.ok,report.refusal,report.sqlstate,exit],[false,'SMALL_RUN_FAILED',null,2],mode);
  }
  await target.close();
});

check('an account that is its own Bot: PLAN, SUBMIT, READ and CANCEL',async()=>{
  const self=await seed({ownBot:false});
  assert.equal(self.ids.bot,self.ids.owner);
  const target=await world(self),requestKey=key();
  const contractHash=await plannedHash(target,requestKey);
  const submitted=await submit(target,requestKey,contractHash,{outcome:'SUBMITTED'});
  const found=await run(target,input('READ',requestKey,{contractHash}),{exit:0,outcome:'FOUND'});
  assert.equal(found.run_id,submitted.run_id);
  await run(target,input('CANCEL',requestKey,{contractHash}),{exit:0,outcome:'CANCELLED'});
  assert.deepEqual(await statuses(target,submitted.run_id),{job:'CANCELLED',foundation:'CANCELLED'});
  await target.close();
});

check('refusals of the input, the settings, the engine and the selector',async()=>{
  const target=await world(),requestKey=key();
  const plan=()=>input('PLAN',requestKey);
  await unchanged(target,async()=>{
    await run(target,{...plan(),extra:1},{exit:2,refusal:'SMALL_RUN_INPUT_INVALID'});
    await run(target,{...input('READ',requestKey,{contractHash:ZERO}),extra:1},{exit:3,refusal:'SMALL_RUN_INPUT_INVALID'});
    for(const env of [{...target.env,PINE_BRIDGE_ENV:'production'},{...target.env,QUANT_STORAGE_LIMITS_FILE:''},
      {...target.env,QUANT_STORAGE_LIMITS_FILE:path.join(target.root,'absent.json')}])
      await run(target,plan(),{env,exit:2,refusal:'SMALL_RUN_ENVIRONMENT'});
    await run(target,{...plan(),engine_hash:ZERO},{exit:2,refusal:'SMALL_RUN_ENGINE_HASH_MISMATCH'});
    const notFound=plan();notFound.template.seed++;
    await run(target,notFound,{exit:2,refusal:'SMALL_RUN_TEMPLATE_NOT_FOUND'});
    await run(target,input('PLAN',requestKey,{templateContractHash:ZERO}),{exit:2,refusal:'SMALL_RUN_TEMPLATE_INVALID'});
    const otherLock=plan();otherLock.template.input_lock_hash=ZERO;
    await run(target,otherLock,{exit:2,refusal:'SMALL_RUN_INPUT_LOCK_MISMATCH'});
    // The production program refuses the synthetic script: no input can set the accepted hash.
    // Its code is not one of the request sheet: a coded refusal of the product passes as it is.
    await run(target,plan(),{text:buildSmallRunProgram(),exit:2,refusal:'UNSUPPORTED_SOURCE_HASH'});
  });
  await target.close();
});

check('a changed count and bars that change after the contract are seen; nothing is held after a refusal',async()=>{
  const target=await world();
  const counted=await harness(target,key(),
    "INSERT INTO audit(user_id,ts,event,trade_id,details) VALUES('other',1,'quant.research.queued','x','{}')");
  assert.equal(counted.report.refusal,'SMALL_RUN_COUNTS_CHANGED');assert.equal(counted.held,null);
  assert.equal(counted.report.counts_after.audit,counted.report.counts_before.audit+1);
  const changed=await harness(target,key(),await changedBarSql(target,{close:'100.5'}));
  assert.equal(changed.report.refusal,'RESEARCH_DATASET_CHANGED');assert.equal(changed.held,null);
  assert.equal(changed.report.bars.count,5250);assert.equal(changed.report.bars.hashes_equal,true);
  assert.equal(changed.report.bars.dataset_sha256,null);
  await target.close();
});
