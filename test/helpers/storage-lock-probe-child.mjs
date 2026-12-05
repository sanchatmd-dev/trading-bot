// Helper for the systemd probe test (F2/F3 packet P5). Two uses:
//
//   1. import {loadProductModules}: loads the real StorageBudget and stopQuantUnit. The systemd-probe CI job runs no npm ci, so
//      decimal.js (reached through src/money.js) may be missing there. A resolve hook then maps only that one package to a
//      tiny stand-in. The storage code and the launcher stop path are the real product code; none of them calls decimal.js.
//      Set SLP_FORCE_DECIMAL_STUB=1 to use the stand-in even when the package resolves (local check of that path).
//   2. run as a script: a node child that takes the storage lock and holds it, or that reserves one record, or that adopts a
//      dead lock, optionally pausing forever around the first matching file system call so the parent can read the on-disk form.
//
// Environment of the script form:
//   SLP_ROOT      storage root (absolute)
//   SLP_SCENARIO  hold: take the lock, print LOCKED, wait forever
//                 reserve: reserve one record, release it, print DONE and exit
//                 adopt: adoptDeadLock({mode: SLP_ADOPT_MODE, default STARTUP}), print RESULT <label> and exit
//   SLP_FAKE_ID   optional "<startTicks>|<bootId>|<pidNs>" and SLP_FAKE_UID: fixed identity seams for a local check on a host without /proc (never set in CI)
//   SLP_PAUSE     optional "<op>|<regex>|<before|after>": print PAUSED <op> <when> and wait forever around the first call of the
//                 seam <op> whose string arguments (joined with ">") match <regex>.
import {register} from 'node:module';
import {constants} from 'node:fs';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const STAND_IN='export default class Decimal{static clone(){return Decimal;}}';
let loaded=null;
export function loadProductModules() {
  if(loaded)return loaded;
  const force=process.env.SLP_FORCE_DECIMAL_STUB==='1';
  const hooks=`const stub=${JSON.stringify('data:text/javascript,'+encodeURIComponent(STAND_IN))};
export async function resolve(specifier,context,nextResolve){
  if(specifier!=='decimal.js')return nextResolve(specifier,context);
  if(${force?'true':'false'})return {url:stub,shortCircuit:true};
  try{return await nextResolve(specifier,context);}catch(error){
    if(error&&(error.code==='ERR_MODULE_NOT_FOUND'||error.code==='ERR_PACKAGE_PATH_NOT_EXPORTED'))return {url:stub,shortCircuit:true};
    throw error;
  }
}`;
  register('data:text/javascript,'+encodeURIComponent(hooks),import.meta.url);
  loaded=(async()=>{
    const budget=await import('../../src/quant-research/storage-budget.js');
    const supervisor=await import('../../src/quant-research/process-supervisor.js');
    return {StorageBudget:budget.StorageBudget,STORAGE_LOCK_CRASH_NAME:budget.STORAGE_LOCK_CRASH_NAME,
      STORAGE_RECORD_TMP_NAME:budget.STORAGE_RECORD_TMP_NAME,STORAGE_ADOPT_NAME:budget.STORAGE_ADOPT_NAME,stopQuantUnit:supervisor.stopQuantUnit};
  })();
  return loaded;
}

async function main() {
  const {StorageBudget}=await loadProductModules();
  const say=line=>process.stdout.write(line+'\n');
  // A promise that never settles does not keep the event loop alive, so hold the process open until the parent kills it.
  const keepAlive=setInterval(()=>{},60_000);
  const {SLP_ROOT:root,SLP_SCENARIO:scenario='hold',SLP_PAUSE:pauseSpec='',SLP_ADOPT_MODE:adoptMode='STARTUP'}=process.env;
  if(!root||!['hold','reserve','adopt'].includes(scenario)){say('BAD_ENVIRONMENT');process.exit(2);}
  const [pauseOp,pausePattern,pauseWhen]=pauseSpec?pauseSpec.split('|'):[];
  const pausePart=pauseSpec?new RegExp(pausePattern):null;
  let armed=Boolean(pauseSpec);
  const wrap=(op,real)=>async(...args)=>{
    const key=args.filter(item=>typeof item==='string').join('>');
    const hit=armed&&op===pauseOp&&pausePart.test(key);
    if(hit&&pauseWhen==='before'){armed=false;say(`PAUSED ${op} before`);await new Promise(()=>{});}
    const result=await real(...args);
    if(hit&&pauseWhen==='after'){armed=false;say(`PAUSED ${op} after`);await new Promise(()=>{});}
    return result;
  };
  const seams={
    mkdir:wrap('mkdir',fsp.mkdir),open:wrap('open',fsp.open),rename:wrap('rename',fsp.rename),link:wrap('link',fsp.link),
    unlink:wrap('unlink',fsp.unlink),rm:wrap('rm',fsp.rm),rmdir:wrap('rmdir',fsp.rmdir),
    fsyncDir:wrap('fsyncDir',async directory=>{
      if(process.platform==='win32')return;
      const handle=await fsp.open(directory,constants.O_RDONLY);
      try {await handle.sync();} finally {await handle.close();}
    })
  };
  if(process.env.SLP_FAKE_ID) {
    const [ticks,bootId,pidNs]=process.env.SLP_FAKE_ID.split('|');
    seams.readSelfStat=async()=>`${process.pid} (node) S ${Array.from({length:18},()=>'0').join(' ')} ${ticks} 0`;
    seams.readBootId=async()=>bootId+'\n';
    seams.readPidNs=async()=>pidNs;
    if(process.env.SLP_FAKE_UID!==undefined) {
      const uid=Number(process.env.SLP_FAKE_UID);
      seams.getuid=()=>uid;
      // The lock directory looks like a POSIX 0700 directory of the fake uid on any host.
      seams.lstat=async filename=>{
        const stat=await fsp.lstat(filename);
        if(path.basename(filename)!=='.storage-lock')return stat;
        return Object.assign(Object.create(Object.getPrototypeOf(stat)),stat,{uid,mode:(stat.mode&~0o777)|0o700});
      };
    }
  }
  const budget=new StorageBudget({root,diskQuotaBytes:1024*1024,tempQuotaBytes:1024*1024,freeFloorBytes:0,seams});
  try {
    if(scenario==='hold') {
      await budget.locked(async()=>{say('LOCKED');await new Promise(()=>{});});
    } else if(scenario==='adopt') {
      const result=await budget.adoptDeadLock({mode:adoptMode});
      say('RESULT '+result.label);
      clearInterval(keepAlive);
      process.exit(0);
    } else {
      const reservation=await budget.reserve({diskBytes:100,tempBytes:100,pendingName:'.pending-c0de'});
      say('RESERVED');
      await reservation.release();
      say('DONE');
      clearInterval(keepAlive);
      process.exit(0);
    }
  } catch(error) {
    say('ERROR '+(error?.code??error?.message));
    process.exit(1);
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
