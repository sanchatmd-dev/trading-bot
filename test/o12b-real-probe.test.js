// O12B real-port probe (Root ruling SB680 ruling 8, SB687 ruling 8, design o12b-lane-design-r2 section 8.2).
//
// Purpose: record on a real Linux runner (ubuntu-24.04, systemd 255) the kernel and systemd facts the O12B lane relies on, by running the lane's real file and /proc ports on throwaway fixtures:
//   file rows   O_EXCL with O_NOFOLLOW; rename inside a 0700 folder; rmdir ENOTEMPTY; directory fsync;
//   /proc rows  the pid list and cmdline (including one longer than 4096 bytes); the pid namespace link text;
//   manager     M21 `systemctl --user list-units --all --no-legend --plain --no-pager 'robot-quant-*'` (empty output) and
//               M22 `systemctl --user show` of PrivatePIDs, ProtectProc, ProcSubset and PrivateUsers for a plain user unit.
// The probe result becomes a host-values record with a CI mark. It makes throwaway files, folders and one throwaway static user unit only. No product import, no tool import, no staging data, no secret, no network and no npm ci.
// It uses node:test, node:child_process and node:fs, plus node:os, node:path and node:crypto as core helpers.
//
// The port code between the two vendor markers below is a verbatim copy of the functions of r3-o12b-real.mjs (O12B_ERR to o12bCmdlineOf, without pgHold) of the O12B build
// (tool folder of s6-staging-repin3-build-o12b-2026-12-04). The build test o12b-real.test.mjs compares the block with the module text, so the two cannot drift apart unseen.
//
// Skip rule: the test is skipped only when O12B_REAL_PROBE is not '1', so the ordinary `npm test` run (and Windows) skips it cleanly. With O12B_REAL_PROBE=1 it never skips: a non-Linux platform,
// an unreachable user manager or any setup error fails it. The probe workflow (.github/workflows/o12b-real-probe.yml) runs only on a change of the two probe files.
//
// Summary file: $RUNNER_TEMP/o12b-real-probe.txt holds exactly the 10 newline-terminated lines of NOTICE_KEYS in that order, each KEY=value with a value from the closed token alphabet [A-Za-z0-9_.,:/<>-]
// and its own length cap. The workflow publish steps re-check every line. Only closed labels, counts and the probe's own fixed key names leave the probe: no path, unit name, user name, value or machine detail.
//   O12B_MAJORS  m<manager major>,c<client major>
//   O12B_STATUS  PH:<phases read>/3,CHK:<failed expectation checks>,CLEAN:<failed cleanup steps>
//   O12B_DIAG    <stage>:<observed> tokens (closed lists DIAG_STAGES and DIAG_OBSERVED), none when clean
//   O12B_EXCL    W write code, M mode, C content, E1 second write, E1K content kept, DL dangling link write, DLT target made, LV live link write, LVT target kept, NF raw O_NOFOLLOW open, NE missing folder write
//   O12B_REN     D folder mode, RN rename code, RNC content after, RNS source after, RM missing source, RD0 empty rmdir, RD1 with an entry, RD1K entry kept, RD2 with a folder, RDL on a link, RDLK link kept, RDF on a file
//   O12B_FSYNC   FD folder fsync, FDM missing, FDF a file, FDX file with the O_DIRECTORY flag raw
//   O12B_PROC    PL list code, PLN pid count band, PLS sorted, PLSELF own pid listed, PLCAP code with a max of 1, CM own cmdline code, CMNUL ends with NUL, CMCAP1 code with a max of 1,
//                LC code at 4096 for a 5000 byte argument, LO code at 16384, LL length class, GN code of an exited child
//   O12B_NS      SELF text form, CH child ns equal, UN user-unit ns equal, NP code of a missing pid, BAD code of a bad path
//   O12B_M21     X<exit code>.<empty or l<lines>.c<columns>.u<1 when the first column is the unit name> before the unit starts (PRE), while it runs (LIVE) and after it stops (POST)
//   O12B_M22     per key (PP PrivatePIDs, PR ProtectProc, PS ProcSubset, PU PrivateUsers): <A absent, E empty, V value>.<value class>; X exit code; N line count; ORD printed key order
// Counts 0..9 print as the digit and 10 or more as N. NOTRUN marks a row the probe never reached.
//
// Failure rule: the probe records the manager forms (NS unit, M21, M22) and never fails on a form it did not expect to see (that is what it is for). It fails on a command that fails, a setup error, a file, /proc or
// folder row that gives another form than the expected one (O12B_STATUS CHK), a leftover after cleanup, or an unwritable summary.
import test from 'node:test';
import {spawn} from 'node:child_process';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const ENABLED=process.env.O12B_REAL_PROBE==='1';

// ---------------------------------------------------------------------------------------------------------------
// o12b-vendor-begin
const O12B_ERR = ['ENOENT', 'ENOTDIR', 'EEXIST', 'ENOTEMPTY', 'EACCES', 'EPERM', 'ELOOP', 'EROFS', 'ENOSPC', 'EBUSY', 'EISDIR', 'ESRCH'];
const o12bCode = e => (O12B_ERR.includes(e?.code) ? e.code : 'OTHER');
const o12bAbs = p => typeof p === 'string' && p.length > 0 && p.length <= 4096 && !p.includes('\0') && (p[0] === '/' || (process.platform === 'win32' && /^[A-Za-z]:[\\/]/.test(p)));
const o12bName = n => typeof n === 'string' && n.length > 0 && n.length <= 255 && !/[/\\\0]/.test(n) && n !== '.' && n !== '..';
const o12bInt = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi;
const o12bK = fsSync.constants;

function o12bWriteExcl(p, text) {
  if (!o12bAbs(p) || typeof text !== 'string') return { code: 'OTHER', created: false };
  let fd = null, created = false, code = 'OK';
  try {
    fd = fsSync.openSync(p, o12bK.O_WRONLY | o12bK.O_CREAT | o12bK.O_EXCL | (o12bK.O_NOFOLLOW ?? 0), 0o600);
    created = true;
    const b = Buffer.from(text, 'utf8');
    let n = 0;
    while (n < b.length) { const k = fsSync.writeSync(fd, b, n, b.length - n); if (!(k > 0)) throw new Error('SHORT'); n += k; }
    fsSync.fsyncSync(fd);
  } catch (e) { code = o12bCode(e); } finally {
    if (fd !== null) { try { fsSync.closeSync(fd); } catch { if (code === 'OK') code = 'OTHER'; } }
  }
  return { code, created };
}

function o12bRenameIn(dir, from, to) {
  if (!o12bAbs(dir) || !o12bName(from) || !o12bName(to)) return { code: 'OTHER' };
  const d = dir.replace(/\/+$/, '');
  try { fsSync.renameSync(d + '/' + from, d + '/' + to); return { code: 'OK' }; } catch (e) { return { code: o12bCode(e) }; }
}

function o12bRmdirOne(p) {
  if (!o12bAbs(p)) return { code: 'OTHER' };
  try { fsSync.rmdirSync(p); return { code: 'OK' }; } catch (e) { return { code: o12bCode(e) }; }
}

function o12bFsyncDir(p) {
  if (!o12bAbs(p)) return { code: 'OTHER' };
  let fd = null, code = 'OK';
  try { fd = fsSync.openSync(p, o12bK.O_RDONLY | (o12bK.O_DIRECTORY ?? 0)); fsSync.fsyncSync(fd); } catch (e) { code = o12bCode(e); } finally {
    if (fd !== null) { try { fsSync.closeSync(fd); } catch { if (code === 'OK') code = 'OTHER'; } }
  }
  return { code };
}

function o12bReadlinkNs(p) {
  if (typeof p !== 'string' || !/^\/proc\/(?:self|[0-9]{1,10})\/ns\/pid$/.test(p)) return { code: 'OTHER', text: null };
  try {
    const text = fsSync.readlinkSync(p);
    return typeof text === 'string' && Buffer.byteLength(text) <= 128 ? { code: 'OK', text } : { code: 'OTHER', text: null };
  } catch (e) { return { code: o12bCode(e), text: null }; }
}

function o12bProcList(max) {
  if (!o12bInt(max, 1, 1048576)) return { code: 'OTHER', pids: [] };
  try {
    const pids = fsSync.readdirSync('/proc').filter(n => /^[0-9]{1,10}$/.test(n)).map(Number).sort((a, b) => a - b);
    return pids.length > max ? { code: 'CAP', pids: [] } : { code: 'OK', pids };
  } catch (e) { return { code: o12bCode(e), pids: [] }; }
}

function o12bCmdlineOf(pid, max) {
  if (!o12bInt(pid, 1, 4294967295) || !o12bInt(max, 1, 1048576)) return { code: 'OTHER', bytes: null };
  let fd = null, code = 'OK', bytes = null;
  try {
    fd = fsSync.openSync('/proc/' + pid + '/cmdline', o12bK.O_RDONLY);
    const buf = Buffer.alloc(max);
    let n = 0;
    while (n < max) { const k = fsSync.readSync(fd, buf, n, max - n, null); if (k === 0) break; n += k; }
    if (n >= max) code = 'CAP'; else bytes = Buffer.from(buf.subarray(0, n));
  } catch (e) { code = e?.code === 'ENOENT' || e?.code === 'ESRCH' ? 'GONE' : o12bCode(e); } finally {
    if (fd !== null) { try { fsSync.closeSync(fd); } catch { if (code === 'OK') { code = 'OTHER'; bytes = null; } } }
  }
  return { code, bytes };
}
// o12b-vendor-end

// ---------------------------------------------------------------------------------------------------------------
// Notice lines: key and length cap. The workflow publish steps carry the same list; keep the two equal.
const NOTICE_KEYS=Object.freeze([
  ['O12B_MAJORS',16],['O12B_STATUS',60],['O12B_DIAG',200],['O12B_EXCL',200],['O12B_REN',200],
  ['O12B_FSYNC',100],['O12B_PROC',200],['O12B_NS',120],['O12B_M21',200],['O12B_M22',240],
]);
const TOKEN=/^[A-Za-z0-9_.,:/<>-]+$/;
const DIAG_STAGES=Object.freeze(['SETUP','FILES','PROC','NS','UNIT','M21','M22','CLEAN','SUMMARY','UNKNOWN_STAGE']);
const DIAG_OBSERVED=Object.freeze(['CMD_FAIL','CHECK','ERROR','LEFTOVER','SPAWN_ERR','TIMEOUT','UNKNOWN_OBS']);

class ProbeFail extends Error{
  constructor(message,obs){super(message);this.obs=obs;}
}
const ok=(condition,message,obs)=>{if(!condition)throw new ProbeFail(message,obs);};
let STAGE='SETUP';
const at=stage=>{STAGE=stage;};
const classify=failure=>{
  if(failure&&DIAG_OBSERVED.includes(failure.obs))return failure.obs;
  if(failure instanceof ProbeFail)return / failed code=/.test(failure.message)?'CMD_FAIL':'CHECK';
  return 'ERROR';
};
const sanitize=value=>String(value).replace(/[^A-Za-z0-9_.,:/<>-]/g,'_');

// ---------------------------------------------------------------------------------------------------------------
// Process helpers (same shape as test/systemd-masked-forms-probe.test.js).
let CHILD_ENV=null;
function exec(file,args=[],options={}){
  const {timeoutMs=30000,env=CHILD_ENV||process.env}=options;
  return new Promise(resolve=>{
    const out=[],err=[];
    let done=false,timedOut=false,spawnError=null,child;
    try{
      child=spawn(file,args,{env,stdio:['ignore','pipe','pipe']});
    }catch(failure){
      resolve({code:null,signal:null,timedOut:false,spawnError:failure.code||'SPAWN',stdout:'',stderr:''});
      return;
    }
    const timer=setTimeout(()=>{timedOut=true;try{child.kill('SIGKILL');}catch{/* already gone */}},timeoutMs);
    const finish=(code,signal)=>{
      if(done)return;
      done=true;
      clearTimeout(timer);
      resolve({code,signal,timedOut,spawnError,stdout:Buffer.concat(out).toString('utf8'),stderr:Buffer.concat(err).toString('utf8')});
    };
    child.stdout.on('data',data=>out.push(data));
    child.stderr.on('data',data=>err.push(data));
    child.on('error',failure=>{spawnError=failure.code||'ERR';finish(null,null);});
    child.on('close',(code,signal)=>finish(code,signal));
  });
}
const sc=(args,options)=>exec('systemctl',['--user',...args],options);
async function scOk(args,label){
  const result=await sc(args);
  if(result.code!==0)throw new ProbeFail(`${label||args[0]} failed code=${result.code} ${result.spawnError||''}${result.timedOut?' timeout':''}`,result.timedOut?'TIMEOUT':result.spawnError?'SPAWN_ERR':'CMD_FAIL');
  return result;
}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const hex=bytes=>crypto.randomBytes(bytes).toString('hex');
const countCode=n=>(n<=9?String(n):'N');
const lstatOrNull=target=>{
  try{return fsSync.lstatSync(target);}catch(failure){if(failure.code==='ENOENT')return null;throw failure;}
};
const readOrNull=file=>{try{return fsSync.readFileSync(file,'utf8');}catch{return null;}};

// ---------------------------------------------------------------------------------------------------------------
// Probe state.
let S=null;
function newState(){
  const uid=process.getuid();
  const xdg=process.env.XDG_RUNTIME_DIR||`/run/user/${uid}`;
  const home=(process.env.HOME||os.homedir()).replace(/\/+$/,'');
  const suffix=hex(8);
  return {
    suffix,uid,xdg,home,
    fixture:fsSync.mkdtempSync(path.join(process.env.RUNNER_TEMP||os.tmpdir(),'o12b-real-probe-')),
    unitDir:`${home}/.config/systemd/user`,
    unit:`robot-quant-o12bprobe-${suffix}.service`,
    madeFiles:[],madeDirs:[],children:[],
    mgrMajor:0,clientMajor:0,
    lines:{},phases:0,checks:[],fatalDiag:null,cleanupFailed:0,cleanupDiag:[],
  };
}
const check=(stage,obs,condition)=>{if(!condition)S.checks.push([stage,obs]);};
const expectForm=(stage,form,expected)=>{check(stage,'CHECK',form===expected);return form;};
const join=tokens=>tokens.join(',');
const codeOf=r=>r.code;

// ---------------------------------------------------------------------------------------------------------------
// File rows: the lane's writeExclSync, renameIn, rmdirOne and fsyncDir on a 0700 fixture folder.
function fileRows(){
  const root=S.fixture.replace(/\\/g,'/');
  const dir=`${root}/lock`;
  fsSync.mkdirSync(dir,{mode:0o700});
  fsSync.chmodSync(dir,0o700);
  const ports={writeExclSync:o12bWriteExcl,renameIn:o12bRenameIn,rmdirOne:o12bRmdirOne,fsyncDir:o12bFsyncDir};
  const mode=file=>(fsSync.statSync(file).mode&0o777).toString(8).padStart(3,'0');
  // O_EXCL with O_NOFOLLOW
  const body='{"pid":1,"createdAt":2,"token":"U"}';
  const w=ports.writeExclSync(`${dir}/owner.json.adopt-x`,body);
  const content=readOrNull(`${dir}/owner.json.adopt-x`);
  const w2=ports.writeExclSync(`${dir}/owner.json.adopt-x`,'other');
  const kept=readOrNull(`${dir}/owner.json.adopt-x`)===body;
  fsSync.symlinkSync(`${dir}/target-none`,`${dir}/dangling`);
  const dl=ports.writeExclSync(`${dir}/dangling`,'x');
  const dlt=lstatOrNull(`${dir}/target-none`)===null?'none':'made';
  fsSync.writeFileSync(`${dir}/target-real`,'old');
  fsSync.symlinkSync(`${dir}/target-real`,`${dir}/live`);
  const lv=ports.writeExclSync(`${dir}/live`,'new');
  const lvt=readOrNull(`${dir}/target-real`)==='old'?'kept':'changed';
  let nf='NONE';
  try{const fd=fsSync.openSync(`${dir}/live`,fsSync.constants.O_RDONLY|fsSync.constants.O_NOFOLLOW);fsSync.closeSync(fd);nf='OPENED';}catch(failure){nf=failure.code||'ERR';}
  const ne=ports.writeExclSync(`${dir}/missing/a`,'x');
  const excl=[
    `W:${expectForm('FILES',w.code,'OK')}`,`M:${expectForm('FILES',mode(`${dir}/owner.json.adopt-x`),'600')}`,`C:${expectForm('FILES',content===body?'same':'diff','same')}`,
    `E1:${expectForm('FILES',w2.code,'EEXIST')}`,`E1K:${expectForm('FILES',kept?'kept':'changed','kept')}`,
    `DL:${expectForm('FILES',dl.code,'EEXIST')}`,`DLT:${expectForm('FILES',dlt,'none')}`,
    `LV:${expectForm('FILES',lv.code,'EEXIST')}`,`LVT:${expectForm('FILES',lvt,'kept')}`,
    `NF:${expectForm('FILES',nf,'ELOOP')}`,`NE:${expectForm('FILES',ne.code,'ENOENT')}`,
  ];
  S.lines.O12B_EXCL=join(excl);
  // rename inside a 0700 folder, then rmdir forms
  const dmode=mode(dir);
  fsSync.writeFileSync(`${dir}/owner.json`,'T');
  const rn=ports.renameIn(dir,'owner.json.adopt-x','owner.json');
  const rnc=readOrNull(`${dir}/owner.json`)===body?'U':readOrNull(`${dir}/owner.json`)==='T'?'T':'other';
  const rns=lstatOrNull(`${dir}/owner.json.adopt-x`)===null?'gone':'left';
  const rm=ports.renameIn(dir,'owner.json.adopt-x','owner.json');
  const e0=`${root}/empty`;fsSync.mkdirSync(e0);
  const rd0=ports.rmdirOne(e0);
  const e1=`${root}/one`;fsSync.mkdirSync(e1);fsSync.writeFileSync(`${e1}/f`,'x');
  const rd1=ports.rmdirOne(e1);
  const rd1k=lstatOrNull(`${e1}/f`)!==null?'kept':'lost';
  const e2=`${root}/two`;fsSync.mkdirSync(`${e2}/sub`,{recursive:true});
  const rd2=ports.rmdirOne(e2);
  const e3=`${root}/real-dir`;fsSync.mkdirSync(e3);
  fsSync.symlinkSync(e3,`${root}/dirlink`);
  const rdl=ports.rmdirOne(`${root}/dirlink`);
  const rdlk=lstatOrNull(`${root}/dirlink`)!==null&&lstatOrNull(e3)!==null?'kept':'lost';
  fsSync.writeFileSync(`${root}/plain`,'x');
  const rdf=ports.rmdirOne(`${root}/plain`);
  S.lines.O12B_REN=join([
    `D:${expectForm('FILES',dmode,'700')}`,`RN:${expectForm('FILES',rn.code,'OK')}`,`RNC:${expectForm('FILES',rnc,'U')}`,`RNS:${expectForm('FILES',rns,'gone')}`,`RM:${expectForm('FILES',rm.code,'ENOENT')}`,
    `RD0:${expectForm('FILES',rd0.code,'OK')}`,`RD1:${expectForm('FILES',rd1.code,'ENOTEMPTY')}`,`RD1K:${expectForm('FILES',rd1k,'kept')}`,`RD2:${expectForm('FILES',rd2.code,'ENOTEMPTY')}`,
    `RDL:${expectForm('FILES',rdl.code,'ENOTDIR')}`,`RDLK:${expectForm('FILES',rdlk,'kept')}`,`RDF:${expectForm('FILES',rdf.code,'ENOTDIR')}`,
  ]);
  // directory fsync
  let fdx='NONE';
  try{const fd=fsSync.openSync(`${root}/plain`,fsSync.constants.O_RDONLY|fsSync.constants.O_DIRECTORY);fsSync.closeSync(fd);fdx='OPENED';}catch(failure){fdx=failure.code||'ERR';}
  const fd=ports.fsyncDir(dir),fdm=ports.fsyncDir(`${root}/nope`),fdf=ports.fsyncDir(`${root}/plain`);
  S.lines.O12B_FSYNC=join([`FD:${expectForm('FILES',fd.code,'OK')}`,`FDM:${expectForm('FILES',fdm.code,'ENOENT')}`,`FDF:${expectForm('FILES',fdf.code,'ENOTDIR')}`,`FDX:${expectForm('FILES',fdx,'ENOTDIR')}`]);
}

// ---------------------------------------------------------------------------------------------------------------
// /proc rows: list, cmdline (a child with a 5000 byte argument, an exited child) and the pid namespace text.
function spawnLong(){
  const child=spawn(process.execPath,['-e','setTimeout(()=>{},60000)','x'.repeat(5000)],{stdio:'ignore'});
  S.children.push(child);
  return child;
}
const bandOf=n=>(n<10?'N<10':n<100?'N<100':n<1000?'N<1000':'N>999');
async function procRows(){
  const list=o12bProcList(1048576);
  const sorted=list.pids.every((n,i,a)=>i===0||a[i-1]<n);
  const self=list.pids.includes(process.pid);
  const cap1=o12bProcList(1);
  const own=o12bCmdlineOf(process.pid,4096);
  const nul=own.bytes!==null&&own.bytes.length>0&&own.bytes[own.bytes.length-1]===0;
  const own1=o12bCmdlineOf(process.pid,1);
  const long=spawnLong();
  await sleep(500);
  const lc=o12bCmdlineOf(long.pid,4096);
  const lo=o12bCmdlineOf(long.pid,16384);
  const ll=lo.bytes!==null&&lo.bytes.length>5000?'gt5000':'le5000';
  const quick=spawn(process.execPath,['-e','0'],{stdio:'ignore'});
  S.children.push(quick);
  await new Promise(resolve=>{quick.on('close',()=>resolve());quick.on('error',()=>resolve());});
  const gone=o12bCmdlineOf(quick.pid,4096);
  S.lines.O12B_PROC=join([
    `PL:${expectForm('PROC',list.code,'OK')}`,`PLN:${bandOf(list.pids.length)}`,`PLS:${expectForm('PROC',sorted?'sorted':'unsorted','sorted')}`,`PLSELF:${expectForm('PROC',self?'in':'out','in')}`,`PLCAP:${expectForm('PROC',cap1.code,'CAP')}`,
    `CM:${expectForm('PROC',own.code,'OK')}`,`CMNUL:${expectForm('PROC',nul?'yes':'no','yes')}`,`CMCAP1:${expectForm('PROC',own1.code,'CAP')}`,
    `LC:${expectForm('PROC',lc.code,'CAP')}`,`LO:${expectForm('PROC',lo.code,'OK')}`,`LL:${expectForm('PROC',ll,'gt5000')}`,`GN:${expectForm('PROC',gone.code,'GONE')}`,
  ]);
  return {longPid:long.pid};
}
const NS_RE=/^pid:\[[0-9]+\]$/;
const eqText=(a,b)=>(a.code==='OK'&&b.code==='OK'?(a.text===b.text?'EQ':'NE'):'ERR');

// ---------------------------------------------------------------------------------------------------------------
// Manager rows: M21 before, while and after a throwaway static user unit named like the research family, M22 on that unit, and its pid namespace.
async function m21(){
  const result=await sc(['list-units','--all','--no-legend','--plain','--no-pager','robot-quant-*']);
  const lines=result.stdout.split('\n').filter(Boolean);
  const first=lines.length?lines[0].trim().split(/\s+/):[];
  const form=result.stdout===''?'empty':`l${countCode(lines.length)}.c${countCode(first.length)}.u${first[0]===S.unit?'1':'0'}`;
  return `X${result.code===null?'N':result.code}.${form}`;
}
const KEY_CODES=Object.freeze([['PP','PrivatePIDs'],['PR','ProtectProc'],['PS','ProcSubset'],['PU','PrivateUsers']]);
const VALUE_CLASSES=Object.freeze({PrivatePIDs:['no','yes'],ProtectProc:['default','noaccess','invisible','ptraceable'],ProcSubset:['all','pid'],PrivateUsers:['no','yes','self','identity']});
async function m22(){
  const result=await sc(['show','--no-pager','--property=PrivatePIDs,ProtectProc,ProcSubset,PrivateUsers',S.unit]);
  const lines=result.stdout.split('\n').filter(Boolean).map(line=>{const i=line.indexOf('=');return i<0?[line,'']:[line.slice(0,i),line.slice(i+1)];});
  const form=key=>{
    const values=lines.filter(([name])=>name===key).map(([,value])=>value);
    if(values.length===0)return 'A';
    if(values.length>1)return `R${countCode(values.length)}`;
    return values[0]===''?'E':`V.${VALUE_CLASSES[key].includes(values[0])?values[0]:'other'}`;
  };
  const order=lines.map(([name])=>(KEY_CODES.find(([,key])=>key===name)||['??'])[0]).join('-');
  return join([...KEY_CODES.map(([code,key])=>`${code}:${form(key)}`),`X:${result.code===null?'N':result.code}`,`N:${countCode(lines.length)}`,`ORD:${order||'none'}`]);
}
async function managerRows(){
  at('SETUP');
  const clientOut=await exec('systemctl',['--user','--version']);
  const clientMatch=/^systemd (\d+)/m.exec(clientOut.stdout);
  ok(clientOut.code===0&&clientMatch,'systemctl --version unreadable','CMD_FAIL');
  S.clientMajor=Number(clientMatch[1]);
  const version=(await scOk(['show','--no-pager','--property=Version'],'show')).stdout;
  S.mgrMajor=parseInt((version.split('\n').find(line=>line.startsWith('Version='))||'Version=').slice(8),10)||0;
  for(const level of [`${S.home}/.config`,`${S.home}/.config/systemd`,S.unitDir]){
    if(lstatOrNull(level)===null){fsSync.mkdirSync(level);S.madeDirs.push(level);}
  }
  const file=`${S.unitDir}/${S.unit}`;
  fsSync.writeFileSync(file,['[Unit]','Description=o12b probe plain user unit','','[Service]','Type=simple','ExecStart=/bin/sleep 3600',''].join('\n'),{flag:'wx',mode:0o644});
  S.madeFiles.push(file);
  at('M21');
  const pre=await m21();
  at('UNIT');
  await scOk(['daemon-reload'],'daemon-reload');
  await scOk(['start',S.unit],'start');
  at('M21');
  const live=await m21();
  at('M22');
  const form22=await m22();
  at('NS');
  const main=await scOk(['show','--no-pager','--property=MainPID',S.unit],'show');
  const pid=parseInt((main.stdout.split('\n').find(line=>line.startsWith('MainPID='))||'MainPID=0').slice(8),10)||0;
  const mine=o12bReadlinkNs('/proc/self/ns/pid');
  const child=spawnLong();
  await sleep(300);
  const same=o12bReadlinkNs(`/proc/${child.pid}/ns/pid`);
  const unitNs=pid>1?o12bReadlinkNs(`/proc/${pid}/ns/pid`):{code:'OTHER',text:null};
  const np=o12bReadlinkNs('/proc/2147483646/ns/pid');
  const bad=o12bReadlinkNs('/proc/self/ns/net');
  S.lines.O12B_NS=join([
    `SELF:${expectForm('NS',mine.code==='OK'&&NS_RE.test(mine.text)?'MATCH':'NOMATCH','MATCH')}`,`CH:${expectForm('NS',eqText(mine,same),'EQ')}`,`UN:${eqText(mine,unitNs)}`,
    `NP:${expectForm('NS',np.code,'ENOENT')}`,`BAD:${expectForm('NS',bad.code,'OTHER')}`,
  ]);
  at('M21');
  await scOk(['stop',S.unit],'stop');
  let post=await m21();
  for(let i=0;i<20&&!/\.empty$/.test(post);i+=1){await sleep(250);post=await m21();}
  S.lines.O12B_M21=join([`PRE:${pre}`,`LIVE:${live}`,`POST:${post}`]);
  S.lines.O12B_M22=form22;
}

// ---------------------------------------------------------------------------------------------------------------
// Cleanup: removes exactly what the probe made, even after a failure.
async function cleanup(){
  const attempt=async(work,obs='ERROR')=>{try{await work();}catch(failure){S.cleanupFailed+=1;S.cleanupDiag.push(obs);}};
  for(const child of S.children)await attempt(async()=>{try{child.kill('SIGKILL');}catch{/* already gone */}});
  await attempt(async()=>{await sc(['stop',S.unit],{timeoutMs:20000});});
  for(const file of [...S.madeFiles].reverse())await attempt(async()=>{try{fsSync.unlinkSync(file);}catch(failure){if(failure.code!=='ENOENT')throw failure;}});
  for(const folder of [...S.madeDirs].reverse())await attempt(async()=>{try{fsSync.rmdirSync(folder);}catch(failure){if(failure.code!=='ENOENT')throw failure;}});
  await attempt(async()=>{await sc(['daemon-reload']);});
  await attempt(async()=>{fsSync.rmSync(S.fixture,{recursive:true,force:true});});
  for(const entry of [...S.madeFiles,...S.madeDirs,S.fixture])await attempt(async()=>{if(lstatOrNull(entry)!==null)throw new Error('LEFTOVER');},'LEFTOVER');
}

// ---------------------------------------------------------------------------------------------------------------
// Summary.
function diagText(){
  const tokens=[];
  const add=(stage,observed)=>tokens.push(`${DIAG_STAGES.includes(stage)?stage:'UNKNOWN_STAGE'}:${DIAG_OBSERVED.includes(observed)?observed:'UNKNOWN_OBS'}`);
  if(S.fatalDiag)add(S.fatalDiag.stage,S.fatalDiag.obs);
  for(const [stage,obs] of S.checks)add(stage,obs);
  for(const obs of S.cleanupDiag)add('CLEAN',obs);
  const cap=Object.fromEntries(NOTICE_KEYS).O12B_DIAG;
  let text='';
  for(const token of tokens){
    const next=text===''?token:`${text},${token}`;
    if(next.length>cap)break;
    text=next;
  }
  return text;
}
function noticeLine(key,value,cap){
  let text=sanitize(value);
  if(text==='')text='none';
  text=text.slice(0,cap);
  if(!TOKEN.test(text)||text.length>cap)throw new ProbeFail(`bad notice ${key}`,'CHECK');
  return `${key}=${text}\n`;
}
function summaryText(){
  const values={
    O12B_MAJORS:`m${S.mgrMajor},c${S.clientMajor}`,
    O12B_STATUS:`PH:${S.phases}/3,CHK:${S.checks.length},CLEAN:${S.cleanupFailed}`,
    O12B_DIAG:diagText(),
  };
  return NOTICE_KEYS.map(([key,cap])=>noticeLine(key,values[key]??S.lines[key]??'NOTRUN',cap)).join('');
}
function writeSummary(){
  const folder=process.env.RUNNER_TEMP||os.tmpdir();
  fsSync.writeFileSync(path.join(folder,'o12b-real-probe.txt'),summaryText());
}

// ---------------------------------------------------------------------------------------------------------------
test('O12B real-port probe (O12B_REAL_PROBE=1 only)',{skip:ENABLED?false:'O12B_REAL_PROBE is not 1',timeout:300000},async()=>{
  if(process.platform!=='linux')throw new ProbeFail('O12B_REAL_PROBE=1 needs Linux and a systemd user manager','CHECK');
  S=newState();
  CHILD_ENV={...process.env,XDG_RUNTIME_DIR:S.xdg,DBUS_SESSION_BUS_ADDRESS:process.env.DBUS_SESSION_BUS_ADDRESS||`unix:path=${S.xdg}/bus`,LC_ALL:'C',SYSTEMD_COLORS:'0'};
  let fatal=null;
  try{
    at('FILES');
    fileRows();
    S.phases+=1;
    at('PROC');
    await procRows();
    S.phases+=1;
    await managerRows();
    S.phases+=1;
  }catch(failure){
    fatal=failure;
    S.fatalDiag={stage:STAGE,obs:classify(failure)};
  }finally{
    await cleanup();
    try{writeSummary();}catch(failure){fatal=fatal||failure;}
  }
  const problems=[];
  if(fatal)problems.push(`setup, read or summary: ${S.fatalDiag?`${S.fatalDiag.stage} ${S.fatalDiag.obs}`:classify(fatal)}`);
  for(const [stage,obs] of S.checks)problems.push(`${stage} ${obs}`);
  if(S.cleanupFailed)problems.push(`cleanup: ${S.cleanupFailed} step(s) failed`);
  if(problems.length)throw new ProbeFail(problems.join(' | '),'CHECK');
});
