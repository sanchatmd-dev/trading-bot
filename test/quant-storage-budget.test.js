import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile,mkdir,utimes,unlink,symlink} from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import os from 'node:os';
import path from 'node:path';
import {StorageBudget,STORAGE_OTHER_BOOT_PROOF,STORAGE_LOCK_ADOPT_MODES,STORAGE_LOCK_ADOPT_LABELS} from '../src/quant-research/storage-budget.js';
import {DatasetStore} from '../src/quant-research/dataset-store.js';
import {ResearchDatasetStore} from '../src/quant-research/research-dataset-store.js';
import {lstat} from 'node:fs/promises';

const metadata={version:'spot-dataset-v1',venue:'binance-global',market:'SPOT',symbol:'BTCUSDT',timeframe:'1',start_time:60000,end_time:120000,warmup_bars:0,total_bars:1,cutoff:120000,source:'binance-spot-klines-v1'};
const bars=[{time:60000,open:'100',high:'101',low:'99',close:'100',volume:'1'}];
async function fixture(t,overrides={}) {
  const root=await mkdtemp(path.join(os.tmpdir(),'quant-budget-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return {root,budget:new StorageBudget({root,diskQuotaBytes:3*1024*1024,tempQuotaBytes:3*1024*1024,freeFloorBytes:0,...overrides})};
}
async function ageTree(filename,date) {
  const stat=await lstat(filename);
  if(stat.isDirectory())for(const name of await readdir(filename))await ageTree(path.join(filename,name),date);
  await utimes(filename,date,date);
}

test('quota denies publication before staging and retains prior immutable data',async t=>{
  const {root,budget}=await fixture(t,{diskQuotaBytes:2*1024*1024});
  const store=new DatasetStore({root,storageBudget:budget});
  await assert.rejects(store.publish(metadata,bars),{code:'STORAGE_CAPACITY_EXCEEDED'});
  assert.deepEqual((await readdir(root)).sort(),['.storage-reservations']);
});

test('V2 sidecar directories count against quota and remain protected pending reference integration',async t=>{
  const {root,budget}=await fixture(t,{diskQuotaBytes:100,tempQuotaBytes:100});
  const artifact='atr14-v2-'+'a'.repeat(64),directory=path.join(root,artifact);
  await mkdir(directory);await writeFile(path.join(directory,'chunk-00000.jsonl'),'x'.repeat(40));
  await ageTree(directory,new Date(Date.now()-25*60*60*1000));
  assert.equal((await budget.inspect()).committedBytes,40);
  await assert.rejects(budget.reserve({diskBytes:61,tempBytes:61,pendingName:'.pending-abc'}),
    {code:'STORAGE_CAPACITY_EXCEEDED'});
  const result=await budget.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,assertExclusive:async()=>true});
  assert.deepEqual(result.candidates,[]);
  assert.equal((await readFile(path.join(directory,'chunk-00000.jsonl'))).length,40);
  assert.deepEqual((await budget.maintenance({retainedNames:[artifact],exclusiveOffline:true})).candidates,[]);
});

test('concurrent reservations across instances admit only capacity and account pending once',async t=>{
  const {root,budget}=await fixture(t,{diskQuotaBytes:100,tempQuotaBytes:100});
  const other=new StorageBudget({root,diskQuotaBytes:100,tempQuotaBytes:100,freeFloorBytes:0});
  const names=['.pending-a','.pending-b'];
  const results=await Promise.allSettled([budget.reserve({diskBytes:80,tempBytes:80,pendingName:names[0]}),other.reserve({diskBytes:80,tempBytes:80,pendingName:names[1]})]);
  assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
  assert.equal(results.filter(result=>result.status==='rejected').length,1);
  const winner=results.find(result=>result.status==='fulfilled').value;
  const name=results[0].status==='fulfilled'?names[0]:names[1];
  await assert.rejects(other.reserve({diskBytes:1,tempBytes:1,pendingName:name}),{code:'STORAGE_ACCOUNTING_FAILED'});
  await writeFile(path.join(root,name),'x'.repeat(30));
  const state=await budget.inspect();
  assert.equal(state.pendingBytes,30);
  assert.equal(state.reservedDiskBytes,50);
  await winner.release();
});

test('orphan reservation and stale lock fail closed; offline maintenance requires age and proof',async t=>{
  const {root,budget}=await fixture(t,{diskQuotaBytes:100,tempQuotaBytes:100});
  await budget.reserve({diskBytes:80,tempBytes:80,pendingName:'.pending-abc'});
  await assert.rejects(budget.reserve({diskBytes:30,tempBytes:30,pendingName:'.pending-def'}),{code:'STORAGE_CAPACITY_EXCEEDED'});
  await assert.rejects(budget.maintenance({retainedNames:[],exclusiveOffline:true}),{code:'STORAGE_MAINTENANCE_GUARD'});
  const ledger=path.join(root,'.storage-reservations');
  const [name]=await readdir(ledger),filename=path.join(ledger,name);
  const record=JSON.parse(await readFile(filename,'utf8'));
  record.createdAt=Date.now()-25*60*60*1000;
  await writeFile(filename,JSON.stringify(record));
  const pending=path.join(root,'.pending-abc');
  await mkdir(pending);
  await writeFile(path.join(pending,'chunk-00000.jsonl'),'partial');
  const old=new Date(Date.now()-25*60*60*1000);
  await ageTree(pending,old);
  const preview=await budget.maintenance({retainedNames:[],exclusiveOffline:true});
  assert.deepEqual(preview.candidates.map(item=>item.name),['.pending-abc']);
  assert.equal(preview.staleReservations,1);
  assert.equal((await readdir(ledger)).length,1);
  await assert.rejects(budget.maintenance({retainedNames:[],exclusiveOffline:true,apply:true}),{code:'STORAGE_MAINTENANCE_GUARD'});
  let proofs=0;
  await budget.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,assertExclusive:async()=>{proofs++;return true;}});
  assert.ok(proofs>=2);
  assert.equal((await readdir(ledger)).length,0);
  // An empty lock directory is the old-code token-less form. It needs the explicit allowTokenless option (F2d).
  // The lock directory uid and mode come from the POSIX view of the lock, so this row uses the world seams.
  const world=makeWorld();
  const posix=budgetFor(root,world,{diskQuotaBytes:100,tempQuotaBytes:100});
  await mkdir(path.join(root,'.storage-lock'));
  await assert.rejects(posix.inspect(),{code:'STORAGE_LOCKED'});
  await assert.rejects(posix.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,recoverStaleLock:true,assertExclusive:async()=>false}),{code:'STORAGE_MAINTENANCE_GUARD'});
  assert.equal((await readdir(root)).includes('.storage-lock'),true);
  await assert.rejects(posix.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,recoverStaleLock:true,assertExclusive:async()=>true}),{code:'STORAGE_LOCK_TOKENLESS'});
  assert.equal((await readdir(root)).includes('.storage-lock'),true);
  const repaired=await posix.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,recoverStaleLock:true,allowTokenless:true,assertExclusive:async()=>true});
  assert.equal(repaired.lock,'TOKENLESS_REMOVED');
  assert.equal((await readdir(root)).includes('.storage-lock'),false);
});

test('aged owned readiness file and reservation are reclaimed together',async t=>{
  const {root,budget}=await fixture(t);
  const name='.pending-123e4567-e89b-42d3-a456-426614174000';
  await budget.reserve({diskBytes:4096,tempBytes:4096,pendingName:name,purpose:'quant-io-readiness-v1'});
  const ledger=path.join(root,'.storage-reservations');
  const [recordName]=await readdir(ledger);
  const recordFile=path.join(ledger,recordName);
  const record=JSON.parse(await readFile(recordFile,'utf8'));
  assert.equal(record.purpose,'quant-io-readiness-v1');
  await writeFile(path.join(root,name),Buffer.alloc(4096));
  await assert.rejects(budget.maintenance({retainedNames:[],exclusiveOffline:true}),{code:'STORAGE_MAINTENANCE_GUARD'});
  record.createdAt=Date.now()-25*60*60*1000;
  await writeFile(recordFile,JSON.stringify(record));
  const pending=path.join(root,name);
  await ageTree(pending,new Date(Date.now()-25*60*60*1000));
  const preview=await budget.maintenance({retainedNames:[],exclusiveOffline:true});
  assert.deepEqual(preview.candidates.map(item=>item.name),[name]);
  await budget.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,assertExclusive:async()=>true});
  assert.equal((await readdir(root)).includes(name),false);
  assert.deepEqual(await readdir(ledger),[]);
});

test('aged readiness partial files and missing-file retry keep paired evidence until safe cleanup',async t=>{
  const {root,budget}=await fixture(t);
  const ledger=path.join(root,'.storage-reservations');
  const old=new Date(Date.now()-25*60*60*1000);
  for(const [index,size] of [0,2048,4096].entries()){
    const name=`.pending-123e4567-e89b-42d3-a456-42661417400${index}`;
    await budget.reserve({diskBytes:4096,tempBytes:4096,pendingName:name,purpose:'quant-io-readiness-v1'});
    const [recordName]=await readdir(ledger);
    const recordFile=path.join(ledger,recordName);
    const record=JSON.parse(await readFile(recordFile,'utf8'));
    record.createdAt=old.getTime();
    await writeFile(recordFile,JSON.stringify(record));
    await writeFile(path.join(root,name),Buffer.alloc(size));
    await ageTree(path.join(root,name),old);
    let proofs=0;
    await assert.rejects(budget.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,
      assertExclusive:async()=>++proofs===1}),{code:'STORAGE_MAINTENANCE_GUARD'});
    assert.equal((await readdir(root)).includes(name),false);
    assert.deepEqual(await readdir(ledger),[recordName]);
    // Exclusive proof failed after file removal. Retry removes the paired reservation.
    await budget.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,assertExclusive:async()=>true});
    assert.deepEqual(await readdir(ledger),[]);
  }
});

test('typed readiness refuses invalid ownership and preserves untyped regular files',async t=>{
  const {root,budget}=await fixture(t);
  const ledger=path.join(root,'.storage-reservations');
  const old=new Date(Date.now()-25*60*60*1000);
  const name='.pending-123e4567-e89b-42d3-a456-426614174010';
  await assert.rejects(budget.reserve({diskBytes:4095,tempBytes:4096,pendingName:name,purpose:'quant-io-readiness-v1'}),
    {code:'STORAGE_BUDGET_CONFIGURATION_REQUIRED'});
  await budget.reserve({diskBytes:4096,tempBytes:4096,pendingName:name,purpose:'quant-io-readiness-v1'});
  const [recordName]=await readdir(ledger);
  const recordFile=path.join(ledger,recordName);
  const record=JSON.parse(await readFile(recordFile,'utf8'));
  record.createdAt=old.getTime();
  await writeFile(recordFile,JSON.stringify(record));
  const pending=path.join(root,name);
  await writeFile(pending,Buffer.alloc(4097));
  await ageTree(pending,old);
  let preview=await budget.maintenance({retainedNames:[],exclusiveOffline:true});
  assert.deepEqual(preview.candidates,[]);
  assert.equal(preview.staleReservations,0);
  await budget.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,assertExclusive:async()=>true});
  assert.deepEqual(await readdir(ledger),[recordName]);
  await unlink(pending);
  await writeFile(pending,Buffer.alloc(4096));
  await ageTree(pending,old);
  preview=await budget.maintenance({retainedNames:[name],exclusiveOffline:true});
  assert.deepEqual(preview.candidates,[]);
  assert.equal(preview.staleReservations,0);
  await unlink(pending);
  try{await symlink(recordFile,pending);}catch(error){if(error.code!=='EPERM')throw error;}
  if((await readdir(root)).includes(name)){
    preview=await budget.maintenance({retainedNames:[],exclusiveOffline:true});
    assert.deepEqual(preview.candidates,[]);
    assert.equal(preview.staleReservations,0);
    await unlink(pending);
  }
  const untyped='.pending-123e4567-e89b-42d3-a456-426614174011';
  await writeFile(path.join(root,untyped),Buffer.alloc(4096));
  await ageTree(path.join(root,untyped),old);
  preview=await budget.maintenance({retainedNames:[],exclusiveOffline:true});
  assert.deepEqual(preview.candidates,[]);
  assert.equal(preview.staleReservations,1); // Typed reservation is now missing its file.
  await budget.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,assertExclusive:async()=>true});
  assert.equal((await readdir(root)).includes(untyped),true);
});

test('maintenance dry run retains references and unknown artifacts; apply removes only verified old orphan',async t=>{
  const {root,budget}=await fixture(t,{diskQuotaBytes:8*1024*1024,tempQuotaBytes:3*1024*1024});
  const store=new DatasetStore({root,storageBudget:budget});
  const kept=await store.publish(metadata,bars);
  const orphan=await store.publish({...metadata,cutoff:180000},bars);
  const old=new Date(Date.now()-25*60*60*1000);
  await ageTree(path.join(root,kept.dataset_id),old);
  await ageTree(path.join(root,orphan.dataset_id),old);
  await writeFile(path.join(root,'unknown-provenance'),'keep');
  const options={retainedNames:[kept.dataset_id],exclusiveOffline:true};
  await writeFile(path.join(root,orphan.dataset_id,'untracked-evidence'),'preserve');
  assert.deepEqual((await budget.maintenance(options)).candidates,[]);
  await rm(path.join(root,orphan.dataset_id,'untracked-evidence'));
  await ageTree(path.join(root,orphan.dataset_id),old);
  const preview=await budget.maintenance(options);
  assert.deepEqual(preview.candidates.map(item=>item.name),[orphan.dataset_id]);
  assert.equal((await readdir(root)).includes(orphan.dataset_id),true);
  await budget.maintenance({...options,apply:true,assertExclusive:async()=>true});
  const names=await readdir(root);
  assert.equal(names.includes(kept.dataset_id),true);
  assert.equal(names.includes(orphan.dataset_id),false);
  assert.equal(names.includes('unknown-provenance'),true);
});

test('research sidecar shares budget and database marker counts toward quota',async t=>{
  const {root,budget}=await fixture(t,{diskQuotaBytes:6*1024*1024,tempQuotaBytes:3*1024*1024});
  await writeFile(path.join(root,'.database-owner.json'),'{}');
  const store=new ResearchDatasetStore({root,storageBudget:budget});
  const model={data_profile:'closed-ohlcv-atr14-v1',price_tick:'0.01',quantity_step:'0.001'};
  const input=bars.map(bar=>({...bar,atr14:'2',price_tick:'0.01',quantity_step:'0.001'}));
  const refs=await store.publish(metadata,input,{model});
  assert.equal((await store.sidecar(refs.sidecar)).atr14[0],'2');
  const state=await budget.inspect();
  assert.equal(state.reservations,0);
  assert.equal(state.pendingBytes,0);
  assert.ok(state.committedBytes>2);
});

test('deep artifact tree fails closed during accounting',async t=>{
  const {root,budget}=await fixture(t);
  let current=path.join(root,'.pending-deed');
  for(let index=0;index<10;index++){await mkdir(current);current=path.join(current,'nested');}
  await assert.rejects(budget.inspect(),{code:'STORAGE_ACCOUNTING_FAILED'});
});

test('lock release does not unlink a replaced owner',async t=>{
  const {root,budget}=await fixture(t);
  await assert.rejects(budget.locked(async()=>{
    const owner=path.join(root,'.storage-lock','owner.json');
    const record=JSON.parse(await readFile(owner,'utf8'));
    await writeFile(owner,JSON.stringify({...record,token:'different-owner'}));
  }),{code:'STORAGE_LOCK_LOST'});
  assert.equal((await readdir(root)).includes('.storage-lock'),true);
});

// ---------------------------------------------------------------------------------------------------------------
// F2/F3 P1: owner record version 2, rule L, atomic acquisition and unlock, crash-safe records, lock adoption.
// A fake POSIX world drives every /proc, boot id, pid namespace, kill and uid fact through the StorageBudget seams,
// so each case runs on any host. Rows that need a real Linux /proc are marked and skip elsewhere.
// ---------------------------------------------------------------------------------------------------------------
const BOOT_A='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',BOOT_B='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NS_A='pid:[4026531836]',NS_B='pid:[4026532999]';
const TOKEN_DEAD='11111111-1111-4111-8111-111111111111',TOKEN_OTHER='22222222-2222-4222-8222-222222222222';
const DEAD_PID=4000,LIVE_PID=4001;
const errno=code=>Object.assign(new Error(code),{code});
const selfStat=(pid,ticks)=>`${pid} (node) S ${Array.from({length:18},()=>'0').join(' ')} ${ticks} 0 0`;
const v2Owner=(overrides={})=>({v:2,pid:DEAD_PID,createdAt:1700000000000,token:TOKEN_DEAD,startTicks:'777',bootId:BOOT_A,pidNs:NS_A,...overrides});
const v1Owner=(overrides={})=>({pid:DEAD_PID,createdAt:1700000000000,token:TOKEN_DEAD,...overrides});
function makeWorld(extra={}) {
  const world={pid:7000,uid:1000,lockUid:1000,lockMode:0o700,lockIno:null,boot:BOOT_A,pidNs:NS_A,ticks:'5000',
    alive:new Set(),eperm:new Set(),procErrors:new Map(),killErrors:new Map(),procCalls:[],killCalls:[],...extra};
  world.seams={
    getpid:()=>world.pid,
    getuid:()=>world.uid,
    readSelfStat:async()=>selfStat(world.pid,world.ticks),
    readBootId:async()=>world.boot===null?'not a boot id\n':world.boot+'\n',
    readPidNs:async()=>world.pidNs,
    procLstat:async pid=>{
      world.procCalls.push(pid);
      if(world.procErrors.has(pid))throw errno(world.procErrors.get(pid));
      if(world.alive.has(pid))return {};
      throw errno('ENOENT');
    },
    kill:(pid,signal)=>{
      world.killCalls.push([pid,signal]);
      if(world.killErrors.has(pid))throw errno(world.killErrors.get(pid));
      if(!world.alive.has(pid))throw errno('ESRCH');
      if(world.eperm.has(pid))throw errno('EPERM');
      return true;
    },
    // The lock directory looks like a POSIX 0700 directory owned by lockUid, whatever the host reports.
    lstat:async filename=>{
      const stat=await fsp.lstat(filename);
      if(path.basename(filename)!=='.storage-lock')return stat;
      return Object.assign(Object.create(Object.getPrototypeOf(stat)),stat,{uid:world.lockUid,mode:(stat.mode&~0o777)|world.lockMode,...(world.lockIno===null?{}:{ino:world.lockIno})});
    },
    sleep:async()=>{}
  };
  return world;
}
function budgetFor(root,world,{seams,diskQuotaBytes=3*1024*1024,tempQuotaBytes=3*1024*1024}={}) {
  return new StorageBudget({root,diskQuotaBytes,tempQuotaBytes,freeFloorBytes:0,seams:{...world.seams,...seams}});
}
async function plantLock(root,{owner,raw,files={},mode}={}) {
  const lock=path.join(root,'.storage-lock');
  await mkdir(lock,mode===undefined?{}:{mode});
  if(owner!==undefined||raw!==undefined)await writeFile(path.join(lock,'owner.json'),raw??JSON.stringify(owner));
  for(const [name,value] of Object.entries(files))await writeFile(path.join(lock,name),typeof value==='string'?value:JSON.stringify(value));
  return lock;
}
const adoptName=()=>`owner.json.adopt-${crypto.randomUUID()}`;
const lockToken=async root=>JSON.parse(await readFile(path.join(root,'.storage-lock','owner.json'),'utf8')).token;
const lockEntries=async root=>(await readdir(path.join(root,'.storage-lock'))).sort();
const rootNames=async root=>(await readdir(root)).sort();
const pathExists=async filename=>{try {await fsp.lstat(filename);return true;} catch(error) {if(error.code==='ENOENT')return false;throw error;}};
const kindOf=(name,ids)=>{
  if(name==='.storage-lock')return 'LOCK';
  if(name==='.storage-reservations')return 'LEDGER';
  if(/^\.storage-lock\.new-/.test(name))return 'NEW';
  if(/^\.storage-lock\.old-/.test(name))return 'OLD';
  if(/\.json\.tmp$/.test(name))return 'REC.tmp';
  if(/^[a-f0-9-]+\.json$/.test(name))return 'REC';
  return ids?.[name]??name;
};
/** Wrap file system seams so a test can log or hook calls. hooks[op](args,real) replaces the call when present. */
function fsSeams({calls,hooks={}}={}) {
  const real={mkdir:fsp.mkdir,open:fsp.open,rename:fsp.rename,link:fsp.link,unlink:fsp.unlink,rm:fsp.rm,rmdir:fsp.rmdir,
    fsyncDir:async()=>{}};
  const seams={};
  for(const [op,fn] of Object.entries(real)) {
    seams[op]=async(...args)=>{
      calls?.push([op,...args.filter(item=>typeof item==='string').map(item=>kindOf(path.basename(item)))]);
      return hooks[op]?hooks[op](args,fn):fn(...args);
    };
  }
  return seams;
}
const orphanProbe=(handler=async()=>{})=>{
  const probe=async()=>{probe.calls++;await handler(probe.calls);};
  probe.calls=0;
  return probe;
};

test('seams are validated by name and type',async t=>{
  const {root}=await fixture(t);
  const options={root,diskQuotaBytes:10,tempQuotaBytes:10,freeFloorBytes:0};
  assert.throws(()=>new StorageBudget({...options,seams:{unknown:()=>{}}}),{code:'STORAGE_BUDGET_CONFIGURATION_REQUIRED'});
  assert.throws(()=>new StorageBudget({...options,seams:{kill:'no'}}),{code:'STORAGE_BUDGET_CONFIGURATION_REQUIRED'});
  assert.throws(()=>new StorageBudget({...options,seams:[]}),{code:'STORAGE_BUDGET_CONFIGURATION_REQUIRED'});
  assert.doesNotThrow(()=>new StorageBudget({...options,seams:{kill:()=>true}}));
  assert.deepEqual([...STORAGE_LOCK_ADOPT_MODES],['ONLINE_CHILD','STARTUP','GATE','OFFLINE']);
  assert.equal(STORAGE_LOCK_ADOPT_LABELS.includes('ADOPTED'),true);
});

test('selfIdentity reads start ticks, boot id and pid namespace once and nulls unreadable values',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  let reads=0;
  const budget=budgetFor(root,world,{seams:{readBootId:async()=>{reads++;return BOOT_A+'\n';}}});
  assert.deepEqual({...await budget.selfIdentity()},{pid:7000,startTicks:'5000',bootId:BOOT_A,pidNs:NS_A});
  await budget.selfIdentity();
  assert.equal(reads,1);
  const bad=budgetFor(root,makeWorld({boot:null,pidNs:'pid:[bad]'}),{seams:{readSelfStat:async()=>{throw errno('ENOENT');}}});
  assert.deepEqual({...await bad.selfIdentity()},{pid:7000,startTicks:null,bootId:null,pidNs:null});
  const upper=budgetFor(root,world,{seams:{readBootId:async()=>BOOT_A.toUpperCase(),readSelfStat:async()=>'1 (a) S 1'}});
  assert.equal((await upper.selfIdentity()).bootId,null);
  assert.equal((await upper.selfIdentity()).startTicks,null);
});

test('selfIdentity reads the real /proc on Linux',{skip:process.platform!=='linux'},async t=>{
  const {budget}=await fixture(t);
  const identity=await budget.selfIdentity();
  assert.equal(identity.pid,process.pid);
  assert.match(identity.startTicks,/^[0-9]+$/);
  assert.match(identity.bootId,/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.match(identity.pidNs,/^pid:\[[0-9]+\]$/);
});

test('owner record forms are strict',async t=>{
  const {root}=await fixture(t);
  const budget=budgetFor(root,makeWorld());
  const padded=JSON.stringify(v2Owner());
  const cases=[
    ['VERSION_1',JSON.stringify(v1Owner())],
    ['VERSION_2',JSON.stringify(v2Owner())],
    ['VERSION_2',JSON.stringify(v2Owner({startTicks:null,bootId:null,pidNs:null}))],
    ['UNPARSEABLE',JSON.stringify({...v1Owner(),extra:1})],
    ['UNPARSEABLE',JSON.stringify({...v2Owner(),extra:1})],
    ['UNPARSEABLE',JSON.stringify(v2Owner({pid:'4000'}))],
    ['UNPARSEABLE',JSON.stringify(v2Owner({pid:0}))],
    ['UNPARSEABLE',JSON.stringify(v2Owner({pidNs:'pid:['+'1'.repeat(21)+']'}))],
    ['UNPARSEABLE',JSON.stringify(v2Owner({v:3}))],
    ['UNPARSEABLE',JSON.stringify(v2Owner({token:'not-a-uuid'}))],
    ['UNPARSEABLE',JSON.stringify(v2Owner({bootId:BOOT_A.toUpperCase()}))],
    ['UNPARSEABLE',JSON.stringify(v2Owner({startTicks:'12a'}))],
    ['UNPARSEABLE',JSON.stringify(v2Owner({startTicks:12}))],
    ['UNPARSEABLE','[1]'],
    ['UNPARSEABLE','null'],
    ['UNPARSEABLE','{bad'],
    ['UNPARSEABLE',padded+' '.repeat(513-padded.length)], // 513 bytes
    ['VERSION_2',padded+' '.repeat(512-padded.length)], // 512 bytes is still accepted
    ['TOKENLESS','']
  ];
  assert.ok(padded.length<512);
  for(const [form,raw] of cases) {
    await plantLock(root,{raw});
    const state=await budget.readLockState();
    assert.equal(state.lock,'PRESENT');
    assert.equal(state.form,form,raw.slice(0,60));
    await rm(path.join(root,'.storage-lock'),{recursive:true});
  }
  await plantLock(root);
  assert.equal((await budget.readLockState()).form,'TOKENLESS');
  await writeFile(path.join(root,'.storage-lock','stray'),'x');
  assert.equal((await budget.readLockState()).form,'UNKNOWN_ENTRIES');
  await rm(path.join(root,'.storage-lock'),{recursive:true});
  await plantLock(root,{files:{[adoptName()]:v2Owner()}});
  assert.equal((await budget.readLockState()).form,'UNKNOWN_ENTRIES','adopt names without owner.json');
  await rm(path.join(root,'.storage-lock'),{recursive:true});
  assert.deepEqual({...await budget.readLockState()},{lock:'ABSENT'});
});

test('readLockState reports form, owner state and age without writing',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const calls=[];
  const budget=budgetFor(root,world,{seams:fsSeams({calls})});
  await plantLock(root,{owner:v2Owner(),files:{[adoptName()]:v2Owner({pid:LIVE_PID})}});
  const before=await rootNames(root);
  let state=await budget.readLockState();
  assert.equal(state.lock,'PRESENT');
  assert.equal(state.form,'VERSION_2');
  assert.equal(state.token,TOKEN_DEAD);
  assert.equal(state.ownerPid,DEAD_PID);
  assert.equal(state.ownerState,'DEAD');
  assert.equal(state.leftovers,1);
  assert.ok(state.ageMs>=0&&state.ageMs<60000);
  world.alive.add(DEAD_PID);
  assert.equal((await budget.readLockState()).ownerState,'ALIVE');
  assert.deepEqual(calls.filter(([op])=>op!=='open'),[],'read only: no write seam call');
  assert.deepEqual(await rootNames(root),before);
  world.lockUid=4242;
  assert.equal((await budget.readLockState()).form,'UNSAFE');
  world.lockUid=1000;
  world.lockMode=0o755;
  assert.equal((await budget.readLockState()).form,'UNSAFE');
  const failing=budgetFor(root,world,{seams:{lstat:async()=>{throw errno('EIO');}}});
  assert.equal((await failing.readLockState()).form,'UNREADABLE');
});

test('rule L matrix: a live pid is never dead, and nothing is inferred from start ticks',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const budget=budgetFor(root,world);
  const state=(owner,options)=>budget.ownerState(owner,options);
  assert.equal(await state(v2Owner({pid:7000})),'ALIVE','own pid');
  assert.equal(await state(v1Owner({pid:7000})),'ALIVE','own pid, version 1');
  // Same boot, same pid namespace.
  assert.equal(await state(v2Owner()),'DEAD');
  world.alive.add(DEAD_PID);
  assert.equal(await state(v2Owner()),'ALIVE');
  assert.equal(await state(v2Owner({startTicks:'1'})),'ALIVE','N-1: a live pid with other start ticks is ALIVE, never DEAD');
  assert.equal(await state(v2Owner({startTicks:null})),'ALIVE');
  world.alive.delete(DEAD_PID);
  world.procErrors.set(DEAD_PID,'EACCES');
  assert.equal(await state(v2Owner()),'UNKNOWN','lstat error other than ENOENT');
  world.procErrors.delete(DEAD_PID);
  assert.equal(await state(v2Owner({pidNs:NS_B})),'UNKNOWN','other pid namespace');
  assert.equal(await state(v2Owner({pidNs:null})),'UNKNOWN');
  assert.equal(await state(v2Owner({bootId:null})),'UNKNOWN');
  assert.equal(await state(null),'UNKNOWN');
  const noNs=budgetFor(root,makeWorld({pidNs:null}));
  assert.equal(await noNs.ownerState(v2Owner()),'UNKNOWN','reader pid namespace unreadable');
  const noBoot=budgetFor(root,makeWorld({boot:null}));
  assert.equal(await noBoot.ownerState(v2Owner()),'UNKNOWN','reader boot id unreadable');
  // AM-2: DEAD needs lstat ENOENT and kill ESRCH.
  world.alive.add(DEAD_PID);
  world.procErrors.set(DEAD_PID,'ENOENT'); // /proc says gone (hidepid), kill says it exists
  assert.equal(await state(v2Owner()),'ALIVE','kill succeeds');
  world.eperm.add(DEAD_PID);
  assert.equal(await state(v2Owner()),'ALIVE','AM-2: EPERM is ALIVE, never DEAD');
  world.eperm.delete(DEAD_PID);
  world.alive.delete(DEAD_PID);
  world.killErrors.set(DEAD_PID,'EINVAL');
  assert.equal(await state(v2Owner()),'UNKNOWN','any other kill error');
  world.killErrors.set(DEAD_PID,'ESRCH');
  assert.equal(await state(v2Owner()),'DEAD');
  world.killErrors.clear();
  world.procErrors.clear();
  for(const pid of [0,1,-5,1.5,2**60,'4000',null])assert.equal(await state(v2Owner({pid})),'UNKNOWN',String(pid));
  assert.equal(await state(v2Owner({pid:2})),'DEAD');
  // Version 1: the pid read only, no boot or namespace claim.
  assert.equal(await state(v1Owner()),'DEAD');
  world.alive.add(DEAD_PID);
  assert.equal(await state(v1Owner()),'ALIVE');
  world.alive.delete(DEAD_PID);
});

test('R-11 other-boot rule (SB742 P3-4): a version 2 owner from another boot is UNKNOWN without the local device proof and DEAD with it',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const budget=budgetFor(root,world);
  const other=v2Owner({bootId:BOOT_B});
  for(const alive of [true,false]) {
    if(alive)world.alive.add(DEAD_PID);else world.alive.delete(DEAD_PID);
    world.procCalls.length=0;world.killCalls.length=0;
    assert.equal(await budget.ownerState(other),'UNKNOWN','no proof: never DEAD, alive='+alive);
    assert.equal(await budget.ownerState(other,{}),'UNKNOWN');
    assert.equal(await budget.ownerState(other,null),'UNKNOWN','a null options argument is no proof');
    assert.equal(await budget.ownerState(other,{otherBootProof:'LOCAL_DEVICE'}),'UNKNOWN','only the exact proof label counts');
    assert.equal(await budget.ownerState(other,{otherBootProof:true}),'UNKNOWN');
    assert.deepEqual([world.procCalls,world.killCalls],[[],[]],'no pid read without the proof');
    assert.equal(await budget.ownerState(other,{otherBootProof:STORAGE_OTHER_BOOT_PROOF}),'DEAD','with the proof, alive='+alive);
    assert.deepEqual([world.procCalls,world.killCalls],[[],[]],'no pid read with the proof');
  }
  // The proof never widens an invalid or equal boot id.
  const proof={otherBootProof:STORAGE_OTHER_BOOT_PROOF};
  world.alive.add(DEAD_PID);
  assert.equal(await budget.ownerState(v2Owner({bootId:null}),proof),'UNKNOWN');
  assert.equal(await budget.ownerState(v2Owner({bootId:BOOT_B.toUpperCase()}),proof),'UNKNOWN');
  assert.equal(await budget.ownerState(v2Owner(),proof),'ALIVE','same boot: the pid is read');
  assert.equal(await budget.ownerState(v1Owner(),proof),'ALIVE','version 1 has no boot id');
  assert.equal(await budgetFor(root,makeWorld({boot:null})).ownerState(other,proof),'UNKNOWN','reader boot id unreadable');
  // P8 (SB761 O-F2-5, amends SB742 D10): the own pid with another valid boot id is a reused pid, not ALIVE. Rows below.
  assert.equal(await budget.ownerState(v2Owner({bootId:BOOT_B,pid:7000}),proof),'DEAD','own pid, other valid boot, with the proof');
});

test('P8 (SB761 O-F2-5): the own pid with another valid boot id follows the other-boot rule; every other own-pid case stays ALIVE',async t=>{
  const proof={otherBootProof:STORAGE_OTHER_BOOT_PROOF};
  const ownPid=bootId=>v2Owner({pid:7000,bootId});
  // Row 1: own pid, other valid boot, with the proof: ADOPTED, and no pid is read.
  for(const mode of ['STARTUP','GATE','OFFLINE']) {
    const state=await adoptFixture(t,{owner:ownPid(BOOT_B)});
    const result=await state.budget.adoptDeadLock({mode,otherBootProof:STORAGE_OTHER_BOOT_PROOF});
    assert.equal(result.label,'ADOPTED','row 1: '+mode);
    assert.deepEqual([state.world.procCalls,state.world.killCalls],[[],[]],'row 1: no pid read, '+mode);
    assert.deepEqual(await rootNames(state.root),['.storage-reservations'],'row 1: the lock is gone, '+mode);
  }
  // Row 2: the same without the proof: OWNER_UNKNOWN, nothing is written, no pid read.
  for(const options of [{mode:'STARTUP'},{mode:'GATE',otherBootProof:'nope'},{mode:'OFFLINE'},{mode:'OFFLINE',otherBootProof:true}]) {
    const state=await adoptFixture(t,{owner:ownPid(BOOT_B)});
    assert.equal((await state.budget.adoptDeadLock(options)).label,'OWNER_UNKNOWN','row 2: '+options.mode);
    assert.deepEqual([state.world.procCalls,state.world.killCalls],[[],[]],'row 2: no pid read');
    assert.equal(await lockToken(state.root),TOKEN_DEAD,'row 2: the lock stays');
  }
  // Row 3: own pid, same boot: OWNER_ALIVE, online and OFFLINE, no pid read.
  for(const mode of ['STARTUP','GATE','OFFLINE']) {
    const state=await adoptFixture(t,{owner:ownPid(BOOT_A)});
    assert.equal((await state.budget.adoptDeadLock({mode,otherBootProof:STORAGE_OTHER_BOOT_PROOF})).label,'OWNER_ALIVE','row 3: '+mode);
    assert.deepEqual([state.world.procCalls,state.world.killCalls],[[],[]],'row 3: ALIVE needs no pid read');
    assert.equal(await lockToken(state.root),TOKEN_DEAD,'row 3: the lock stays');
  }
  // Row 4: own pid, owner boot id null or invalid: OWNER_ALIVE, online and OFFLINE, with and without the proof.
  for(const mode of ['STARTUP','OFFLINE']) {
    for(const otherBootProof of [undefined,STORAGE_OTHER_BOOT_PROOF]) {
      const state=await adoptFixture(t,{owner:ownPid(null)});
      assert.equal((await state.budget.adoptDeadLock({mode,otherBootProof})).label,'OWNER_ALIVE','row 4: null owner boot id '+mode+' '+String(otherBootProof));
      assert.equal(await lockToken(state.root),TOKEN_DEAD);
    }
  }
  // An invalid owner boot id never parses as an owner form (adoption answers NOT_ELIGIBLE_FORM); the public ownerState still reads ALIVE.
  {
    const {root}=await fixture(t);
    const world=makeWorld();
    const budget=budgetFor(root,world);
    for(const bad of [null,undefined,BOOT_B.toUpperCase(),'not-a-uuid','',42])for(const options of [undefined,proof])assert.equal(await budget.ownerState(ownPid(bad),options),'ALIVE','row 4: '+String(bad));
    assert.deepEqual([world.procCalls,world.killCalls],[[],[]]);
  }
  // Row 4 (our side): our own boot id is unreadable or invalid, the owner has a valid other one.
  for(const boot of [null,BOOT_B.toUpperCase()]) {
    for(const mode of ['STARTUP','OFFLINE']) {
      const state=await adoptFixture(t,{owner:ownPid(BOOT_B),worldExtra:{boot}});
      assert.equal((await state.budget.adoptDeadLock({mode,otherBootProof:STORAGE_OTHER_BOOT_PROOF})).label,'OWNER_ALIVE','row 4: our boot '+String(boot)+' '+mode);
      assert.equal(await lockToken(state.root),TOKEN_DEAD);
    }
  }
  // Row 5: own pid, version 1 owner: ALIVE, with and without the proof.
  {
    const {root}=await fixture(t);
    const budget=budgetFor(root,makeWorld());
    for(const options of [undefined,proof])assert.equal(await budget.ownerState(v1Owner({pid:7000}),options),'ALIVE','row 5');
    const state=await adoptFixture(t,{owner:v1Owner({pid:7000})});
    for(const otherBootProof of [undefined,STORAGE_OTHER_BOOT_PROOF])assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE',otherBootProof})).label,'OWNER_ALIVE','row 5: OFFLINE adoption of a version 1 own-pid owner');
    assert.equal(await lockToken(state.root),TOKEN_DEAD,'row 5: the lock stays');
  }
  // Row 6: public ownerState and readLockState for rows 1 and 2.
  {
    const {root}=await fixture(t);
    const world=makeWorld();
    const budget=budgetFor(root,world);
    assert.equal(await budget.ownerState(ownPid(BOOT_B),proof),'DEAD','row 6: with the proof');
    assert.equal(await budget.ownerState(ownPid(BOOT_B)),'UNKNOWN','row 6: without the proof');
    assert.equal(await budget.ownerState(ownPid(BOOT_B),{otherBootProof:'LOCAL_DEVICE'}),'UNKNOWN','row 6: a wrong label');
    assert.equal(await budget.ownerState(ownPid(BOOT_A),proof),'ALIVE','row 6: same boot');
    assert.deepEqual([world.procCalls,world.killCalls],[[],[]],'row 6: no pid read');
    const state=await adoptFixture(t,{owner:ownPid(BOOT_B)});
    assert.equal((await state.budget.readLockState()).ownerState,'UNKNOWN','row 6: readLockState without the proof');
    assert.equal((await state.budget.readLockState({otherBootProof:STORAGE_OTHER_BOOT_PROOF})).ownerState,'DEAD','row 6: readLockState with the proof');
  }
});

test('acquisition stages an owner record and takes the lock by rename; unlock is a rename',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const calls=[];
  const budget=budgetFor(root,world,{seams:fsSeams({calls})});
  const record=await budget.locked(async()=>{
    assert.deepEqual(await rootNames(root),['.storage-lock','.storage-reservations'],'staging directory is gone while locked');
    return JSON.parse(await readFile(path.join(root,'.storage-lock','owner.json'),'utf8'));
  });
  assert.deepEqual(Object.keys(record).sort(),['bootId','createdAt','pid','pidNs','startTicks','token','v']);
  assert.equal(record.v,2);
  assert.equal(record.pid,7000);
  assert.equal(record.startTicks,'5000');
  assert.equal(record.bootId,BOOT_A);
  assert.equal(record.pidNs,NS_A);
  assert.match(record.token,/^[0-9a-f-]{36}$/);
  assert.deepEqual(calls,[['mkdir','NEW'],['open','owner.json'],['rename','NEW','LOCK'],['open','owner.json'],['rename','LOCK','OLD'],['open','owner.json'],['rm','OLD']]);
  assert.deepEqual(await rootNames(root),['.storage-reservations']);
  // An existing entry of any kind counts as held. The staging directory never leaks.
  for(const make of [()=>mkdir(path.join(root,'.storage-lock')),()=>writeFile(path.join(root,'.storage-lock'),'x')]) {
    await make();
    await assert.rejects(budget.locked(async()=>{throw new Error('must not run');}),{code:'STORAGE_LOCKED'});
    assert.deepEqual(await rootNames(root),['.storage-lock','.storage-reservations']);
    await rm(path.join(root,'.storage-lock'),{recursive:true});
  }
});

test('a failure while staging or acquiring removes the staging directory and throws',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const failOpen=budgetFor(root,world,{seams:fsSeams({hooks:{open:()=>{throw errno('EIO');}}})});
  await assert.rejects(failOpen.locked(async()=>{}),{code:'EIO'});
  assert.deepEqual(await rootNames(root),['.storage-reservations']);
  const failRename=budgetFor(root,world,{seams:fsSeams({hooks:{rename:()=>{throw errno('EIO');}}})});
  await assert.rejects(failRename.locked(async()=>{}),{code:'EIO'});
  assert.deepEqual(await rootNames(root),['.storage-reservations']);
  const failStat=budgetFor(root,world,{seams:{lstat:async()=>{throw errno('EIO');}}});
  await assert.rejects(failStat.locked(async()=>{}),{code:'EIO'});
  assert.deepEqual(await rootNames(root),['.storage-reservations']);
});

test('unlock checks the token again after the rename and leaves the directory for audit',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const budget=budgetFor(root,world,{seams:fsSeams({hooks:{rename:async(args,real)=>{
    await real(...args);
    if(path.basename(args[0])==='.storage-lock')await writeFile(path.join(args[1],'owner.json'),JSON.stringify(v2Owner({token:TOKEN_OTHER})));
  }}})});
  await assert.rejects(budget.locked(async()=>{}),{code:'STORAGE_LOCK_LOST'});
  const names=await rootNames(root);
  assert.equal(names.includes('.storage-lock'),false,'the lock path is free');
  assert.equal(names.filter(name=>/^\.storage-lock\.old-/.test(name)).length,1,'the old directory is left');
});

test('lock exclusion holds across instances',async t=>{
  const {root}=await fixture(t);
  const budgets=[1,2,3].map(()=>new StorageBudget({root,diskQuotaBytes:100,tempQuotaBytes:100,freeFloorBytes:0}));
  let inside=0,peak=0,done=0;
  await Promise.all(budgets.flatMap(budget=>[1,2].map(()=>budget.locked(async()=>{
    inside++;peak=Math.max(peak,inside);
    await new Promise(resolve=>setTimeout(resolve,5));
    inside--;done++;
  }))));
  assert.equal(peak,1);
  assert.equal(done,6);
  assert.deepEqual(await rootNames(root),['.storage-reservations']);
});

test('acquisition over an empty directory made by old code fails closed on Linux',{skip:process.platform!=='linux'},async t=>{
  const {root}=await fixture(t);
  let injected=false;
  const budget=new StorageBudget({root,diskQuotaBytes:100,tempQuotaBytes:100,freeFloorBytes:0,seams:{
    lstat:async filename=>{
      try {return await fsp.lstat(filename);} catch(error) {
        if(!injected&&path.basename(filename)==='.storage-lock'){injected=true;await mkdir(filename,{mode:0o700});}
        throw error;
      }
    }
  }});
  // Old code made the empty directory between the check and the rename: rename replaces it, and the old action then fails closed.
  const token=await budget.locked(async()=>lockToken(root));
  assert.match(token,/^[0-9a-f-]{36}$/);
  assert.deepEqual(await rootNames(root),['.storage-reservations']);
});

test('reserve writes .tmp, fsyncs, links, unlinks and fsyncs the ledger in that order',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const calls=[];
  // The .tmp handle is a proxy of the real one that logs writeFile, sync and close into the same call log.
  const handleCalls=[];
  const budget=budgetFor(root,world,{seams:fsSeams({calls,hooks:{open:async(args,real)=>{
    const handle=await real(...args);
    if(!/\.json\.tmp$/.test(args[0]))return handle;
    const logged=name=>async(...rest)=>{calls.push(['handle',name]);handleCalls.push(name);return handle[name](...rest);};
    return {writeFile:logged('writeFile'),sync:logged('sync'),close:logged('close')};
  }}})});
  const reservation=await budget.reserve({diskBytes:100,tempBytes:100,pendingName:'.pending-0de1'});
  const ledgerCalls=calls.filter(call=>call[0]!=='handle'&&(call.includes('REC.tmp')||call.includes('REC')||call.includes('LEDGER')));
  assert.deepEqual(ledgerCalls,[['open','REC.tmp'],['link','REC.tmp','REC'],['unlink','REC.tmp'],['fsyncDir','LEDGER']]);
  // The record content is written, made durable and closed before the link gives it its final name.
  assert.deepEqual(handleCalls,['writeFile','sync','close']);
  const linkOrder=calls.filter(call=>call[0]==='handle'||call[0]==='link'||(call[0]==='open'&&call.includes('REC.tmp'))).map(call=>call.join(':'));
  assert.deepEqual(linkOrder,['open:REC.tmp','handle:writeFile','handle:sync','handle:close','link:REC.tmp:REC']);
  const ledger=path.join(root,'.storage-reservations');
  const names=await readdir(ledger);
  assert.equal(names.length,1);
  assert.match(names[0],/^[a-f0-9-]+\.json$/);
  assert.deepEqual(Object.keys(JSON.parse(await readFile(path.join(ledger,names[0]),'utf8'))).sort(),['createdAt','diskBytes','pendingName','tempBytes']);
  await assert.rejects(budget.reserve({diskBytes:1,tempBytes:1,pendingName:'.pending-0de1'}),{code:'STORAGE_ACCOUNTING_FAILED'});
  await reservation.release();
  assert.deepEqual(await readdir(ledger),[]);
});

test('reserve failures leave no record and a name collision throws STORAGE_ACCOUNTING_FAILED',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const ledger=path.join(root,'.storage-reservations');
  const failing=hooks=>budgetFor(root,world,{seams:fsSeams({hooks})});
  let seen=false;
  // The final name exists already: link fails EEXIST, the .tmp goes, the record that was there stays.
  const collide=failing({link:async(args,real)=>{await writeFile(args[1],'{}');return real(...args);}});
  await assert.rejects(collide.reserve({diskBytes:1,tempBytes:1,pendingName:'.pending-a'}),{code:'STORAGE_ACCOUNTING_FAILED'});
  const names=await readdir(ledger);
  assert.equal(names.length,1);
  assert.equal(names[0].endsWith('.tmp'),false);
  await rm(path.join(ledger,names[0]));
  await assert.rejects(failing({open:async(args,real)=>{if(/\.json\.tmp$/.test(args[0]))throw errno('ENOSPC');return real(...args);}}).reserve({diskBytes:1,tempBytes:1,pendingName:'.pending-b'}),{code:'ENOSPC'});
  assert.deepEqual(await readdir(ledger),[]);
  await assert.rejects(failing({fsyncDir:()=>{throw errno('EIO');}}).reserve({diskBytes:1,tempBytes:1,pendingName:'.pending-c'}),{code:'EIO'});
  assert.deepEqual(await readdir(ledger),[],'a reservation that never returned leaves no record');
  await assert.rejects(failing({unlink:async(args,real)=>{if(/\.json\.tmp$/.test(args[0])&&!seen){seen=true;throw errno('EIO');}return real(...args);}}).reserve({diskBytes:1,tempBytes:1,pendingName:'.pending-d'}),{code:'EIO'});
  assert.deepEqual(await readdir(ledger),[]);
  assert.deepEqual(await rootNames(root),['.storage-reservations']);
});

test('snapshot skips crash leftover names and counts a .tmp beside its final record once',async t=>{
  const {root,budget}=await fixture(t,{diskQuotaBytes:1000,tempQuotaBytes:1000});
  const ledger=path.join(root,'.storage-reservations');
  await budget.reserve({diskBytes:100,tempBytes:100,pendingName:'.pending-0e01'});
  const base={...await budget.snapshot()};
  assert.equal(base.reservations,1);
  const [record]=await readdir(ledger);
  await writeFile(path.join(ledger,'abcdef12-0000-0000-0000-000000000000.json.tmp'),'not json at all');
  await writeFile(path.join(ledger,record+'.tmp'),await readFile(path.join(ledger,record)));
  const ids=[crypto.randomUUID(),crypto.randomUUID()];
  await mkdir(path.join(root,`.storage-lock.new-${ids[0]}`));
  await writeFile(path.join(root,`.storage-lock.new-${ids[0]}`,'owner.json'),'x'.repeat(500));
  await mkdir(path.join(root,`.storage-lock.old-${ids[1]}`));
  const after=await budget.snapshot();
  assert.deepEqual({...after,freeBytes:0},{...base,freeBytes:0});
  assert.equal((await budget.inspect()).reservations,1);
  // A malformed crash name is not a crash name: it is an unknown artifact or ledger name.
  await mkdir(path.join(root,'.storage-lock.new-bad'));
  await assert.rejects(budget.snapshot(),{code:'STORAGE_UNKNOWN_ARTIFACT'});
  await rm(path.join(root,'.storage-lock.new-bad'),{recursive:true});
  await writeFile(path.join(ledger,'abc.json.tmp2'),'x');
  await assert.rejects(budget.snapshot(),{code:'STORAGE_ACCOUNTING_FAILED'});
  await unlink(path.join(ledger,'abc.json.tmp2'));
  await writeFile(path.join(ledger,'bad.json'),'not json');
  await assert.rejects(budget.snapshot(),{code:'STORAGE_ACCOUNTING_FAILED'});
  await unlink(path.join(ledger,'bad.json'));
  // reserve() works with a garbage .tmp present: no second scan parses every file.
  await budget.reserve({diskBytes:100,tempBytes:100,pendingName:'.pending-0e02'});
  assert.equal((await budget.snapshot()).reservations,2);
});

test('maintenance removes ledger .tmp names and aged lock crash directories, and keeps fresh ones',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const budget=budgetFor(root,world);
  const ledger=path.join(root,'.storage-reservations');
  const aged=[`.storage-lock.new-${crypto.randomUUID()}`,`.storage-lock.old-${crypto.randomUUID()}`];
  const fresh=`.storage-lock.new-${crypto.randomUUID()}`;
  const old=new Date(Date.now()-5*60*1000);
  for(const name of [...aged,fresh]){await mkdir(path.join(root,name));await writeFile(path.join(root,name,'owner.json'),'{}');}
  for(const name of aged)await ageTree(path.join(root,name),old);
  await budget.ready();
  const tmp=path.join(ledger,'abcdef12-0000-0000-0000-000000000001.json.tmp');
  await writeFile(tmp,'{');
  await writeFile(path.join(root,'unknown-provenance'),'keep');
  const options={retainedNames:[],exclusiveOffline:true};
  const dry=await budget.maintenance(options);
  assert.deepEqual(dry.candidates,[]);
  assert.equal(await pathExists(tmp),true);
  assert.equal(await pathExists(path.join(root,aged[0])),true);
  await budget.maintenance({...options,apply:true,assertExclusive:async()=>true});
  assert.equal(await pathExists(tmp),false);
  assert.equal(await pathExists(path.join(root,aged[0])),false);
  assert.equal(await pathExists(path.join(root,aged[1])),false);
  assert.equal(await pathExists(path.join(root,fresh)),true,'younger than 60 s: kept');
  assert.equal(await pathExists(path.join(root,'unknown-provenance')),true);
});

// ---- adoptDeadLock -------------------------------------------------------------------------------------------

async function adoptFixture(t,{owner=v2Owner(),worldExtra,seams,files}={}) {
  const {root}=await fixture(t);
  const world=makeWorld(worldExtra);
  const budget=budgetFor(root,world,{seams});
  await budget.ready();
  await plantLock(root,{owner,files});
  return {root,world,budget,lock:path.join(root,'.storage-lock')};
}
const label=result=>result.label;

test('adoptDeadLock adopts a dead version 2 owner in every online mode and removes the lock',async t=>{
  for(const mode of ['STARTUP','GATE','ONLINE_CHILD','OFFLINE']) {
    const {root,budget}=await adoptFixture(t);
    const result=await budget.adoptDeadLock({mode,bind:mode==='ONLINE_CHILD'?{pid:DEAD_PID,startTicks:'777'}:undefined});
    assert.deepEqual({...result},{label:'ADOPTED',failStop:false,rootSynced:true,cause:null},mode);
    assert.deepEqual(await rootNames(root),['.storage-reservations'],mode);
    assert.deepEqual({...await budget.adoptDeadLock({mode})}.label,'NOT_NEEDED');
  }
});

test('adoptDeadLock never throws and refuses an unknown mode',async t=>{
  const {budget,lock}=await adoptFixture(t);
  for(const mode of [undefined,'','online','GATE ',null])assert.equal((await budget.adoptDeadLock({mode})).label,'FAILED');
  assert.equal((await budget.adoptDeadLock()).label,'FAILED');
  const broken=budgetFor(path.dirname(lock),makeWorld(),{seams:{lstat:async()=>{throw errno('EIO');}}});
  const result=await broken.adoptDeadLock({mode:'STARTUP'});
  assert.deepEqual([result.label,result.cause,result.failStop],['FAILED','EIO',false]);
  assert.equal(await pathExists(lock),true);
});

test('A1 and A2: only a real 0700 directory of this uid with owner.json and at most four adopt records is eligible',async t=>{
  {
    const {root,budget}=await adoptFixture(t);
    await rm(path.join(root,'.storage-lock'),{recursive:true});
    assert.equal((await budget.adoptDeadLock({mode:'STARTUP'})).label,'NOT_NEEDED');
  }
  const cases={
    'a file':async({root})=>{await rm(path.join(root,'.storage-lock'),{recursive:true});await writeFile(path.join(root,'.storage-lock'),'x');},
    'another uid':async({world})=>{world.lockUid=4242;},
    'mode 0755':async({world})=>{world.lockMode=0o755;},
    'mode 0770':async({world})=>{world.lockMode=0o770;},
    'a stray entry':async({lock})=>{await writeFile(path.join(lock,'stray'),'x');},
    'no owner.json':async({lock})=>{await unlink(path.join(lock,'owner.json'));await writeFile(path.join(lock,adoptName()),JSON.stringify(v2Owner()));},
    'five adopt records':async({lock})=>{for(let index=0;index<5;index++)await writeFile(path.join(lock,adoptName()),JSON.stringify(v2Owner()));},
    'empty directory':async({lock})=>{await unlink(path.join(lock,'owner.json'));},
    'empty owner.json':async({lock})=>{await writeFile(path.join(lock,'owner.json'),'');}
  };
  for(const [name,mutate] of Object.entries(cases)) {
    const fixtureState=await adoptFixture(t);
    await mutate(fixtureState);
    const before=await rootNames(fixtureState.root);
    assert.equal((await fixtureState.budget.adoptDeadLock({mode:'STARTUP'})).label,'NOT_ELIGIBLE_FORM',name);
    assert.deepEqual(await rootNames(fixtureState.root),before,name);
  }
});

test('A3: online modes need version 2, offline accepts version 1, junk is refused',async t=>{
  for(const mode of ['STARTUP','GATE','ONLINE_CHILD']) {
    const {budget,lock}=await adoptFixture(t,{owner:v1Owner()});
    assert.equal((await budget.adoptDeadLock({mode,bind:{pid:DEAD_PID,startTicks:'777'}})).label,'NOT_ELIGIBLE_FORM',mode);
    assert.equal(await lockToken(path.dirname(lock)),TOKEN_DEAD);
  }
  {
    const {root,budget}=await adoptFixture(t,{owner:v1Owner()});
    assert.equal((await budget.adoptDeadLock({mode:'OFFLINE'})).label,'ADOPTED');
    assert.deepEqual(await rootNames(root),['.storage-reservations']);
  }
  {
    const {budget,world} =await adoptFixture(t,{owner:v1Owner()});
    world.alive.add(DEAD_PID);
    assert.equal((await budget.adoptDeadLock({mode:'OFFLINE'})).label,'OWNER_ALIVE');
  }
  for(const raw of ['{bad','','{"pid":1}',JSON.stringify({...v2Owner(),extra:1})]) {
    const {root,budget}=await adoptFixture(t,{owner:v2Owner()});
    await writeFile(path.join(root,'.storage-lock','owner.json'),raw);
    assert.equal((await budget.adoptDeadLock({mode:'OFFLINE'})).label,'NOT_ELIGIBLE_FORM',raw);
  }
});

test('A4: a bound child must match pid, start ticks, boot id and pid namespace',async t=>{
  const good={pid:DEAD_PID,startTicks:'777'};
  const cases=[
    ['no bind',undefined,{}],
    ['empty bind',{},{}],
    ['other pid',{pid:DEAD_PID+1,startTicks:'777'},{}],
    ['other start ticks',{pid:DEAD_PID,startTicks:'778'},{}],
    ['numeric ticks mismatch',{pid:DEAD_PID,startTicks:778},{}],
    ['null bind ticks',{pid:DEAD_PID,startTicks:null},{}],
    ['owner without ticks',good,{startTicks:null}],
    ['owner other boot',good,{bootId:BOOT_B}],
    ['owner without boot id',good,{bootId:null}],
    ['owner other pid namespace',good,{pidNs:NS_B}],
    ['owner without pid namespace',good,{pidNs:null}]
  ];
  for(const [name,bind,ownerChange] of cases) {
    const {budget,root}=await adoptFixture(t,{owner:v2Owner(ownerChange)});
    assert.equal((await budget.adoptDeadLock({mode:'ONLINE_CHILD',bind})).label,'NOT_ELIGIBLE_OWNER',name);
    assert.equal(await lockToken(root),TOKEN_DEAD,name);
  }
  const {budget} =await adoptFixture(t);
  assert.equal((await budget.adoptDeadLock({mode:'ONLINE_CHILD',bind:{pid:DEAD_PID,startTicks:777}})).label,'ADOPTED','numeric ticks equal to the record');
  // STARTUP and GATE do not bind.
  for(const mode of ['STARTUP','GATE']) {
    const state=await adoptFixture(t,{owner:v2Owner({startTicks:null,pid:4999})});
    assert.equal((await state.budget.adoptDeadLock({mode})).label,'ADOPTED',mode);
  }
});

test('A5: a live or unknown owner is never adopted; leftovers need dead writers',async t=>{
  {
    const {budget,world,root}=await adoptFixture(t);
    world.alive.add(DEAD_PID);
    assert.equal((await budget.adoptDeadLock({mode:'STARTUP'})).label,'OWNER_ALIVE');
    world.eperm.add(DEAD_PID);
    assert.equal((await budget.adoptDeadLock({mode:'STARTUP'})).label,'OWNER_ALIVE','EPERM');
    world.alive.delete(DEAD_PID);world.eperm.clear();
    world.procErrors.set(DEAD_PID,'EACCES');
    assert.equal((await budget.adoptDeadLock({mode:'STARTUP'})).label,'OWNER_UNKNOWN');
    world.procErrors.clear();
    assert.deepEqual(await lockEntries(root),['owner.json'],'refusal writes nothing');
    assert.equal(await lockToken(root),TOKEN_DEAD);
  }
  {
    const {budget,world,root}=await adoptFixture(t,{owner:v2Owner({pid:7000})});
    assert.equal((await budget.adoptDeadLock({mode:'STARTUP'})).label,'OWNER_ALIVE','this process');
    assert.equal(world.procCalls.length,0);
    assert.equal(await lockToken(root),TOKEN_DEAD);
  }
  {
    const {budget,root} =await adoptFixture(t,{owner:v2Owner({pidNs:NS_B})});
    assert.equal((await budget.adoptDeadLock({mode:'STARTUP'})).label,'OWNER_UNKNOWN');
    assert.equal(await lockToken(root),TOKEN_DEAD);
  }
  {
    // Dead earlier adopters (a worker killed during adoption) go with the lock.
    const {budget,root}=await adoptFixture(t,{files:{[adoptName()]:v2Owner({pid:4002,token:TOKEN_OTHER}),[adoptName()]:v2Owner({pid:4003,token:TOKEN_OTHER})}});
    assert.equal((await budget.adoptDeadLock({mode:'STARTUP'})).label,'ADOPTED');
    assert.deepEqual(await rootNames(root),['.storage-reservations']);
  }
  for(const [name,leftover,prepare] of [
    ['a live writer',v2Owner({pid:LIVE_PID,token:TOKEN_OTHER}),world=>world.alive.add(LIVE_PID)],
    ['a version 1 writer',v1Owner({pid:4002,token:TOKEN_OTHER}),()=>{}],
    ['an unparseable record','{nope',()=>{}],
    ['a writer in another pid namespace',v2Owner({pid:4002,pidNs:NS_B,token:TOKEN_OTHER}),()=>{}]
  ]) {
    const {budget,world,root,lock} =await adoptFixture(t);
    prepare(world);
    await writeFile(path.join(lock,adoptName()),typeof leftover==='string'?leftover:JSON.stringify(leftover));
    assert.equal((await budget.adoptDeadLock({mode:'STARTUP'})).label,'NOT_ELIGIBLE_FORM',name);
    assert.equal(await lockToken(root),TOKEN_DEAD,name);
  }
});

test('A5: a live or unknown owner gets no A6 write, no adopt record and no checkpoint (no seam call at all)',async t=>{
  const cases=[
    ['alive owner',world=>world.alive.add(DEAD_PID),'OWNER_ALIVE',{}],
    ['alive owner (EPERM)',world=>{world.alive.add(DEAD_PID);world.eperm.add(DEAD_PID);},'OWNER_ALIVE',{}],
    ['unknown owner (proc EACCES)',world=>world.procErrors.set(DEAD_PID,'EACCES'),'OWNER_UNKNOWN',{}],
    ['unknown owner (other pid namespace)',()=>{},'OWNER_UNKNOWN',{pidNs:NS_B}]
  ];
  for(const mode of ['STARTUP','GATE','OFFLINE']) {
    for(const [name,prepare,expected,ownerChange] of cases) {
      const calls=[];
      const state=await adoptFixture(t,{owner:v2Owner(ownerChange),seams:fsSeams({calls})});
      prepare(state.world);
      calls.length=0;
      let checkpoints=0;
      const result=await state.budget.adoptDeadLock({mode,checkpoint:async()=>{checkpoints++;}});
      const text=`${mode}: ${name}`;
      assert.equal(result.label,expected,text);
      assert.equal(result.failStop,false,text);
      // The only seam call allowed is the read of owner.json; an adopt record open, link, rename, unlink, rm or fsync would show here.
      assert.deepEqual(calls.filter(call=>call.join(':')!=='open:owner.json'),[],text+': no write-side seam call');
      assert.equal(calls.some(call=>call.some(item=>String(item).includes('adopt'))),false,text+': no adopt record was opened');
      assert.equal(checkpoints,0,text+': the checkpoint comes after A5');
      assert.deepEqual(await lockEntries(state.root),['owner.json'],text+': no adopt record was ever written');
      assert.equal(await lockToken(state.root),TOKEN_DEAD,text);
    }
  }
});

test('each adoption step failing on its own leaves the lock held by the dead owner and never vacant',async t=>{
  const adoptFile=args=>/owner\.json\.adopt-/.test(args[0]);
  const assertUntouched=async(state,name)=>{
    assert.equal(await lockToken(state.root),TOKEN_DEAD,name);
    assert.deepEqual(await lockEntries(state.root),['owner.json'],name+': no adopt file left');
    assert.deepEqual((await rootNames(state.root)).filter(item=>item!=='.storage-lock'&&item!=='.storage-reservations'),[],name);
  };
  // checkpoint before A6 and before A9 (OFFLINE): a throw stops with nothing written.
  for(const when of [1,2]) {
    const state=await adoptFixture(t);
    let calls=0;
    const result=await state.budget.adoptDeadLock({mode:'OFFLINE',checkpoint:async()=>{if(++calls===when)throw errno('STORAGE_LOCK_LOST');}});
    assert.deepEqual([result.label,result.cause,result.failStop],['FAILED','STORAGE_LOCK_LOST',false],'checkpoint '+when);
    await assertUntouched(state,'checkpoint '+when);
  }
  // A6: the adopt record cannot be written.
  {
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{open:async(args,real)=>{if(adoptFile(args))throw errno('EIO');return real(...args);}}})});
    const result=await state.budget.adoptDeadLock({mode:'STARTUP'});
    assert.deepEqual([result.label,result.cause],['FAILED','EIO']);
    await assertUntouched(state,'A6');
  }
  // A6: written, then the sync fails.
  {
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{open:async(args,real)=>{
      const handle=await real(...args);
      if(adoptFile(args))handle.sync=async()=>{throw errno('EIO');};
      return handle;
    }}})});
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'FAILED');
    await assertUntouched(state,'A6 sync');
  }
  // A7: the token changed after the adopt record was written.
  {
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{open:async(args,real)=>{
      const handle=await real(...args);
      if(adoptFile(args)){
        const close=handle.close.bind(handle);
        handle.close=async()=>{await close();await writeFile(path.join(state.lock,'owner.json'),JSON.stringify(v2Owner({token:TOKEN_OTHER})));};
      }
      return handle;
    }}})});
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'TOKEN_CHANGED');
    assert.equal(await lockToken(state.root),TOKEN_OTHER);
    assert.deepEqual(await lockEntries(state.root),['owner.json'],'A7: the adopt record is removed');
  }
  // A8: the second liveness read finds the owner alive.
  {
    let reads=0;
    const state=await adoptFixture(t,{seams:{procLstat:async()=>{if(++reads>=2)return {};throw errno('ENOENT');}}});
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'OWNER_ALIVE');
    await assertUntouched(state,'A8');
    reads=0;
    const unknown=await adoptFixture(t,{seams:{procLstat:async()=>{if(++reads>=2)throw errno('EACCES');throw errno('ENOENT');}}});
    assert.equal((await unknown.budget.adoptDeadLock({mode:'STARTUP'})).label,'OWNER_UNKNOWN');
    await assertUntouched(unknown,'A8 unknown');
  }
  // A9: the replacing rename fails. The lock directory is in place while it runs.
  {
    let present=null;
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{rename:async(args,real)=>{
      if(adoptFile(args)){present=await pathExists(state.lock);throw errno('EIO');}
      return real(...args);
    }}})});
    const result=await state.budget.adoptDeadLock({mode:'STARTUP'});
    assert.deepEqual([result.label,result.cause],['FAILED','EIO']);
    assert.equal(present,true,'the lock is never vacant');
    await assertUntouched(state,'A9');
  }
  // A10: another process replaced the record right after the rename. No unlock.
  {
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{rename:async(args,real)=>{
      await real(...args);
      if(adoptFile(args))await writeFile(args[1],JSON.stringify(v2Owner({token:TOKEN_OTHER,pid:LIVE_PID})));
    }}})});
    const result=await state.budget.adoptDeadLock({mode:'STARTUP'});
    assert.deepEqual([result.label,result.failStop],['TOKEN_CHANGED',false]);
    assert.equal(await lockToken(state.root),TOKEN_OTHER,'the lock stays with its new owner');
    assert.deepEqual(await rootNames(state.root),['.storage-lock','.storage-reservations']);
  }
});

test('A11 and AM-4: an unlock failure after the replace retries three times, then fail-stops while this process owns the lock',async t=>{
  const lockRename=args=>path.basename(args[0])==='.storage-lock';
  {
    let attempts=0;
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{rename:async(args,real)=>{
      if(lockRename(args)){attempts++;throw errno('EIO');}
      return real(...args);
    }}})});
    const result=await state.budget.adoptDeadLock({mode:'STARTUP'});
    assert.deepEqual([result.label,result.failStop,result.cause],['FAILED',true,'STORAGE_LOCK_UNLOCK_FAILED']);
    assert.equal(attempts,4,'one attempt and three retries');
    const held=JSON.parse(await readFile(path.join(state.lock,'owner.json'),'utf8'));
    assert.equal(held.pid,7000,'this live process owns the lock');
    assert.notEqual(held.token,TOKEN_DEAD);
    assert.deepEqual(await lockEntries(state.root),['owner.json']);
    // Rule L case 1: the lock held by this live process reads ALIVE, so no reader treats it as dead.
    const status=await state.budget.readLockState();
    assert.deepEqual([status.ownerPid,status.ownerState],[7000,'ALIVE']);
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'OWNER_ALIVE');
    // A restarted worker (another pid) finds the dead U and adopts it.
    const restarted=budgetFor(state.root,makeWorld({pid:7100}));
    assert.equal((await restarted.adoptDeadLock({mode:'STARTUP'})).label,'ADOPTED');
    assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
  }
  {
    let attempts=0;
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{rename:async(args,real)=>{
      if(lockRename(args)&&++attempts<=2)throw errno('EIO');
      return real(...args);
    }}})});
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'ADOPTED');
    assert.equal(attempts,3);
    assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
  }
  {
    // The rename away worked and only the removal failed: the lock path is free, so the adoption stands.
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{rm:async(args,real)=>{
      if(/\.storage-lock\.old-/.test(args[0]))throw errno('EIO');
      return real(...args);
    }}})});
    const result=await state.budget.adoptDeadLock({mode:'STARTUP'});
    assert.deepEqual([result.label,result.failStop],['ADOPTED',false]);
    const names=await rootNames(state.root);
    assert.equal(names.includes('.storage-lock'),false);
    assert.equal(names.filter(name=>/^\.storage-lock\.old-/.test(name)).length,1);
  }
  {
    // The unlock rename worked, another acquirer then took the lock path: ours is gone, no fail-stop.
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{rename:async(args,real)=>{
      await real(...args);
      if(lockRename(args)){
        await mkdir(state.lock);
        await writeFile(path.join(state.lock,'owner.json'),JSON.stringify(v2Owner({token:TOKEN_OTHER,pid:LIVE_PID})));
        throw errno('EIO');
      }
    }}})});
    const result=await state.budget.adoptDeadLock({mode:'STARTUP'});
    assert.deepEqual([result.label,result.failStop],['ADOPTED',false]);
    assert.equal(await lockToken(state.root),TOKEN_OTHER);
  }
  {
    // The state after the failure cannot be read: fail-stop, because the lock may still be ours.
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{rename:async(args,real)=>{
      if(lockRename(args)){await writeFile(path.join(state.lock,'owner.json'),'{broken');throw errno('EIO');}
      return real(...args);
    }}})});
    const result=await state.budget.adoptDeadLock({mode:'STARTUP'});
    assert.deepEqual([result.label,result.failStop],['FAILED',true]);
  }
});

test('A12: a failed root fsync after the unlock keeps the label ADOPTED',async t=>{
  const state=await adoptFixture(t,{seams:fsSeams({hooks:{fsyncDir:()=>{throw errno('EIO');}}})});
  const result=await state.budget.adoptDeadLock({mode:'STARTUP'});
  assert.deepEqual([result.label,result.rootSynced,result.failStop],['ADOPTED',false,false]);
  assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
});

test('adoption is serialized per root: two adopters give one ADOPTED and one NOT_NEEDED',async t=>{
  const state=await adoptFixture(t);
  const second=budgetFor(state.root,makeWorld({pid:7200}));
  const results=await Promise.all([state.budget.adoptDeadLock({mode:'STARTUP'}),second.adoptDeadLock({mode:'STARTUP'}),state.budget.adoptDeadLock({mode:'GATE'})]);
  assert.deepEqual(results.map(label).sort(),['ADOPTED','NOT_NEEDED','NOT_NEEDED']);
});

test('adoption of an other-boot owner without a pid read needs the local device proof (R-11)',async t=>{
  const proof=STORAGE_OTHER_BOOT_PROOF;
  {
    const state=await adoptFixture(t,{owner:v2Owner({bootId:BOOT_B})});
    state.world.alive.add(DEAD_PID);
    for(const options of [{mode:'STARTUP'},{mode:'GATE',otherBootProof:'nope'},{mode:'OFFLINE'}])assert.equal((await state.budget.adoptDeadLock(options)).label,'OWNER_UNKNOWN','without the proof: '+options.mode);
    assert.deepEqual([state.world.procCalls,state.world.killCalls],[[],[]],'no pid read without the proof');
    assert.equal(await lockToken(state.root),TOKEN_DEAD);
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP',otherBootProof:proof})).label,'ADOPTED');
    assert.deepEqual([state.world.procCalls,state.world.killCalls],[[],[]]);
    assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
  }
  {
    // SB742 P3-4: a pid that is gone proves nothing across a boot change without the proof.
    const state=await adoptFixture(t,{owner:v2Owner({bootId:BOOT_B})});
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'OWNER_UNKNOWN');
    assert.equal((await state.budget.readLockState()).ownerState,'UNKNOWN');
    assert.equal((await state.budget.readLockState({otherBootProof:proof})).ownerState,'DEAD');
    assert.equal((await state.budget.readLockState(null)).ownerState,'UNKNOWN');
  }
  const refused=[
    ['form check: another uid',{owner:v2Owner({bootId:BOOT_B}),worldExtra:{lockUid:4242}},'STARTUP','NOT_ELIGIBLE_FORM'],
    ['form check: version 1',{owner:v1Owner()},'STARTUP','NOT_ELIGIBLE_FORM'],
    ['bound child needs the same boot',{owner:v2Owner({bootId:BOOT_B})},'ONLINE_CHILD','NOT_ELIGIBLE_OWNER'],
    ['invalid owner boot id',{owner:v2Owner({bootId:BOOT_B.toUpperCase()})},'STARTUP','NOT_ELIGIBLE_FORM'],
    ['no boot id on the owner',{owner:v2Owner({bootId:null})},'STARTUP','OWNER_UNKNOWN']
  ];
  for(const [name,options,mode,expected] of refused) {
    const state=await adoptFixture(t,options);
    state.world.alive.add(DEAD_PID);
    const result=await state.budget.adoptDeadLock({mode,otherBootProof:proof,bind:{pid:DEAD_PID,startTicks:'777'}});
    assert.equal(result.label,expected,name);
    assert.equal(await lockToken(state.root),TOKEN_DEAD,name);
  }
  {
    const state=await adoptFixture(t,{owner:v2Owner({bootId:BOOT_B})});
    state.world.alive.add(DEAD_PID);
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE',otherBootProof:proof})).label,'ADOPTED');
  }
});

// ---- F2d lock step in maintenance ----------------------------------------------------------------------------

async function treeDigest(root,skip=new Set(['.storage-lock'])) {
  const rows=[];
  const walk=async(directory,relative)=>{
    for(const name of (await readdir(directory)).sort()) {
      if(!relative&&skip.has(name))continue;
      const full=path.join(directory,name),rel=relative?relative+'/'+name:name,stat=await fsp.lstat(full);
      if(stat.isDirectory()){rows.push(rel+'/');await walk(full,rel);}
      else rows.push(rel+':'+createHash('sha256').update(await readFile(full)).digest('hex'));
    }
  };
  await walk(root,'');
  return rows;
}
const offline=(extra={})=>({retainedNames:[],exclusiveOffline:true,apply:true,assertExclusive:async()=>true,recoverStaleLock:true,...extra});

test('lock-only maintenance adopts a dead owner and changes nothing else',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const budget=budgetFor(root,world);
  await budget.reserve({diskBytes:100,tempBytes:100,pendingName:'.pending-0eed'});
  await mkdir(path.join(root,'.pending-0eed'));
  await writeFile(path.join(root,'.pending-0eed','chunk-00000.jsonl'),'partial');
  await writeFile(path.join(root,'unknown-provenance'),'keep');
  const ledger=path.join(root,'.storage-reservations');
  await writeFile(path.join(ledger,'abcdef12-0000-0000-0000-000000000002.json.tmp'),'{');
  await mkdir(path.join(root,`.storage-lock.old-${crypto.randomUUID()}`));
  await ageTree(path.join(root,'.pending-0eed'),new Date(Date.now()-3*24*60*60*1000));
  await plantLock(root,{owner:v2Owner(),files:{[adoptName()]:v2Owner({pid:4002,token:TOKEN_OTHER})}});
  const before=await treeDigest(root);
  const probe=orphanProbe();
  const result=await budget.maintenance(offline({lockOnly:true,orphanRead:probe}));
  assert.deepEqual({...result},{applied:true,lockOnly:true,lock:'ADOPTED',staleReservations:0,candidates:[]});
  assert.equal(probe.calls,3,'twice before the effect and once after');
  assert.deepEqual(await treeDigest(root),before,'the tree is byte equal except the lock');
  assert.equal(await pathExists(path.join(root,'.storage-lock')),false);
  assert.equal((await readdir(ledger)).filter(name=>/\.json$/.test(name)).length,1,'the record stays');
});

test('lock-only maintenance returns ABSENT, refuses without its guards and runs no reference or record pass',async t=>{
  const {root}=await fixture(t);
  const world=makeWorld();
  const budget=budgetFor(root,world);
  const probe=orphanProbe();
  const result=await budget.maintenance(offline({lockOnly:true,orphanRead:probe}));
  assert.deepEqual([result.lock,result.lockOnly,probe.calls],['ABSENT',true,1]);
  // Guards: lockOnly needs recoverStaleLock, apply, assertExclusive and orphanRead.
  for(const options of [
    {...offline({lockOnly:true}),orphanRead:undefined},
    offline({lockOnly:true,orphanRead:'no'}),
    offline({lockOnly:true,orphanRead:probe,recoverStaleLock:false}),
    offline({lockOnly:true,orphanRead:probe,apply:false}),
    offline({lockOnly:true,orphanRead:probe,assertExclusive:undefined}),
    offline({lockOnly:true,orphanRead:probe,exclusiveOffline:false})
  ])await assert.rejects(budget.maintenance(options),{code:'STORAGE_MAINTENANCE_GUARD'});
  // A record that would stop the full pass (too young) does not stop lock-only.
  await budget.reserve({diskBytes:100,tempBytes:100,pendingName:'.pending-0a01'});
  assert.equal((await budget.maintenance(offline({lockOnly:true,orphanRead:probe}))).lock,'ABSENT');
  await assert.rejects(budget.maintenance(offline()),{code:'STORAGE_MAINTENANCE_GUARD'},'the full pass still refuses a young record');
});

test('lock-only maintenance refuses a live, unknown or unsafe lock and an orphan read hit, with the lock as found',async t=>{
  const cases=[
    ['live owner',{},world=>world.alive.add(DEAD_PID),'STORAGE_LOCK_OWNER_ALIVE'],
    ['unknown owner',{},world=>world.procErrors.set(DEAD_PID,'EACCES'),'STORAGE_LOCK_OWNER_ALIVE'],
    ['another pid namespace',{owner:v2Owner({pidNs:NS_B})},()=>{},'STORAGE_LOCK_OWNER_ALIVE'],
    ['another uid',{worldExtra:{lockUid:4242}},()=>{},'STORAGE_UNSAFE_PATH'],
    ['unparseable record',{owner:v2Owner(),files:{stray:'x'}},()=>{},'STORAGE_LOCK_NOT_ELIGIBLE_FORM']
  ];
  for(const [name,options,prepare,code] of cases) {
    const state=await adoptFixture(t,options);
    prepare(state.world);
    const before=await treeDigest(state.root,new Set());
    await assert.rejects(state.budget.maintenance(offline({lockOnly:true,orphanRead:orphanProbe()})),{code},name);
    assert.deepEqual(await treeDigest(state.root,new Set()),before,name);
  }
  // Orphan read hits at the first and second read stop before any write.
  for(const hit of [1,2]) {
    const state=await adoptFixture(t);
    const probe=orphanProbe(async calls=>{if(calls===hit)throw Object.assign(new Error('x'),{code:'STORAGE_LOCK_OWNER_ALIVE'});});
    await assert.rejects(state.budget.maintenance(offline({lockOnly:true,orphanRead:probe})),{code:'STORAGE_LOCK_OWNER_ALIVE'});
    assert.equal(await lockToken(state.root),TOKEN_DEAD);
    assert.deepEqual(await lockEntries(state.root),['owner.json']);
    assert.equal(probe.calls,hit);
  }
});

test('lock-only maintenance keeps the dev/ino tripwire before the write and before the replace',async t=>{
  for(const flipAt of [2,3]) {
    const state=await adoptFixture(t,{worldExtra:{lockIno:111}});
    let proofs=0;
    const assertExclusive=async()=>{if(++proofs===flipAt)state.world.lockIno=222;return true;};
    await assert.rejects(state.budget.maintenance(offline({lockOnly:true,orphanRead:orphanProbe(),assertExclusive})),{code:'STORAGE_LOCK_LOST'},'flip at proof '+flipAt);
    assert.equal(await lockToken(state.root),TOKEN_DEAD);
    assert.deepEqual(await lockEntries(state.root),['owner.json'],'lock as found, no adopt record');
  }
  const state=await adoptFixture(t,{worldExtra:{lockIno:111}});
  await assert.rejects(state.budget.maintenance(offline({lockOnly:true,orphanRead:orphanProbe(),assertExclusive:async()=>false})),{code:'STORAGE_MAINTENANCE_GUARD'});
  assert.deepEqual(await lockEntries(state.root),['owner.json']);
});

test('lock-only maintenance: token-less lock needs the explicit flag; ENOTEMPTY stops',async t=>{
  for(const withOwnerFile of [false,true]) {
    const {root}=await fixture(t);
    const world=makeWorld();
    const budget=budgetFor(root,world);
    await plantLock(root,withOwnerFile?{raw:''}:{});
    await assert.rejects(budget.maintenance(offline({lockOnly:true,orphanRead:orphanProbe()})),{code:'STORAGE_LOCK_TOKENLESS'});
    assert.equal(await pathExists(path.join(root,'.storage-lock')),true);
    const probe=orphanProbe();
    const result=await budget.maintenance(offline({lockOnly:true,orphanRead:probe,allowTokenless:true}));
    assert.equal(result.lock,'TOKENLESS_REMOVED');
    assert.equal(probe.calls,3);
    assert.equal(await pathExists(path.join(root,'.storage-lock')),false);
  }
  const {root}=await fixture(t);
  const world=makeWorld();
  const budget=budgetFor(root,world);
  const lock=await plantLock(root,{raw:''});
  let proofs=0;
  const assertExclusive=async()=>{if(++proofs===3)await writeFile(path.join(lock,'late'),'x');return true;};
  await assert.rejects(budget.maintenance(offline({lockOnly:true,orphanRead:orphanProbe(),allowTokenless:true,assertExclusive})),{code:'STORAGE_LOCK_LOST'});
  assert.deepEqual(await lockEntries(root),['late'],'the lock stays with whoever wrote into it');
  // An unsafe token-less directory is refused, not removed.
  await rm(lock,{recursive:true});
  world.lockUid=4242;
  await plantLock(root);
  await assert.rejects(budget.maintenance(offline({lockOnly:true,orphanRead:orphanProbe(),allowTokenless:true})),{code:'STORAGE_UNSAFE_PATH'});
  assert.equal(await pathExists(path.join(root,'.storage-lock')),true);
});

test('lock-only maintenance refuses a ledger parse failure or unknown name before any lock write',async t=>{
  for(const [name,content] of [['bad.json','not json'],['unknown-name','x'],['abc.json','{"diskBytes":-1}']]) {
    const state=await adoptFixture(t);
    await writeFile(path.join(state.root,'.storage-reservations',name),content);
    const before=await treeDigest(state.root,new Set());
    await assert.rejects(state.budget.maintenance(offline({lockOnly:true,orphanRead:orphanProbe()})),{code:'STORAGE_ACCOUNTING_FAILED'},name);
    assert.deepEqual(await treeDigest(state.root,new Set()),before,name);
  }
});

test('full maintenance with recoverStaleLock adopts a dead owner and then runs the pass',async t=>{
  const state=await adoptFixture(t);
  const result=await state.budget.maintenance(offline({orphanRead:orphanProbe()}));
  assert.deepEqual([result.applied,result.lock,result.candidates],[true,'ADOPTED',[]]);
  assert.equal(await pathExists(state.lock),false);
  const live=await adoptFixture(t);
  live.world.alive.add(DEAD_PID);
  await assert.rejects(live.budget.maintenance(offline()),{code:'STORAGE_LOCK_OWNER_ALIVE'});
  // Without recoverStaleLock the result has no lock field, as before.
  const plain=await live.budget.maintenance({retainedNames:[],exclusiveOffline:true}).catch(error=>error);
  assert.equal(plain.code,'STORAGE_LOCKED');
});

// ---- SB742 fix round: P3-1, P3-2, P3-3, P3-6 -----------------------------------------------------------------

test('SB742 P3-1: no public method throws on a null argument',async t=>{
  const {budget,root}=await adoptFixture(t);
  assert.equal(await budget.ownerState(null),'UNKNOWN');
  assert.equal(await budget.ownerState(v2Owner(),null),'DEAD');
  const state=await budget.readLockState(null);
  assert.deepEqual([state.lock,state.form,state.ownerState],['PRESENT','VERSION_2','DEAD']);
  const result=await budget.adoptDeadLock(null);
  assert.deepEqual([result.label,result.cause,result.failStop],['FAILED','STORAGE_LOCK_ADOPT_MODE',false]);
  assert.equal(await lockToken(root),TOKEN_DEAD);
  await assert.rejects(budget.maintenance(null),{code:'STORAGE_MAINTENANCE_GUARD'});
  await assert.rejects(budget.reserve(null),{code:'STORAGE_BUDGET_CONFIGURATION_REQUIRED'});
  assert.throws(()=>new StorageBudget(null),{code:'STORAGE_BUDGET_CONFIGURATION_REQUIRED'});
});

test('SB742 P3-2: a torn adopt leftover refuses online and resolves OFFLINE only once it is more than 60 s old',async t=>{
  const aged=new Date(Date.now()-5*60*1000);
  const plant=async(content,age)=>{
    const state=await adoptFixture(t,{files:{[adoptName()]:content}});
    const [leftover]=(await lockEntries(state.root)).filter(name=>/^owner\.json\.adopt-/.test(name));
    if(age)await utimes(path.join(state.lock,leftover),age,age);
    return {...state,leftover:path.join(state.lock,leftover)};
  };
  for(const [name,content] of [['empty',''],['unparseable','{"v":2,"pid"']]) {
    for(const mode of ['STARTUP','GATE','ONLINE_CHILD']) {
      const state=await plant(content,aged);
      const result=await state.budget.adoptDeadLock({mode,bind:mode==='ONLINE_CHILD'?{pid:DEAD_PID,startTicks:'777'}:undefined});
      assert.equal(result.label,'NOT_ELIGIBLE_FORM',`${name} ${mode}: online stays fail closed even when old`);
      assert.equal(await lockToken(state.root),TOKEN_DEAD);
      assert.equal(await pathExists(state.leftover),true);
    }
    {
      const state=await plant(content);
      assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'NOT_ELIGIBLE_FORM',name+': OFFLINE, young');
      const edge=new Date(Date.now()-30*1000);
      await utimes(state.leftover,edge,edge);
      assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'NOT_ELIGIBLE_FORM',name+': OFFLINE, 30 s');
      assert.equal(await lockToken(state.root),TOKEN_DEAD);
      assert.deepEqual(await lockEntries(state.root),['owner.json',path.basename(state.leftover)].sort());
    }
    {
      const state=await plant(content,aged);
      const result=await state.budget.adoptDeadLock({mode:'OFFLINE'});
      assert.deepEqual({...result},{label:'ADOPTED',failStop:false,rootSynced:true,cause:null},name+': OFFLINE, old');
      assert.deepEqual(await rootNames(state.root),['.storage-reservations'],'the leftover went with the directory');
    }
  }
  {
    // The whole offline maintenance lock step takes the same path.
    const state=await plant('',aged);
    const result=await state.budget.maintenance(offline({lockOnly:true,orphanRead:orphanProbe()}));
    assert.equal(result.lock,'ADOPTED');
    assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
  }
  {
    // Only a plain file counts as a torn record, and a record that parses is judged by its writer.
    const state=await adoptFixture(t);
    const directory=path.join(state.lock,adoptName());
    await mkdir(directory);
    await utimes(directory,aged,aged);
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'NOT_ELIGIBLE_FORM','a directory is not a torn record');
    const live=await adoptFixture(t,{files:{[adoptName()]:v2Owner({pid:LIVE_PID,token:TOKEN_OTHER})}});
    live.world.alive.add(LIVE_PID);
    const [leftover]=(await lockEntries(live.root)).filter(name=>/^owner\.json\.adopt-/.test(name));
    await utimes(path.join(live.lock,leftover),aged,aged);
    assert.equal((await live.budget.adoptDeadLock({mode:'OFFLINE'})).label,'NOT_ELIGIBLE_FORM','an old record with a live writer still refuses');
  }
});

test('SB742 P3-3: the lock directory is looked at again right before the replace, in every mode',async t=>{
  for(const mode of ['STARTUP','GATE','ONLINE_CHILD','OFFLINE']) {
    let reads=0,state;
    state=await adoptFixture(t,{worldExtra:{lockIno:111},seams:{procLstat:async()=>{if(++reads===2)state.world.lockIno=222;throw errno('ENOENT');}}});
    const result=await state.budget.adoptDeadLock({mode,bind:mode==='ONLINE_CHILD'?{pid:DEAD_PID,startTicks:'777'}:undefined});
    assert.deepEqual([result.label,result.failStop,result.cause],['TOKEN_CHANGED',false,null],mode);
    assert.equal(reads,2,mode+': changed after the second liveness read');
    assert.equal(await lockToken(state.root),TOKEN_DEAD,mode);
    assert.deepEqual(await lockEntries(state.root),['owner.json'],mode+': the adopt record is removed');
  }
  {
    // The lock path vanished: also TOKEN_CHANGED, nothing is written outside it.
    let reads=0,state;
    state=await adoptFixture(t,{seams:{procLstat:async()=>{if(++reads===2)await rm(state.lock,{recursive:true,force:true});throw errno('ENOENT');}}});
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'TOKEN_CHANGED');
    assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
  }
});

test('SB742 P3-6: an unlock LOCK_LOST inside adoption and an unreadable owner.json at A10',async t=>{
  const lockRename=args=>path.basename(args[0])==='.storage-lock';
  {
    // The token in the moved directory was rewritten after the unlock rename: the lock path is free, so the adoption stands.
    let attempts=0;
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{rename:async(args,real)=>{
      await real(...args);
      if(lockRename(args)&&attempts++===0){await writeFile(path.join(args[1],'owner.json'),JSON.stringify(v2Owner({token:TOKEN_OTHER})));}
    }}})});
    const result=await state.budget.adoptDeadLock({mode:'STARTUP'});
    assert.deepEqual([result.label,result.failStop,result.cause],['ADOPTED',false,null]);
    assert.equal(attempts,1,"the lock path is free after the first attempt, so no retry");
    const names=await rootNames(state.root);
    assert.equal(names.includes('.storage-lock'),false);
    assert.equal(names.filter(name=>/^\.storage-lock\.old-/.test(name)).length,1,'the old directory is left for audit');
    assert.equal(await state.budget.locked(async()=>'ok'),'ok');
  }
  {
    // The record in place is unreadable right after the replace: the unlock refuses, so this live process fail-stops.
    const state=await adoptFixture(t,{seams:fsSeams({hooks:{rename:async(args,real)=>{
      await real(...args);
      if(/owner\.json\.adopt-/.test(args[0]))await writeFile(args[1],'{broken');
    }}})});
    const result=await state.budget.adoptDeadLock({mode:'STARTUP'});
    assert.deepEqual([result.label,result.failStop,result.cause],['FAILED',true,'STORAGE_LOCK_UNLOCK_FAILED']);
    assert.deepEqual(await lockEntries(state.root),['owner.json']);
    assert.equal((await state.budget.readLockState()).form,'UNPARSEABLE');
    const restarted=budgetFor(state.root,makeWorld({pid:7100}));
    assert.equal((await restarted.adoptDeadLock({mode:'STARTUP'})).label,'NOT_ELIGIBLE_FORM','left for the operator');
    assert.equal(await pathExists(state.lock),true);
  }
});

// ---- real child processes ------------------------------------------------------------------------------------

const helperPath=fileURLToPath(new URL('./helpers/storage-budget-kill-child.mjs',import.meta.url));
function startChild(t,env) {
  const child=spawn(process.execPath,[helperPath],{env:{...process.env,...env},stdio:['ignore','pipe','inherit']});
  const lines=[];
  const waiters=[];
  let buffer='';
  child.stdout.on('data',chunk=>{
    buffer+=chunk;
    for(let index=buffer.indexOf('\n');index>=0;index=buffer.indexOf('\n')) {
      lines.push(buffer.slice(0,index).trim());
      buffer=buffer.slice(index+1);
    }
    for(const waiter of waiters.splice(0))waiter();
  });
  const exited=new Promise(resolve=>child.once('exit',(code,signal)=>resolve({code,signal})));
  t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');return exited;});
  const wait=async pattern=>{
    const deadline=Date.now()+20000;
    for(;;) {
      const hit=lines.find(line=>pattern.test(line));
      if(hit)return hit;
      if(child.exitCode!==null||child.signalCode!==null)throw new Error('child exited before '+pattern+': '+lines.join(' / '));
      if(Date.now()>deadline)throw new Error('timeout waiting for '+pattern);
      await new Promise(resolve=>{waiters.push(resolve);setTimeout(resolve,100);});
    }
  };
  const kill=async()=>{child.kill('SIGKILL');await exited;};
  return {child,lines,wait,kill,exited};
}
const FAKE_TICKS='31337';
const realProcessSeams=world=>({...world.seams,
  procLstat:async pid=>{try {process.kill(pid,0);return {};} catch(error) {if(error.code==='EPERM')return {};throw errno('ENOENT');}},
  kill:(pid,signal)=>process.kill(pid,signal)});
async function childFixture(t) {
  const {root}=await fixture(t);
  const world=makeWorld({pid:process.pid});
  const budget=new StorageBudget({root,diskQuotaBytes:1024*1024,tempQuotaBytes:1024*1024,freeFloorBytes:0,seams:realProcessSeams(world)});
  const env={SB_ROOT:root,SB_FAKE_ID:`${FAKE_TICKS}|${BOOT_A}|${NS_A}`,SB_FAKE_UID:String(world.uid)};
  return {root,world,budget,env};
}

test('a real child that holds the lock: never adopted while alive, adopted once killed',async t=>{
  const {root,budget,env}=await childFixture(t);
  const holder=startChild(t,{...env,SB_SCENARIO:'hold'});
  await holder.wait(/^LOCKED$/);
  const pid=holder.child.pid;
  const state=await budget.readLockState();
  assert.deepEqual([state.form,state.ownerPid,state.ownerState],['VERSION_2',pid,'ALIVE']);
  for(const mode of ['STARTUP','GATE'])assert.equal((await budget.adoptDeadLock({mode})).label,'OWNER_ALIVE',mode);
  assert.equal((await budget.adoptDeadLock({mode:'ONLINE_CHILD',bind:{pid,startTicks:FAKE_TICKS}})).label,'OWNER_ALIVE');
  assert.equal((await budget.adoptDeadLock({mode:'OFFLINE'})).label,'OWNER_ALIVE');
  await assert.rejects(budget.locked(async()=>{}),{code:'STORAGE_LOCKED'});
  assert.equal(JSON.parse(await readFile(path.join(root,'.storage-lock','owner.json'),'utf8')).pid,pid);
  await holder.kill();
  assert.equal((await budget.readLockState()).ownerState,'DEAD');
  assert.equal((await budget.adoptDeadLock({mode:'ONLINE_CHILD',bind:{pid,startTicks:'1'}})).label,'NOT_ELIGIBLE_OWNER');
  assert.equal((await budget.adoptDeadLock({mode:'ONLINE_CHILD',bind:{pid,startTicks:FAKE_TICKS}})).label,'ADOPTED');
  assert.deepEqual(await rootNames(root),['.storage-reservations']);
  assert.equal(await budget.locked(async()=>'ok'),'ok');
});

const crashPoints=[
  // name, pause spec, lock after the kill, record forms after the kill, reservations counted
  ['after the staging directory is made','mkdir|\\.storage-lock\\.new-|after','NO_LOCK',{final:0,tmp:0},0],
  ['after the acquiring rename','rename|\\.storage-lock\\.new-[0-9a-f-]+>.*\\.storage-lock$|after','DEAD_LOCK',{final:0,tmp:0},0],
  ['after the .tmp record is created','open|\\.json\\.tmp$|after','DEAD_LOCK',{final:0,tmp:1},0],
  ['before the record link','link|\\.json\\.tmp>|before','DEAD_LOCK',{final:0,tmp:1},0],
  ['between link and unlink','link|\\.json\\.tmp>|after','DEAD_LOCK',{final:1,tmp:1},1],
  ['after the .tmp unlink','unlink|\\.json\\.tmp$|after','DEAD_LOCK',{final:1,tmp:0},1],
  ['after the unlock rename','rename|\\.storage-lock>.*\\.storage-lock\\.old-|after','NO_LOCK',{final:1,tmp:0},1]
];
for(const [name,pause,lockForm,records,counted] of crashPoints) {
  test('crash point '+name+' leaves a form the next start resolves',async t=>{
    const {root,budget,env}=await childFixture(t);
    const child=startChild(t,{...env,SB_SCENARIO:'reserve',SB_PAUSE:pause});
    await child.wait(/^PAUSED /);
    await child.kill();
    const names=await rootNames(root);
    assert.equal(names.includes('.storage-lock'),lockForm==='DEAD_LOCK',name);
    const leftovers=names.filter(item=>/^\.storage-lock\.(new|old)-/.test(item));
    assert.equal(leftovers.length,lockForm==='NO_LOCK'?1:0,'staging or old directory left: '+name);
    const ledger=await readdir(path.join(root,'.storage-reservations'));
    assert.equal(ledger.filter(item=>/\.json$/.test(item)).length,records.final,name);
    assert.equal(ledger.filter(item=>/\.json\.tmp$/.test(item)).length,records.tmp,name);
    // The next worker start resolves the lock, and accounting shows only complete records, each counted once.
    const startup=await budget.adoptDeadLock({mode:'STARTUP'});
    assert.equal(startup.label,lockForm==='DEAD_LOCK'?'ADOPTED':'NOT_NEEDED',name);
    const state=await budget.snapshot();
    assert.equal(state.reservations,counted,name);
    assert.equal(state.reservedDiskBytes,counted*100,name);
    const again=await budget.reserve({diskBytes:50,tempBytes:50,pendingName:'.pending-0ac0'});
    assert.equal((await budget.snapshot()).reservations,counted+1);
    await again.release();
    // Offline maintenance removes the transient names; the lock is already free.
    const crashNames=(await rootNames(root)).filter(item=>/^\.storage-lock\.(new|old)-/.test(item));
    for(const item of crashNames)await ageTree(path.join(root,item),new Date(Date.now()-5*60*1000));
    const applied=await budget.maintenance({retainedNames:[],exclusiveOffline:true,apply:counted===0,assertExclusive:async()=>true,minAgeMs:24*60*60*1000}).catch(error=>error);
    if(counted===0) {
      assert.equal((await rootNames(root)).filter(item=>/^\.storage-lock\.(new|old)-/.test(item)).length,0,name);
      assert.equal((await readdir(path.join(root,'.storage-reservations'))).filter(item=>/\.tmp$/.test(item)).length,0,name);
    } else assert.ok(applied.applied===false||applied.code==='STORAGE_MAINTENANCE_GUARD',name);
  });
}

test('a real child holding a lock on Linux: rule L reads the real /proc',{skip:process.platform!=='linux'},async t=>{
  const {root}=await fixture(t);
  const budget=new StorageBudget({root,diskQuotaBytes:1024*1024,tempQuotaBytes:1024*1024,freeFloorBytes:0});
  const holder=startChild(t,{SB_ROOT:root,SB_SCENARIO:'hold'});
  await holder.wait(/^LOCKED$/);
  const live=await budget.readLockState();
  assert.deepEqual([live.form,live.ownerPid,live.ownerState],['VERSION_2',holder.child.pid,'ALIVE']);
  assert.equal((await budget.adoptDeadLock({mode:'STARTUP'})).label,'OWNER_ALIVE');
  await holder.kill();
  assert.equal((await budget.readLockState()).ownerState,'DEAD');
  const ticks=JSON.parse(await readFile(path.join(root,'.storage-lock','owner.json'),'utf8')).startTicks;
  assert.match(ticks,/^[0-9]+$/);
  assert.equal((await budget.adoptDeadLock({mode:'ONLINE_CHILD',bind:{pid:holder.child.pid,startTicks:ticks}})).label,'ADOPTED');
  assert.deepEqual(await rootNames(root),['.storage-reservations']);
});

// ---- SB742 P3-5: real kill rows for adoption and release -----------------------------------------------------

/** A lock left by a real holder that was killed: the dead owner U every adopter row starts from. */
async function deadHolderFixture(t) {
  const state=await childFixture(t);
  const holder=startChild(t,{...state.env,SB_SCENARIO:'hold'});
  await holder.wait(/^LOCKED$/);
  const holderToken=await lockToken(state.root);
  await holder.kill();
  return {...state,holderToken,holderPid:holder.child.pid};
}
async function killAdopterAt(t,state,pause) {
  const child=startChild(t,{...state.env,SB_SCENARIO:'adopt',SB_ADOPT_MODE:'STARTUP',SB_PAUSE:pause});
  await child.wait(/^PAUSED /);
  await child.kill();
  return child;
}
const adoptLeftovers=async root=>(await lockEntries(root)).filter(name=>/^owner\.json\.adopt-/.test(name));

test('kill at the adopt record write (A6): an empty leftover refuses online and OFFLINE resolves it once it is old',async t=>{
  const state=await deadHolderFixture(t);
  await killAdopterAt(t,state,'open|owner\\.json\\.adopt-[0-9a-f-]+$|after');
  const [leftover]=await adoptLeftovers(state.root);
  assert.ok(leftover,'the adopt record exists');
  assert.equal((await fsp.lstat(path.join(state.root,'.storage-lock',leftover))).size,0,'torn: nothing was written');
  assert.equal(await lockToken(state.root),state.holderToken,'the lock is still the dead holder');
  for(const mode of ['STARTUP','GATE'])assert.equal((await state.budget.adoptDeadLock({mode})).label,'NOT_ELIGIBLE_FORM',mode);
  assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'NOT_ELIGIBLE_FORM','young');
  const aged=new Date(Date.now()-5*60*1000);
  await utimes(path.join(state.root,'.storage-lock',leftover),aged,aged);
  assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'NOT_ELIGIBLE_FORM','online refuses even when old');
  assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'ADOPTED');
  assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
  assert.equal(await state.budget.locked(async()=>'ok'),'ok');
});

test('kill at the replace rename (A9): a complete leftover of a dead adopter, or the adopter record in place, is adopted by the next start',async t=>{
  const rename='rename|owner\\.json\\.adopt-[0-9a-f-]+>.*owner\\.json$|';
  {
    const state=await deadHolderFixture(t);
    const child=await killAdopterAt(t,state,rename+'before');
    assert.equal(await lockToken(state.root),state.holderToken,'before the rename the dead holder still owns owner.json');
    const leftovers=await adoptLeftovers(state.root);
    assert.equal(leftovers.length,1);
    const written=JSON.parse(await readFile(path.join(state.root,'.storage-lock',leftovers[0]),'utf8'));
    assert.equal(written.pid,child.child.pid,'a complete record of the dead adopter');
    assert.equal((await state.budget.readLockState()).leftovers,1);
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'ADOPTED');
    assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
  }
  {
    const state=await deadHolderFixture(t);
    const child=await killAdopterAt(t,state,rename+'after');
    assert.deepEqual(await adoptLeftovers(state.root),[]);
    const held=JSON.parse(await readFile(path.join(state.root,'.storage-lock','owner.json'),'utf8'));
    assert.equal(held.pid,child.child.pid,'the dead adopter now owns owner.json');
    assert.notEqual(held.token,state.holderToken);
    assert.deepEqual([(await state.budget.readLockState()).ownerPid,(await state.budget.readLockState()).ownerState],[child.child.pid,'DEAD']);
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'ADOPTED');
    assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
  }
});

test('kill in the adopter unlock after the replace: the lock stays with the dead adopter, or the old directory is left; the next start resolves both',async t=>{
  const unlockRename='rename|\\.storage-lock>.*\\.storage-lock\\.old-|';
  {
    const state=await deadHolderFixture(t);
    const child=await killAdopterAt(t,state,unlockRename+'before');
    const held=JSON.parse(await readFile(path.join(state.root,'.storage-lock','owner.json'),'utf8'));
    assert.equal(held.pid,child.child.pid);
    assert.deepEqual(await lockEntries(state.root),['owner.json']);
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'ADOPTED');
    assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
  }
  {
    const state=await deadHolderFixture(t);
    await killAdopterAt(t,state,unlockRename+'after');
    const names=await rootNames(state.root);
    assert.equal(names.includes('.storage-lock'),false,'the lock path is free');
    assert.equal(names.filter(name=>/^\.storage-lock\.old-/.test(name)).length,1,'the old directory is left');
    assert.equal((await state.budget.adoptDeadLock({mode:'STARTUP'})).label,'NOT_NEEDED');
    assert.equal(await state.budget.locked(async()=>'ok'),'ok');
    assert.equal((await state.budget.snapshot()).reservations,0);
  }
});

test('kill inside release(): the record stays counted, the lock is dead, and the next start adopts it',async t=>{
  const {root,budget,env}=await childFixture(t);
  const child=startChild(t,{...env,SB_SCENARIO:'reserve',SB_PAUSE:'rm|\\.storage-reservations.*\\.json$|before'});
  await child.wait(/^PAUSED /);
  await child.kill();
  const state=await budget.readLockState();
  assert.deepEqual([state.form,state.ownerPid,state.ownerState],['VERSION_2',child.child.pid,'DEAD']);
  const ledger=await readdir(path.join(root,'.storage-reservations'));
  assert.equal(ledger.filter(name=>/\.json$/.test(name)).length,1,'the record was not removed');
  assert.equal(ledger.filter(name=>/\.tmp$/.test(name)).length,0);
  assert.equal((await budget.adoptDeadLock({mode:'STARTUP'})).label,'ADOPTED');
  const totals=await budget.snapshot();
  assert.deepEqual([totals.reservations,totals.reservedDiskBytes],[1,100],'counted once until offline maintenance removes it');
  assert.deepEqual(await rootNames(root),['.storage-reservations']);
});

// ---- SB752 ruling 1 (P6): F identity cache, OFFLINE null-identity owners, and the 60 s boundaries ----

test('SB752 F (audit gap 12): selfIdentity caches only non-null fields and reads a null field again on the next call',async t=>{
  const {root}=await fixture(t);
  const reads={boot:0,ns:0,stat:0},failing={boot:true,ns:true,stat:true};
  const budget=budgetFor(root,makeWorld(),{seams:{
    readBootId:async()=>{reads.boot++;if(failing.boot)throw errno('EMFILE');return BOOT_A+'\n';},
    readPidNs:async()=>{reads.ns++;if(failing.ns)throw errno('EMFILE');return NS_A;},
    readSelfStat:async()=>{reads.stat++;if(failing.stat)throw errno('EMFILE');return selfStat(7000,'5000');}}});
  assert.deepEqual({...await budget.selfIdentity()},{pid:7000,startTicks:null,bootId:null,pidNs:null});
  assert.deepEqual({...await budget.selfIdentity()},{pid:7000,startTicks:null,bootId:null,pidNs:null});
  assert.deepEqual(reads,{boot:2,ns:2,stat:2},'a null field is read again on every call');
  failing.boot=false;
  assert.deepEqual({...await budget.selfIdentity()},{pid:7000,startTicks:null,bootId:BOOT_A,pidNs:null});
  failing.ns=false;failing.stat=false;
  assert.deepEqual({...await budget.selfIdentity()},{pid:7000,startTicks:'5000',bootId:BOOT_A,pidNs:NS_A});
  assert.deepEqual(reads,{boot:3,ns:4,stat:4},'the boot id was cached by the third call');
  for(let call=0;call<3;call++)await budget.selfIdentity();
  assert.deepEqual(reads,{boot:3,ns:4,stat:4},'a full identity is never read again');
  // A lock taken before the reads recovered carries nulls; one taken after carries the full identity.
  const lateRoot=(await fixture(t)).root;
  failing.boot=true;failing.ns=true;failing.stat=true;
  const late=budgetFor(lateRoot,makeWorld(),{seams:{
    readBootId:async()=>{if(failing.boot)throw errno('EMFILE');return BOOT_A+'\n';},
    readPidNs:async()=>{if(failing.ns)throw errno('EMFILE');return NS_A;},
    readSelfStat:async()=>{if(failing.stat)throw errno('EMFILE');return selfStat(7000,'5000');}}});
  const ownerOf=()=>late.locked(async()=>JSON.parse(await readFile(path.join(lateRoot,'.storage-lock','owner.json'),'utf8')));
  assert.deepEqual([(await ownerOf()).bootId,(await ownerOf()).pidNs,(await ownerOf()).startTicks],[null,null,null]);
  failing.boot=false;failing.ns=false;failing.stat=false;
  const full=await ownerOf();
  assert.deepEqual([full.bootId,full.pidNs,full.startTicks],[BOOT_A,NS_A,'5000'],'the next lock records the identity that is readable now');
});

test('SB752 F: OFFLINE reads a version 2 owner with a null boot id or pid namespace like version 1; the online modes stay UNKNOWN',async t=>{
  const nullForms=[['both null',{bootId:null,pidNs:null}],['boot id null',{bootId:null}],['pid namespace null',{pidNs:null}],
    ['all three null',{bootId:null,pidNs:null,startTicks:null}]];
  for(const [name,overrides] of nullForms) {
    // Dead pid (lstat ENOENT and kill ESRCH): adopted OFFLINE.
    {
      const state=await adoptFixture(t,{owner:v2Owner(overrides)});
      const result=await state.budget.adoptDeadLock({mode:'OFFLINE'});
      assert.deepEqual({...result},{label:'ADOPTED',failStop:false,rootSynced:true,cause:null},name);
      assert.deepEqual(await rootNames(state.root),['.storage-reservations'],name);
    }
    // Online modes are unchanged, also with the device proof, whatever the pid says.
    for(const mode of ['STARTUP','GATE']) {
      const state=await adoptFixture(t,{owner:v2Owner(overrides)});
      assert.equal((await state.budget.adoptDeadLock({mode,otherBootProof:STORAGE_OTHER_BOOT_PROOF})).label,'OWNER_UNKNOWN',name+' '+mode);
      assert.equal(await lockToken(state.root),TOKEN_DEAD);
      assert.equal((await state.budget.readLockState({otherBootProof:STORAGE_OTHER_BOOT_PROOF})).ownerState,'UNKNOWN',name+' read');
      assert.equal(await state.budget.ownerState(v2Owner(overrides),{otherBootProof:STORAGE_OTHER_BOOT_PROOF}),'UNKNOWN',name+' public');
    }
    // Both pid reads are required, as for version 1.
    const refused=[
      ['alive in /proc',state=>state.world.alive.add(DEAD_PID),'OWNER_ALIVE'],
      ['kill finds it while /proc hides it',state=>{state.world.alive.add(DEAD_PID);state.world.procErrors.set(DEAD_PID,'ENOENT');},'OWNER_ALIVE'],
      ['kill EPERM',state=>{state.world.alive.add(DEAD_PID);state.world.eperm.add(DEAD_PID);},'OWNER_ALIVE'],
      ['lstat EACCES',state=>state.world.procErrors.set(DEAD_PID,'EACCES'),'OWNER_UNKNOWN'],
      ['kill EINVAL',state=>state.world.killErrors.set(DEAD_PID,'EINVAL'),'OWNER_UNKNOWN']];
    for(const [reason,prepare,expected] of refused) {
      const state=await adoptFixture(t,{owner:v2Owner(overrides)});
      prepare(state);
      assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,expected,name+': '+reason);
      assert.equal(await lockToken(state.root),TOKEN_DEAD,name+': '+reason+': the lock is as found');
    }
  }
  // OFFLINE skips only the check whose OWNER field is null. A non-null owner boot id or pid namespace is checked as online: another
  // pid namespace is UNKNOWN, another boot is UNKNOWN without the proof, also when the other field is null (SB753 ruling 2, P3-1).
  for(const [name,overrides] of [['another pid namespace',{pidNs:NS_B}],['another boot, no proof',{bootId:BOOT_B}],
    ['another boot, pid namespace null',{bootId:BOOT_B,pidNs:null}],['boot id null, another pid namespace',{bootId:null,pidNs:NS_B}]]) {
    const state=await adoptFixture(t,{owner:v2Owner(overrides)});
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'OWNER_UNKNOWN',name);
    assert.equal(await lockToken(state.root),TOKEN_DEAD,name);
  }
  // (c) Our own boot id, null pid namespace, dead pid: the boot check passes, the namespace check is skipped, and the pid read adopts.
  {
    const state=await adoptFixture(t,{owner:v2Owner({bootId:BOOT_A,pidNs:null})});
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'ADOPTED');
  }
  // Own pid first, also OFFLINE.
  {
    const state=await adoptFixture(t,{owner:v2Owner({pid:7000,bootId:null,pidNs:null})});
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'OWNER_ALIVE');
  }
  // The repairing process may itself lack a boot id: the null owner needs none of it.
  {
    const state=await adoptFixture(t,{owner:v2Owner({bootId:null,pidNs:null}),worldExtra:{boot:null,pidNs:null}});
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'ADOPTED');
  }
});

test('SB754 P3-3 (1): OFFLINE, another valid boot and a null pid namespace, WITH the proof: ADOPTED and no pid is read',async t=>{
  const state=await adoptFixture(t,{owner:v2Owner({bootId:BOOT_B,pidNs:null})});
  state.world.alive.add(DEAD_PID);
  const result=await state.budget.adoptDeadLock({mode:'OFFLINE',otherBootProof:STORAGE_OTHER_BOOT_PROOF});
  assert.deepEqual({...result},{label:'ADOPTED',failStop:false,rootSynced:true,cause:null});
  assert.deepEqual(state.world.procCalls,[],'the proc read seam is never called');
  assert.deepEqual(state.world.killCalls,[],'the kill seam is never called');
  assert.deepEqual(await rootNames(state.root),['.storage-reservations']);
});

test('SB754 P3-3 (2): OFFLINE, a non-null owner field while our own identity field is null: OWNER_UNKNOWN, with or without the proof',async t=>{
  const rows=[['owner boot id, our boot id null',{bootId:BOOT_A,pidNs:null},{boot:null}],
    ['owner boot id other, our boot id null',{bootId:BOOT_B,pidNs:null},{boot:null}],
    ['owner pid namespace, our pid namespace null',{bootId:null,pidNs:NS_A},{pidNs:null}],
    ['owner both, our pid namespace null',{bootId:BOOT_A,pidNs:NS_A},{pidNs:null}]];
  for(const [name,overrides,worldExtra] of rows) {
    for(const options of [{mode:'OFFLINE'},{mode:'OFFLINE',otherBootProof:STORAGE_OTHER_BOOT_PROOF}]) {
      const state=await adoptFixture(t,{owner:v2Owner(overrides),worldExtra});
      assert.equal((await state.budget.adoptDeadLock(options)).label,'OWNER_UNKNOWN',name+(options.otherBootProof?' with proof':''));
      assert.equal(await lockToken(state.root),TOKEN_DEAD,name+': the lock is as found');
      assert.deepEqual(state.world.procCalls,[],name+': no pid read');
    }
  }
});

test('SB754 P3-3 (3): OFFLINE, an owner boot id or pid namespace that is undefined (key absent, not null) is never treated as null: no adoption, no pid read',async t=>{
  // The strict record parser refuses a version 2 record with an absent key, so the undefined field never reaches the owner check:
  // the form is NOT_ELIGIBLE_FORM (stricter than OWNER_UNKNOWN), the lock is left as found and no pid is read.
  const rows=[['boot id absent',{bootId:undefined}],['pid namespace absent',{pidNs:undefined}],
    ['both absent',{bootId:undefined,pidNs:undefined}],['boot id absent, pid namespace null',{bootId:undefined,pidNs:null}],
    ['boot id null, pid namespace absent',{bootId:null,pidNs:undefined}]];
  for(const [name,overrides] of rows) {
    for(const options of [{mode:'OFFLINE'},{mode:'OFFLINE',otherBootProof:STORAGE_OTHER_BOOT_PROOF}]) {
      const state=await adoptFixture(t,{owner:v2Owner(overrides)});
      assert.equal((await state.budget.adoptDeadLock(options)).label,'NOT_ELIGIBLE_FORM',name+(options.otherBootProof?' with proof':''));
      assert.equal(await lockToken(state.root),TOKEN_DEAD,name+': the lock is as found');
      assert.deepEqual(state.world.procCalls,[],name+': no pid read');
    }
    // The public owner check, given the parsed shape with the field undefined, is UNKNOWN too (never DEAD).
    const state=await adoptFixture(t,{owner:v2Owner()});
    assert.equal(await state.budget.ownerState(v2Owner(overrides),{otherBootProof:STORAGE_OTHER_BOOT_PROOF}),'UNKNOWN',name+' public');
  }
});

test('SB752 F: an earlier adopter record with a null identity is judged by its pid OFFLINE only; lock-only maintenance repairs the null-identity lock',async t=>{
  const leftover=()=>({[adoptName()]:v2Owner({pid:4002,token:TOKEN_OTHER,bootId:null,pidNs:null})});
  for(const mode of ['STARTUP','GATE']) {
    const state=await adoptFixture(t,{files:leftover()});
    assert.equal((await state.budget.adoptDeadLock({mode})).label,'NOT_ELIGIBLE_FORM',mode+': an unknown writer refuses');
  }
  {
    const state=await adoptFixture(t,{files:leftover()});
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'ADOPTED','OFFLINE: the writer pid is dead');
  }
  {
    const state=await adoptFixture(t,{files:leftover()});
    state.world.alive.add(4002);
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'NOT_ELIGIBLE_FORM','OFFLINE: a live writer refuses');
  }
  // The F2d lock step: a dead null-identity owner is adopted, a live one is refused, and the orphan read count is unchanged.
  {
    const state=await adoptFixture(t,{owner:v2Owner({bootId:null,pidNs:null})});
    const probe=orphanProbe();
    const result=await state.budget.maintenance(offline({lockOnly:true,orphanRead:probe}));
    assert.deepEqual({...result},{applied:true,lockOnly:true,lock:'ADOPTED',staleReservations:0,candidates:[]});
    assert.equal(probe.calls,3);
    assert.equal(await pathExists(state.lock),false);
  }
  {
    const state=await adoptFixture(t,{owner:v2Owner({bootId:null,pidNs:null})});
    state.world.alive.add(DEAD_PID);
    await assert.rejects(state.budget.maintenance(offline({lockOnly:true,orphanRead:orphanProbe()})),{code:'STORAGE_LOCK_OWNER_ALIVE'});
    assert.equal(await lockToken(state.root),TOKEN_DEAD);
  }
});

test('SB752 G (audit gap 3): a torn adopt leftover is old only when strictly more than 60000 ms old; a crash directory likewise',async t=>{
  // A whole second, so the file mtime and the clock compare exactly.
  const T0=Math.floor(Date.now()/1000)*1000-3600000;
  const when=new Date(T0);
  for(const [name,content] of [['empty',''],['unparseable','{"v":2,"pid"']]) {
    const clock={now:T0};
    const state=await adoptFixture(t,{files:{[adoptName()]:content},seams:{now:()=>clock.now}});
    const [leftover]=(await lockEntries(state.root)).filter(entry=>/^owner\.json\.adopt-/.test(entry));
    await utimes(path.join(state.lock,leftover),when,when);
    clock.now=T0+60000;
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'NOT_ELIGIBLE_FORM',name+': exactly 60000 ms is not old');
    clock.now=T0+59999;
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'NOT_ELIGIBLE_FORM',name+': 59999 ms is not old');
    assert.equal(await lockToken(state.root),TOKEN_DEAD,name+': the lock is as found');
    clock.now=T0+60001;
    assert.equal((await state.budget.adoptDeadLock({mode:'OFFLINE'})).label,'ADOPTED',name+': 60001 ms is old');
  }
  // Crash directories of acquisition (new) and unlock (old): removed by the full apply only when older than 60000 ms.
  const {root}=await fixture(t);
  const budget=budgetFor(root,makeWorld());
  await budget.ready();
  const names=[`.storage-lock.new-${crypto.randomUUID()}`,`.storage-lock.old-${crypto.randomUUID()}`];
  for(const name of names) {
    await mkdir(path.join(root,name));
    await writeFile(path.join(root,name,'owner.json'),'{}');
    await utimes(path.join(root,name),when,when);
  }
  const run=async at=>{
    t.mock.method(Date,'now',()=>at);
    try {await budget.maintenance({retainedNames:[],exclusiveOffline:true,apply:true,assertExclusive:async()=>true});} finally {t.mock.restoreAll();}
  };
  await run(T0+60000);
  for(const name of names)assert.equal(await pathExists(path.join(root,name)),true,name+': exactly 60000 ms is kept');
  await run(T0+59999);
  for(const name of names)assert.equal(await pathExists(path.join(root,name)),true,name+': 59999 ms is kept');
  await run(T0+60001);
  for(const name of names)assert.equal(await pathExists(path.join(root,name)),false,name+': 60001 ms is removed');
});
