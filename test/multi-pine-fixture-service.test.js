import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectSource} from '../src/pine-bridge/source.js';
import {reviewedInputs} from '../src/pine-bridge/input-review.js';
import {effectiveInputsHash,MultiPineFixtureService,retryPauseMs,RETRY_PAUSE_BASE_MS} from '../src/multi-pine/fixture-service.js';
import {RUN_STORE_MAX_RETRIES} from '../src/postgres/mp-run-store.js';

// F11 RS-5 (N1): the fixture service proves a member's effective inputs hash with its own copy of the recipe of reviewedInputs. This pure test ties that copy to the real
// producer: the analyses come from inspectSource and reviewedInputs (int, float, bool, time and string inputs), travel through JSON as a stored analysis does, and the hash
// of the service must equal the producer's effective_inputs_hash. A drift of either recipe fails here, not only in a database test.
const SOURCE=[
  '//@version=6','indicator("recipe")',
  'a = input.int(14, "A", minval=1, maxval=100)','b = input.float(1.5, "B")','c = input.bool(true, "C")',
  'd = input.time(timestamp("2024-01-01"), "D")','e = input.string("Any", "E", options=["Any","All"])','plot(close)',''].join('\n');
const OWNER='fixture-reviewer';

function review(values) {
  const analysis=inspectSource(SOURCE);
  const byVariable=Object.fromEntries(analysis.inputs.map(input=>[input.pine_variable,input.input_id]));
  const map=Object.fromEntries(Object.entries(values).map(([variable,value])=>[byVariable[variable],value]));
  return reviewedInputs(analysis,map,{source_hash:analysis.source_hash,confirmed:true},OWNER);
}
const roundTrip=value=>JSON.parse(JSON.stringify(value));

test('effectiveInputsHash equals the effective_inputs_hash of the real producer for int, float, bool, time and string inputs, after a JSON round trip',()=>{
  const cases=[
    {a:21,b:2.25,c:false,d:1700000000000,e:'All'},
    {a:14,b:1.5,c:true,d:1704067200000,e:'Any'},
    {a:1,b:0.1,c:true,d:0,e:'Any'},
    {a:100,b:-3.5e-7,c:false,d:-86400000,e:'All'},
    {a:50,b:123456.789,c:true,d:Number.MAX_SAFE_INTEGER,e:''}];
  const seen=new Set();
  for(const values of cases) {
    const produced=review(values);
    assert.deepEqual(new Set(produced.inputs.map(input=>input.type)),new Set(['int','float','bool','time','string']),'every input type is covered');
    assert.match(produced.effective_inputs_hash,/^[0-9a-f]{64}$/);
    const stored=roundTrip(produced);
    assert.equal(effectiveInputsHash(stored),stored.effective_inputs_hash,JSON.stringify(values));
    assert.equal(effectiveInputsHash(produced),produced.effective_inputs_hash);
    assert.equal(stored.effective_input_review.effective_inputs_hash,stored.effective_inputs_hash,'the review record carries the same hash');
    seen.add(stored.effective_inputs_hash);
  }
  assert.equal(seen.size,cases.length,'different effective inputs give different hashes');
});

test('effectiveInputsHash names the inputs it hashes: a changed value, a changed type of value or a hash that names other inputs no longer matches',()=>{
  const stored=roundTrip(review({a:21,b:2.25,c:false,d:1700000000000,e:'All'}));
  for(const [index,value] of [[0,22],[1,2.5],[2,true],[3,1700000000001],[4,'Any'],[0,'21']]) {
    const changed=roundTrip(stored);
    changed.inputs[index].effective_value=value;
    assert.notEqual(effectiveInputsHash(changed),stored.effective_inputs_hash,'input '+index+' = '+JSON.stringify(value));
  }
  // the declared default is not the effective value: only effective_value enters the recipe
  const other=roundTrip(stored);
  other.inputs[0].default=99;
  assert.equal(effectiveInputsHash(other),stored.effective_inputs_hash);
  // an analysis without inputs is not a hashable analysis
  assert.throws(()=>effectiveInputsHash({}),TypeError);
});

// The T2 retry loop against a competitor whose commit is not finished yet. A fake db plays the competitor on a virtual clock that only the injected pause advances, so this test needs no
// database and no timer. The first SERIALIZABLE transaction is T1 (it loads a set); every later one is a T2 attempt, which fails until the competitor has committed.
function retryWorld({commitMs=0,code='40001'}={}) {
  const log=[],pauses=[];
  let now=0,open=false,serializable=0;
  const db={
    get isTransaction(){return open;},
    query:async sql=>{assert.match(sql,/idempotency_key=\$3/);log.push('lookup');return {rows:[]};},
    transaction:async(fn,options)=>{
      assert.equal(options.isolation,'SERIALIZABLE');
      serializable++;
      if(serializable===1){log.push('T1');return {ok:true,action:'LOAD',member_set:{}};}
      log.push('T2');open=true;
      try {
        if(now<commitMs)throw Object.assign(new Error('injected '+code+' failure'),{code,attempt:serializable-1});
        return ADMITTED;
      } finally {open=false;}
    }};
  const store={db,ownsBot:async()=>true,userById:async()=>({status:'ACTIVE'}),paperAccounts:async()=>[]};
  const config={db,store,readBotState:async()=>({}),clock:()=>1790000000000,engineHash:'a'.repeat(64),supported_source_hash:'b'.repeat(64),
    pause:async ms=>{assert.equal(db.isTransaction,false,'no transaction is open during the wait');log.push('pause');pauses.push(ms);now+=ms;}};
  return {service:new MultiPineFixtureService(config),config,log,pauses};
}
const ADMITTED={ok:true,action:'ADMIT',run:{run_id:'run-1',contract_hash:'c'.repeat(64),status:'ADMITTED',owner_recommendation_ready:false}};
const RETRY_INPUT={owner_id:'owner-1',bot_id:'owner-1',fixture:true,idempotency_key:'retry-pause-key-1',member_deployments:[],bridge_domains:{},dataset:{},budget:{},seed:1};

test('T2 retry pause: a competitor that is still committing does not use the tries up; each retry waits within its bounds, outside any transaction, before it looks the key up',async()=>{
  // no conflict, no wait
  const quiet=retryWorld();
  assert.deepEqual(await quiet.service.admit(RETRY_INPUT),ADMITTED);
  assert.deepEqual(quiet.log,['lookup','T1','T2']);
  // The competitor needs 120 ms to commit: the first wait (at most 100 ms) is too short, the first two (at least 150 ms) are enough. Without the wait all four attempts fall inside
  // the 120 ms and the 40001 reaches the caller.
  const racing=retryWorld({commitMs:120});
  assert.deepEqual(await racing.service.admit(RETRY_INPUT),ADMITTED);
  assert.deepEqual(racing.log,['lookup','T1','T2','pause','lookup','T2','pause','lookup','T2']);
  // the bound stays: three retries with one wait each, no wait after the last failure, and the last database error reaches the caller
  for(const code of ['40001','40P01']) {
    const stuck=retryWorld({commitMs:Infinity,code});
    await assert.rejects(stuck.service.admit(RETRY_INPUT),{code,attempt:1+RUN_STORE_MAX_RETRIES});
    assert.deepEqual(stuck.log,['lookup','T1','T2',...Array.from({length:RUN_STORE_MAX_RETRIES},()=>['pause','lookup','T2']).flat()]);
    assert.equal(stuck.pauses.length,RUN_STORE_MAX_RETRIES);
    stuck.pauses.forEach((ms,i)=>assert.ok(ms>=RETRY_PAUSE_BASE_MS*2**i&&ms<=RETRY_PAUSE_BASE_MS*2**(i+1),'wait '+(i+1)+': '+ms));
  }
  // an error that is not a lost race is not retried, so nothing waits
  const broken=retryWorld({commitMs:Infinity,code:'XX000'});
  await assert.rejects(broken.service.admit(RETRY_INPUT),{code:'XX000'});
  assert.deepEqual(broken.log,['lookup','T1','T2']);
  // the bounds of each wait, and the type check of the injected one
  assert.deepEqual([1,2,3].map(tries=>[retryPauseMs(tries,()=>0),retryPauseMs(tries,()=>0.999999)]),[[50,100],[100,200],[200,400]]);
  assert.throws(()=>new MultiPineFixtureService({...quiet.config,pause:'x'}),TypeError);
  assert.ok(new MultiPineFixtureService({...quiet.config,pause:undefined}),'the wait defaults to a timer');
});
