// Masked-unit show-form probe (Root ruling SB651 L6, r13l scope).
//
// Purpose: record on a real Linux user manager (ubuntu-24.04, systemd 255) the `systemctl --user show` forms of a unit
// that is masked by a /dev/null link in the runtime control folder, in two cases: unit M with several drop-ins (the
// research-unit shape) and unit Z with none (the form CI row b saw). A running holder H shows what a reload does to an
// unrelated running unit. The questions it answers: does a masked unit with drop-ins read NeedDaemonReload=yes after the
// reload, which keys print as a value, as an empty `Key=` line or not at all, and do the strict parsers of the J1R tool
// still accept every masked show. It makes throwaway static units only. No product import, no tool import, no staging
// data, no secret, no network and no npm ci. It uses node:test, node:child_process and node:fs, plus node:path, node:os
// and node:crypto as core helpers.
//
// Skip rule: the test is skipped only when SYSTEMD_MASK_PROBE is not '1', so the ordinary `npm test` run (and Windows)
// skips it cleanly. With SYSTEMD_MASK_PROBE=1 it never skips: a non-Linux platform, an unreachable user manager or any
// setup error fails it. The existing SYSTEMD_PROBE probe (test/systemd-user-probe.test.js) is not touched.
//
// Phases, each read after the step named:
//   P0  units written, daemon-reload, H started (all three loaded)
//   P1  runtime control-folder links M and Z to /dev/null made, daemon-reload
//   P2  both links removed, daemon-reload
// Reads per phase and unit (M, Z): one `show --no-pager --property=<list> <unit>` per key list (S = SHOW_KEYS, X =
// JD_EXIT_KEYS, C = J1R_SHOW_CFG_SVC), the same argv shape as the tool. For H: NeedDaemonReload, ActiveState, MainPID and
// the ExecStart entry (path and argv only; the value never leaves).
//
// Summary file: $RUNNER_TEMP/systemd-mask-probe.txt holds exactly the 15 newline-terminated lines of NOTICE_KEYS in that
// order, each KEY=value with a value from the closed token alphabet [A-Za-z0-9_.,:/<>-] and its own length cap. The
// workflow publish step re-checks every line. Only closed labels, counts and the probe's own fixed key names leave the
// probe: no path, unit name, user name, value or machine detail. Decode the lines like this:
//   MASK_MAJORS        m<manager major>,c<client major>
//   MASK_STATUS        PH:<phases read>/3,CHK:<failed checks>,CLEAN:<failed cleanup steps>
//   MASK_DIAG          <stage>:<observed> tokens (closed lists DIAG_STAGES and DIAG_OBSERVED), none when clean
//   MASK_ORDER_S/X/C   the key order of the three lists; the form strings below follow it position by position
//   MASK_FORMS_M/Z     P<n>:<S codes>.<X codes>.<C codes>, phases joined by '/'. One code per key:
//                      V printed with a value, E printed empty (Key=), A absent, 2..9 or N (10 or more) a repeated key
//   MASK_M / MASK_Z    per phase P<n>,LS:<load state class>,AS:<active state class>,NDR:<NeedDaemonReload class>,
//                      UFS:<UnitFileState class>,TR:<Transient class>
//   MASK_MD / MASK_ZD  per phase P<n>,DI:<DropInPaths count>,DN:<drop-in names vs the ones written: SAME, DIFF, NONE>,
//                      EX:<non-empty ExecStart entries>,EF:<non-empty EnvironmentFiles entries>,WD:<ABSENT, EMPTY, SET>
//   MASK_H             per phase P<n>,NDR:..,AS:..,EQ:<ExecStart path and argv vs the phase before: BASE, SAME, DIFF,
//                      UNREAD>,PS:<MainPID vs the phase before: BASE, SAME, DIFF, UNREAD>
//   MASK_PARSE_M/Z     <phase><list>:<outcome> for each phase P0..P2 and list S, X, C; outcome OK or the code the vendored
//                      parseShow/checkProps throws
// Counts 0..9 print as the digit and 10 or more as N. NOTRUN marks a phase the probe never reached.
//
// Failure rule: the probe records forms and never fails on a form it did not expect to see (that is what it is for). It
// fails on a command that fails, a unit that is not loaded at P0, M without three drop-ins at P0, M or Z not masked at P1,
// M or Z not loaded at P2, a leftover after cleanup, or an unwritable summary.
import test from 'node:test';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const ENABLED=process.env.SYSTEMD_MASK_PROBE==='1';

// ---------------------------------------------------------------------------------------------------------------
// Key lists, copied exactly from the r13l build (tool folder of s6-staging-repin3-build-r13l-2026-11-29).
// SHOW_KEYS: r3-host.mjs line 162, file sha256 a75173a2e2de5dec21941a6f5359dbece506555842febd2ea5a2fd90e2b9aabf (prefix a75173a2).
const SHOW_KEYS=Object.freeze(['Id','LoadState','ActiveState','SubState','MainPID','InvocationID','NRestarts','NeedDaemonReload','Job','TimeoutStopUSec','ExecStart','DropInPaths','ExecMainStartTimestampMonotonic','Result','ExecMainStatus','KillMode','Restart']);
// JD_EXIT_KEYS: r3-jd.mjs line 26, file sha256 35e03fdc5fcfb3c94472d5f6312c4ef9593d6f29f4e878c0b62d82bf4c53dab1 (prefix 35e03fdc).
const JD_EXIT_KEYS=Object.freeze(['Id','LoadState','ActiveState','SubState','MainPID','Result','ExecMainCode','ExecMainStatus','ExecMainStartTimestampMonotonic','ExecMainExitTimestampMonotonic','NRestarts','ControlGroup']);
// J1R_SHOW_CFG_SVC: r3-j1r.mjs line 38, file sha256 dcd6a2009427dd96e3f6cae704422c2206aed7b4d906346017e42b67bf754b7b (prefix dcd6a200).
const J1R_SHOW_CFG_SVC=Object.freeze(['Id','LoadState','UnitFileState','Transient','FragmentPath','DropInPaths','WorkingDirectory','ExecStart','EnvironmentFiles']);
const KEY_SETS=Object.freeze([['S',SHOW_KEYS],['X',JD_EXIT_KEYS],['C',J1R_SHOW_CFG_SVC]]);

// ---------------------------------------------------------------------------------------------------------------
// Vendored copies of parseShow and checkProps (with the helpers they need), verbatim from vendor/precedent.mjs of the
// r13l build, file sha256 139b8a6657b4afaaba9f38fde27d60b4e3ceb89855791e53c568246179e7d0ed (prefix 139b8a66): the lines of
// ENTRY_BYTES_MAX, TOKEN_RE, ARG_RE, coded, must, decodeStrict, REPEATABLE, parseShow, checkProps and parseExecEntry.
const coded = (c, extra) => Object.assign(new Error(c), {safeCode: c}, extra);
const must = (v, c) => { if (!v) throw coded(c); };
const ENTRY_BYTES_MAX = 4096;
const TOKEN_RE = /^[a-z][a-z0-9_-]*$/;
const ARG_RE = /^[A-Za-z0-9_./@=:+,%-]+$/;
const decodeStrict = buf => {
  must(!buf.includes(0), 'MALFORMED_ENCODING');
  try { return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(buf); } catch { throw coded('MALFORMED_ENCODING'); }
};
const REPEATABLE = new Set(['ExecStart', 'EnvironmentFiles']);
function parseShow(buf, keys, limit) {
  must(Buffer.isBuffer(buf) && buf.length <= limit, 'VALUE_LIMIT');
  const text = decodeStrict(buf);
  must(!text.includes('\r'), 'MALFORMED_LINE');
  const out = {};
  for (const line of (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')) {
    const i = line.indexOf('=');
    must(i >= 0, 'MALFORMED_LINE');
    const k = line.slice(0, i);
    must(keys.includes(k), 'UNEXPECTED_KEY');
    if (REPEATABLE.has(k)) (out[k] ??= []).push(line.slice(i + 1));
    else { must(!(k in out), 'DUPLICATE_KEY'); out[k] = line.slice(i + 1); }
  }
  for (const k of keys) if (REPEATABLE.has(k) && !(k in out)) out[k] = null;
  must(keys.every(k => k in out), 'MISSING_KEY');
  return out;
}
function checkProps(p, unit) {
  must(typeof p.Id === 'string' && Buffer.byteLength(p.Id) <= 128 && p.Id === unit, 'ID_MISMATCH');
  const tok = v => v.length <= 32 && TOKEN_RE.test(v);
  for (const k of ['LoadState', 'ActiveState', 'SubState', 'Result']) if (k in p) must(tok(p[k]), 'MALFORMED_TOKEN');
  if ('UnitFileState' in p) must(p.UnitFileState === '' || tok(p.UnitFileState), 'MALFORMED_TOKEN');
  for (const k of ['NeedDaemonReload', 'Transient']) if (k in p) must(p[k] === 'yes' || p[k] === 'no', 'MALFORMED_TOKEN');
  if ('MainPID' in p) must(/^\d{1,20}$/.test(p.MainPID), 'MALFORMED_PID');
  if ('InvocationID' in p) must(p.InvocationID === '' || /^[a-f0-9]{32}$/.test(p.InvocationID), 'MALFORMED_TOKEN');
  if ('NRestarts' in p) must(/^[0-9]{1,9}$/.test(p.NRestarts), 'MALFORMED_TOKEN');
  if ('Job' in p) must(/^\d{0,12}$/.test(p.Job), 'MALFORMED_TOKEN');
  if ('Type' in p) must(p.Type === '' || tok(p.Type), 'MALFORMED_TOKEN');
  for (const k of ['ExecMainStatus', 'ExecMainStartTimestampMonotonic']) if (k in p) must(/^\d{1,20}$/.test(p[k]), 'MALFORMED_TOKEN');
  for (const k of ['MemoryMax', 'MemoryHigh', 'TasksMax']) if (k in p) must(/^(?:infinity|\d{1,20}|\[not set\])?$/.test(p[k]), 'MALFORMED_TOKEN');
  if ('MemoryCurrent' in p) must(/^(?:\d{1,20}|\[not set\])?$/.test(p.MemoryCurrent), 'MALFORMED_TOKEN');
  const big = {DropInPaths: 16384, Environment: 16384};
  for (const [k, v] of Object.entries(p)) {
    if (v === null) continue;
    for (const x of Array.isArray(v) ? v : [v]) must(Buffer.byteLength(x) <= (big[k] ?? ENTRY_BYTES_MAX), 'VALUE_LIMIT');
  }
}
function parseExecEntry(line) {
  const m = /^\{ path=(\S+) ; argv\[\]=(.*?) ; ignore_errors=(yes|no) ; /.exec(line);
  if (!m) return null;
  const argv = m[2].split(' ');
  if (argv.length > 64 || !argv.every(t => ARG_RE.test(t))) return null;
  return {path: m[1], argv, optional: m[3] === 'yes'};
}
const PARSE_CODES=Object.freeze(['VALUE_LIMIT','MALFORMED_ENCODING','MALFORMED_LINE','UNEXPECTED_KEY','DUPLICATE_KEY','MISSING_KEY','ID_MISMATCH','MALFORMED_TOKEN','MALFORMED_PID']);

// ---------------------------------------------------------------------------------------------------------------
// Notice lines: key and length cap. The workflow publish step carries the same list; keep the two equal.
const NOTICE_KEYS=Object.freeze([
  ['MASK_MAJORS',16],['MASK_STATUS',60],['MASK_DIAG',200],
  ['MASK_ORDER_S',220],['MASK_ORDER_X',200],['MASK_ORDER_C',140],
  ['MASK_FORMS_M',160],['MASK_FORMS_Z',160],
  ['MASK_M',220],['MASK_MD',140],['MASK_Z',220],['MASK_ZD',140],
  ['MASK_H',160],['MASK_PARSE_M',240],['MASK_PARSE_Z',240],
]);
const PHASES=Object.freeze(['P0','P1','P2']);
const TOKEN=/^[A-Za-z0-9_.,:/<>-]+$/;
// DIAG tokens are <stage>:<observed>; nothing outside these lists is ever printed.
const DIAG_STAGES=Object.freeze(['SETUP','P0_READ','P0_CHECK','MASK_LINK','P1_RELOAD','P1_READ','P1_CHECK','UNLINK','P2_RELOAD','P2_READ','P2_CHECK','ROW','CLEAN','SUMMARY','UNKNOWN_STAGE']);
const DIAG_OBSERVED=Object.freeze(['CMD_FAIL','NOT_LOADED','DROPINS_BAD','NOT_MASKED','NOT_LOADED_AFTER','CHECK','ERROR','LEFTOVER','SPAWN_ERR','TIMEOUT','UNKNOWN_OBS']);
const EXPECTED_DROPINS=Object.freeze(['10-env.conf','20-envfile.conf','30-exec.conf']);

class ProbeFail extends Error{
  constructor(message,obs){super(message);this.obs=obs;}      // obs: an optional DIAG_OBSERVED value for the failing stage
}
const ok=(condition,message,obs)=>{if(!condition)throw new ProbeFail(message,obs);};
let STAGE='ROW';
const at=stage=>{STAGE=stage;};
function classify(failure){
  if(failure&&DIAG_OBSERVED.includes(failure.obs))return failure.obs;
  if(failure instanceof ProbeFail)return / failed code=/.test(failure.message)?'CMD_FAIL':'CHECK';
  return 'ERROR';
}
const sanitize=value=>String(value).replace(/[^A-Za-z0-9_.,:/<>-]/g,'_');

// ---------------------------------------------------------------------------------------------------------------
// Process helpers (same shape as test/systemd-user-probe.test.js).
let CHILD_ENV=null;
function exec(file,args=[],options={}){
  const {timeoutMs=30000,env=CHILD_ENV||process.env}=options;
  return new Promise(resolve=>{
    const out=[],err=[];
    let done=false,timedOut=false,spawnError=null,child;
    try{
      child=spawn(file,args,{env,stdio:['ignore','pipe','pipe']});
    }catch(failure){
      resolve({code:null,signal:null,timedOut:false,spawnError:failure.code||'SPAWN',stdout:'',stdoutBuf:Buffer.alloc(0),stderr:''});
      return;
    }
    const timer=setTimeout(()=>{timedOut=true;try{child.kill('SIGKILL');}catch{/* already gone */}},timeoutMs);
    const finish=(code,signal)=>{
      if(done)return;
      done=true;
      clearTimeout(timer);
      const buffer=Buffer.concat(out);
      resolve({code,signal,timedOut,spawnError,stdout:buffer.toString('utf8'),stdoutBuf:buffer,stderr:Buffer.concat(err).toString('utf8')});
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
const reload=()=>scOk(['daemon-reload'],'daemon-reload');
const hex=bytes=>crypto.randomBytes(bytes).toString('hex');
const unitText=lines=>lines.join('\n')+'\n';
const linesOf=text=>text.split('\n').filter(Boolean).map(line=>{const i=line.indexOf('=');return i<0?[line,'']:[line.slice(0,i),line.slice(i+1)];});

// ---------------------------------------------------------------------------------------------------------------
// Pure label helpers (closed outputs only).
const countCode=n=>(n<=9?String(n):'N');
// The form of one key in a show output: A absent, E printed empty, V printed with a value, 2..9 or N a repeated key.
function formOf(lines,key){
  const values=lines.filter(([name])=>name===key).map(([,value])=>value);
  if(values.length===0)return 'A';
  if(values.length===1)return values[0]===''?'E':'V';
  return countCode(values.length);
}
const first=(lines,key)=>{const found=lines.find(([name])=>name===key);return found?found[1]:undefined;};
const classOf=(value,table,other='OTHER')=>value===undefined?'ABSENT':(Object.hasOwn(table,value)?table[value]:other);
const LS_CLASS={loaded:'LOADED',masked:'MASKED','not-found':'NOTFOUND'};
const AS_CLASS={inactive:'INACTIVE',active:'ACTIVE',failed:'FAILED'};
const YN_CLASS={yes:'YES',no:'NO'};
const UFS_CLASS={static:'STATIC','masked-runtime':'MASKED_RUNTIME',masked:'MASKED','':'EMPTY'};
const nonEmptyCount=(lines,key)=>lines.filter(([name,value])=>name===key&&value!=='').length;
const baseOf=p=>p.slice(p.lastIndexOf('/')+1);
function dropInNames(value){return (value||'').split(/\s+/).filter(Boolean).map(baseOf).sort();}
function dropInVerdict(value,expected){
  const names=dropInNames(value);
  if(names.length===0)return 'NONE';
  return names.length===expected.length&&names.every((name,i)=>name===[...expected].sort()[i])?'SAME':'DIFF';
}
function strictOutcome(buf,keys,unit){
  try{
    const p=parseShow(buf,keys,65536);
    checkProps(p,unit);
    return 'OK';
  }catch(failure){
    const code=failure&&failure.safeCode;
    return PARSE_CODES.includes(code)?code:'OTHER';
  }
}
function execOf(lines){
  const entry=first(lines,'ExecStart');
  return entry===undefined?null:parseExecEntry(entry);
}
const sameExec=(a,b)=>a.path===b.path&&a.argv.length===b.argv.length&&a.argv.every((token,i)=>token===b.argv[i]);

// ---------------------------------------------------------------------------------------------------------------
// Probe state. Everything the probe makes is registered so cleanup can remove exactly that.
let S=null;
function lstatOrNull(target){
  try{return fs.lstatSync(target);}catch(failure){if(failure.code==='ENOENT')return null;throw failure;}
}
function newState(){
  const suffix=hex(8);
  const uid=process.getuid();
  const xdg=process.env.XDG_RUNTIME_DIR||`/run/user/${uid}`;
  const home=(process.env.HOME||os.homedir()).replace(/\/+$/,'');
  const prefix=`mask-probe-${suffix}`;
  return {
    suffix,uid,xdg,home,
    CF:`${xdg}/systemd/user.control`,
    unitDir:`${home}/.config/systemd/user`,
    M:`${prefix}-m.service`,Z:`${prefix}-z.service`,H:`${prefix}-h.service`,
    made:{files:[],dirs:[]},links:[],
    mgrMajor:0,clientMajor:0,
    phases:{P0:null,P1:null,P2:null},
    checks:[],fatalDiag:null,cleanupFailed:0,cleanupDiag:[],
  };
}
function writeUnitFile(file,text){
  fs.writeFileSync(file,text,{flag:'wx',mode:0o644});
  S.made.files.push(file);
}
function makeDir(folder){
  if(lstatOrNull(folder)===null){fs.mkdirSync(folder);S.made.dirs.push(folder);}
}
function makeLinks(){
  makeDir(S.CF);
  for(const unit of [S.M,S.Z]){
    const link=`${S.CF}/${unit}`;
    fs.symlinkSync('/dev/null',link);
    S.links.push(link);
  }
}
function dropLinks(){
  for(const link of S.links){
    const st=lstatOrNull(link);
    if(st&&st.isSymbolicLink())fs.unlinkSync(link);
  }
}
const check=(stage,obs,condition)=>{if(!condition)S.checks.push([stage,obs]);};

// ---------------------------------------------------------------------------------------------------------------
// Setup and reads.
async function setup(){
  at('SETUP');
  const clientOut=await exec('systemctl',['--user','--version']);
  const clientMatch=/^systemd (\d+)/m.exec(clientOut.stdout);
  ok(clientOut.code===0&&clientMatch,'systemctl --version unreadable','CMD_FAIL');
  S.clientMajor=Number(clientMatch[1]);
  const version=(await scOk(['show','--no-pager','--property=Version'],'show')).stdout;
  S.mgrMajor=parseInt((linesOf(version).find(([key])=>key==='Version')||[,''])[1],10)||0;
  for(const level of [`${S.home}/.config`,`${S.home}/.config/systemd`,S.unitDir])makeDir(level);
  const body=['[Service]','Type=oneshot','ExecStart=/bin/true'];
  writeUnitFile(`${S.unitDir}/${S.M}`,unitText(['[Unit]','Description=mask probe M','',...body]));
  writeUnitFile(`${S.unitDir}/${S.Z}`,unitText(['[Unit]','Description=mask probe Z','',...body]));
  // Three drop-ins on M: Environment, an EnvironmentFile, and an ExecStart reset with a new ExecStart and a WorkingDirectory.
  makeDir(`${S.unitDir}/${S.M}.d`);
  writeUnitFile(`${S.unitDir}/${S.M}.d/10-env.conf`,unitText(['[Service]','Environment=PROBE_MASK=1']));
  writeUnitFile(`${S.unitDir}/${S.M}.d/20-envfile.conf`,unitText(['[Service]','EnvironmentFile=-/nonexistent/probe-mask.env']));
  writeUnitFile(`${S.unitDir}/${S.M}.d/30-exec.conf`,unitText(['[Service]','ExecStart=','ExecStart=/bin/echo probe','WorkingDirectory=/']));
  // H is a running service that orders after M and Z, so both stay referenced (loaded) while they are inactive.
  writeUnitFile(`${S.unitDir}/${S.H}`,unitText(['[Unit]','Description=mask probe holder',`After=${S.M} ${S.Z}`,'','[Service]','Type=simple','ExecStart=/bin/sleep 3600']));
  await reload();
  await scOk(['start',S.H],'start holder');
}
async function showRaw(unit,keys){
  const result=await scOk(['show','--no-pager',`--property=${keys.join(',')}`,unit],'show');
  return {lines:linesOf(result.stdout),buf:result.stdoutBuf};
}
// One unit, one phase: forms per key of each list, strict-parse outcome per list, and the closed-label fields.
async function readUnit(unit,expected){
  const record={forms:{},parse:{},fields:{}};
  const lines={};
  for(const [id,keys] of KEY_SETS){
    const raw=await showRaw(unit,keys);
    lines[id]=raw.lines;
    record.forms[id]=keys.map(key=>formOf(raw.lines,key)).join('');
    record.parse[id]=strictOutcome(raw.buf,keys,unit);
  }
  const dropIns=first(lines.C,'DropInPaths');
  record.fields={
    LS:classOf(first(lines.S,'LoadState'),LS_CLASS),
    AS:classOf(first(lines.S,'ActiveState'),AS_CLASS),
    NDR:classOf(first(lines.S,'NeedDaemonReload'),YN_CLASS),
    UFS:classOf(first(lines.C,'UnitFileState'),UFS_CLASS),
    TR:classOf(first(lines.C,'Transient'),YN_CLASS),
    DI:countCode(dropInNames(dropIns).length),
    DN:dropInVerdict(dropIns,expected),
    EX:countCode(nonEmptyCount(lines.C,'ExecStart')),
    EF:countCode(nonEmptyCount(lines.C,'EnvironmentFiles')),
    WD:classOf(first(lines.C,'WorkingDirectory'),{'':'EMPTY'},'SET'),
  };
  return record;
}
async function readHolder(previous){
  const raw=await showRaw(S.H,['NeedDaemonReload','ActiveState','MainPID','ExecStart']);
  const exec=execOf(raw.lines);
  const pid=first(raw.lines,'MainPID');
  const before=previous&&previous.exec;
  const record={
    exec,pid,
    NDR:classOf(first(raw.lines,'NeedDaemonReload'),YN_CLASS),
    AS:classOf(first(raw.lines,'ActiveState'),AS_CLASS),
  };
  record.EQ=exec===null?'UNREAD':!previous?'BASE':before?(sameExec(exec,before)?'SAME':'DIFF'):'UNREAD';
  record.PS=pid===undefined||pid==='0'?'UNREAD':!previous?'BASE':(previous.pid&&previous.pid!=='0')?(pid===previous.pid?'SAME':'DIFF'):'UNREAD';
  return record;
}
async function readPhase(phase,previous){
  const record={};
  S.phases[phase]=record;                       // kept even when a later read throws
  record.M=await readUnit(S.M,EXPECTED_DROPINS);
  record.Z=await readUnit(S.Z,[]);
  record.H=await readHolder(previous);
  return record;
}

// ---------------------------------------------------------------------------------------------------------------
// Cleanup: removes exactly what the probe made, even after a failure.
async function cleanup(){
  const attempt=async(work,obs='ERROR')=>{try{await work();}catch(failure){S.cleanupFailed+=1;S.cleanupDiag.push(obs);}};
  await attempt(async()=>{await sc(['stop',S.H],{timeoutMs:20000});});
  await attempt(async()=>{dropLinks();});
  for(const file of [...S.made.files].reverse())await attempt(async()=>{try{fs.unlinkSync(file);}catch(failure){if(failure.code!=='ENOENT')throw failure;}});
  for(const folder of [...S.made.dirs].reverse()){
    await attempt(async()=>{try{fs.rmdirSync(folder);}catch(failure){if(failure.code!=='ENOENT')throw failure;}});
  }
  await attempt(async()=>{await sc(['daemon-reload']);});
  for(const entry of [...S.links,...S.made.files,...S.made.dirs]){
    await attempt(async()=>{if(lstatOrNull(entry)!==null)throw new Error('LEFTOVER');},'LEFTOVER');
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Summary.
const completeRecord=record=>Boolean(record&&record.M&&record.Z&&record.H);   // a phase that threw midway counts as not run
function perPhase(fn){
  return PHASES.map(phase=>{
    const record=S.phases[phase];
    return completeRecord(record)?fn(phase,record):`${phase},NOTRUN`;
  }).join('/');
}
const fieldLine=(unit,names)=>perPhase((phase,record)=>[phase,...names.map(name=>`${name}:${record[unit].fields[name]}`)].join(','));
function parseLine(unit){
  const tokens=[];
  for(const phase of PHASES){
    const record=S.phases[phase];
    if(!completeRecord(record)){tokens.push(`${phase}:NOTRUN`);continue;}
    for(const [id] of KEY_SETS)tokens.push(`${phase}${id}:${record[unit].parse[id]}`);
  }
  return tokens.join(',');
}
function diagText(){
  const tokens=[];
  const add=(stage,observed)=>tokens.push(`${DIAG_STAGES.includes(stage)?stage:'UNKNOWN_STAGE'}:${DIAG_OBSERVED.includes(observed)?observed:'UNKNOWN_OBS'}`);
  if(S.fatalDiag)add(S.fatalDiag.stage,S.fatalDiag.obs);
  for(const [stage,obs] of S.checks)add(stage,obs);
  for(const obs of S.cleanupDiag)add('CLEAN',obs);
  const cap=Object.fromEntries(NOTICE_KEYS).MASK_DIAG;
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
  const reached=PHASES.filter(phase=>completeRecord(S.phases[phase])).length;
  const forms=unit=>perPhase((phase,record)=>`${phase}:${record[unit].forms.S}.${record[unit].forms.X}.${record[unit].forms.C}`);
  const holder=perPhase((phase,record)=>`${phase},NDR:${record.H.NDR},AS:${record.H.AS},EQ:${record.H.EQ},PS:${record.H.PS}`);
  const values={
    MASK_MAJORS:`m${S.mgrMajor},c${S.clientMajor}`,
    MASK_STATUS:`PH:${reached}/3,CHK:${S.checks.length},CLEAN:${S.cleanupFailed}`,
    MASK_DIAG:diagText(),
    MASK_ORDER_S:SHOW_KEYS.join(','),
    MASK_ORDER_X:JD_EXIT_KEYS.join(','),
    MASK_ORDER_C:J1R_SHOW_CFG_SVC.join(','),
    MASK_FORMS_M:forms('M'),
    MASK_FORMS_Z:forms('Z'),
    MASK_M:fieldLine('M',['LS','AS','NDR','UFS','TR']),
    MASK_MD:fieldLine('M',['DI','DN','EX','EF','WD']),
    MASK_Z:fieldLine('Z',['LS','AS','NDR','UFS','TR']),
    MASK_ZD:fieldLine('Z',['DI','DN','EX','EF','WD']),
    MASK_H:holder,
    MASK_PARSE_M:parseLine('M'),
    MASK_PARSE_Z:parseLine('Z'),
  };
  return NOTICE_KEYS.map(([key,cap])=>noticeLine(key,values[key],cap)).join('');
}
function writeSummary(){
  const folder=process.env.RUNNER_TEMP||os.tmpdir();
  fs.writeFileSync(path.join(folder,'systemd-mask-probe.txt'),summaryText());
}

// ---------------------------------------------------------------------------------------------------------------
test('systemd masked forms probe (SYSTEMD_MASK_PROBE=1 only)',{skip:ENABLED?false:'SYSTEMD_MASK_PROBE is not 1',timeout:300000},async()=>{
  if(process.platform!=='linux')throw new ProbeFail('SYSTEMD_MASK_PROBE=1 needs Linux and a systemd user manager','CHECK');
  S=newState();
  CHILD_ENV={...process.env,XDG_RUNTIME_DIR:S.xdg,DBUS_SESSION_BUS_ADDRESS:process.env.DBUS_SESSION_BUS_ADDRESS||`unix:path=${S.xdg}/bus`,
    LC_ALL:'C',SYSTEMD_COLORS:'0'};
  let fatal=null;
  try{
    await setup();
    at('P0_READ');
    const p0=await readPhase('P0',null);
    check('P0_CHECK','NOT_LOADED',p0.M.fields.LS==='LOADED'&&p0.Z.fields.LS==='LOADED');
    check('P0_CHECK','DROPINS_BAD',p0.M.fields.DI==='3'&&p0.M.fields.DN==='SAME'&&p0.Z.fields.DI==='0');
    at('MASK_LINK');
    makeLinks();
    at('P1_RELOAD');
    await reload();
    at('P1_READ');
    const p1=await readPhase('P1',p0.H);
    check('P1_CHECK','NOT_MASKED',p1.M.fields.LS==='MASKED'&&p1.Z.fields.LS==='MASKED');
    at('UNLINK');
    dropLinks();
    at('P2_RELOAD');
    await reload();
    at('P2_READ');
    const p2=await readPhase('P2',p1.H);
    check('P2_CHECK','NOT_LOADED_AFTER',p2.M.fields.LS==='LOADED'&&p2.Z.fields.LS==='LOADED');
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
