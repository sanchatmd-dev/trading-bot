// Read-only views of what a worker leaves behind, the terminal log line, a 10 ms sampler of the transient unit
// and a bench of unit registration. Nothing here takes a product lock or writes into the storage root.

import {spawn} from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {storeSummary} from './classify.mjs';
import {parseShow,run,sleep,systemctl} from './host.mjs';
import {WORDS} from './lines.mjs';

// Unit names of the product's transient calculation units (quant-io-runtime.js of the tested release).
export const PRODUCT_UNIT=/^robot-quant-[a-f0-9]{64}\.service$/;

const missing=error=>error?.code==='ENOENT';

const found=async name=>{
  try{await fs.lstat(name);return true;}catch(error){if(missing(error))return false;throw error;}
};

export async function storeState(root){
  const entries=[],ledger=[];
  for(const name of await fs.readdir(root)){
    let stat;
    try{stat=await fs.lstat(path.join(root,name));}catch(error){if(missing(error))continue;throw error;}
    const entry={name,type:stat.isFile()?'file':stat.isDirectory()?'dir':'other',size:stat.size};
    if(entry.type==='dir'&&name.startsWith('atr14-v2-')){
      entry.manifest=await found(path.join(root,name,'manifest.json'));
      // The folder may have gone between the two looks.
      if(!entry.manifest&&!await found(path.join(root,name)))continue;
    }
    entries.push(entry);
  }
  const folder=path.join(root,'.storage-reservations');
  let names=[];
  try{names=await fs.readdir(folder);}catch(error){if(!missing(error))throw error;}
  for(const name of names){
    let record=null;
    try{record=JSON.parse(await fs.readFile(path.join(folder,name),'utf8'));}
    catch(error){if(missing(error))continue;}
    ledger.push({name,record});
  }
  return storeSummary({root:entries,ledger});
}

export const parseUnitList=text=>text.split('\n').map(line=>line.trim().split(/\s+/)[0]).filter(name=>PRODUCT_UNIT.test(name));

/** Product units that the manager lists, plus unit folders in the slice of the worker. */
export async function productUnits(sliceDir){
  const result=await systemctl(['list-units','--all','--plain','--no-legend','robot-quant-*'],{timeoutMs:15000});
  if(result.code!==0)throw Object.assign(new Error('list-units failed '+result.stderr.slice(0,200)),{code:'LIST_UNITS'});
  const names=new Set(parseUnitList(result.stdout));
  if(sliceDir){
    try{for(const name of fsSync.readdirSync(sliceDir))if(PRODUCT_UNIT.test(name))names.add(name);}
    catch(error){if(!missing(error))throw error;}
  }
  return [...names];
}

const number=value=>value===null||value===undefined?null:Number(value);

/** The job as the claim poll sees it, with the launch state read in the same statement. */
export async function claimRow(db,jobId){
  const row=(await db.query(`SELECT status,attempts,diagnostic,run_started_at,lease_token IS NOT NULL AS leased,
      (SELECT state FROM quant_io_launches WHERE job_id=j.job_id LIMIT 1) AS launch
    FROM quant_foundation_jobs j WHERE job_id=$1`,[jobId])).rows[0];
  if(!row)throw Object.assign(new Error('Job row is missing'),{code:'JOB_MISSING'});
  return {status:row.status,attempts:row.attempts,diagnostic:row.diagnostic,leased:row.leased===true,
    runStartedAt:number(row.run_started_at),launch:row.launch};
}

export async function jobState(db,jobId){
  const job=(await db.query(
    'SELECT status,attempts,diagnostic,result IS NOT NULL AS has_result FROM quant_foundation_jobs WHERE job_id=$1',
    [jobId])).rows[0];
  if(!job)throw Object.assign(new Error('Job row is missing'),{code:'JOB_MISSING'});
  const launches=(await db.query('SELECT state FROM quant_io_launches WHERE job_id=$1',[jobId])).rows.map(row=>row.state);
  const ledger=(await db.query('SELECT state FROM quant_io_ledgers WHERE job_id=$1',[jobId])).rows[0];
  const history=(await db.query('SELECT state FROM soak_launch_history WHERE job_id=$1',[jobId])).rows.map(row=>row.state);
  return {status:job.status,attempts:job.attempts,diagnostic:job.diagnostic,hasResult:job.has_result===true,launches,
    operations:(ledger?.state?.operations??[]).map(operation=>operation.status),
    released:history.includes('RELEASED')};
}

const known=(value,words)=>typeof value==='string'&&words.includes(value)?value:undefined;
const flag=value=>typeof value==='boolean'?value:undefined;
const count=value=>Number.isSafeInteger(value)&&value>=0?value:undefined;

/** A copy of the terminal log record that holds only known fields with known values. */
export function pickTerminal(record){
  const picked={proof:known(record.proof,WORDS.proof),reason:known(record.reason,WORDS.reason),
    runError:known(record.runError,WORDS.runError),terminalReason:known(record.terminalReason,WORDS.terminalReason),
    terminalStage:known(record.terminalStage,WORDS.stage),startAbort:known(record.startAbort,WORDS.startAbort),
    stop:null,childCode:known(record.childDiagnostic?.code,WORDS.childCode),
    exitStatus:record.childDiagnostic?.exitStatusKnown===true?count(record.childDiagnostic.exitStatus):undefined,
    exitSignal:known(record.childDiagnostic?.exitSignal,WORDS.signal),
    // `elapsedMs` of the line spans the whole run of the worker for this job, the terminal included.
    runMs:count(record.elapsedMs)};
  const stop=record.stop;
  if(stop&&typeof stop==='object')picked.stop={launcherClosed:flag(stop.launcherClosed),
    startRegistered:flag(stop.startRegistered),pendingStartsExcluded:flag(stop.pendingStartsExcluded),
    physicalStopped:flag(stop.physicalStopped),cleanup:known(stop.cleanup,WORDS.cleanup),
    cleanupCause:known(stop.cleanupCause,WORDS.cleanupCause),lockBreak:known(stop.lockBreak,WORDS.lockBreak),
    stopMs:count(stop.stopMs),cleanupMs:count(stop.cleanupMs)};
  return picked;
}

/** The terminal lines of one job in a piece of the worker log. */
export function parseTerminal(text,jobId){
  const found=[];
  for(const line of text.split('\n')){
    if(!line.startsWith('{'))continue;
    let record;
    try{record=JSON.parse(line);}catch{continue;}
    if(record?.jobId===jobId&&typeof record.proof==='string')found.push(record);
  }
  return {count:found.length,record:found.length?pickTerminal(found[0]):null};
}

export const logSize=async file=>{
  try{return (await fs.stat(file)).size;}catch(error){if(missing(error))return 0;throw error;}
};

/** The log from an offset, at most the last megabyte of it. */
export async function readFrom(file,offset){
  const size=await logSize(file),start=Math.max(offset,size-1024*1024);
  if(size<=start)return '';
  const handle=await fs.open(file,'r');
  try{
    const buffer=Buffer.alloc(size-start);
    const {bytesRead}=await handle.read(buffer,0,buffer.length,start);
    return buffer.subarray(0,bytesRead).toString('utf8');
  }finally{await handle.close();}
}

// The two lines the worker prints when it is up (quant-research-main.js of the tested release).
export function readyLines(text){
  return {lock:/^Quant research storage lock at startup: ([A-Z_]+)$/m.exec(text)?.[1]??null,
    started:/^Dedicated PostgreSQL Quant research worker started$/m.test(text)};
}

export const parsePids=text=>text.split('\n').map(Number).filter(pid=>pid>0);

const samplerIo={
  pids:dir=>parsePids(fsSync.readFileSync(path.join(dir,'cgroup.procs'),'utf8')),
  comm:pid=>fsSync.readFileSync(`/proc/${pid}/comm`,'utf8').trim(),
  folders:dir=>fsSync.readdirSync(dir),
};

/**
 * Looks every 10 ms at the processes of the worker unit and at the unit folders beside it. It records when the
 * systemd-run client appeared and went, and when the folder of its unit appeared and went.
 */
export function createSampler({workerDir,mainPid,io=samplerIo,clock=Date.now}){
  const sliceDir=path.posix.dirname(workerDir);
  const seen={spawnAt:null,clientGoneAt:null,clientSeenAt:null,registeredAt:null,unitGoneAt:null};
  const decided=new Set([mainPid]);
  let client=null,unit=null,timer=null;
  const attempt=action=>{try{return action();}catch{return null;}};
  const old=new Set((attempt(()=>io.folders(sliceDir))??[]).filter(name=>PRODUCT_UNIT.test(name)));
  const tick=()=>{
    const now=clock();
    const pids=attempt(()=>io.pids(workerDir))??[];
    if(client!==null){
      if(pids.includes(client))seen.clientSeenAt=now;else seen.clientGoneAt??=now;
    }else for(const pid of pids){
      // A new process still carries the name of its parent until it executes, so read it again until it is known.
      if(decided.has(pid))continue;
      const name=attempt(()=>io.comm(pid));
      if(name==='systemd-run'){client=pid;seen.spawnAt=now;seen.clientSeenAt=now;break;}
      if(name==='systemctl')decided.add(pid);
    }
    const folders=attempt(()=>io.folders(sliceDir))??[];
    if(unit===null){
      unit=folders.find(name=>PRODUCT_UNIT.test(name)&&!old.has(name))??null;
      if(unit)seen.registeredAt=now;
    }else if(!folders.includes(unit))seen.unitGoneAt??=now;
  };
  return {seen,tick,
    start(){tick();timer=setInterval(tick,10);},
    stop(){clearInterval(timer);timer=null;return seen;}};
}

/**
 * Starts harmless units with the properties of the calculation unit (io-runtime-launcher.js of the tested
 * release) and times spawn until `systemctl show` reports them active. Also times each `systemctl show`.
 */
export async function benchRegistration({count:total,devicePath,bytesPerSecond,workingDirectory,limitMs=150000}){
  const result={registered:[],show:[],failed:0};
  const end=Date.now()+limitMs;
  for(let index=1;index<=total&&Date.now()<end&&result.failed<5;index++){
    const unit=`linux-soak-reg-${index}.service`;
    const args=['--user','--quiet','--wait','--pipe','--collect','--unit='+unit,
      '--property=CPUAccounting=yes','--property=MemoryAccounting=yes','--property=CPUQuota=50%',
      '--property=MemoryMax='+512*1024*1024,'--property=TasksMax=16','--property=IOWeight=10',
      '--property=IOAccounting=yes',`--property=IOReadBandwidthMax=${devicePath} ${bytesPerSecond}`,
      `--property=IOWriteBandwidthMax=${devicePath} ${bytesPerSecond}`,
      '--property=Nice=10','--property=KillMode=control-group','--property=KillSignal=SIGKILL',
      '--property=MemorySwapMax=0','--property=TimeoutStopSec=3','--property=RuntimeMaxSec=70',
      '--property=LimitCORE=0','--property=LimitNOFILE=64','--setenv=OMP_NUM_THREADS=1',
      '--setenv=OPENBLAS_NUM_THREADS=1','--setenv=MKL_NUM_THREADS=1','--setenv=NUMEXPR_NUM_THREADS=1',
      '--working-directory='+workingDirectory,'/usr/bin/sleep','30'];
    const started=Date.now();
    const client=spawn('systemd-run',args,{stdio:['pipe','ignore','ignore']});
    client.stdin.on('error',()=>{});
    let over=false;
    const closed=new Promise(resolve=>{
      client.on('error',()=>{over=true;resolve();});
      client.on('close',()=>{over=true;resolve();});
    });
    let registered=false;
    while(!over&&Date.now()-started<5000){
      const asked=Date.now();
      const answer=await run('systemctl',['--user','show',unit,
        '--property=LoadState,ActiveState,MainPID,ControlGroup,InvocationID'],{timeoutMs:5000});
      result.show.push(Date.now()-asked);
      const state=parseShow(answer.stdout);
      if(state.LoadState==='loaded'&&state.ActiveState==='active'&&Number(state.MainPID)>0){
        result.registered.push(Date.now()-started);registered=true;break;
      }
      await sleep(25);
    }
    if(!registered)result.failed++;
    await systemctl(['stop',unit],{timeoutMs:15000});
    const killer=setTimeout(()=>client.kill('SIGKILL'),10000);
    let late;
    await Promise.race([closed,new Promise(resolve=>{late=setTimeout(resolve,15000);})]);
    clearTimeout(killer);clearTimeout(late);
  }
  return result;
}
