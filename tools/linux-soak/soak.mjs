// Entry point of the Linux soak.
//
//   node tools/linux-soak/soak.mjs <smoke|plain|control|sweep|csweep> --minutes <n> --release <dir> --dir <dir>
//     --sysctl-before <file> [--shard <n>]
//
// It writes <dir>/result.txt from the first second on and rewrites it after every set-up part and every cycle,
// so that a run that is cut off still says how far it got. Exit codes: 0 passed, 1 not passed, 2 not a runner.

import {randomBytes} from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {asDay,controlVerdict,CSWEEP_OFFSETS,csweepVerdict,delaysOf,findingOnly,isBad,kindVerdict,leakLabel,leftForms,
  liveCells,MARGIN_FLOOR_MS,MINIMUM,passed,percentile,smokeVerdict,SWEEP_OFFSETS,sweepCell,sweepVerdict}
  from './classify.mjs';
import {actAndStop,FAST_WAITS,fullCycle,shortCycle,startWorker,stopWorker,STRICT_WAITS} from './cycle.mjs';
import {assertRunner,bounded,coded,daemonReload,diskOf,environmentText,healthPage,isExt4,must,readTree,resetFailed,
  run,sleep,stopUnits,unitText,userControllers,userUnitDir,writePrivate} from './host.mjs';
import {caseGroup,recordTokens,render,SETS,tellingLines} from './lines.mjs';
import {benchRegistration,productUnits} from './observe.mjs';
import {cleanStore,createWorld,databaseUrlFor,IO_BYTES_PER_SECOND,loadRelease,rememberStore,workerEnvironment,
  writeSettings} from './world.mjs';

const WORKER='linux-soak-worker.service';
const HERE=path.dirname(fileURLToPath(import.meta.url));
const BENCH_UNITS=200,SHORTS_PER_FULL=10,CYCLE_ROOM_MS=120000,CYCLE_LIMIT_MS=480000;
const LEAKS_TO_STOP=5,BROKEN_IN_A_ROW=3,DATASET_LEFTOVERS=20;
const HEALTH_MINIMUM_MS={smoke:6000,control:6000,plain:1000,sweep:1000,csweep:1000};

export function parseArgs(argv){
  const [set,...rest]=argv,args={set,minutes:0};
  for(let index=0;index<rest.length;index+=2){
    const name=rest[index],value=rest[index+1];
    if(value===undefined)throw coded('USAGE','Missing value for '+name);
    if(name==='--minutes')args.minutes=Number(value);
    else if(name==='--release')args.release=value;
    else if(name==='--dir')args.dir=value;
    else if(name==='--sysctl-before')args.sysctlBefore=value;
    else if(name==='--shard'){
      if(!/^[1-9][0-9]?$/.test(value))throw coded('USAGE','The shard is a whole number from 1 to 99');
      args.shard=Number(value);
    }else throw coded('USAGE','Unknown argument '+name);
  }
  if(!Object.hasOwn(SETS,args.set)||!args.release||!args.dir||!args.sysctlBefore||!(args.minutes>=0))
    throw coded('USAGE',
      'Usage: soak.mjs <smoke|plain|control|sweep|csweep> --minutes n --release dir --dir dir --sysctl-before file '+
      '[--shard n]');
  // Only the sets with cells read the shard: it says at which cell the set starts.
  if(args.set==='sweep'||args.set==='csweep')args.shard??=1;
  return args;
}

// `live` counts the stops of a started unit whose job neither had ended nor was stopping by itself before the
// signal; it decides the verdict.
const blankCell=()=>({seen:0,n:0,spawned:0,live:0,over:0,early:0,leak:0,dsleft:0,ok:0,com:0,rel:0,offsets:[],
  stopMs:[]});

// What set csweep counts for LS_LEFT, over the same stops as LS_CRASH.
const blankLeft=()=>({n:0,todayOk:0,clean:0,rec:0,crash:0,tmpAlone:0,tmpPair:0,raw:0,side:0,sidePart:0,rawOnly:0,
  twoForms:0,maxRaw:0,maxSide:0,maxCrash:0,maxTmp:0,other:0});

// What set csweep counts for LS_CRASH. `records` are the records with a lock crash name.
const blankCrash=()=>({stops:0,new:0,old:0,records:0,adopted:0,ds0:0,ds1:0,ds2:0,withDs:0,settled:0,charged:0,
  runMs:[]});

export const blankState=set=>({set,env:{},setup:{},stage:{word:'guard',cycle:0},fault:null,j1:null,j2:null,tries:0,
  restart:null,stores:{},smoke:{},counts:{full:0,short:0,term:0,cancel:0,restart:0,broken:0,dev:0,late:0,worlds:0,
    miss:0,at_none:0,at_intent:0,at_spawned:0,at_released:0},leaks:{},cases:{},proof:{proofs:{},stages:{}},
  rate:{term:{leaks:0,n:0},cancel:{leaks:0,n:0},early:0,nospawn:0},offsets:{term:[],cancel:[]},
  reg:{bench:[],show:[],cycles:[],margins:[]},stopMs:[],first:null,asday:0,cycles:0,verdict:null,ca:null,cb:null,
  control:null,cells:SWEEP_OFFSETS.map(blankCell),crash:blankCrash(),left:blankLeft(),sweep:null});

// The job reached its moment: the signal or the cancel was sent, or it had ended and so got no cancel.
const reached=record=>record.offsetMs!==null||(record.kind==='cancel'&&record.over===true);

/** Adds one record of set csweep to the counters of LS_CRASH. */
function tallyCrash(crash,record){
  const fresh=record.crashNew??0,old=record.crashOld??0;
  crash.new+=fresh;crash.old+=old;
  if(fresh+old)crash.records++;
  // The rest is about cancels of a started unit whose job was not over.
  if(!reached(record)||record.over||!record.spawned)return;
  crash.stops++;
  if(record.terminal?.stop?.lockBreak==='ADOPTED')crash.adopted++;
  crash['ds'+Math.min(record.newRecords,2)]++;
  if(record.newRecords>0&&fresh+old)crash.withDs++;
  if(record.terminal?.proof==='MEASURED_FINAL_SETTLED')crash.settled++;
  if(record.terminal?.proof==='UNKNOWN_FINAL_CHARGED')crash.charged++;
  if(Number.isFinite(record.runMs))crash.runMs.push(record.runMs);
}

/** Adds one stop of set csweep to the counters of LS_LEFT and of its cell. */
function tallyLeft(left,cell,record){
  const forms=leftForms(record),{newRecords=0,rawNew=0,sideNew=0,sidePart=0,tmpAlone=0,tmpPair=0}=record;
  left.n++;
  for(const [name,seen] of Object.entries({todayOk:forms.todayOk,clean:forms.clean,rec:newRecords>0,
    crash:forms.crash>0,tmpAlone:tmpAlone>0,tmpPair:tmpPair>0,raw:rawNew>0,side:sideNew>0,sidePart:sidePart>0,
    rawOnly:rawNew>0&&!sideNew,twoForms:forms.twoForms,other:forms.other}))if(seen)left[name]++;
  for(const [name,value] of Object.entries({maxRaw:rawNew,maxSide:sideNew,maxCrash:forms.crash,maxTmp:forms.tmp}))
    left[name]=Math.max(left[name],value);
  if(forms.todayOk)cell.ok++;
  if(forms.committed)cell.com++;
}

/** Adds one record of a set with cells to the cell of its delay. */
function tallyCell(state,record){
  const cell=state.cells[delaysOf(state.set).indexOf(record.delayMs)];
  if(!cell)return;
  if(state.set==='csweep')tallyCrash(state.crash,record);
  cell.seen++;
  if(record.leakItems.length)cell.leak++;
  if(record.newRecords>0)cell.dsleft++;
  // The rest is about stops that reached their moment.
  if(!reached(record))return;
  cell.n++;
  if(record.offsetMs!==null)cell.offsets.push(record.offsetMs);
  if(record.over)cell.over++;
  if(record.early)cell.early++;
  if(record.launchAtSignal==='RELEASED')cell.rel++;
  if(!record.spawned)return;
  cell.spawned++;
  if(state.set==='csweep'&&!record.over)tallyLeft(state.left,cell,record);
  if(!record.over&&!record.early)cell.live++;
  if(Number.isFinite(record.terminal?.stop?.stopMs))cell.stopMs.push(record.terminal.stop.stopMs);
}

/** In set csweep a stop that left only crash names or .json.tmp records behind is what the set measures. */
export const isFinding=(set,record)=>set==='csweep'&&findingOnly(record.leakItems);
/** A record that counts toward the end of a set after LEAKS_TO_STOP leaking cycles. */
export const countsToStop=(set,record)=>record.leakItems.length>0&&!isFinding(set,record);
/** A record that LS_FAULT tells about: a finding only when something else was wrong with it too. */
export const reportable=(set,record)=>isBad(record)&&
  !(isFinding(set,record)&&!record.deviation&&!record.broken);
/** A real leak, a deviation or a broken cycle asks for a new world; a finding of set csweep does not. */
export const needsNewWorld=(set,records)=>
  records.some(record=>!!record.deviation||!!record.broken||countsToStop(set,record));

const add=(object,name)=>{object[name]=(object[name]??0)+1;};
const AT_SIGNAL={INTENT_RECORDED:'at_intent',STARTING:'at_intent',SPAWNED:'at_spawned',RELEASED:'at_released'};

/** Adds one cycle to the counters of set plain. */
export function tally(state,cycle){
  const {j1,j2,restart}=cycle,records=[j1,j2].filter(Boolean),all=[...records,restart].filter(Boolean);
  // What the restart left behind is counted with the job that was stopped by SIGTERM.
  if(restart?.leakItems.length&&j2){
    j2.leakItems=[...new Set([...j2.leakItems,...restart.leakItems])];
    j2.label||=leakLabel(j2.leakItems,{terminal:j2.terminal,unitResult:j2.unitResult,signalAt:null,spawnAt:null});
  }
  add(state.counts,cycle.type);
  if(restart)state.counts.restart++;
  if(all.some(item=>item.broken))state.counts.broken++;
  if(all.some(item=>item.deviation))state.counts.dev++;
  for(const record of records){
    // A cycle that failed before the signal counts only when its job left something behind.
    if(record.broken&&!record.leakItems.length)continue;
    const {kind}=record,acted=reached(record);
    if(record.late)state.counts.late++;
    if(record.miss)state.counts.miss++;
    if(acted){
      state.counts[kind]++;
      if(!record.late&&record.offsetMs!==null)state.offsets[kind].push(record.offsetMs);
      if(kind==='term')add(state.counts,AT_SIGNAL[record.launchAtSignal]??'at_none');
    }
    if(record.leakItems.length){
      // A finding is no leak of the rate or of the verdict.
      const finding=isFinding(state.set,record);
      if(!finding)state.rate[kind].leaks++;
      for(const item of record.leakItems)add(state.leaks,item.startsWith('store_')?'store':item);
      add(state.cases,caseGroup(record.label));
      state.leaks.firstRecordFrom??=record.recordFrom??undefined;
      // LS_FIRST shows the first leak; a finding gives way to a later real one.
      if(!state.first||(state.first.finding&&!finding))state.first={cycle:state.stage.cycle,record,finding};
    }
    if(acted&&record.spawned)state.rate[kind].n++;
    if(acted&&kind==='term'){
      if(record.early)state.rate.early++;
      if(!record.spawned)state.rate.nospawn++;
    }
    if(record.noRun)add(state.proof.proofs,'NO_RUN');
    else if(record.terminal?.proof)add(state.proof.proofs,record.terminal.proof);
    if(record.terminal?.terminalStage)add(state.proof.stages,record.terminal.terminalStage);
    if(Number.isFinite(record.terminal?.stop?.stopMs)&&record.spawned)state.stopMs.push(record.terminal.stop.stopMs);
    if(record.regMs!==null)state.reg.cycles.push(record.regMs);
    if(record.marginMs!==null)state.reg.margins.push(record.marginMs);
    if(record.unit!=='clean')add(state.leaks,'uncleanunit');
    if(record.newRecords>0)add(state.leaks,'dsleft');
    if(record.released&&record.newRecords>2)add(state.leaks,'dsover');
    tallyCell(state,record);
  }
  state.cycles++;
  if(asDay({j2,cycleBad:all.some(isBad)}))state.asday++;
}

/** Writes the verdict of the set into the state. `done` is false while the run has not reached its end. */
export function conclude(set,state,{done,failedPart=null}){
  if(set==='smoke'){
    state.smoke=failedPart?{verdict:'BROKEN',step:failedPart}:
      smokeVerdict({done,j1:state.j1,j2:state.j2,restart:state.restart});
    return passed(state.smoke.verdict);
  }
  if(set==='control'){
    const verdict=failedPart?'CONTROL_BLIND':done?controlVerdict({a:state.ca,b:state.cb}):'NOT_DONE';
    state.control={verdict,a:state.ca?.label,b:state.cb?.label};
    return verdict==='CONTROL_OK';
  }
  if(set==='sweep'||set==='csweep'){
    const rate=state.rate[set==='sweep'?'term':'cancel'];
    const verdict=(set==='sweep'?sweepVerdict:csweepVerdict)({done,leaks:rate.leaks,deviations:state.counts.dev,
      broken:state.counts.broken+(failedPart?1:0),cells:state.cells});
    state.sweep={verdict,n:rate.n,cells:liveCells(state.cells),
      over:state.cells.reduce((sum,cell)=>sum+cell.over,0),early:state.rate.early,crash:state.crash.records,
      asday:state.asday,cycles:state.cycles};
    return verdict===(set==='sweep'?'PASS':'MEASURED');
  }
  // No margin at all counts as a low one: nothing shows that a start kept clear of the end of the window.
  const lowMargin=!state.reg.margins.length||Math.min(...state.reg.margins)<MARGIN_FLOOR_MS;
  // A set-up part or a cycle that failed outright is BROKEN, but a leak that was already counted stays a leak.
  const of=(kind,early)=>({n:state.rate[kind].n,verdict:kindVerdict({done,leaks:state.rate[kind].leaks,
    n:state.rate[kind].n,min:MINIMUM[kind],broken:state.counts.broken+(failedPart?1:0),
    deviations:state.counts.dev,lowMargin,early})});
  state.verdict={term:of('term',state.rate.early),cancel:of('cancel',0),asday:state.asday,cycles:state.cycles,
    early:state.rate.early,nospawn:state.rate.nospawn};
  return passed(state.verdict.term.verdict)&&passed(state.verdict.cancel.verdict);
}

function tailSync(file){
  try{
    const size=fsSync.statSync(file).size,length=Math.min(size,8192),buffer=Buffer.alloc(length);
    const handle=fsSync.openSync(file,'r');
    try{fsSync.readSync(handle,buffer,0,length,size-length);}finally{fsSync.closeSync(handle);}
    return tellingLines(buffer.toString('utf8'));
  }catch{return [];}
}

export async function main(argv,{env=process.env,platform=process.platform}={}){
  const args=parseArgs(argv),{set}=args,state=blankState(set);
  // The real path of the work folder: the product refuses a storage root below a link.
  fsSync.mkdirSync(path.resolve(args.dir),{recursive:true,mode:0o700});
  const dir=fsSync.realpathSync(path.resolve(args.dir));
  const logFile=path.join(dir,'log','worker.log'),result=path.join(dir,'result.txt');
  const envFile=path.join(dir,'worker.env');
  let current='guard',failedPart=null,release=null,disk=null,health=null,worlds=0;

  const write=()=>{
    fsSync.writeFileSync(result+'.tmp',render(set,state).join('\n')+'\n');
    fsSync.renameSync(result+'.tmp',result);
  };
  // The first caught error stays. It replaces a note that report() made about a cycle without any error.
  const fault=(error,step)=>{
    if(!state.fault||state.fault.soft)
      state.fault={step:step??current,name:error?.name,code:error?.code,message:error?.message,log:tailSync(logFile)};
    console.error(step??current,error);
  };
  conclude(set,state,{done:false});
  write();

  const abort=(error)=>{
    fault(error,current);
    conclude(set,state,{done:false,failedPart});
    write();
    process.exit(1);
  };
  for(const signal of ['SIGTERM','SIGINT'])process.once(signal,()=>abort(coded(signal,'Stopped by '+signal)));
  process.on('uncaughtException',abort);
  process.on('unhandledRejection',abort);

  const part=async(name,action,limitMs=120000)=>{
    current=name;state.stage={word:name,cycle:state.stage.cycle};write();
    try{
      const value=await bounded(action(),limitMs,name);
      if(state.setup[name]!=='fail')state.setup[name]='ok';
      write();
      return value;
    }catch(error){
      state.setup[name]='fail';failedPart??=name;fault(error,name);write();
      throw error;
    }
  };

  const fast=set==='plain'||set==='sweep'||set==='csweep';
  const ctx={world:null,unit:WORKER,logFile,waits:fast?FAST_WAITS:STRICT_WAITS,fault,showMs:()=>
    state.reg.show.length?percentile(state.reg.show,95):null,
    step:word=>{current=word;state.stage={word,cycle:state.stage.cycle};}};

  const buildWorld=async()=>{
    const number=++worlds,base=path.join(dir,'world-'+number);
    const conf=path.join(base,'conf'),storeRoot=path.join(base,'store');
    const databaseName=`soak_${number}_${randomBytes(6).toString('hex')}`;
    state.counts.worlds=number;
    const files=await part('files',async()=>{
      for(const folder of [conf,storeRoot])await fs.mkdir(folder,{recursive:true,mode:0o700});
      const written=await writeSettings({conf,...disk,releaseRoot:release.root,
        healthMinimumMs:HEALTH_MINIMUM_MS[set],workerUnit:WORKER});
      let searchPath='/usr/bin:/bin';
      if(set==='control'){
        // Positive controls: a stand-in in front of systemd-run that is late (first world) or fails (second).
        const shim=path.join(dir,'shim',number===1?'a':'b');
        await fs.mkdir(shim,{recursive:true,mode:0o700});
        await fs.writeFile(path.join(shim,'systemd-run'),number===1?
          '#!/bin/sh\nsleep 5 </dev/null >/dev/null 2>&1\nexec /usr/bin/systemd-run "$@"\n':
          '#!/bin/sh\nexit 1\n',{mode:0o700});
        searchPath=shim+':'+searchPath;
      }
      await writePrivate(envFile,environmentText(workerEnvironment({files:written,
        databaseUrl:databaseUrlFor(env.TEST_DATABASE_URL,databaseName),storeRoot,healthUrl:health.url,searchPath,
        releaseRoot:release.root,sourceHash:release.sourceHash,workerUnit:WORKER,
        runtimeDir:env.XDG_RUNTIME_DIR??'',busAddress:env.DBUS_SESSION_BUS_ADDRESS??''})));
      return written;
    });
    const world=await createWorld({release,adminUrl:env.TEST_DATABASE_URL,databaseName,storeRoot,
      capacityFile:files.capacity,part});
    // Set csweep starts every job from the store as it is now: with the raw data set, before the first job.
    return Object.assign(world,{base,kept:set==='csweep'?await rememberStore(storeRoot):null});
  };

  const dropWorld=async()=>{
    const world=ctx.world;ctx.world=null;
    if(!world)return;
    await bounded(world.close(),60000,'WORLD_CLOSE_TIMEOUT');
    await fs.rm(world.base,{recursive:true,force:true});
  };
  const stopAll=async()=>{
    const units=await productUnits().catch(()=>[]);
    await stopUnits([WORKER,...units]);
    await resetFailed();
    return units.length;
  };
  /** After a leak, a broken or a deviating cycle: stop what still runs. */
  const cleanUp=async records=>{
    ctx.step('cleanup');
    const leaked=records.filter(record=>record?.leakItems.length);
    if(leaked.length){
      await sleep(6000);
      const later=(await productUnits()).length;
      for(const record of leaked)record.unitsLater=later;
    }
    await stopAll();
  };
  const newWorld=async()=>{ctx.step('newworld');await dropWorld();ctx.world=await buildWorld();};
  /** Set csweep, with the worker stopped: the store of the set-up again. False asks for a new world. */
  const restore=async()=>{
    ctx.step('cleanup');
    let left;
    try{left=await cleanStore(ctx.world.kept);}
    catch(error){left=[error.code??error.name];console.error(error);}
    // A note for LS_FAULT only: the world is replaced. A leak or a deviation later takes its place.
    if(left.length)state.fault??={soft:true,minor:true,step:'cleanup',name:'Store',code:'NOT_RESTORED',
      message:left.join(','),log:[]};
    return !left.length;
  };
  const cycleOf=promise=>bounded(promise,CYCLE_LIMIT_MS,'CYCLE_TIMEOUT');
  const report=(records)=>{
    const bad=records.find(record=>record&&reportable(set,record));
    // The leaks of set control are wanted, and its errors reach fault() themselves.
    if(set!=='control'&&bad&&(!state.fault||state.fault.minor)){
      const word=bad.deviation??bad.broken??bad.label;
      // A set with cells has no line for one stop, so a deviation word alone would not say what was seen.
      // The last three tokens of a record (reason, clean, cause) go first, because a long message loses its end.
      const cells=set==='sweep'||set==='csweep';
      const tokens=cells?recordTokens(bad):[];
      // pickTerminal has already held the lock word against its list.
      const lock=set==='csweep'?[`lockbreak_${bad.terminal?.stop?.lockBreak??'none'}`,`new_${bad.crashNew}`,
        `old_${bad.crashOld}`]:[];
      const message=cells?[`delay_${bad.delayMs}`,`over_${bad.over?'yes':'no'}`,`lines_${bad.terminalCount}`,
        ...lock,...tokens.slice(-3),...tokens.slice(0,-3)].join(','):'';
      state.fault={soft:true,step:current,name:bad.broken?'Broken':bad.deviation?'Deviation':'Leak',code:word,message,
        log:tailSync(logFile)};
    }
  };

  const setUp=async()=>{
    release=await part('release',()=>loadRelease(args.release));
    await part('sysctl',async()=>{
      const [expire,writeback]=(await fs.readFile(args.sysctlBefore,'utf8')).trim().split(/\s+/).map(Number);
      Object.assign(state.env,{expire,writeback});
      for(const [name,wanted] of [['dirty_expire_centisecs',3000],['dirty_writeback_centisecs',500]]){
        const value=Number(await fs.readFile('/proc/sys/vm/'+name,'utf8'));
        if(value!==wanted)throw coded('SYSCTL_UNEXPECTED',`${name} is ${value}`);
      }
    });
    await part('delegate',async()=>{
      const controllers=userControllers();
      state.env.io=controllers.includes('io');
      // Without a controller the worker says so itself at its start, so go on.
      if(!['cpu','io','memory','pids'].every(name=>controllers.includes(name)))state.setup.delegate='fail';
    });
    disk=await part('device',async()=>diskOf(dir));
    await part('dirs',async()=>{
      for(const name of ['log','shim'])await fs.mkdir(path.join(dir,name),{recursive:true,mode:0o700});
      state.env.ext4=await isExt4(dir);
      if(!state.env.ext4)throw coded('NOT_EXT4','The work folder is not on ext4');
    });
    health=await part('health',()=>healthPage({ok:true,mode:'PAPER_ONLY'}));
    ctx.world=await buildWorld();
    await part('unit',async()=>{
      await fs.mkdir(userUnitDir(),{recursive:true});
      await fs.writeFile(path.join(userUnitDir(),WORKER),unitText({workingDirectory:release.root,
        environmentFile:envFile,execStart:[process.execPath,'--import',path.join(HERE,'worker-preload.mjs'),
          path.join(release.root,'src','postgres','quant-research-main.js')],
        devicePath:disk.devicePath,bytesPerSecond:IO_BYTES_PER_SECOND,logFile}));
      await daemonReload();
    });
    await part('warm',async()=>{
      // The calculation unit may read only slowly; a warm page cache keeps its start time about its own.
      await fs.readFile(process.execPath);
      await readTree(path.join(release.root,'src'));
      await readTree(path.join(release.root,'node_modules'));
    });
    await part('probe',async()=>{
      const worker=await startWorker(ctx);
      const end=await stopWorker(ctx,worker.mainPid);
      if(end.word!=='clean')throw coded('PROBE_STOP',`The worker ended ${end.word} ${end.result}`);
    });
  };

  const smoke=async()=>{
    state.stage.cycle=1;
    const cycle=await cycleOf(fullCycle(ctx,{repeatLimit:3}));
    Object.assign(state,{j1:cycle.j1,j2:cycle.j2,tries:cycle.tries,restart:cycle.restart,stores:cycle.stores});
    report([cycle.j1,cycle.j2,cycle.restart]);
    write();
    if([cycle.j1,cycle.j2,cycle.restart].some(record=>record&&isBad(record)))await cleanUp([cycle.j1,cycle.j2]);
  };

  const control=async()=>{
    state.stage.cycle=1;
    let tries=0;
    do{
      state.ca=await cycleOf(actAndStop(ctx,'term'));
      // A SIGTERM before the start of the calculation unit proves nothing about the control.
    }while(++tries<4&&!state.ca.broken&&!state.ca.spawned&&!state.ca.leakItems.length);
    report([state.ca]);
    write();
    await cleanUp([state.ca]);
    if(state.ca.fatal)return;
    await newWorld();
    state.stage.cycle=2;
    state.cb=await cycleOf(actAndStop(ctx,'term',{act:'none'}));
    report([state.cb]);
    write();
    await cleanUp([state.cb]);
  };

  /** Cycles until the time is over or the world can tell no more. `cycleAt(index)` starts one cycle. */
  const rounds=async cycleAt=>{
    const end=Date.now()+args.minutes*60000;
    let brokenInRow=0,leaks=0;
    for(let index=0;end-Date.now()>=CYCLE_ROOM_MS;index++){
      state.stage.cycle=index+1;
      const cycle=await cycleOf(cycleAt(index));
      tally(state,cycle);
      const records=[cycle.j1,cycle.j2,cycle.restart].filter(Boolean);
      report(records);
      conclude(set,state,{done:false});
      write();
      brokenInRow=records.some(record=>record.broken)?brokenInRow+1:0;
      if(records.some(record=>countsToStop(set,record)))leaks++;
      if(records.some(record=>record.fatal)||brokenInRow>=BROKEN_IN_A_ROW||leaks>=LEAKS_TO_STOP)break;
      const full=records.some(record=>record.datasetTotal>=DATASET_LEFTOVERS);
      const renew=needsNewWorld(set,records);
      if(records.some(isBad))await cleanUp([cycle.j1,cycle.j2]);
      if(renew||full||(set==='csweep'&&!await restore()))await newWorld();
    }
  };

  const plain=async()=>{
    ctx.step('bench');write();
    try{
      const bench=await bounded(benchRegistration({count:BENCH_UNITS,devicePath:disk.devicePath,
        bytesPerSecond:IO_BYTES_PER_SECOND,workingDirectory:release.root}),240000,'BENCH_TIMEOUT');
      Object.assign(state.reg,{bench:bench.registered,show:bench.show});
    }catch(error){fault(error,'bench');}
    write();
    await rounds(index=>index%(SHORTS_PER_FULL+1)===0?fullCycle(ctx):shortCycle(ctx));
  };

  // One cycle is one stop at the moment of its cell: no second job and no restart.
  const atMoments=(offsets,kind)=>rounds(index=>
    shortCycle(ctx,{delayMs:offsets[sweepCell(index,args.shard,offsets)]},kind));
  const sweep=()=>atMoments(SWEEP_OFFSETS,'term');
  const csweep=()=>atMoments(CSWEEP_OFFSETS,'cancel');

  try{
    await part('guard',async()=>{
      assertRunner({platform,env});
      const version=must(await run('systemctl',['--version']),'systemctl --version').stdout;
      Object.assign(state.env,{systemd:Number(/systemd (\d+)/.exec(version)?.[1]),
        kernel:parseInt(os.release(),10),node:parseInt(process.versions.node,10),
        cpus:os.availableParallelism(),memoryGb:os.totalmem()/1073741824});
      if(!env.TEST_DATABASE_URL)throw coded('NO_DATABASE_URL','TEST_DATABASE_URL is required');
    });
  }catch(error){
    conclude(set,state,{done:false,failedPart});write();
    return error.code==='NOT_A_RUNNER'?2:1;
  }

  let ok=false;
  try{
    await setUp();
    await {smoke,control,plain,sweep,csweep}[set]();
    ctx.step('end');
    ok=conclude(set,state,{done:true});
  }catch(error){
    fault(error,current);
    conclude(set,state,{done:false,failedPart:failedPart??current});
  }
  write();
  if(ctx.world||release){
    await stopAll().catch(error=>console.error(error));
    await dropWorld().catch(error=>console.error(error));
  }
  await health?.close();
  return ok?0:1;
}

/** True when node was started with this file. A path that cannot be resolved is another program, no error. */
export function startedAsCommand(invoked=process.argv[1]){
  try{return !!invoked&&import.meta.url===pathToFileURL(fsSync.realpathSync(invoked)).href;}catch{return false;}
}

if(startedAsCommand())
  main(process.argv.slice(2)).then(code=>process.exit(code),error=>{console.error(error);process.exit(1);});
