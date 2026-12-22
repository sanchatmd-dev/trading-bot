// Parameters of the small research run that the caller passes to the server program.
// Pure code: no database, no file, no clock. The values come from section 1 and section 3 of
// docs/design/small-research-run/request-sheet.md. Nothing here is a permission.
// The Bot, the deployment, the owner, the script and the setup values are not here: the server
// program rebuilds them from one stored run.

export const SMALL_RUN_MODES=Object.freeze(['PLAN','SUBMIT','READ','CANCEL']);
export const SMALL_RUN_INPUT_MAX_BYTES=4096;

// Selector of the stored run that gives the private values (sheet section 3).
// The stored contract hash is not here: the caller passes it from the local plan record.
export const SMALL_RUN_TEMPLATE=Object.freeze({
 start_time:1790530260000,
 end_time:1790926200000,
 warmup_bars:3250,
 budget:21,
 seed:20261002,
 source_hash:'0be2c64c85ea2c7ef15b00b3bc1d73df1b9ee140398ef2a23a7858209999f01a',
 input_lock_hash:'9db0f7723ecff6d05ce9c618b1a5798039d2081c83c698a8b3c9c51f3a1cb184'
});

// The request of the new run (sheet section 1). The range is 5,250 one-minute bars.
export const SMALL_RUN_REQUEST=Object.freeze({
 start_time:1790530260000,
 end_time:1790845200000,
 warmup_bars:3250,
 budget:21,
 seed:20261002,
 deadline_seconds:900
});

// Shape check of one program input (sheet section 7, C2). The function uses no name from outside
// itself, because submit-source.mjs puts its own text into the server program. So the caller and
// the server apply the same rule.
export function checkSmallRunInput(value){
 const invalid=()=>{throw Object.assign(new Error('SMALL_RUN_INPUT_INVALID'),{code:'SMALL_RUN_INPUT_INVALID',smallRun:true});};
 const record=item=>item!==null&&typeof item==='object'&&!Array.isArray(item);
 const exact=(item,names)=>{if(!record(item)||Object.keys(item).sort().join()!==[...names].sort().join())invalid();};
 const sha=item=>typeof item==='string'&&/^[a-f0-9]{64}$/.test(item);
 const count=item=>Number.isSafeInteger(item)&&item>=0;
 if(!record(value)||!['PLAN','SUBMIT','READ','CANCEL'].includes(value.mode))invalid();
 const writes=value.mode==='PLAN'||value.mode==='SUBMIT';
 exact(value,['mode','request_key','contract_hash',...(writes?['engine_hash','template','request']:[])]);
 if(typeof value.request_key!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(value.request_key))invalid();
 if(!(sha(value.contract_hash)||(value.mode==='PLAN'&&value.contract_hash===null)))invalid();
 if(writes){
  const {engine_hash,template,request}=value;
  if(!sha(engine_hash))invalid();
  const shared=['start_time','end_time','warmup_bars','budget','seed'];
  exact(template,[...shared,'source_hash','input_lock_hash','contract_hash']);
  exact(request,[...shared,'deadline_seconds']);
  if(!shared.every(name=>count(template[name])&&count(request[name])))invalid();
  // The contract hash does not cover the job deadline, so only the 900 s of the request sheet pass.
  if(request.deadline_seconds!==900)invalid();
  if(!sha(template.source_hash)||!sha(template.input_lock_hash)||!(template.contract_hash===null||sha(template.contract_hash)))invalid();
 }
 return value;
}

/** The input object of one mode. The caller gives only the selector values; the rest is fixed above. */
export function buildSmallRunInput({mode,requestKey,contractHash=null,engineHash,templateContractHash=null}={}){
 const input={mode,request_key:requestKey,contract_hash:contractHash};
 if(mode==='PLAN'||mode==='SUBMIT')Object.assign(input,{engine_hash:engineHash,
  template:{...SMALL_RUN_TEMPLATE,contract_hash:templateContractHash},request:{...SMALL_RUN_REQUEST}});
 return checkSmallRunInput(input);
}

/** The one text argument of the server program: checked and at most 4,096 bytes. */
export function smallRunArgument(input){
 const text=JSON.stringify(checkSmallRunInput(input));
 if(Buffer.byteLength(text)>SMALL_RUN_INPUT_MAX_BYTES)
  throw Object.assign(new Error('SMALL_RUN_INPUT_INVALID'),{code:'SMALL_RUN_INPUT_INVALID',smallRun:true});
 return text;
}
