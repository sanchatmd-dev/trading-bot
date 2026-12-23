// Linux rehearsal of the small research run: the result lines, the workflow and the pure parts of the world.
// No release folder, no database, no systemd.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {CODES,KEYS,STEPS_A,barValue,cleanValue,code,coldValue,faultValue,formatLines,judgeKept,judgeStart,keptValue,
  majorsValue,planValue,refuseValue,runnerValue,slowestWarm,sourceValue,startFileFor,startValue,statusValue,tryGroup,
  valuePattern} from '../tools/small-run/rehearsal/lines.mjs';
import {HEALTH_LIMITS,MARKER,capacityPolicy,deviceNumbers,diskDevice,environmentText,ioControls,keptArgument,
  payloadProgram,planArgument,pythonPath,startHealthPage,storageNames,unitText,writeKeptLeftovers,writeStandIn,
  writeStartFiles,writeWorldConfig} from '../tools/small-run/rehearsal/world.mjs';
import {checkSmallRunInput} from '../tools/small-run/request.mjs';
import {SMALL_RUN_START_LIBRARY} from '../tools/small-run/start-test-source.mjs';
import {validateCapacityPolicy} from '../src/quant-research/capacity-contract.js';
import {validateIoControls} from '../src/quant-research/io-controls.js';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const text=async relative=>(await fs.readFile(path.join(root,relative),'utf8')).replace(/\r\n/g,'\n');
const WORKFLOW='.github/workflows/small-run-rehearsal.yml';
const DRIVER='tools/small-run/rehearsal/run.mjs';

const entry=(n,extra={})=>({n,ok:true,code:null,ready_ms:900,row_ms:400,block_ms:2100,cpu_ms:1500,throttled_ms:700,
  read_bytes:15*1024*1024,write_bytes:8192,processes:1,...extra});
const report=(extra={})=>({version:'small-run-start-v1',ok:true,outcome:'STARTED',refusal:null,
  tries:[entry(1),entry(2),entry(3)],...extra});
const refused=(refusal,tries,extra={})=>report({ok:false,outcome:'REFUSED',refusal,...(tries?{tries}:{}),...extra});

test('a stage that reached nothing still has every key with NA',()=>{
  for(const [stage,keys] of Object.entries(KEYS)){
    const {text:file,invalid}=formatLines(stage,{});
    assert.deepEqual(invalid,[]);
    assert.equal(file,keys.map(([key])=>key+'=NA\n').join(''));
  }
  assert.deepEqual([KEYS.A.length,KEYS.B.length,KEYS.C.length],[12,11,9]);
  for(const stage of ['A','B','C'])assert.deepEqual(KEYS[stage].at(-1),['RH_'+stage+'_FAULT',900]);
});

test('a value without the public form is marked and never written',()=>{
  const {text:file,invalid}=formatLines('A',{RH_A_PLAN:'a b',RH_A_RUNNER:'x'.repeat(81),RH_A_SOURCE:'ok',
    RH_A_OTHER:'1'});
  assert.deepEqual(invalid,['RH_A_OTHER','RH_A_RUNNER','RH_A_PLAN']);
  assert.match(file,/^RH_A_PLAN=INVALID$/m);
  assert.doesNotMatch(file,/a b|xxxx/);
});

test('the longest values of stage A stay inside their limits',()=>{
  const longest=CODES.reduce((a,b)=>a.length>=b.length?a:b);
  const big=n=>entry(n,{ok:false,code:longest,ready_ms:99999,row_ms:99999,block_ms:99999,cpu_ms:99999,
    throttled_ms:99999,read_bytes:2**33,write_bytes:2**33,processes:99});
  const three=startValue({refusal:'SMALL_RUN_START_BLOCK_SLOW',tries:[big(1),big(2),big(3)]});
  const values={
    RH_A_MAJORS:majorsValue({node:'24.11.1',systemd:'255',python:'Python 3.12.3\n',pg:'16.11 (Debian)',
      kernel:'6.14.0-1014-azure'}),
    RH_A_STATUS:statusValue({step:'START_COLD',result:'SMALL_RUN_START_STOP_UNPROVEN',file:'S'}),
    RH_A_RUNNER:runnerValue({controllers:['cpu','io','memory','pids'],ext4:true,part:true}),
    RH_A_SOURCE:sourceValue({head:false,tree:false,status:false,pyc:999,packagePyc:999999,bare:false,
      packaged:false}),
    RH_A_PLAN:planValue({plans:5,hashEqual:false,countsEqual:false,bars:5250}),
    RH_A_S:coldValue(three,{tries:[big(1)]}),RH_A_N:three,RH_A_C:three,
    RH_A_CLEAN:cleanValue({store:false,units:999,rows:false,source:false,cacheEmpty:false}),
    RH_A_REFUSE:refuseValue({module:255,args:255,path:255}),
    RH_A_KEPT:keptValue({without:{exit:255,report:{refusal:longest,tries:[1,2,3]}},
      kept:{exit:255,report:{refusal:longest,tries:[1,2,3]}}}),
    RH_A_FAULT:faultValue({step:'START_S',name:'Error',code:'X',message:'m '.repeat(900),log:['y '.repeat(500)]})
  };
  assert.deepEqual(formatLines('A',values).invalid,[]);
  assert.equal(values.RH_A_MAJORS,'NODE:24.11,SYSTEMD:255,PY:3.12,PG:16.11,KERNEL:6.14');
  assert.equal(values.RH_A_RUNNER,'IO:1,CPU:1,MEM:1,PIDS:1,FS:EXT4,PART:1');
});

test('unreached parts of a value are NA',()=>{
  assert.equal(majorsValue(),'NODE:NA,SYSTEMD:NA,PY:NA,PG:NA,KERNEL:NA');
  assert.equal(runnerValue(),'IO:NA,CPU:NA,MEM:NA,PIDS:NA,FS:NA,PART:NA');
  assert.equal(sourceValue(),'HEAD:NA,TREE:NA,STATUS:NA,PYC:NA,PYC_PKG:NA,PYD_BARE:NA,PYD_PKG:NA');
  assert.equal(planValue(),'P:NA,HASH:NA,COUNTS:NA,BARS:NA');
  assert.equal(cleanValue(),'STORE:NA,UNITS:NA,ROWS:NA,SOURCE:NA,CACHE_N:NA');
  assert.equal(refuseValue(),'MODULE:NA,ARGS:NA,PATH:NA');
  assert.equal(keptValue(),'WITHOUT:NA,WITH:NA');
  assert.equal(startValue(null),'NA');
  assert.equal(coldValue('NA',null),'NA,NA');
  assert.equal(tryGroup(1,{ok:false,code:null}),'1:NA:NA:NA:NA:NA:NA:NA:NA');
});

test('a group holds the try in the fixed order and only listed codes',()=>{
  assert.equal(tryGroup(2,entry(2)),'2:OK:900:400:2100:1500:700:15360:1');
  assert.equal(tryGroup(1,entry(1,{ok:false,code:'QUANT_IO_GATE_FAILED',ready_ms:null,read_bytes:null})),
    '1:QUANT_IO_GATE_FAILED:NA:400:2100:1500:700:NA:1');
  assert.equal(code('/home/runner secret'),'OTHER');
  assert.equal(statusValue({step:'/tmp',result:'/tmp'}),'FAIL,OTHER,OTHER,FILE:NA');
  assert.equal(statusValue({step:'DONE',result:'NONE',file:'C'}),'PASS,DONE,NONE,FILE:C');
  assert.equal(coldValue('A',report()),'A,4:OK:900:400:2100:1500:700:15360:1');
  // The line says whether the start test itself met its time bars.
  assert.match(startValue(report()),/^BAR:OK,1:OK:.*,3:OK:/);
  assert.equal(barValue(refused('SMALL_RUN_START_READY_SLOW')),'BAR:READY');
  assert.equal(barValue(refused('SMALL_RUN_START_BLOCK_SLOW')),'BAR:BLOCK');
  assert.equal(barValue(refused('SMALL_RUN_START_GATE')),'BAR:NA');
});

test('a value of the warm tries of S that was never seen fails the stage',()=>{
  const run=(value,exit)=>({report:value,exit,timedOut:false});
  for(const name of ['ready_ms','row_ms','block_ms','cpu_ms','read_bytes','write_bytes','processes'])
    for(const at of [1,2]){
      const tries=[entry(1),entry(2),entry(3)];
      tries[at]={...tries[at],[name]:null};
      const good=report({tries}),slow=refused('SMALL_RUN_START_READY_SLOW',tries);
      assert.equal(judgeStart(run(good,0),'S'),'MEASUREMENT_MISSING',name);
      assert.equal(judgeStart(run(slow,2),'S'),'MEASUREMENT_MISSING',name);
      for(const other of ['N','C','COLD'])assert.equal(judgeStart(run(slow,2),other),'NONE',name);
    }
  // The first try and the throttled time may be missing.
  const tries=[entry(1,{ready_ms:null,cpu_ms:null}),entry(2,{throttled_ms:null}),entry(3)];
  assert.equal(judgeStart(run(report({tries}),0),'S'),'NONE');
  assert.equal(judgeStart(run(refused('SMALL_RUN_START_BLOCK_SLOW',[entry(1)]),2),'S'),'MEASUREMENT_MISSING');
  assert.ok(CODES.includes('MEASUREMENT_MISSING'));
});

test('the input for a run of the evaluator outside a unit comes from the text of the start test',async()=>{
  const program=payloadProgram('e'.repeat(64));
  assert.ok(program.includes(SMALL_RUN_START_LIBRARY));
  assert.ok(!program.includes('await runSmallRunStartProgram();'));
  assert.match(program,/startPayload\(held,await startModules\(\)\)/);
  const checked=await new Promise(resolve=>{
    const child=spawn(process.execPath,['--input-type=module','--check','-'],{stdio:['pipe','ignore','pipe']});
    let stderr='';
    child.stderr.on('data',data=>{stderr+=data;});
    child.on('close',status=>resolve({status,stderr}));
    child.stdin.end(program);
  });
  assert.deepEqual(checked,{status:0,stderr:''});
});

test('every refusal of the start test is a listed code, and every step name is listed',async()=>{
  const refusals=new Set(SMALL_RUN_START_LIBRARY.match(/SMALL_RUN_(START_)?[A-Z_]{3,}/g));
  refusals.delete('SMALL_RUN_START_');
  assert.ok(refusals.size>=12);
  for(const refusal of refusals)assert.ok(CODES.includes(refusal),refusal);
  const driver=await text(DRIVER);
  for(const [,name] of driver.matchAll(/(?:failure|must)\('([A-Z0-9_]+)'/g))assert.ok(CODES.includes(name),name);
  for(const [,name] of driver.matchAll(/begin\('([A-Z0-9_]+)'\)/g))assert.ok(STEPS_A.includes(name),name);
  for(const name of ['START_S','START_N','START_C','START_COLD'])assert.ok(STEPS_A.includes(name),name);
});

test('the rule of each run of the start test',()=>{
  const run=(value,exit,extra={})=>({report:value,exit,timedOut:false,...extra});
  for(const name of ['S','N','C','COLD'])assert.equal(judgeStart(run(report(),0),name),'NONE');
  for(const refusal of ['SMALL_RUN_START_READY_SLOW','SMALL_RUN_START_BLOCK_SLOW'])
    for(const name of ['S','N','C','COLD'])assert.equal(judgeStart(run(refused(refusal),2),name),'NONE');
  const gate=refused('SMALL_RUN_START_GATE');
  assert.equal(judgeStart(run(gate,2),'S'),'SMALL_RUN_START_GATE');
  for(const name of ['N','C','COLD'])assert.equal(judgeStart(run(gate,2),name),'NONE');
  const late=refused('SMALL_RUN_START_PROCESS',[entry(1),entry(2,{ok:false,code:'EVALUATION_TIMED_OUT'})]);
  assert.equal(judgeStart(run(late,2),'S'),'SMALL_RUN_START_PROCESS');
  assert.equal(judgeStart(run(late,2),'COLD'),'NONE');
  const broken=refused('SMALL_RUN_START_PROCESS',[entry(1,{ok:false,code:'EVALUATION_FAILED'})]);
  assert.equal(judgeStart(run(broken,2),'N'),'SMALL_RUN_START_PROCESS');
  // A slow result or a missed gate with an unknown end state is never a measurement.
  const left=report({ok:false,outcome:'UNKNOWN',refusal:'SMALL_RUN_START_LEFTOVER'});
  assert.equal(judgeStart(run(left,3),'N'),'SMALL_RUN_START_LEFTOVER');
  assert.equal(judgeStart(run(report({ok:false,outcome:'UNKNOWN',refusal:'SMALL_RUN_START_GATE'}),3),'N'),
    'SMALL_RUN_START_GATE');
  assert.equal(judgeStart(run(report(),2),'S'),'EXIT_MISMATCH');
  assert.equal(judgeStart(run(gate,0),'N'),'EXIT_MISMATCH');
  assert.equal(judgeStart(run(report({ok:false}),0),'S'),'EXIT_MISMATCH');
  assert.equal(judgeStart(run(null,1),'S'),'NO_OUTPUT');
  assert.equal(judgeStart(run(report(),0,{timedOut:true}),'S'),'PROGRAM_TIMEOUT');
  assert.equal(judgeStart(run({ok:true},0),'S'),'BAD_OUTPUT');
  assert.equal(judgeStart(run(report({tries:[entry(1)]}),0),'S'),'BAD_OUTPUT');
});

test('with leftovers the run without kept refuses and the run with kept starts',()=>{
  const word=name=>'Error: small-run-start '+name+'\n';
  const run=(value,exit,stderr=word('STORAGE_CONTENT'))=>({report:value,exit,timedOut:false,stderr});
  const unclean=refused('SMALL_RUN_START_NOT_CLEAN',[]),started=report();
  assert.equal(judgeKept(run(unclean,2),false),'NONE');
  // The same code with another check is not the refusal of the leftovers.
  for(const stderr of [word('UNIT_LIST'),word('UNIT_REFUSED'),word('STORAGE_READ'),''])
    assert.equal(judgeKept(run(unclean,2,stderr),false),'KEPT_NOT_REFUSED',stderr);
  assert.equal(judgeKept(run(started,0),true),'NONE');
  assert.equal(judgeKept(run(started,0),false),'KEPT_NOT_REFUSED');
  assert.equal(judgeKept(run(refused('SMALL_RUN_START_NOT_CLEAN',[entry(1)]),2),false),'KEPT_NOT_REFUSED');
  assert.equal(judgeKept(run(refused('SMALL_RUN_START_ENVIRONMENT',[]),2),false),'SMALL_RUN_START_ENVIRONMENT');
  assert.equal(judgeKept(run(unclean,2),true),'SMALL_RUN_START_NOT_CLEAN');
  // With kept only a start passes: a slow result is not one.
  assert.equal(judgeKept(run(refused('SMALL_RUN_START_BLOCK_SLOW'),2),true),'SMALL_RUN_START_BLOCK_SLOW');
  assert.equal(judgeKept(run(report({tries:[entry(1)]}),0),true),'BAD_OUTPUT');
  assert.equal(judgeKept(run(unclean,0),false),'EXIT_MISMATCH');
  assert.equal(judgeKept(run(null,1),true),'NO_OUTPUT');
  assert.equal(judgeKept({...run(started,0),timedOut:true},true),'PROGRAM_TIMEOUT');
  assert.equal(keptValue({without:run(unclean,2),kept:run(started,0)}),
    'WITHOUT:2:SMALL_RUN_START_NOT_CLEAN:0,WITH:0:NONE:3');
  assert.equal(keptValue({without:run(unclean,2)}),'WITHOUT:2:SMALL_RUN_START_NOT_CLEAN:0,WITH:NA');
  assert.ok(CODES.includes('KEPT_NOT_REFUSED')&&STEPS_A.includes('KEPT'));
});

test('the leftovers of the rehearsal are named by their kept and are removed again',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-world-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  await fs.mkdir(path.join(folder,'.storage-reservations'));
  const before=storageNames(folder);
  const leftovers=writeKeptLeftovers(folder);
  assert.deepEqual(leftovers.kept,{locks:2,temps:0,records:1,pendingBytes:65536});
  const {names,records}=JSON.parse(storageNames(folder));
  assert.equal(records.length,1);
  assert.deepEqual(names.map(name=>name.replace(/[a-f0-9-]{36}$/,'ID')),
    ['.pending-ID','.storage-lock.new-ID','.storage-lock.old-ID']);
  const record=JSON.parse(await fs.readFile(path.join(folder,'.storage-reservations',records[0]),'utf8'));
  assert.deepEqual([record.pendingName,record.diskBytes,record.tempBytes,record.purpose],[names[0],65536,65536,undefined]);
  assert.equal((await fs.stat(path.join(folder,names[0],'chunk-00000.jsonl'))).size,65536);
  leftovers.remove();
  assert.equal(storageNames(folder),before);
  const argument=planArgument({engineHash:'b'.repeat(64),sourceHash:'c'.repeat(64),lockHash:'d'.repeat(64)},
    'rehearsal-key-1');
  assert.deepEqual(JSON.parse(keptArgument(argument,leftovers.kept)),{...JSON.parse(argument),kept:leftovers.kept});
});

test('leftovers that cannot be written completely leave no name behind',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-world-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  // Without the record folder the last write fails, after the folders and their files are there.
  assert.throws(()=>writeKeptLeftovers(folder),{code:'ENOENT'});
  assert.deepEqual(await fs.readdir(folder),[]);
});

test('the slowest warm block chooses the start file of the later stages',()=>{
  assert.equal(slowestWarm(report({tries:[entry(1,{block_ms:9000}),entry(2,{block_ms:2000}),entry(3,{block_ms:3000})]})),
    3000);
  assert.equal(slowestWarm(report({tries:[entry(1),entry(2)]})),null);
  assert.equal(slowestWarm(null),null);
  assert.deepEqual([startFileFor(5000),startFileFor(5001),startFileFor(null)],['S','C',null]);
});

test('the fault line names the step and holds only public characters',()=>{
  const line=faultValue({step:'PLAN',name:'Error',code:'PLAN_FAILED',message:'exit 2 sqlstate 42501',
    log:['Error: permission denied for table x','    at file:///home/runner/work/a.js:1:2']});
  assert.match(line,/^step_PLAN,Error,PLAN_FAILED,exit_2_sqlstate_42501,log,Error:_permission_denied/);
  assert.match(line,valuePattern(900));
  assert.ok(faultValue({step:'X',message:'z'.repeat(5000),log:Array(20).fill('q'.repeat(400))}).length<=900);
});

test('the workflow publishes exactly the keys of stage A, in two steps of at most ten lines',async()=>{
  const workflow=await text(WORKFLOW);
  const expected=KEYS.A.map(([key,cap])=>key+':'+cap).join(' ');
  const lists=[...workflow.matchAll(/^\s*set -- (RH_.*)$/gm)].map(match=>match[1]);
  assert.deepEqual(lists,[expected,expected]);
  const ranges=[...workflow.matchAll(/PUBLISH_FROM: '(\d+)'\n\s*PUBLISH_TO: '(\d+)'/g)]
    .map(match=>[Number(match[1]),Number(match[2])]);
  assert.deepEqual(ranges,[[1,10],[11,KEYS.A.length]]);
  for(const [from,to] of ranges)assert.ok(to-from+1<=10);
  assert.ok(workflow.includes('grep -qE "^${k}=[A-Za-z0-9_.,:/<>-]{1,${c}}\\$"'));
  assert.ok(workflow.includes('::notice title=SMALL_RUN_REHEARSAL ${k}::${line}'));
});

test('the workflow starts only on the working branch and pins the release',async()=>{
  const workflow=await text(WORKFLOW),driver=await text(DRIVER);
  assert.doesNotMatch(workflow,/\t/);
  assert.match(workflow,/^on:\n  push:\n    branches: \[codex\/fe2b-ci-local-fix\]\n    paths:\n      - tools\/small-run\/\*\*\n      - tools\/linux-soak\/lines\.mjs\n      - tools\/linux-soak\/classify\.mjs\n      - \.github\/workflows\/small-run-rehearsal\.yml\npermissions:\n  contents: read\n/m);
  assert.doesNotMatch(workflow,/pull_request|workflow_dispatch|upload-artifact|continue-on-error|secrets\./);
  assert.match(workflow,/\n  cancel-in-progress: true\n/);
  assert.match(workflow,/\n    timeout-minutes: 60\n/);
  const commit=driver.match(/RELEASE_COMMIT='([a-f0-9]{40})'/)[1];
  assert.equal(commit,'e57963548381768c038986ce1abcc7848f41c6d2');
  assert.match(driver,/RELEASE_TREE='8dc0cb066cea07012984485c8845196569f1cc4b'/);
  assert.ok(workflow.includes('ref: '+commit+'\n          path: release\n'));
  assert.equal(workflow.split('persist-credentials: false').length-1,2);
  // The user manager starts again after the delegation in every case.
  assert.ok(workflow.indexOf('Delegate=cpu io memory pids')<workflow.indexOf('sudo systemctl restart "user@$uid.service"'));
  assert.match(workflow,/steps\.stage_a\.outcome == 'skipped'/);
});

function drive(stage){
  return new Promise(resolve=>{
    const child=spawn(process.execPath,[path.join(root,DRIVER),stage],{stdio:['ignore','pipe','pipe'],timeout:30000});
    let stdout='',stderr='';
    child.stdout.on('data',data=>{stdout+=data;});
    child.stderr.on('data',data=>{stderr+=data;});
    child.on('close',status=>resolve({status,stdout,stderr}));
  });
}

test('stages B and C are not built yet',async()=>{
  for(const stage of ['B','C'])
    assert.deepEqual(await drive(stage),{status:1,stdout:'REHEARSAL NOT_BUILT\n',stderr:''});
});

test('the driver refuses another system than Linux',{skip:process.platform==='linux'},async()=>{
  assert.deepEqual(await drive('A'),{status:1,stdout:'REHEARSAL REFUSED NOT_LINUX\n',stderr:''});
});

/** A sysfs view of one disk with one partition. */
function view({dev=0x801n,partition=true,blockDevice=true,rdev=0x800n}={}){
  const disk='/sys/devices/pci0/block/sda';
  const files={[disk+'/dev']:'8:0\n',[disk+'/sda1/dev']:'8:1\n',[disk+'/sda1/partition']:'1\n'};
  return {statDev:()=>dev,realpath:target=>{
    if(target!=='/sys/dev/block/8:1'&&target!=='/sys/dev/block/8:0')throw new Error('ENOENT');
    return partition?disk+'/sda1':disk;
  },exists:target=>target in files,readText:target=>files[target],
  statNode:target=>{
    if(target!=='/dev/sda')throw new Error('ENOENT');
    return {isBlockDevice:()=>blockDevice,rdev};
  }};
}

test('the disk of the storage folder is the whole disk behind a partition',()=>{
  assert.equal(deviceNumbers(0x801n),'8:1');
  assert.equal(deviceNumbers(0x10302n),'259:2');
  assert.deepEqual(diskDevice('/x',view()),{device:'8:0',devicePath:'/dev/sda',part:true});
  assert.deepEqual(diskDevice('/x',view({dev:0x800n,partition:false})),
    {device:'8:0',devicePath:'/dev/sda',part:false});
  for(const change of [{blockDevice:false},{rdev:0x810n},{dev:0x2bn}])
    assert.throws(()=>diskDevice('/x',view(change)),{code:'DEVICE_UNKNOWN'});
});

test('the policy and limit files pass the validators of the product',()=>{
  const controls=ioControls({device:'8:0',devicePath:'/dev/sda'});
  assert.ok(validateIoControls(controls));
  assert.deepEqual([controls.main,controls.evaluator],
    [{readBytesPerSecond:524288,writeBytesPerSecond:524288},{readBytesPerSecond:524288,writeBytesPerSecond:524288}]);
  assert.equal(validateCapacityPolicy(capacityPolicy('a'.repeat(64))).environment,'staging');
  assert.equal(Object.keys(HEALTH_LIMITS).length,8);
});

/** A temporary folder, with forward slashes on every system. */
async function temporary(t){
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-world-'));
  t.after(async()=>{
    for(const name of await fs.readdir(folder,{recursive:true}))await fs.chmod(path.join(folder,name),0o700);
    await fs.rm(folder,{recursive:true,force:true});
  });
  return folder.replaceAll('\\','/');
}

test('the settings of the worker are the fixed list, with validated policy files',async t=>{
  const dir=await temporary(t);
  const {env,envFile}=await writeWorldConfig({dir,release:root.replaceAll('\\','/'),storageRoot:dir+'/storage',
    world:{databaseUrl:'postgresql://u:p@127.0.0.1:5432/db',sourceHash:'a'.repeat(64)},
    device:{device:'8:0',devicePath:'/dev/sda'},healthUrl:'http://127.0.0.1:1/healthz',
    runtime:{xdg:'/run/user/1001',bus:'unix:path=/run/user/1001/bus'},startFile:'/srv/start/python-S'});
  assert.deepEqual(Object.keys(env),['PINE_BRIDGE_ENV','PAPER_TRADING','QUANT_RESEARCH_ENABLED',
    'QUANT_RESEARCH_FOUNDATION_ENABLED','QUANT_PROFILE_V2_ENABLED','QUANT_PROFILE_V2_ENROLLMENT_ENABLED',
    'QUANT_PREFLIGHT_ENABLED','QUANT_FIXED_EVAL_ENABLED','DATABASE_URL','PG_POOL_SIZE','QUANT_RESEARCH_DATASET_ROOT',
    'QUANT_STORAGE_LIMITS_FILE','QUANT_HEALTH_LIMITS_FILE','QUANT_HEALTH_URL','QUANT_HEALTH_RECOVERY_FILE',
    'QUANT_IO_CONTROLS_FILE','QUANT_RECOVERY_POLICY_FILE','QUANT_CAPACITY_POLICY_FILE','QUANT_WORKER_UNIT',
    'XDG_RUNTIME_DIR','DBUS_SESSION_BUS_ADDRESS']);
  const flags=['QUANT_RESEARCH_ENABLED','QUANT_RESEARCH_FOUNDATION_ENABLED','QUANT_PROFILE_V2_ENABLED',
    'QUANT_PROFILE_V2_ENROLLMENT_ENABLED','QUANT_PREFLIGHT_ENABLED'];
  assert.equal(flags.map(name=>env[name]).join(),'1,1,1,0,0');
  const file=await fs.readFile(envFile,'utf8');
  assert.equal(file,environmentText({...env,QUANT_RESEARCH_PYTHON:'/srv/start/python-S'}));
  for(const name of ['QUANT_STORAGE_LIMITS_FILE','QUANT_HEALTH_LIMITS_FILE','QUANT_HEALTH_RECOVERY_FILE',
    'QUANT_IO_CONTROLS_FILE','QUANT_RECOVERY_POLICY_FILE','QUANT_CAPACITY_POLICY_FILE'])
    assert.ok(JSON.parse(await fs.readFile(env[name],'utf8')),name);
});

test('the three start files differ only in the cache line',{skip:process.platform==='win32'},async t=>{
  const dir=await temporary(t);
  const files=writeStartFiles({dir,release:'/srv/release',interpreter:'/usr/bin/python3.12',packages:'/srv/p'});
  const [planned,none,full]=await Promise.all([files.S,files.N,files.C].map(name=>fs.readFile(name,'utf8')));
  assert.doesNotMatch(planned,/export PYTHONPYCACHEPREFIX/);
  assert.match(none,new RegExp("export PYTHONPYCACHEPREFIX='"+files.cacheNone+"'"));
  assert.match(full,new RegExp("export PYTHONPYCACHEPREFIX='"+files.cacheFull+"'"));
  for(const name of [files.S,files.N,files.C])assert.equal((await fs.stat(name)).mode&0o777,0o500);
  assert.deepEqual(await fs.readdir(files.cacheNone),[]);
});

test('the settings file refuses a value that needs quoting',()=>{
  assert.equal(environmentText({A:'1',B:'unix:path=/run/user/1001/bus'}),'A=1\nB=unix:path=/run/user/1001/bus\n');
  for(const value of ['a b','a"b',"a'b",'a\\b','a\nb',1])
    assert.throws(()=>environmentText({A:value}),{code:'ENVIRONMENT'});
});

test('the unit of the worker has the stop mode, the stop limit and the disk limits',()=>{
  const unit=unitText({node:'/opt/node',release:'/srv/release',envFile:'/srv/worker.env',logFile:'/srv/worker.log',
    devicePath:'/dev/sda'});
  for(const line of ['ExecStart=/opt/node /srv/release/src/postgres/quant-research-main.js','KillMode=mixed',
    'TimeoutStopSec=90','Restart=no','IOReadBandwidthMax=/dev/sda 524288','IOWriteBandwidthMax=/dev/sda 524288',
    'EnvironmentFile=/srv/worker.env'])assert.ok(unit.split('\n').includes(line),line);
  assert.match(unitText({node:'n',release:'r',envFile:'e',logFile:'l',devicePath:'d',killMode:'control-group'}),
    /^KillMode=control-group$/m);
});

test('the input of the world is a valid PLAN input with its own script and lock',()=>{
  const argument=planArgument({engineHash:'b'.repeat(64),sourceHash:'c'.repeat(64),lockHash:'d'.repeat(64)},
    'rehearsal-key-1');
  const input=checkSmallRunInput(JSON.parse(argument));
  assert.deepEqual([input.mode,input.contract_hash,input.template.source_hash,input.template.input_lock_hash,
    input.template.contract_hash],['PLAN',null,'c'.repeat(64),'d'.repeat(64),null]);
  assert.ok(MARKER.length>0);
  assert.equal(pythonPath('/srv/release'),'/srv/release/quant_lab/src:/srv/release');
  assert.equal(pythonPath('/srv/release','/srv/p'),'/srv/release/quant_lab/src:/srv/release:/srv/p');
});

test('the stand-in changes one constant and nothing else',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-world-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  writeStandIn(folder,'f'.repeat(64));
  assert.equal(await fs.readFile(path.join(folder,'sitecustomize.py'),'utf8'),
    "import robot_quant.spt_evaluator as target\ntarget.SOURCE_HASH = '"+'f'.repeat(64)+"'\n");
  assert.throws(()=>writeStandIn(folder,"x'; import os"),{code:'STANDIN_MISSING'});
  assert.equal(storageNames(folder),JSON.stringify({names:['sitecustomize.py'],records:[]}));
});

test('the health page answers the product form and can be switched',async t=>{
  const page=await startHealthPage();
  t.after(()=>page.close());
  assert.match(page.url,/^http:\/\/127\.0\.0\.1:\d+\/healthz$/);
  assert.deepEqual(await (await fetch(page.url)).json(),{ok:true,mode:'PAPER_ONLY'});
  page.set(false);
  assert.deepEqual(await (await fetch(page.url)).json(),{ok:false,mode:'PAPER_ONLY'});
  assert.equal(page.asked(),2);
});
