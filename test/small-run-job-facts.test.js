// The two read-only SQL texts of the small research run and the parse of their rows. No database.
import test from 'node:test';
import assert from 'node:assert/strict';
import {COUNT_FACTS_FIELDS,COUNT_FACTS_SQL,JOB_FACTS_FIELDS,JOB_FACTS_SQL,parseCountFacts,
  parseJobFacts} from '../tools/small-run/job-facts.mjs';

const HASH=letter=>letter.repeat(64);
// A finished job as the driver returns it: numbers as text, booleans as booleans.
const row=(extra={})=>({job_status:'NO_VALID_CANDIDATE',phase:'COMPLETE',job_attempts:'1',evaluations:'21',
  job_diagnostic:null,contract_hash:HASH('a'),created_at:'1700000000000',updated_at:'1700000085364',
  deadline:'1700000900000',foundation_status:'SUCCEEDED',attempts:'1',used_ms:'84780',stop_reason:null,
  foundation_diagnostic:null,linked:true,link_equal:true,completion_reason:'NO_VALID_TRAIN_VALIDATION_CANDIDATE',
  candidate_count:'21',selected_dimensions:'3',covered_dimensions:'3',holdout_evaluated:'false',steps:'21',
  candidate_steps:'21',chunks:'22',chunks_without_step:'0',chunks_with_unit:'0',dataset_sha256:HASH('b'),
  raw_dataset_hash:HASH('c'),sidecar_sha256:HASH('d'),audit_queued:'1',audit_prepared:'1',audit_finished:'1',
  audit_cancelled:'0',first_step_at:'1700000005000',gap_min_ms:'700',gap_mid_ms:'800',gap_max_ms:'1200',...extra});
// A job that was just stored: no result, no binding row, no step.
const queued=()=>row({job_status:'QUEUED',phase:'CANDIDATES',job_attempts:'0',evaluations:'0',
  foundation_status:'QUEUED',attempts:'0',used_ms:'0',completion_reason:null,candidate_count:null,
  selected_dimensions:null,covered_dimensions:null,holdout_evaluated:null,steps:'0',candidate_steps:'0',chunks:'0',
  dataset_sha256:null,raw_dataset_hash:null,sidecar_sha256:null,audit_prepared:'0',audit_finished:'0',
  first_step_at:null,gap_min_ms:null,gap_mid_ms:null,gap_max_ms:null});

test('both SQL texts are one SELECT that writes nothing and names no owner',()=>{
  for(const sql of [JOB_FACTS_SQL,COUNT_FACTS_SQL]){
    assert.match(sql,/^SELECT /);
    assert.doesNotMatch(sql,/;|--|\/\*|`/);
    assert.doesNotMatch(sql,/\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|DROP|ALTER|CREATE|GRANT|LOCK|SET|COPY|CALL|SHARE)\b/i);
    assert.doesNotMatch(sql,/owner_id|pg_catalog\./);
  }
  assert.match(JOB_FACTS_SQL,/\nWHERE q\.idempotency_key=\$1\nORDER BY q\.created_at,q\.run_id\nLIMIT 2$/);
  assert.doesNotMatch(COUNT_FACTS_SQL,/\$\d/);
});

test('every column is named once and every bigint leaves the database as text',()=>{
  for(const name of JOB_FACTS_FIELDS)assert.match(JOB_FACTS_SQL,new RegExp('\\b'+name+'\\b'),name);
  for(const name of ['job_attempts','evaluations','created_at','updated_at','deadline','attempts','used_ms','steps',
    'candidate_steps','chunks','chunks_without_step','chunks_with_unit','audit_queued','audit_prepared','audit_finished',
    'audit_cancelled','first_step_at','gap_min_ms','gap_mid_ms','gap_max_ms'])
    assert.ok(JOB_FACTS_SQL.includes('::text AS '+name),name);
  assert.deepEqual([...COUNT_FACTS_SQL.matchAll(/::text AS (\w+)/g)].map(match=>match[1]),[...COUNT_FACTS_FIELDS]);
  assert.deepEqual(COUNT_FACTS_FIELDS,['quant_jobs','quant_foundation_owners','quant_foundation_jobs',
    'quant_research_foundation','quant_research_chunks','quant_job_steps','audit']);
  assert.deepEqual(Object.keys(row()),[...JOB_FACTS_FIELDS]);
});

test('no row is null, one row is frozen facts with numbers, two rows are ambiguous',()=>{
  assert.equal(parseJobFacts([]),null);
  const facts=parseJobFacts([row()]);
  assert.ok(Object.isFrozen(facts));
  assert.deepEqual(Object.keys(facts),[...JOB_FACTS_FIELDS]);
  assert.deepEqual([facts.evaluations,facts.used_ms,facts.gap_mid_ms,facts.candidate_count,facts.holdout_evaluated,
    facts.linked,facts.job_diagnostic,facts.stop_reason],[21,84780,800,21,false,true,null,null]);
  const fresh=parseJobFacts([queued()]);
  assert.deepEqual([fresh.steps,fresh.first_step_at,fresh.gap_max_ms,fresh.dataset_sha256,fresh.holdout_evaluated],
    [0,null,null,null,null]);
  const unlinked=parseJobFacts([{...queued(),linked:false,link_equal:false,foundation_status:null,attempts:null,
    used_ms:null}]);
  assert.deepEqual([unlinked.foundation_status,unlinked.attempts,unlinked.used_ms],[null,null,null]);
  assert.throws(()=>parseJobFacts([row(),row()]),{code:'JOB_FACTS_AMBIGUOUS'});
  // The check list of the release holds it after the profile enrollment extension.
  assert.equal(parseJobFacts([row({stop_reason:'PROFILE_COMPLETING'})]).stop_reason,'PROFILE_COMPLETING');
});

test('a row of another form is refused',()=>{
  for(const change of [{steps:21},{steps:'-1'},{steps:'1.5'},{steps:''},{steps:null},{created_at:'99999999999999999'},
    {created_at:'9999999999999999'},{job_status:'DONE'},{job_status:null},{phase:'X'},{stop_reason:'X'},
    {foundation_status:'X'},{linked:'t'},{link_equal:null},{holdout_evaluated:'yes'},{contract_hash:null},
    {contract_hash:'A'.repeat(64)},{raw_dataset_hash:'x'},{attempts:null},{used_ms:null},{foundation_status:null},
    {job_diagnostic:7}])
    assert.throws(()=>parseJobFacts([row(change)]),{code:'JOB_FACTS_INVALID'},JSON.stringify(change));
  const missing=row();
  delete missing.steps;
  for(const rows of [null,undefined,[null],[missing],[{...row(),run_id:'x'}],[{...missing,other:'1'}]])
    assert.throws(()=>parseJobFacts(rows),{code:'JOB_FACTS_INVALID'});
});

test('a diagnostic that is not a label is OTHER',()=>{
  const facts=parseJobFacts([row({job_diagnostic:'RESEARCH_INTERRUPTED',foundation_diagnostic:'at /srv/x.js:1',
    completion_reason:'x'.repeat(90)})]);
  assert.deepEqual([facts.job_diagnostic,facts.foundation_diagnostic,facts.completion_reason],
    ['RESEARCH_INTERRUPTED','OTHER','OTHER']);
  assert.equal(parseJobFacts([row({job_diagnostic:'A'.repeat(81)})]).job_diagnostic,'OTHER');
});

test('the counts are one row of seven whole numbers',()=>{
  const counts=Object.fromEntries(COUNT_FACTS_FIELDS.map((name,index)=>[name,String(index)]));
  const facts=parseCountFacts([counts]);
  assert.ok(Object.isFrozen(facts));
  assert.deepEqual(Object.values(facts),[0,1,2,3,4,5,6]);
  for(const rows of [[],[counts,counts],null,[{...counts,audit:'x'}],[{...counts,audit:1}],[{...counts,more:'1'}]])
    assert.throws(()=>parseCountFacts(rows),{code:'JOB_FACTS_INVALID'});
});
