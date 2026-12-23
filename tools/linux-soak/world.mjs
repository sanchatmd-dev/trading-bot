// One world of the soak: a fresh database and storage root with a synthetic owner, script, deployment and raw
// data set, and the product services that enqueue and cancel PROFILE jobs.
//
// The recipe follows test/postgres/quant-profile-diagnostic-enqueue.test.mjs of the tested release. Release
// modules are loaded only inside functions, so that importing this file needs no release folder.

import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {removable} from './classify.mjs';
import {coded,sleep,writePrivate} from './host.mjs';

const MINUTE=60000;
const RAW_BARS=515;
const WARMUP_BARS=500;
const SCHEMAS=['pine-bridge-schema.sql','quant-research-schema.sql','quant-foundation-schema.sql',
  'quant-research-foundation-schema.sql','quant-storage-schema.sql','quant-io-ledger-schema.sql',
  'quant-io-runtime-schema.sql','quant-profile-enrollment-schema.sql'];
// The launch row only holds its newest state. The soak also needs to know whether a payload was ever released.
const LAUNCH_HISTORY=`
  CREATE TABLE soak_launch_history(job_id uuid NOT NULL,state text NOT NULL);
  CREATE FUNCTION soak_launch_history_record() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN INSERT INTO public.soak_launch_history VALUES(NEW.job_id,NEW.state); RETURN NEW; END $$;
  CREATE TRIGGER soak_launch_history_record AFTER INSERT OR UPDATE ON quant_io_launches
    FOR EACH ROW EXECUTE FUNCTION soak_launch_history_record();`;
export const STORAGE_LIMITS=Object.freeze({diskQuotaBytes:1073741824,tempQuotaBytes:1073741824,freeFloorBytes:0});
export const IO_BYTES_PER_SECOND=524288;
const RETRY_CODES=['40001','40P01','QUANT_DIAGNOSTIC_LOCK_TIMEOUT'];

export async function loadRelease(releaseRoot){
  const root=realpathSync(releaseRoot);
  const load=file=>import(pathToFileURL(path.join(root,file)).href);
  const names=['src/postgres/db.js','test/helpers/quant-guard-install.mjs','src/postgres/store.js',
    'src/postgres/pine-bridge.js','src/postgres/quant-data.js','src/postgres/quant-profile.js',
    'src/postgres/quant-research-foundation.js','src/quant-research/dataset-store.js',
    'src/quant-research/research-dataset-store.js','src/quant-research/storage-budget.js',
    'src/postgres/quant-storage-retention.js','src/pine-bridge/source.js','src/config.js',
    'test/helpers/profile-v2-fixture.js','scripts/enqueue-quant-profile-diagnostic.mjs'];
  const modules={};
  for(const name of names)Object.assign(modules,await load(name));
  // The synthetic script of the release tests: its `source` text and its analysis fixture().
  const script=await load('test/helpers/quant-research-fixture.mjs');
  return {root,modules,script,sourceHash:modules.hash(script.source)};
}

/** Writes the settings files of one worker. The capacity policy file is written by createWorld(). */
export async function writeSettings({conf,device,devicePath,releaseRoot,healthMinimumMs,workerUnit}){
  const rates={readBytesPerSecond:IO_BYTES_PER_SECOND,writeBytesPerSecond:IO_BYTES_PER_SECOND};
  const contents={
    storage:STORAGE_LIMITS,
    healthLimits:{maxDbMs:5000,maxApiMs:5000,maxQueueAgeMs:60000,maxQueueDepth:10,minMemoryBytes:268435456,
      minDiskBytes:1073741824,maxLoad1:1000,maxDiskUsedFraction:0.99},
    healthRecovery:{version:'quant-health-recovery-v1',minimumHealthyMs:healthMinimumMs,minimumHealthySamples:2,
      minimumSampleSpacingMs:500,maximumSampleGapMs:60000,maximumProbeMs:10000,maximumObservationAgeMs:10000},
    io:{version:'quant-io-v1',device,devicePath,main:rates,evaluator:rates},
    recovery:{releaseRoot,workerUnit},
  };
  const files={capacity:path.join(conf,'capacity.json')};
  for(const [name,value] of Object.entries(contents)){
    files[name]=path.join(conf,name+'.json');
    await writePrivate(files[name],JSON.stringify(value));
  }
  return files;
}

export function workerEnvironment({files,databaseUrl,storeRoot,healthUrl,searchPath,releaseRoot,sourceHash,
  workerUnit,runtimeDir,busAddress}){
  return {PINE_BRIDGE_ENV:'staging',PAPER_TRADING:'true',QUANT_RESEARCH_ENABLED:'1',
    QUANT_RESEARCH_FOUNDATION_ENABLED:'1',QUANT_PROFILE_V2_ENABLED:'1',QUANT_PROFILE_V2_ENROLLMENT_ENABLED:'0',
    QUANT_PREFLIGHT_ENABLED:'0',QUANT_FIXED_EVAL_ENABLED:'0',DATABASE_URL:databaseUrl,PG_POOL_SIZE:'5',
    QUANT_RESEARCH_DATASET_ROOT:storeRoot,QUANT_STORAGE_LIMITS_FILE:files.storage,
    QUANT_HEALTH_LIMITS_FILE:files.healthLimits,QUANT_HEALTH_URL:healthUrl,
    QUANT_HEALTH_RECOVERY_FILE:files.healthRecovery,QUANT_IO_CONTROLS_FILE:files.io,
    QUANT_RECOVERY_POLICY_FILE:files.recovery,QUANT_CAPACITY_POLICY_FILE:files.capacity,
    QUANT_WORKER_UNIT:workerUnit,XDG_RUNTIME_DIR:runtimeDir,DBUS_SESSION_BUS_ADDRESS:busAddress,
    PATH:searchPath,LINUX_SOAK_RELEASE:releaseRoot,LINUX_SOAK_SOURCE_HASH:sourceHash};
}

export function databaseUrlFor(adminUrl,name){
  const url=new URL(adminUrl);url.pathname='/'+name;return url.toString();
}

async function retry(action){
  for(let attempt=1;;attempt++){
    try{return await action();}
    catch(error){
      if(attempt>=10||!RETRY_CODES.includes(error?.code))throw error;
      await sleep(200);
    }
  }
}

const LEDGER='.storage-reservations';

/** The names of a folder that is no link; a folder that is not there has none. */
async function ownNames(folder){
  let stat;
  try{stat=await fs.lstat(folder);}catch(error){if(error.code==='ENOENT')return [];throw error;}
  if(!stat.isDirectory())throw coded('STORE_LINKED','A folder of the store is a link or a file');
  return fs.readdir(folder);
}

/** The names of the storage root and of its reservation folder as they are now. The root is resolved once. */
export async function rememberStore(storeRoot){
  await ownNames(storeRoot);
  const root=await fs.realpath(storeRoot);
  return {root,names:new Set(await ownNames(root)),records:new Set(await ownNames(path.join(root,LEDGER)))};
}

/**
 * Removes what was added since rememberStore(), as far as removable() knows the form. It works only directly in the
 * storage root and in its reservation folder and follows no link. Returns the new names that it left alone.
 */
export async function cleanStore({root,names,records}){
  const left=[];
  await ownNames(root);
  if(await fs.realpath(root)!==root)throw coded('STORE_LINKED','The storage root moved');
  for(const [folder,kept,ledger] of [[root,names,false],[path.join(root,LEDGER),records,true]]){
    for(const name of await ownNames(folder)){
      if(kept.has(name)||(!ledger&&name===LEDGER))continue;
      const entry=path.join(folder,name);
      let stat;
      try{stat=await fs.lstat(entry);}catch(error){if(error.code==='ENOENT')continue;throw error;}
      const type=stat.isDirectory()?'dir':stat.isFile()?'file':'other';
      if(removable(name,type,ledger))await fs.rm(entry,{recursive:true,force:true});
      else left.push(name);
    }
  }
  return left;
}

/**
 * Builds a world. `part(name, fn)` runs one named set-up part. `allowUnsupportedDirectorySync` is false on
 * Linux; it exists for a check of the database part on a system without directory sync.
 */
export async function createWorld({release,adminUrl,databaseName,storeRoot,capacityFile,part,
  allowUnsupportedDirectorySync=false}){
  const m=release.modules,{source}=release.script,clock=Date.now;
  let admin,db,created=false;
  const databaseUrl=databaseUrlFor(adminUrl,databaseName);
  const close=async()=>{
    await db?.close().catch(()=>{});db=null;
    if(created)await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    created=false;
    await admin?.close().catch(()=>{});admin=null;
  };
  try{
    await part('database',async()=>{
      admin=new m.PostgresDatabase({connectionString:adminUrl});
      await admin.query(`CREATE DATABASE ${databaseName}`);created=true;
      db=new m.PostgresDatabase({connectionString:databaseUrl});
    });
    await part('schema',async()=>{
      await db.migrate();
      for(const file of SCHEMAS)await db.query(await fs.readFile(path.join(release.root,'src','postgres',file),'utf8'));
    });
    await part('guards',async()=>{
      await m.installQuantGuards(db);
      await db.query("UPDATE quant_research_executor_mode SET mode='FOUNDATION'");
      await db.query(LAUNCH_HISTORY);
    });
    const storage=await part('storage',async()=>{
      await db.transaction(()=>m.bindQuantStorage(db,storeRoot));
      const budget=new m.StorageBudget({root:storeRoot,...STORAGE_LIMITS});
      return {budget,rawStore:new m.DatasetStore({root:storeRoot,storageBudget:budget}),
        researchStore:new m.ResearchDatasetStore({root:storeRoot,storageBudget:budget,
          ...(allowUnsupportedDirectorySync?{allowUnsupportedDirectorySyncForTests:true}:{})})};
    });
    const {budget,rawStore,researchStore}=storage;
    const seed=await part('seed',async()=>{
      const {hash,canonical,config}=m;
      const store=new m.Store(db),pine=new m.PineBridgeService(store,{defaultRisk:config.defaultRisk});
      const data=new m.QuantDataService({pineService:pine,datasetStore:rawStore,clock,enabled:true});
      const now=Date.now();
      const owner=(await store.createUser({email:randomUUID()+'@example.test',passwordHash:'fixture',role:'ADMIN'})).id;
      const risk={...structuredClone(config.defaultRisk),paperTrading:true,requireReduceOnlySell:true,
        equities:{'binance-global':1000},balances:{'binance-global':1000}};
      await store.setRisk(owner,risk);
      const input=release.script.fixture(),importId=randomUUID(),deploymentId=randomUUID();
      await db.prepare('INSERT INTO pine_sources VALUES(?,?,?,?,?,?,?,?,?)').run(importId,owner,owner,1,
        hash(source),'Profile fixture',source,JSON.stringify(input.analysis),now);
      await db.prepare('INSERT INTO pine_source_revisions VALUES(?,?,?,?,?,?)').run(importId,1,
        hash(source),source,JSON.stringify(input.analysis),now);
      await db.prepare('INSERT INTO pine_memberships VALUES(?,?,?,?,TRUE)').run(importId,owner,owner,1);
      const members=await db.prepare(
        'SELECT pine_import_id,source_version,source_hash,analysis FROM pine_source_revisions WHERE pine_import_id=?').all(importId);
      const capital=await store.paperAccounts(owner);
      const funding=(await db.prepare('SELECT COALESCE(max(id),0) cutoff FROM paper_funding WHERE user_id=?').get(owner)).cutoff;
      const snapshot={source_hash:hash(source),artifact_hash:hash('fixture'),
        market:{broker:'binance-global',symbol:'BTCUSDT',timeframe:'1'},policy:risk,
        policy_hash:hash(canonical(risk)),capital,funding_cutoff:funding,membership:members,
        selection:{...input.selection,bindings:[],fixed_inputs:input.analysis.inputs}};
      const snapshotHash=hash(canonical(snapshot));
      await db.prepare("INSERT INTO pine_deployments VALUES(?,?,?,?,?,?,?,'READY',?)").run(
        deploymentId,owner,owner,importId,1,JSON.stringify(snapshot),snapshotHash,now);
      const evidence={snapshot_hash:snapshotHash,artifact_hash:snapshot.artifact_hash,
        source_hash:snapshot.source_hash,compilation_errors:0,warnings:0,reviewed_warnings:0,
        binding_coverage:100,source_changed_bytes:0,unresolved_references:0,
        identifier_collisions:0,duplicate_bindings:0,native_alerts_isolated:true,
        effective_inputs_reviewed:true,signals_reviewed:true,
        cases:{sl:10,tp:10,native_and_bridge:5,both_touched:5,rejected:5,capped:5,
          buy:1,targeted_exit:1,duplicate_delivery:1},decision_match_percent:100,
        duplicate_ledger_effects:0,unrelated_payloads:0,level_difference_ticks:0,
        execution_model:{version:'paper-close-v1',price_tick:.01,quantity_step:.001,
          fee_bps:10,slippage_bps:1,risk_percent:1,data_profile:'closed-ohlcv-atr14-v1'},
        references:{tradingview:'synthetic-fixture-only',source_review:'synthetic-fixture-only',
          paper_fixture:'synthetic-fixture-only'}};
      await db.prepare('INSERT INTO pine_bridge_evidence VALUES(?,?,?,?,?)').run(deploymentId,
        snapshotHash,JSON.stringify(evidence),hash(canonical(evidence)),now);
      return {store,pine,data,owner,input,deploymentId};
    });
    const {store,pine,data,owner,input,deploymentId}=seed;
    const rawJobId=await part('raw',async()=>{
      const researchService={foundation:true,db,store,datasetStore:researchStore,storageBudget:budget,
        executorMode:()=>data.ready()};
      const fetchHistory=(range,{onPage}={})=>{
        const first=range.start_time-range.warmup_bars*MINUTE;
        onPage?.({start_time:first,end_time:range.end_time,count:(range.end_time-first)/MINUTE,
          sha256:m.hash('profile-page'),retrieved_at:Date.now(),source:'https://api.binance.com/api/v3/klines',
          timestamp_semantics:'UTC open time; end exclusive'});
        return (async function*(){for(let time=first;time<range.end_time;time+=MINUTE)
          yield {time,open:'100',high:'102',low:'99',close:'101',volume:'1'};})();
      };
      const backfill=new m.QuantResearchFoundationWorker({service:researchService,dataService:data,
        health:async()=>({ok:true}),clock,fetchHistory,stopUnit:async()=>true});
      const now=Date.now(),end=Math.floor(now/MINUTE)*MINUTE-2*MINUTE;
      const raw=await db.transaction(()=>data.enqueue(owner,{bot_id:owner,
        start_time:end-(RAW_BARS-WARMUP_BARS)*MINUTE,end_time:end,warmup_bars:WARMUP_BARS,
        cutoff:Math.floor(now/MINUTE)*MINUTE},randomUUID()),{isolation:'SERIALIZABLE'});
      if(await backfill.tick()!==true)throw coded('RAW_NOT_CLAIMED');
      const row=(await db.query('SELECT status,result FROM quant_foundation_jobs WHERE job_id=$1',[raw.job_id])).rows[0];
      if(row?.status!=='SUCCEEDED'||row.result?.dataset?.metadata?.total_bars!==RAW_BARS)
        throw coded('RAW_NOT_SUCCEEDED',`Raw job ${row?.status} bars ${row?.result?.dataset?.metadata?.total_bars}`);
      return raw.job_id;
    });
    const {policy,profileService}=await part('policy',async()=>{
      const approved=m.profileV2Fixture(RAW_BARS).policy;
      approved.environment='staging';
      approved.terminal={version:'quant-io-terminal-policy-v1',runtime_max_ms:70000,terminal_drain_ms:45000,
        tail_margin_ms:5000};
      Object.assign(approved.scope,{source_hash:release.sourceHash,
        settings_hash:input.analysis.effective_inputs_hash});
      await writePrivate(capacityFile,JSON.stringify(approved));
      return {policy:approved,profileService:new m.QuantProfileService({pineService:pine,dataService:data,
        researchStore,clock,enabled:true,supportedSourceHash:release.sourceHash,capacityPolicy:approved,
        profileV2Enabled:true,enrollmentEnabled:false})};
    });
    const request=()=>({owner_id:owner,bot_id:owner,raw_job_id:rawJobId,deployment_id:deploymentId,
      idempotency_key:'soak-'+randomUUID()});
    const submit=(wanted,extra={})=>retry(()=>m.enqueueQuantProfileDiagnostic({db,profileService,policy,
      request:wanted,clock,...extra}));
    await part('authorize',async()=>{
      // The contract is built by the enqueue function; take it from there and ask the product authority itself.
      const product=profileService.authorizeV2.bind(profileService);
      let contract=null;
      profileService.authorizeV2=(who,value,action,context)=>{contract=value;return product(who,value,action,context);};
      try{await submit(request());}finally{delete profileService.authorizeV2;}
      const answer=await db.transaction(()=>profileService.authorizeV2(owner,contract,'ENQUEUE'),
        {isolation:'SERIALIZABLE'});
      if(answer?.ok!==true)throw coded('AUTHORIZATION_REFUSED');
    });
    await part('dryrun',async()=>{
      const plan=await submit(request());
      if(plan.outcome!=='WOULD_ENQUEUE'||!/^[a-f0-9]{64}$/.test(plan.contract_hash??''))
        throw coded('DRY_RUN_UNEXPECTED','Dry run outcome '+plan.outcome);
    });
    return {
      db,databaseUrl,storeRoot,policy,profileService,owner,rawJobId,deploymentId,close,
      /** Dry run, then enqueue with the reviewed contract hash. Returns the job id. */
      async enqueue(){
        const wanted=request();
        const plan=await submit(wanted);
        const done=await submit(wanted,{enqueue:true,expectContractHash:plan.contract_hash});
        if(done.job_status!=='QUEUED')throw coded('ENQUEUE_STATE','Job status '+done.job_status);
        return done.job_id;
      },
      cancel:jobId=>retry(()=>db.transaction(()=>profileService.get(owner,jobId,true),{isolation:'SERIALIZABLE'})),
    };
  }catch(error){
    await close().catch(()=>{});
    throw error;
  }
}
