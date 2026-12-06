import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir, open, readdir, lstat, readFile, readlink, rename, link, rm, rmdir, statfs, unlink} from 'node:fs/promises';
import path from 'node:path';
import {fail} from '../pine-bridge/source.js';
import {DatasetStore} from './dataset-store.js';

const safeName=name=>typeof name==='string'&&/^(?:\.database-owner\.json|\.pending-(?:[a-f0-9-]+|atr14-[a-f0-9-]+\.json)|[a-f0-9]{64}|atr14-[a-f0-9]{64}\.json|atr14-v2-[a-f0-9]{64})$/.test(name);
const safeBytes=n=>Number.isSafeInteger(n)&&n>=0;
const READINESS_PURPOSE='quant-io-readiness-v1';
const readinessName=name=>typeof name==='string'&&/^\.pending-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(name);
const validPurpose=value=>value.purpose===undefined||(value.purpose===READINESS_PURPOSE&&value.diskBytes===4096&&value.tempBytes===4096&&readinessName(value.pendingName));
const ledgerName='.storage-reservations', lockName='.storage-lock';
const MAX_SCAN_ENTRIES=100_000, MAX_SCAN_DEPTH=8;

/** Proof label a caller passes when it ran the local block device check of the root in this process (SB741 ruling 2). */
export const STORAGE_OTHER_BOOT_PROOF='LOCAL_BLOCK_DEVICE';
export const STORAGE_LOCK_ADOPT_MODES=Object.freeze(['ONLINE_CHILD','STARTUP','GATE','OFFLINE']);
export const STORAGE_LOCK_ADOPT_LABELS=Object.freeze(['NOT_NEEDED','ADOPTED','NOT_ELIGIBLE_FORM','NOT_ELIGIBLE_OWNER','OWNER_ALIVE','OWNER_UNKNOWN','TOKEN_CHANGED','FAILED']);
export const STORAGE_LOCK_STATES=Object.freeze(['DEAD','ALIVE','UNKNOWN']);
/** Top-level crash leftovers of acquisition (new) and unlock (old): skipped by readers, removed by maintenance. */
export const STORAGE_LOCK_CRASH_NAME=/^\.storage-lock\.(?:new|old)-[0-9a-f-]{36}$/;
/** Ledger crash leftover: a reservation record written but never linked to its final name. */
export const STORAGE_RECORD_TMP_NAME=/^[a-f0-9-]+\.json\.tmp$/;
/** Inside the lock: the record of an adopter that was killed before it renamed it over owner.json. */
export const STORAGE_ADOPT_NAME=/^owner\.json\.adopt-[0-9a-f-]{36}$/;

const UUID_TEXT=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PIDNS_TEXT=/^pid:\[[0-9]{1,20}\]$/;
const TICKS_TEXT=/^[0-9]{1,20}$/;
const OWNER_MAX_BYTES=512;
const OWNER_V1_KEYS='createdAt,pid,token';
const OWNER_V2_KEYS='bootId,createdAt,pid,pidNs,startTicks,token,v';
const MAX_ADOPT_LEFTOVERS=4;
const UNLOCK_RETRIES=3;
const CRASH_NAME_MIN_AGE_MS=60_000;
const TORN_ADOPT_MIN_AGE_MS=60_000;
const LOCK_ACQUIRE_TRIES=500, LOCK_ACQUIRE_WAIT_MS=20;
const O_NOFOLLOW=constants.O_NOFOLLOW??0;

async function entries(filename,depth,scan) {
  if(depth>MAX_SCAN_DEPTH)throw fail('STORAGE_ACCOUNTING_FAILED');
  const names=await readdir(filename);
  scan.count+=names.length;
  if(scan.count>MAX_SCAN_ENTRIES)throw fail('STORAGE_ACCOUNTING_FAILED');
  return names;
}
async function sizeOf(filename,depth=0,scan={count:0}) {
  const stat=await lstat(filename);
  if(stat.isSymbolicLink())throw fail('STORAGE_UNSAFE_PATH');
  if(stat.isFile())return stat.size;
  if(!stat.isDirectory())throw fail('STORAGE_UNSAFE_PATH');
  let total=0;
  for(const item of await entries(filename,depth,scan))total+=await sizeOf(path.join(filename,item),depth+1,scan);
  if(!Number.isSafeInteger(total))throw fail('STORAGE_ACCOUNTING_FAILED');
  return total;
}
async function newestMtime(filename,depth=0,scan={count:0}) {
  const stat=await lstat(filename);
  if(stat.isSymbolicLink()||(!stat.isDirectory()&&!stat.isFile()))throw fail('STORAGE_UNSAFE_PATH');
  let newest=stat.mtimeMs;
  if(stat.isDirectory())for(const name of await entries(filename,depth,scan))newest=Math.max(newest,await newestMtime(path.join(filename,name),depth+1,scan));
  return newest;
}

/** Parse one strict owner record: version 1 (three keys) or version 2 (seven keys). Null when anything else. */
function parseOwner(value) {
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const keys=Object.keys(value).sort().join(',');
  if(!Number.isSafeInteger(value.pid)||value.pid<1||!Number.isSafeInteger(value.createdAt)||value.createdAt<0||
    typeof value.token!=='string'||!UUID_TEXT.test(value.token))return null;
  if(keys===OWNER_V1_KEYS)return {form:'VERSION_1',owner:{pid:value.pid,createdAt:value.createdAt,token:value.token}};
  if(keys!==OWNER_V2_KEYS||value.v!==2)return null;
  const text=(item,pattern)=>item===null||(typeof item==='string'&&pattern.test(item));
  if(!text(value.startTicks,TICKS_TEXT)||!text(value.bootId,UUID_TEXT)||!text(value.pidNs,PIDNS_TEXT))return null;
  return {form:'VERSION_2',owner:{v:2,pid:value.pid,createdAt:value.createdAt,token:value.token,startTicks:value.startTicks,bootId:value.bootId,pidNs:value.pidNs}};
}
/** Read one owner file: O_NOFOLLOW, at most 512 bytes, exact key sets. Never throws. */
async function readOwnerFile(fs,file) {
  let handle;
  try {handle=await fs.open(file,constants.O_RDONLY|O_NOFOLLOW);} catch(error) {return {form:error?.code==='ENOENT'?'ABSENT':'UNPARSEABLE'};}
  try {
    const buffer=Buffer.alloc(OWNER_MAX_BYTES+1);
    const {bytesRead}=await handle.read(buffer,0,buffer.length,0);
    if(bytesRead===0)return {form:'EMPTY'};
    if(bytesRead>OWNER_MAX_BYTES)return {form:'UNPARSEABLE'};
    let value;
    try {value=JSON.parse(buffer.toString('utf8',0,bytesRead));} catch {return {form:'UNPARSEABLE'};}
    return parseOwner(value)??{form:'UNPARSEABLE'};
  } catch {return {form:'UNPARSEABLE'};} finally {await handle.close().catch(()=>{});}
}
const startTicksOf=source=>{
  if(typeof source!=='string')return null;
  const end=source.lastIndexOf(')');
  if(end<0)return null;
  const value=source.slice(end+2).trim().split(/\s+/)[19];
  return TICKS_TEXT.test(value||'')?value:null;
};
const tryRead=async read=>{try {return await read();} catch {return null;}};

const defaultSeams={
  lstat,readdir,mkdir,rename,link,unlink,rm,rmdir,open,
  fsyncDir:async directory=>{
    if(process.platform==='win32')return; // Windows cannot open a directory for fsync.
    const handle=await open(directory,constants.O_RDONLY);
    try {await handle.sync();} finally {await handle.close();}
  },
  procLstat:pid=>lstat('/proc/'+pid),
  readSelfStat:()=>readFile('/proc/self/stat','utf8'),
  readBootId:()=>readFile('/proc/sys/kernel/random/boot_id','utf8'),
  readPidNs:()=>readlink('/proc/self/ns/pid'),
  kill:(pid,signal)=>process.kill(pid,signal),
  getuid:()=>process.getuid?.(),
  getpid:()=>process.pid,
  now:()=>Date.now(),
  sleep:ms=>new Promise(resolve=>setTimeout(resolve,ms))
};
const SEAM_NAMES=Object.freeze(Object.keys(defaultSeams));
const IDENTITY_SEAMS=['readSelfStat','readBootId','readPidNs','getpid'];
// One identity cache per process for the real defaults. Only non-null fields are kept: a field that could not be read is read again
// on the next call (SB752 ruling 1 F), so one failed /proc read never fixes a null identity for the life of the process.
const emptyIdentity=()=>({pid:null,startTicks:null,bootId:null,pidNs:null});
const processIdentity=emptyIdentity();

const mutexTails=new Map();
async function withRootMutex(root,work) {
  const previous=mutexTails.get(root)??Promise.resolve();
  let release;
  const gate=new Promise(resolve=>{release=resolve;});
  const tail=previous.then(()=>gate);
  mutexTails.set(root,tail);
  await previous;
  try {return await work();} finally {release();if(mutexTails.get(root)===tail)mutexTails.delete(root);}
}

const reservationOk=(value,pendingPrefix)=>safeBytes(value.diskBytes)&&safeBytes(value.tempBytes)&&safeBytes(value.createdAt)&&safeName(value.pendingName)&&
  (!pendingPrefix||value.pendingName.startsWith('.pending-'))&&validPurpose(value);

/** Per-root fail-closed admission ledger. Offline repair must establish no writers. */
export class StorageBudget {
  #fs;
  #identity=null;
  constructor(options) {
    const {root,diskQuotaBytes,tempQuotaBytes,freeFloorBytes,seams}=options??{};
    if(typeof root!=='string'||!path.isAbsolute(root)||![diskQuotaBytes,tempQuotaBytes,freeFloorBytes].every(safeBytes)||!diskQuotaBytes||!tempQuotaBytes)throw fail('STORAGE_BUDGET_CONFIGURATION_REQUIRED');
    // Test-only seams: validated by name like the launcher's; no environment hook.
    if(seams!==undefined&&(!seams||typeof seams!=='object'||Array.isArray(seams)||
      Object.keys(seams).some(key=>!SEAM_NAMES.includes(key)||typeof seams[key]!=='function')))throw fail('STORAGE_BUDGET_CONFIGURATION_REQUIRED');
    this.root=path.resolve(root);
    this.diskQuotaBytes=diskQuotaBytes;
    this.tempQuotaBytes=tempQuotaBytes;
    this.freeFloorBytes=freeFloorBytes;
    this.#fs=Object.freeze({...defaultSeams,...seams});
    this.#identity=seams&&IDENTITY_SEAMS.some(key=>Object.hasOwn(seams,key))?emptyIdentity():null;
  }
  get #lock(){return path.join(this.root,lockName);}
  async ready() {
    await mkdir(this.root,{recursive:true,mode:0o700});
    await mkdir(path.join(this.root,ledgerName),{mode:0o700,recursive:true});
    for(const filename of [this.root,path.join(this.root,ledgerName)]) {
      const stat=await lstat(filename);
      if(!stat.isDirectory()||stat.isSymbolicLink())throw fail('STORAGE_UNSAFE_PATH');
    }
  }
  /**
   * This process: pid, start ticks, boot id, pid namespace. Unreadable values are null. Only non-null fields are cached (process-wide
   * for the real defaults, per instance when an identity seam is passed); a null field is read again on the next call.
   */
  async selfIdentity() {
    const fs=this.#fs,cache=this.#identity??processIdentity;
    if(cache.pid===null)cache.pid=fs.getpid()??null;
    if(cache.startTicks===null)cache.startTicks=startTicksOf(await tryRead(()=>fs.readSelfStat()));
    if(cache.bootId===null) {
      const bootId=(await tryRead(()=>fs.readBootId()))?.toString().trim();
      cache.bootId=UUID_TEXT.test(bootId??'')?bootId:null;
    }
    if(cache.pidNs===null) {
      const pidNs=await tryRead(()=>fs.readPidNs());
      cache.pidNs=typeof pidNs==='string'&&PIDNS_TEXT.test(pidNs)?pidNs:null;
    }
    return Object.freeze({...cache});
  }
  async #ownerRecord(token) {
    const self=await this.selfIdentity();
    return {v:2,pid:self.pid,createdAt:this.#fs.now(),token,startTicks:self.startTicks,bootId:self.bootId,pidNs:self.pidNs};
  }
  /** Rule L, pid part: DEAD needs lstat('/proc/<pid>') ENOENT and kill(pid,0) ESRCH. Success or EPERM is ALIVE. Other errors are UNKNOWN. */
  async #pidState(pid) {
    if(!Number.isSafeInteger(pid)||pid<2)return 'UNKNOWN';
    try {await this.#fs.procLstat(pid);return 'ALIVE';} catch(error) {if(error?.code!=='ENOENT')return 'UNKNOWN';}
    try {this.#fs.kill(pid,0);return 'ALIVE';} catch(error) {
      if(error?.code==='ESRCH')return 'DEAD';
      return error?.code==='EPERM'?'ALIVE':'UNKNOWN';
    }
  }
  /**
   * Rule L. Returns DEAD, ALIVE or UNKNOWN for a parsed owner record.
   * The own pid is ALIVE first, with one exception (P8, SB761 O-F2-5, amends SB742 D10): when the pid matches ours, the owner is version 2,
   * and both boot ids are valid lowercase UUIDs that differ, the pid was reused after a reboot. The own-pid guard does not apply; the
   * owner follows the other-boot rule below. Every other own-pid case stays ALIVE: the same boot id, a null, invalid or missing boot id
   * on either side, and version 1 owners. A version 2 owner from another boot (both boot ids valid lowercase UUIDs, different) is DEAD with
   * no pid read only when the caller passes otherBootProof=STORAGE_OTHER_BOOT_PROOF; without the proof it is UNKNOWN, because a
   * boot change proves nothing about a root that might be shared (SB742 P3-4). Never throws, also on a null argument.
   * Apart from the own pid (ALIVE above), a version 2 owner whose boot id or pid namespace is null is UNKNOWN here, in every online mode.
   */
  async ownerState(owner,options) {return this.#ownerState(owner,options,false);}
  /**
   * Rule L with one OFFLINE extension (SB752 ruling 1 F): with offline=true, a version 2 owner field that is null
   * (the owner could not read its own identity when it took the lock) skips only its own check; a non-null boot id or pid namespace is
   * still checked as online (other boot is DEAD only with the proof, another namespace is UNKNOWN). The pid read then applies as for version 1: lstat('/proc/<pid>') ENOENT and
   * kill(pid,0) ESRCH are both required for DEAD. Only adoptDeadLock mode OFFLINE passes it, under the all-writers-stopped guard.
   */
  async #ownerState(owner,options,offline) {
    try {
      const {otherBootProof}=options??{};
      if(!owner||typeof owner!=='object')return 'UNKNOWN';
      const self=await this.selfIdentity();
      if(owner.pid===self.pid&&!(owner.v===2&&UUID_TEXT.test(owner.bootId??'')&&UUID_TEXT.test(self.bootId??'')&&owner.bootId!==self.bootId))return 'ALIVE';
      if(owner.v===2) {
        // Online: both fields are required. Offline: only a check whose OWNER field is null is skipped (SB753 ruling 2).
        if(!offline||owner.bootId!==null) {
          if(!UUID_TEXT.test(owner.bootId??'')||!UUID_TEXT.test(self.bootId??''))return 'UNKNOWN';
          if(owner.bootId!==self.bootId)return otherBootProof===STORAGE_OTHER_BOOT_PROOF?'DEAD':'UNKNOWN';
        }
        if(!offline||owner.pidNs!==null) {
          if(!owner.pidNs||!self.pidNs||owner.pidNs!==self.pidNs)return 'UNKNOWN';
        }
      }
      return await this.#pidState(owner.pid);
    } catch {return 'UNKNOWN';}
  }
  /** Read only. Classifies the lock directory; never writes and never calls ready(). */
  async #inspectLock() {
    const fs=this.#fs;
    let stat;
    try {stat=await fs.lstat(this.#lock);} catch(error) {if(error?.code==='ENOENT')return {present:false};throw error;}
    const uid=fs.getuid();
    const safe=stat.isDirectory()&&!stat.isSymbolicLink()&&Number.isSafeInteger(uid)&&stat.uid===uid&&(stat.mode&0o777)===0o700;
    if(!safe)return {present:true,stat,form:'UNSAFE',names:[],leftovers:[]};
    let names;
    try {names=await fs.readdir(this.#lock);} catch(error) {if(error?.code==='ENOENT')return {present:false};throw error;}
    const leftovers=names.filter(name=>STORAGE_ADOPT_NAME.test(name));
    const base={present:true,stat,names,leftovers};
    if(names.length===0)return {...base,form:'TOKENLESS'};
    if(!names.includes('owner.json')||leftovers.length>MAX_ADOPT_LEFTOVERS||names.length!==1+leftovers.length)return {...base,form:'UNKNOWN_ENTRIES'};
    const read=await readOwnerFile(fs,path.join(this.#lock,'owner.json'));
    if(read.form==='EMPTY'&&leftovers.length===0)return {...base,form:'TOKENLESS'};
    if(read.form==='VERSION_1'||read.form==='VERSION_2')return {...base,form:read.form,owner:read.owner};
    return {...base,form:'UNPARSEABLE'};
  }
  /**
   * Read only lock state for gates. Returns {lock:'ABSENT'} or {lock:'PRESENT',form,token,ownerPid,ownerState,leftovers,ageMs,dev,ino}.
   * form: UNSAFE, TOKENLESS, UNKNOWN_ENTRIES, UNPARSEABLE, VERSION_1, VERSION_2 or UNREADABLE. ageMs uses the wall clock and only ever delays a refusal.
   */
  async readLockState(options) {
    try {
      const {otherBootProof}=options??{};
      const form=await this.#inspectLock();
      if(!form.present)return Object.freeze({lock:'ABSENT'});
      const owner=form.owner??null;
      return Object.freeze({lock:'PRESENT',form:form.form,token:owner?.token??null,ownerPid:owner?.pid??null,
        ownerState:owner?await this.ownerState(owner,{otherBootProof}):null,
        leftovers:form.leftovers.length,ageMs:Math.max(0,this.#fs.now()-form.stat.mtimeMs),dev:form.stat.dev,ino:form.stat.ino});
    } catch {
      return Object.freeze({lock:'PRESENT',form:'UNREADABLE',token:null,ownerPid:null,ownerState:null,leftovers:0,ageMs:null,dev:null,ino:null});
    }
  }
  /** Atomic unlock: token check, rename away, token check again, remove. A crash in between leaves the lock or an .old- directory. */
  async #unlock(token) {
    const fs=this.#fs;
    const current=await readOwnerFile(fs,path.join(this.#lock,'owner.json'));
    if(current.owner?.token!==token)throw fail('STORAGE_LOCK_LOST');
    const old=path.join(this.root,`.storage-lock.old-${randomUUID()}`);
    await fs.rename(this.#lock,old);
    const moved=await readOwnerFile(fs,path.join(old,'owner.json'));
    if(moved.owner?.token!==token)throw fail('STORAGE_LOCK_LOST');
    try {await fs.rm(old,{recursive:true});} catch(error) {if(error?.code!=='ENOENT')throw error;}
  }
  async locked(action) {
    await this.ready();
    const fs=this.#fs,lock=this.#lock;
    const token=randomUUID();
    const staging=path.join(this.root,`.storage-lock.new-${randomUUID()}`);
    const dropStaging=()=>fs.rm(staging,{recursive:true,force:true}).catch(()=>{});
    try {
      const record=await this.#ownerRecord(token);
      await fs.mkdir(staging,{mode:0o700});
      const file=await fs.open(path.join(staging,'owner.json'),constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|O_NOFOLLOW,0o600);
      try {await file.writeFile(JSON.stringify(record));await file.sync();} finally {await file.close();}
    } catch(error) {await dropStaging();throw error;}
    let acquired=false;
    try {
      for(let attempt=0;attempt<LOCK_ACQUIRE_TRIES;attempt++) {
        let held=true;
        try {await fs.lstat(lock);} catch(error) {if(error?.code!=='ENOENT')throw error;held=false;}
        if(!held) {
          try {await fs.rename(staging,lock);acquired=true;break;} catch(error) {
            // Another holder won the race. Some platforms report that as another code, so look again.
            if(error?.code!=='EEXIST'&&error?.code!=='ENOTEMPTY') {
              let present=true;
              try {await fs.lstat(lock);} catch(inner) {if(inner?.code!=='ENOENT')throw inner;present=false;}
              if(!present)throw error;
            }
          }
        }
        await fs.sleep(LOCK_ACQUIRE_WAIT_MS);
      }
    } catch(error) {await dropStaging();throw error;}
    if(!acquired){await dropStaging();throw fail('STORAGE_LOCKED');}
    try {
      return await action();
    } finally {
      await this.#unlock(token);
    }
  }
  /** Internal: totals plus the parsed records, so reserve() scans the ledger once. */
  async snapshotRecords() {
    await this.ready();
    let committed=0,temp=0;
    const pending=new Map();
    const scan={count:0};
    for(const name of await entries(this.root,0,scan)) {
      if(name===ledgerName||name===lockName||STORAGE_LOCK_CRASH_NAME.test(name))continue;
      if(!safeName(name))throw fail('STORAGE_UNKNOWN_ARTIFACT');
      const bytes=await sizeOf(path.join(this.root,name),1,scan);
      if(name.startsWith('.pending-')){pending.set(name,bytes);temp+=bytes;}
      else committed+=bytes;
    }
    const records=[];
    for(const name of await entries(path.join(this.root,ledgerName),0,scan)) {
      // A .tmp record alone reserves nothing: that reservation never returned to its caller.
      if(STORAGE_RECORD_TMP_NAME.test(name))continue;
      if(!/^[a-f0-9-]+\.json$/.test(name))throw fail('STORAGE_ACCOUNTING_FAILED');
      let value;
      try {value=JSON.parse(await readFile(path.join(this.root,ledgerName,name),'utf8'));} catch {throw fail('STORAGE_ACCOUNTING_FAILED');}
      if(!reservationOk(value,true))throw fail('STORAGE_ACCOUNTING_FAILED');
      records.push({name,value});
    }
    // Pending bytes already occupy filesystem space. Reserve only unspent estimate.
    let reservedDisk=0,reservedTemp=0;
    for(const {value:reservation} of records) {
      const actual=pending.get(reservation.pendingName)||0;
      reservedDisk+=Math.max(reservation.diskBytes-actual,0);
      reservedTemp+=Math.max(reservation.tempBytes-actual,0);
    }
    if(![committed,temp,reservedDisk,reservedTemp].every(safeBytes))throw fail('STORAGE_ACCOUNTING_FAILED');
    const fs=await statfs(this.root);
    const freeBytes=fs.bavail*fs.bsize;
    if(!safeBytes(freeBytes))throw fail('STORAGE_ACCOUNTING_FAILED');
    return {totals:{committedBytes:committed,pendingBytes:temp,reservedDiskBytes:reservedDisk,reservedTempBytes:reservedTemp,freeBytes,reservations:records.length},records};
  }
  async snapshot(){return (await this.snapshotRecords()).totals;}
  async inspect(){return this.locked(()=>this.snapshot());}
  /** Crash-safe record: .tmp, fsync, link to the final name, unlink the .tmp, fsync the ledger directory. */
  async #writeRecord(filename,content) {
    const fs=this.#fs,tmp=filename+'.tmp',directory=path.dirname(filename);
    const dropTmp=()=>fs.unlink(tmp).catch(()=>{});
    try {
      const file=await fs.open(tmp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|O_NOFOLLOW,0o600);
      try {await file.writeFile(content);await file.sync();} finally {await file.close();}
    } catch(error) {await dropTmp();throw error;}
    try {await fs.link(tmp,filename);} catch(error) {
      await dropTmp();
      throw error?.code==='EEXIST'?fail('STORAGE_ACCOUNTING_FAILED'):error;
    }
    try {
      await fs.unlink(tmp);
      await fs.fsyncDir(directory);
    } catch(error) {
      // This caller never gets the reservation back, so it removes the record it just made.
      await dropTmp();
      await fs.rm(filename,{force:true}).catch(()=>{});
      throw error;
    }
  }
  async reserve(options) {
    const {diskBytes,tempBytes,pendingName,purpose}=options??{};
    if(!safeBytes(diskBytes)||!safeBytes(tempBytes)||!safeName(pendingName)||!pendingName.startsWith('.pending-')||!validPurpose({diskBytes,tempBytes,pendingName,purpose}))throw fail('STORAGE_BUDGET_CONFIGURATION_REQUIRED');
    const id=randomUUID(),filename=path.join(this.root,ledgerName,id+'.json');
    await this.locked(async()=>{
      const {totals:state,records}=await this.snapshotRecords();
      if(records.some(({value})=>value.pendingName===pendingName))throw fail('STORAGE_ACCOUNTING_FAILED');
      if((await entries(this.root,0,{count:0})).includes(pendingName))throw fail('STORAGE_ACCOUNTING_FAILED');
      if(state.committedBytes+state.pendingBytes+state.reservedDiskBytes+diskBytes>this.diskQuotaBytes||state.pendingBytes+state.reservedTempBytes+tempBytes>this.tempQuotaBytes||state.freeBytes-state.reservedDiskBytes-diskBytes<this.freeFloorBytes)throw fail('STORAGE_CAPACITY_EXCEEDED');
      await this.#writeRecord(filename,JSON.stringify({diskBytes,tempBytes,pendingName,createdAt:Date.now(),...(purpose?{purpose}:{})}));
    });
    let released=false;
    return {release:async()=>{if(released)return;await this.locked(async()=>{await this.#fs.rm(filename);});released=true;}};
  }
  /**
   * Break a lock whose owner is dead by adoption: this process replaces owner.json with its own record, then unlocks atomically.
   * The lock path is never vacant while a dead owner's record is half removed. Never throws.
   * Modes: ONLINE_CHILD (needs bind={pid,startTicks}), STARTUP and GATE (version 2 owners, rule L), OFFLINE (version 1 or 2).
   * Returns a frozen {label,failStop,rootSynced,cause}. failStop is true only when this live process may still own the lock;
   * the caller must then exit non-zero so the next start adopts the dead record (AM-4).
   * OFFLINE callers may pass checkpoint(), awaited before the first write and before the replace; a throw there gives FAILED with cause=error.code.
   */
  async adoptDeadLock(options) {
    const done=(label,extra={})=>Object.freeze({label,failStop:false,rootSynced:null,cause:null,...extra});
    try {
      const {mode,bind,otherBootProof,checkpoint}=options??{};
      if(!STORAGE_LOCK_ADOPT_MODES.includes(mode))return done('FAILED',{cause:'STORAGE_LOCK_ADOPT_MODE'});
      return await withRootMutex(this.root,()=>this.#adopt({mode,bind,otherBootProof,checkpoint},done));
    } catch(error) {
      return done('FAILED',{cause:typeof error?.code==='string'?error.code:'STORAGE_LOCK_ADOPT_FAILED'});
    }
  }
  async #adopt({mode,bind,otherBootProof,checkpoint},done) {
    const fs=this.#fs,lock=this.#lock,ownerFile=path.join(lock,'owner.json');
    const online=mode!=='OFFLINE';
    // A1 to A3: form, entries, owner record.
    const form=await this.#inspectLock();
    if(!form.present)return done('NOT_NEEDED');
    if(form.form!=='VERSION_2'&&!(form.form==='VERSION_1'&&!online))return done('NOT_ELIGIBLE_FORM');
    const owner=form.owner,self=await this.selfIdentity();
    // A4: bound child.
    if(mode==='ONLINE_CHILD') {
      const ticks=typeof bind?.startTicks==='number'&&Number.isSafeInteger(bind.startTicks)?String(bind.startTicks):bind?.startTicks;
      if(!Number.isSafeInteger(bind?.pid)||typeof ticks!=='string'||owner.pid!==bind.pid||owner.startTicks!==ticks||
        owner.bootId===null||owner.bootId!==self.bootId||owner.pidNs===null||owner.pidNs!==self.pidNs)return done('NOT_ELIGIBLE_OWNER');
    }
    // A5: the owner is dead, and so is every earlier adopter.
    const state=await this.#ownerState(owner,{otherBootProof},!online);
    if(state==='ALIVE')return done('OWNER_ALIVE');
    if(state!=='DEAD')return done('OWNER_UNKNOWN');
    for(const name of form.leftovers) {
      const earlier=await readOwnerFile(fs,path.join(lock,name));
      if(earlier.form==='VERSION_2'&&await this.#ownerState(earlier.owner,{otherBootProof},!online)==='DEAD')continue;
      // OFFLINE only: under the all-writers-stopped guard no adopter is alive, so an old torn record is a dead adopter's (SB742 P3-2).
      if(!online&&(earlier.form==='EMPTY'||earlier.form==='UNPARSEABLE')&&await this.#agedPlainFile(path.join(lock,name)))continue;
      return done('NOT_ELIGIBLE_FORM');
    }
    // A6: write this process's own record beside the dead one.
    await checkpoint?.();
    const token=randomUUID(),adoptFile=path.join(lock,`owner.json.adopt-${randomUUID()}`);
    const dropAdopt=()=>fs.unlink(adoptFile).catch(()=>{});
    try {
      const file=await fs.open(adoptFile,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|O_NOFOLLOW,0o600);
      try {await file.writeFile(JSON.stringify(await this.#ownerRecord(token)));await file.sync();} finally {await file.close();}
    } catch(error) {await dropAdopt();throw error;}
    // A7: still the same dead lock instance.
    const again=await readOwnerFile(fs,ownerFile);
    if(again.owner?.token!==owner.token){await dropAdopt();return done('TOKEN_CHANGED');}
    // A8: second liveness read right before the replace.
    const second=await this.#ownerState(owner,{otherBootProof},!online);
    if(second!=='DEAD'){await dropAdopt();return done(second==='ALIVE'?'OWNER_ALIVE':'OWNER_UNKNOWN');}
    // A9: atomic replace. The lock directory stays in place.
    try {
      await checkpoint?.();
      // Same directory instance as the inspection, in every mode (SB742 P3-3).
      const current=await fs.lstat(lock).catch(()=>null);
      if(!current||current.dev!==form.stat.dev||current.ino!==form.stat.ino){await dropAdopt();return done('TOKEN_CHANGED');}
      await fs.rename(adoptFile,ownerFile);
    } catch(error) {await dropAdopt();throw error;}
    // A10: the record in place must be this process's. Anything unreadable falls through to the unlock, which checks the token itself.
    const placed=await readOwnerFile(fs,ownerFile);
    if(placed.owner&&placed.owner.token!==token)return done('TOKEN_CHANGED');
    // A11: unlock with the new token, at most three retries (AM-4).
    let unlocked=false;
    for(let attempt=0;attempt<=UNLOCK_RETRIES&&!unlocked;attempt++) {
      try {await this.#unlock(token);unlocked=true;} catch {unlocked=await this.#ownership(token)==='GONE';}
    }
    if(!unlocked)return done('FAILED',{failStop:(await this.#ownership(token))!=='GONE',cause:'STORAGE_LOCK_UNLOCK_FAILED'});
    // A12: make the removal durable. After A11 a failure here does not change the label.
    let rootSynced=true;
    try {await fs.fsyncDir(this.root);} catch {rootSynced=false;}
    return done('ADOPTED',{rootSynced});
  }
  /** A regular file (no link) whose mtime is more than 60 s old. Anything unreadable is not aged. */
  async #agedPlainFile(file) {
    try {
      const stat=await this.#fs.lstat(file);
      return stat.isFile()&&!stat.isSymbolicLink()&&this.#fs.now()-stat.mtimeMs>TORN_ADOPT_MIN_AGE_MS;
    } catch {return false;}
  }
  /** After a failed unlock: GONE (the lock is free or another owner holds it), OWNED (token still ours) or UNKNOWN. */
  async #ownership(token) {
    try {
      const current=await readOwnerFile(this.#fs,path.join(this.#lock,'owner.json'));
      if(current.owner)return current.owner.token===token?'OWNED':'GONE';
      try {await this.#fs.lstat(this.#lock);} catch(error) {if(error?.code==='ENOENT')return 'GONE';}
      return 'UNKNOWN';
    } catch {return 'UNKNOWN';}
  }
  /** Offline lock repair (F2d lock step). Returns ABSENT, ADOPTED or TOKENLESS_REMOVED, or throws a closed STORAGE_LOCK_* code. */
  async #offlineLockStep({prove,orphanRead,allowTokenless,lockOnly,otherBootProof}) {
    const fs=this.#fs,lock=this.#lock;
    const orphans=typeof orphanRead==='function'?orphanRead:async()=>{};
    await prove();
    await orphans();
    let stat;
    try {stat=await fs.lstat(lock);} catch(error) {if(error?.code==='ENOENT')return 'ABSENT';throw error;}
    if(!stat.isDirectory()||stat.isSymbolicLink())throw fail('STORAGE_UNSAFE_PATH');
    if(lockOnly)await this.#assertLedgerReadable();
    const tripwire=async()=>{
      await prove();
      let current;
      try {current=await fs.lstat(lock);} catch {throw fail('STORAGE_LOCK_LOST');}
      if(current.dev!==stat.dev||current.ino!==stat.ino)throw fail('STORAGE_LOCK_LOST');
    };
    const form=await this.#inspectLock();
    if(!form.present)return 'ABSENT';
    if(form.form==='UNSAFE')throw fail('STORAGE_UNSAFE_PATH');
    if(form.form==='TOKENLESS') {
      if(!allowTokenless)throw fail('STORAGE_LOCK_TOKENLESS');
      await orphans();
      await tripwire();
      if(form.names.includes('owner.json'))await fs.unlink(path.join(lock,'owner.json'));
      await prove();
      try {await fs.rmdir(lock);} catch(error) {
        // Someone wrote into the directory: stop with the lock held by whoever did.
        if(error?.code==='ENOTEMPTY'||error?.code==='EEXIST')throw fail('STORAGE_LOCK_LOST');
        throw error;
      }
      await orphans();
      return 'TOKENLESS_REMOVED';
    }
    await orphans();
    const result=await this.adoptDeadLock({mode:'OFFLINE',otherBootProof,checkpoint:tripwire});
    if(result.label==='NOT_NEEDED')return 'ABSENT';
    if(result.label==='OWNER_ALIVE'||result.label==='OWNER_UNKNOWN')throw fail('STORAGE_LOCK_OWNER_ALIVE');
    if(result.label==='FAILED') {
      if(result.cause==='STORAGE_LOCK_LOST'||result.cause==='STORAGE_MAINTENANCE_GUARD')throw fail(result.cause);
      throw fail('STORAGE_LOCK_ADOPT_FAILED');
    }
    if(result.label!=='ADOPTED')throw fail('STORAGE_LOCK_'+result.label);
    await orphans();
    return 'ADOPTED';
  }
  /** Lock-only read: an unknown ledger name or a record that does not parse refuses before any lock write. */
  async #assertLedgerReadable() {
    const directory=path.join(this.root,ledgerName);
    let names;
    try {names=await entries(directory,0,{count:0});} catch(error) {if(error?.code==='ENOENT')return;throw error;}
    for(const name of names) {
      if(STORAGE_RECORD_TMP_NAME.test(name))continue;
      if(!/^[a-f0-9-]+\.json$/.test(name))throw fail('STORAGE_ACCOUNTING_FAILED');
      let value;
      try {value=JSON.parse(await readFile(path.join(directory,name),'utf8'));} catch {throw fail('STORAGE_ACCOUNTING_FAILED');}
      if(!value||typeof value!=='object'||!reservationOk(value,false))throw fail('STORAGE_ACCOUNTING_FAILED');
    }
  }
  /**
   * Caller must hold an external DB maintenance lock and prove all writers stopped.
   * lockOnly (with recoverStaleLock and apply) repairs the lock and nothing else; it needs orphanRead, called twice before the
   * first effect and once after. allowTokenless lets the lock step remove an empty lock directory. The result gains `lock`
   * (ABSENT, ADOPTED or TOKENLESS_REMOVED) when recoverStaleLock is set.
   */
  async maintenance(options) {
    const {retainedNames,apply=false,exclusiveOffline=false,minAgeMs=24*60*60*1000,assertExclusive,recoverStaleLock=false,lockOnly=false,orphanRead,allowTokenless=false,otherBootProof}=options??{};
    if(!exclusiveOffline||!Array.isArray(retainedNames)||retainedNames.some(name=>!safeName(name))||!safeBytes(minAgeMs)||minAgeMs<24*60*60*1000||
      (apply&&typeof assertExclusive!=='function')||(recoverStaleLock&&(!apply||typeof assertExclusive!=='function'))||
      (lockOnly&&(!recoverStaleLock||typeof orphanRead!=='function')))throw fail('STORAGE_MAINTENANCE_GUARD');
    const prove=async()=>{if(await assertExclusive()!==true)throw fail('STORAGE_MAINTENANCE_GUARD');};
    let lockResult;
    if(recoverStaleLock) {
      lockResult=await this.#offlineLockStep({prove,orphanRead,allowTokenless,lockOnly,otherBootProof});
      if(lockOnly)return {applied:true,lockOnly:true,lock:lockResult,staleReservations:0,candidates:[]};
    }
    return this.locked(async()=>{
      const fs=this.#fs;
      const staleReservations=[],reservationsByPending=new Map(),recordTmps=[];
      for(const name of await entries(path.join(this.root,ledgerName),0,{count:0})) {
        if(STORAGE_RECORD_TMP_NAME.test(name)){recordTmps.push(name);continue;}
        if(!/^[a-f0-9-]+\.json$/.test(name))throw fail('STORAGE_ACCOUNTING_FAILED');
        const filename=path.join(this.root,ledgerName,name);
        let reservation;
        try {reservation=JSON.parse(await readFile(filename,'utf8'));} catch {throw fail('STORAGE_ACCOUNTING_FAILED');}
        if(!reservationOk(reservation,false)||reservationsByPending.has(reservation.pendingName))throw fail('STORAGE_ACCOUNTING_FAILED');
        if(Date.now()-reservation.createdAt<minAgeMs)throw fail('STORAGE_MAINTENANCE_GUARD');
        reservationsByPending.set(reservation.pendingName,{name,reservation});
      }
      const retained=new Set(retainedNames),now=Date.now(),candidates=[],readinessCandidates=[],crashDirectories=[],scan={count:0};
      for(const name of await entries(this.root,0,scan)) {
        if(name===ledgerName||name===lockName||retained.has(name))continue;
        if(STORAGE_LOCK_CRASH_NAME.test(name)) {
          const stat=await lstat(path.join(this.root,name));
          if(stat.isDirectory()&&!stat.isSymbolicLink()&&now-stat.mtimeMs>CRASH_NAME_MIN_AGE_MS)crashDirectories.push(name);
          continue;
        }
        // Unknown files are preserved and block deletion until separately audited.
        if(!safeName(name))continue;
        const filename=path.join(this.root,name);
        // Account V2 storage, but preserve all such artifacts until the versioned
        // enrollment reference resolver and orphan validator are integrated.
        if(/^atr14-v2-[a-f0-9]{64}$/.test(name))continue;
        const owned=reservationsByPending.get(name);
        if(owned?.reservation.purpose===READINESS_PURPOSE){
          const stat=await lstat(filename);
          if(!stat.isFile()||stat.isSymbolicLink()||stat.size>4096||now-stat.mtimeMs<minAgeMs)continue;
          candidates.push({name,bytes:stat.size});
          readinessCandidates.push({name,recordName:owned.name,identity:stat});
          continue;
        }
        if(now-await newestMtime(filename,1,scan)<minAgeMs)continue;
        if(/^[a-f0-9]{64}$/.test(name)) {
          let bytes;
          try {
            const manifestFile=path.join(filename,'manifest.json');
            const stat=await lstat(manifestFile);
            if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024)continue;
            bytes=await readFile(manifestFile);
          } catch {continue;}
          if(createHash('sha256').update(bytes).digest('hex')!==name)continue;
          try {
            const manifest=JSON.parse(bytes);
            const expected=new Set(['manifest.json',...manifest.chunks.map(chunk=>chunk.file)]);
            const actual=await entries(filename,1,scan);
            if(actual.length!==expected.size||actual.some(file=>!expected.has(file)))continue;
            const store=new DatasetStore({root:this.root});
            const reference={dataset_id:name,sha256:name,metadata:manifest.metadata};
            for await(const ignored of store.read(reference)){void ignored;}
          } catch {continue;}
        } else if(/^atr14-[a-f0-9]{64}\.json$/.test(name)) {
          let bytes;
          try {
            const stat=await lstat(filename);
            if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024)continue;
            bytes=await readFile(filename);
          } catch {continue;}
          if(createHash('sha256').update(bytes).digest('hex')!==name.slice(6,-5))continue;
        } else if(/^\.pending-atr14-[a-f0-9-]+\.json$/.test(name)) {
          const stat=await lstat(filename);
          if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2*1024*1024)continue;
        } else if(/^\.pending-[a-f0-9-]+$/.test(name)) {
          const stat=await lstat(filename);
          if(!stat.isDirectory()||stat.isSymbolicLink())continue;
          const files=await entries(filename,1,scan);
          if(files.some(file=>file!=='manifest.json'&&!/^chunk-\d{5}\.jsonl$/.test(file)))continue;
          let safe=true;
          for(const file of files){const item=await lstat(path.join(filename,file));if(!item.isFile()||item.isSymbolicLink()){safe=false;break;}}
          if(!safe)continue;
        } else continue;
        candidates.push({name,bytes:await sizeOf(filename,1,scan)});
      }
      for(const {name,reservation} of reservationsByPending.values()){
        if(reservation.purpose!==READINESS_PURPOSE){
          // Legacy regular pending files lack durable type proof. Keep their ledger record for audit.
          if(/^\.pending-[a-f0-9-]+$/.test(reservation.pendingName)){
            try {const stat=await lstat(path.join(this.root,reservation.pendingName));if(!stat.isDirectory()||stat.isSymbolicLink())continue;}
            catch(error){if(error.code!=='ENOENT')throw error;}
          }
          staleReservations.push(name);
          continue;
        }
        if(readinessCandidates.some(item=>item.recordName===name))continue;
        if(retained.has(reservation.pendingName))continue;
        try {await lstat(path.join(this.root,reservation.pendingName));}
        catch(error){if(error.code==='ENOENT'){staleReservations.push(name);continue;}throw error;}
      }
      if(apply) {
        for(const item of readinessCandidates){
          await prove();
          const current=await lstat(path.join(this.root,item.name));
          if(!current.isFile()||current.isSymbolicLink()||current.size!==item.identity.size||current.dev!==item.identity.dev||current.ino!==item.identity.ino||current.mtimeMs!==item.identity.mtimeMs)throw fail('STORAGE_UNSAFE_PATH');
          await unlink(path.join(this.root,item.name));
          await prove();
          await rm(path.join(this.root,ledgerName,item.recordName));
        }
        for(const name of staleReservations){await prove();await rm(path.join(this.root,ledgerName,name));}
        const readinessNames=new Set(readinessCandidates.map(item=>item.name));
        for(const item of candidates){if(readinessNames.has(item.name))continue;await prove();await rm(path.join(this.root,item.name),{recursive:true});}
        // Crash leftovers of the lock protocol and of record creation: no reader needs them.
        for(const name of recordTmps){await prove();await fs.rm(path.join(this.root,ledgerName,name),{force:true});}
        for(const name of crashDirectories){await prove();await fs.rm(path.join(this.root,name),{recursive:true,force:true});}
      }
      return {applied:apply,staleReservations:staleReservations.length+readinessCandidates.length,candidates,
        ...(recoverStaleLock?{lock:lockResult}:{})};
    });
  }
}
