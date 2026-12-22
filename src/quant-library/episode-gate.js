/**
 * Pure round trip gate ("episode gate"), version episode-gate-v1 (docs/design/recommendation-chain/README.md, section 2).
 * A round trip opens with the first filled BUY while the position is zero and closes with the filled EXIT that makes the
 * position zero again. It counts for a part only when both ends lie inside that part. The rows are the decisions and
 * equity tables of the trace reproduction; the trades table is never read. The compared threshold is always the frozen
 * number in the run's own rules. Every result is a new frozen value and bad input is a code, never an exception. The
 * module has no dependency, clock, random source, file, database or network.
 *
 * It is not wired: no other file uses it, and EPISODE_GATE_VERSION in package-gates.js stays null until a later release
 * decision. It takes no threshold, fixture, override or mode; extra input fields are ignored.
 */
export const EPISODE_GATE_MODULE_VERSION='episode-gate-v1';
export const EPISODE_PARTS=Object.freeze(['train','validation','test']);
export const EPISODE_RULE_VERSION_KEY='episode_gate_version';
export const EPISODE_RULE_KEYS=Object.freeze({train:'minimum_closed_episodes_train',validation:'minimum_closed_episodes_validation',test:'minimum_closed_episodes_test'});
/** Part of the definition of v1: a frozen threshold below it is invalid. It can only refuse and is never the compared number. */
export const EPISODE_RULE_FLOOR=5;
export const EPISODE_CODES=Object.freeze(['BI_EPISODE_INPUT_INVALID','BI_EPISODE_RULES_MISSING','BI_EPISODE_RULES_INVALID','BI_EPISODE_RULES_VERSION_UNSUPPORTED',
  'BI_EPISODE_TRACE_MISSING','BI_EPISODE_ROW_INVALID','BI_EPISODE_ROWS_UNORDERED','BI_EPISODE_TRACE_MISMATCH','BI_EPISODE_COUNT_INSUFFICIENT']);
const [INPUT_INVALID,RULES_MISSING,RULES_INVALID,RULES_UNSUPPORTED,TRACE_MISSING,ROW_INVALID,ROWS_UNORDERED,TRACE_MISMATCH,COUNT_INSUFFICIENT]=EPISODE_CODES;

const MINUTE=60000;
const MAX_MS=253402300799999;
const DECIMAL=/^(\d{1,40})(?:\.(\d{1,40}))?(?:[eE]([+-]?\d{1,2}))?$/;
const SCALE=18;
const DECISION_COLUMNS=['time_ms','partition','event_type','entry_ref','outcome','quantity'];
const EQUITY_COLUMNS=['time_ms','partition','event_type','position_quantity'];

const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const isText=value=>typeof value==='string';
const count=value=>Number.isSafeInteger(value)&&value>=0;
const deepFreeze=value=>{if(value!==null&&typeof value==='object'){Object.values(value).forEach(deepFreeze);Object.freeze(value);}return value;};
const verdict=(codes,counts=null,crossing=null,openAtEnd=null,failedExits=null)=>deepFreeze({gate:'EPISODE',state:codes.length?'FAIL':'PASS',pass:codes.length===0,codes,
  version:EPISODE_GATE_MODULE_VERSION,counts,crossing,open_at_end:openAtEnd,failed_exits:failedExits});

/** A decimal text as an exact whole number of 1e-18 units, or null. There is no sign, rounding or tolerance. */
function units(value){
  // The pattern already limits the length. The length guard is only an early exit.
  if(!isText(value)||value.length>120)return null;
  const match=DECIMAL.exec(value);
  if(!match)return null;
  const [,integer,fraction='',exponent='0']=match,digits=BigInt(integer+fraction);
  if(digits===0n)return 0n;
  const shift=SCALE+Number(exponent)-fraction.length;
  if(shift>=0)return digits*10n**BigInt(shift);
  const divisor=10n**BigInt(-shift);
  return digits%divisor===0n?digits/divisor:null;
}

/** Step 1: the run view. Returns the values the later steps use, with the part borders as bar times, or null. */
function readInput(subject){
  if(!isObject(subject))return null;
  const {run,trace}=subject;
  if(!isObject(run))return null;
  const {contract,result}=run;
  if(!isObject(contract)||!isObject(result))return null;
  const {rules,split,dataset}=contract,{selected}=result;
  if(!isObject(split)||!isObject(dataset)||!isObject(selected))return null;
  const {result:evaluation,test}=selected;
  if(!isObject(evaluation))return null;
  const {train,validation}=evaluation,parts={train,validation,test};
  if(!EPISODE_PARTS.every(part=>isObject(parts[part])))return null;
  const stored=Object.fromEntries(EPISODE_PARTS.map(part=>[part,parts[part].closed_trades]));
  if(!EPISODE_PARTS.every(part=>count(stored[part])))return null;
  const start=dataset.start_time,{warmup,train_end:trainEnd,validation_end:validationEnd,test_end:testEnd}=split;
  if(!count(start)||start%MINUTE!==0)return null;
  if(![warmup,trainEnd,validationEnd,testEnd].every(value=>Number.isSafeInteger(value))||!(0<warmup&&warmup<trainEnd&&trainEnd<validationEnd&&validationEnd<testEnd))return null;
  const time=index=>start+index*MINUTE;
  if(time(testEnd-1)>MAX_MS)return null;
  return {rules,trace,stored,start,first:time(warmup),trainEnd:time(trainEnd),validationEnd:time(validationEnd),last:time(testEnd-1)};
}

/** Step 2: the frozen rules of the run. The first failure gives the one code of this group. */
function judgeRules(rules){
  if(!isObject(rules)||![EPISODE_RULE_VERSION_KEY,...Object.values(EPISODE_RULE_KEYS)].every(key=>Object.hasOwn(rules,key)))return {code:RULES_MISSING};
  const version=rules[EPISODE_RULE_VERSION_KEY];
  if(!isText(version))return {code:RULES_INVALID};
  if(version!==EPISODE_GATE_MODULE_VERSION)return {code:RULES_UNSUPPORTED};
  const required={};
  for(const part of EPISODE_PARTS){
    const value=rules[EPISODE_RULE_KEYS[part]];
    if(!Number.isSafeInteger(value)||value<EPISODE_RULE_FLOOR)return {code:RULES_INVALID};
    required[part]=value;
  }
  return {code:null,required};
}

/** Step 3: the needed columns of one table, found by name, each exactly once. */
function readTable(table,needed){
  if(!isObject(table))return null;
  const {columns,rows}=table;
  if(!Array.isArray(columns)||!Array.isArray(rows))return null;
  // An index loop also reads a hole in the list, which every() would skip.
  for(let index=0;index<columns.length;index++)if(!isText(columns[index]))return null;
  const at={};
  for(const name of needed){
    const index=columns.indexOf(name);
    if(index<0||columns.lastIndexOf(name)!==index)return null;
    at[name]=index;
  }
  return {at,width:columns.length,rows};
}

/** Step 4: every row and every needed cell, read once. One bad row refuses the table; no row is skipped. */
function readRows({at,width,rows},ownCells){
  const out=[];
  for(let index=0;index<rows.length;index++){
    const row=rows[index];
    if(!Array.isArray(row)||row.length!==width)return null;
    const time=row[at.time_ms],part=row[at.partition],event=row[at.event_type];
    if(!count(time)||!EPISODE_PARTS.includes(part)||(event!=='BUY'&&event!=='EXIT'))return null;
    const own=ownCells(name=>row[at[name]]);
    if(own===null)return null;
    out.push({time,part,event,...own});
  }
  return out;
}
/** A filled decision has a quantity above zero and a rejected decision has the quantity zero. */
const decisionCells=cell=>{
  const ref=cell('entry_ref'),outcome=cell('outcome'),quantity=units(cell('quantity'));
  if(!isText(ref)||ref.length===0||(outcome!=='FILLED'&&outcome!=='REJECTED')||quantity===null)return null;
  const filled=outcome==='FILLED';
  return filled===(quantity>0n)?{ref,filled,quantity}:null;
};
const equityCells=cell=>{const position=units(cell('position_quantity'));return position===null?null:{position};};

/** Step 5: times never go back, and a filled BUY never shares its time with another fill. Nothing is sorted. */
const ordered=rows=>rows.every((row,index)=>index===0||rows[index-1].time<=row.time);
const sharedBuyTime=fills=>fills.some((fill,index)=>index>0&&fill.time===fills[index-1].time&&(fill.event==='BUY'||fills[index-1].event==='BUY'));

/**
 * Step 6 and the count in one walk over the decisions, in recorded order. Only a filled row changes the rest of an entry.
 * A rejected EXIT is counted when its entry still has a rest at that moment. Null when the rows disagree with the
 * contract, with each other or with the stored result.
 */
function matchRecord({stored,start,first,trainEnd,validationEnd,last},decisions,equity){
  const placed=row=>row.time>=first&&row.time<=last&&(row.time-start)%MINUTE===0&&
    row.part===(row.time<trainEnd?'train':row.time<validationEnd?'validation':'test');
  const fills=decisions.filter(row=>row.filled);
  if(!decisions.every(placed)||!equity.every(placed)||fills.length!==equity.length)return null;
  const rest=new Map(),exits={train:0,validation:0,test:0},closed={train:0,validation:0,test:0};
  let position=0n,openedIn=null,crossing=0,failedExits=0,filledSeen=0;
  for(const decision of decisions){
    const {time,part,event,ref,filled,quantity}=decision,open=rest.get(ref)??0n;
    if(!filled){
      if(event==='EXIT'&&open>0n)failedExits++;
      continue;
    }
    const row=equity[filledSeen++];
    if(time!==row.time||event!==row.event)return null;
    if(event==='BUY'){
      if(rest.has(ref))return null;
      if(position===0n)openedIn=part;
      rest.set(ref,quantity);
      position+=quantity;
    }else{
      if(quantity>open)return null;
      rest.set(ref,open-quantity);
      position-=quantity;
      exits[part]++;
      if(position===0n){
        if(openedIn===part)closed[part]++;else crossing++;
      }
    }
    if(position!==row.position)return null;
  }
  if(!EPISODE_PARTS.every(part=>exits[part]===stored[part]))return null;
  return {closed,crossing,openAtEnd:position>0n,failedExits};
}

/** Steps 3 to 6: the recorded rows. The first failure gives the one code of this group. */
function judgeRecord(input){
  const {trace}=input;
  if(!isObject(trace))return {code:TRACE_MISSING};
  const decisionTable=readTable(trace.decisions,DECISION_COLUMNS),equityTable=readTable(trace.equity,EQUITY_COLUMNS);
  if(decisionTable===null||equityTable===null)return {code:TRACE_MISSING};
  const decisions=readRows(decisionTable,decisionCells),equity=readRows(equityTable,equityCells);
  if(decisions===null||equity===null)return {code:ROW_INVALID};
  if(!ordered(decisions)||!ordered(equity)||sharedBuyTime(decisions.filter(row=>row.filled)))return {code:ROWS_UNORDERED};
  const counted=matchRecord(input,decisions,equity);
  return counted===null?{code:TRACE_MISMATCH}:{code:null,...counted};
}

/**
 * subject: {run, trace}. run is the durable run view: run.contract {rules, split:{warmup, train_end, validation_end,
 * test_end}, dataset:{start_time}} and run.result.selected {result:{train, validation}, test}, each part with its stored
 * closed_trades. trace holds the decisions and equity tables as {columns, rows}. Returns {gate:'EPISODE', state, pass,
 * codes, version, counts, crossing, open_at_end, failed_exits}. failed_exits is the number of rejected EXIT decisions
 * for an entry that still had an open rest; it is a report only and never changes state, pass or codes. The rules and the
 * record are judged apart, so a result can carry one code of each. counts, crossing, open_at_end and failed_exits are
 * null when the record could not be judged; required and enough are null when the frozen rules could not be used.
 */
export function evaluateEpisodeGate(subject){
  try{
    const input=readInput(subject);
    if(input===null)return verdict([INPUT_INVALID]);
    const rules=judgeRules(input.rules),record=judgeRecord(input);
    if(record.code!==null)return verdict([rules.code,record.code].filter(code=>code!==null));
    const counts=Object.fromEntries(EPISODE_PARTS.map(part=>{
      const closed=record.closed[part],required=rules.code===null?rules.required[part]:null;
      return [part,{closed,required,enough:required===null?null:closed>=required}];
    }));
    const codes=rules.code!==null?[rules.code]:EPISODE_PARTS.every(part=>counts[part].enough)?[]:[COUNT_INSUFFICIENT];
    return verdict(codes,counts,record.crossing,record.openAtEnd,record.failedExits);
  }catch{
    return verdict([INPUT_INVALID]);
  }
}
