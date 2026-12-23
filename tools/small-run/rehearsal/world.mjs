// The world of the Linux rehearsal of the small research run: a synthetic database, a storage folder, the
// settings of the research worker and the stand-ins. Design: docs/design/small-research-run/linux-rehearsal.md,
// sections 2, 3, 5 and 7. Nothing here is a permission. All data is synthetic.
//
// The database part runs on every system. The parts that need Linux take their view of the system as a
// parameter, so that the unit tests can run them on Windows too.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {SMALL_RUN_TEMPLATE,buildSmallRunInput,smallRunArgument} from '../request.mjs';
import {START_FILE_MODE,buildStartFile} from '../start-file.mjs';
import {SMALL_RUN_START_MAIN,buildSmallRunStartProgram} from '../start-test-source.mjs';

export const IO_RATE=524288;
export const WORKER_UNIT='quant-rehearsal-worker.service';
export const MARKER='SMALL-RUN-REHEARSAL-MARKER';
export const STORAGE_LIMITS=Object.freeze({diskQuotaBytes:134217728,tempQuotaBytes:67108864,freeFloorBytes:0});
export const HEALTH_LIMITS=Object.freeze({maxDbMs:1000,maxApiMs:1000,maxQueueAgeMs:60000,maxQueueDepth:10,
 minMemoryBytes:536870912,minDiskBytes:1073741824,maxLoad1:64,maxDiskUsedFraction:0.99});
export const HEALTH_RECOVERY=Object.freeze({version:'quant-health-recovery-v1',minimumHealthyMs:5000,
 minimumHealthySamples:3,minimumSampleSpacingMs:1000,maximumSampleGapMs:5000,maximumProbeMs:2000,
 maximumObservationAgeMs:2000});
const MINUTE=60000;
const SCHEMA_FILES=['pine-bridge-schema.sql','quant-research-schema.sql','quant-foundation-schema.sql',
 'quant-research-foundation-schema.sql','quant-storage-schema.sql','quant-io-ledger-schema.sql',
 'quant-io-runtime-schema.sql'];
const COUNT_TABLES=['quant_jobs','quant_foundation_owners','quant_foundation_jobs','quant_research_foundation',
 'quant_research_chunks','quant_job_steps'];

const load=(release,relative)=>import(pathToFileURL(path.join(release,relative)).href);
const databaseUrl=(adminUrl,name)=>{const url=new URL(adminUrl);url.pathname='/'+name;return url.toString();};

/** The script of the fixture with one marker line, and the hash that the stand-ins accept. */
export async function syntheticScript(release){
 const [fixtures,{hash}]=await Promise.all([load(release,'test/helpers/quant-research-fixture.mjs'),
  load(release,'src/pine-bridge/source.js')]);
 const source=fixtures.source+'\n// '+MARKER;
 return {source,sourceHash:hash(source)};
}

/** One fresh database with the same content as the seed of test/postgres/small-run-submit.test.mjs: a READY
 * deployment, 6,600 flat bars and the one ended template run. Then the storage folder is bound to it.
 * storageRoot is an empty folder without links; workDir is any other folder of this world.
 * Every connection is closed before the function returns.
 */
export async function createWorldDatabase({release,adminUrl,storageRoot,workDir}){
 const [dbModule,storeModule,pineModule,research,sourceModule,configModule,datasetModule,retention,budgetModule,
  guards,fixtures]=await Promise.all([load(release,'src/postgres/db.js'),load(release,'src/postgres/store.js'),
  load(release,'src/postgres/pine-bridge.js'),load(release,'src/postgres/quant-research.js'),
  load(release,'src/pine-bridge/source.js'),load(release,'src/config.js'),
  load(release,'src/quant-research/research-dataset-store.js'),
  load(release,'src/postgres/quant-storage-retention.js'),load(release,'src/quant-research/storage-budget.js'),
  load(release,'test/helpers/quant-guard-install.mjs'),load(release,'test/helpers/quant-research-fixture.mjs')]);
 const {PostgresDatabase}=dbModule,{hash,canonical,validateSelection}=sourceModule,{config}=configModule;
 const script=await syntheticScript(release);
 const name='small_run_rehearsal_'+randomUUID().replaceAll('-','');
 const admin=new PostgresDatabase({connectionString:adminUrl,max:2});
 try{await admin.query('CREATE DATABASE '+name);}finally{await admin.close();}
 let db=null;
 try{
  const url=databaseUrl(adminUrl,name);
  db=new PostgresDatabase({connectionString:url,max:4});
  await db.migrate();
  for(const file of SCHEMA_FILES)await db.query(fs.readFileSync(path.join(release,'src/postgres',file),'utf8'));
  await guards.installQuantGuards(db);
  await db.query("UPDATE quant_research_executor_mode SET mode='FOUNDATION'");
  const store=new storeModule.Store(db),pine=new pineModule.PineBridgeService(store,{defaultRisk:config.defaultRisk});
  const email=randomUUID()+'@example.test';
  const owner=(await store.createUser({email,passwordHash:'fixture',role:'ADMIN'})).id;
  const policy={...structuredClone(config.defaultRisk),paperTrading:true,requireReduceOnlySell:true,
   equities:{'binance-global':1000},balances:{'binance-global':1000}};
  await store.setRisk(owner,policy);
  // The account is its own Bot, so no other row stands beside the template run.
  const bot=owner,now=Date.now(),f=fixtures.fixture(),importId=randomUUID(),deploymentId=randomUUID();
  f.analysis.effective_input_review.source_hash=script.sourceHash;
  await db.prepare('INSERT INTO pine_sources VALUES(?,?,?,?,?,?,?,?,?)').run(importId,owner,bot,1,script.sourceHash,
   'Rehearsal fixture',script.source,JSON.stringify(f.analysis),now);
  await db.prepare('INSERT INTO pine_source_revisions VALUES(?,?,?,?,?,?)').run(importId,1,script.sourceHash,
   script.source,JSON.stringify(f.analysis),now);
  await db.prepare('INSERT INTO pine_memberships VALUES(?,?,?,?,TRUE)').run(importId,owner,bot,1);
  const members=await db.prepare('SELECT pine_import_id,source_version,source_hash,analysis FROM pine_source_revisions WHERE pine_import_id=?').all(importId);
  const funding=(await db.prepare('SELECT COALESCE(max(id),0) cutoff FROM paper_funding WHERE user_id=?').get(bot)).cutoff;
  const snapshot={source_hash:script.sourceHash,artifact_hash:hash('fixture'),
   market:{broker:'binance-global',symbol:'BTCUSDT',timeframe:'1'},policy,policy_hash:hash(canonical(policy)),
   capital:await store.paperAccounts(bot),funding_cutoff:funding,membership:members,
   selection:validateSelection(f.analysis,f.selection.signals,f.slots,f.selection.bridge)};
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
  await db.query("INSERT INTO pine_market_bars(broker,symbol,timeframe,bar_time,bar,provenance,content_hash) "+
   "SELECT 'binance-global','BTCUSDT','1',t,bar::jsonb,$4::jsonb,digest "+
   'FROM unnest($1::bigint[],$2::text[],$3::text[]) AS x(t,bar,digest)',
   [times,bars,hashes,JSON.stringify({profile:'closed-ohlcv-atr14-v1',source:'synthetic fixture'})]);
  const service=new research.QuantResearchService({pineService:pine,supportedSourceHash:script.sourceHash,
   foundation:true,datasetStore:new datasetModule.ResearchDatasetStore({root:workDir})});
  const body={bot_id:bot,deployment_id:deploymentId,parameter_slots:f.slots,bridge_domains:f.bridge_domains,
   dataset:{start_time:SMALL_RUN_TEMPLATE.start_time,end_time:SMALL_RUN_TEMPLATE.end_time,
    warmup_bars:SMALL_RUN_TEMPLATE.warmup_bars},budget:SMALL_RUN_TEMPLATE.budget,seed:SMALL_RUN_TEMPLATE.seed,
   deadline_seconds:900};
  const queued=await db.transaction(()=>service.enqueue(owner,body,'template-'+randomUUID()));
  await db.query("UPDATE quant_foundation_jobs SET status='SUCCEEDED' WHERE job_id=$1",[queued.run_id]);
  await db.query("UPDATE quant_jobs SET status='NO_VALID_CANDIDATE',phase='COMPLETE' WHERE run_id=$1",[queued.run_id]);
  const row=(await db.query('SELECT contract FROM quant_jobs WHERE run_id=$1',[queued.run_id])).rows[0];
  await db.transaction(()=>retention.bindQuantStorage(db,storageRoot));
  // The first ready() makes the record folder, so it is there before the first list is taken.
  await new budgetModule.StorageBudget({...STORAGE_LIMITS,root:storageRoot}).ready();
  return {name,databaseUrl:url,sourceHash:script.sourceHash,lockHash:row.contract.input_lock.lock_hash,
   engineHash:await research.engineHash(true)};
 }catch(error){
  try{await db?.close();}catch{}
  db=null;
  try{await dropWorldDatabase({release,adminUrl,name});}catch{}
  throw error;
 }finally{await db?.close();}
}

export async function dropWorldDatabase({release,adminUrl,name}){
 const {PostgresDatabase}=await load(release,'src/postgres/db.js');
 const admin=new PostgresDatabase({connectionString:adminUrl,max:2});
 try{await admin.query('DROP DATABASE IF EXISTS '+name+' WITH (FORCE)');}finally{await admin.close();}
}

/** The one small read pool of the driver. It takes no maintenance lock. */
export async function openReader({release,url}){
 const {PostgresDatabase}=await load(release,'src/postgres/db.js');
 const db=new PostgresDatabase({connectionString:url,max:2});
 const sql='SELECT '+COUNT_TABLES.map(table=>'(SELECT count(*)::int FROM '+table+') '+table).join(',')+
  ",(SELECT count(*)::int FROM audit WHERE event LIKE 'quant.research.%') audit";
 return {db,counts:async()=>JSON.stringify((await db.query(sql)).rows[0]),
  version:async()=>(await db.query('SHOW server_version')).rows[0].server_version,close:()=>db.close()};
}

/** The one text argument of PLAN and of the start test for this world. */
export function planArgument(world,requestKey){
 const input=buildSmallRunInput({mode:'PLAN',requestKey,engineHash:world.engineHash});
 Object.assign(input.template,{source_hash:world.sourceHash,input_lock_hash:world.lockHash});
 return smallRunArgument(input);
}

/** The argument of SUBMIT, READ or CANCEL for the request of one PLAN argument. */
export function modeArgument(argument,mode,contractHash){
 const input=JSON.parse(argument);
 return smallRunArgument(mode==='SUBMIT'?{...input,mode,contract_hash:contractHash}:
  {mode,request_key:input.request_key,contract_hash:contractHash});
}

/** The argument of the start test with its own key kept. PLAN alone does not know this key. */
export const keptArgument=(argument,kept)=>JSON.stringify({...JSON.parse(argument),kept});

/** Leftovers of stopped jobs in the storage folder of this world: a new and an old lock folder of a crash, one
 * dataset record and its pending folder that holds bytes. kept names them for the start test. remove() takes
 * exactly these away again. A write that fails removes them too.
 */
export function writeKeptLeftovers(storageRoot,bytes=65536){
 const pending='.pending-'+randomUUID(),old='.storage-lock.old-'+randomUUID();
 const folders=['.storage-lock.new-'+randomUUID(),old,pending].map(name=>path.join(storageRoot,name));
 const record=path.join(storageRoot,'.storage-reservations',randomUUID()+'.json');
 const remove=()=>{
  fs.rmSync(record,{force:true});
  for(const folder of folders)fs.rmSync(folder,{recursive:true,force:true});
 };
 try{
  for(const folder of folders)fs.mkdirSync(folder,{mode:0o700});
  fs.writeFileSync(path.join(storageRoot,old,'owner.json'),'{}',{mode:0o600});
  fs.writeFileSync(path.join(storageRoot,pending,'chunk-00000.jsonl'),Buffer.alloc(bytes,'x'),{mode:0o600});
  fs.writeFileSync(record,JSON.stringify({diskBytes:bytes,tempBytes:bytes,pendingName:pending,createdAt:Date.now()}),
   {mode:0o600});
 }catch(error){
  remove();
  throw error;
 }
 return {kept:{locks:2,temps:0,records:1,pendingBytes:bytes},remove};
}

// PLAN, then the start-test input of the first block on stdout instead of a start test.
const PAYLOAD_MAIN="for(const name of ['log','info','warn','error','debug'])console[name]=()=>{};\n"+
 'const deps=await openSmallRun();\n'+
 'const {held}=await planSmallRun(JSON.parse(process.argv[2]),deps);\n'+
 'if(held){\n'+
 ' const text=JSON.stringify(startPayload(held,await startModules()));\n'+
 ' await new Promise(resolve=>process.stdout.write(text,resolve));\n'+
 '}\n'+
 'await deps.close();\n'+
 'process.exit(held?0:2);\n';

/** The text for one run of the evaluator outside a unit, to learn why it refuses. It runs as PLAN runs. */
export function payloadProgram(testSourceHash){
 return buildSmallRunStartProgram({testSourceHash}).slice(0,-SMALL_RUN_START_MAIN.length)+PAYLOAD_MAIN;
}

/** The names of the storage folder and of its record folder. A missing record folder is an empty list. */
export function storageNames(root){
 const names=fs.readdirSync(root).filter(name=>name!=='.storage-reservations').sort();
 let records=[];
 try{records=fs.readdirSync(path.join(root,'.storage-reservations')).sort();}
 catch(error){if(error.code!=='ENOENT')throw error;}
 return JSON.stringify({names,records});
}

const RECORDS='.storage-reservations';

const listed=folder=>{
 try{
  return fs.readdirSync(folder,{withFileTypes:true}).map(entry=>({name:entry.name,
   kind:entry.isDirectory()?'DIR':entry.isFile()?'FILE':'OTHER'}))
   .sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
 }catch(error){
  if(error.code==='ENOENT'&&path.basename(folder)===RECORDS)return [];
  throw error;
 }
};

// A record with a purpose is a readiness record; a .tmp record is one that never got its final name.
function recordKind(folder,{name,kind}){
 if(kind!=='FILE')return 'BAD';
 if(/^[a-f0-9-]+\.json\.tmp$/.test(name))return 'TEMP';
 if(!/^[a-f0-9-]+\.json$/.test(name))return 'BAD';
 try{
  const value=JSON.parse(fs.readFileSync(path.join(folder,name),'utf8'));
  return value===null||typeof value!=='object'?'BAD':value.purpose===undefined?'DATA':'READY';
 }catch{return 'BAD';}
}

/** The storage folder and its record folder with the kind of each entry, for leftCounts (lines.mjs). */
export function storageView(root){
 const folder=path.join(root,RECORDS);
 return {names:listed(root).filter(entry=>entry.name!==RECORDS),
  records:listed(folder).map(entry=>({name:entry.name,kind:recordKind(folder,entry)}))};
}

/** Removes by exact name the lock folders, pending entries and records that are in view and not in before. Data set
 * folders, ATR files and unknown names stay.
 */
export function removeNamed(root,view,before){
 const added=list=>{
  const old=new Set(before[list].map(entry=>entry.name));
  return view[list].filter(entry=>!old.has(entry.name)).map(entry=>entry.name);
 };
 for(const name of added('names'))
  if(name==='.storage-lock'||name.startsWith('.storage-lock.new-')||name.startsWith('.storage-lock.old-')||
   name.startsWith('.pending-'))fs.rmSync(path.join(root,name),{recursive:true,force:true});
 for(const name of added('records'))
  if(/^[a-f0-9-]+\.json(\.tmp)?$/.test(name))fs.rmSync(path.join(root,RECORDS,name),{force:true});
}

export function deviceNumbers(dev){
 return String(((dev>>8n)&0xfffn)|((dev>>32n)&~0xfffn))+':'+String((dev&0xffn)|((dev>>12n)&~0xffn));
}

const DISK_VIEW={statDev:target=>fs.statSync(target,{bigint:true}).dev,realpath:target=>fs.realpathSync(target),
 exists:target=>fs.existsSync(target),readText:target=>fs.readFileSync(target,'utf8'),
 statNode:target=>fs.statSync(target,{bigint:true}),list:target=>fs.readdirSync(target)};

/** A whole block device with another number than own, with its node in /dev, or null. A loop device is taken only
 * when no other one is there. Only its number and node are used: nothing is read from it or written to it.
 */
export function otherDisk(own,view=DISK_VIEW){
 let loop=null;
 for(const entry of [...view.list('/sys/dev/block')].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}))){
  try{
   const folder=view.realpath('/sys/dev/block/'+entry);
   if(view.exists(path.posix.join(folder,'partition')))continue;
   const device=view.readText(path.posix.join(folder,'dev')).trim(),devicePath='/dev/'+path.posix.basename(folder);
   if(!/^\d+:\d+$/.test(device)||device===own.device)continue;
   const node=view.statNode(devicePath);
   if(!node.isBlockDevice()||deviceNumbers(node.rdev)!==device)continue;
   if(!path.posix.basename(folder).startsWith('loop'))return {device,devicePath};
   loop??={device,devicePath};
  }catch{/* A device without a node or without its files is not taken. */}
 }
 return loop;
}

/** The whole disk of a folder, as sysfs shows it: its numbers, its node in /dev and whether the folder lies on
 * a partition of it. A view that does not fit gives DEVICE_UNKNOWN.
 */
export function diskDevice(root,view=DISK_VIEW){
 const unknown=()=>{throw Object.assign(new Error('DEVICE_UNKNOWN'),{code:'DEVICE_UNKNOWN'});};
 try{
  const dev=view.statDev(root);
  let folder=view.realpath('/sys/dev/block/'+deviceNumbers(dev));
  const part=view.exists(path.posix.join(folder,'partition'));
  if(part)folder=path.posix.dirname(folder);
  const device=view.readText(path.posix.join(folder,'dev')).trim(),devicePath='/dev/'+path.posix.basename(folder);
  const node=view.statNode(devicePath);
  if(!/^\d+:\d+$/.test(device)||!node.isBlockDevice()||deviceNumbers(node.rdev)!==device)unknown();
  return {device,devicePath,part};
 }catch(error){
  if(error.code==='DEVICE_UNKNOWN')throw error;
  return unknown();
 }
}

export function ioControls({device,devicePath}){
 const rate={readBytesPerSecond:IO_RATE,writeBytesPerSecond:IO_RATE};
 return {version:'quant-io-v1',device,devicePath,main:{...rate},evaluator:{...rate}};
}

/** A capacity policy with synthetic hashes. The research job of this rehearsal does not read its scope. */
export function capacityPolicy(sourceHash){
 return {version:'quant-capacity-v2',environment:'staging',
  scope:{venue:'binance-global',market:'SPOT',symbol:'BTCUSDT',timeframe:'1',source_profile:'SPT_CUSTOM',
   execution_model:'paper-close-v1',source_hash:sourceHash,settings_hash:'1'.repeat(64),
   evaluator_hash:'2'.repeat(64)},
  evidence:{calibration_sha256:'3'.repeat(64),parity_sha256:'4'.repeat(64)},max_raw_bars:10000,max_chunk_bars:1000,
  budget:{candidates:100,max_evaluations:125,max_runtime_ms:900000,max_output_bytes:8388608,max_state_bytes:1048576},
  io:{read_bytes:1073741824,write_bytes:1073741824,overshoot_read_bytes:1048576,overshoot_write_bytes:1048576,
   cleanup_read_bytes:1048576,cleanup_write_bytes:1048576},
  terminal:{version:'quant-io-terminal-policy-v1',runtime_max_ms:70000,terminal_drain_ms:45000,tail_margin_ms:5000}};
}

/** An EnvironmentFile without quoting, so a value with a space, a quote or a backslash is refused. */
export function environmentText(env){
 return Object.entries(env).map(([name,value])=>{
  if(typeof value!=='string'||/[\s"'\\]/.test(value))
   throw Object.assign(new Error('ENVIRONMENT'),{code:'ENVIRONMENT'});
  return name+'='+value+'\n';
 }).join('');
}

/** The settings of the research worker. Every file has mode 0600. The programs get the same values. */
export async function writeWorldConfig({dir,release,world,storageRoot,device,healthUrl,runtime,startFile}){
 const [{validateIoControls},{validateQuantCapacityPolicy}]=await Promise.all([
  load(release,'src/quant-research/io-controls.js'),load(release,'src/postgres/quant-capacity-policy.js')]);
 const controls=ioControls(device),policy=capacityPolicy(world.sourceHash);
 validateIoControls(controls);
 validateQuantCapacityPolicy(policy);
 const write=(name,value)=>{
  const filename=path.posix.join(dir,name);
  fs.writeFileSync(filename,typeof value==='string'?value:JSON.stringify(value),{mode:0o600});
  fs.chmodSync(filename,0o600);
  return filename;
 };
 const env={PINE_BRIDGE_ENV:'staging',PAPER_TRADING:'true',QUANT_RESEARCH_ENABLED:'1',
  QUANT_RESEARCH_FOUNDATION_ENABLED:'1',QUANT_PROFILE_V2_ENABLED:'1',QUANT_PROFILE_V2_ENROLLMENT_ENABLED:'0',
  QUANT_PREFLIGHT_ENABLED:'0',QUANT_FIXED_EVAL_ENABLED:'0',DATABASE_URL:world.databaseUrl,PG_POOL_SIZE:'5',
  QUANT_RESEARCH_DATASET_ROOT:storageRoot,
  QUANT_STORAGE_LIMITS_FILE:write('storage-limits.json',STORAGE_LIMITS),
  QUANT_HEALTH_LIMITS_FILE:write('health-limits.json',HEALTH_LIMITS),QUANT_HEALTH_URL:healthUrl,
  QUANT_HEALTH_RECOVERY_FILE:write('health-recovery.json',HEALTH_RECOVERY),
  QUANT_IO_CONTROLS_FILE:write('io-controls.json',controls),
  QUANT_RECOVERY_POLICY_FILE:write('recovery-policy.json',{releaseRoot:release,workerUnit:WORKER_UNIT}),
  QUANT_CAPACITY_POLICY_FILE:write('capacity-policy.json',policy),QUANT_WORKER_UNIT:WORKER_UNIT,
  XDG_RUNTIME_DIR:runtime.xdg,DBUS_SESSION_BUS_ADDRESS:runtime.bus};
 return {env,envFile:write('worker.env',environmentText({...env,QUANT_RESEARCH_PYTHON:startFile}))};
}

export const pythonPath=(release,packages)=>release+'/quant_lab/src:'+release+(packages?':'+packages:'');

/** The one replaced constant of the evaluator: the accepted script hash. No file of the release changes. */
export function writeStandIn(packages,sourceHash){
 if(!/^[a-f0-9]{64}$/.test(sourceHash))throw Object.assign(new Error('STANDIN_MISSING'),{code:'STANDIN_MISSING'});
 fs.writeFileSync(path.join(packages,'sitecustomize.py'),
  "import robot_quant.spt_evaluator as target\ntarget.SOURCE_HASH = '"+sourceHash+"'\n",{mode:0o600});
}

/** The three start files of stage A. S: the planned form. N: an empty cache folder, so no cache file is read.
 * C: a cache folder that the driver fills once before the first run.
 */
export function writeStartFiles({dir,release,interpreter,packages}){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const cacheNone=path.posix.join(dir,'cache-none'),cacheFull=path.posix.join(dir,'cache-c'),files={};
 for(const folder of [cacheNone,cacheFull])fs.mkdirSync(folder,{recursive:true,mode:0o700});
 for(const [name,cachePrefix] of [['S',null],['N',cacheNone],['C',cacheFull]]){
  const filename=path.posix.join(dir,'python-'+name);
  fs.writeFileSync(filename,buildStartFile({release,interpreter,packages,cachePrefix}).text,{mode:START_FILE_MODE});
  fs.chmodSync(filename,START_FILE_MODE);
  files[name]=filename;
 }
 return {...files,cacheNone,cacheFull};
}

/** The page that the health gate asks. set(false) makes it answer not ready; failNext(n) does so for exactly the
 * next n answers. bad() counts the answers that said not ready.
 */
export async function startHealthPage(){
 let ok=true,asked=0,failing=0,bad=0;
 const server=http.createServer((request,response)=>{
  if(request.url!=='/healthz'){response.writeHead(404);response.end();return;}
  asked++;
  const answer=failing>0?false:ok;
  if(failing>0)failing--;
  if(!answer)bad++;
  response.writeHead(200,{'content-type':'application/json'});
  response.end(JSON.stringify({ok:answer,mode:'PAPER_ONLY'}));
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 return {url:'http://127.0.0.1:'+server.address().port+'/healthz',set:value=>{ok=value;},
  failNext:(count=1)=>{failing=count;},bad:()=>bad,asked:()=>asked,
  close:()=>new Promise(resolve=>{server.closeAllConnections();server.close(()=>resolve());})};
}

/** The unit file of the research worker of stages B and C. killMode other than mixed is for the refusal case.
 * The release holds no unit file of this worker (.deploy/astra-trade-quant.service is another service), so the
 * text follows what the release states about it: KillMode mixed and a stop limit of at least 90 s are checked at
 * start (src/postgres/quant-foundation-recovery.js:87-101), Restart=no is in item 9 of
 * docs/PF2_STAGING_ACCEPTANCE_PACKET_2026-10-01.md, and the worker needs the main disk limits of its controls
 * file (src/postgres/quant-research-main.js:76). Paths, settings and the start file are those of the runner.
 */
export function unitText({node,release,envFile,logFile,devicePath,killMode='mixed'}){
 return ['[Unit]','Description=Research worker of the rehearsal','[Service]','Type=exec',
  'WorkingDirectory='+release,'EnvironmentFile='+envFile,
  'ExecStart='+node+' '+release+'/src/postgres/quant-research-main.js','Restart=no','KillMode='+killMode,
  'TimeoutStopSec=90','IOAccounting=yes','IOReadBandwidthMax='+devicePath+' '+IO_RATE,
  'IOWriteBandwidthMax='+devicePath+' '+IO_RATE,'StandardOutput=append:'+logFile,'StandardError=append:'+logFile,
  ''].join('\n');
}
