// Pure rules of the soak: what stays behind, which case it is, and the verdict.
// Every function takes plain values and returns plain values.

export const percentile=(values,point)=>{
  if(!values?.length)return null;
  const sorted=[...values].sort((a,b)=>a-b);
  return sorted[Math.min(sorted.length-1,Math.max(0,Math.ceil(point/100*sorted.length)-1))];
};

/** 95 % upper bound of a rate after n tries with no hit. */
export const upperBoundZero=n=>n>0?1-Math.pow(0.05,1/n):null;

const UUID='[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const PENDING_UUID=new RegExp(`^\\.pending-${UUID}$`);
// Names of the storage root and of its reservation folder (storage-budget.js of the tested release).
const LOCK_CRASH=/^\.storage-lock\.(?:new|old)-[0-9a-f-]{36}$/;
const RECORD=/^[a-f0-9-]+\.json$/;
const RECORD_TMP=/^[a-f0-9-]+\.json\.tmp$/;
const KNOWN_DATA=/^(?:[a-f0-9]{64}|atr14-[a-f0-9]{64}\.json|atr14-v2-[a-f0-9]{64})$/;
export const READINESS_PURPOSE='quant-io-readiness-v1';
// The two forms of a published set: a data set folder and a folder of ATR14 chunks.
const RAW_SET=/^[a-f0-9]{64}$/;
const SIDE_SET=/^atr14-v2-[a-f0-9]{64}$/;
// The forms that a job can add to the store and that set csweep removes before the next job.
const LEFT_FOLDER=new RegExp(`^(?:\\.storage-lock\\.(?:new|old)-${UUID}|[a-f0-9]{64}|atr14-v2-[a-f0-9]{64})$`);
const LEFT_SIDECAR=new RegExp(`^\\.pending-atr14-${UUID}\\.json$`);
const LEFT_RECORD=new RegExp(`^${UUID}\\.json(?:\\.tmp)?$`);

/**
 * True when set csweep may remove this new entry. `type` is 'file' or 'dir'; a link has neither. `ledger` says that
 * the entry is in the reservation folder.
 */
export function removable(name,type,ledger=false){
  if(ledger)return type==='file'&&LEFT_RECORD.test(name);
  if(type==='dir')return PENDING_UUID.test(name)||LEFT_FOLDER.test(name);
  return type==='file'&&(PENDING_UUID.test(name)||LEFT_SIDECAR.test(name));
}

const sizeClass=size=>size===0?'0':size===4096?'4096':size<4096?'small':'other';

/**
 * Sorts the entries of a storage root. `root` is [{name,type:'file'|'dir'|'other',size,manifest}] and `ledger` is
 * [{name,record}] for the reservation folder, where record is null when the file could not be read as JSON.
 * `manifest` says whether an atr14-v2 folder holds its manifest.json, which is written last.
 */
export function storeSummary({root,ledger}){
  const summary={readinessRecords:[],datasetRecords:[],readinessFiles:[],readinessFileSizes:[],datasetPending:[],
    lock:false,classes:[],crashNew:0,crashOld:0,raw:[],side:[],sidePart:[],tmpAlone:[],tmpPair:[]};
  const odd=name=>{if(!summary.classes.includes(name))summary.classes.push(name);};
  const named=new Set(),listed=new Set(ledger.map(item=>item.name));
  for(const {name,record} of ledger){
    if(RECORD_TMP.test(name)){
      // A pair is a record that already has its final name too.
      odd('TMP');summary[listed.has(name.slice(0,-'.tmp'.length))?'tmpPair':'tmpAlone'].push(name);continue;
    }
    if(!RECORD.test(name)||!record||typeof record!=='object'){odd('UNKNOWN');continue;}
    if(record.purpose===READINESS_PURPOSE)summary.readinessRecords.push(name);
    else{summary.datasetRecords.push(name);named.add(record.pendingName);}
  }
  for(const {name,type,size,manifest} of root){
    if(name==='.database-owner.json'||name==='.storage-reservations')continue;
    if(name==='.storage-lock'){summary.lock=true;continue;}
    if(LOCK_CRASH.test(name)){
      odd('CRASHNAME');summary[name.startsWith('.storage-lock.new-')?'crashNew':'crashOld']++;continue;
    }
    if(name.endsWith('.json.tmp')){odd('TMP');summary.tmpAlone.push(name);continue;}
    if(name.startsWith('.pending-')){
      if(type==='file'&&PENDING_UUID.test(name)){
        summary.readinessFiles.push(name);summary.readinessFileSizes.push(sizeClass(size));
      }else if(named.has(name))summary.datasetPending.push(name);
      else odd(type==='dir'&&PENDING_UUID.test(name)?'ORPHAN_FOLDER':'PENDING_OTHER');
      continue;
    }
    if(RAW_SET.test(name))summary.raw.push(name);
    else if(SIDE_SET.test(name)){summary.side.push(name);if(manifest!==true)summary.sidePart.push(name);}
    if(!KNOWN_DATA.test(name))odd('UNKNOWN');
  }
  return summary;
}

/** The published sets and .json.tmp records that are in `after` but were not in `before`, as numbers. */
export function leftSince(before,after){
  const added=(list,was=list)=>{
    const old=new Set(before[was]);
    return after[list].filter(name=>!old.has(name)).length;
  };
  // A folder without manifest is new when its name is new.
  return {rawNew:added('raw'),sideNew:added('side'),sidePart:added('sidePart','side'),tmpAlone:added('tmpAlone'),
    tmpPair:added('tmpPair')};
}

/** The leak items that are findings of set csweep and no leak there. */
const FINDING_ITEMS=['store_CRASHNAME','store_TMP'];
export const findingOnly=items=>items.length>0&&items.every(item=>FINDING_ITEMS.includes(item));

/** The forms that one stop of set csweep left in the store. */
export function leftForms({newRecords=0,crashNew=0,crashOld=0,tmpAlone=0,tmpPair=0,rawNew=0,sideNew=0,
  leakItems:items=[]}){
  const crash=crashNew+crashOld,tmp=tmpAlone+tmpPair,committed=rawNew+sideNew;
  const forms=[newRecords,crash,tmp,committed].filter(count=>count>0).length;
  const other=items.some(item=>!FINDING_ITEMS.includes(item));
  return {crash,tmp,committed,todayOk:!crash&&!tmp&&!committed&&!other&&newRecords<=2,clean:!forms&&!items.length,
    twoForms:forms>=2,other};
}

/** The dataset records and pending items that are in `after` but were not in `before`. */
export function newDatasetItems(before,after){
  const old=new Set([...before.datasetRecords,...before.datasetPending]);
  return {records:after.datasetRecords.filter(name=>!old.has(name)).length,
    pending:after.datasetPending.filter(name=>!old.has(name)).length};
}

/** What stays behind after the worker is inactive. An empty list means clean. */
export function leakItems({store,units=0,jobStatus,launches=[],operations=[],released=false,
  newDataset={records:0,pending:0}}){
  const items=[];
  if(store.readinessRecords.length)items.push('readrec');
  if(store.readinessFiles.length)items.push('readfile');
  if(store.lock)items.push('lock');
  if(units>0)items.push('unit');
  if(launches.some(state=>state!=='STOP_PROVEN'))items.push('openlaunch');
  if(operations.some(status=>status!=='SETTLED'&&status!=='CRASHED'))items.push('openop');
  if(['QUEUED','RUNNING','STOPPING'].includes(jobStatus))items.push('openjob');
  for(const name of store.classes)items.push('store_'+name);
  // A dataset item of a job whose payload was never released cannot come from its calculation.
  if(!released&&(newDataset.records>0||newDataset.pending>0))items.push('dsearly');
  return items;
}

const STOP_WINDOW_MS=3000;

/** Which side of the 3,000 ms stop window a start that was not registered fell on. */
function unregistered({stop,signalAt,spawnAt,clientGoneAt,clientSeenAt,unitSeen}){
  if(Number.isFinite(stop.stopMs)&&stop.stopMs<STOP_WINDOW_MS)return 'F1';
  if(!Number.isFinite(spawnAt))return 'F1F2';
  const limit=Math.max(signalAt??spawnAt,spawnAt)+STOP_WINDOW_MS;
  if(Number.isFinite(clientGoneAt)&&clientGoneAt<limit)return 'F1';
  if(Number.isFinite(clientGoneAt)||(Number.isFinite(clientSeenAt)&&clientSeenAt>=limit))return unitSeen?'F2S':'F2N';
  return 'F1F2';
}

/** The case of a leak, from the terminal log line of the job and from what was seen outside. */
export function caseLabel(evidence){
  const {terminal,unitResult}=evidence;
  if(!terminal)return unitResult&&unitResult!=='success'?'CRASH':'NO_LINE';
  const stop=terminal.stop;
  if(!stop)return 'NO_DIAG';
  if(stop.launcherClosed===false)return 'F4';
  if(stop.startRegistered===false)return unregistered({...evidence,stop});
  if(stop.pendingStartsExcluded===false)return 'F5';
  if(stop.physicalStopped===false)return 'F3';
  if(stop.cleanupCause==='RELEASE_LOCKED')return 'LOCK';
  if(stop.cleanup==='FAILED')return 'UNLINK_'+(stop.cleanupCause??'UNKNOWN');
  if(terminal.startAbort?.startsWith('CAS_'))return 'NO_START';
  return 'OTHER';
}

/** The label of one stop: empty when nothing stayed behind. */
export function leakLabel(items,evidence){
  if(!items.length)return '';
  if(items.every(item=>item==='dsearly'||item.startsWith('store_'))){
    const odd=items.find(item=>item.startsWith('store_'));
    return odd?'STORE_OTHER_'+odd.slice('store_'.length):'DATASET_EARLY';
  }
  return caseLabel(evidence);
}

/** The stop came before anything was reserved: no launch, no terminal data, and the job is cancelled. */
export const isNoRun=({terminal,launches,jobStatus})=>terminal?.proof==='UNCONFIRMED'&&!terminal.terminalStage&&
  !terminal.stop&&launches.length===0&&jobStatus==='CANCELLED';

/** A unit was started and the product itself did not confirm its stop and cleanup. */
export function stopProblem({terminal,launches}){
  if(!launches.length)return false;
  if(terminal?.proof==='UNCONFIRMED')return true;
  const stop=terminal?.stop;
  return !!stop&&!(stop.physicalStopped===true&&stop.cleanup==='DONE'&&stop.cleanupCause==='NONE');
}

/** The job ended by its own stop before the signal had an effect. A job that had ended before the signal has not. */
export const isEarlyStop=({over,jobStatus,diagnostic,leakItems:items})=>
  !over&&jobStatus==='CANCELLED'&&!!diagnostic&&!items.length;

/** What the last look before a delayed SIGTERM saw: the job still runs, it has ended by itself, or neither. */
export const lookWord=({status,attempts,diagnostic})=>{
  if(attempts!==1)return 'unexpected';
  if(status==='RUNNING'||status==='STOPPING')return 'running';
  return (status==='CANCELLED'||status==='SUCCEEDED')&&!diagnostic?'over':'unexpected';
};

/**
 * The first thing that is wrong with a job that was stopped by SIGTERM, or null. `over` says that the job had ended
 * by itself before the signal; its job state and its terminal lines are then not judged.
 */
export function resultProblem({over,status,hasResult,attempts,diagnostic,launches,lines}){
  if(over)return null;
  if(status!=='CANCELLED'||hasResult||attempts!==1)return 'result';
  // A job that ended before the run call writes no line; it then carries the reason itself.
  return lines!==1&&!(lines===0&&diagnostic&&!launches.length)?'line':null;
}

/** How much of the 3,000 ms window was left, at most: the product needs one full `systemctl show` answer. */
export const margin=({registeredAt,signalAt,spawnAt,showMs})=>
  [registeredAt,signalAt,spawnAt,showMs].every(Number.isFinite)?
    STOP_WINDOW_MS-(registeredAt-Math.max(signalAt,spawnAt))-showMs-25:null;

export const MINIMUM={term:100,cancel:8};
export const MARGIN_FLOOR_MS=1000;

export function kindVerdict({done=true,leaks,n,min,broken,deviations,lowMargin,early}){
  if(leaks>0)return 'LEAK';
  if(deviations>0)return 'DEVIATION';
  if(broken>0)return 'BROKEN';
  if(!done)return 'NOT_DONE';
  if(n<min)return 'SMALL_N';
  if(lowMargin)return 'PASS_LOW_MARGIN';
  return early>0?'PASS_WITH_EARLY_STOP':'PASS';
}

export const passed=verdict=>verdict==='PASS'||verdict==='PASS_WITH_EARLY_STOP';

/** Set sweep: the moments of the SIGTERM in ms after the run start, one per cell. */
export const SWEEP_OFFSETS=Object.freeze([0,50,100,150,200,300,400,500,600,800,1000,1250,1500,2000,2500,3000]);
export const CELL_MINIMUM=10,CELLS_MINIMUM=10;

/** Set csweep: the moments of the cancel in ms after the run start, one per cell. */
export const CSWEEP_OFFSETS=Object.freeze([100,150,170,190,210,230,250,270,290,310,330,360,400,500,1000,3000]);
/** The moments of the cells of a set with cells. */
export const delaysOf=set=>set==='csweep'?CSWEEP_OFFSETS:SWEEP_OFFSETS;

/** The cell of a cycle. Each shard starts 8 cells further on. */
export const sweepCell=(index,shard,offsets=SWEEP_OFFSETS)=>(index+(shard-1)*8)%offsets.length;

/** The cells that hold enough stops of a started unit whose job was still running, neither ended nor early. */
export const liveCells=cells=>cells.filter(cell=>cell.live>=CELL_MINIMUM).length;

export function sweepVerdict({done=true,leaks,deviations,broken,cells}){
  if(leaks>0)return 'LEAK';
  if(deviations>0)return 'DEVIATION';
  if(broken>0)return 'BROKEN';
  if(!done)return 'NOT_DONE';
  return cells.some(cell=>cell.n<CELL_MINIMUM)||liveCells(cells)<CELLS_MINIMUM?'SMALL_N':'PASS';
}

/** The rule of set sweep, where `leaks` leaves out the findings: crash names and .json.tmp records alone. */
export function csweepVerdict(counted){
  const word=sweepVerdict(counted);
  return word==='PASS'?'MEASURED':word;
}

/**
 * A cancel found the job already over: its answer was a final state and the final row shows the same, after one
 * attempt and with no diagnostic. The answer STOPPING never says that, whatever the row shows later.
 */
export const overAfterCancel=({answer,after})=>(answer==='CANCELLED'||answer==='SUCCEEDED')&&
  after.status===answer&&after.attempts===1&&!after.diagnostic;

/**
 * The first thing that is wrong with a cancel, or null. `ended` says that the job left RUNNING and STOPPING in time
 * and `after` is its row then. A job that was over gets no judgement of its answer or of its end.
 */
export function cancelProblem({over,answer,ended,after}){
  if(over)return null;
  if(answer!=='STOPPING')return 'answer';
  return !ended||after.status!=='CANCELLED'||after.diagnostic||after.hasResult?'end':null;
}

const bad=record=>!!record&&(record.leakItems.length>0||!!record.deviation||!!record.broken);
export const isBad=bad;

/** The verdict of the one strict cycle of set smoke. */
export function smokeVerdict({done=true,j1,j2,restart}){
  const records=[j1,j2,restart].filter(Boolean);
  const stepOf=key=>records.find(record=>record[key])?.[key]??null;
  if(records.some(record=>record.leakItems.length))return {verdict:'LEAK',step:stepOf('deviation')};
  if(stepOf('deviation'))return {verdict:'DEVIATION',step:stepOf('deviation')};
  if(stepOf('broken'))return {verdict:'BROKEN',step:stepOf('broken')};
  if([j1,j2].some(record=>record&&(record.late||record.offsetMs>500)))return {verdict:'LATE',step:'claim'};
  if(!done||!j1||!j2||!restart)return {verdict:'NOT_DONE',step:null};
  if(j2.early||!j2.spawned)return {verdict:'EARLY_STOP',step:'signal'};
  return {verdict:'PASS',step:null};
}

/** A cycle that would also pass the stricter readback: see the README. */
export function asDay({j2,cycleBad}){
  return !cycleBad&&!!j2&&!j2.late&&j2.jobStatus==='CANCELLED'&&!j2.diagnostic&&!j2.hasResult&&j2.attempts===1&&
    j2.unit==='clean'&&j2.newRecords<=2;
}

/** The two positive controls must each leave a leak of their own case. */
export function controlVerdict({a,b}){
  const seenA=!!a&&a.leakItems.length>0&&(a.label==='F2S'||a.label==='F2N')&&a.readinessRecords===1&&
    a.jobStatus==='STOPPING'&&a.launches.includes('SPAWNED');
  const seenB=!!b&&b.leakItems.length>0&&b.label==='F1';
  return seenA&&seenB?'CONTROL_OK':'CONTROL_BLIND';
}
