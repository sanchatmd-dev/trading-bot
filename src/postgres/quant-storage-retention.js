import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {canonical,hash,fail} from '../pine-bridge/source.js';
import {DatasetStore} from '../quant-research/dataset-store.js';
import {STORAGE_OTHER_BOOT_PROOF} from '../quant-research/storage-budget.js';
import {assertIoStorageDevice,validateIoControls} from '../quant-research/io-controls.js';
import {withQuantOfflineGuard,loadQuantRecoveryPolicy} from './quant-foundation-recovery.js';
import {validateBackfillState,validateBackfillResult,foundationTotalBars,validateDatasetReference} from '../quant-research/foundation-contract.js';
import {validateProfileResult} from '../quant-research/profile-contract.js';
import {validateProfileEnrollmentReceipt} from '../quant-research/profile-contract-v2.js';
import {readProfileEnrollmentEvidence} from './quant-profile-enrollment-evidence.js';
import {RESEARCH_V2_VERSIONS,DATASET_BINDING_STEP_ID,DATASET_BINDING_KIND,
  validateResearchContractV2,validateFoundationResearchRequestV2,validateDatasetBindingV1,
  datasetBindingIdentity} from '../quant-research/research-contract-v2.js';

const markerName='.database-owner.json';
const artifact=name=>typeof name==='string'&&/^[a-f0-9]{64}$/.test(name);
const rootHash=root=>hash(path.resolve(root));
async function databaseHash(db){
  const {rows:[identity]}=await db.query("SELECT oid::text oid,datname,current_setting('port') port FROM pg_database WHERE datname=current_database()");
  if(!identity)throw fail('STORAGE_DATABASE_BINDING_MISMATCH');return hash(canonical(identity));
}

export async function bindQuantStorage(db,root) {
  if(!db.isTransaction)throw fail('STORAGE_OFFLINE_TRANSACTION_REQUIRED');
  await db.maintenanceLock();
  await new DatasetStore({root}).ready();
  const stat=await fs.lstat(root);if(!stat.isDirectory()||stat.isSymbolicLink())throw fail('UNSAFE_DATASET_PATH');
  const previous=(await db.query('SELECT * FROM quant_storage_namespace WHERE singleton')).rows[0];
  if(previous){await assertQuantStorageOwner(db,root);return;}
  // A new namespace may only adopt an empty root. Rebinding an existing cache
  // could otherwise permit one database to delete another database's evidence.
  if((await fs.readdir(root)).length)throw fail('STORAGE_BINDING_REQUIRES_EMPTY_ROOT');
  const owner={version:'quant-storage-owner-v1',store_id:randomUUID(),root_hash:rootHash(root),database_hash:await databaseHash(db)};
  const handle=await fs.open(path.join(root,markerName),'wx',0o600);
  try{await handle.writeFile(canonical(owner));await handle.sync();}finally{await handle.close();}
  await db.query('INSERT INTO quant_storage_namespace(singleton,store_id,root_hash,database_hash) VALUES(TRUE,$1,$2,$3)',[owner.store_id,owner.root_hash,owner.database_hash]);
}

export async function assertQuantStorageOwner(db,root) {
  const owner=(await db.query('SELECT store_id,root_hash,database_hash FROM quant_storage_namespace WHERE singleton')).rows[0];
  const filename=path.join(root,markerName),stat=await fs.lstat(filename);
  if(!owner||!stat.isFile()||stat.isSymbolicLink()||stat.size>1024)throw fail('STORAGE_DATABASE_BINDING_MISMATCH');
  const recorded=JSON.parse(await fs.readFile(filename,'utf8'));
  if(recorded.version!=='quant-storage-owner-v1'||recorded.store_id!==owner.store_id||recorded.root_hash!==owner.root_hash||owner.root_hash!==rootHash(root)||recorded.database_hash!==owner.database_hash||owner.database_hash!==await databaseHash(db))throw fail('STORAGE_DATABASE_BINDING_MISMATCH');
}

// F2d offline orphan read (D-F2-10). It lives here so the shared offline guard stays unchanged. Every closed code is a
// fail() code: STORAGE_LOCK_OWNER_ALIVE when something that could hold the storage lock is present, and
// STORAGE_MAINTENANCE_GUARD when the read itself cannot prove that nothing is (a failed, timed-out or capped read).
const ORPHAN_ARGV_NAMES=new Set(['io-profile-worker.js','io_runtime_probe.py','measure-d6-prepare-begin.mjs']);
const ORPHAN_MAINTENANCE_NAME='quant-storage-maintenance.mjs';
const ORPHAN_PROBE_MODULE='quant_lab.tests.quant_process_probe';
const ORPHAN_CMDLINE_CAP_BYTES=4096;
const ORPHAN_COMMAND_TIMEOUT_MS=10000;
const ORPHAN_COMMAND_OUTPUT_CAP_BYTES=65536;
const orphanGuardFailure=()=>fail('STORAGE_MAINTENANCE_GUARD');

/** Runs one command with no shell, a timeout and an output cap. A non-zero exit, a timeout, a spawn error or a capped output rejects. */
function boundedCommand(file,args,{timeoutMs=ORPHAN_COMMAND_TIMEOUT_MS,maxBytes=ORPHAN_COMMAND_OUTPUT_CAP_BYTES}={}) {
  return new Promise((resolve,reject)=>{
    let child,timer,done=false,size=0,errorSize=0;
    const chunks=[];
    const finish=(failure,value)=>{
      if(done)return;
      done=true;clearTimeout(timer);
      if(failure){try{child?.kill('SIGKILL');}catch{/* the child already ended */}reject(failure);}else resolve(value);
    };
    try{child=spawn(file,args,{windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});}catch{reject(orphanGuardFailure());return;}
    timer=setTimeout(()=>finish(orphanGuardFailure()),timeoutMs);
    child.stdout.on('data',data=>{size+=data.length;if(size>maxBytes)finish(orphanGuardFailure());else chunks.push(data);});
    child.stderr.on('data',data=>{errorSize+=data.length;if(errorSize>4096)finish(orphanGuardFailure());});
    child.on('error',()=>finish(orphanGuardFailure()));
    child.on('close',code=>finish(code===0?null:orphanGuardFailure(),Buffer.concat(chunks).toString('utf8')));
  });
}

const listRobotQuantUnits=()=>boundedCommand('systemctl',['--user','list-units','--all','--no-legend','--plain','--no-pager','robot-quant-*']);
const listProcEntries=()=>fs.readdir('/proc');
async function readProcCmdline(entry) {
  const handle=await fs.open('/proc/'+entry+'/cmdline','r');
  try {
    const buffer=Buffer.alloc(ORPHAN_CMDLINE_CAP_BYTES);
    const {bytesRead}=await handle.read(buffer,0,ORPHAN_CMDLINE_CAP_BYTES,0);
    return buffer.subarray(0,bytesRead);
  } finally {await handle.close();}
}

/**
 * Builds the offline orphan read that StorageBudget.maintenance calls around its lock repair. One call proves, for this
 * moment, that no unit, job or process that could own the storage lock exists:
 *  1. `systemctl --user list-units --all robot-quant-*` prints nothing;
 *  2. the guard manager's jobs() output holds no robot-quant- row;
 *  3. no numeric /proc entry (all uids) has an argv with the basename io-profile-worker.js, io_runtime_probe.py,
 *     measure-d6-prepare-begin.mjs or quant-storage-maintenance.mjs (this process excepted), or the argument
 *     quant_lab.tests.quant_process_probe.
 * Seams (tests only): units() returns the list-units text, listProc() the /proc entry names, readCmdline(entry) the first
 * ORPHAN_CMDLINE_CAP_BYTES bytes of one cmdline (a result at the cap refuses), pid the own pid.
 */
export function quantStorageOrphanRead({manager,units=listRobotQuantUnits,listProc=listProcEntries,readCmdline=readProcCmdline,pid=process.pid}={}) {
  return async function quantStorageOrphanReadOnce() {
    let listed;
    try {listed=await units();} catch {throw orphanGuardFailure();}
    if(typeof listed!=='string'||listed.trim()!=='')throw typeof listed==='string'?fail('STORAGE_LOCK_OWNER_ALIVE'):orphanGuardFailure();
    if(typeof manager?.jobs!=='function')throw orphanGuardFailure();
    let jobs;
    try {jobs=await manager.jobs();} catch {throw orphanGuardFailure();}
    if(typeof jobs!=='string'||jobs.includes('robot-quant-'))throw typeof jobs==='string'?fail('STORAGE_LOCK_OWNER_ALIVE'):orphanGuardFailure();
    let entries;
    try {entries=await listProc();} catch {throw orphanGuardFailure();}
    if(!Array.isArray(entries))throw orphanGuardFailure();
    for(const entry of entries) {
      if(typeof entry!=='string'||!/^[0-9]+$/.test(entry))continue;
      let raw;
      try {raw=await readCmdline(entry);} catch(error) {
        if(error?.code==='ENOENT'||error?.code==='ESRCH')continue;
        throw orphanGuardFailure();
      }
      const bytes=Buffer.isBuffer(raw)?raw:typeof raw==='string'?Buffer.from(raw):null;
      if(!bytes||bytes.length>=ORPHAN_CMDLINE_CAP_BYTES)throw orphanGuardFailure();
      for(const arg of bytes.toString('utf8').split('\0').filter(Boolean)) {
        const name=path.posix.basename(arg);
        if(ORPHAN_ARGV_NAMES.has(name)||arg===ORPHAN_PROBE_MODULE||(name===ORPHAN_MAINTENANCE_NAME&&Number(entry)!==pid))
          throw fail('STORAGE_LOCK_OWNER_ALIVE');
      }
    }
  };
}

/** The other-boot proof (SB747 ruling 6): given only when I/O controls were supplied and this process proves the root sits on the reviewed device. */
async function storageOtherBootProof(root,controls,deviceSeams) {
  if(!controls)return undefined;
  try {await assertIoStorageDevice(root,controls.device,deviceSeams);return STORAGE_OTHER_BOOT_PROOF;} catch {return undefined;}
}

/** Authoritative retention root set includes terminal jobs and immutable
 * evidence. No age-based deletion of referenced objects is permitted.
 *
 * lockOnly (F2d, with apply and recoverStaleLock) repairs the storage lock and nothing else: it skips the reference scan
 * (O-F2-3, provisional) and returns the maintenance result {lock: ADOPTED|ABSENT|TOKENLESS_REMOVED}. allowTokenless is
 * only valid with lockOnly. ioControls (validated I/O controls) lets the repair prove a local device for an owner from
 * another boot. Test seams: orphanRead replaces the orphan read, orphanSeams feeds quantStorageOrphanRead, deviceSeams feeds
 * assertIoStorageDevice.
 */
export async function maintainQuantStorage({db,budget,apply=false,recoverStaleLock=false,policy,manager,inventory,settleMs,
  lockOnly=false,allowTokenless=false,ioControls,orphanRead,orphanSeams,deviceSeams}={}) {
  if(db.isTransaction)throw fail('STORAGE_OFFLINE_TRANSACTION_REQUIRED');
  if((lockOnly&&(!apply||!recoverStaleLock))||(allowTokenless&&!lockOnly))throw fail('STORAGE_MAINTENANCE_GUARD');
  const controls=ioControls===undefined||ioControls===null?null:validateIoControls(ioControls);
  policy??=await loadQuantRecoveryPolicy();
  return withQuantOfflineGuard({db,policy,manager,inventory,settleMs},async({query,assertExclusive,manager:guardManager})=>{
    const connection={query};
    const schema=(await query('SELECT version FROM schema_version')).rows;
    if(schema.length!==1||schema[0].version!==14)throw fail('STORAGE_SCHEMA_UNSUPPORTED');
    await assertQuantStorageOwner(connection,budget.root);
    // The lock step of StorageBudget.maintenance calls the orphan read itself (once for an absent lock, three times
    // otherwise); this module adds no call of its own.
    const orphans=recoverStaleLock?(orphanRead??quantStorageOrphanRead({...orphanSeams,manager:guardManager})):undefined;
    if(lockOnly) {
      const otherBootProof=await storageOtherBootProof(budget.root,controls,deviceSeams);
      const repaired=await budget.maintenance({lockOnly:true,recoverStaleLock:true,apply:true,exclusiveOffline:true,assertExclusive,
        orphanRead:orphans,allowTokenless,retainedNames:[],...(otherBootProof?{otherBootProof}:{})});
      return JSON.parse(JSON.stringify(repaired));
    }
    const retained=new Set([markerName]);
    const raw=value=>{
      if(!value||!artifact(value.dataset_id)||value.dataset_id!==value.sha256)throw fail('STORAGE_REFERENCE_INVALID');
      retained.add(value.dataset_id);
    };
    const research=(await query("SELECT run_id,contract,status,evaluations_started FROM quant_jobs WHERE contract->>'execution_backend'='quant-foundation-v1'")).rows;
    const chunks=(await query('SELECT * FROM quant_research_chunks')).rows;
    const chunksByRun=new Map();
    for(const chunk of chunks){
      if(!chunksByRun.has(chunk.run_id))chunksByRun.set(chunk.run_id,[]);
      chunksByRun.get(chunk.run_id).push(chunk);
    }
    const completed=(await query('SELECT DISTINCT run_id FROM quant_job_steps')).rows;
    const completedRuns=new Set(completed.map(row=>row.run_id));
    const v2=new Map();
    for(const row of research){
      const {contract}=row;
      if(contract.version===RESEARCH_V2_VERSIONS.contract){
        try{
          validateResearchContractV2(contract);
          const own=chunksByRun.get(row.run_id)??[];
          const binding=own.find(chunk=>chunk.step_id===DATASET_BINDING_STEP_ID);
          if(binding){
            if(binding.kind!==DATASET_BINDING_KIND||binding.next_bar!==0||binding.checkpoint!==null||
               binding.checkpoint_hash!==null||binding.unit_name!==null||binding.unit_token!==null||
               binding.identity_hash!==datasetBindingIdentity(contract,binding.parameters))throw fail('STORAGE_REFERENCE_INVALID');
            const checked=validateDatasetBindingV1(contract,binding.parameters);
            raw(checked.references.raw);
            retained.add('atr14-'+checked.references.sidecar.sha256+'.json');
          }else if(own.length||completedRuns.has(row.run_id)||row.evaluations_started!==0||
                   ['SUCCEEDED','NO_VALID_CANDIDATE'].includes(row.status))throw fail('STORAGE_REFERENCE_INVALID');
          v2.set(row.run_id,contract);
        }catch{throw fail('STORAGE_REFERENCE_INVALID');}
        continue;
      }
      if(contract.version!=='ql3a-research-job-v1')throw fail('STORAGE_REFERENCE_INVALID');
      const refs=contract.dataset?.references;raw(refs?.raw);
      const sha=refs?.sidecar?.sha256;if(typeof sha!=='string'||!/^[a-f0-9]{64}$/.test(sha))throw fail('STORAGE_REFERENCE_INVALID');
      retained.add('atr14-'+sha+'.json');
    }
    for(const chunk of chunks)if((chunk.step_id===DATASET_BINDING_STEP_ID||chunk.kind===DATASET_BINDING_KIND)&&
      (!v2.has(chunk.run_id)||chunk.step_id!==DATASET_BINDING_STEP_ID))throw fail('STORAGE_REFERENCE_INVALID');
    for(const row of (await query('SELECT job_id,contract,contract_hash,checkpoint,next_bar,result,status FROM quant_foundation_jobs')).rows){
      if(row.contract.version===RESEARCH_V2_VERSIONS.request){
        try{validateFoundationResearchRequestV2(row.contract);}catch{throw fail('STORAGE_REFERENCE_INVALID');}
        if(row.checkpoint!==null||row.next_bar!==0)throw fail('STORAGE_REFERENCE_INVALID');
        continue;
      }
      if(row.contract.kind==='PROFILE'){
        raw(validateDatasetReference(row.contract.dataset));
        if(row.status==='SUCCEEDED'){
          if(row.contract.version==='quant-foundation-v2'){
            try{
              const evidence=await readProfileEnrollmentEvidence({query},row.job_id);
              validateProfileEnrollmentReceipt(evidence??{});
              if(evidence.job.contract_hash!==row.contract_hash||canonical(evidence.job.contract)!==canonical(row.contract)||
                canonical(evidence.job.result)!==canonical(row.result))throw fail('STORAGE_REFERENCE_INVALID');
            }catch{throw fail('STORAGE_REFERENCE_INVALID');}
          }else validateProfileResult(row.contract,row.result);
          raw(row.result.references.raw);
          retained.add(row.contract.version==='quant-foundation-v2'?'atr14-v2-'+row.result.references.sidecar.sha256:
            'atr14-'+row.result.references.sidecar.sha256+'.json');
        }else if(row.result)throw fail('STORAGE_REFERENCE_INVALID');
        continue;
      }
      if(row.contract.kind!=='BACKFILL'){raw(row.contract.dataset);continue;}
      if(row.checkpoint){
        const {sha256,...payload}=row.checkpoint;
        if(hash(canonical(payload))!==sha256||payload.next_bar!==row.next_bar||
          payload.engine_hash!==row.contract.engine_hash||payload.snapshot_hash!==row.contract.snapshot_hash)
          throw fail('STORAGE_REFERENCE_INVALID');
        try{validateBackfillState(row.contract,row.next_bar,payload.state);}catch{throw fail('STORAGE_REFERENCE_INVALID');}
        for(const page of payload.state.pages){validateDatasetReference(page.reference);raw(page.reference);}
      }else if(row.next_bar!==0)throw fail('STORAGE_REFERENCE_INVALID');
      if(row.status==='SUCCEEDED'){
        try{validateBackfillResult(row.contract,row.checkpoint,row.result);}catch{throw fail('STORAGE_REFERENCE_INVALID');}
        raw(row.result.dataset);
      }else if(row.result)throw fail('STORAGE_REFERENCE_INVALID');
      if(row.next_bar>foundationTotalBars(row.contract))throw fail('STORAGE_REFERENCE_INVALID');
    }
    const otherBootProof=recoverStaleLock?await storageOtherBootProof(budget.root,controls,deviceSeams):undefined;
    return budget.maintenance({retainedNames:[...retained],apply,exclusiveOffline:true,recoverStaleLock,assertExclusive,
      ...(recoverStaleLock?{orphanRead:orphans,...(otherBootProof?{otherBootProof}:{})}:{})});
  });
}
