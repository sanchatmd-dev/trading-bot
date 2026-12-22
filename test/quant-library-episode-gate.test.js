/*
 * Every record below is made of labelled synthetic rows. It is no research result and no recommendation. The gate module
 * is pure, so these tests use no database and no clock; only the static test reads source files.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as gateModule from '../src/quant-library/episode-gate.js';
import {EPISODE_GATE_VERSION,CODE_PATTERN,RETRYABLE_CODES} from '../src/quant-library/package-gates.js';
import {TRACE_COLUMNS} from '../src/quant-library/trace-reproduction.js';
import {RULES} from '../src/quant-research/contract.js';

const {EPISODE_GATE_MODULE_VERSION,EPISODE_PARTS,EPISODE_RULE_VERSION_KEY,EPISODE_RULE_KEYS,EPISODE_RULE_FLOOR,EPISODE_CODES,evaluateEpisodeGate}=gateModule;

const START=1700000040000,MINUTE=60000,SPLIT={warmup:10,train_end:70,validation_end:90,test_end:110};
const THRESHOLDS={episode_gate_version:'episode-gate-v1',minimum_closed_episodes_train:5,minimum_closed_episodes_validation:5,minimum_closed_episodes_test:5};
const ZERO='0E-18',ONE='1.000000000000000000';
const INPUT='BI_EPISODE_INPUT_INVALID',MISSING='BI_EPISODE_RULES_MISSING',INVALID='BI_EPISODE_RULES_INVALID',UNSUPPORTED='BI_EPISODE_RULES_VERSION_UNSUPPORTED',
  NO_TRACE='BI_EPISODE_TRACE_MISSING',BAD_ROW='BI_EPISODE_ROW_INVALID',UNORDERED='BI_EPISODE_ROWS_UNORDERED',MISMATCH='BI_EPISODE_TRACE_MISMATCH',
  SHORT='BI_EPISODE_COUNT_INSUFFICIENT';

const at=bar=>START+bar*MINUTE;
const partOf=bar=>bar<SPLIT.train_end?'train':bar<SPLIT.validation_end?'validation':'test';
const rowOf=(columns,values)=>columns.map(name=>Object.hasOwn(values,name)?values[name]:null);
const decimal=value=>value===0?ZERO:value.toFixed(18);

/** fills: [bar index, 'BUY'|'EXIT', entry reference, quantity], in recorded order. */
function build(fills,edit){
  let position=0;
  const decisions=[],equity=[],exits={train:0,validation:0,test:0};
  for(const [bar,event,ref,quantity] of fills){
    const shared={time_ms:at(bar),partition:partOf(bar),event_type:event};
    position+=event==='BUY'?quantity:-quantity;
    if(event==='EXIT')exits[shared.partition]++;
    decisions.push(rowOf(TRACE_COLUMNS.decisions,{...shared,entry_ref:ref,outcome:'FILLED',quantity:decimal(quantity)}));
    equity.push(rowOf(TRACE_COLUMNS.equity,{...shared,position_quantity:decimal(position)}));
  }
  const subject={run:{contract:{rules:{...RULES,...THRESHOLDS},split:{...SPLIT},dataset:{start_time:START}},
      result:{selected:{result:{train:{closed_trades:exits.train},validation:{closed_trades:exits.validation}},test:{closed_trades:exits.test}}}},
    trace:{decisions:{columns:[...TRACE_COLUMNS.decisions],rows:decisions},equity:{columns:[...TRACE_COLUMNS.equity],rows:equity}}};
  edit?.(subject);
  return subject;
}
/** One trip: BUY quantity 1 at bar buy, EXIT of the same reference at bar exit. The reference is 't' + buy. */
const trip=(buy,exit)=>[[buy,'BUY','t'+buy,1],[exit,'EXIT','t'+buy,1]];
const trips=(first,n=5)=>Array.from({length:n},(_,k)=>trip(first+4*k,first+4*k+2)).flat();
const sorted=fills=>[...fills].sort((a,b)=>a[0]-b[0]);
const BASE=[...trips(10),...trips(70),...trips(90)];
/** The base record of five trips in each part, without the trips named in drop and with the extra fills. */
const base=(extra=[],drop=[],edit)=>build(sorted([...BASE.filter(fill=>!drop.includes(fill[2])),...extra]),edit);

const table=(subject,name)=>subject.trace[name];
const set=(subject,name,index,column,value)=>{const target=table(subject,name);target.rows[index][target.columns.indexOf(column)]=value;};
const get=(subject,name,index,column)=>{const target=table(subject,name);return target.rows[index][target.columns.indexOf(column)];};
/** Adds a rejected decision in time order and returns its index. */
function reject(subject,bar,event,values={}){
  const rows=subject.trace.decisions.rows,later=rows.findIndex(row=>row[0]>at(bar)),index=later<0?rows.length:later;
  rows.splice(index,0,rowOf(TRACE_COLUMNS.decisions,{time_ms:at(bar),partition:partOf(bar),event_type:event,entry_ref:'r'+bar,outcome:'REJECTED',quantity:'0',...values}));
  return index;
}

// Every code the gate returns in this file, so EG-27 can prove the coverage and the code pattern.
const seen=new Set();
const evaluate=subject=>{const result=evaluateEpisodeGate(subject);for(const code of result.codes)seen.add(code);return result;};
const codesOf=subject=>[...evaluate(subject).codes];
const closedOf=result=>EPISODE_PARTS.map(part=>result.counts[part].closed);
/** A refusal of a record that could not be judged: the one code and no counts. */
function unjudged(subject,code,label){
  const result=evaluate(subject);
  assert.deepEqual([...result.codes],[code],label);
  assert.equal(result.state,'FAIL',label);
  assert.equal(result.pass,false,label);
  assert.deepEqual([result.counts,result.crossing,result.open_at_end,result.failed_exits],[null,null,null,null],label);
}
const allFrozen=value=>value===null||typeof value!=='object'||(Object.isFrozen(value)&&Object.values(value).every(allFrozen));
const deepFreeze=value=>{if(value!==null&&typeof value==='object'){Object.values(value).forEach(deepFreeze);Object.freeze(value);}return value;};

test('EG-01: five round trips in each part pass with the full result',()=>{
  const part={closed:5,required:5,enough:true};
  assert.deepEqual(evaluate(base()),{gate:'EPISODE',state:'PASS',pass:true,codes:[],version:'episode-gate-v1',
    counts:{train:part,validation:part,test:part},crossing:0,open_at_end:false,failed_exits:0});
  for(const subject of [base(),null])
    assert.deepEqual(Object.keys(evaluate(subject)),['gate','state','pass','codes','version','counts','crossing','open_at_end','failed_exits']);
  assert.equal(EPISODE_GATE_MODULE_VERSION,'episode-gate-v1');
  assert.deepEqual([...EPISODE_PARTS],['train','validation','test']);
  assert.equal(EPISODE_RULE_VERSION_KEY,'episode_gate_version');
  assert.deepEqual({...EPISODE_RULE_KEYS},{train:'minimum_closed_episodes_train',validation:'minimum_closed_episodes_validation',test:'minimum_closed_episodes_test'});
  assert.equal(EPISODE_RULE_FLOOR,5);
  assert.deepEqual([...EPISODE_CODES],[INPUT,MISSING,INVALID,UNSUPPORTED,NO_TRACE,BAD_ROW,UNORDERED,MISMATCH,SHORT]);
  assert.ok([EPISODE_PARTS,EPISODE_RULE_KEYS,EPISODE_CODES].every(Object.isFrozen));
});

test('EG-02: a readable record with zero rows counts zero and fails with the count code',()=>{
  const result=evaluate(build([]));
  assert.deepEqual([...result.codes],[SHORT]);
  assert.deepEqual(closedOf(result),[0,0,0]);
  assert.equal(result.crossing,0);
  assert.equal(result.open_at_end,false);
  assert.equal(result.failed_exits,0);
});

test('EG-03: four or no round trips in one part fail that part only, six pass',()=>{
  for(const [first,short] of [[10,'train'],[70,'validation'],[90,'test']]){
    for(const [left,drop] of [[4,['t'+first]],[0,[0,1,2,3,4].map(k=>'t'+(first+4*k))]]){
      const result=evaluate(base([],drop));
      assert.deepEqual([...result.codes],[SHORT],short);
      for(const part of EPISODE_PARTS){
        assert.equal(result.counts[part].closed,part===short?left:5,short);
        assert.equal(result.counts[part].enough,part!==short,short);
      }
    }
  }
  const six=evaluate(base(trip(40,42)));
  assert.equal(six.pass,true);
  assert.deepEqual(closedOf(six),[6,5,5]);
});

test('EG-04: the compared threshold is the frozen number of the run',()=>{
  const seven=subject=>{subject.run.contract.rules.minimum_closed_episodes_train=7;};
  const short=evaluate(base(trip(40,42),[],seven));
  assert.deepEqual([...short.codes],[SHORT]);
  assert.deepEqual(short.counts.train,{closed:6,required:7,enough:false});
  const enough=evaluate(base([...trip(40,42),...trip(44,46)],[],seven));
  assert.equal(enough.pass,true);
  assert.deepEqual(enough.counts.train,{closed:7,required:7,enough:true});
});

test('EG-05: an absent rule key is missing and nothing replaces it',()=>{
  for(const key of Object.keys(THRESHOLDS))assert.deepEqual(codesOf(base([],[],s=>{delete s.run.contract.rules[key];})),[MISSING],key);
  for(const rules of [{...RULES},null,undefined,[],Object.create(THRESHOLDS),Object.assign(Object.create({minimum_closed_episodes_test:5}),
    {episode_gate_version:'episode-gate-v1',minimum_closed_episodes_train:5,minimum_closed_episodes_validation:5})])
    assert.deepEqual(codesOf(base([],[],s=>{s.run.contract.rules=rules;})),[MISSING]);
});

test('EG-06: a frozen threshold below the floor or not a whole number is invalid',()=>{
  for(const key of Object.values(EPISODE_RULE_KEYS))for(const value of [4,0,-5,5.5,'5',NaN,Infinity,null,true,undefined])
    assert.deepEqual(codesOf(base([],[],s=>{s.run.contract.rules[key]=value;})),[INVALID],key+' '+String(value));
});

test('EG-07: the frozen version must be the text of this module',()=>{
  const version=value=>codesOf(base([],[],s=>{s.run.contract.rules.episode_gate_version=value;}));
  for(const value of ['episode-gate-v2',''])assert.deepEqual(version(value),[UNSUPPORTED]);
  for(const value of [1,null])assert.deepEqual(version(value),[INVALID]);
});

test('EG-08: three entries with three exits in one bar are one round trip',()=>{
  const result=evaluate(base([[30,'BUY','a',1],[31,'BUY','b',1],[32,'BUY','c',1],[33,'EXIT','a',1],[33,'EXIT','b',1],[33,'EXIT','c',1]]));
  assert.equal(result.pass,true);
  assert.deepEqual(closedOf(result),[6,5,5]);
});

test('EG-09: closed trades never stand in for round trips',()=>{
  const one=[...[0,1,2,3,4].map(k=>[10+k,'BUY','a'+k,1]),...[0,1,2,3,4].map(k=>[15+k,'EXIT','a'+k,1])];
  const subject=build([...one,...trips(70),...trips(90)]);
  assert.equal(subject.run.result.selected.result.train.closed_trades,5);
  const result=evaluate(subject);
  assert.deepEqual([...result.codes],[SHORT]);
  assert.deepEqual(closedOf(result),[1,5,5]);
});

test('EG-10: a round trip over a part border counts in no part',()=>{
  const first=base(trip(69,70),['t70']);
  assert.equal(first.run.result.selected.result.validation.closed_trades,5);
  const border70=evaluate(first);
  assert.deepEqual([...border70.codes],[SHORT]);
  assert.deepEqual(closedOf(border70),[5,4,5]);
  assert.equal(border70.crossing,1);
  const second=base(trip(89,90),['t90']);
  assert.equal(second.run.result.selected.test.closed_trades,5);
  const border90=evaluate(second);
  assert.deepEqual([...border90.codes],[SHORT]);
  assert.deepEqual(closedOf(border90),[5,5,4]);
  assert.equal(border90.crossing,1);
});

test('EG-11: a position open at a part end and at a part start hides the trips inside it',()=>{
  const long=[[60,'BUY','long',1],[95,'EXIT','long',1]];
  const result=evaluate(build([...trips(10),...long]));
  assert.deepEqual([...result.codes],[SHORT]);
  assert.deepEqual(closedOf(result),[5,0,0]);
  assert.equal(result.crossing,1);
  assert.equal(result.open_at_end,false);
  const full=evaluate(base(long));
  assert.deepEqual([...full.codes],[SHORT]);
  assert.deepEqual(closedOf(full),[5,0,3],'only the trips that open after the long position closed count');
  assert.equal(full.crossing,1);
});

test('EG-12: the part borders are exact bars and the warm-up and later bars are outside',()=>{
  assert.deepEqual(closedOf(evaluate(base(trip(68,69)))),[6,5,5]);
  assert.equal(partOf(70),'validation');
  assert.deepEqual(closedOf(evaluate(base())),[5,5,5]);
  const late=evaluate(base(trip(107,109),['t106']));
  assert.equal(late.pass,true);
  assert.deepEqual(closedOf(late),[5,5,5]);
  unjudged(base(trip(9,30)),MISMATCH,'a fill in the warm-up');
  unjudged(base(trip(107,110),['t106']),MISMATCH,'a fill after the last bar');
  for(const bar of [9,110])unjudged(base([],[],s=>{reject(s,bar,'BUY');}),MISMATCH,'a rejected row at bar '+bar);
});

test('EG-13: a partial exit keeps the round trip open until the position is zero',()=>{
  const subject=base([[10,'BUY','p',2],[11,'EXIT','p',1],[12,'EXIT','p',1]],['t10']);
  assert.equal(subject.run.result.selected.result.train.closed_trades,6);
  const result=evaluate(subject);
  assert.equal(result.pass,true);
  assert.deepEqual(closedOf(result),[5,5,5]);
});

test('EG-14: an entry that stays open cannot be hidden',()=>{
  const fills=[...trips(10),[30,'BUY','a',1],[31,'BUY','b',1],[32,'EXIT','a',1]];
  const full=evaluate(build(fills));
  assert.deepEqual([...full.codes],[SHORT]);
  assert.deepEqual(closedOf(full),[5,0,0]);
  assert.equal(full.open_at_end,true);
  const indexB=fills.findIndex(fill=>fill[2]==='b');
  unjudged(build(fills,s=>{s.trace.decisions.rows.splice(indexB,1);s.trace.equity.rows.splice(indexB,1);}),MISMATCH,'both rows of the open entry removed');
  unjudged(build(fills,s=>{s.trace.decisions.rows.splice(indexB,1);}),MISMATCH,'the decision row of the open entry removed');
});

test('EG-15: a position open at the end of the final test part counts nowhere and does not fail',()=>{
  const result=evaluate(base([[109,'BUY','last',1]]));
  assert.equal(result.pass,true);
  assert.deepEqual(closedOf(result),[5,5,5]);
  assert.equal(result.open_at_end,true);
});

test('EG-16: only exit rows may share a time',()=>{
  unjudged(base([[12,'BUY','x',1],[13,'EXIT','x',1]]),UNORDERED,'exit and another entry in one bar');
  unjudged(base([[30,'BUY','a',1],[30,'BUY','b',1],[31,'EXIT','a',1],[32,'EXIT','b',1]]),UNORDERED,'two entries in one bar');
  unjudged(base([[30,'BUY','a',1],[30,'EXIT','a',1]]),UNORDERED,'an entry and its own exit in one bar');
  const two=exits=>evaluate(base([[30,'BUY','a',1],[31,'BUY','b',1],...exits]));
  const forward=two([[32,'EXIT','a',1],[32,'EXIT','b',1]]),backward=two([[32,'EXIT','b',1],[32,'EXIT','a',1]]);
  assert.equal(forward.pass,true);
  assert.deepEqual(closedOf(forward),[6,5,5]);
  assert.deepEqual(backward,forward);
});

test('EG-17: unsorted rows are refused and never sorted',()=>{
  const swap=names=>subject=>{for(const name of names){const rows=subject.trace[name].rows;[rows[0],rows[1]]=[rows[1],rows[0]];}};
  for(const names of [['decisions','equity'],['equity'],['decisions']]){
    const subject=base([],[],swap(names)),before=structuredClone(subject);
    unjudged(subject,UNORDERED,names.join());
    assert.deepEqual(subject,before,names.join());
  }
});

test('EG-18: a row or cell of a wrong type refuses the whole record',()=>{
  const common=[['time_ms',[String(at(10)),1.5,-1,null]],['partition',['holdout',null]],['event_type',['SELL','buy',null]]];
  const decisionOnly=[['entry_ref',['',5,null]],['outcome',['PENDING',null]],['quantity',[1,null,'x']]];
  const rows=[['null',()=>null],['an object',row=>({...row})],['short',row=>row.slice(0,-1)],['long',row=>[...row,null]],['absent',()=>undefined]];
  for(const [name,columns] of [['decisions',[...common,...decisionOnly]],['equity',[...common,['position_quantity',[1,null,'x']]]]]){
    for(const [column,values] of columns)for(const value of values)
      unjudged(base([],[],s=>{set(s,name,0,column,value);}),BAD_ROW,name+' '+column+' '+String(value));
    for(const [label,change] of rows)unjudged(base([],[],s=>{s.trace[name].rows[1]=change(s.trace[name].rows[1]);}),BAD_ROW,name+' row '+label);
  }
  unjudged(base([],[],s=>{set(s,'decisions',0,'quantity','0');}),BAD_ROW,'a filled row with quantity zero');
  for(const [column,values] of [...common,...decisionOnly,['quantity',['1',ONE]]])for(const value of values){
    const subject=base();
    const index=reject(subject,30,'BUY');
    set(subject,'decisions',index,column,value);
    unjudged(subject,BAD_ROW,'rejected '+column+' '+String(value));
  }
  for(const [label,change] of rows){
    const subject=base();
    const index=reject(subject,30,'BUY');
    subject.trace.decisions.rows[index]=change(subject.trace.decisions.rows[index]);
    unjudged(subject,BAD_ROW,'rejected row '+label);
  }
});

test('EG-19: a table or column that cannot be read is a missing trace, and columns are found by name',()=>{
  for(const [name,column] of [...['time_ms','partition','event_type','entry_ref','outcome','quantity'].map(column=>['decisions',column]),
    ...['time_ms','partition','event_type','position_quantity'].map(column=>['equity',column])]){
    unjudged(base([],[],s=>{const columns=s.trace[name].columns;columns[columns.indexOf(column)]='other';}),NO_TRACE,name+' without '+column);
    unjudged(base([],[],s=>{s.trace[name].columns.push(column);}),NO_TRACE,name+' twice '+column);
  }
  for(const name of ['decisions','equity']){
    for(const value of [null,'x',{},undefined]){
      unjudged(base([],[],s=>{s.trace[name].columns=value;}),NO_TRACE,name+' columns '+String(value));
      unjudged(base([],[],s=>{s.trace[name].rows=value;}),NO_TRACE,name+' rows '+String(value));
    }
    unjudged(base([],[],s=>{s.trace[name].columns[1]=5;}),NO_TRACE,name+' with a column name that is not text');
    unjudged(base([],[],s=>{delete s.trace[name].columns[1];}),NO_TRACE,name+' with a hole in the column list');
    unjudged(base([],[],s=>{s.trace[name].columns[s.trace[name].columns.length-1]=5;}),NO_TRACE,name+' with a last column name that is not text');
    unjudged(base([],[],s=>{s.trace[name].columns.reverse();s.trace[name].rows.forEach(row=>row.reverse());delete s.trace[name].columns[0];}),NO_TRACE,name+' with a hole at the first column');
    unjudged(base([],[],s=>{delete s.trace[name];}),NO_TRACE,name+' absent');
    unjudged(base([],[],s=>{s.trace[name]=[];}),NO_TRACE,name+' an array');
  }
  for(const trace of [null,undefined,'x',[]])unjudged(base([],[],s=>{s.trace=trace;}),NO_TRACE,'trace '+String(trace));
  const reversed=base([],[],s=>{for(const target of [s.trace.decisions,s.trace.equity]){target.columns.reverse();target.rows.forEach(row=>row.reverse());}});
  assert.deepEqual(evaluate(reversed),evaluate(base()));
});

test('EG-20: rejected decisions and the trades table change no count',()=>{
  const plain=evaluate(base());
  const rejected=base([],[],s=>{reject(s,10,'BUY');reject(s,30,'BUY',{quantity:ZERO});reject(s,30,'EXIT',{entry_ref:'t10'});reject(s,109,'EXIT');});
  assert.deepEqual(evaluate(rejected),plain);
  for(const trades of [undefined,null,'x',{columns:[1],rows:[null,['wrong']]}])assert.deepEqual(evaluate(base([],[],s=>{s.trace.trades=trades;})),plain);
  const open=evaluate(base([[30,'BUY','rest',2],[31,'EXIT','rest',1]]));
  assert.deepEqual([...open.codes],[SHORT]);
  assert.deepEqual(closedOf(open),[5,0,0]);
  assert.equal(open.crossing,0);
  assert.equal(open.open_at_end,true);
});

test('EG-21: rows that disagree with the contract, each other or the stored result are refused',()=>{
  const cases=[
    ['a filled row with another part label',s=>{set(s,'decisions',0,'partition','validation');}],
    ['a rejected row with another part label',s=>{reject(s,30,'BUY',{partition:'test'});}],
    ['an equity row with another part label',s=>{set(s,'equity',0,'partition','validation');}],
    ['a wrong position',s=>{set(s,'equity',0,'position_quantity','2');}],
    ['a time off the full minute',s=>{for(const name of ['decisions','equity'])set(s,name,0,'time_ms',at(10)+1);}],
    ['an exit of an unknown reference',s=>{set(s,'decisions',1,'entry_ref','unknown');}],
    ['another event type in the equity row',s=>{set(s,'equity',0,'event_type','EXIT');}],
    ['another time in the equity row',s=>{set(s,'equity',0,'time_ms',at(11));}],
    ['one equity row too many',s=>{const rows=s.trace.equity.rows;rows.push([...rows.at(-1)]);}],
    ['one equity row too few',s=>{s.trace.equity.rows.pop();}],
    ...['train','validation'].map(part=>['stored closed trades of '+part,s=>{s.run.result.selected.result[part].closed_trades+=1;}]),
    ['stored closed trades of test',s=>{s.run.result.selected.test.closed_trades+=1;}]];
  for(const [label,change] of cases)unjudged(base([],[],change),MISMATCH,label);
  unjudged(base([[30,'BUY','t10',1],[31,'EXIT','t10',1]]),MISMATCH,'an entry reference used again');
  unjudged(base([[30,'BUY','a',1],[31,'BUY','b',1],[32,'EXIT','a',2]]),MISMATCH,'an exit larger than the rest of its entry');
});

test('EG-22: quantities are exact decimal texts',()=>{
  const added=()=>base([[30,'BUY','d',1],[31,'EXIT','d',1]]);
  const indexes=subject=>subject.trace.decisions.rows.flatMap((row,index)=>row[0]===at(30)||row[0]===at(31)?[index]:[]);
  const withQuantity=(quantity,held=quantity,closedAt=ZERO)=>{
    const subject=added(),[buy,exit]=indexes(subject);
    for(const index of [buy,exit])set(subject,'decisions',index,'quantity',quantity);
    set(subject,'equity',buy,'position_quantity',held);
    set(subject,'equity',exit,'position_quantity',closedAt);
    return subject;
  };
  for(const zero of [ZERO,'0','0E-99']){
    const result=evaluate(withQuantity(ONE,ONE,zero));
    assert.equal(result.pass,true,zero);
    assert.deepEqual(closedOf(result),[6,5,5],zero);
    assert.equal(evaluate(base([],[],s=>{reject(s,30,'BUY',{quantity:zero});})).pass,true,zero);
    unjudged(base([],[],s=>{set(s,'decisions',0,'quantity',zero);}),BAD_ROW,'filled '+zero);
  }
  for(const quantity of ['1E-5','1E-18','0.010000000000000000','1e2','1.0000000000000000000'])assert.equal(evaluate(withQuantity(quantity)).pass,true,quantity);
  assert.equal(evaluate(withQuantity('0.010000000000000000','1E-2')).pass,true,'two forms of one number are equal');
  unjudged(withQuantity('1E-18','2E-18'),MISMATCH,'the smallest unit is compared exactly');
  unjudged(withQuantity('1234567890123456789012345','1234567890123456789012346'),MISMATCH,'no rounding of a long number');
  for(const value of ['1E-19','1.0000000000000000001','-1','+1','1.','.5','',' 1','1 ','NaN','Infinity','1'.repeat(121),'1E100']){
    unjudged(base([],[],s=>{set(s,'decisions',0,'quantity',value);}),BAD_ROW,'quantity '+value);
    unjudged(base([],[],s=>{set(s,'equity',0,'position_quantity',value);}),BAD_ROW,'position '+value);
  }
});

test('EG-23: an unreadable run view gives only the input code',()=>{
  for(const subject of [undefined,null,5,'x',[],{}])unjudged(subject,INPUT,String(subject));
  unjudged(undefined,INPUT);
  const cases=[
    ['run null',s=>{s.run=null;}],['contract null',s=>{s.run.contract=null;}],['split absent',s=>{delete s.run.contract.split;}],
    ['dataset absent',s=>{delete s.run.contract.dataset;}],
    ['warm-up zero',s=>{s.run.contract.split.warmup=0;}],['empty search part',s=>{s.run.contract.split.train_end=SPLIT.warmup;}],
    ['reversed split',s=>{s.run.contract.split={warmup:110,train_end:90,validation_end:70,test_end:10};}],
    ['split with a fraction',s=>{s.run.contract.split.train_end=70.5;}],['split after the last time',s=>{s.run.contract.split.test_end=Number.MAX_SAFE_INTEGER;}],
    ['start off the minute',s=>{s.run.contract.dataset.start_time+=1;}],['negative start',s=>{s.run.contract.dataset.start_time=-MINUTE;}],
    ['start as text',s=>{s.run.contract.dataset.start_time=String(START);}],
    ['result null',s=>{s.run.result=null;}],['selected null',s=>{s.run.result.selected=null;}],['selected result null',s=>{s.run.result.selected.result=null;}],
    ['train null',s=>{s.run.result.selected.result.train=null;}],['validation null',s=>{s.run.result.selected.result.validation=null;}],
    ['test null',s=>{s.run.result.selected.test=null;}],
    ...[-1,'5',5.5,null].map(value=>['closed trades '+value,s=>{s.run.result.selected.result.train.closed_trades=value;}]),
    ['closed trades absent',s=>{delete s.run.result.selected.test.closed_trades;}]];
  for(const [label,change] of cases)unjudged(base([],[],change),INPUT,label);
  unjudged(base([],[],s=>{s.run.result=null;s.run.contract.rules=null;s.trace=null;}),INPUT,'no other code beside the input code');
});

test('EG-24: a hostile input gives a code, a frozen input works and the result is new and frozen',()=>{
  const thrower=(object,key)=>Object.defineProperty(object,key,{enumerable:true,get(){throw new Error('hostile');}});
  unjudged(base([],[],s=>{thrower(s.run,'contract');}),INPUT,'getter in the run');
  unjudged(base([],[],s=>{thrower(s.run.contract.rules,'minimum_closed_episodes_train');}),INPUT,'getter in the rules');
  unjudged(base([],[],s=>{thrower(s.trace.decisions.rows[0],0);}),INPUT,'getter in a row');
  const revoked=Proxy.revocable({},{});
  revoked.revoke();
  unjudged(revoked.proxy,INPUT,'revoked proxy');
  const frozen=deepFreeze(base());
  assert.equal(evaluate(frozen).pass,true);
  const subject=base(),before=structuredClone(subject);
  evaluate(subject);
  assert.deepEqual(subject,before);
  for(const input of [subject,base([],[],s=>{s.run.contract.rules=null;}),base([],[],s=>{s.trace=null;}),null,build([])]){
    const first=evaluate(input),second=evaluate(input);
    assert.ok(allFrozen(first));
    assert.deepEqual(first,second);
    assert.notEqual(first,second);
    assert.notEqual(first.codes,second.codes);
  }
});

test('EG-25: the rules and the record are judged apart',()=>{
  const noRules=s=>{s.run.contract.rules={...RULES};};
  assert.deepEqual(codesOf(base([],[],s=>{noRules(s);s.trace=null;})),[MISSING,NO_TRACE]);
  const good=evaluate(base([],[],noRules));
  assert.equal(good.state,'FAIL');
  assert.equal(good.pass,false);
  assert.deepEqual([...good.codes],[MISSING]);
  assert.deepEqual(closedOf(good),[5,5,5]);
  for(const part of EPISODE_PARTS)assert.deepEqual([good.counts[part].required,good.counts[part].enough],[null,null]);
  assert.deepEqual([good.crossing,good.open_at_end,good.failed_exits],[0,false,0]);
  assert.deepEqual(codesOf(base([],['t10'],noRules)),[MISSING]);
});

test('EG-26: extra fields change nothing',()=>{
  const extra=s=>{for(const target of [s,s.run,s.trace])Object.assign(target,{fixture:true,override:true,minimum:1,pass:true});};
  const short=evaluate(base([],['t10'],extra));
  assert.deepEqual([...short.codes],[SHORT]);
  assert.equal(short.pass,false);
  assert.deepEqual(evaluate(base([],[],extra)),evaluate(base()));
});

test('EG-27: the codes are the closed list, match the code pattern and are never retryable',()=>{
  assert.deepEqual([...seen].sort(),[...EPISODE_CODES].sort());
  for(const code of EPISODE_CODES){
    assert.match(code,CODE_PATTERN);
    assert.ok(!RETRYABLE_CODES.includes(code),code);
  }
});

test('EG-28: the module is not wired and has no dependency, clock or random source',()=>{
  assert.equal(EPISODE_GATE_VERSION,null);
  assert.deepEqual(Object.keys(gateModule).sort(),['EPISODE_CODES','EPISODE_GATE_MODULE_VERSION','EPISODE_PARTS','EPISODE_RULE_FLOOR','EPISODE_RULE_KEYS',
    'EPISODE_RULE_VERSION_KEY','evaluateEpisodeGate']);
  const read=path=>fs.readFileSync(new URL('../'+path,import.meta.url),'utf8');
  const library=fs.readdirSync(new URL('../src/quant-library/',import.meta.url)).filter(name=>name.endsWith('.js')&&name!=='episode-gate.js');
  assert.ok(library.includes('package-gates.js'));
  for(const path of [...library.map(name=>'src/quant-library/'+name),'src/postgres/quant-library.js','src/postgres/quant-research.js','src/quant-research/runtime-engine-files.js'])
    assert.ok(!read(path).includes('episode-gate.js'),path);
  const source=read('src/quant-library/episode-gate.js');
  assert.doesNotMatch(source,/^\s*import\b|\bimport\s*\(/m);
  for(const forbidden of ['Date','Math.random','process.','require(','fetch('])assert.ok(!source.includes(forbidden),forbidden);
});

test('EG-29: failed_exits counts the rejected exits of an open entry and changes no verdict',()=>{
  const plain=evaluate(base());
  const exitAt=(bar,ref)=>subject=>reject(subject,bar,'EXIT',{entry_ref:ref});
  const one=evaluate(base([],[],exitAt(11,'t10')));
  assert.deepEqual(one,{...plain,failed_exits:1});
  assert.equal(one.pass,true);
  assert.deepEqual(evaluate(base([],[],s=>{exitAt(11,'t10')(s);exitAt(11,'t10')(s);})),{...plain,failed_exits:2});
  for(const [label,bar,ref] of [['after the entry closed',13,'t10'],['in the exit bar after the exit',12,'t10'],['before the entry',11,'t14'],
    ['an unknown reference',11,'unknown']])assert.deepEqual(evaluate(base([],[],exitAt(bar,ref))),plain,label);
  assert.deepEqual(evaluate(base([],[],s=>{reject(s,11,'BUY',{entry_ref:'t10'});})),plain,'a rejected BUY is no failed exit');
  const swapped=base([],[],s=>{const index=exitAt(12,'t10')(s),rows=s.trace.decisions.rows;[rows[index-1],rows[index]]=[rows[index],rows[index-1]];});
  assert.equal(evaluate(swapped).failed_exits,1,'the recorded order decides inside one bar');
  const partial=evaluate(base([[10,'BUY','p',2],[11,'EXIT','p',1],[13,'EXIT','p',1]],['t10'],exitAt(12,'p')));
  assert.deepEqual([partial.pass,partial.failed_exits],[true,1],'a rest after a partial exit is open');
  const noRules=evaluate(base([],[],s=>{s.run.contract.rules={...RULES};exitAt(11,'t10')(s);}));
  assert.deepEqual([[...noRules.codes],noRules.failed_exits],[[MISSING],1]);
});

test('EG-30: the last bar may reach the upper time limit and not pass it',()=>{
  const latest=253402300740000-109*MINUTE;
  const startAt=start=>base([],[],s=>{
    s.run.contract.dataset.start_time=start;
    for(const name of ['decisions','equity'])for(let index=0;index<s.trace[name].rows.length;index++)set(s,name,index,'time_ms',get(s,name,index,'time_ms')+start-START);
  });
  assert.deepEqual(evaluate(startAt(latest)),evaluate(base()));
  unjudged(startAt(latest+MINUTE),INPUT,'one minute later');
});
