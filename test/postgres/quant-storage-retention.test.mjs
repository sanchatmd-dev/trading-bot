import test from 'node:test';
import {before,after} from '../helpers/root-hook-gate.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile,utimes,mkdir,readdir} from 'node:fs/promises';
import fsp from 'node:fs/promises';
import {spawn,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import path from 'node:path';
import {PostgresDatabase} from '../../src/postgres/db.js';
import {installQuantGuards} from '../helpers/quant-guard-install.mjs';
import {withFreezeInsertsPaused} from '../helpers/quant-library-fixture.mjs';
import {migrateQuantFoundation} from '../../src/postgres/quant-foundation-migration.js';
import {assertQuantStorageOwner,maintainQuantStorage,quantStorageOrphanRead} from '../../src/postgres/quant-storage-retention.js';
import {StorageBudget,STORAGE_OTHER_BOOT_PROOF} from '../../src/quant-research/storage-budget.js';
import {DatasetStore} from '../../src/quant-research/dataset-store.js';
import {ResearchDatasetStore} from '../../src/quant-research/research-dataset-store.js';
import {Store} from '../../src/postgres/store.js';
import {lockInputs,candidatePlan,RULES} from '../../src/quant-research/contract.js';
import {buildResearchContractV2,pendingMetadata,datasetBindingParameters,datasetBindingIdentity,
  expectedFoundationRequestV2,materializeExecutionContract,DATASET_BINDING_STEP_ID,DATASET_BINDING_KIND} from '../../src/quant-research/research-contract-v2.js';
import {fixture,source} from '../helpers/quant-research-fixture.mjs';
import {canonical,hash} from '../../src/pine-bridge/source.js';

let admin,db,name,root,budget,url;
const offline={policy:{workerUnit:'qdqs-storage-test.service',releaseRoot:path.resolve('.')},manager:{show:async()=>({LoadState:'masked',ActiveState:'inactive',Job:'0',ControlGroup:''}),jobs:async()=>''},inventory:async()=>{},settleMs:0};
before(async()=>{
  admin=new PostgresDatabase({connectionString:process.env.TEST_DATABASE_URL});name='quant_retention_'+randomUUID().replaceAll('-','');
  await admin.query('CREATE DATABASE '+name);url=new URL(process.env.TEST_DATABASE_URL);url.pathname='/'+name;
  db=new PostgresDatabase({connectionString:url.toString()});await db.migrate();
  for(const file of ['pine-bridge-schema.sql','quant-research-schema.sql'])await db.query(await readFile(new URL('../../src/postgres/'+file,import.meta.url),'utf8'));
  root=await mkdtemp(path.join(os.tmpdir(),'quant-retention-'));
  await migrateQuantFoundation(db,{storageRoot:root});
  await installQuantGuards(db);
  budget=new StorageBudget({root,diskQuotaBytes:10*1024*1024,tempQuotaBytes:4*1024*1024,freeFloorBytes:0});
});
test('filesystem maintenance stays protected beyond an aggressive idle transaction timeout',async()=>{
  let waited=false;
  const delayed={root,maintenance:async({assertExclusive})=>{
    await new Promise(resolve=>setTimeout(resolve,350));
    assert.equal(await assertExclusive(),true);waited=true;return {applied:false};
  }};
  // A 100ms transaction idle limit would have killed the old implementation.
  for(let i=0;i<2;i++)await db.query("SET idle_in_transaction_session_timeout='100ms'");
  await maintainQuantStorage({db,budget:delayed,...offline});assert.equal(waited,true);
  await db.query("SET idle_in_transaction_session_timeout='20s'");
});
after(async()=>{await db?.close();if(name)await admin.query('DROP DATABASE '+name);await admin?.close();if(root)await rm(root,{recursive:true,force:true});});
test('storage namespace binds root/database and cannot be reassigned',async()=>{
  await assertQuantStorageOwner(db,root);assert.ok((await budget.inspect()).committedBytes>=0);
  await assert.rejects(db.query("UPDATE quant_storage_namespace SET root_hash=$1",['b'.repeat(64)]),/immutable/);
  const marker=path.join(root,'.database-owner.json'),original=await readFile(marker,'utf8');
  await writeFile(marker,original.replace(/"database_hash":"[a-f0-9]+"/,'"database_hash":"'+'c'.repeat(64)+'"'));
  await assert.rejects(assertQuantStorageOwner(db,root),{code:'STORAGE_DATABASE_BINDING_MISMATCH'});await writeFile(marker,original);
});
test('retention defaults dry run and requires offline runtime exclusion',async()=>{
  const store=new DatasetStore({root,storageBudget:budget});
  const metadata={version:'spot-dataset-v1',venue:'binance-global',market:'SPOT',symbol:'BTCUSDT',timeframe:'1',start_time:60000,end_time:180000,warmup_bars:0,total_bars:2,cutoff:180000,source:'binance-spot-klines-v1'};
  const bars=[60000,120000].map(time=>({time,open:'100',high:'102',low:'99',close:'101',volume:'1'}));
  const reference=await store.publish(metadata,bars),orphan=reference.dataset_id;
  const kept=await store.publish({...metadata,cutoff:240000},bars);
  const contract={dataset:kept};await db.query("INSERT INTO quant_foundation_owners(owner_id) VALUES('retention-owner')");
  await db.query("INSERT INTO quant_foundation_jobs(job_id,owner_id,idempotency_key,contract,contract_hash,status,created_at,deadline_at) VALUES($1,'retention-owner','terminal-evidence',$2,$3,'SUCCEEDED',1,2)",[randomUUID(),JSON.stringify(contract),hash(canonical(contract))]);
  const old=new Date(Date.now()-3*86400000);
  for(const id of [orphan,kept.dataset_id]){for(const file of ['manifest.json','chunk-00000.jsonl'])await utimes(path.join(root,id,file),old,old);await utimes(path.join(root,id),old,old);}
  const dry=await maintainQuantStorage({db,budget,...offline});assert.deepEqual(dry.candidates.map(c=>c.name),[orphan]);assert.ok(await readFile(path.join(root,orphan,'manifest.json'),'utf8'));
  const runtime=new PostgresDatabase({connectionString:url.toString()});try{await runtime.runtimeLock();await assert.rejects(maintainQuantStorage({db,budget,apply:true,...offline}),{code:'RECOVERY_RUNTIME_ACTIVE'});}finally{await runtime.close();}
  await maintainQuantStorage({db,budget,apply:true,...offline});await assert.rejects(readFile(path.join(root,orphan,'manifest.json')),error=>error.code==='ENOENT');assert.ok(await readFile(path.join(root,kept.dataset_id,'manifest.json'),'utf8'));await assertQuantStorageOwner(db,root);
});

let prepared;
async function v2Fixture(){
  if(prepared)return prepared;
  await db.query("UPDATE quant_research_executor_mode SET mode='FOUNDATION'");
  const owner=(await new Store(db).createUser({email:randomUUID()+'@example.test',passwordHash:'fixture',role:'ADMIN'})).id;
  const pineImport=randomUUID(),deploymentId=randomUUID(),f=fixture();
  const policy={paperTrading:true,requireReduceOnlySell:true,equities:{'binance-global':1000},balances:{'binance-global':1000}};
  const capital={broker:'binance-global',configuredEquity:'1000',configuredBalance:'1000'};
  const snapshot={source_hash:hash(source),artifact_hash:hash('retention-fixture'),market:{broker:'binance-global',symbol:'BTCUSDT',timeframe:'1'},
    policy,policy_hash:hash(canonical(policy)),capital:[capital],funding_cutoff:0,
    membership:[{pine_import_id:pineImport,source_version:1,source_hash:hash(source),analysis:f.analysis}],
    selection:{...f.selection,bindings:[],fixed_inputs:f.analysis.inputs}};
  const sourceRow={source,source_hash:hash(source),analysis:f.analysis};
  const deployment={deployment_id:deploymentId,pine_import_id:pineImport,source_version:1,snapshot_hash:hash(canonical(snapshot))};
  await db.query('INSERT INTO pine_sources VALUES($1,$2,$2,1,$3,$4,$5,$6,$7)',
    [pineImport,owner,hash(source),'Retention synthetic fixture',source,JSON.stringify(f.analysis),1]);
  await db.query("INSERT INTO pine_deployments VALUES($1,$2,$2,$3,1,$4,$5,'READY',1)",
    [deploymentId,owner,pineImport,JSON.stringify(snapshot),deployment.snapshot_hash]);
  const lock=lockInputs(f.analysis,snapshot.selection,f.slots,f.bridge_domains),plan=candidatePlan(lock,25,27);
  const start=1800000000000,count=3250,model={version:'paper-close-v1',price_tick:.01,quantity_step:.001,
    fee_bps:10,slippage_bps:1,risk_percent:1,data_profile:'closed-ohlcv-atr14-v1'};
  const contract=buildResearchContractV2({owner_id:owner,bot_id:owner,deployment,source:sourceRow,snapshot,lock,plan,model,rules:RULES,
    capital,engine_hash:hash('synthetic-retention-engine'),dataset:{start_time:start,end_time:start+(count-1)*60000,warmup_bars:1250,content_digest:hash('synthetic-verified-range')}});
  const bars=Array.from({length:count},(_,i)=>({time:start+i*60000,open:'100',high:'101',low:'99',close:'100',volume:'1',
    atr14:'2',price_tick:'0.01',quantity_step:'0.001'}));
  // Publication reserves the bounded writer envelope, beyond the tiny legacy maintenance fixture budget.
  const publicationBudget=new StorageBudget({root,diskQuotaBytes:128*1024*1024,tempQuotaBytes:64*1024*1024,freeFloorBytes:0});
  const research=new ResearchDatasetStore({root,storageBudget:publicationBudget});
  const references=await research.publish(pendingMetadata(contract),bars,{model});
  const binding=datasetBindingParameters(contract,{references,dataset_sha256:hash(canonical(bars))});
  prepared={owner,contract,binding,references,research,bars};return prepared;
}

async function clearResearch(){
  // Preserve the original terminal foundation reference and its storage namespace.
  // TRUNCATE is test-fixture teardown; immutable contract/checkpoint triggers remain enabled.
  await db.query('TRUNCATE quant_research_chunks,quant_job_steps,quant_research_foundation,quant_jobs');
}
async function researchJob(contract,{status='QUEUED',evaluations=0}={}){
  const runId=randomUUID();
  await db.query(`INSERT INTO quant_jobs(run_id,owner_id,bot_id,deployment_id,idempotency_key,submission_hash,
    contract_hash,contract,status,created_at,updated_at,deadline,evaluations_started)
    VALUES($1,$2,$2,$3,$4,$5,$6,$7,$8,1,1,900001,$9)`,
    [runId,contract.owner_id,contract.deployment_id,randomUUID(),hash('submission'),hash(canonical(contract)),JSON.stringify(contract),status,evaluations]);
  return runId;
}
async function bindingRow(runId,contract,binding,changes={}){
  const row={step_id:DATASET_BINDING_STEP_ID,kind:DATASET_BINDING_KIND,parameters:binding,
    identity_hash:datasetBindingIdentity(contract,binding),next_bar:0,checkpoint:null,checkpoint_hash:null,unit_name:null,unit_token:null,...changes};
  // Labelled test-setup exception: the jobs above may already be terminal, and the freeze refuses a child insert under a terminal run.
  await withFreezeInsertsPaused(db,()=>db.query(`INSERT INTO quant_research_chunks(run_id,step_id,kind,parameters,identity_hash,next_bar,checkpoint,checkpoint_hash,unit_name,unit_token)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [runId,row.step_id,row.kind,JSON.stringify(row.parameters),row.identity_hash,row.next_bar,row.checkpoint===null?null:JSON.stringify(row.checkpoint),row.checkpoint_hash,row.unit_name,row.unit_token]));
}
async function retainedNames(){
  let names;
  const inspect={root,maintenance:async({retainedNames,assertExclusive})=>{await assertExclusive();names=retainedNames;return {applied:false};}};
  await maintainQuantStorage({db,budget:inspect,...offline});return new Set(names);
}
const invalidRetention=()=>assert.rejects(maintainQuantStorage({db,budget,...offline}),{code:'STORAGE_REFERENCE_INVALID'});

test('V2 binding retains raw and ATR14 sidecar in every research status (P11)',async()=>{
  const f=await v2Fixture();
  try{
    for(const status of ['QUEUED','RUNNING','SUCCEEDED','NO_VALID_CANDIDATE','FAILED','CANCELLED','TIMED_OUT']){
      await clearResearch();const runId=await researchJob(f.contract,{status});await bindingRow(runId,f.contract,f.binding);
      const names=await retainedNames();assert.ok(names.has(f.references.raw.dataset_id),status);
      assert.ok(names.has('atr14-'+f.references.sidecar.sha256+'.json'),status);
    }
  }finally{await clearResearch();}
});

test('V2 without binding permits only pending zero-work jobs; completed work and successful status fail closed (P11)',async()=>{
  const f=await v2Fixture();
  try{
    for(const status of ['QUEUED','RUNNING','FAILED','CANCELLED','TIMED_OUT']){
      await clearResearch();await researchJob(f.contract,{status});const names=await retainedNames();
      assert.equal(names.has(f.references.raw.dataset_id),false,status);assert.equal(names.has('atr14-'+f.references.sidecar.sha256+'.json'),false,status);
    }
    for(const status of ['SUCCEEDED','NO_VALID_CANDIDATE']){
      await clearResearch();await researchJob(f.contract,{status});await invalidRetention();
    }
    await clearResearch();await researchJob(f.contract,{evaluations:1});await invalidRetention();
    await clearResearch();let runId=await researchJob(f.contract);
    await db.query("INSERT INTO quant_research_chunks(run_id,step_id,kind,parameters,identity_hash) VALUES($1,'candidate:000','CANDIDATE','{}',$2)",[runId,hash('candidate')]);
    await invalidRetention();
    await clearResearch();runId=await researchJob(f.contract);
    await db.query("INSERT INTO quant_job_steps VALUES($1,'candidate:000','CANDIDATE','{}','{}',1)",[runId]);
    await invalidRetention();
  }finally{await clearResearch();}
});

test('malformed V2 binding row and parameters refuse retention before maintenance (P11)',async()=>{
  const f=await v2Fixture();
  const changes=[{kind:'CANDIDATE'},{identity_hash:hash('wrong-identity')},{next_bar:1},{checkpoint:{}},
    {checkpoint_hash:hash('checkpoint')},{unit_name:'stale.service'},{unit_token:randomUUID()}];
  const changed=structuredClone(f.binding);changed.bar_count++;
  changes.push({parameters:changed,identity_hash:hash(canonical({contract:f.contract,parameters:changed,kind:DATASET_BINDING_KIND}))});
  const extra={...f.binding,extra:'unsupported'};
  changes.push({parameters:extra,identity_hash:hash(canonical({contract:f.contract,parameters:extra,kind:DATASET_BINDING_KIND}))});
  try{for(const mutation of changes){await clearResearch();const runId=await researchJob(f.contract);await bindingRow(runId,f.contract,f.binding,mutation);await invalidRetention();}}
  finally{await clearResearch();}
});

test('orphan PREPARE on legacy or unknown research versions fails closed; valid V1 remains retained (P11)',async()=>{
  const f=await v2Fixture(),v1=materializeExecutionContract(f.contract,f.binding);
  try{
    await clearResearch();await researchJob(v1,{status:'SUCCEEDED'});let names=await retainedNames();
    assert.ok(names.has(f.references.raw.dataset_id));assert.ok(names.has('atr14-'+f.references.sidecar.sha256+'.json'));
    for(const contract of [{...v1,execution_backend:'legacy'},{...v1,version:'unknown-research-version'},v1]){
      await clearResearch();const runId=await researchJob(contract,{status:'FAILED'});await bindingRow(runId,f.contract,f.binding);await invalidRetention();
    }
    await clearResearch();await researchJob({...v1,version:'unknown-research-version'},{status:'FAILED'});await invalidRetention();
    await clearResearch();const runId=await researchJob(f.contract);
    await bindingRow(runId,f.contract,f.binding,{step_id:'unexpected-prepare'});await invalidRetention();
  }finally{await clearResearch();}
});

test('pending research V2 foundation requests need null checkpoint and zero offset (P11)',async()=>{
  const f=await v2Fixture(),request=expectedFoundationRequestV2(f.contract,900000);
  await db.query('INSERT INTO quant_foundation_owners(owner_id) VALUES($1) ON CONFLICT DO NOTHING',[f.owner]);
  for(const {checkpoint,nextBar} of [{checkpoint:null,nextBar:0},{checkpoint:{},nextBar:0},{checkpoint:null,nextBar:1}]){
    const id=randomUUID();
    await db.query(`INSERT INTO quant_foundation_jobs(job_id,owner_id,idempotency_key,contract,contract_hash,status,created_at,deadline_at,checkpoint,next_bar)
      VALUES($1,$2,$3,$4,$5,'QUEUED',1,900001,$6,$7)`,
      [id,f.owner,randomUUID(),JSON.stringify(request),hash(canonical(request)),checkpoint===null?null:JSON.stringify(checkpoint),nextBar]);
    try{if(checkpoint===null&&nextBar===0)await retainedNames();else await invalidRetention();}
    finally{await db.query('DELETE FROM quant_foundation_jobs WHERE job_id=$1',[id]);}
  }
});

test('old bound V2 artifacts survive apply while an unbound raw orphan is removed (P11)',async()=>{
  const f=await v2Fixture(),old=new Date(Date.now()-3*86400000);
  const rawBars=f.bars.map(({time,open,high,low,close,volume})=>({time,open,high,low,close,volume}));
  const orphan=await f.research.raw.publish({...f.references.raw.metadata,cutoff:f.references.raw.metadata.cutoff+60000},rawBars);
  async function ageDataset(id){for(const filename of await readdir(path.join(root,id)))await utimes(path.join(root,id,filename),old,old);await utimes(path.join(root,id),old,old);}
  await ageDataset(f.references.raw.dataset_id);await ageDataset(orphan.dataset_id);
  const sidecar=path.join(root,'atr14-'+f.references.sidecar.sha256+'.json');await utimes(sidecar,old,old);
  try{
    const runId=await researchJob(f.contract,{status:'CANCELLED'});await bindingRow(runId,f.contract,f.binding);
    const dry=await maintainQuantStorage({db,budget,...offline});
    assert.ok(dry.candidates.some(item=>item.name===orphan.dataset_id));
    assert.equal(dry.candidates.some(item=>item.name===f.references.raw.dataset_id||item.name===path.basename(sidecar)),false);
    await maintainQuantStorage({db,budget,apply:true,...offline});
    await assert.rejects(readFile(path.join(root,orphan.dataset_id,'manifest.json')),error=>error.code==='ENOENT');
    assert.ok(await readFile(path.join(root,f.references.raw.dataset_id,'manifest.json'),'utf8'));assert.ok(await readFile(sidecar,'utf8'));
    await assertQuantStorageOwner(db,root);
  }finally{await clearResearch();}
});

// ---------------------------------------------------------------------------------------------------------------
// F2/F3 P3: offline lock-only repair (F2d) through maintainQuantStorage. The lock facts (/proc, boot id, kill) come from
// StorageBudget seams and the orphan read gets fake unit, /proc and cmdline seams, so every row runs on any host.
// Rows that read the real /proc skip on win32.
// ---------------------------------------------------------------------------------------------------------------
const BOOT_A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',BOOT_B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NS_A='pid:[4026531836]',TOKEN_DEAD='11111111-1111-4111-8111-111111111111',DEAD_PID=4000;
const errno=code=>Object.assign(new Error(code),{code});
const v2Owner=(overrides={})=>({v:2,pid:DEAD_PID,createdAt:1700000000000,token:TOKEN_DEAD,startTicks:'777',bootId:BOOT_A,pidNs:NS_A,...overrides});
const lockPath=()=>path.join(root,'.storage-lock');
async function plantLock(owner){await mkdir(lockPath());if(owner!==undefined)await writeFile(path.join(lockPath(),'owner.json'),JSON.stringify(owner));}
const dropLock=()=>rm(lockPath(),{recursive:true,force:true});
async function lockImage(){
  try{
    const names=(await readdir(lockPath())).sort(),files={};
    for(const name of names)files[name]=await readFile(path.join(lockPath(),name),'utf8');
    return {names,files};
  }catch(error){if(error.code==='ENOENT')return null;throw error;}
}
/** A fake POSIX world for the StorageBudget seams. world.writes lists every lock-path write call. */
function lockWorld(extra={}){
  const world={pid:7000,boot:BOOT_A,pidNs:NS_A,alive:new Set(),writes:[],...extra};
  const logged=name=>async(...args)=>{world.writes.push(name);return fsp[name](...args);};
  world.seams={
    getpid:()=>world.pid,getuid:()=>1000,
    readSelfStat:async()=>`${world.pid} (node) S ${Array.from({length:18},()=>'0').join(' ')} 5000 0 0`,
    readBootId:async()=>world.boot+'\n',readPidNs:async()=>world.pidNs,
    procLstat:async pid=>{if(world.alive.has(pid))return {};throw errno('ENOENT');},
    kill:pid=>{if(!world.alive.has(pid))throw errno('ESRCH');return true;},
    // The lock directory looks like a POSIX 0700 directory owned by the fake uid, whatever the host reports.
    lstat:async filename=>{
      const stat=await fsp.lstat(filename);
      if(path.basename(filename)!=='.storage-lock')return stat;
      return Object.assign(Object.create(Object.getPrototypeOf(stat)),stat,{uid:1000,mode:(stat.mode&~0o777)|0o700});
    },
    sleep:async()=>{},
    mkdir:logged('mkdir'),rename:logged('rename'),link:logged('link'),unlink:logged('unlink'),rm:logged('rm'),rmdir:logged('rmdir')
  };
  return world;
}
const lockBudget=world=>new StorageBudget({root,diskQuotaBytes:3*1024*1024,tempQuotaBytes:3*1024*1024,freeFloorBytes:0,seams:world.seams});
/** Fake unit list, /proc listing and cmdline reads. procs maps a pid text to a cmdline text, a Buffer or an Error. */
function orphanWorld({units='',procs={},listError=false,pid=7000,onList}={}){
  const world={listCalls:0,unitsCalls:0,pid};
  world.seams={pid,
    units:async()=>{world.unitsCalls++;if(units instanceof Error)throw units;return units;},
    listProc:async()=>{world.listCalls++;if(listError)throw errno('EACCES');if(onList)onList(world);return ['self','1',...Object.keys(procs)];},
    readCmdline:async entry=>{const value=procs[entry];if(value instanceof Error)throw value;return Buffer.isBuffer(value)?value:Buffer.from(value??'');}};
  return world;
}
const withJobs=jobs=>({...offline,manager:{...offline.manager,jobs:async()=>jobs}});
const repair=(world,orphans,extra={})=>maintainQuantStorage({db,budget:lockBudget(world),apply:true,recoverStaleLock:true,lockOnly:true,
  ...offline,orphanSeams:orphans.seams,...extra});
const ioControlsFixture={version:'quant-io-v1',device:'8:0',devicePath:'/dev/sda',
  main:{readBytesPerSecond:1048576,writeBytesPerSecond:1048576},evaluator:{readBytesPerSecond:1048576,writeBytesPerSecond:1048576}};
// Device 8:1 is a partition of the reviewed device 8:0; 9:1 sits on another disk.
const deviceSeams=(dev=2049)=>({statter:async()=>({dev}),resolver:async location=>{
  const table={'/sys/dev/block/8:1':'/sys/devices/pci0/block/sda/sda1','/sys/dev/block/8:0':'/sys/devices/pci0/block/sda','/sys/dev/block/9:1':'/sys/devices/pci0/block/sdb/sdb1'};
  if(table[location])return table[location];throw errno('ENOENT');}});
function spyDb(log={sql:[],connects:0}){
  const proxy={pool:{connect:async()=>{
    log.connects++;
    const client=await db.pool.connect(),run=client.query.bind(client),release=client.release.bind(client);
    client.query=(sql,params)=>{log.sql.push(String(sql));return run(sql,params);};
    client.release=(...args)=>{client.query=run;client.release=release;return release(...args);};
    return client;
  }}};
  return {proxy,log};
}
const spyBudget=()=>{const spy={root,calls:[],maintenance:async options=>{spy.calls.push(options);return {applied:true,lockOnly:options.lockOnly===true,lock:'ABSENT',staleReservations:0,candidates:[]};}};return spy;};
const dsMetadata={version:'spot-dataset-v1',venue:'binance-global',market:'SPOT',symbol:'BTCUSDT',timeframe:'1',start_time:60000,end_time:180000,warmup_bars:0,total_bars:2,cutoff:180000,source:'binance-spot-klines-v1'};
const dsBars=[60000,120000].map(time=>({time,open:'100',high:'102',low:'99',close:'101',volume:'1'}));

test('lock-only repair adopts a dead version 2 owner, reads the orphans three times and deletes no artifact (F2d, M-F2-24)',async()=>{
  const store=new DatasetStore({root,storageBudget:budget}),old=new Date(Date.now()-3*86400000);
  const orphan=(await store.publish({...dsMetadata,cutoff:300000},dsBars)).dataset_id;
  for(const file of ['manifest.json','chunk-00000.jsonl'])await utimes(path.join(root,orphan,file),old,old);
  await utimes(path.join(root,orphan),old,old);
  const dry=await maintainQuantStorage({db,budget,...offline});
  assert.ok(dry.candidates.some(item=>item.name===orphan),'the aged orphan is a deletion candidate of the full pass');
  await plantLock(v2Owner());
  const world=lockWorld(),orphans=orphanWorld(),before=(await readdir(root)).filter(name=>name!=='.storage-lock').sort();
  try{
    const result=await repair(world,orphans);
    assert.deepEqual(result,{applied:true,lockOnly:true,lock:'ADOPTED',staleReservations:0,candidates:[]});
    assert.equal(orphans.listCalls,3,'twice before the effect and once after');assert.equal(orphans.unitsCalls,3);
    assert.equal(await lockImage(),null);
    assert.deepEqual((await readdir(root)).sort(),before,'only the lock went');
    assert.ok(await readFile(path.join(root,orphan,'manifest.json'),'utf8'),'lock-only never falls through into the full pass');
  }finally{await dropLock();await rm(path.join(root,orphan),{recursive:true,force:true});}
});

test('lock-only repair returns ABSENT for no lock after one orphan read',async()=>{
  const world=lockWorld(),orphans=orphanWorld();
  assert.deepEqual(await repair(world,orphans),{applied:true,lockOnly:true,lock:'ABSENT',staleReservations:0,candidates:[]});
  assert.equal(orphans.listCalls,1);assert.deepEqual(world.writes,[]);
});

test('lock-only repair with the runtime lock held refuses RECOVERY_RUNTIME_ACTIVE and reads nothing',async()=>{
  await plantLock(v2Owner());
  const world=lockWorld(),orphans=orphanWorld(),before=await lockImage(),runtime=new PostgresDatabase({connectionString:url.toString()});
  try{
    await runtime.runtimeLock();
    await assert.rejects(repair(world,orphans),{code:'RECOVERY_RUNTIME_ACTIVE'});
    assert.equal(orphans.listCalls,0);assert.deepEqual(world.writes,[]);assert.deepEqual(await lockImage(),before);
  }finally{await runtime.close();await dropLock();}
});

test('lock-only repair refuses a live orphan signal and writes no lock change (M-F2-26, M-F2-27)',async()=>{
  const unitRow='robot-quant-x.service loaded active running robot quant child';
  const cases=[
    ['loaded unit row',{units:unitRow},{},'STORAGE_LOCK_OWNER_ALIVE'],
    ['robot-quant- job row',{},{jobs:'12 robot-quant-y.service start running\n1 jobs listed.'},'STORAGE_LOCK_OWNER_ALIVE'],
    ['io-profile-worker.js argv',{procs:{'4242':'node\0/opt/robot/src/io-profile-worker.js\0--job'}},{},'STORAGE_LOCK_OWNER_ALIVE'],
    ['capped cmdline',{procs:{'4242':Buffer.alloc(4096,0x61)}},{},'STORAGE_MAINTENANCE_GUARD'],
    ['unit list failure',{units:errno('RECOVERY_COMMAND_FAILED')},{},'STORAGE_MAINTENANCE_GUARD'],
    ['unlistable /proc',{listError:true},{},'STORAGE_MAINTENANCE_GUARD'],
    ['unreadable cmdline',{procs:{'4242':errno('EACCES')}},{},'STORAGE_MAINTENANCE_GUARD']
  ];
  for(const [name,orphanOptions,guard,code] of cases){
    await plantLock(v2Owner());
    const world=lockWorld(),orphans=orphanWorld(orphanOptions),before=await lockImage();
    try{
      await assert.rejects(repair(world,orphans,{...withJobs(guard.jobs??'')}),{code},name);
      assert.deepEqual(world.writes,[],name);assert.deepEqual(await lockImage(),before,name);
    }finally{await dropLock();}
  }
  // A hit that shows up only on the second read, still before the first effect.
  await plantLock(v2Owner());
  const world=lockWorld(),procs={},orphans=orphanWorld({procs,onList:state=>{if(state.listCalls===2)procs['4242']='python3\0io_runtime_probe.py';}}),before=await lockImage();
  try{
    await assert.rejects(repair(world,orphans),{code:'STORAGE_LOCK_OWNER_ALIVE'});
    assert.equal(orphans.listCalls,2);assert.deepEqual(world.writes,[]);assert.deepEqual(await lockImage(),before);
  }finally{await dropLock();}
});

test('orphan read matches the reviewed argv names and module, skips this process and fails closed',async()=>{
  const manager={jobs:async()=>''};
  const read=(options,orphanOptions={})=>quantStorageOrphanRead({manager,...orphanWorld(options).seams,...orphanOptions})();
  const maintenanceArgv='node\0/opt/robot/scripts/quant-storage-maintenance.mjs\0--offline\0--apply';
  await read({procs:{'7000':maintenanceArgv},pid:7000});
  await assert.rejects(read({procs:{'7001':maintenanceArgv},pid:7000}),{code:'STORAGE_LOCK_OWNER_ALIVE'});
  await assert.rejects(read({procs:{'7000':'node\0io-profile-worker.js'},pid:7000}),{code:'STORAGE_LOCK_OWNER_ALIVE'},'own pid is skipped for the maintenance script only');
  for(const argv of ['node\0io-profile-worker.js','node\0/a/b/io-profile-worker.js','python3\0/x/io_runtime_probe.py','node\0measure-d6-prepare-begin.mjs\0--x',
    'python3\0-m\0quant_lab.tests.quant_process_probe\0--serve','sh\0-c\0true\0/y/quant-storage-maintenance.mjs'])
    await assert.rejects(read({procs:{'4242':argv}}),{code:'STORAGE_LOCK_OWNER_ALIVE'},argv);
  for(const argv of ['','node\0io-profile-worker.js.bak','node\0my-io-profile-worker.js','python3\0-m\0quant_lab.tests.quant_process_probe2','node\0-e\0io-profile-worker.js --x'])
    await read({procs:{'4242':argv}});
  await read({procs:{'4242':errno('ENOENT'),'4243':errno('ESRCH')}});
  await assert.rejects(read({procs:{'4242':errno('EIO')}}),{code:'STORAGE_MAINTENANCE_GUARD'});
  await assert.rejects(read({procs:{'4242':Buffer.alloc(4096,0x61)}}),{code:'STORAGE_MAINTENANCE_GUARD'},'a read that reaches the 4096 byte cap refuses');
  await read({procs:{'4242':Buffer.alloc(4095,0x61)}});
  await read({procs:{'4242':Buffer.concat([Buffer.alloc(4000,0x61),Buffer.from('\0')])}});
  await assert.rejects(read({units:' robot-quant-x.service loaded\n'}),{code:'STORAGE_LOCK_OWNER_ALIVE'});
  await assert.rejects(read({units:errno('RECOVERY_COMMAND_TIMEOUT')}),{code:'STORAGE_MAINTENANCE_GUARD'});
  await assert.rejects(read({listError:true}),{code:'STORAGE_MAINTENANCE_GUARD'});
  await assert.rejects(quantStorageOrphanRead({manager:{jobs:async()=>'1 robot-quant-z.service start'},...orphanWorld().seams})(),{code:'STORAGE_LOCK_OWNER_ALIVE'});
  await assert.rejects(quantStorageOrphanRead({manager:{jobs:async()=>{throw errno('RECOVERY_COMMAND_FAILED');}},...orphanWorld().seams})(),{code:'STORAGE_MAINTENANCE_GUARD'});
  await assert.rejects(quantStorageOrphanRead({manager:{},...orphanWorld().seams})(),{code:'STORAGE_MAINTENANCE_GUARD'});
});

test('lock-only repair runs no reference query; the full pass does (O-F2-3, M-F2-24)',async()=>{
  const lockOnly=spyDb(),full=spyDb(),referenceTable=/quant_jobs|quant_foundation_jobs|quant_research_chunks|quant_job_steps/;
  const spy=spyBudget();
  await maintainQuantStorage({db:lockOnly.proxy,budget:spy,apply:true,recoverStaleLock:true,lockOnly:true,...offline,orphanSeams:orphanWorld().seams});
  assert.ok(lockOnly.log.sql.some(sql=>/schema_version/.test(sql)),'the schema check stays');
  assert.ok(lockOnly.log.sql.some(sql=>/quant_storage_namespace/.test(sql)),'the owner binding check stays');
  assert.deepEqual(lockOnly.log.sql.filter(sql=>referenceTable.test(sql)),[]);
  await maintainQuantStorage({db:full.proxy,budget:spyBudget(),...offline});
  assert.ok(full.log.sql.some(sql=>referenceTable.test(sql)),'control: the full pass runs the reference scan');
});

test('lock-only repair passes the exact maintenance contract and keeps the schema and owner checks',async()=>{
  const spy=spyBudget(),probe=async()=>{};
  const result=await maintainQuantStorage({db,budget:spy,apply:true,recoverStaleLock:true,lockOnly:true,allowTokenless:true,orphanRead:probe,...offline});
  assert.deepEqual(result,{applied:true,lockOnly:true,lock:'ABSENT',staleReservations:0,candidates:[]});
  assert.equal(spy.calls.length,1);
  const [options]=spy.calls;
  assert.deepEqual(Object.keys(options).sort(),['allowTokenless','apply','assertExclusive','exclusiveOffline','lockOnly','orphanRead','recoverStaleLock','retainedNames']);
  assert.deepEqual([options.lockOnly,options.recoverStaleLock,options.apply,options.exclusiveOffline,options.allowTokenless],[true,true,true,true,true]);
  assert.deepEqual(options.retainedNames,[]);assert.equal(options.orphanRead,probe);assert.equal(typeof options.assertExclusive,'function');
  const guarded=spyBudget(),orphanProbe=async()=>assert.fail('the orphan read must not run');
  const marker=path.join(root,'.database-owner.json'),original=await readFile(marker,'utf8');
  await writeFile(marker,original.replace(/"database_hash":"[a-f0-9]+"/,'"database_hash":"'+'d'.repeat(64)+'"'));
  try{await assert.rejects(maintainQuantStorage({db,budget:guarded,apply:true,recoverStaleLock:true,lockOnly:true,orphanRead:orphanProbe,...offline}),{code:'STORAGE_DATABASE_BINDING_MISMATCH'});}
  finally{await writeFile(marker,original);}
  assert.deepEqual(guarded.calls,[]);
});

test('lock-only flags are checked in the library before any database use (M-F2-25)',async()=>{
  const bad=[{lockOnly:true,apply:true},{lockOnly:true,recoverStaleLock:true},{lockOnly:true},{allowTokenless:true},{allowTokenless:true,apply:true,recoverStaleLock:true}];
  for(const options of bad){
    const spy=spyDb(),budgetSpy=spyBudget();
    await assert.rejects(maintainQuantStorage({db:spy.proxy,budget:budgetSpy,...offline,...options}),{code:'STORAGE_MAINTENANCE_GUARD'},JSON.stringify(options));
    assert.equal(spy.log.connects,0);assert.deepEqual(budgetSpy.calls,[]);
  }
  const spy=spyDb();
  await assert.rejects(maintainQuantStorage({db:spy.proxy,budget:spyBudget(),apply:true,recoverStaleLock:true,lockOnly:true,ioControls:{version:'quant-io-v1'},...offline}),{code:'QUANT_IO_CONTROLS_REQUIRED'});
  assert.equal(spy.log.connects,0);
});

test('token-less lock needs allowTokenless; a parse failure refuses before any lock write (F2d)',async()=>{
  for(const forms of [{},{owner:true}]){
    await mkdir(lockPath());if(forms.owner)await writeFile(path.join(lockPath(),'owner.json'),'');
    const world=lockWorld(),orphans=orphanWorld(),before=await lockImage();
    try{
      await assert.rejects(repair(world,orphans),{code:'STORAGE_LOCK_TOKENLESS'});
      assert.deepEqual(world.writes,[]);assert.deepEqual(await lockImage(),before);
      assert.deepEqual(await repair(world,orphans,{allowTokenless:true}),{applied:true,lockOnly:true,lock:'TOKENLESS_REMOVED',staleReservations:0,candidates:[]});
      assert.equal(await lockImage(),null);
    }finally{await dropLock();}
  }
  const ledger=path.join(root,'.storage-reservations');await mkdir(ledger,{recursive:true});
  for(const [name,content] of [['aaaaaaaa-0000-4000-8000-000000000001.json','{'],['notes.txt','x']]){
    const record=path.join(ledger,name);await writeFile(record,content);await plantLock(v2Owner());
    const world=lockWorld(),orphans=orphanWorld(),before=await lockImage();
    try{
      await assert.rejects(repair(world,orphans),{code:'STORAGE_ACCOUNTING_FAILED'},name);
      assert.deepEqual(world.writes,[],name);assert.deepEqual(await lockImage(),before,name);
    }finally{await dropLock();await rm(record,{force:true});}
  }
});

test('the other-boot proof reaches the repair only after the device check passes (SB747 ruling 6)',async()=>{
  // Library level: what maintenance receives.
  const proofOf=async options=>{const spy=spyBudget();await maintainQuantStorage({db,budget:spy,orphanSeams:orphanWorld().seams,...offline,...options});return spy.calls[0];};
  const lockOnly={apply:true,recoverStaleLock:true,lockOnly:true};
  assert.equal('otherBootProof' in await proofOf(lockOnly),false,'no ioControls, no proof');
  assert.equal('otherBootProof' in await proofOf({...lockOnly,ioControls:{...ioControlsFixture,device:'4095:0'}}),false,'the real device check cannot pass for an unknown device');
  assert.equal('otherBootProof' in await proofOf({...lockOnly,ioControls:ioControlsFixture,deviceSeams:deviceSeams(0x901)}),false,'another disk gives no proof');
  assert.equal('otherBootProof' in await proofOf({...lockOnly,ioControls:ioControlsFixture,deviceSeams:{statter:async()=>{throw errno('ENOENT');},resolver:async()=>'/x'}}),false,'a failing check gives no proof');
  assert.equal((await proofOf({...lockOnly,ioControls:ioControlsFixture,deviceSeams:deviceSeams()})).otherBootProof,STORAGE_OTHER_BOOT_PROOF);
  // Without lockOnly the proof and the orphan read go only with recoverStaleLock, and nothing else changes.
  const pass=deviceSeams();
  const full=await proofOf({apply:true,recoverStaleLock:true,ioControls:ioControlsFixture,deviceSeams:pass});
  assert.deepEqual([full.otherBootProof,typeof full.orphanRead,full.lockOnly,full.recoverStaleLock],[STORAGE_OTHER_BOOT_PROOF,'function',undefined,true]);
  const plain=await proofOf({apply:true,ioControls:ioControlsFixture,deviceSeams:pass});
  assert.deepEqual(Object.keys(plain).sort(),['apply','assertExclusive','exclusiveOffline','recoverStaleLock','retainedNames']);
  // End to end: an owner from another boot.
  const cases=[
    ['no ioControls',{},false],
    ['failing device check',{ioControls:ioControlsFixture,deviceSeams:{statter:async()=>{throw errno('EIO');},resolver:async()=>'/x'}},false],
    ['device on another disk',{ioControls:ioControlsFixture,deviceSeams:deviceSeams(0x901)},false],
    ['passing device check',{ioControls:ioControlsFixture,deviceSeams:deviceSeams()},true]
  ];
  for(const [name,extra,adopted] of cases){
    await plantLock(v2Owner({bootId:BOOT_B,pid:DEAD_PID}));
    const world=lockWorld({alive:new Set([DEAD_PID])}),orphans=orphanWorld(),before=await lockImage();
    try{
      if(adopted)assert.equal((await repair(world,orphans,extra)).lock,'ADOPTED',name);
      else{
        await assert.rejects(repair(world,orphans,extra),{code:'STORAGE_LOCK_OWNER_ALIVE'},name);
        assert.deepEqual(world.writes,[],name);assert.deepEqual(await lockImage(),before,name);
      }
    }finally{await dropLock();}
  }
  // A same-boot dead owner needs no proof.
  await plantLock(v2Owner());
  try{assert.equal((await repair(lockWorld(),orphanWorld())).lock,'ADOPTED');}finally{await dropLock();}
});

test('maintenance script refuses bad flag combinations before any database use (M-F2-25)',async()=>{
  const script=fileURLToPath(new URL('../../scripts/quant-storage-maintenance.mjs',import.meta.url));
  const env={...process.env};
  for(const key of Object.keys(env))if(/^(?:DATABASE_URL|TEST_DATABASE_URL|PG|QUANT_)/.test(key))delete env[key];
  const run=(flags,extraEnv={})=>spawnSync(process.execPath,[script,...flags],{env:{...env,...extraEnv},encoding:'utf8',timeout:30000,windowsHide:true});
  const refused=(flags,message,extraEnv)=>{
    const result=run(flags,extraEnv);
    assert.notEqual(result.status,0,flags.join(' '));assert.match(result.stderr,message,flags.join(' '));
    assert.doesNotMatch(result.stderr,/DATABASE_URL is required/,'refused before any database object exists: '+flags.join(' '));
  };
  refused(['--lock-only'],/Offline maintenance requires --offline/);
  refused(['--lock-only','--apply','--recover-stale-lock'],/Offline maintenance requires --offline/);
  refused(['--offline','--lock-only'],/Lock-only repair requires/);
  refused(['--offline','--apply','--lock-only'],/Lock-only repair requires/);
  refused(['--offline','--recover-stale-lock','--lock-only'],/requires --apply/);
  refused(['--allow-tokenless'],/Offline maintenance requires --offline/);
  refused(['--offline','--apply','--recover-stale-lock','--allow-tokenless'],/Token-less lock removal requires --lock-only/);
  refused(['--offline','--allow-tokenless'],/Token-less lock removal requires --lock-only/);
  refused(['--offline','--apply','--recover-stale-lock','--lock-only','--force'],/Offline maintenance requires --offline/);
  refused(['--apply'],/Offline maintenance requires --offline/);
  // The accepted combinations get past the flag rules and stop at the missing environment.
  for(const flags of [['--offline','--apply','--recover-stale-lock','--lock-only'],['--offline','--apply','--recover-stale-lock','--lock-only','--allow-tokenless'],['--offline']])
    refused(flags,/QUANT_STORAGE_LIMITS_FILE and QUANT_RESEARCH_DATASET_ROOT required/);
  // Reviewed I/O controls are validated before the database object is built.
  const folder=await mkdtemp(path.join(os.tmpdir(),'quant-maint-flags-'));
  try{
    const limits=path.join(folder,'limits.json'),controls=path.join(folder,'controls.json');
    await writeFile(limits,JSON.stringify({diskQuotaBytes:1048576,tempQuotaBytes:1048576,freeFloorBytes:0}));
    const environment={QUANT_STORAGE_LIMITS_FILE:limits,QUANT_RESEARCH_DATASET_ROOT:folder,QUANT_IO_CONTROLS_FILE:controls};
    const flags=['--offline','--apply','--recover-stale-lock','--lock-only'];
    await writeFile(controls,JSON.stringify({version:'quant-io-v1'}));
    refused(flags,/QUANT_IO_CONTROLS_REQUIRED/,environment);
    await writeFile(controls,JSON.stringify(ioControlsFixture));
    const result=run(flags,environment);
    assert.notEqual(result.status,0);assert.match(result.stderr,/DATABASE_URL is required/,'valid controls pass; the next step is the database object');
  }finally{await rm(folder,{recursive:true,force:true});}
});

test('orphan read reads the real /proc and refuses a live reviewed argv and a capped cmdline',{skip:process.platform==='win32'},async t=>{
  const manager={jobs:async()=>''},units=async()=>'';
  try{await quantStorageOrphanRead({manager,units})();}catch(error){
    if(error.code==='STORAGE_MAINTENANCE_GUARD'){t.skip('this host has a process with a cmdline at the 4096 byte cap');return;}
    throw error;
  }
  const start=argument=>new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['-e',"process.stdout.write('ready');setTimeout(()=>{},30000)",argument],{stdio:['ignore','pipe','ignore']});
    child.once('error',reject);child.stdout.once('data',()=>resolve(child));
  });
  const hit=await start('io-profile-worker.js');
  try{await assert.rejects(quantStorageOrphanRead({manager,units})(),{code:'STORAGE_LOCK_OWNER_ALIVE'});}finally{hit.kill('SIGKILL');}
  const capped=await start('x'.repeat(6000));
  try{await assert.rejects(quantStorageOrphanRead({manager,units})(),{code:'STORAGE_MAINTENANCE_GUARD'});}finally{capped.kill('SIGKILL');}
  await quantStorageOrphanRead({manager,units})();
});
