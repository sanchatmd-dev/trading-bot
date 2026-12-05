import {PostgresDatabase} from './db.js';
import {Store} from './store.js';
import {PineBridgeService} from './pine-bridge.js';
import {QuantResearchService} from './quant-research.js';
import {QuantFixedEvalService} from './quant-fixed-eval.js';
import {QuantResearchWorker} from './quant-research-worker.js';
import fs from 'node:fs/promises';
import {QuantResearchFoundationWorker,assertQuantHealthRecoveryPool} from './quant-research-foundation.js';
import {QuantDataService} from './quant-data.js';
import {QuantProfileService} from './quant-profile.js';
import {QuantPreflightService} from './quant-preflight.js';
import {assertQuantProfileEnrollmentSchema} from './quant-profile-enrollment-migration.js';
import {createResourceHealth,loopbackHealthProbe} from '../quant-research/resource-health.js';
import {createSchedulerHealth} from '../quant-research/scheduler-health.js';
import {assertIoStorageDevice,currentCgroupGroup,prepareCgroupIo,validateIoControls} from '../quant-research/io-controls.js';
import {STORAGE_OTHER_BOOT_PROOF,STORAGE_LOCK_ADOPT_LABELS} from '../quant-research/storage-budget.js';
import {setQuantIoFailStopHandler} from '../quant-research/io-runtime-launcher.js';
import {assertQuantWorkerUnit,loadQuantRecoveryPolicy} from './quant-foundation-recovery.js';
import {assertCapacityPolicyEvaluator,loadQuantCapacityPolicy} from './quant-capacity-policy.js';
import {pf2ExecutableHashes} from '../quant-research/preflight-resolver.js';
import {assertProfileV2Configuration,wireQuantProfileV2} from './quant-profile-wiring.js';
import {assertQuantStorageOwner} from './quant-storage-retention.js';
import {Qr3EvaluationDriver} from './qr3-comparison-wiring.js';
import {config,assertProductionConfig} from '../config.js';
assertProductionConfig();
if(process.env.QUANT_RESEARCH_ENABLED!=='1'||process.env.PINE_BRIDGE_ENV!=='staging'||!config.paperTrading)throw Error('Dedicated Quant research worker requires Paper staging');
const foundation=process.env.QUANT_RESEARCH_FOUNDATION_ENABLED==='1';
const profileV2Enabled=assertProfileV2Configuration();
const preflightEnabled=process.env.QUANT_PREFLIGHT_ENABLED==='1';
const fixedEvalEnabled=process.env.QUANT_FIXED_EVAL_ENABLED==='1';
// QR-3 evaluation driver (L8-W): only when fixed evaluation and the QR-3 comparison flag are both exactly '1'.
const qr3DriverEnabled=fixedEvalEnabled&&process.env.QR3_COMPARISON_ENABLED==='1';
const enrollmentEnabled=process.env.QUANT_PROFILE_V2_ENROLLMENT_ENABLED==='1';
if(preflightEnabled&&!foundation)throw Error('PREFLIGHT requires foundation mode');
if(fixedEvalEnabled&&!foundation)throw Error('Fixed evaluation requires foundation mode');
if(enrollmentEnabled&&!profileV2Enabled)throw Error('PROFILE enrollment requires PROFILE V2');
const recoveryPolicy=profileV2Enabled?await loadQuantRecoveryPolicy():undefined;
const capacityPolicy=profileV2Enabled||preflightEnabled?await loadQuantCapacityPolicy():undefined;
// Enrollment and PREFLIGHT bind the policy to the evaluator of this tree before any database work.
if(enrollmentEnabled||preflightEnabled)assertCapacityPolicyEvaluator(capacityPolicy,(await pf2ExecutableHashes()).evaluator_hash);
if(foundation)await assertQuantWorkerUnit(process.env.QUANT_WORKER_UNIT,{policy:recoveryPolicy,profileV2Enabled});
const db=new PostgresDatabase();await db.runtimeLock();await db.verifySchema();
const rows=(await db.query('SELECT version FROM quant_job_schema')).rows;
if(rows.length!==1||rows[0].version!==1)throw Error('Initialize Quant research extension 1 offline');
const service=new QuantResearchService({pineService:new PineBridgeService(new Store(db),{defaultRisk:config.defaultRisk}),foundation});
await db.transaction(()=>service.executorMode());
let worker,healthDb,qr3Driver;
if(foundation){
 if(process.platform!=='linux')throw Error('Foundation worker requires Linux systemd resource isolation');
 for(const table of ['quant_foundation_schema','quant_research_foundation_schema']){
  if(!(await db.query('SELECT to_regclass($1) present',[table])).rows[0].present)throw Error('Initialize research foundation adapter offline');
  const versions=(await db.query('SELECT version FROM '+table)).rows;
  if(versions.length!==1||versions[0].version!==1)throw Error('Unsupported research foundation extension');
 }
 const old=(await db.query("SELECT count(*)::int total FROM quant_jobs WHERE status IN ('QUEUED','RUNNING') AND COALESCE(contract->>'execution_backend','')<>'quant-foundation-v1'")).rows[0];
 if(old.total)throw Error('Drain legacy research jobs before foundation startup');
 if(!process.env.QUANT_HEALTH_LIMITS_FILE||!process.env.QUANT_HEALTH_URL)throw Error('Foundation worker requires reviewed resource health limits and local Paper API probe');
 const limits=JSON.parse(await fs.readFile(process.env.QUANT_HEALTH_LIMITS_FILE,'utf8'));
 const ioControls=process.env.QUANT_IO_CONTROLS_FILE?
  validateIoControls(JSON.parse(await fs.readFile(process.env.QUANT_IO_CONTROLS_FILE,'utf8'))):undefined;
 if((profileV2Enabled||preflightEnabled)&&!ioControls)throw Error('PROFILE V2 and PREFLIGHT require reviewed I/O controls');
 if(fixedEvalEnabled&&!ioControls)throw Error('Fixed evaluation requires reviewed I/O controls');
 if(enrollmentEnabled||preflightEnabled)await assertQuantProfileEnrollmentSchema(db);
 await assertQuantStorageOwner(db,process.env.QUANT_RESEARCH_DATASET_ROOT);
 // F2e: this worker is the one online breaker. Break a dead owner's storage lock before the first reserve (prepareCgroupIo).
 // The other-boot proof is passed only when the reviewed local block device check of this root passes in this process.
 if(service.storageBudget){
  let otherBootProof;
  if(ioControls)try{await assertIoStorageDevice(service.storageBudget.root,ioControls.device);otherBootProof=STORAGE_OTHER_BOOT_PROOF;}catch{}
  const startupLock=await service.storageBudget.adoptDeadLock({mode:'STARTUP',...(otherBootProof?{otherBootProof}:{})});
  console.log('Quant research storage lock at startup: '+(STORAGE_LOCK_ADOPT_LABELS.includes(startupLock.label)?startupLock.label:'FAILED'));
  // AM-4: a failed adoption after this process wrote its own record may leave the lock owned by this live worker. Exit non-zero;
  // systemd restarts the worker and the next start adopts the dead record.
  if(startupLock.failStop===true)throw Error('Storage lock adoption failed and this worker may still own the lock');
 }
 const ioIdentity=ioControls?await prepareCgroupIo(await currentCgroupGroup(),ioControls,'main',service.storageBudget):undefined;
 if(process.env.QUANT_HEALTH_DATABASE_URL)healthDb=new PostgresDatabase({connectionString:process.env.QUANT_HEALTH_DATABASE_URL,max:2});
 // A timed-out probe may finish later. Keep its read-only SQL outside the
 // scheduler transaction's AsyncLocalStorage client and stop later probe stages
 // through cooperative cancellation. Pool/server timeouts still bound DB work.
 const recoveryEnabled=!!process.env.QUANT_HEALTH_RECOVERY_FILE;
 assertQuantHealthRecoveryPool({recoveryEnabled,poolMax:db.pool.options.max});
 const researchProbeDb=recoveryEnabled?{query:(...args)=>db.pool.query(...args)}:db;
 const tradingProbeDb=healthDb?(recoveryEnabled?{query:(...args)=>healthDb.pool.query(...args)}:healthDb):researchProbeDb;
 const resourceHealth=createResourceHealth({db:researchProbeDb,tradingDb:tradingProbeDb,limits,probe:loopbackHealthProbe(process.env.QUANT_HEALTH_URL),storageRoot:process.env.QUANT_RESEARCH_DATASET_ROOT,ioControls,ioIdentity});
 // Opt-in until the operator has calibrated a reviewed recovery policy. Existing
 // V1 services retain their current thresholds and require no configuration edit.
 const health=process.env.QUANT_HEALTH_RECOVERY_FILE?
  createSchedulerHealth({probe:resourceHealth,policy:JSON.parse(await fs.readFile(process.env.QUANT_HEALTH_RECOVERY_FILE,'utf8'))}):resourceHealth;
 const dataService=new QuantDataService({pineService:service.pine,datasetStore:service.datasetStore.raw,enabled:true});
 const profileService=new QuantProfileService({pineService:service.pine,dataService,researchStore:service.datasetStore,enabled:true,capacityPolicy,profileV2Enabled,enrollmentEnabled});
 if(enrollmentEnabled)await profileService.ready();
 const preflightService=preflightEnabled?new QuantPreflightService({pineService:service.pine,dataService,
  stores:{raw:dataService.datasetStore,research:service.datasetStore},capacityPolicy,enabled:true}):undefined;
 if(preflightEnabled)await preflightService.ready();
 const fixedEvalService=fixedEvalEnabled?new QuantFixedEvalService({pineService:service.pine}):undefined;
 worker=new QuantResearchFoundationWorker({service,dataService,profileService,preflightService,fixedEvalService,health,ioControls,profileV2Enabled,capacityPolicy});
 if(profileV2Enabled)await wireQuantProfileV2({worker,db,capacityPolicy,recoveryPolicy,ioControls,health});
 if(qr3DriverEnabled)qr3Driver=new Qr3EvaluationDriver({fixedEvalService});
}else worker=new QuantResearchWorker({service});
worker.start();qr3Driver?.start();console.log('Dedicated PostgreSQL Quant research worker started');
let stopping=false;
async function stop(){if(stopping)return;stopping=true;await qr3Driver?.stop();await worker.stop();await healthDb?.close();await db.close();}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
// AM-4: an online lock break that fails while this worker may own the lock stops the worker with a non-zero exit.
setQuantIoFailStopHandler(()=>{process.exitCode=1;setTimeout(()=>process.exit(1),60000).unref();stop().catch(()=>process.exit(1));});
