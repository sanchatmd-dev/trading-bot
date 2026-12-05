// Child process for the StorageBudget kill tests. The parent reads progress lines from stdout and kills this process by PID.
//
// Environment:
//   SB_ROOT      storage root (absolute)
//   SB_SCENARIO  hold: take the lock, print LOCKED, then wait forever
//                reserve: reserve one record, release it, print DONE and exit
//                adopt: adoptDeadLock({mode: SB_ADOPT_MODE, default STARTUP}), print RESULT <label> and exit
//   SB_ADOPT_MODE optional adoption mode for the adopt scenario
//   SB_PAUSE     optional "<op>|<regex>|<before|after>": wait forever around the first matching file system call.
//                <regex> is tested against the string arguments joined with ">".
//   SB_FAKE_ID   optional "<startTicks>|<bootId>|<pidNs>": fixed identity seams, for hosts without /proc.
//   SB_FAKE_UID  optional uid for the getuid seam (used with SB_FAKE_ID).
import {constants} from 'node:fs';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import {StorageBudget} from '../../src/quant-research/storage-budget.js';

const say=line=>process.stdout.write(line+'\n');
// A promise that never settles does not keep the event loop alive, so hold the process open until the parent kills it.
const keepAlive=setInterval(()=>{},60_000);
const {SB_ROOT:root,SB_SCENARIO:scenario='hold',SB_PAUSE:pauseSpec='',SB_FAKE_ID:fakeId='',SB_FAKE_UID:fakeUid,SB_ADOPT_MODE:adoptMode='STARTUP'}=process.env;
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
  mkdir:wrap('mkdir',fsp.mkdir),
  open:wrap('open',fsp.open),
  rename:wrap('rename',fsp.rename),
  link:wrap('link',fsp.link),
  unlink:wrap('unlink',fsp.unlink),
  rm:wrap('rm',fsp.rm),
  rmdir:wrap('rmdir',fsp.rmdir),
  fsyncDir:wrap('fsyncDir',async directory=>{
    if(process.platform==='win32')return;
    const handle=await fsp.open(directory,constants.O_RDONLY);
    try {await handle.sync();} finally {await handle.close();}
  })
};
if(fakeId) {
  const [ticks,bootId,pidNs]=fakeId.split('|');
  seams.readSelfStat=async()=>`${process.pid} (node) S ${Array.from({length:18},()=>'0').join(' ')} ${ticks} 0`;
  seams.readBootId=async()=>bootId+'\n';
  seams.readPidNs=async()=>pidNs;
  if(fakeUid!==undefined) {
    seams.getuid=()=>Number(fakeUid);
    // The lock directory looks like a POSIX 0700 directory of the fake uid on any host.
    seams.lstat=async filename=>{
      const stat=await fsp.lstat(filename);
      if(path.basename(filename)!=='.storage-lock')return stat;
      return Object.assign(Object.create(Object.getPrototypeOf(stat)),stat,{uid:Number(fakeUid),mode:(stat.mode&~0o777)|0o700});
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
