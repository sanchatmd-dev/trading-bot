// Entry point of the Linux soak.
//
//   node tools/linux-soak/soak.mjs <smoke|plain|control|sweep> --minutes <n> --release <dir> --dir <dir>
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
import {asDay,controlVerdict,isBad,kindVerdict,leakLabel,liveCells,MARGIN_FLOOR_MS,MINIMUM,passed,percentile,
  smokeVerdict,SWEEP_OFFSETS,sweepCell,sweepVerdict} from './classify.mjs';
import {actAndStop,FAST_WAITS,fullCycle,shortCycle,startWorker,stopWorker,STRICT_WAITS} from './cycle.mjs';
import {assertRunner,bounded,coded,daemonReload,diskOf,environmentText,healthPage,isExt4,must,readTree,resetFailed,
  run,sleep,stopUnits,unitText,userControllers,userUnitDir,writePrivate} from './host.mjs';
import {caseGroup,recordTokens,render,SETS,tellingLines} from './lines.mjs';
import {benchRegistration,productUnits} from './observe.mjs';
import {createWorld,databaseUrlFor,IO_BYTES_PER_SECOND,loadRelease,workerEnvironment,writeSettings}
  from './world.mjs';

const WORKER='linux-soak-worker.service';
const HERE=path.dirname(fileURLToPath(import.meta.url));
const BENCH_UNITS=200,SHORTS_PER_FULL=10,CYCLE_ROOM_MS=120000,CYCLE_LIMIT_MS=480000;
const LEAKS_TO_STOP=5,BROKEN_IN_A_ROW=3,DATASET_LEFTOVERS=20;
const HEALTH_MINIMUM_MS={smoke:6000,control:6000,plain:1000,sweep:1000};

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
      'Usage: soak.mjs <smoke|plain|control|sweep> --minutes n --release dir --dir dir --sysctl-before file [--shard n]');
  // Only set sweep reads the shard: it says at which cell the set starts.
  if(args.set==='sweep')args.shard??=1;
  return args;
}

// `live` counts the stops of a started unit whose job neither had ended nor was stopping by itself before the
// signal; it decides the verdict.
const blankCell=()=>({seen:0,n:0,spawned:0,live:0,over:0,early:0,leak:0,dsleft:0,rel:0,offsets:[],stopMs:[]});

export const blankState=()=>({env:{},setup:{},stage:{word:'guard',cycle:0},fault:null,j1:null,j2:null,tries:0,
  restart:null,stores:{},smoke:{},counts:{full:0,short:0,term:0,cancel:0,restart:0,broken:0,dev:0,late:0,worlds:0,
    miss:0,at_none:0,at_intent:0,at_spawned:0,at_released:0},leaks:{},cases:{},proof:{proofs:{},stages:{}},
  rate:{term:{leaks:0,n:0},cancel:{leaks:0,n:0},early:0,nospawn:0},offsets:{term:[],cancel:[]},
  reg:{bench:[],show:[],cycles:[],margins:[]},stopMs:[],first:null,asday:0,cycles:0,verdict:null,ca:null,cb:null,
  control:null,cells:SWEEP_OFFSETS.map(blankCell),sweep:null});

/** Adds one record of set sweep to the cell of its delay. */
function tallyCell(state,record){
  const cell=state.cells[SWEEP_OFFSETS.indexOf(record.delayMs)];
  if(!cell)return;
  cell.seen++;
  if(record.leakItems.length)cell.leak++;
  if(record.newRecords>0)cell.dsleft++;
  // The rest is about stops with a signal.
  if(record.offsetMs===null)return;
  cell.n++;
  cell.offsets.push(record.offsetMs);
  if(record.over)cell.over++;
  if(record.early)cell.early++;
  if(record.launchAtSignal==='RELEASED')cell.rel++;
  if(!record.spawned)return;
  cell.spawned++;
  if(!record.over&&!record.early)cell.live++;
  if(Number.isFinite(record.terminal?.stop?.stopMs))cell.stopMs.push(record.terminal.stop.stopMs);
}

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
    const {kind}=record,acted=record.offsetMs!==null;
    if(record.late)state.counts.late++;
    if(record.miss)state.counts.miss++;
    if(acted){
      state.counts[kind]++;
      if(!record.late)state.offsets[kind].push(record.offsetMs);
      if(kind==='term')add(state.counts,AT_SIGNAL[record.launchAtSignal]??'at_none');
    }
    if(record.leakItems.length){
      state.rate[kind].leaks++;
      for(const item of record.leakItems)add(state.leaks,item.startsWith('store_')?'store':item);
      add(state.cases,caseGroup(record.label));
      state.leaks.firstRecordFrom??=record.recordFrom??undefined;
      state.first??={cycle:state.stage.cycle,record};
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
  if(set==='sweep'){
    const verdict=sweepVerdict({done,leaks:state.rate.term.leaks,deviations:state.counts.dev,
      broken:state.counts.broken+(failedPart?1:0),cells:state.cells});
    state.sweep={verdict,n:state.rate.term.n,cells:liveCells(state.cells),
      over:state.cells.reduce((sum,cell)=>sum+cell.over,0),early:state.rate.early,asday:state.asday,
      cycles:state.cycles};
    return verdict==='PASS';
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
  const args=parseArgs(argv),{set}=args,state=blankState();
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

  const fast=set==='plain'||set==='sweep';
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
    return Object.assign(world,{base});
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
  const cycleOf=promise=>bounded(promise,CYCLE_LIMIT_MS,'CYCLE_TIMEOUT');
  const report=(records)=>{
    const bad=records.find(record=>record&&isBad(record));
    // The leaks of set control are wanted, and its errors reach fault() themselves.
    if(set!=='control'&&bad&&!state.fault){
      const word=bad.deviation??bad.broken??bad.label;
      // Set sweep has no line for one stop, so a deviation word alone would not say what was seen.
      // The last three tokens of a record (reason, clean, cause) go first, because a long message loses its end.
      const tokens=set==='sweep'?recordTokens(bad):[];
      const message=set==='sweep'?[`delay_${bad.delayMs}`,`over_${bad.over?'yes':'no'}`,`lines_${bad.terminalCount}`,
        ...tokens.slice(-3),...tokens.slice(0,-3)].join(','):'';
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
      if(records.some(record=>record.leakItems.length))leaks++;
      if(records.some(record=>record.fatal)||brokenInRow>=BROKEN_IN_A_ROW||leaks>=LEAKS_TO_STOP)break;
      const full=records.some(record=>record.datasetTotal>=DATASET_LEFTOVERS);
      if(records.some(isBad)){await cleanUp([cycle.j1,cycle.j2]);await newWorld();}
      else if(full)await newWorld();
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

  const sweep=()=>rounds(index=>shortCycle(ctx,{delayMs:SWEEP_OFFSETS[sweepCell(index,args.shard)]}));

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
    await {smoke,control,plain,sweep}[set]();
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

if(process.argv[1]&&import.meta.url===pathToFileURL(fsSync.realpathSync(process.argv[1])).href)
  main(process.argv.slice(2)).then(code=>process.exit(code),error=>{console.error(error);process.exit(1);});
