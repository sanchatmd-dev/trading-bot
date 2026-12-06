// Child process for the leak forms of the systemd probe test (packet W6-P5b, design A5.3, row B11b).
//
// It runs the real StorageBudget reserve and the real DatasetStore publish (src is not edited and not stubbed) on a temp root, and
// stops at one of two points so the parent can kill it with SIGKILL and read the on-disk form the kill leaves behind:
//   a  after the publish rename (pending directory -> dataset directory) has returned, before the reservation is released
//   b  during the publish: after the reserve has finished and the pending directory is complete, before the publish rename
// The publish calls node:fs/promises directly (it has no seams), so this helper wraps `rename` on the fs/promises object and then
// calls syncBuiltinESMExports, which updates the live named bindings of the store. StorageBudget is loaded before the wrap, so its
// own default seams keep the original functions. Only the publish rename of a .pending-<uuid> directory onto a 64 hex name matches.
//
// The systemd-probe CI job runs no npm ci, so decimal.js (reached through src/money.js) may be missing there, and the publish
// checks every bar with it. A resolve hook then maps only that one package to a small BigInt stand-in with the methods the bar
// checks use. It is test-only and it is used only when decimal.js does not resolve. Set LEAK_FORCE_DECIMAL_STUB=1 to use the
// stand-in even when the package resolves (local check of that path).
//
// Environment:
//   LEAK_ROOT     storage and dataset root (absolute, shared by the budget and the store)
//   LEAK_POINT    a or b
//   LEAK_FAKE_ID  optional "<startTicks>|<bootId>|<pidNs>" and LEAK_FAKE_UID: fixed identity seams for a local check on a host
//                 without /proc (never set in CI)
// Output lines: PAUSED a | PAUSED b (then it waits forever), DONE (the publish finished: the kill point was missed), ERROR <code>.
import {register,syncBuiltinESMExports} from 'node:module';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

function makeDecimalStandIn() {
  class Decimal {
    static clone() {return Decimal;}
    constructor(value) {
      if(value instanceof Decimal) {this.c=value.c;this.e=value.e;return;}
      const match=/^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(typeof value==='number'?String(value):String(value));
      const fraction=match&&match[3]||'';
      if(!match||(match[2]===''&&fraction===''))throw new Error('Invalid decimal');
      let c=BigInt((match[1]==='-'?'-':'')+((match[2]+fraction)||'0'));
      let e=(match[4]?Number(match[4]):0)-fraction.length;
      while(c!==0n&&c%10n===0n) {c/=10n;e+=1;}
      if(c===0n)e=0;
      this.c=c;
      this.e=e;
    }
    isFinite() {return true;}
    abs() {const copy=new Decimal(this);if(copy.c<0n)copy.c=-copy.c;return copy;}
    cmp(other) {
      const that=other instanceof Decimal?other:new Decimal(other);
      const e=Math.min(this.e,that.e);
      const left=this.c*10n**BigInt(this.e-e),right=that.c*10n**BigInt(that.e-e);
      return left<right?-1:left>right?1:0;
    }
    lt(other) {return this.cmp(other)<0;}
    lte(other) {return this.cmp(other)<=0;}
    gt(other) {return this.cmp(other)>0;}
    gte(other) {return this.cmp(other)>=0;}
    decimalPlaces() {return this.e<0?-this.e:0;}
    toFixed() {
      const negative=this.c<0n;
      let digits=(negative?-this.c:this.c).toString();
      if(this.e>=0)digits+='0'.repeat(this.e);
      else {
        digits=digits.padStart(-this.e+1,'0');
        digits=digits.slice(0,digits.length+this.e)+'.'+digits.slice(digits.length+this.e);
      }
      return (negative?'-':'')+digits;
    }
  }
  return Decimal;
}

function registerDecimalFallback() {
  const force=process.env.LEAK_FORCE_DECIMAL_STUB==='1';
  const standIn='data:text/javascript,'+encodeURIComponent(`const make=${makeDecimalStandIn.toString()};export default make();`);
  const hooks=`const stub=${JSON.stringify(standIn)};
export async function resolve(specifier,context,nextResolve){
  if(specifier!=='decimal.js')return nextResolve(specifier,context);
  if(${force?'true':'false'})return {url:stub,shortCircuit:true};
  try{return await nextResolve(specifier,context);}catch(error){
    if(error&&(error.code==='ERR_MODULE_NOT_FOUND'||error.code==='ERR_PACKAGE_PATH_NOT_EXPORTED'))return {url:stub,shortCircuit:true};
    throw error;
  }
}`;
  register('data:text/javascript,'+encodeURIComponent(hooks),import.meta.url);
}

async function main() {
  const say=line=>process.stdout.write(line+'\n');
  // A promise that never settles does not keep the event loop alive, so hold the process open until the parent kills it.
  const keepAlive=setInterval(()=>{},60_000);
  const {LEAK_ROOT:root,LEAK_POINT:point}=process.env;
  if(!root||!['a','b'].includes(point)){say('BAD_ENVIRONMENT');process.exit(2);}
  registerDecimalFallback();
  const {StorageBudget}=await import('../../src/quant-research/storage-budget.js');
  const {DatasetStore}=await import('../../src/quant-research/dataset-store.js');

  let seams;
  if(process.env.LEAK_FAKE_ID) {
    const [ticks,bootId,pidNs]=process.env.LEAK_FAKE_ID.split('|');
    seams={
      readSelfStat:async()=>`${process.pid} (node) S ${Array.from({length:18},()=>'0').join(' ')} ${ticks} 0`,
      readBootId:async()=>bootId+'\n',
      readPidNs:async()=>pidNs
    };
    if(process.env.LEAK_FAKE_UID!==undefined) {
      const uid=Number(process.env.LEAK_FAKE_UID);
      seams.getuid=()=>uid;
      // The lock directory looks like a POSIX 0700 directory of the fake uid on any host.
      seams.lstat=async filename=>{
        const stat=await fsp.lstat(filename);
        if(path.basename(filename)!=='.storage-lock')return stat;
        return Object.assign(Object.create(Object.getPrototypeOf(stat)),stat,{uid,mode:(stat.mode&~0o777)|0o700});
      };
    }
  }
  const budget=new StorageBudget({root,diskQuotaBytes:64*1024*1024,tempQuotaBytes:64*1024*1024,freeFloorBytes:0,...(seams?{seams}:{})});
  const store=new DatasetStore({root,storageBudget:budget});

  // Wrap the publish rename. The pattern is the publish rename only: a .pending-<uuid> directory onto a 64 hex dataset name.
  const realRename=fsp.rename;
  const publishRename=/\.pending-[0-9a-f-]{36}>.*[0-9a-f]{64}$/;
  let armed=true;
  fsp.rename=async(...args)=>{
    const hit=armed&&publishRename.test(args.filter(item=>typeof item==='string').join('>'));
    if(hit&&point==='b'){armed=false;say('PAUSED b');await new Promise(()=>{});}
    const result=await realRename(...args);
    if(hit&&point==='a'){armed=false;say('PAUSED a');await new Promise(()=>{});}
    return result;
  };
  syncBuiltinESMExports();

  const count=3,minute=60_000;
  const metadata={version:'spot-dataset-v1',venue:'binance-global',market:'SPOT',symbol:'BTCUSDT',timeframe:'1',start_time:minute,
    end_time:(count+1)*minute,warmup_bars:1,total_bars:count,cutoff:(count+1)*minute,source:'binance-spot-klines-v1'};
  const bars=Array.from({length:count},(_,index)=>({time:(index+1)*minute,open:String(100+index),high:String(102+index),
    low:String(99+index),close:String(101+index),volume:'1'}));
  try {
    await store.publish(metadata,bars,{chunkBars:2});
    say('DONE');
    clearInterval(keepAlive);
    process.exit(0);
  } catch(error) {
    say('ERROR '+(error?.code??error?.message));
    process.exit(1);
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
