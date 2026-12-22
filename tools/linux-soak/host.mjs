// Helpers for a GitHub Actions Linux runner with a systemd user manager: bounded commands, unit control,
// the block device of a folder, settings files and a local health page. Importing this file does nothing.

import {spawn} from 'node:child_process';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export const coded=(code,message=code)=>Object.assign(new Error(message),{code});

export function assertRunner({platform,env}){
  if(platform!=='linux'||env.GITHUB_ACTIONS!=='true'||!env.RUNNER_TEMP)
    throw coded('NOT_A_RUNNER','This tool runs only on a GitHub Actions Linux runner');
}

export const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

/** Rejects with the word of the step when the promise does not settle in time. */
export async function bounded(promise,ms,step){
  let timer;
  try{
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(coded(step,`No answer within ${ms} ms in step ${step}`)),ms);
    })]);
  }finally{clearTimeout(timer);}
}

/** Calls check() until it returns a truthy value. Returns null when the time is over. */
export async function until(check,timeoutMs,periodMs=100){
  const end=Date.now()+timeoutMs;
  for(;;){
    const value=await bounded(Promise.resolve(check()),Math.max(1000,end-Date.now()+5000),'CHECK_HUNG');
    if(value)return value;
    if(Date.now()>=end)return null;
    await sleep(periodMs);
  }
}

/** Runs one command with no shell, a time limit and an output cap. It kills only its own child. */
export function run(file,args,{timeoutMs=30000,maxBytes=1024*1024}={}){
  return new Promise(resolve=>{
    const out=[],err=[];
    let child,timer,late,done=false,size=0,timedOut=false,capped=false;
    const finish=(code,error=null)=>{
      if(done)return;
      done=true;clearTimeout(timer);clearTimeout(late);
      resolve({code,error,timedOut,capped,stdout:Buffer.concat(out).toString('utf8'),
        stderr:Buffer.concat(err).toString('utf8')});
    };
    try{child=spawn(file,args,{shell:false,stdio:['ignore','pipe','pipe']});}
    catch(error){finish(null,error.code??'SPAWN');return;}
    const kill=()=>{
      child.kill('SIGKILL');
      late??=setTimeout(()=>{child.stdout.destroy();child.stderr.destroy();finish(null,'NO_CLOSE');},5000);
    };
    timer=setTimeout(()=>{timedOut=true;kill();},timeoutMs);
    const take=chunks=>data=>{size+=data.length;if(size>maxBytes){capped=true;kill();}else chunks.push(data);};
    child.stdout.on('data',take(out));
    child.stderr.on('data',take(err));
    child.on('error',error=>finish(null,error.code??'SPAWN'));
    child.on('close',code=>finish(code));
  });
}

export function must(result,what){
  if(result.code===0&&!result.timedOut&&!result.capped)return result;
  throw coded('COMMAND_FAILED',`${what} exit ${result.code} ${result.timedOut?'timeout':''} ${result.error??''} `+
    result.stderr.slice(0,200));
}

export const systemctl=(args,options)=>run('systemctl',['--user','--no-pager',...args],options);

export const parseShow=text=>Object.fromEntries(text.split('\n').filter(line=>line.includes('='))
  .map(line=>[line.slice(0,line.indexOf('=')),line.slice(line.indexOf('=')+1).trim()]));

export async function unitShow(name){
  const result=await systemctl(['show',name,
    '--property=LoadState,ActiveState,SubState,Result,ExecMainStatus,MainPID,ControlGroup'],{timeoutMs:15000});
  return parseShow(must(result,'systemctl show').stdout);
}

export const startUnit=async name=>must(await systemctl(['start',name],{timeoutMs:30000}),'systemctl start');
export const stopUnits=(names,timeoutMs=100000)=>systemctl(['stop',...names],{timeoutMs});
export const killMain=async(name,signal)=>
  must(await systemctl(['kill','--signal='+signal,'--kill-whom=main',name],{timeoutMs:15000}),'systemctl kill');
export const killUnit=(name,signal)=>systemctl(['kill','--signal='+signal,name],{timeoutMs:15000});
export const resetFailed=()=>systemctl(['reset-failed'],{timeoutMs:15000});
export const daemonReload=async()=>must(await systemctl(['daemon-reload'],{timeoutMs:60000}),'systemctl daemon-reload');

export const processAlive=pid=>{
  if(!(pid>0))return false;
  try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}
};

const realIo={
  dev:root=>fsSync.statSync(root,{bigint:true}).dev,
  realpath:name=>fsSync.realpathSync(name),
  exists:name=>fsSync.existsSync(name),
  read:name=>fsSync.readFileSync(name,'utf8'),
  isBlockDevice:name=>fsSync.statSync(name).isBlockDevice(),
};

export const deviceNumber=dev=>
  `${((dev>>8n)&0xfffn)|((dev>>32n)&~0xfffn)}:${(dev&0xffn)|((dev>>12n)&~0xffn)}`;

/** The whole disk that holds a folder, as {device:'MAJ:MIN',devicePath:'/dev/name'}. */
export function diskOf(root,io=realIo){
  let folder=io.realpath('/sys/dev/block/'+deviceNumber(io.dev(root)));
  if(io.exists(path.posix.join(folder,'partition')))folder=path.posix.dirname(folder);
  const device=io.read(path.posix.join(folder,'dev')).trim();
  const devicePath='/dev/'+path.posix.basename(folder);
  if(!io.isBlockDevice(devicePath))throw coded('NOT_A_BLOCK_DEVICE',devicePath+' is not a block device');
  return {device,devicePath};
}

const EXT4_MAGIC=0xEF53;
export const isExt4=async dir=>(await fs.statfs(dir)).type===EXT4_MAGIC;

/** Controllers that the user manager of this user may hand to its units. */
export const userControllers=(uid=process.getuid())=>fsSync.readFileSync(
  `/sys/fs/cgroup/user.slice/user-${uid}.slice/user@${uid}.service/cgroup.controllers`,'utf8').trim().split(/\s+/);

export const userUnitDir=()=>path.join(os.homedir(),'.config','systemd','user');

export async function writePrivate(file,text){
  await fs.writeFile(file,text,{mode:0o600});
  await fs.chmod(file,0o600);
}

const plain=value=>{
  if(/[\s"'\\]/.test(value))throw coded('UNSAFE_UNIT_VALUE','A unit value holds a space, quote or backslash');
  return value;
};

export function environmentText(values){
  return Object.entries(values).map(([key,value])=>`${key}=${plain(String(value))}`).join('\n')+'\n';
}

export function unitText({workingDirectory,environmentFile,execStart,devicePath,bytesPerSecond,logFile}){
  return ['[Unit]','StartLimitIntervalSec=0','','[Service]','Type=exec',
    `WorkingDirectory=${plain(workingDirectory)}`,
    `EnvironmentFile=${plain(environmentFile)}`,
    `ExecStart=${execStart.map(plain).join(' ')}`,
    'Restart=no','KillMode=mixed','TimeoutStopSec=90','IOAccounting=yes',
    `IOReadBandwidthMax=${plain(devicePath)} ${bytesPerSecond}`,
    `IOWriteBandwidthMax=${plain(devicePath)} ${bytesPerSecond}`,
    `StandardOutput=append:${plain(logFile)}`,
    `StandardError=append:${plain(logFile)}`,''].join('\n');
}

/** A local page that answers /healthz only. */
export async function healthPage(body){
  const server=http.createServer((request,response)=>{
    const found=request.url==='/healthz';
    response.writeHead(found?200:404,{'content-type':'application/json',connection:'close'});
    response.end(found?JSON.stringify(body):'{}');
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {url:`http://127.0.0.1:${server.address().port}/healthz`,
    close:()=>new Promise(resolve=>{server.closeAllConnections();server.close(()=>resolve());})};
}

/** Reads every file below a folder once, so that later readers find it in the page cache. */
export async function readTree(dir){
  let files=0;
  for(const entry of await fs.readdir(dir,{withFileTypes:true})){
    const name=path.join(dir,entry.name);
    if(entry.isDirectory())files+=await readTree(name);
    else if(entry.isFile()){await fs.readFile(name);files++;}
  }
  return files;
}
