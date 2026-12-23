// Unit tests of the Linux soak: the pure rules, the public lines and the workflow. No database and no systemd.

import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {asDay,cancelProblem,caseLabel,controlVerdict,CSWEEP_OFFSETS,csweepVerdict,delaysOf,findingOnly,isBad,
  isEarlyStop,isNoRun,kindVerdict,leakItems,leakLabel,leftForms,leftSince,lookWord,margin,overAfterCancel,passed,
  percentile,removable,resultProblem,smokeVerdict,stopProblem,storeSummary,SWEEP_OFFSETS,sweepCell,sweepVerdict,
  upperBoundZero}
  from '../tools/linux-soak/classify.mjs';
import {lastLook} from '../tools/linux-soak/cycle.mjs';
import {assertRunner,deviceNumber,diskOf,environmentText,parseShow,unitText} from '../tools/linux-soak/host.mjs';
import {caseGroup,cleanFault,linePattern,PARTS,recordTokens,render,SETS,tellingLines,WORDS}
  from '../tools/linux-soak/lines.mjs';
import {createSampler,parsePids,parseTerminal,parseUnitList,readyLines,storeState}
  from '../tools/linux-soak/observe.mjs';
import {blankState,conclude,countsToStop,isFinding,needsNewWorld,parseArgs,reportable,startedAsCommand,tally}
  from '../tools/linux-soak/soak.mjs';
import {cleanStore,rememberStore} from '../tools/linux-soak/world.mjs';

const read=name=>readFileSync(new URL('../'+name,import.meta.url),'utf8').replace(/\r\n/g,'\n');
const FILES=['.github/workflows/linux-soak.yml','tools/linux-soak/lines.mjs','tools/linux-soak/classify.mjs',
  'tools/linux-soak/host.mjs','tools/linux-soak/world.mjs','tools/linux-soak/worker-preload.mjs',
  'tools/linux-soak/observe.mjs','tools/linux-soak/cycle.mjs','tools/linux-soak/soak.mjs',
  'tools/linux-soak/README.md','test/linux-soak.test.js'];
const UUID='12345678-1234-4234-8234-123456789abc';
const UNIT='robot-quant-'+'a'.repeat(64)+'.service';

const stop=extra=>({launcherClosed:true,startRegistered:true,pendingStartsExcluded:true,physicalStopped:true,
  cleanup:'DONE',cleanupCause:'NONE',...extra});
const unregistered=extra=>({terminal:{stop:stop({startRegistered:false,stopMs:3010})},signalAt:1000,spawnAt:1000,
  clientGoneAt:null,clientSeenAt:null,unitSeen:false,...extra});

test('linux soak: every case label has its row',()=>{
  const rows=[
    ['CRASH',{terminal:null,unitResult:'exit-code'}],
    ['NO_LINE',{terminal:null,unitResult:'success'}],
    ['NO_DIAG',{terminal:{proof:'UNCONFIRMED',stop:null}}],
    ['F4',{terminal:{stop:stop({launcherClosed:false})}}],
    ['F4',{terminal:{stop:stop({launcherClosed:false,pendingStartsExcluded:false})}}],
    ['F1',unregistered({terminal:{stop:stop({startRegistered:false,stopMs:2990})}})],
    ['F1',unregistered({clientGoneAt:3900,clientSeenAt:3890})],
    ['F2N',unregistered({clientGoneAt:4040,clientSeenAt:4030})],
    ['F2S',unregistered({clientGoneAt:4040,clientSeenAt:4030,unitSeen:true})],
    ['F2N',unregistered({clientSeenAt:4200})],
    ['F1F2',unregistered({spawnAt:null})],
    ['F1F2',unregistered({clientSeenAt:2000})],
    ['F5',{terminal:{stop:stop({pendingStartsExcluded:false})}}],
    ['F3',{terminal:{stop:stop({physicalStopped:false})}}],
    ['LOCK',{terminal:{stop:stop({cleanup:'FAILED',cleanupCause:'RELEASE_LOCKED'})}}],
    ['UNLINK_UNLINK_FAILED',{terminal:{stop:stop({cleanup:'FAILED',cleanupCause:'UNLINK_FAILED'})}}],
    ['NO_START',{terminal:{startAbort:'CAS_FAILED',stop:stop()}}],
    ['OTHER',{terminal:{stop:stop()}}],
  ];
  for(const [wanted,evidence] of rows){
    assert.equal(caseLabel(evidence),wanted);
    assert.ok(WORDS.label.includes(wanted),wanted);
    assert.equal(leakLabel(['openjob'],evidence),wanted);
  }
  assert.equal(leakLabel([],{terminal:null}),'');
  assert.equal(leakLabel(['dsearly'],{terminal:{stop:stop()}}),'DATASET_EARLY');
  assert.equal(leakLabel(['store_TMP','dsearly'],{terminal:{stop:stop()}}),'STORE_OTHER_TMP');
  assert.equal(caseGroup('STORE_OTHER_TMP'),'STORE_OTHER');
  assert.equal(caseGroup('UNLINK_UNLINK_FAILED'),'UNLINK');
  assert.equal(caseGroup('F1F2'),'F1F2');
  assert.equal(caseGroup('F2S'),'F2S');
});

test('linux soak: the boundaries and the order of the case rules',()=>{
  const late=extra=>({terminal:{stop:stop({startRegistered:false,stopMs:3000,...extra})}});
  const rows=[
    ['F1F2',unregistered({...late(),spawnAt:null})],
    ['F2N',unregistered({clientGoneAt:4000,clientSeenAt:3990})],
    ['F2N',unregistered({clientSeenAt:4000})],
    ['F1',unregistered({signalAt:2000,clientGoneAt:4500,clientSeenAt:4490})],
    ['F1',unregistered({terminal:{stop:stop({startRegistered:false,pendingStartsExcluded:false,stopMs:2990})}})],
    ['F5',{terminal:{stop:stop({pendingStartsExcluded:false,physicalStopped:false})}}],
    ['UNLINK_SCRATCH_MISMATCH',{terminal:{stop:stop({cleanup:'FAILED',cleanupCause:'SCRATCH_MISMATCH'})}}],
    ['UNLINK_UNKNOWN',{terminal:{stop:stop({cleanup:'FAILED',cleanupCause:undefined})}}],
    ['NO_START',{terminal:{startAbort:'CAS_SKIPPED',stop:stop()}}],
    ['NO_LINE',{terminal:null,unitResult:null}],
  ];
  for(const [wanted,evidence] of rows)assert.equal(caseLabel(evidence),wanted);
});

test('linux soak: a started unit needs a confirmed stop and cleanup',()=>{
  const launches=['STOP_PROVEN'];
  const proven=extra=>({proof:'UNKNOWN_FINAL_CHARGED',stop:stop(extra)});
  assert.equal(stopProblem({terminal:proven(),launches}),false);
  assert.equal(stopProblem({terminal:null,launches}),false);
  assert.equal(stopProblem({terminal:{proof:'NO_START_PROVEN',stop:null},launches}),false);
  assert.equal(stopProblem({terminal:{proof:'UNCONFIRMED',stop:null},launches}),true);
  assert.equal(stopProblem({terminal:{proof:'UNCONFIRMED',stop:null},launches:[]}),false);
  for(const change of [{physicalStopped:false},{cleanup:'FAILED'},{cleanupCause:'SCRATCH_MISMATCH'}]){
    assert.equal(stopProblem({terminal:proven(change),launches}),true,JSON.stringify(change));
    assert.equal(stopProblem({terminal:proven(change),launches:[]}),false);
  }
  assert.ok(WORDS.stepWord.includes('proof'));
});

const summary=(root=[],ledger=[])=>storeSummary({root,ledger});
const record=(extra,name=UUID+'.json')=>({name,record:{pendingName:'.pending-'+UUID,...extra}});

test('linux soak: every store class has its row',()=>{
  const known=[{name:'.database-owner.json',type:'file',size:1},{name:'.storage-reservations',type:'dir'},
    {name:'a'.repeat(64),type:'dir'},{name:'atr14-'+'b'.repeat(64)+'.json',type:'file',size:1},
    {name:'atr14-v2-'+'c'.repeat(64),type:'dir'}];
  assert.deepEqual(leakItems({store:summary(known),jobStatus:'CANCELLED'}),[]);
  const readiness=summary([{name:'.pending-'+UUID,type:'file',size:4096}],
    [record({purpose:'quant-io-readiness-v1'})]);
  assert.deepEqual(leakItems({store:readiness,jobStatus:'CANCELLED'}),['readrec','readfile']);
  assert.deepEqual(readiness.readinessFileSizes,['4096']);
  const rows=[
    ['lock',summary([{name:'.storage-lock',type:'dir'}])],
    ['store_CRASHNAME',summary([{name:'.storage-lock.new-'+UUID,type:'dir'}])],
    ['store_TMP',summary([],[{name:UUID+'.json.tmp',record:null}])],
    ['store_PENDING_OTHER',summary([{name:'.pending-atr14-'+UUID+'.json',type:'file',size:9}])],
    ['store_ORPHAN_FOLDER',summary([{name:'.pending-'+UUID,type:'dir'}])],
    ['store_UNKNOWN',summary([{name:'stray.txt',type:'file',size:1}])],
  ];
  for(const [item,store] of rows){
    assert.deepEqual(leakItems({store,jobStatus:'CANCELLED',released:true}),[item]);
    assert.ok(WORDS.leak.includes(item),item);
  }
  assert.deepEqual(summary([{name:'stray.json.tmp',type:'file',size:1}]).classes,['TMP']);
  assert.deepEqual(summary([],[{name:UUID+'.json',record:null}]).classes,['UNKNOWN']);
  const sizes=[0,100,4096,5000].map(size=>({name:'.pending-'+UUID,type:'file',size}));
  assert.deepEqual(summary(sizes).readinessFileSizes,['0','small','4096','other']);
});

test('linux soak: what counts as left behind',()=>{
  const store=summary();
  assert.deepEqual(leakItems({store,jobStatus:'STOPPING',launches:['SPAWNED'],operations:['RESERVED'],units:1}),
    ['unit','openlaunch','openop','openjob']);
  assert.deepEqual(leakItems({store,jobStatus:'CANCELLED',launches:['STOP_PROVEN'],operations:['SETTLED','CRASHED']}),[]);
  const leftover=summary([{name:'.pending-'+UUID,type:'dir'}],[record({})]);
  const newDataset={records:1,pending:1};
  assert.deepEqual(leakItems({store:leftover,jobStatus:'CANCELLED',released:true,newDataset}),[]);
  assert.deepEqual(leakItems({store:leftover,jobStatus:'CANCELLED',released:false,newDataset}),['dsearly']);
  assert.deepEqual(leakItems({store:leftover,jobStatus:'CANCELLED',newDataset:{records:0,pending:1}}),['dsearly']);
  for(const jobStatus of ['QUEUED','RUNNING','STOPPING'])
    assert.deepEqual(leakItems({store,jobStatus}),['openjob'],jobStatus);
});

test('linux soak: early stop, no run and margin',()=>{
  assert.equal(isEarlyStop({jobStatus:'CANCELLED',diagnostic:'RESEARCH_INTERRUPTED',leakItems:[]}),true);
  assert.equal(isEarlyStop({jobStatus:'CANCELLED',diagnostic:'RESEARCH_INTERRUPTED',leakItems:['lock']}),false);
  assert.equal(isEarlyStop({jobStatus:'CANCELLED',diagnostic:null,leakItems:[]}),false);
  const terminal={proof:'UNCONFIRMED',stop:null};
  assert.equal(isNoRun({terminal,launches:[],jobStatus:'CANCELLED'}),true);
  assert.equal(isNoRun({terminal,launches:['SPAWNED'],jobStatus:'CANCELLED'}),false);
  assert.equal(isNoRun({terminal:{...terminal,stop:stop()},launches:[],jobStatus:'CANCELLED'}),false);
  assert.equal(isNoRun({terminal:{...terminal,terminalStage:'STOP'},launches:[],jobStatus:'CANCELLED'}),false);
  assert.equal(isNoRun({terminal,launches:[],jobStatus:'STOPPING'}),false);
  assert.equal(margin({registeredAt:1400,signalAt:1000,spawnAt:1100,showMs:20}),2655);
  assert.equal(margin({registeredAt:null,signalAt:1000,spawnAt:1100,showMs:20}),null);
  assert.equal(percentile([5,1,3,2,4],50),3);
  assert.equal(percentile([],50),null);
  assert.equal((upperBoundZero(150)*100).toFixed(2),'1.98');
  assert.equal(upperBoundZero(0),null);
});

test('linux soak: every verdict has its row',()=>{
  const base={leaks:0,n:100,min:100,broken:0,deviations:0,lowMargin:false,early:0};
  const rows=[['PASS',{}],['LEAK',{leaks:1,deviations:1}],['DEVIATION',{deviations:1,broken:1}],['BROKEN',{broken:1}],
    ['NOT_DONE',{done:false}],['SMALL_N',{n:99}],['PASS_LOW_MARGIN',{lowMargin:true}],['PASS_WITH_EARLY_STOP',{early:1}]];
  for(const [wanted,change] of rows)assert.equal(kindVerdict({...base,...change}),wanted);

  const seen=extra=>({leakItems:[],deviation:null,broken:null,late:false,offsetMs:50,spawned:true,early:false,...extra});
  const good={j1:seen(),j2:seen(),restart:{leakItems:[],deviation:null,broken:null}};
  assert.equal(smokeVerdict(good).verdict,'PASS');
  assert.equal(smokeVerdict({...good,j2:seen({offsetMs:501})}).verdict,'LATE');
  assert.equal(smokeVerdict({...good,j1:seen({late:true,offsetMs:null})}).verdict,'LATE');
  assert.equal(smokeVerdict({...good,j2:seen({early:true})}).verdict,'EARLY_STOP');
  assert.equal(smokeVerdict({...good,j2:seen({spawned:false})}).verdict,'EARLY_STOP');
  assert.deepEqual(smokeVerdict({j1:seen({broken:'claim'})}),{verdict:'BROKEN',step:'claim'});
  assert.deepEqual(smokeVerdict({j1:seen({deviation:'end'})}),{verdict:'DEVIATION',step:'end'});
  // A failed 75 s wait that leaves the job STOPPING is a leak, not a broken cycle.
  assert.equal(smokeVerdict({j1:seen({deviation:'end',leakItems:['openjob']})}).verdict,'LEAK');
  assert.equal(smokeVerdict({...good,done:false}).verdict,'NOT_DONE');
  assert.equal(smokeVerdict({...good,j2:seen({offsetMs:500})}).verdict,'PASS');
  assert.deepEqual(smokeVerdict({...good,restart:{...good.restart,deviation:'watch'}}),
    {verdict:'DEVIATION',step:'watch'});
  assert.equal(smokeVerdict({...good,restart:null}).verdict,'NOT_DONE');
  assert.equal(isBad(seen()),false);
  for(const change of [{leakItems:['lock']},{deviation:'end'},{broken:'claim'}])
    assert.equal(isBad(seen(change)),true,JSON.stringify(change));
  assert.equal(passed('PASS_LOW_MARGIN'),false);

  const a={leakItems:['readrec','openjob'],label:'F2N',readinessRecords:1,jobStatus:'STOPPING',launches:['SPAWNED']};
  const b={leakItems:['openjob'],label:'F1'};
  assert.equal(controlVerdict({a,b}),'CONTROL_OK');
  assert.equal(controlVerdict({a:{...a,leakItems:[]},b}),'CONTROL_BLIND');
  assert.equal(controlVerdict({a,b:{...b,label:'OTHER'}}),'CONTROL_BLIND');
  assert.equal(controlVerdict({a:null,b}),'CONTROL_BLIND');
  for(const change of [{readinessRecords:0},{jobStatus:'CANCELLED'},{launches:['STOP_PROVEN']}])
    assert.equal(controlVerdict({a:{...a,...change},b}),'CONTROL_BLIND',JSON.stringify(change));
  assert.equal(controlVerdict({a,b:{...b,leakItems:[]}}),'CONTROL_BLIND');

  const j2={jobStatus:'CANCELLED',diagnostic:null,hasResult:false,attempts:1,unit:'clean',newRecords:2};
  assert.equal(asDay({j2,cycleBad:false}),true);
  assert.equal(asDay({j2:{...j2,newRecords:3},cycleBad:false}),false);
  assert.equal(asDay({j2:{...j2,diagnostic:'RESEARCH_INTERRUPTED'},cycleBad:false}),false);
  assert.equal(asDay({j2,cycleBad:true}),false);
  for(const change of [{attempts:2},{hasResult:true},{unit:'unclean'},{late:true},{jobStatus:'STOPPING'}])
    assert.equal(asDay({j2:{...j2,...change},cycleBad:false}),false,JSON.stringify(change));
});

const stopRecord=extra=>({kind:'term',broken:null,deviation:null,leakItems:[],label:'',offsetMs:40,
  launchAtSignal:'SPAWNED',spawned:true,late:false,miss:false,early:false,noRun:false,regMs:30,marginMs:2900,
  terminal:{proof:'UNKNOWN_FINAL_CHARGED',terminalStage:'CLEANUP',stop:{stopMs:200}},unit:'clean',newRecords:0,
  released:true,jobStatus:'CANCELLED',diagnostic:null,hasResult:false,attempts:1,recordFrom:null,...extra});

function plainRun(terms,cancels){
  const state=blankState();
  for(let index=0;index<terms;index++)tally(state,{type:'short',j1:null,j2:stopRecord(),restart:null});
  for(let index=0;index<cancels;index++)tally(state,{type:'full',j1:stopRecord({kind:'cancel'}),j2:null,restart:null});
  return state;
}

test('linux soak: counting and verdict of the plain set',()=>{
  const state=plainRun(100,8);
  assert.equal(conclude('plain',state,{done:true}),true);
  assert.equal(state.verdict.term.n,100);
  assert.equal(state.verdict.cancel.n,8);
  assert.equal(state.asday,100);
  const lines=Object.fromEntries(render('plain',state).map(line=>[line.slice(0,line.indexOf('=')),line]));
  assert.match(lines.LS_RATE,/term_0of100,term_ub_2\.95pct,cancel_0of8/);
  assert.equal(lines.LS_VERDICT,
    'LS_VERDICT=term_PASS_n_100,cancel_PASS_n_8,asday_100of108,early_0,nospawn_0');

  const small=plainRun(99,8);
  assert.equal(conclude('plain',small,{done:true}),false);
  assert.equal(small.verdict.term.verdict,'SMALL_N');

  const unspawned=plainRun(100,8);
  tally(unspawned,{type:'short',j1:null,j2:stopRecord({spawned:false,early:true,diagnostic:'RESEARCH_INTERRUPTED'}),
    restart:null});
  assert.equal(conclude('plain',unspawned,{done:true}),true);
  assert.equal(unspawned.verdict.term.n,100);
  assert.equal(unspawned.verdict.term.verdict,'PASS_WITH_EARLY_STOP');

  const leaking=plainRun(100,8);
  tally(leaking,{type:'full',j1:null,j2:stopRecord({deviation:'result'}),
    restart:{leakItems:['readrec'],deviation:null,broken:null}});
  assert.equal(conclude('plain',leaking,{done:true}),false);
  assert.equal(leaking.verdict.term.verdict,'LEAK');
  assert.equal(leaking.rate.term.leaks,1);
  assert.match(render('plain',leaking).find(line=>line.startsWith('LS_FIRST=')),/case_OTHER,leak_readrec/);

  const failed=plainRun(100,8);
  assert.equal(conclude('plain',failed,{done:false,failedPart:'storage'}),false);
  assert.equal(failed.verdict.cancel.verdict,'BROKEN');
});

test('linux soak: each red rule of the plain set alone keeps it red',()=>{
  const cancel=extra=>({type:'full',j1:stopRecord({kind:'cancel',...extra}),j2:null,restart:null});
  const run=(change,cancels=8)=>{
    const state=plainRun(100,cancels);
    change(state);
    assert.equal(conclude('plain',state,{done:true}),false);
    return state.verdict;
  };
  assert.equal(run(()=>{},7).cancel.verdict,'SMALL_N');
  assert.equal(run(state=>tally(state,cancel({deviation:'end'}))).cancel.verdict,'DEVIATION');
  const broken=run(state=>tally(state,{type:'short',j1:null,j2:stopRecord({broken:'claim'}),restart:null}));
  assert.deepEqual(broken.term,{n:100,verdict:'BROKEN'});
  assert.equal(run(state=>tally(state,cancel({marginMs:999}))).term.verdict,'PASS_LOW_MARGIN');
  assert.equal(run(state=>{state.reg.margins.length=0;}).term.verdict,'PASS_LOW_MARGIN');

  const atFloor=plainRun(100,8);
  tally(atFloor,cancel({marginMs:1000}));
  assert.equal(conclude('plain',atFloor,{done:true}),true);
});

test('linux soak: a late stop has no offset',()=>{
  const late=stopRecord({late:true,offsetMs:1797980000000});
  assert.ok(recordTokens(late).includes('off_none'));
  assert.ok(recordTokens(stopRecord()).includes('off_40'));
  const state=blankState();
  tally(state,{type:'short',j1:null,j2:late,restart:null});
  assert.deepEqual(state.offsets.term,[]);
});

const lineOf=(set,state,key)=>render(set,state).find(line=>line.startsWith(key+'='));

test('linux soak: the text of the lines',()=>{
  const j2=stopRecord({leakItems:['openjob','lock'],label:'F1',readinessRecords:1,launches:['STOP_PROVEN','SPAWNED'],
    deviation:'proof',answer:null,
    terminal:{proof:'UNCONFIRMED',terminalStage:'CLEANUP',reason:'PROFILE_STOP_REQUESTED',
      stop:{stopMs:200,cleanup:'FAILED',cleanupCause:'UNLINK_FAILED'}}});
  assert.equal(lineOf('smoke',{...blankState(),j2,tries:2},'LS_J2'),
    'LS_J2=job_CANCELLED,diag_none,spawn_yes,off_40,leak_openjob.lock,case_F1,rr_1,launch_STOP_PROVEN.SPAWNED,'+
    'unit_clean,broken_none,dev_proof,proof_UNCONFIRMED,stage_CLEANUP,atsig_SPAWNED,late_no,answer_none,att_1,'+
    'res_none,reg_30,stopms_200,tries_2,reason_PROFILE_STOP_REQUESTED,clean_FAILED,cause_UNLINK_FAILED');

  const long='QUANT_IO_LAUNCH_CONFIGURATION_REQUIRED';
  // A wide record: every leak item that is not a store class or a data set, and long words.
  const wide=stopRecord({jobStatus:'SUCCEEDED',diagnostic:long,readinessRecords:1,label:'OTHER',
    leakItems:['readrec','readfile','lock','unit','openlaunch','openop','openjob'],
    launches:['STOP_PROVEN','STOP_PROVEN'],
    terminal:{proof:'MEASURED_FINAL_SETTLED',terminalStage:'QUIESCENCE',reason:long,
      stop:{stopMs:11000,cleanup:'FAILED',cleanupCause:'SCRATCH_MISMATCH'}}});
  const wideState={...blankState(),j2:wide,tries:4,ca:wide};
  for(const [set,key] of [['smoke','LS_J2'],['control','LS_CA']])
    assert.ok(lineOf(set,wideState,key).endsWith(',cause_SCRATCH_MISMATCH'),key);

  const leaking=plainRun(100,8);
  tally(leaking,{type:'short',j1:null,j2:stopRecord({leakItems:['lock']}),restart:null});
  tally(leaking,{type:'short',j1:null,j2:stopRecord({spawned:false,early:true}),restart:null});
  assert.equal(lineOf('plain',leaking,'LS_RATE'),
    'LS_RATE=term_1of101,term_ub_none,cancel_0of8,cancel_ub_31.23pct,early_1of102,nospawn_1');

  const upTo=(count,from=0)=>Array.from({length:count},(_,index)=>from+index+1);
  const reg={bench:upTo(100),show:upTo(20),margins:upTo(100,1000),cycles:upTo(100,200)};
  assert.equal(lineOf('plain',{...blankState(),reg},'LS_REG'),
    'LS_REG=bench_n_100,bench_p50_50,bench_p95_95,bench_p99_99,bench_max_100,show_p95_19,'+
    'margin_min_atmost_1001,margin_p5_atmost_1005,reg_n_100,reg_p50_250,reg_p95_295,reg_p99_299,reg_max_300');

  const counted={...blankState(),leaks:{dsover:3},proof:{proofs:{NO_RUN:2},stages:{}}};
  assert.match(lineOf('plain',counted,'LS_LEAK'),/,dsover_3,/);
  assert.match(lineOf('plain',counted,'LS_PROOF'),/,NO_RUN_2$/);

  const fault={step:'probe',name:'Error',code:'X',message:'m'.repeat(400),
    log:['l'.repeat(200),'two','three','four','five','six','seven','eight']};
  assert.equal(lineOf('smoke',{...blankState(),fault},'LS_FAULT'),
    `LS_FAULT=step_probe,Error,X,${'m'.repeat(300)},log,${'l'.repeat(150)},two,three,four,five,six,seven`);
  assert.equal(cleanFault('x'.repeat(1000)).length,900);
});

const HOSTILE='/home/someone/secret text\n%0A::error::'+'q'.repeat(3000);
// A short one as well: the long value alone is dropped by the cap of a line, so it cannot show a missing word list.
const SHORT_HOSTILE='/secret %';

function hostileState(HOSTILE){
  const record={kind:HOSTILE,jobStatus:HOSTILE,diagnostic:HOSTILE,spawned:HOSTILE,offsetMs:HOSTILE,leakItems:[HOSTILE],
    label:HOSTILE,readinessRecords:HOSTILE,launches:[HOSTILE],operations:[HOSTILE],unit:HOSTILE,broken:HOSTILE,
    deviation:HOSTILE,launchAtSignal:HOSTILE,late:HOSTILE,answer:HOSTILE,attempts:HOSTILE,hasResult:HOSTILE,
    regMs:HOSTILE,goneMs:HOSTILE,marginMs:HOSTILE,unitsLater:HOSTILE,unitResult:HOSTILE,recordFrom:HOSTILE,
    readinessFileSizes:[HOSTILE],
    terminal:{proof:HOSTILE,reason:HOSTILE,runError:HOSTILE,terminalReason:HOSTILE,terminalStage:HOSTILE,
      startAbort:HOSTILE,childCode:HOSTILE,exitStatus:HOSTILE,exitSignal:HOSTILE,
      stop:{launcherClosed:HOSTILE,startRegistered:HOSTILE,pendingStartsExcluded:HOSTILE,physicalStopped:HOSTILE,
        cleanup:HOSTILE,cleanupCause:HOSTILE,lockBreak:HOSTILE,stopMs:HOSTILE,cleanupMs:HOSTILE}}};
  const numbers=new Proxy({},{get:()=>HOSTILE});
  return {env:{systemd:HOSTILE,kernel:HOSTILE,node:HOSTILE,cpus:HOSTILE,memoryGb:HOSTILE,ext4:HOSTILE,expire:HOSTILE,
    writeback:HOSTILE,io:HOSTILE},setup:Object.fromEntries(PARTS.map(part=>[part,HOSTILE])),
    stage:{word:HOSTILE,cycle:HOSTILE},fault:{step:HOSTILE,name:HOSTILE,code:HOSTILE,message:HOSTILE,log:[HOSTILE]},
    j1:record,j2:record,tries:HOSTILE,ca:record,cb:record,
    restart:{ready:HOSTILE,quiet:HOSTILE,jobStatus:HOSTILE,attempts:HOSTILE,newLaunches:HOSTILE,active:HOSTILE,
      unit:HOSTILE},stores:{a:[HOSTILE],b:[HOSTILE],c:[HOSTILE]},smoke:{verdict:HOSTILE,step:HOSTILE},
    control:{verdict:HOSTILE,a:HOSTILE,b:HOSTILE},counts:numbers,leaks:numbers,cases:numbers,
    rate:{term:{leaks:HOSTILE,n:HOSTILE},cancel:{leaks:HOSTILE,n:HOSTILE},early:HOSTILE,nospawn:HOSTILE},
    proof:{proofs:numbers,stages:numbers},offsets:{term:[HOSTILE],cancel:[HOSTILE]},
    cells:SWEEP_OFFSETS.map(()=>({seen:HOSTILE,n:HOSTILE,spawned:HOSTILE,over:HOSTILE,early:HOSTILE,leak:HOSTILE,
      dsleft:HOSTILE,rel:HOSTILE,offsets:[HOSTILE],stopMs:[HOSTILE]})),
    sweep:{verdict:HOSTILE,n:HOSTILE,cells:HOSTILE,over:HOSTILE,early:HOSTILE,crash:HOSTILE,asday:HOSTILE,
      cycles:HOSTILE},
    crash:{stops:HOSTILE,new:HOSTILE,old:HOSTILE,records:HOSTILE,adopted:HOSTILE,ds0:HOSTILE,ds1:HOSTILE,ds2:HOSTILE,
      withDs:HOSTILE,settled:HOSTILE,charged:HOSTILE,runMs:[HOSTILE]},
    reg:{bench:[HOSTILE],show:[HOSTILE],cycles:[HOSTILE],margins:[HOSTILE]},stopMs:[HOSTILE],
    first:{cycle:HOSTILE,record},
    verdict:{term:{verdict:HOSTILE,n:HOSTILE},cancel:{verdict:HOSTILE,n:HOSTILE},asday:HOSTILE,cycles:HOSTILE,
      early:HOSTILE,nospawn:HOSTILE}};
}

test('linux soak: hostile values never reach a public line',()=>{
  for(const [set,keys] of Object.entries(SETS)){
    for(const state of [hostileState(HOSTILE),hostileState(SHORT_HOSTILE),{},blankState()]){
      const lines=render(set,state);
      assert.equal(lines.length,keys.length);
      keys.forEach(([key,cap],index)=>{
        assert.match(lines[index],linePattern(key,cap));
        if(key!=='LS_FAULT'){
          assert.doesNotMatch(lines[index],/secret|someone|qqqqq|\/|%/);
          // The whole line must not have been dropped: each word list has to replace its own value.
          assert.notEqual(lines[index],`${key}=other`);
        }else assert.doesNotMatch(lines[index],/[\s%]/);
      });
    }
  }
  assert.equal(cleanFault('a b\n%/c::d'),'a_b_/c::d');
  assert.equal(cleanFault(''),'none');
});

test('linux soak: a line that is too long loses its last items',()=>{
  const state=blankState();
  state.first={cycle:1,record:stopRecord({leakItems:[...WORDS.leak],label:'OTHER',
    launches:Array(30).fill('STOP_PROVEN'),operations:Array(30).fill('CRASHED_UNCONFIRMED')})};
  const line=render('plain',state).find(item=>item.startsWith('LS_FIRST='));
  assert.ok(line.startsWith('LS_FIRST=cycle_1,kind_term,case_OTHER'));
  assert.ok(line.length<=700+'LS_FIRST='.length);
});

test('linux soak: the workflow publishes exactly the lines of each set',()=>{
  const text=read('.github/workflows/linux-soak.yml');
  assert.doesNotMatch(text,/\t/);
  const steps=text.split('\n      - ').filter(step=>step.includes('set -- LS_'));
  const published={};
  for(const step of steps){
    const set=/PUBLISH_SET: (\w+)/.exec(step)[1];
    assert.ok(step.includes(`\n        if: always() && matrix.set == '${set}'\n`),set);
    const keys=/\n\s+set -- (LS_[^\n]+)\n/.exec(step)[1].split(' ');
    assert.deepEqual(keys,SETS[set].map(([key,cap])=>`${key}:${cap}`));
    const from=Number(/PUBLISH_FROM: '(\d+)'/.exec(step)[1]),to=Number(/PUBLISH_TO: '(\d+)'/.exec(step)[1]);
    assert.ok(to-from+1<=10,'at most 10 notices per step');
    (published[set]??=[]).push(...Array.from({length:to-from+1},(_,index)=>from+index));
  }
  for(const [set,keys] of Object.entries(SETS))
    assert.deepEqual(published[set],keys.map((_,index)=>index+1),set);
  const matrix=[...text.matchAll(/\{set: (\w+), shard: (\d+), minutes: (\d+), runlimit: (\d+), limit: (\d+)\}/g)];
  assert.equal(matrix.length,text.match(/- \{set: /g).length);
  assert.deepEqual([...new Set(matrix.map(row=>row[1]))].sort(),Object.keys(SETS).sort());
  assert.equal(new Set(matrix.map(row=>row[1]+' '+row[2])).size,matrix.length,'one job per set and shard');
  for(const row of matrix)assert.ok(Number(row[4])<Number(row[5]));
  for(const step of steps){
    assert.ok(step.includes('\n          PUBLISH_SHARD: ${{ matrix.shard }}\n'));
    for(const title of step.match(/title=[^:]+/g))
      assert.match(title,/^title=LINUX_SOAK \$\{PUBLISH_SET\} \$\{PUBLISH_SHARD\}(?: \$\{k\})?$/);
  }
});

test('linux soak: the stand-in replaces one property and nothing else',()=>{
  const text=read('tools/linux-soak/worker-preload.mjs');
  assert.equal(text.match(/defineProperty/g).length,1);
  assert.doesNotMatch(text,/register|console\./);
});

test('linux soak: no local path or local name in the public files',()=>{
  const banned=[['C:','Users'].join('/'),['C:','Users'].join('\\'),['C:','','Users'].join('\\'),
    ['.qa','local'].join('-'),['qa','src'].join('-')];
  const word=new RegExp('\\b'+['R','W'].join('')+'\\b');
  for(const name of FILES){
    const text=read(name);
    for(const piece of banned)assert.ok(!text.includes(piece),`${name}: ${banned.indexOf(piece)}`);
    assert.doesNotMatch(text,word,name);
  }
});

test('linux soak: the runner guard refuses elsewhere',()=>{
  const env={GITHUB_ACTIONS:'true',RUNNER_TEMP:'/tmp/runner'};
  assert.doesNotThrow(()=>assertRunner({platform:'linux',env}));
  for(const value of [{platform:'win32',env},{platform:'linux',env:{RUNNER_TEMP:'/tmp/runner'}},
    {platform:'linux',env:{GITHUB_ACTIONS:'true'}}])
    assert.throws(()=>assertRunner(value),{code:'NOT_A_RUNNER'});
  assert.deepEqual(parseArgs(['smoke','--minutes','0','--release','r','--dir','d','--sysctl-before','s']),
    {set:'smoke',minutes:0,release:'r',dir:'d',sysctlBefore:'s'});
  assert.throws(()=>parseArgs(['other','--release','r','--dir','d','--sysctl-before','s']),{code:'USAGE'});
});

test('linux soak: the disk of a folder on a partition is the whole disk',()=>{
  const files={'/sys/devices/disk/sda/dev':'8:0\n'};
  const io={dev:()=>2049n,realpath:name=>name==='/sys/dev/block/8:1'?'/sys/devices/disk/sda/sda1':name,
    exists:name=>name==='/sys/devices/disk/sda/sda1/partition',read:name=>files[name],
    isBlockDevice:name=>name==='/dev/sda'};
  assert.equal(deviceNumber(2049n),'8:1');
  assert.deepEqual(diskOf('/work',io),{device:'8:0',devicePath:'/dev/sda'});
  assert.throws(()=>diskOf('/work',{...io,isBlockDevice:()=>false}),{code:'NOT_A_BLOCK_DEVICE'});
});

test('linux soak: unit and environment files',()=>{
  const unit=unitText({workingDirectory:'/work/release',environmentFile:'/work/worker.env',
    execStart:['/usr/bin/node','--import','/work/preload.mjs','/work/release/main.js'],devicePath:'/dev/sda',
    bytesPerSecond:524288,logFile:'/work/worker.log'});
  for(const line of ['StartLimitIntervalSec=0','Type=exec','KillMode=mixed','TimeoutStopSec=90','Restart=no',
    'IOReadBandwidthMax=/dev/sda 524288','ExecStart=/usr/bin/node --import /work/preload.mjs /work/release/main.js'])
    assert.ok(unit.split('\n').includes(line),line);
  assert.equal(environmentText({A:'1',B:'unix:path=/run/user/1/bus'}),'A=1\nB=unix:path=/run/user/1/bus\n');
  assert.throws(()=>environmentText({A:'two words'}),{code:'UNSAFE_UNIT_VALUE'});
  assert.deepEqual(parseShow('ActiveState=active\nResult=success\n'),{ActiveState:'active',Result:'success'});
});

test('linux soak: the lines of the log that say why the worker ended',()=>{
  const uncaught=['Quant research storage lock at startup: NOT_NEEDED','file:///work/main.js:99','    throw error;','    ^',
    '','Error: QUANT_IO_TELEMETRY_UNAVAILABLE','    at fail (file:///work/io.js:6:43)','    at main (file:///work/main.js:9:1) {',
    "  code: 'QUANT_IO_TELEMETRY_UNAVAILABLE',",'  ioDiagnostic: {',"    phase: 'limits',","    cause: 'limits_mismatch'",'  }','}',
    '','Node.js v24.22.3',''].join('\n');
  assert.deepEqual(tellingLines(uncaught),['Error: QUANT_IO_TELEMETRY_UNAVAILABLE',"code: 'QUANT_IO_TELEMETRY_UNAVAILABLE'",
    "phase: 'limits'","cause: 'limits_mismatch'",'at fail (file:///work/io.js:6:43)']);
  assert.deepEqual(tellingLines('TypeError [ERR_INVALID_ARG_TYPE]: bad\n'),['TypeError [ERR_INVALID_ARG_TYPE]: bad']);
  assert.deepEqual(tellingLines('one\n\ntwo\nthree\nfour\n'),['two','three','four']);
  const database=['error: relation "x" does not exist','    at parse (file:///work/pg.js:1:2) {',"  code: '42P01',",
    "  routine: 'parserOpenTable'",'}','','Node.js v24.22.3',''].join('\n');
  assert.deepEqual(tellingLines(database),['error: relation "x" does not exist',"code: '42P01'",
    'at parse (file:///work/pg.js:1:2)']);
  assert.deepEqual(tellingLines('Error: first\nRangeError: last\n'),['RangeError: last']);
  assert.deepEqual(tellingLines(''),[]);
  const line=render('smoke',{...blankState(),fault:{step:'probe',name:'Error',code:'WORKER_ENDED',message:'ended',
    log:tellingLines(uncaught)}}).at(-1);
  assert.match(line,linePattern('LS_FAULT',900));
  assert.match(line,/phase:_limits_,cause:_limits_mismatch_/);
});

test('linux soak: reading the log, the unit list and the cgroup files',()=>{
  const line=JSON.stringify({jobId:UUID,proof:'UNKNOWN_FINAL_CHARGED',reason:'/secret',terminalStage:'STOP',
    stop:{launcherClosed:true,startRegistered:false,stopMs:3010,unit:'secret'}});
  const found=parseTerminal(['text',line,'{broken',JSON.stringify({jobId:'x',proof:'UNCONFIRMED'})].join('\n'),UUID);
  assert.equal(found.count,1);
  assert.equal(found.record.proof,'UNKNOWN_FINAL_CHARGED');
  assert.equal(found.record.reason,undefined);
  assert.equal(found.record.stop.stopMs,3010);
  assert.equal(Object.hasOwn(found.record.stop,'unit'),false);
  assert.deepEqual(readyLines('Quant research storage lock at startup: NOT_NEEDED\n'+
    'Dedicated PostgreSQL Quant research worker started\n'),{lock:'NOT_NEEDED',started:true});
  assert.deepEqual(readyLines('starting\n'),{lock:null,started:false});
  assert.deepEqual(parsePids('12\n34\n\n'),[12,34]);
  assert.deepEqual(parseUnitList(`  ${UNIT} loaded active running x\nrobot-quant-other.service loaded\n`),[UNIT]);
});

test('linux soak: the sampler times the client and its unit',()=>{
  let now=0,pids=[10],folders=[];
  const names={10:'node',11:'node'};
  const sampler=createSampler({workerDir:'/sys/fs/cgroup/app.slice/w.service',mainPid:10,clock:()=>now,
    io:{pids:()=>pids,comm:pid=>names[pid],folders:()=>folders}});
  const step=()=>{now++;sampler.tick();};
  step();pids=[10,11];step();names[11]='systemd-run';step();folders=[UNIT];step();pids=[10];step();folders=[];step();
  assert.deepEqual(sampler.seen,{spawnAt:3,clientGoneAt:5,clientSeenAt:4,registeredAt:4,unitGoneAt:6});
});

test('linux soak: the delayed signal waits for its moment and then looks once more',async()=>{
  assert.deepEqual(SWEEP_OFFSETS,[0,50,100,150,200,300,400,500,600,800,1000,1250,1500,2000,2500,3000]);
  const row={status:'RUNNING',attempts:1,diagnostic:null,launch:'RELEASED'};
  const run=async(delayMs,{early=0,at=5000}={})=>{
    let now=at;
    const pauses=[];
    const look=await lastLook(async()=>({...row,readAt:now}),{startedAt:5000,delayMs,clock:()=>now,
      // A timer that fires `early` ms too soon, once.
      pause:async ms=>{pauses.push(ms);now+=pauses.length===1?ms-early:ms;}});
    return {pauses,look};
  };
  const waited=await run(800,{early:1});
  assert.deepEqual(waited.pauses,[800,1]);
  assert.equal(waited.look.row.readAt,5800);
  assert.equal(waited.look.word,'running');
  assert.deepEqual((await run(0,{at:5003})).pauses,[]);
  // A start time with a part of a ms is never cut short.
  assert.deepEqual((await run(10.4)).pauses,[11]);

  const word=change=>lookWord({...row,...change});
  assert.equal(word({status:'STOPPING'}),'running');
  assert.equal(word({status:'STOPPING',diagnostic:'RESEARCH_INTERRUPTED'}),'running');
  assert.equal(word({status:'SUCCEEDED'}),'over');
  assert.equal(word({status:'CANCELLED'}),'over');
  for(const change of [{status:'CANCELLED',diagnostic:'DEADLINE_EXCEEDED'},{status:'SUCCEEDED',diagnostic:'X'},
    {status:'FAILED'},{status:'QUEUED'},{status:'PAUSED'},{attempts:2},{status:'CANCELLED',attempts:2}])
    assert.equal(word(change),'unexpected',JSON.stringify(change));
});

test('linux soak: a job that had ended before the signal is not judged by its job state',()=>{
  const state={status:'CANCELLED',hasResult:false,attempts:1,diagnostic:null,launches:['STOP_PROVEN'],lines:1};
  assert.equal(resultProblem(state),null);
  for(const change of [{status:'SUCCEEDED'},{hasResult:true},{attempts:2}]){
    assert.equal(resultProblem({...state,...change}),'result',JSON.stringify(change));
    assert.equal(resultProblem({...state,...change,over:true}),null,JSON.stringify(change));
  }
  for(const change of [{lines:0},{lines:2},{lines:0,diagnostic:'RESEARCH_INTERRUPTED'}]){
    assert.equal(resultProblem({...state,...change}),'line',JSON.stringify(change));
    assert.equal(resultProblem({...state,...change,over:true}),null,JSON.stringify(change));
  }
  assert.equal(resultProblem({...state,lines:0,diagnostic:'RESEARCH_INTERRUPTED',launches:[]}),null);
  const early={jobStatus:'CANCELLED',diagnostic:'RESEARCH_INTERRUPTED',leakItems:[]};
  assert.equal(isEarlyStop(early),true);
  assert.equal(isEarlyStop({...early,over:true}),false);
  // The unit stop and what stayed behind still count for such a record.
  assert.equal(isBad({leakItems:[],deviation:'stop',broken:null,over:true}),true);
  assert.equal(isBad({leakItems:['lock'],deviation:null,broken:null,over:true}),true);
  assert.equal(isBad({leakItems:[],deviation:null,broken:null,over:true}),false);
});

const cycleAt=(delayMs,extra)=>({type:'short',j1:null,j2:stopRecord({delayMs,...extra}),restart:null});

test('linux soak: the lines of the sweep set',()=>{
  const keys=SETS.sweep.map(([key])=>key);
  assert.equal(keys.length,28);
  assert.deepEqual(keys.slice(0,9),['LS_ENV','LS_SETUP','LS_STAGE','LS_COUNT','LS_LEAK','LS_RATE','LS_CASES',
    'LS_PROOF','LS_STOPMS']);
  assert.deepEqual(keys.slice(9,25),
    Array.from({length:16},(_,index)=>'LS_C'+String(index+1).padStart(2,'0')));
  assert.deepEqual(keys.slice(25),['LS_FIRST','LS_VERDICT','LS_FAULT']);
  assert.ok(SETS.sweep.slice(9,25).every(([,cap])=>cap===260));

  const state=blankState();
  const at=(offsetMs,stopMs,extra)=>cycleAt(200,{offsetMs,launchAtSignal:'RELEASED',
    terminal:{stop:{stopMs}},...extra});
  tally(state,at(231,48));
  tally(state,at(262,95,{newRecords:1}));
  tally(state,at(240,50,{over:true,launchAtSignal:'STOP_PROVEN'}));
  tally(state,at(220,null,{spawned:false,early:true,launchAtSignal:'INTENT_RECORDED',terminal:null}));
  tally(state,at(null,null,{offsetMs:null,late:true,spawned:false,leakItems:['lock'],terminal:null}));
  tally(state,at(999,999,{broken:'claim'}));
  assert.equal(lineOf('sweep',state,'LS_C05'),
    'LS_C05=at_200,n_4,spawn_3,over_1,early_1,leak_1,dsleft_1,rel_2,off_p50_231,off_max_262,stop_p50_50,stop_max_95');
  assert.equal(lineOf('sweep',state,'LS_C01'),'LS_C01=at_0,n_0,spawn_none,over_none,early_none,leak_none,'+
    'dsleft_none,rel_none,off_p50_none,off_max_none,stop_p50_none,stop_max_none');
  assert.equal(state.cells[4].live,2);
  // A job that was already stopping by itself tests no signal, so its stop is not live.
  const own=blankState();
  tally(own,at(210,40,{early:true}));
  assert.deepEqual([own.cells[4].spawned,own.cells[4].live],[1,0]);
  // A job that failed by itself before its moment gets no signal, but what it left behind counts.
  tally(own,at(null,null,{offsetMs:null,broken:'claim',leakItems:['lock'],terminal:null}));
  assert.deepEqual([own.counts.broken,own.rate.term.leaks,own.leaks.lock,own.cells[4].leak,own.cells[4].n],[1,1,1,1,1]);
  assert.equal(conclude('sweep',own,{done:true}),false);
  assert.equal(own.sweep.verdict,'LEAK');
  // A record of another set belongs to no cell.
  assert.equal(plainRun(3,1).cells.reduce((sum,cell)=>sum+cell.seen,0),0);
});

test('linux soak: every word of the sweep verdict has its row',()=>{
  const cells=(change={})=>SWEEP_OFFSETS.map((_,index)=>({n:10,live:index<10?10:0,...change[index]}));
  const base={leaks:0,deviations:0,broken:0,cells:cells()};
  const rows=[['PASS',{}],['LEAK',{leaks:1,deviations:1}],['DEVIATION',{deviations:1,broken:1}],
    ['BROKEN',{broken:1,done:false}],['NOT_DONE',{done:false,cells:cells({0:{n:0}})}],
    ['SMALL_N',{cells:cells({15:{n:9,live:0}})}],['SMALL_N',{cells:cells({9:{live:9}})}]];
  for(const [wanted,change] of rows){
    assert.equal(sweepVerdict({...base,...change}),wanted,JSON.stringify(change));
    assert.ok(WORDS.verdict.includes(wanted));
  }
});

test('linux soak: counting and verdict of the sweep set',()=>{
  assert.deepEqual([0,1,7,8,15,16].map(index=>sweepCell(index,1)),[0,1,7,8,15,0]);
  assert.deepEqual([0,7,8].map(index=>sweepCell(index,2)),[8,15,0]);

  // Ten stops at every moment; the last six moments lie after the end of the job.
  const sweepRun=()=>{
    const state=blankState();
    SWEEP_OFFSETS.forEach((delayMs,index)=>{
      for(let count=0;count<10;count++)tally(state,cycleAt(delayMs,{over:index>=10}));
    });
    return state;
  };
  const state=sweepRun();
  assert.equal(conclude('sweep',state,{done:true}),true);
  assert.equal(lineOf('sweep',state,'LS_VERDICT'),
    'LS_VERDICT=sweep_PASS_n_160,cells_10of16,over_60,early_0,asday_160of160');

  // Early stops and no margin at all do not keep the set red.
  const early=sweepRun();
  tally(early,cycleAt(0,{spawned:false,early:true,diagnostic:'RESEARCH_INTERRUPTED'}));
  early.reg.margins.length=0;
  assert.equal(conclude('sweep',early,{done:true}),true);
  assert.match(lineOf('sweep',early,'LS_VERDICT'),/^LS_VERDICT=sweep_PASS_n_160,.*,early_1,asday_160of161$/);

  const red=(change,done={done:true})=>{
    const run=sweepRun();
    change(run);
    assert.equal(conclude('sweep',run,done),false);
    return run.sweep.verdict;
  };
  assert.equal(red(run=>tally(run,cycleAt(0,{leakItems:['lock'],over:true}))),'LEAK');
  assert.equal(red(run=>tally(run,cycleAt(0,{deviation:'stop',over:true}))),'DEVIATION');
  assert.equal(red(run=>tally(run,cycleAt(0,{broken:'claim'}))),'BROKEN');
  assert.equal(red(()=>{},{done:false,failedPart:'storage'}),'BROKEN');
  assert.equal(red(()=>{},{done:false}),'NOT_DONE');
  assert.equal(red(run=>{run.cells[15].n=9;}),'SMALL_N');
  // A moment with ten stops of which one came after the end of the job holds only nine that count.
  assert.equal(red(run=>{run.cells[9].live=9;}),'SMALL_N');
});

// One cancel of set csweep, as tally sees it.
const cancelAt=(delayMs,extra)=>({type:'short',j1:null,j2:stopRecord({kind:'cancel',delayMs,launchAtSignal:'RELEASED',
  over:false,crashNew:0,crashOld:0,runMs:600,...extra}),restart:null});
const crashed=extra=>({leakItems:['store_CRASHNAME'],label:'STORE_OTHER_CRASHNAME',crashOld:1,...extra});

test('linux soak: the moments and the cells of both sets with cells',()=>{
  assert.deepEqual(CSWEEP_OFFSETS,
    [100,150,170,190,210,230,250,270,290,310,330,360,400,500,1000,3000]);
  assert.ok(Object.isFrozen(CSWEEP_OFFSETS));
  assert.equal(delaysOf('sweep'),SWEEP_OFFSETS);
  assert.equal(delaysOf('csweep'),CSWEEP_OFFSETS);
  assert.deepEqual([0,7,8,15,16].map(index=>sweepCell(index,1,CSWEEP_OFFSETS)),[0,7,8,15,0]);
  assert.deepEqual([0,8].map(index=>sweepCell(index,2,CSWEEP_OFFSETS)),[8,0]);
  assert.deepEqual([0,8].map(index=>sweepCell(index,3,CSWEEP_OFFSETS)),[0,8]);
  // The list of the set counts, not the list of set sweep.
  assert.equal(sweepCell(3,1,[1,2,3]),0);
});

test('linux soak: the lines of set csweep',()=>{
  const sweep=SETS.sweep.map(([key])=>key),keys=SETS.csweep.map(([key])=>key);
  assert.equal(keys.length,30);
  assert.equal(keys[keys.indexOf('LS_CASES')+1],'LS_CRASH');
  assert.equal(keys[keys.indexOf('LS_CRASH')+1],'LS_LEFT');
  assert.deepEqual(keys.filter(key=>key!=='LS_CRASH'&&key!=='LS_LEFT'),sweep);
  assert.equal(SETS.csweep.find(([key])=>key==='LS_CRASH')[1],260);
  assert.equal(SETS.csweep.find(([key])=>key==='LS_LEFT')[1],260);
  assert.equal(lineOf('csweep',blankState('csweep'),'LS_CRASH'),'LS_CRASH=stops_0,new_0,old_0,adopted_0,ds0_0,'+
    'ds1_0,ds2_0,crash_with_ds_0of0,settled_0,charged_0,run_p50_none');
  const state=blankState('csweep');
  state.crash={stops:310,new:4,old:6,records:10,adopted:31,ds0:250,ds1:38,ds2:22,withDs:10,settled:200,charged:110,
    runMs:[500,612,900]};
  assert.equal(lineOf('csweep',state,'LS_CRASH'),'LS_CRASH=stops_310,new_4,old_6,adopted_31,ds0_250,ds1_38,ds2_22,'+
    'crash_with_ds_10of60,settled_200,charged_110,run_p50_612');
  assert.match(lineOf('csweep',state,'LS_C01'),/^LS_C01=at_100,n_0,/);
  assert.match(lineOf('csweep',state,'LS_C16'),/^LS_C16=at_3000,n_0,/);
});

test('linux soak: the text of LS_LEFT and of the two cell tokens of set csweep',()=>{
  assert.equal(lineOf('csweep',blankState('csweep'),'LS_LEFT'),'LS_LEFT=n_0,today_ok_0,clean_0,rec_0,crash_0,'+
    'tmp_alone_0,tmp_pair_0,raw_0,side_0,side_part_0,raw_only_0,two_forms_0,max_raw_0,max_side_0,max_crash_0,'+
    'max_tmp_0,other_0');
  const state=blankState('csweep');
  state.left={n:1,todayOk:2,clean:3,rec:4,crash:5,tmpAlone:6,tmpPair:7,raw:8,side:9,sidePart:10,rawOnly:11,
    twoForms:12,maxRaw:13,maxSide:14,maxCrash:15,maxTmp:16,other:17};
  assert.equal(lineOf('csweep',state,'LS_LEFT'),'LS_LEFT=n_1,today_ok_2,clean_3,rec_4,crash_5,tmp_alone_6,'+
    'tmp_pair_7,raw_8,side_9,side_part_10,raw_only_11,two_forms_12,max_raw_13,max_side_14,max_crash_15,'+
    'max_tmp_16,other_17');
  // The longest values of a run still fit into the two limits.
  const big=Object.fromEntries(Object.keys(state.left).map(name=>[name,9999]));
  assert.match(lineOf('csweep',{...state,left:big},'LS_LEFT'),/,other_9999$/);
  const cell={seen:9999,n:9999,spawned:9999,over:9999,early:9999,leak:9999,dsleft:9999,ok:9999,com:9999,rel:9999,
    offsets:[99999],stopMs:[99999]};
  assert.match(lineOf('csweep',{...state,cells:Array(16).fill(cell)},'LS_C16'),
    /,dsleft_9999,ok_9999,com_9999,rel_9999,.*,stop_max_99999$/);
  assert.doesNotMatch(lineOf('sweep',{...blankState('sweep'),cells:Array(16).fill(cell)},'LS_C16'),/,ok_|,com_/);
});

test('linux soak: only a start with its own file runs the tool',()=>{
  assert.equal(startedAsCommand(fileURLToPath(new URL('../tools/linux-soak/soak.mjs',import.meta.url))),true);
  // Without an isolated process the test runner leaves its pattern here, and on Windows it is no file.
  assert.equal(startedAsCommand(path.join(os.tmpdir(),'*.test.js')),false);
  assert.equal(startedAsCommand(fileURLToPath(import.meta.url)),false);
  assert.equal(startedAsCommand(''),false);
});

test('linux soak: every form that a stop of set csweep left is counted',()=>{
  const state=blankState('csweep');
  const stops=[
    {},
    {newRecords:2},
    {newRecords:3},
    {rawNew:1,sideNew:1,sidePart:1},
    {rawNew:2,newRecords:1},
    {sideNew:3},
    {tmpAlone:2,leakItems:['store_TMP']},
    {tmpPair:1,newRecords:1,leakItems:['store_TMP']},
    {crashNew:1,crashOld:1,leakItems:['store_CRASHNAME']},
    {leakItems:['lock']},
  ];
  for(const stopped of stops)tally(state,cancelAt(150,stopped));
  // Neither a job that was over nor one before the start of its unit is a stop.
  tally(state,cancelAt(150,{over:true,rawNew:5}));
  tally(state,cancelAt(150,{spawned:false,rawNew:5}));
  assert.equal(lineOf('csweep',state,'LS_LEFT'),'LS_LEFT=n_10,today_ok_2,clean_1,rec_4,crash_1,tmp_alone_1,'+
    'tmp_pair_1,raw_2,side_2,side_part_1,raw_only_1,two_forms_2,max_raw_2,max_side_3,max_crash_2,max_tmp_2,other_1');
  assert.match(lineOf('csweep',state,'LS_C02'),/^LS_C02=at_150,n_12,.*,dsleft_4,ok_2,com_3,rel_12,/);
  assert.equal(leftForms({leakItems:['dsearly']}).other,true);
  assert.equal(leftForms({leakItems:['store_CRASHNAME','store_TMP']}).other,false);
});

test('linux soak: what a cancel of set csweep counts',()=>{
  const state=blankState('csweep');
  const proven=(proof,lockBreak)=>({proof,stop:{stopMs:90,lockBreak}});
  tally(state,cancelAt(190,{terminal:proven('MEASURED_FINAL_SETTLED','NOT_NEEDED'),runMs:400}));
  tally(state,cancelAt(190,{terminal:proven('UNKNOWN_FINAL_CHARGED','ADOPTED'),newRecords:1,runMs:500,
    ...crashed()}));
  tally(state,cancelAt(190,{terminal:proven('UNKNOWN_FINAL_CHARGED','ADOPTED'),newRecords:3,runMs:700,
    ...crashed({crashOld:0,crashNew:2})}));
  // Over before the cancel: no cancel was sent, so there is no offset. Over at the call: the offset is there.
  tally(state,cancelAt(190,{over:true,offsetMs:null,jobStatus:'SUCCEEDED',runMs:9999,
    terminal:proven('MEASURED_FINAL_SETTLED','ADOPTED')}));
  tally(state,cancelAt(190,{over:true,offsetMs:220,answer:'SUCCEEDED',jobStatus:'SUCCEEDED',newRecords:2,
    ...crashed()}));
  // A cancel before the start of the unit is no stop of a calculation.
  tally(state,cancelAt(190,{spawned:false,terminal:null,runMs:null}));
  assert.equal(lineOf('csweep',state,'LS_CRASH'),'LS_CRASH=stops_3,new_2,old_2,adopted_2,ds0_1,ds1_1,ds2_1,'+
    'crash_with_ds_2of2,settled_1,charged_2,run_p50_500');
  assert.equal(state.crash.records,3);
  const cell=state.cells[3];
  assert.deepEqual([cell.n,cell.spawned,cell.over,cell.live,cell.early,cell.leak],[6,5,2,3,0,3]);
  assert.equal(cell.offsets.length,5);
  assert.deepEqual(state.offsets.cancel,[40,40,40,220,40]);
  assert.deepEqual([state.counts.cancel,state.counts.dev,state.rate.cancel.n,state.rate.cancel.leaks],[6,0,5,0]);
  assert.match(lineOf('csweep',state,'LS_LEAK'),/,store_3,/);
  assert.match(lineOf('csweep',state,'LS_CASES'),/,STORE_OTHER_3,/);
  assert.equal(conclude('csweep',state,{done:true}),false);
  assert.equal(lineOf('csweep',state,'LS_VERDICT'),
    'LS_VERDICT=csweep_SMALL_N_n_5,cells_0of16,over_2,early_0,crash_3,asday_2of6');
});

test('linux soak: a crash name alone does not stop set csweep and other leaks do',()=>{
  const only={leakItems:['store_CRASHNAME'],deviation:null,broken:null};
  const mixed={...only,leakItems:['lock','store_CRASHNAME']};
  for(const items of [only.leakItems,['store_TMP'],['store_CRASHNAME','store_TMP']])
    assert.equal(findingOnly(items),true,items.join());
  for(const items of [[],mixed.leakItems,...['readrec','readfile','lock','unit','openlaunch','openop','openjob',
    'dsearly','store_UNKNOWN','store_ORPHAN_FOLDER','store_PENDING_OTHER'].map(item=>[item]),
    ['store_CRASHNAME','dsearly']])assert.equal(findingOnly(items),false,items.join());
  // A finding asks for no new world; a real leak, a deviation or a broken cycle does.
  assert.equal(needsNewWorld('csweep',[only]),false);
  assert.equal(needsNewWorld('sweep',[only]),true);
  for(const record of [mixed,{...only,deviation:'end'},{...only,broken:'collect'}])
    assert.equal(needsNewWorld('csweep',[record]),true,JSON.stringify(record));
  assert.deepEqual([isFinding('csweep',only),isFinding('csweep',mixed),isFinding('sweep',only)],[true,false,false]);
  assert.deepEqual([countsToStop('csweep',only),countsToStop('csweep',mixed),countsToStop('sweep',only),
    countsToStop('plain',only),countsToStop('csweep',{leakItems:[]})],[false,true,true,true,false]);
  assert.equal(reportable('csweep',only),false);
  assert.equal(reportable('csweep',{...only,deviation:'proof'}),true);
  assert.equal(reportable('csweep',{...only,broken:'collect'}),true);
  assert.equal(reportable('csweep',mixed),true);
  assert.equal(reportable('sweep',only),true);
  assert.equal(reportable('csweep',{leakItems:[],deviation:null,broken:null}),false);

  // A later leak of another kind takes the place of a finding in LS_FIRST; the first real one stays.
  const state=blankState('csweep');
  state.stage.cycle=1;tally(state,cancelAt(100,crashed()));
  assert.match(lineOf('csweep',state,'LS_FIRST'),/^LS_FIRST=cycle_1,kind_cancel,case_STORE_OTHER_CRASHNAME,/);
  state.stage.cycle=2;tally(state,cancelAt(100,{leakItems:['lock','store_CRASHNAME'],label:'LOCK'}));
  state.stage.cycle=3;tally(state,cancelAt(100,crashed()));
  state.stage.cycle=4;tally(state,cancelAt(100,{leakItems:['readrec'],label:'F1'}));
  assert.match(lineOf('csweep',state,'LS_FIRST'),/^LS_FIRST=cycle_2,kind_cancel,case_LOCK,/);
  assert.equal(state.rate.cancel.leaks,2);
  assert.equal(conclude('csweep',state,{done:true}),false);
  assert.equal(state.sweep.verdict,'LEAK');
  // The same record in set sweep is a leak.
  const term=blankState('sweep');
  tally(term,cycleAt(100,crashed()));
  assert.equal(term.rate.term.leaks,1);
});

test('linux soak: every word of the csweep verdict has its row',()=>{
  const cells=(change={})=>CSWEEP_OFFSETS.map((_,index)=>({n:10,live:index<10?10:0,...change[index]}));
  const base={leaks:0,deviations:0,broken:0,cells:cells()};
  const rows=[['MEASURED',{}],['LEAK',{leaks:1,deviations:1}],['DEVIATION',{deviations:1,broken:1}],
    ['BROKEN',{broken:1,done:false}],['NOT_DONE',{done:false}],['SMALL_N',{cells:cells({15:{n:9}})}],
    ['SMALL_N',{cells:cells({9:{live:9}})}]];
  for(const [wanted,change] of rows){
    assert.equal(csweepVerdict({...base,...change}),wanted,JSON.stringify(change));
    assert.ok(WORDS.verdict.includes(wanted));
  }

  // Ten cancels at every moment; the last six moments lie after the end of the job. Crash names do not keep it red.
  const run=()=>{
    const state=blankState('csweep');
    CSWEEP_OFFSETS.forEach((delayMs,index)=>{
      for(let count=0;count<10;count++)tally(state,cancelAt(delayMs,index>=10?{over:true,offsetMs:null,
        jobStatus:'SUCCEEDED'}:count===0?crashed():{}));
    });
    return state;
  };
  const state=run();
  assert.equal(conclude('csweep',state,{done:true}),true);
  assert.equal(lineOf('csweep',state,'LS_VERDICT'),
    'LS_VERDICT=csweep_MEASURED_n_160,cells_10of16,over_60,early_0,crash_10,asday_90of160');
  const failed=run();
  assert.equal(conclude('csweep',failed,{done:false,failedPart:'storage'}),false);
  assert.equal(failed.sweep.verdict,'BROKEN');
  const wrong=run();
  tally(wrong,cancelAt(100,{deviation:'end'}));
  assert.equal(conclude('csweep',wrong,{done:true}),false);
  assert.equal(wrong.sweep.verdict,'DEVIATION');
});

test('linux soak: a job that was over is not judged by its cancel',()=>{
  const after={status:'CANCELLED',diagnostic:null,hasResult:false,attempts:1};
  const good={over:false,answer:'STOPPING',ended:true,after};
  assert.equal(cancelProblem(good),null);
  assert.equal(cancelProblem({...good,answer:'SUCCEEDED'}),'answer');
  assert.equal(cancelProblem({...good,answer:'CANCELLED'}),'answer');
  assert.equal(cancelProblem({...good,ended:false}),'end');
  for(const change of [{status:'SUCCEEDED'},{diagnostic:'RESEARCH_INTERRUPTED'},{hasResult:true}])
    assert.equal(cancelProblem({...good,after:{...after,...change}}),'end',JSON.stringify(change));
  assert.equal(cancelProblem({over:true,answer:null,ended:true,after:{...after,status:'SUCCEEDED'}}),null);
  assert.equal(cancelProblem({over:true,answer:'SUCCEEDED',ended:true,after}),null);

  // As cycle.mjs joins the two rules: the answer, then the final row.
  const judge=(answer,status,extra={})=>{
    const row={...after,status,...extra},over=overAfterCancel({answer,after:row});
    return [over,cancelProblem({over,answer,ended:true,after:row})];
  };
  assert.deepEqual(judge('STOPPING','SUCCEEDED'),[false,'end']);
  assert.deepEqual(judge('STOPPING','CANCELLED'),[false,null]);
  assert.deepEqual(judge('SUCCEEDED','SUCCEEDED'),[true,null]);
  assert.deepEqual(judge('CANCELLED','CANCELLED'),[true,null]);
  assert.deepEqual(judge('CANCELLED','SUCCEEDED'),[false,'answer']);
  assert.deepEqual(judge('SUCCEEDED','SUCCEEDED',{attempts:2}),[false,'answer']);
  assert.deepEqual(judge('CANCELLED','CANCELLED',{diagnostic:'DEADLINE_EXCEEDED'}),[false,'answer']);
  assert.equal(overAfterCancel({answer:null,after:{...after,status:null}}),false);
});

test('linux soak: what a job added to the store, from a real folder',async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'linux-soak-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const ledger=path.join(root,'.storage-reservations'),set=letter=>letter.repeat(64);
  const folder=async(name,file)=>{
    await fs.mkdir(path.join(root,name));
    if(file)await fs.writeFile(path.join(root,name,file),'{}');
  };
  await fs.mkdir(ledger);
  await folder(set('a'),'manifest.json');
  const before=await storeState(root);
  await folder(set('b'),'manifest.json');
  await folder('atr14-v2-'+set('c'),'manifest.json');
  await folder('atr14-v2-'+set('d'),'chunk-00000.jsonl');
  const other=UUID.slice(0,-1)+'0';
  for(const name of [UUID+'.json.tmp',other+'.json',other+'.json.tmp'])
    await fs.writeFile(path.join(ledger,name),JSON.stringify({pendingName:'.pending-'+UUID}));
  const after=await storeState(root);
  assert.deepEqual(after.sidePart,['atr14-v2-'+set('d')]);
  assert.deepEqual([after.tmpAlone,after.tmpPair],[[UUID+'.json.tmp'],[other+'.json.tmp']]);
  assert.deepEqual(leftSince(before,after),{rawNew:1,sideNew:2,sidePart:1,tmpAlone:1,tmpPair:1});
  assert.deepEqual(leftSince(after,after),{rawNew:0,sideNew:0,sidePart:0,tmpAlone:0,tmpPair:0});
});

test('linux soak: which new entries of the store may go',()=>{
  const hex='a'.repeat(64);
  for(const name of ['.pending-'+UUID,'.storage-lock.new-'+UUID,'.storage-lock.old-'+UUID,hex,'atr14-v2-'+hex])
    assert.equal(removable(name,'dir'),true,name);
  for(const name of ['.pending-'+UUID,'.pending-atr14-'+UUID+'.json'])assert.equal(removable(name,'file'),true,name);
  for(const name of [UUID+'.json',UUID+'.json.tmp'])assert.equal(removable(name,'file',true),true,name);
  for(const name of ['.storage-lock','.database-owner.json','.storage-reservations','stray.txt','..','.',
    'atr14-'+hex+'.json','.pending-other',hex+'x'])
    for(const type of ['dir','file'])assert.equal(removable(name,type),false,name);
  for(const name of [hex,'note.json',UUID+'.txt'])assert.equal(removable(name,'file',true),false,name);
  assert.equal(removable(UUID+'.json','dir',true),false);
  assert.equal(removable(hex,'other'),false);
  assert.equal(removable('.pending-'+UUID,'other'),false);
});

test('linux soak: the clean store removes new known entries only, inside its own root',async t=>{
  const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'linux-soak-')));
  t.after(()=>fs.rm(base,{recursive:true,force:true}));
  const root=path.join(base,'store'),outside=path.join(base,'outside');
  const ledger=path.join(root,'.storage-reservations'),set=letter=>letter.repeat(64);
  const file=(...parts)=>fs.writeFile(path.join(...parts),'x');
  const names=async folder=>(await fs.readdir(folder)).sort();
  // A junction needs no right on Windows; on Linux the word is not used.
  const link=(target,name)=>fs.symlink(target,name,'junction');
  await fs.mkdir(ledger,{recursive:true});
  await fs.mkdir(outside);
  await file(outside,'keep.txt');
  await fs.mkdir(path.join(root,set('a')));
  await file(root,set('a'),'manifest.json');
  await file(root,'.database-owner.json');
  const oldRecord=UUID.replace(/^./,'0')+'.json';
  await file(ledger,oldRecord);
  const kept=await rememberStore(root);
  const first=await names(root);

  for(const name of ['.pending-'+UUID,'.storage-lock.new-'+UUID,'.storage-lock.old-'+UUID,set('b'),
    'atr14-v2-'+set('c')]){
    await fs.mkdir(path.join(root,name));
    await file(root,name,'chunk-00000.jsonl');
  }
  // A link inside a folder that goes: the folder goes, its target stays.
  await link(outside,path.join(root,set('b'),'link'));
  await file(root,'.pending-atr14-'+UUID+'.json');
  await file(ledger,UUID+'.json');
  await file(ledger,UUID+'.json.tmp');
  assert.deepEqual(await cleanStore(kept),[]);
  assert.deepEqual(await names(root),first);
  assert.deepEqual(await names(ledger),[oldRecord]);
  assert.deepEqual(await names(path.join(root,set('a'))),['manifest.json']);
  assert.deepEqual(await names(outside),['keep.txt']);

  // The lock and a name of another form stay, and so does a link that carries a known name.
  await fs.mkdir(path.join(root,'.storage-lock'));
  await file(root,'stray.txt');
  await file(ledger,'note.json');
  await link(outside,path.join(root,set('d')));
  const left=(await cleanStore(kept)).sort();
  assert.deepEqual(left,['.storage-lock',set('d'),'note.json','stray.txt'].sort());
  assert.deepEqual(await names(root),[...first,'.storage-lock',set('d'),'stray.txt'].sort());
  assert.deepEqual(await names(outside),['keep.txt']);

  // A reservation folder or a root that became a link is refused, and nothing behind it goes.
  const other=path.join(base,'other');
  await fs.mkdir(path.join(other,set('e')),{recursive:true});
  await file(other,UUID+'.json');
  await fs.rm(ledger,{recursive:true});
  await link(other,ledger);
  await assert.rejects(cleanStore(kept),{code:'STORE_LINKED'});
  await fs.unlink(ledger);
  await fs.rm(root,{recursive:true});
  await link(other,root);
  await assert.rejects(cleanStore(kept),{code:'STORE_LINKED'});
  await assert.rejects(rememberStore(root),{code:'STORE_LINKED'});
  await fs.unlink(root);
  assert.deepEqual(await names(other),[UUID+'.json',set('e')].sort());
});

test('linux soak: crash names are counted by their kind and the run time is read from the line',()=>{
  const store=summary(['new','new','old'].map((kind,index)=>
    ({name:`.storage-lock.${kind}-${UUID.slice(0,-1)}${index}`,type:'dir'})));
  assert.deepEqual([store.crashNew,store.crashOld,store.classes],[2,1,['CRASHNAME']]);
  assert.deepEqual([summary().crashNew,summary().crashOld],[0,0]);
  const line=JSON.stringify({jobId:UUID,proof:'MEASURED_FINAL_SETTLED',elapsedMs:612,stop:{lockBreak:'ADOPTED'}});
  const {record}=parseTerminal(line,UUID);
  assert.deepEqual([record.runMs,record.stop.lockBreak],[612,'ADOPTED']);
  const bad=JSON.stringify({jobId:UUID,proof:'MEASURED_FINAL_SETTLED',elapsedMs:'612'});
  assert.equal(parseTerminal(bad,UUID).record.runMs,undefined);
});

test('linux soak: the jobs of the workflow and the warning of set csweep',()=>{
  const text=read('.github/workflows/linux-soak.yml');
  assert.deepEqual([...text.matchAll(/- \{set: (\w+), shard: (\d+), /g)].map(row=>row[1]+' '+row[2]),
    ['smoke 1','control 1','plain 1','sweep 1','csweep 1','csweep 2','csweep 3']);
  assert.equal(text.match(/\{set: csweep, shard: \d, minutes: 40, runlimit: 52, limit: 70\}/g).length,3);
  const warnings=text.split('\n').filter(line=>line.includes('lock folders left behind, see LS_CRASH'));
  assert.equal(warnings.length,1);
  assert.ok(warnings[0].trim().startsWith('if [ "$k" = LS_VERDICT ] && [[ "$line" =~ ,crash_[1-9] ]]; then '+
    'echo "::warning title=LINUX_SOAK ${PUBLISH_SET} ${PUBLISH_SHARD}::'));
  const step=text.split('\n      - ').find(part=>part.includes('::lock folders left behind'));
  assert.ok(step.includes("matrix.set == 'csweep'")&&step.includes("PUBLISH_TO: '30'"));
});

test('linux soak: the shard argument',()=>{
  const args=(set,...extra)=>parseArgs([set,'--release','r','--dir','d','--sysctl-before','s',...extra]);
  assert.equal(args('csweep').shard,1);
  assert.equal(args('csweep','--shard','3').shard,3);
  assert.equal(args('sweep').shard,1);
  assert.equal(args('sweep','--shard','2').shard,2);
  assert.equal(args('sweep','--shard','99').shard,99);
  assert.equal(args('plain','--shard','2').shard,2);
  for(const value of ['0','100','1.5','-1','01','two',''])
    assert.throws(()=>args('sweep','--shard',value),{code:'USAGE'},value);
});
