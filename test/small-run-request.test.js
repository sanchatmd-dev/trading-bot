// Small research run: the parameter builder and the text of the server program. No release folder, no database.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {buildSmallRunInput,checkSmallRunInput,smallRunArgument,SMALL_RUN_MODES,SMALL_RUN_TEMPLATE,
  SMALL_RUN_REQUEST} from '../tools/small-run/request.mjs';
import {SMALL_RUN_LIBRARY,SMALL_RUN_MAIN,SMALL_RUN_PROGRAM,buildSmallRunProgram} from '../tools/small-run/submit-source.mjs';

const HASH='a'.repeat(64),ENGINE='b'.repeat(64),KEY='small-run-key-1';
const REPORT_KEYS=['bars','confirmed_by_read','contract_hash','counts_after','counts_before','elapsed_ms','engine_hash',
  'foundation_status','input_lock_hash','job_status','mode','ok','outcome','refusal','retries','run_id','sqlstate','version'];
const invalid={code:'SMALL_RUN_INPUT_INVALID'};
const plan=()=>buildSmallRunInput({mode:'PLAN',requestKey:KEY,engineHash:ENGINE});

test('the builder holds the fixed values of the request sheet',()=>{
  assert.deepEqual(SMALL_RUN_MODES,['PLAN','SUBMIT','READ','CANCEL']);
  assert.deepEqual(plan(),{mode:'PLAN',request_key:KEY,contract_hash:null,engine_hash:ENGINE,
    template:{start_time:Date.UTC(2026,8,27,17,31),end_time:Date.UTC(2026,9,2,7,30),warmup_bars:3250,budget:21,
      seed:20261002,source_hash:'0be2c64c85ea2c7ef15b00b3bc1d73df1b9ee140398ef2a23a7858209999f01a',
      input_lock_hash:'9db0f7723ecff6d05ce9c618b1a5798039d2081c83c698a8b3c9c51f3a1cb184',contract_hash:null},
    request:{start_time:Date.UTC(2026,8,27,17,31),end_time:Date.UTC(2026,9,1,9,0),warmup_bars:3250,budget:21,
      seed:20261002,deadline_seconds:900}});
  // 5,250 one-minute bars, of which 2,000 follow the warm-up.
  assert.equal((SMALL_RUN_REQUEST.end_time-SMALL_RUN_REQUEST.start_time)/60000+1,5250);
  assert.ok(Object.isFrozen(SMALL_RUN_TEMPLATE)&&Object.isFrozen(SMALL_RUN_REQUEST));
  const submit=buildSmallRunInput({mode:'SUBMIT',requestKey:KEY,engineHash:ENGINE,contractHash:HASH,templateContractHash:HASH});
  assert.equal(submit.contract_hash,HASH);assert.equal(submit.template.contract_hash,HASH);
  for(const mode of ['READ','CANCEL'])
    assert.deepEqual(buildSmallRunInput({mode,requestKey:KEY,contractHash:HASH}),{mode,request_key:KEY,contract_hash:HASH});
});

test('the argument is one JSON text within 4,096 bytes',()=>{
  const text=smallRunArgument(plan());
  assert.deepEqual(JSON.parse(text),plan());
  assert.ok(Buffer.byteLength(text)<=4096);
});

test('every other shape of the input is refused',()=>{
  // Control: the unchanged inputs pass.
  assert.ok(checkSmallRunInput(plan()));
  const changes={
    'an extra key':value=>{value.extra=1;},
    // Only the start test knows this key, and it takes it out before this check.
    'the key of the start test':value=>{value.kept={locks:0,temps:0,records:0,pendingBytes:0};},
    'a private value':value=>{value.owner_id='x';},
    'a missing key':value=>{delete value.engine_hash;},
    'an unknown mode':value=>{value.mode='ENQUEUE';},
    'a short request key':value=>{value.request_key='short';},
    'a request key with a space':value=>{value.request_key='small run key';},
    'a long request key':value=>{value.request_key='k'.repeat(129);},
    'a contract hash that is no hash':value=>{value.contract_hash='abc';},
    'a missing contract hash':value=>{delete value.contract_hash;},
    'no engine hash':value=>{value.engine_hash=null;},
    'a template key too many':value=>{value.template.bot_id='x';},
    'a request key too few':value=>{delete value.request.seed;},
    'a number as text':value=>{value.request.budget='21';},
    'a negative number':value=>{value.template.seed=-1;},
    'a shorter deadline':value=>{value.request.deadline_seconds=60;},
    'a deadline one second short':value=>{value.request.deadline_seconds=899;},
    'a longer deadline':value=>{value.request.deadline_seconds=901;},
    'a deadline as text':value=>{value.request.deadline_seconds='900';},
    'no script hash':value=>{value.template.source_hash=null;},
    'a bad lock hash':value=>{value.template.input_lock_hash='z'.repeat(64);},
    'a bad template contract hash':value=>{value.template.contract_hash=1;}
  };
  for(const [label,change] of Object.entries(changes)){
    const value=plan();change(value);
    assert.throws(()=>checkSmallRunInput(value),invalid,label);
  }
  for(const value of [null,[],'PLAN',1])assert.throws(()=>checkSmallRunInput(value),invalid);
  for(const mode of ['SUBMIT','READ','CANCEL'])
    assert.throws(()=>buildSmallRunInput({mode,requestKey:KEY,engineHash:ENGINE}),invalid,mode+' needs the pinned hash');
  assert.throws(()=>checkSmallRunInput({mode:'READ',request_key:KEY,contract_hash:HASH,engine_hash:ENGINE}),invalid);
});

test('the program text is complete in itself and imports node built-ins only',()=>{
  const text=SMALL_RUN_PROGRAM;
  assert.equal(text,SMALL_RUN_LIBRARY+SMALL_RUN_MAIN);
  assert.equal(SMALL_RUN_MAIN,'await runSmallRunProgram();\n');
  assert.ok(!SMALL_RUN_LIBRARY.includes(SMALL_RUN_MAIN.trim()),'the library has no main call');
  const statics=[...text.matchAll(/^\s*import\s[^(]*?from\s+'([^']+)'/gm)].map(match=>match[1]);
  assert.deepEqual(statics,['node:fs']);
  const dynamic=[...text.matchAll(/\bimport\(([^)]*)\)/g)].map(match=>match[1]);
  assert.ok(dynamic.length>=9);
  for(const specifier of dynamic)assert.match(specifier,/^'\.\/src\/[a-z0-9/.-]+\.js'$/);
  assert.ok(!/\brequire\(|\bexport\s/.test(text));
  for(const hole of ['${','`','__','TODO','\r'])assert.ok(!text.includes(hole),'left in the text: '+JSON.stringify(hole));
  assert.ok(text.includes('function checkSmallRunInput(value){'),'the server applies the same input rule');
  assert.ok(text.includes('    throw PLAN_ROLLBACK;\n'));
  // The fixed limits of C5, C7 and C8. The database tests use shorter ones only through the run function.
  assert.ok(text.includes('const LOCK_TIMEOUT_MS=1000;\n'));
  assert.ok(text.includes('const LIMITS={lockWaitMs:500,lockTotalMs:30000,cancelLockTotalMs:120000,cancelFinalMs:120000,pollMs:1000,\n'+
    ' processMs:{PLAN:90000,SUBMIT:120000,READ:60000,CANCEL:300000}};\n'));
  assert.ok(text.includes("LOCK TABLE quant_foundation_scheduler IN EXCLUSIVE MODE"));
  assert.ok(!/UPDATE\s+quant_foundation_scheduler|INSERT|DELETE\s+FROM/.test(text),'no write of its own');
  assert.ok(!/writeFile|appendFile|createWriteStream/.test(text),'no file is written');
});

test('the test script hash is the one constant a caller can set',()=>{
  assert.equal(buildSmallRunProgram(),SMALL_RUN_PROGRAM);
  assert.ok(SMALL_RUN_PROGRAM.includes('const ACCEPTED_SOURCE_HASH=null;\n'));
  const changed=buildSmallRunProgram({testSourceHash:HASH});
  assert.equal(changed,SMALL_RUN_PROGRAM.replace('const ACCEPTED_SOURCE_HASH=null;',"const ACCEPTED_SOURCE_HASH='"+HASH+"';"));
  assert.notEqual(changed,SMALL_RUN_PROGRAM);
  for(const bad of ["x';process.exit()//",'',1,HASH.toUpperCase()])
    assert.throws(()=>buildSmallRunProgram({testSourceHash:bad}),/Invalid test script hash/);
});

async function node(args,text,{cwd,env}={}){
  const child=spawn(process.execPath,args,{cwd,env,stdio:['pipe','pipe','pipe'],windowsHide:true});
  let stdout='',stderr='';
  child.stdout.on('data',chunk=>{stdout+=chunk;});
  child.stderr.on('data',chunk=>{stderr+=chunk;});
  child.stdin.on('error',()=>{});
  const done=new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  child.stdin.end(text);
  return {code:await done,stdout,stderr};
}

test('node accepts the program text as a module',async()=>{
  const good=await node(['--input-type=module','--check','-'],SMALL_RUN_PROGRAM);
  assert.equal(good.code,0,good.stderr);
  // Control: the check does see a broken text.
  assert.notEqual((await node(['--input-type=module','--check','-'],SMALL_RUN_PROGRAM+'(')).code,0);
});

test('the reporter gives one line before any release module is loaded',async()=>{
  // An empty folder stands for a release without its modules.
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-empty-'));
  try{
    const env={...process.env,PINE_BRIDGE_ENV:'staging',PAPER_TRADING:'true',QUANT_RESEARCH_ENABLED:'1',
      QUANT_RESEARCH_FOUNDATION_ENABLED:'1',DATABASE_URL:'postgres://private-marker@127.0.0.1:1/none',
      QUANT_STORAGE_LIMITS_FILE:'private-marker',QUANT_RESEARCH_DATASET_ROOT:'private-marker'};
    delete env.NODE_TEST_CONTEXT;delete env.NODE_OPTIONS;
    const read=buildSmallRunInput({mode:'READ',requestKey:KEY,contractHash:HASH});
    const cases=[
      ['not JSON','{',env,2,null,'SMALL_RUN_INPUT_INVALID'],
      ['too long',JSON.stringify(plan())+' '.repeat(4096),env,2,null,'SMALL_RUN_INPUT_INVALID'],
      ['an extra key',JSON.stringify({...plan(),extra:1}),env,2,'PLAN','SMALL_RUN_INPUT_INVALID'],
      ['an extra key in READ',JSON.stringify({...read,extra:1}),env,3,'READ','SMALL_RUN_INPUT_INVALID'],
      ['a missing setting',smallRunArgument(plan()),{...env,DATABASE_URL:''},2,'PLAN','SMALL_RUN_ENVIRONMENT'],
      ['production settings',smallRunArgument(plan()),{...env,PINE_BRIDGE_ENV:'production'},2,'PLAN','SMALL_RUN_ENVIRONMENT'],
      // The settings of closed research, as the stopped worker holds them before RUN.
      ['closed research settings',smallRunArgument(plan()),{...env,QUANT_RESEARCH_ENABLED:'0'},2,'PLAN','SMALL_RUN_ENVIRONMENT'],
      ['a missing setting in READ',smallRunArgument(read),{...env,DATABASE_URL:''},3,'READ','SMALL_RUN_ENVIRONMENT'],
      ['a release without modules',smallRunArgument(plan()),env,2,'PLAN','SMALL_RUN_FAILED']
    ];
    for(const [label,argument,settings,exit,mode,refusal] of cases){
      const result=await node(['--input-type=module','-',argument],SMALL_RUN_PROGRAM,{cwd:folder,env:settings});
      const lines=result.stdout.split('\n').filter(Boolean);
      assert.equal(lines.length,1,label+': '+result.stderr);
      const report=JSON.parse(lines[0]);
      assert.deepEqual(Object.keys(report).sort(),REPORT_KEYS,label);
      assert.deepEqual([result.code,report.mode,report.refusal,report.ok,report.outcome],
        [exit,mode,refusal,false,exit===2?'REFUSED':'UNKNOWN'],label);
      assert.ok(!(result.stdout+result.stderr).includes('private-marker'),label);
      assert.ok(!result.stdout.includes(folder),label);
    }
    assert.deepEqual(await fs.readdir(folder),[],'no file was written');
  }finally{await fs.rm(folder,{recursive:true,force:true});}
});
