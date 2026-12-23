// The service cycle: enqueue a job, start the worker unit, stop it while the job runs (by cancel or by
// SIGTERM), and look at what stays behind. Every wait has a limit and a step word.
//
// `ctx` is {world, unit, logFile, waits, step(word), fault(error,step), showMs()}. `world` is read at the
// moment of use, because the driver replaces it after a leak.

import {bounded,coded,killMain,killUnit,processAlive,resetFailed,sleep,startUnit,stopUnits,unitShow,until}
  from './host.mjs';
import {cancelProblem,isBad,isEarlyStop,isNoRun,leakItems,leakLabel,leftSince,lookWord,margin,newDatasetItems,
  overAfterCancel,resultProblem,stopProblem} from './classify.mjs';
import {claimRow,createSampler,jobState,logSize,parseTerminal,productUnits,readFrom,readyLines,storeState}
  from './observe.mjs';

export const STRICT_WAITS=Object.freeze({ready:3000,settle:4000,watch:8000,idle:3000});
export const FAST_WAITS=Object.freeze({ready:0,settle:1000,watch:5000,idle:0});

const DOWN=['inactive','failed'];

/** Starts the worker unit and waits for its two ready lines. */
export async function startWorker(ctx){
  await resetFailed();
  const offset=await logSize(ctx.logFile);
  await startUnit(ctx.unit);
  const ready=await until(async()=>{
    const lines=readyLines(await readFrom(ctx.logFile,offset));
    if(lines.lock&&lines.started)return lines;
    const show=await unitShow(ctx.unit);
    if(DOWN.includes(show.ActiveState))
      throw coded('WORKER_ENDED',`Worker ended before ready: ${show.Result} ${show.ExecMainStatus}`);
    return null;
  },20000,50);
  if(!ready)throw coded('READY_TIMEOUT','The worker did not print its ready lines');
  const show=await unitShow(ctx.unit);
  return {offset,mainPid:Number(show.MainPID),workerDir:'/sys/fs/cgroup'+show.ControlGroup,
    sliceDir:'/sys/fs/cgroup'+show.ControlGroup.slice(0,show.ControlGroup.lastIndexOf('/'))};
}

const waitDown=(ctx,ms)=>until(async()=>{
  const show=await unitShow(ctx.unit);
  return DOWN.includes(show.ActiveState)?show:null;
},ms,250);

/** Stops the worker unit if it still runs and says how it ended. */
export async function stopWorker(ctx,mainPid){
  let show=await unitShow(ctx.unit),forced=false;
  if(!DOWN.includes(show.ActiveState)){
    await stopUnits([ctx.unit]);
    show=await waitDown(ctx,95000);
    if(!show){
      forced=true;
      await killUnit(ctx.unit,'SIGKILL');
      show=await waitDown(ctx,15000)??await unitShow(ctx.unit);
    }
  }
  const clean=!forced&&show.ActiveState==='inactive'&&show.Result==='success'&&show.ExecMainStatus==='0'&&
    !processAlive(mainPid);
  const word=clean?'clean':show.ActiveState==='failed'?'failed':show.ActiveState==='active'?'active':'unclean';
  return {word,result:show.Result};
}

const blankRecord=kind=>({kind,jobId:null,step:null,jobStatus:null,diagnostic:null,hasResult:false,attempts:null,
  answer:null,offsetMs:null,launchAtSignal:null,spawned:false,miss:false,regMs:null,goneMs:null,marginMs:null,
  terminal:null,terminalCount:0,launches:[],operations:[],unit:null,unitResult:null,leakItems:[],label:'',
  early:false,noRun:false,late:false,broken:null,deviation:null,fatal:false,newRecords:0,datasetTotal:0,
  readinessRecords:0,readinessFileSizes:[],recordFrom:null,unitsLater:null,delayMs:null,over:false,
  crashNew:0,crashOld:0,rawNew:0,sideNew:0,sidePart:0,tmpAlone:0,tmpPair:0,runMs:null});

const closedBooks=state=>state.launches.every(value=>value==='STOP_PROVEN')&&
  state.operations.every(value=>value==='SETTLED'||value==='CRASHED');

/** Waits until delayMs after the run start and then reads the job once more. */
export async function lastLook(read,{startedAt,delayMs,clock=Date.now,pause=sleep}){
  const target=startedAt+delayMs;
  // A timer may fire a little early, so look at the clock again.
  while(clock()<target)await pause(Math.ceil(target-clock()));
  const row=await read();
  return {row,word:lookWord(row)};
}

/**
 * One job and one stop. kind 'cancel' cancels through the product service; kind 'term' sends SIGTERM to the
 * main process of the worker (act 'none' sends nothing and waits for the terminal line instead).
 * With a number as delayMs the act waits until that many ms after the run start. A job that has ended by itself
 * by then is `over`: it gets no cancel (a SIGTERM is sent all the same).
 * A failure before the act is `broken`; a failure after it is `deviation`.
 */
export async function actAndStop(ctx,kind,{act='signal',delayMs=null}={}){
  const record=blankRecord(kind),{waits}=ctx,{db,storeRoot}=ctx.world;
  let worker=null,sampler=null,baseline=null,probeRecords=[],signalAt=null,acted=false,looked=false,startTried=false;
  let endMs=null;
  const mark=word=>{record.step=word;ctx.step(word);};
  const deviate=word=>{record.deviation??=word;};
  const refuse=(row,when)=>{
    // The authority refuses every job of this world, so more cycles would only repeat it.
    if(row.diagnostic==='AUTHORIZATION_REVOKED'){record.fatal=true;record.diagnostic=row.diagnostic;}
    return coded('CLAIM_UNEXPECTED',`${when} gave status ${row.status} diagnostic ${row.diagnostic}`);
  };
  record.delayMs=delayMs;
  try{
    mark('enqueue');
    baseline=await storeState(storeRoot);
    record.jobId=await bounded(ctx.world.enqueue(),30000,'ENQUEUE_TIMEOUT');
    mark('start');
    startTried=true;
    worker=await startWorker(ctx);
    if(waits.ready)await sleep(waits.ready);
    probeRecords=(await storeState(storeRoot)).readinessRecords;
    mark('claim');
    sampler=createSampler({workerDir:worker.workerDir,mainPid:worker.mainPid});
    sampler.start();
    const first=await until(async()=>{
      const row=await claimRow(db,record.jobId);
      return row.status==='QUEUED'?null:row;
    },15000,delayMs===null?100:10);
    if(!first)throw coded('CLAIM_TIMEOUT','The job was not claimed in time');
    // With act 'none' nothing has to reach a running job: a start that already failed is what is wanted.
    const running=first.status==='RUNNING'&&first.attempts===1&&first.leased&&!!first.runStartedAt;
    const ownStop=act==='none'&&first.status==='STOPPING'&&first.attempts===1;
    if(!ownStop&&first.status==='STOPPING'&&first.attempts===1&&!first.diagnostic)record.late=true;
    else if(!ownStop&&!running)throw refuse(first,'Claim');
    else{
      let atSignal=first;
      if(delayMs!==null){
        const look=await lastLook(()=>bounded(claimRow(db,record.jobId),15000,'LOOK_HUNG'),
          {startedAt:first.runStartedAt,delayMs});
        if(look.word==='unexpected'){
          // The job failed by itself: no signal, but what it left behind still counts.
          looked=true;
          throw refuse(look.row,`The look ${delayMs} ms after the run start, attempts ${look.row.attempts},`);
        }
        atSignal=look.row;record.over=look.word==='over';
      }
      acted=true;
      record.launchAtSignal=atSignal.launch;
      if(kind==='cancel'){
        // A job that is over gets no cancel: the cancel of an ended job answers something else.
        if(!record.over){
          mark('answer');
          signalAt=Date.now();
          const answer=await bounded(ctx.world.cancel(record.jobId),30000,'CANCEL_TIMEOUT');
          record.answer=answer.status;
          // With a delay the job may have ended just before the call, so the final row decides first.
          if(delayMs===null&&answer.status!=='STOPPING')deviate('answer');
        }
      }else if(act==='signal'){
        mark('signal');
        signalAt=Date.now();
        await killMain(ctx.unit,'SIGTERM');
      }
      // Taken after the call has returned, so an upper value; the stop window rules keep signalAt.
      if(signalAt!==null)record.offsetMs=Date.now()-first.runStartedAt;

      if(kind==='cancel'){
        mark('end');
        const ended=await until(async()=>{
          const row=await claimRow(db,record.jobId);
          return ['RUNNING','STOPPING'].includes(row.status)?null:row;
        },75000,200);
        if(ended&&!record.over)endMs=Date.now()-first.runStartedAt;
        const after=await jobState(db,record.jobId);
        if(delayMs!==null&&overAfterCancel({answer:record.answer,after}))record.over=true;
        const problem=cancelProblem({over:record.over,answer:record.answer,ended:!!ended,after});
        if(problem)deviate(problem);
        mark('settle');
        await sleep(waits.settle);
        const later=await jobState(db,record.jobId);
        if(later.status!==after.status||!closedBooks(later))deviate('settle');
        if(waits.idle){
          mark('idle');
          await sleep(waits.idle);
          const show=await unitShow(ctx.unit);
          if(show.ActiveState!=='active'||(await jobState(db,record.jobId)).status!==later.status)deviate('idle');
        }
      }else if(act==='signal'){
        mark('exit');
        if(!await waitDown(ctx,95000))deviate('exit');
      }else{
        mark('terminal');
        const line=await until(async()=>parseTerminal(await readFrom(ctx.logFile,worker.offset),record.jobId).count,
          60000,250);
        if(!line)deviate('terminal');
        await sleep(2000);
      }
    }
  }catch(error){
    if(acted)deviate(record.step);else record.broken=record.step;
    ctx.fault(error,record.step);
  }

  try{
    if(startTried){
      mark('stop');
      const end=await stopWorker(ctx,worker?.mainPid);
      record.unit=end.word;record.unitResult=end.result;
      if((acted||record.late)&&end.word!=='clean')deviate('stop');
    }
  }catch(error){
    if(acted||record.late)deviate('stop');else record.broken??='stop';
    ctx.fault(error,'stop');
  }
  const seen=sampler?.stop()??null;

  if(record.jobId!==null)try{
    mark('collect');
    const state=await jobState(db,record.jobId);
    const store=await storeState(storeRoot);
    const units=await productUnits(worker?.sliceDir);
    const found=worker?parseTerminal(await readFrom(ctx.logFile,worker.offset),record.jobId):{count:0,record:null};
    Object.assign(record,{jobStatus:state.status,diagnostic:state.diagnostic,hasResult:state.hasResult,
      attempts:state.attempts,launches:state.launches,operations:state.operations,terminal:found.record,
      terminalCount:found.count});
    const spawnAt=seen?.spawnAt??null,registeredAt=seen?.registeredAt??null;
    record.spawned=spawnAt!==null||!!found.record?.stop;
    record.miss=spawnAt===null&&!!found.record?.stop;
    if(spawnAt!==null&&registeredAt!==null)record.regMs=registeredAt-spawnAt;
    if(signalAt!==null&&Number.isFinite(seen?.clientGoneAt))record.goneMs=seen.clientGoneAt-signalAt;
    record.marginMs=margin({registeredAt,signalAt,spawnAt,showMs:ctx.showMs()});
    const dataset=newDatasetItems(baseline,store);
    record.newRecords=dataset.records;
    record.datasetTotal=store.datasetRecords.length;
    record.readinessRecords=store.readinessRecords.length;
    record.readinessFileSizes=store.readinessFileSizes;
    // What this job added to the store, against the look before it.
    record.crashNew=Math.max(0,store.crashNew-baseline.crashNew);
    record.crashOld=Math.max(0,store.crashOld-baseline.crashOld);
    Object.assign(record,leftSince(baseline,store));
    // The run time of the terminal line, else the time until the poll saw the final row.
    record.runMs=found.record?.runMs??endMs;
    if(store.readinessRecords.length)
      record.recordFrom=store.readinessRecords.some(name=>!probeRecords.includes(name))?'job':'probe';
    record.released=state.released;
    if(acted||record.late||looked){
      record.leakItems=leakItems({store,units:units.length,jobStatus:state.status,launches:state.launches,
        operations:state.operations,released:state.released,newDataset:dataset});
      record.label=leakLabel(record.leakItems,{terminal:found.record,unitResult:record.unitResult,signalAt,spawnAt,
        clientGoneAt:seen?.clientGoneAt??null,clientSeenAt:seen?.clientSeenAt??null,unitSeen:registeredAt!==null});
      record.noRun=isNoRun({terminal:found.record,launches:state.launches,jobStatus:state.status});
      if(kind==='term')record.early=isEarlyStop(record);
    }
    if(acted&&stopProblem({terminal:found.record,launches:state.launches}))deviate('proof');
    if(acted&&kind==='term'&&act==='signal'){
      const problem=resultProblem({...state,over:record.over,lines:found.count});
      if(problem)deviate(problem);
    }
  }catch(error){
    if(acted)deviate('collect');else record.broken??='collect';
    ctx.fault(error,'collect');
  }
  return record;
}

/** Starts the worker again after a stop and watches that the cancelled job stays untouched. */
export async function restartWatch(ctx,previous){
  const {db,storeRoot}=ctx.world;
  const restart={ready:false,quiet:null,jobStatus:null,attempts:null,newLaunches:null,active:null,unit:null,
    broken:null,deviation:null,leakItems:[]};
  let worker=null,step='restart',startTried=false;
  const mark=word=>{step=word;ctx.step(word);};
  const deviate=word=>{restart.deviation??=word;};
  try{
    mark('restart');
    const before=await jobState(db,previous.jobId);
    startTried=true;
    worker=await startWorker(ctx);
    restart.ready=true;
    mark('watch');
    const end=Date.now()+ctx.waits.watch;
    let quiet=true;
    while(quiet&&Date.now()<end){
      const row=await bounded(claimRow(db,previous.jobId),15000,'WATCH_HUNG');
      quiet=row.status==='CANCELLED'&&row.attempts===before.attempts;
      await sleep(200);
    }
    const after=await jobState(db,previous.jobId);
    restart.jobStatus=after.status;
    restart.attempts=after.attempts;
    restart.newLaunches=after.launches.length-before.launches.length;
    restart.quiet=quiet&&restart.newLaunches===0;
    restart.active=(await unitShow(ctx.unit)).ActiveState==='active';
    if(!restart.quiet||!restart.active)deviate('watch');
  }catch(error){deviate(step);ctx.fault(error,step);}
  try{
    if(startTried){
      mark('stop');
      const end=await stopWorker(ctx,worker?.mainPid);
      restart.unit=end.word;
      if(end.word!=='clean')deviate('stop');
    }
    mark('collect');
    const state=await jobState(db,previous.jobId);
    restart.leakItems=leakItems({store:await storeState(storeRoot),units:(await productUnits(worker?.sliceDir)).length,
      jobStatus:state.status,launches:state.launches,operations:state.operations,released:true});
  }catch(error){deviate(step);ctx.fault(error,step);}
  return restart;
}

/** J1 is cancelled, J2 is stopped by SIGTERM, then the worker starts again and leaves J2 alone. */
export async function fullCycle(ctx,{repeatLimit=0}={}){
  const cycle={type:'full',j1:null,j2:null,tries:0,restart:null,stores:{}};
  cycle.j1=await actAndStop(ctx,'cancel');
  cycle.stores.a=cycle.j1.broken?null:cycle.j1.leakItems;
  if(isBad(cycle.j1))return cycle;
  do{
    cycle.j2=await actAndStop(ctx,'term');
    cycle.tries++;
    // A SIGTERM that met no calculation unit tests no unit stop: try the J2 part again.
  }while(cycle.tries<=repeatLimit&&!isBad(cycle.j2)&&!cycle.j2.late&&(cycle.j2.early||!cycle.j2.spawned));
  cycle.stores.b=cycle.j2.broken?null:cycle.j2.leakItems;
  if(isBad(cycle.j2))return cycle;
  cycle.restart=await restartWatch(ctx,cycle.j2);
  cycle.stores.c=cycle.restart.leakItems;
  return cycle;
}

/** One job and one stop, by SIGTERM unless another kind is given. */
export async function shortCycle(ctx,options,kind='term'){
  const j2=await actAndStop(ctx,kind,options);
  return {type:'short',j1:null,j2,tries:1,restart:null,stores:{b:j2.broken?null:j2.leakItems}};
}
