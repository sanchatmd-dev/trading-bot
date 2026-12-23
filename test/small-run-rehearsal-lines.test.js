// Linux rehearsal of the small research run: the result lines, the workflow and the pure parts of the world.
// No release folder, no database, no systemd.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {CODES,KEYS,STEPS_A,STEPS_B,barValue,blockFigures,chunkFigures,cleanValue,code,coldValue,faultTry,faultValue,
  formatLines,idleValue,jobFinal,jobValue,judgeIdle,judgeJob,judgeKept,judgeRows,judgeStart,judgeStop,judgeStore,
  judgeSubmit,judgeWorker,judgeWrongUnit,keptValue,leftCounts,leftSum,majorsValue,parseShow,planValue,readLimitMs,
  refuseValue,runnerValue,slowestWarm,sourceValue,startFileFor,startValue,statusValue,stepsValue,stopTimeoutMs,
  stopValue,storeChanges,storeValue,submitValue,timeValue,tryGroup,valuePattern,workerLogFacts,workerValue,
  wrongUnitValue} from '../tools/small-run/rehearsal/lines.mjs';
import {STEPS_C1} from '../tools/small-run/rehearsal/lines-c1.mjs';
import {STEPS_C2} from '../tools/small-run/rehearsal/lines-c2.mjs';
import {HEALTH_LIMITS,MARKER,capacityPolicy,deviceNumbers,diskDevice,environmentText,ioControls,keptArgument,
  modeArgument,otherDisk,payloadProgram,planArgument,pythonPath,removeNamed,startHealthPage,storageNames,storageView,
  unitText,writeKeptLeftovers,writeStandIn,writeStartFiles,writeWorldConfig} from '../tools/small-run/rehearsal/world.mjs';
import {createCases,databaseGate,tailText,unitProcesses,unitWatch,
  waitFor} from '../tools/small-run/rehearsal/stage-tools.mjs';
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
  assert.deepEqual(Object.keys(KEYS),['A','B','C1','C2']);
  assert.deepEqual([KEYS.A.length,KEYS.B.length,KEYS.C1.length,KEYS.C2.length],[12,11,10,10]);
  for(const [stage,keys] of Object.entries(KEYS)){
    assert.deepEqual(keys.at(-1),['RH_'+stage+'_FAULT',900]);
    assert.ok(keys.every(([key])=>key.startsWith('RH_'+stage+'_')));
  }
  assert.equal(KEYS.C1[0][0],'RH_C1_STATUS');
  assert.equal(KEYS.C2[0][0],'RH_C2_STATUS');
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

test('the workflow publishes exactly the keys of every stage, at most ten lines in one step',async()=>{
  const workflow=await text(WORKFLOW);
  const list=stage=>KEYS[stage].map(([key,cap])=>key+':'+cap).join(' ');
  const lists=[...workflow.matchAll(/^\s*set -- (RH_.*)$/gm)].map(match=>match[1]);
  assert.deepEqual(lists,[list('A'),list('A'),list('B'),list('B'),list('C1'),list('C2')]);
  const ranges=[...workflow.matchAll(/PUBLISH_FROM: '(\d+)'\n\s*PUBLISH_TO: '(\d+)'/g)]
    .map(match=>[Number(match[1]),Number(match[2])]);
  assert.deepEqual(ranges,[[1,10],[11,KEYS.A.length],[1,10],[11,KEYS.B.length],[1,KEYS.C1.length],[1,KEYS.C2.length]]);
  for(const [from,to] of ranges)assert.ok(to-from+1<=10);
  // C1 runs only after a passed stage B; C2 also when C1 failed. Each has its own limit inside the job limit.
  assert.match(workflow,/id: stage_c1\n        if: steps\.stage_b\.outcome == 'success'\n        timeout-minutes: 25\n/);
  assert.ok(workflow.includes("id: stage_c2\n        if: ${{ !cancelled() && steps.stage_b.outcome == 'success' }}\n"+
    '        timeout-minutes: 20\n'));
  for(const stage of ['C1','C2']){
    const id='stage_'+stage.toLowerCase();
    assert.ok(workflow.includes('run.mjs '+stage+'\n'));
    assert.ok(workflow.includes('f="$RUNNER_TEMP/rh/'+stage+'.lines"'));
    assert.ok(workflow.includes("if: always() && steps."+id+".outcome != 'skipped'"));
    assert.ok(workflow.includes("if: always() && steps."+id+".outcome == 'skipped'"));
  }
  const order=['run.mjs B\n','rh/B.lines','run.mjs C1\n','rh/C1.lines','run.mjs C2\n','rh/C2.lines','was not reached']
    .map(part=>workflow.indexOf(part));
  assert.deepEqual(order,[...order].sort((a,b)=>a-b));
  assert.ok(order.every(at=>at>0));
  // Stage B runs only after a passed stage A, with its own limit inside the job limit.
  assert.match(workflow,/id: stage_b\n        if: steps\.stage_a\.outcome == 'success'\n        timeout-minutes: 20\n/);
  assert.match(workflow,/steps\.stage_b\.outcome == 'skipped'/);
  assert.ok(workflow.includes('grep -qE "^${k}=[A-Za-z0-9_.,:/<>-]{1,${c}}\\$"'));
  assert.ok(workflow.includes('::notice title=SMALL_RUN_REHEARSAL ${k}::${line}'));
});

test('the workflow starts only on the working branch and pins the release',async()=>{
  const workflow=await text(WORKFLOW),driver=await text(DRIVER);
  assert.doesNotMatch(workflow,/\t/);
  assert.match(workflow,/^on:\n  push:\n    branches: \[codex\/fe2b-ci-local-fix\]\n    paths:\n      - tools\/small-run\/\*\*\n      - tools\/linux-soak\/lines\.mjs\n      - tools\/linux-soak\/classify\.mjs\n      - \.github\/workflows\/small-run-rehearsal\.yml\npermissions:\n  contents: read\n/m);
  assert.doesNotMatch(workflow,/pull_request|workflow_dispatch|upload-artifact|continue-on-error|secrets\./);
  assert.match(workflow,/\n  cancel-in-progress: true\n/);
  assert.match(workflow,/\n    timeout-minutes: 100\n/);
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

test('another word than a stage gets the usage line',async()=>{
  for(const word of ['C','D','c1','toString'])
    assert.deepEqual(await drive(word),{status:1,stdout:'REHEARSAL USAGE run.mjs A|B|C1|C2\n',stderr:''},word);
});

test('the driver refuses another system than Linux',{skip:process.platform==='linux'},async()=>{
  for(const stage of ['A','B','C1','C2'])
    assert.deepEqual(await drive(stage),{status:1,stdout:'REHEARSAL REFUSED NOT_LINUX\n',stderr:''});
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
  assert.equal(page.bad(),1);
  // Exactly the next answers say not ready, then the page is as it was set.
  page.set(true);
  page.failNext();
  const answers=[];
  for(let n=0;n<3;n++)answers.push((await (await fetch(page.url)).json()).ok);
  assert.deepEqual(answers,[false,true,true]);
  assert.equal(page.bad(),2);
});

// Stage B.

const RUN_ID='0a0b0c0d-1111-4222-8333-444455556666';
const HASH64='a'.repeat(64);
const chunkRows=()=>[{step_id:'prepare:dataset',next_bar:0,unit_name:null},
  ...Array.from({length:21},(_,i)=>({step_id:'candidate:'+String(i).padStart(3,'0'),next_bar:4850,unit_name:null}))];
const goodRows=(extra={})=>({job:{status:'NO_VALID_CANDIDATE',phase:'COMPLETE',evaluations:21},
  found:{status:'SUCCEEDED',attempts:1,chunk_bars:1000},steps:21,chunks:chunkRows(),audit:{queued:1,prepared:1,finished:1},
  launches:0,ledgers:0,unitMax:1,...extra});

test('every line of stage B has NA for a value that was not reached',()=>{
  assert.equal(wrongUnitValue(),'EXIT:NA,READY:NA,CODE:NA');
  assert.equal(workerValue(),'READY:NA,LOCK:NA,ACTIVE:NA,KILL:NA,STOPSEC:NA,MS:NA');
  assert.equal(idleValue(),'ACTIVE:NA,HEALTH:NA,UNITS:NA,REC:NA');
  assert.equal(submitValue(),'S1:NA,S2:NA,OUT:NA,HASH:NA');
  assert.equal(jobValue(),'STATUS:NA,PHASE:NA,FOUND:NA,ATT:NA');
  assert.equal(stepsValue(),'EVAL:NA,STEPS:NA,CHUNKS:NA,CAND:NA,ROWBLOCKS:NA,UMAX:NA,AUDIT:NA/NA/NA,IO:NA/NA');
  assert.equal(timeValue(),'JOB:NA,USED:NA,PER:NA,PLAN:NA,SUBMIT:NA,GAP:NA,FIRST:NA,SLOWEST:NA,BLOCKS:NA,MID:NA');
  assert.equal(storeValue(),'DIRS:NA,ATR:NA,OTHER:NA,REC:NA,PEND:NA,LOCK:NA');
  assert.equal(stopValue(),'MS:NA,STATE:NA,RESULT:NA,UNITS:NA,STORE:NA,SRC:NA');
});

test('the lines of stage B have their form and the longest values stay inside the limits',()=>{
  const longest=CODES.reduce((a,b)=>a.length>=b.length?a:b);
  const slow=refused('SMALL_RUN_START_BLOCK_SLOW');
  const values={
    RH_B_STATUS:statusValue({step:'WRONG_UNIT',result:longest,file:'C'},STEPS_B),
    RH_B_WRONGUNIT:wrongUnitValue({exit:255,ready:true,named:false}),
    RH_B_WORKER:workerValue({ready:true,lock:'NOT_ELIGIBLE_OWNER',state:'deactivating',killMode:'control-group',
      stopMs:999999000,startMs:999999}),
    RH_B_IDLE:idleValue({active:true,asked:9999,units:999,records:999}),
    RH_B_SUBMIT:submitValue({first:slow,second:slow,outcome:'SUBMITTED',hashEqual:false}),
    RH_B_JOB:jobValue({job:{status:'NO_VALID_CANDIDATE',phase:'SENSITIVITY'},found:{status:'SUCCEEDED',attempts:3}}),
    RH_B_STEPS:stepsValue(goodRows({steps:99999,unitMax:99,audit:{queued:99,prepared:99,finished:99},launches:999,
      ledgers:999})),
    RH_B_TIME:timeValue({job:9999999,used:99999999,plan:120000,submit:120000,gap:999999,first:999999,
      slowest:999999,blocks:99999,mid:999999}),
    RH_B_STORE:storeValue({dirs:999,atr:999,other:999,records:999,pending:999,locks:999}),
    RH_B_STOP:stopValue({ms:100000,state:'deactivating',result:'start-limit-hit',units:999,store:false,source:false}),
    RH_B_FAULT:faultValue({step:'START_TWO',name:'Error',code:longest,message:'m '.repeat(900),
      log:Array(7).fill('y '.repeat(500))})
  };
  assert.deepEqual(formatLines('B',values).invalid,[]);
  assert.match(values.RH_B_STATUS,/^FAIL,WRONG_UNIT,[A-Z_]+,FILE:C$/);
  assert.equal(statusValue({step:'DONE',result:'NONE',file:'S'},STEPS_B),'PASS,DONE,NONE,FILE:S');
  // A step of stage A is not a step of stage B.
  assert.match(statusValue({step:'START_COLD',result:'NONE'},STEPS_B),/^PASS,OTHER,/);
  assert.equal(values.RH_B_SUBMIT,'S1:BLOCK,S2:BLOCK,OUT:SUBMITTED,HASH:NE');
});

test('a word outside its list is OTHER',()=>{
  assert.equal(workerValue({lock:'/x y',state:'secret',killMode:'x',stopMs:90000}),
    'READY:NA,LOCK:OTHER,ACTIVE:OTHER,KILL:OTHER,STOPSEC:90,MS:NA');
  assert.equal(jobValue({job:{status:'x',phase:'y'},found:{status:'z'}}),'STATUS:OTHER,PHASE:OTHER,FOUND:OTHER,ATT:NA');
  assert.equal(stopValue({state:'a b',result:'c d'}),'MS:NA,STATE:OTHER,RESULT:OTHER,UNITS:NA,STORE:NA,SRC:NA');
  assert.match(submitValue({outcome:'PLAN?'}),/OUT:OTHER/);
});

test('the answers of systemctl show and the stop limit are read',()=>{
  const shown=parseShow('LoadState=loaded\nActiveState=active\r\nKillMode=mixed\nTimeoutStopUSec=1min 30s\n\nX=a=b\n');
  assert.deepEqual([shown.LoadState,shown.ActiveState,shown.KillMode,shown.TimeoutStopUSec,shown.X],
    ['loaded','active','mixed','1min 30s','a=b']);
  assert.deepEqual(parseShow(''),{});
  assert.equal(stopTimeoutMs('1min 30s'),90000);
  assert.equal(stopTimeoutMs('90s'),90000);
  assert.equal(stopTimeoutMs('1h 500ms'),3600500);
  for(const bad of ['infinity','',undefined,'90','1min30s'])assert.equal(stopTimeoutMs(bad),null,String(bad));
});

test('the log of the worker gives the ready line, the lock label and the refusal of its unit',()=>{
  const good='Quant research storage lock at startup: NOT_NEEDED\r\nDedicated PostgreSQL Quant research worker started\r\n';
  assert.deepEqual(workerLogFacts(good),{ready:true,lock:'NOT_NEEDED',refusedUnit:false});
  const wrong="file:///x/quant-foundation-recovery.js:99\nError: QUANT_WORKER_UNIT_UNVERIFIED\n  code: 'QUANT_WORKER_UNIT_UNVERIFIED'\n";
  assert.deepEqual(workerLogFacts(wrong),{ready:false,lock:null,refusedUnit:true});
  // A part of a line is not the ready line.
  assert.equal(workerLogFacts('not Dedicated PostgreSQL Quant research worker started').ready,false);
});

test('the wrong unit, the right worker and the idle time have their rules',()=>{
  const wrong={state:'failed',exit:1,ready:false,named:true};
  assert.equal(judgeWrongUnit(wrong),'NONE');
  for(const change of [{state:'active'},{state:'activating'},{exit:0},{exit:NaN},{ready:true}])
    assert.equal(judgeWrongUnit({...wrong,...change}),'WRONG_UNIT_STARTED');
  assert.equal(judgeWrongUnit({...wrong,named:false}),'WRONG_UNIT_REASON');
  const worker={ready:true,lock:'NOT_NEEDED',state:'active',killMode:'mixed',stopMs:90000};
  assert.equal(judgeWorker(worker),'NONE');
  assert.equal(judgeWorker({...worker,ready:false,state:'failed'}),'WORKER_START_FAILED');
  assert.equal(judgeWorker({...worker,ready:false}),'WORKER_NOT_READY');
  assert.equal(judgeWorker({...worker,lock:'ADOPTED'}),'WORKER_LOCK_WRONG');
  for(const change of [{killMode:'control-group'},{stopMs:30000},{stopMs:null},{state:'failed'}])
    assert.equal(judgeWorker({...worker,...change}),'WORKER_UNIT_WRONG');
  const idle={active:true,asked:20,units:0,records:0};
  assert.equal(judgeIdle(idle),'NONE');
  assert.equal(judgeIdle({...idle,active:false}),'WORKER_DIED');
  for(const change of [{asked:0},{units:1},{records:1}])assert.equal(judgeIdle({...idle,...change}),'IDLE_FAILED');
});

test('SUBMIT must store a new job with the hash of PLAN and the job is final with both rows',()=>{
  const report={outcome:'SUBMITTED',contract_hash:HASH64,run_id:RUN_ID,refusal:null};
  const run=(value,exit,extra={})=>({report:value,exit,timedOut:false,...extra});
  assert.equal(judgeSubmit(run(report,0),HASH64),'NONE');
  assert.equal(judgeSubmit(run({...report,outcome:'EXISTING'},0),HASH64),'SUBMIT_FAILED');
  assert.equal(judgeSubmit(run(report,0),'b'.repeat(64)),'SUBMIT_FAILED');
  assert.equal(judgeSubmit(run({...report,outcome:'REFUSED',refusal:'SMALL_RUN_NOT_IDLE'},2),HASH64),
    'SMALL_RUN_NOT_IDLE');
  assert.equal(judgeSubmit(run(null,3),HASH64),'NO_OUTPUT');
  assert.equal(judgeSubmit(run(report,0,{timedOut:true}),HASH64),'PROGRAM_TIMEOUT');
  assert.equal(jobFinal({job_status:'NO_VALID_CANDIDATE',foundation_status:'SUCCEEDED'}),true);
  assert.equal(jobFinal({job_status:'FAILED',foundation_status:'CANCELLED'}),true);
  for(const open of [{job_status:'RUNNING',foundation_status:'RUNNING'},{job_status:'QUEUED',foundation_status:'QUEUED'},
    {job_status:'FAILED',foundation_status:'STOPPING'},undefined])assert.equal(jobFinal(open),false);
});

test('the rows of the job pass only with 21 candidates of 5 blocks and never two units at once',()=>{
  assert.equal(judgeJob(goodRows()),'NONE');
  for(const rows of [goodRows({job:{status:'FAILED',phase:'COMPLETE'}}),goodRows({found:{status:'CANCELLED',attempts:1}}),
    goodRows({found:{status:'SUCCEEDED',attempts:2}}),goodRows({job:{status:'NO_VALID_CANDIDATE',phase:'CANDIDATE'}}),
    {job:undefined,found:undefined}])assert.equal(judgeJob(rows),'JOB_NOT_PASSED');
  assert.deepEqual(chunkFigures(chunkRows()),{chunks:22,candidates:21,finished:21});
  assert.equal(judgeRows(goodRows()),'NONE');
  assert.equal(stepsValue(goodRows()),
    'EVAL:21,STEPS:21,CHUNKS:22,CAND:21,ROWBLOCKS:105,UMAX:1,AUDIT:1/1/1,IO:0/0');
  assert.equal(judgeRows(goodRows({unitMax:2})),'UNITS_TWO');
  // A watch that never saw a unit with a process does not prove "never two at once".
  for(const unitMax of [0,undefined])assert.equal(judgeRows(goodRows({unitMax})),'MEASUREMENT_MISSING');
  // The number of blocks follows the stored block size, and the watch cannot see more units than blocks.
  const smaller={status:'SUCCEEDED',attempts:1,chunk_bars:500};
  assert.match(stepsValue(goodRows({found:smaller})),/,ROWBLOCKS:210,/);
  assert.match(stepsValue(goodRows({found:{status:'SUCCEEDED',attempts:1}})),/,ROWBLOCKS:NA,/);
  assert.equal(judgeRows(goodRows({found:smaller})),'ROWS_WRONG');
  assert.equal(judgeRows(goodRows({watched:104})),'NONE');
  assert.equal(judgeRows(goodRows({watched:106})),'ROWS_WRONG');
  const short=chunkRows(),held=chunkRows();
  short[5].next_bar=4000;held[5].unit_name='robot-quant-x.service';
  for(const change of [{chunks:short},{chunks:held},{chunks:chunkRows().slice(1)},{steps:20},{launches:1},{ledgers:1},
    {audit:{queued:1,prepared:0,finished:1}},{job:{evaluations:22}}])
    assert.equal(judgeRows(goodRows(change)),'ROWS_WRONG',JSON.stringify(Object.keys(change)));
});

test('the block times come from the unit watch: gap, first, slowest and the number of blocks',()=>{
  const job='robot-quant-'+RUN_ID+'-1234abcd-tok.service';
  const units=[{name:'robot-quant-starttest-old.service',from:100,to:200},
    {name:'robot-quant-starttest-new.service',from:1000,to:1600},
    {name:job,from:5000,to:5700},{name:job,from:6000,to:8000},
    {name:'robot-quant-other.service',from:5000,to:9000},{name:job,from:8200,to:null}];
  assert.deepEqual(blockFigures(units,{runId:RUN_ID,since:900}),
    {gap:3400,first:700,mid:1350,slowest:2000,blocks:3});
  // The median of an odd number of finished units is the middle one, by its size and not by its order.
  assert.equal(blockFigures([...units,{name:job,from:9000,to:9900}],{runId:RUN_ID,since:900}).mid,900);
  // Without a try of the last start test there is no gap; without a job unit there is nothing.
  assert.equal(blockFigures(units,{runId:RUN_ID,since:2000}).gap,null);
  assert.deepEqual(blockFigures([],{runId:RUN_ID,since:0}),{gap:null,first:null,mid:null,slowest:null,blocks:0});
  assert.equal(
    timeValue({job:200000,used:105000,plan:900,submit:800,gap:3400,first:700,slowest:2000,blocks:105,mid:650}),
    'JOB:200000,USED:105000,PER:1000,PLAN:900,SUBMIT:800,GAP:3400,FIRST:700,SLOWEST:2000,BLOCKS:105,MID:650');
});

test('the fault line of a start test shows the values of a good try and the words of a bad one',()=>{
  assert.equal(faultTry(entry(2,{write_bytes:null})),'2:OK:900:400:2100:1500:700:15360:1:NA');
  assert.equal(faultTry(entry(3)),'3:OK:900:400:2100:1500:700:15360:1:8192');
  assert.equal(faultTry({n:1,ok:false,code:'QUANT_IO_GATE_FAILED',phase:'monitor',cause:'gate_timeout'}),
    '1:QUANT_IO_GATE_FAILED:monitor:gate_timeout');
});

test('one READ does not run far past the end of the wait for the job',()=>{
  assert.deepEqual([readLimitMs(200000,0),readLimitMs(20000,0),readLimitMs(1000,0),readLimitMs(0,9000)],
    [70000,20000,5000,5000]);
});

test('the storage folder gains one data set folder and one ATR file and nothing else',()=>{
  const names=(list,records=[])=>JSON.stringify({names:list,records});
  const added=[HASH64,'atr14-'+HASH64+'.json'];
  const good=storeChanges(names([]),names(added));
  assert.deepEqual(good,{dirs:1,atr:1,other:0,records:0,pending:0,locks:0});
  assert.equal(judgeStore(good),'NONE');
  assert.equal(storeValue(good),'DIRS:1,ATR:1,OTHER:0,REC:0,PEND:0,LOCK:0');
  for(const after of [names([HASH64]),names([...added,'x']),names(added,['r.json']),names([...added,'.pending-a']),
    names([...added,'.storage-lock'])])assert.equal(judgeStore(storeChanges(names([]),after)),'STORE_WRONG',after);
  assert.equal(storeChanges(names(['gone']),names(added)).other,1);
});

test('the stop of the worker must be clean and inside 90 s',()=>{
  const stop={ms:4000,state:'inactive',result:'success',units:0,store:true,source:true};
  assert.equal(judgeStop(stop),'NONE');
  assert.equal(stopValue(stop),'MS:4000,STATE:inactive,RESULT:success,UNITS:0,STORE:EQ,SRC:EQ');
  for(const change of [{ms:90001},{state:'failed'},{result:'timeout'},{ms:NaN}])
    assert.equal(judgeStop({...stop,...change}),'STOP_FAILED');
  assert.equal(judgeStop({...stop,units:1}),'UNITS_LEFT');
  assert.equal(judgeStop({...stop,store:false}),'STORE_CHANGED');
});

test('every code of the rules and of stage B is a listed code, and every step name is listed',async()=>{
  const driver=await text('tools/small-run/rehearsal/stage-b.mjs'),lines=await text('tools/small-run/rehearsal/lines.mjs');
  const names=[...driver.matchAll(/(?:failure|must)\('([A-Z0-9_]+)'/g)].map(match=>match[1]);
  assert.ok(names.length>=10);
  for(const name of names)assert.ok(CODES.includes(name),name);
  const rules=lines.slice(lines.indexOf('// Stage B: the worker unit'));
  for(const [name] of rules.matchAll(/(?<=')(?:WRONG|WORKER|IDLE|JOB|ROWS|UNITS|STORE|STOP|SUBMIT)_[A-Z_]+(?=')/g))
    assert.ok(CODES.includes(name),name);
  const begun=[...driver.matchAll(/begin\('([A-Z0-9_]+)'\)/g)].map(match=>match[1]);
  // The order of the evening: start test, worker, idle time, start test again, SUBMIT, wait.
  assert.deepEqual(begun,STEPS_B.slice(1,-1));
});

test('the argument of SUBMIT and READ belongs to the request of PLAN',()=>{
  const plan=planArgument({engineHash:'b'.repeat(64),sourceHash:'c'.repeat(64),lockHash:'d'.repeat(64)},
    'rehearsal-key-1');
  const submit=checkSmallRunInput(JSON.parse(modeArgument(plan,'SUBMIT',HASH64)));
  assert.deepEqual(submit,{...JSON.parse(plan),mode:'SUBMIT',contract_hash:HASH64});
  assert.deepEqual(JSON.parse(modeArgument(plan,'READ',HASH64)),
    {mode:'READ',request_key:'rehearsal-key-1',contract_hash:HASH64});
});

test('the unit watch sees each block as its own unit and counts only units with a process',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-watch-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  let clock=0;
  const watch=unitWatch({root,now:()=>clock});
  const unit=async(name,populated)=>{
    const folder=path.join(root,'app.slice',name);
    await fs.mkdir(folder,{recursive:true});
    await fs.writeFile(path.join(folder,'cgroup.events'),'populated '+populated+'\nfrozen 0\n');
    return folder;
  };
  await unit('quant-rehearsal-worker.service',1);
  const first=await unit('robot-quant-a.service',1),stub=await unit('robot-quant-b.service',0);
  clock=100;await watch.tick();
  await fs.rm(first,{recursive:true});
  clock=800;await watch.tick();
  assert.deepEqual(watch.units().map(item=>[item.name,item.from,item.to]).sort(),
    [['robot-quant-a.service',100,800],['robot-quant-b.service',100,null]]);
  assert.equal(watch.peak(),1);
  await fs.writeFile(path.join(stub,'cgroup.events'),'populated 1\n');
  await unit('robot-quant-c.service',1);
  clock=900;await watch.tick();
  assert.equal(watch.peak(),2);
  watch.reset();
  assert.equal(watch.peak(),0);
  watch.start();
  await watch.stop();
});

test('the end of a log is read and a missing log is empty',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-log-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const file=path.join(folder,'worker.log');
  assert.equal(tailText(file),'');
  await fs.writeFile(file,'0123456789');
  assert.equal(tailText(file),'0123456789');
  assert.equal(tailText(file,4),'6789');
});

// Stages C1 and C2: what they share.

const UUID='0a0b0c0d-1111-4222-8333-444455556666';

test('every code of the shared stage tools is listed, and the step names of C1 and C2 are public words',async()=>{
  const shared=await text('tools/small-run/rehearsal/stage-tools.mjs');
  const names=[...shared.matchAll(/(?:failure|fault|must)\('([A-Z0-9_]+)'/g)].map(match=>match[1]);
  assert.ok(names.length>=10);
  for(const name of names)assert.ok(CODES.includes(name),name);
  for(const name of ['CASE_WRONG','MOMENT_MISSED','NO_TIME','SMALL_RUN_CANCEL_NOT_FINAL','JOB_FACTS_AMBIGUOUS',
    'JOB_FACTS_INVALID','FOUNDATION_IO_UNRESOLVED'])assert.ok(CODES.includes(name),name);
  assert.equal(new Set(CODES).size,CODES.length);
  for(const steps of [STEPS_C1,STEPS_C2]){
    assert.deepEqual([steps[0],steps.at(-1)],['START','DONE']);
    assert.ok(steps.every(step=>/^[A-Z_]+$/.test(step)));
  }
  assert.deepEqual([STEPS_C1.length,STEPS_C2.length],[19,13]);
});

test('the storage view names the kind of each leftover and only new leftovers are removed',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-view-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const ledger=path.join(folder,'.storage-reservations');
  await fs.mkdir(ledger);
  await fs.writeFile(path.join(folder,'.database-owner.json'),'{}');
  const before=storageView(folder);
  for(const name of ['.storage-lock','.storage-lock.old-'+UUID,HASH64])await fs.mkdir(path.join(folder,name));
  for(const name of ['.pending-'+UUID,'atr14-'+HASH64+'.json','x'])await fs.writeFile(path.join(folder,name),'x');
  await fs.writeFile(path.join(ledger,UUID+'.json'),'{"purpose":"quant-io-readiness-v1"}');
  await fs.writeFile(path.join(ledger,UUID.replace('0a','1a')+'.json'),'{"diskBytes":1}');
  await fs.writeFile(path.join(ledger,UUID+'.json.tmp'),'{');
  const view=storageView(folder);
  assert.deepEqual(view.records.map(entry=>entry.kind).sort(),['DATA','READY','TEMP']);
  const counts=leftCounts(before,view);
  assert.deepEqual(counts,{held:1,locks:1,temps:1,records:1,ready:1,pendDirs:0,pendFiles:1,other:1,removed:0,dirs:1,
    atr:1});
  assert.equal(leftSum(counts),7);
  removeNamed(folder,view,before);
  const after=leftCounts(before,storageView(folder));
  assert.deepEqual([leftSum(after),after.other,after.dirs,after.atr],[1,1,1,1]);
  // A name of before that is gone is counted as removed.
  await fs.rm(path.join(folder,'.database-owner.json'));
  assert.equal(leftCounts(before,storageView(folder)).removed,1);
  await fs.rm(ledger,{recursive:true});
  assert.deepEqual(storageView(folder).records,[]);
});

test('the second disk is a whole block device with another number, a loop device only as the last choice',()=>{
  const disks={'7:0':['loop0'],'8:0':['sda'],'8:1':['sda/sda1'],'8:16':['sdb']};
  const make=present=>({list:()=>present,realpath:target=>'/sys/devices/'+disks[target.split('/').at(-1)][0],
    exists:target=>target==='/sys/devices/sda/sda1/partition',
    readText:target=>Object.keys(disks).find(key=>'/sys/devices/'+disks[key][0]+'/dev'===target)+'\n',
    statNode:target=>({isBlockDevice:()=>true,rdev:{'/dev/loop0':0x700n,'/dev/sda':0x800n,'/dev/sdb':0x810n}[target]})});
  const own={device:'8:0',devicePath:'/dev/sda'};
  assert.deepEqual(otherDisk(own,make(['8:16','7:0','8:1','8:0'])),{device:'8:16',devicePath:'/dev/sdb'});
  assert.deepEqual(otherDisk(own,make(['7:0','8:0','8:1'])),{device:'7:0',devicePath:'/dev/loop0'});
  assert.equal(otherDisk(own,make(['8:0','8:1'])),null);
});

test('a wait returns the value or names itself, and the processes of a unit have their state letter',async t=>{
  let asked=0;
  assert.equal(await waitFor(()=>++asked>2&&asked,{limitMs:5000,everyMs:1,code:'GATE_NOT_HELD'}),3);
  await assert.rejects(waitFor(()=>false,{limitMs:5,everyMs:1,code:'LEASE_NOT_SEEN'}),{code:'LEASE_NOT_SEEN'});
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-procs-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const unit=path.join(root,'app.slice','robot-quant-a.service');
  await fs.mkdir(unit,{recursive:true});
  await fs.writeFile(path.join(unit,'cgroup.procs'),'11\n12\n13\n');
  const stat={'/proc/11/stat':'11 (python3) T 1 2','/proc/12/stat':'12 (a) b) S 1 2'};
  const fsp={...fs,readdir:fs.readdir,readFile:async(file,form)=>{
    if(!file.startsWith('/proc/'))return fs.readFile(file,form);
    if(!(file in stat))throw Object.assign(new Error('gone'),{code:'ENOENT'});
    return stat[file];
  }};
  assert.deepEqual(await unitProcesses(root,'robot-quant-a.service',{fsp}),[{pid:11,state:'T'},{pid:12,state:'S'}]);
  assert.deepEqual(await unitProcesses(root,'robot-quant-b.service',{fsp}),[]);
});

/** A server that sends every chunk back, and one client through the gate. */
async function gated(t,hold){
  const received=[],open=new Set();
  const server=net.createServer(socket=>{
    open.add(socket);
    socket.on('error',()=>{});
    socket.on('close',()=>open.delete(socket));
    socket.on('data',chunk=>{received.push(String(chunk));socket.write(chunk);});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const gate=await databaseGate({url:'postgresql://u:p@127.0.0.1:'+server.address().port+'/db',text:'COMMIT\0',hold});
  const url=new URL(gate.url);
  assert.deepEqual([url.hostname,url.username,url.password,url.pathname],['127.0.0.1','u','p','/db']);
  assert.notEqual(Number(url.port),server.address().port);
  const client=net.connect(Number(url.port),'127.0.0.1'),answers=[];
  client.on('error',()=>{});
  client.on('data',chunk=>answers.push(String(chunk)));
  await new Promise(resolve=>client.once('connect',resolve));
  t.after(async()=>{
    client.destroy();
    await gate.close();
    for(const socket of open)socket.destroy();
    await new Promise(resolve=>server.close(resolve));
  });
  const say=async message=>{
    const count=answers.length;
    client.write(message);
    await waitFor(()=>answers.length>count,{limitMs:5000,everyMs:5,code:'GATE_PATH_WRONG'});
  };
  return {gate,client,received,answers,open,say};
}
const pause=()=>new Promise(resolve=>setTimeout(resolve,100));

test('the database gate keeps the first marked message from the server until release, once',async t=>{
  const {gate,client,received,answers,say}=await gated(t,'REQUEST');
  await say('hello');
  client.write('COMMIT\0');
  await gate.held(5000);
  await pause();
  assert.deepEqual([received,answers],[['hello'],['hello']]);
  gate.release();
  await waitFor(()=>answers.length===2,{limitMs:5000,everyMs:5,code:'GATE_PATH_WRONG'});
  assert.equal(answers[1],'COMMIT\0');
  await say('COMMIT\0');
  assert.equal(received.length,3);
});

test('the database gate keeps the answer to the first marked message until release',async t=>{
  const {gate,client,received,answers}=await gated(t,'ANSWER');
  client.write('COMMIT\0');
  await gate.held(5000);
  await pause();
  assert.deepEqual([received,answers],[['COMMIT\0'],[]]);
  gate.release();
  await waitFor(()=>answers.length===1,{limitMs:5000,everyMs:5,code:'GATE_PATH_WRONG'});
});

test('the server side of a held client that dies stays open until drop',async t=>{
  const {gate,client,received,open}=await gated(t,'REQUEST');
  await assert.rejects(gate.held(20),{code:'GATE_NOT_HELD'});
  client.write('COMMIT\0');
  await gate.held(5000);
  client.destroy();
  await pause();
  assert.equal(open.size,1);
  gate.drop();
  await waitFor(()=>open.size===0,{limitMs:5000,everyMs:5,code:'GATE_PATH_WRONG'});
  assert.deepEqual(received,[]);
});

test('the frame of a stage writes its line file, its status tail and its exit code',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'small-run-frame-'));
  t.after(()=>fs.rm(folder,{recursive:true,force:true}));
  const frame=(name,body)=>new Promise(resolve=>{
    const source="import {createStage} from './tools/small-run/rehearsal/stage-tools.mjs';\n"+
      'const tools={say:text=>console.log(text),children:new Set(),\n'+
      ' failure:code=>Object.assign(new Error(code),{code})};\n'+
      "const stage=createStage({name:'"+name+"',steps:['START','SOURCE','DONE'],limitMs:60000,\n"+
      ' env:{RUNNER_TEMP:process.argv[1]},tools'+(name==='C1'?",tail:()=>',OK:13'":'')+'});\n'+body;
    const child=spawn(process.execPath,['--input-type=module','-e',source,folder],
      {cwd:root,stdio:['ignore','pipe','pipe'],timeout:30000});
    let stdout='',stderr='';
    child.stdout.on('data',data=>{stdout+=data;});
    child.stderr.on('data',data=>{stderr+=data;});
    child.on('close',status=>resolve({status,stdout,stderr}));
  });
  const lines=async name=>(await fs.readFile(path.join(folder,'rh',name+'.lines'),'utf8')).split('\n');
  const passed=await frame('B',"stage.setFile('S');stage.begin('SOURCE');stage.finish();");
  assert.deepEqual(passed,{status:0,stdout:'B step SOURCE\nB PASS\n',stderr:''});
  let file=await lines('B');
  assert.deepEqual([file[0],file.at(-2),file.length],['RH_B_STATUS=PASS,DONE,NONE,FILE:S','RH_B_FAULT=none',
    KEYS.B.length+1]);
  const failed=await frame('C1',"stage.begin('SOURCE');stage.record(tools.failure('NO_TIME'));\n"+
    "stage.record(tools.failure('GATE_NOT_HELD'));stage.finish();");
  assert.deepEqual([failed.status,failed.stderr],[1,'']);
  file=await lines('C1');
  assert.equal(file[0],'RH_C1_STATUS=FAIL,SOURCE,NO_TIME,FILE:NA,OK:13');
  assert.match(file.at(-2),/^RH_C1_FAULT=step_SOURCE,Error,NO_TIME,NO_TIME$/);
  const halted=await frame('C2',"stage.onHalt(()=>console.log('halt'));stage.halt('STOPPED');");
  assert.deepEqual([halted.status,halted.stdout],[1,'C2 fault START\nhalt\n']);
  assert.equal((await lines('C2'))[0],'RH_C2_STATUS=FAIL,START,STOPPED,FILE:NA');
  // A case that ran once more is counted on the status line, also when its second try was good.
  const again=await frame('C1',"stage.repeated();stage.finish();");
  assert.equal(again.status,0);
  assert.equal((await lines('C1'))[0],'RH_C1_STATUS=PASS,DONE,NONE,FILE:NA,OK:13,AGAIN:1');
});

/** Worlds that need no system, and a stage that keeps the codes of its faults. */
function caseWorlds({time=1e9,left={},clean=true}={}){
  const log=[],faults=[];
  const stage={begin:name=>log.push('begin '+name),left:()=>time,record:error=>faults.push(error.code)};
  const zero=leftCounts({names:[],records:[]},{names:[],records:[]});
  const cases=createCases({stage,open:async n=>({n,workerUp:false,storageRoot:os.tmpdir(),
    before:{names:[],records:[]},clean:async()=>clean,settledUnits:async()=>[],left:()=>({...zero,...left}),
    close:async()=>{log.push('close '+n);}})});
  return {cases,log,faults};
}
const said=(word,extra={})=>async world=>({word,code:'NONE',values:{n:world?.n??null},...extra});

test('a case that is not OK closes its world, and a missed moment runs once more in a new one',async()=>{
  const {cases,log,faults}=caseWorlds();
  assert.deepEqual((await cases.run('A',0,said('OK'))).values,{n:1});
  assert.deepEqual((await cases.run('B',0,said('OK'))).values,{n:1});
  const twice=await cases.run('C',0,async(world,attempt)=>({word:attempt===1?'MISSED':'OK',values:{n:world.n}}));
  assert.deepEqual(twice.values,{n:2});
  await cases.run('D',0,said('MISSED'));
  await cases.run('E',0,said('WRONG',{keep:true}));
  assert.equal(cases.current().n,4);
  await cases.run('F',0,said('WRONG',{code:'READS_WRONG'}));
  assert.equal(cases.current(),null);
  const thrown=await cases.run('G',0,async()=>{throw Object.assign(new Error('x'),{code:'JOB_FACTS_INVALID'});});
  assert.deepEqual([thrown.word,thrown.code,thrown.values],['WRONG','JOB_FACTS_INVALID',null]);
  assert.deepEqual(cases.counts(),{ok:3,wrong:3,missed:1});
  assert.deepEqual(faults,['MOMENT_MISSED','CASE_WRONG','READS_WRONG','JOB_FACTS_INVALID']);
  assert.deepEqual(log.filter(line=>line.startsWith('close')),['close 1','close 2','close 3','close 4','close 5']);
  assert.equal(cases.lastLeft(),0);
});

test('a case without time gets no word, a case without a world opens none, and an unclean world is replaced',async()=>{
  const late=caseWorlds({time:60999});
  assert.deepEqual(await late.cases.run('A',1000,said('OK')),{word:null,code:'NO_TIME',values:null});
  assert.deepEqual([late.faults,late.cases.counts(),late.cases.current()],[['NO_TIME'],{ok:0,wrong:0,missed:0},null]);
  const bare=caseWorlds();
  assert.deepEqual((await bare.cases.run('SQL',0,said('OK'),{open:false,prove:false})).values,{n:null});
  const unclean=caseWorlds({clean:'NOT_CLEAN'});
  await unclean.cases.run('A',0,said('OK'));
  assert.equal((await unclean.cases.run('B',0,said('OK'),{prove:false})).values.n,1);
  assert.deepEqual(unclean.faults,[]);
  assert.equal((await unclean.cases.run('C',0,said('OK'))).values.n,2);
  assert.deepEqual(unclean.faults,['NOT_CLEAN']);
});

test('the proof of a world records its code before drop() closes it, also when the proof throws',async()=>{
  const died=caseWorlds({clean:'WORKER_DIED'});
  await died.cases.run('A',0,said('OK'));
  await died.cases.drop();
  assert.deepEqual([died.faults,died.cases.current(),died.log.at(-1)],[['WORKER_DIED'],null,'close 1']);
  const broken=caseWorlds({clean:{then:(resolve,reject)=>reject(Object.assign(new Error('x'),{code:'ECONNRESET'}))}});
  await broken.cases.run('A',0,said('OK'));
  await broken.cases.drop();
  assert.deepEqual(broken.faults,['ECONNRESET']);
  const fine=caseWorlds();
  await fine.cases.run('A',0,said('OK'));
  await fine.cases.drop();
  assert.deepEqual(fine.faults,[]);
});

test('a world that is dirty by design is closed without a report and serves no case that wants a proof',async()=>{
  const {cases,faults}=caseWorlds({clean:'NOT_CLEAN'});
  await cases.run('A',0,said('OK',{dirty:true}));
  assert.equal((await cases.run('B',0,said('OK'),{prove:false})).values.n,1);
  assert.equal((await cases.run('C',0,said('OK',{dirty:true}))).values.n,2);
  await cases.drop();
  assert.deepEqual(faults,[]);
  // An error can say it too: the world is kept and no proof follows.
  await cases.run('D',0,async()=>{throw Object.assign(new Error('x'),{code:'JOB_TIMEOUT',keep:true,dirty:true});});
  await cases.drop();
  assert.deepEqual(faults,['JOB_TIMEOUT']);
});

test('a missed moment that leaves something is reported, and the second try needs its own time',async()=>{
  const {cases,faults}=caseWorlds({left:{pendFiles:1}});
  const removed=caseWorlds();
  let calls=0,time=1e9;
  const stage={begin(){},left:()=>time,record:error=>removed.faults.push(error.code),repeated:()=>calls++};
  const late=createCases({stage,open:async n=>({n,workerUp:false,storageRoot:os.tmpdir(),
    before:{names:[],records:[]},clean:async()=>true,settledUnits:async()=>[],
    left:()=>leftCounts({names:[],records:[]},{names:[],records:[]}),close:async()=>{}})});
  // The stand-in leftover does not go by the removal, so the close throws after its report.
  await assert.rejects(cases.run('A',0,said('MISSED')),{code:'LEFTOVER_WRONG'});
  assert.deepEqual(faults,['LEFTOVER_WRONG','LEFTOVER_WRONG']);
  const missed=await late.run('A',1000,async()=>{time=60999;return {word:'MISSED'};});
  assert.deepEqual([missed.word,missed.code,late.counts(),removed.faults,calls],
    [null,'NO_TIME',{ok:0,wrong:0,missed:1},['NO_TIME'],0]);
  time=1e9;
  await late.run('B',1000,async(world,attempt)=>({word:attempt===1?'MISSED':'OK'}));
  assert.equal(calls,1);
});

test('a leftover that stays after a world is closed ends the stage',async()=>{
  const {cases,log,faults}=caseWorlds({left:{other:1}});
  await assert.rejects(cases.run('A',0,said('WRONG')),{code:'LEFTOVER_WRONG'});
  // The case fault, then the report before the removal, then the rest that stayed. A stage keeps the first one.
  assert.deepEqual(faults,['CASE_WRONG','LEFTOVER_WRONG','LEFTOVER_WRONG']);
  assert.equal(log.at(-1),'close 1');
  assert.equal(cases.lastLeft(),1);
});
