// The two read-only SQL texts of one small research run and the parse of their rows. Pure code: no import, no
// driver, no file. Design: docs/design/small-research-run/linux-rehearsal.md. Nothing here is a permission.
//
// The caller opens the transaction with SET TRANSACTION READ ONLY and its own lock_timeout. No owner id, run id,
// job id or unit name is selected. Every whole number comes as text and is parsed here.

/** One row for each job that holds the request key ($1), with its foundation row, rows and audit counts. */
export const JOB_FACTS_SQL=[
 "SELECT q.status AS job_status,q.phase AS phase,q.attempt::text AS job_attempts,",
 " q.evaluations_started::text AS evaluations,q.diagnostic AS job_diagnostic,q.contract_hash AS contract_hash,",
 " q.created_at::text AS created_at,q.updated_at::text AS updated_at,q.deadline::text AS deadline,",
 " f.status AS foundation_status,f.attempts::text AS attempts,f.runtime_used_ms::text AS used_ms,",
 " f.stop_reason AS stop_reason,f.diagnostic AS foundation_diagnostic,",
 " (r.run_id IS NOT NULL) AS linked,COALESCE(r.contract_hash=q.contract_hash,FALSE) AS link_equal,",
 " q.result->>'completion_reason' AS completion_reason,q.result->>'candidate_count' AS candidate_count,",
 " q.result->>'selected_dimensions' AS selected_dimensions,q.result->>'covered_dimensions' AS covered_dimensions,",
 " q.result->>'holdout_evaluated' AS holdout_evaluated,",
 " s.steps,s.candidate_steps,h.chunks,h.chunks_without_step,h.chunks_with_unit,",
 " b.parameters->>'dataset_sha256' AS dataset_sha256,",
 " b.parameters#>>'{references,raw,dataset_id}' AS raw_dataset_hash,",
 " b.parameters#>>'{references,sidecar,sha256}' AS sidecar_sha256,",
 " a.audit_queued,a.audit_prepared,a.audit_finished,a.audit_cancelled,",
 " s.first_step_at,s.gap_min_ms,s.gap_mid_ms,s.gap_max_ms",
 "FROM quant_jobs q",
 "LEFT JOIN quant_research_foundation r ON r.run_id=q.run_id",
 "LEFT JOIN quant_foundation_jobs f ON f.job_id=r.job_id",
 "LEFT JOIN quant_research_chunks b ON b.run_id=q.run_id AND b.step_id='prepare:dataset'",
 "LEFT JOIN LATERAL (",
 " SELECT count(*)::text AS steps,(count(*) FILTER (WHERE x.kind='CANDIDATE'))::text AS candidate_steps,",
 "  min(x.completed_at)::text AS first_step_at,min(x.gap)::text AS gap_min_ms,",
 "  (percentile_disc(0.5) WITHIN GROUP (ORDER BY x.gap))::text AS gap_mid_ms,max(x.gap)::text AS gap_max_ms",
 " FROM (SELECT t.kind,t.completed_at,",
 "   t.completed_at-lag(t.completed_at) OVER (ORDER BY t.completed_at,t.step_id) AS gap",
 "  FROM quant_job_steps t WHERE t.run_id=q.run_id) x",
 ") s ON TRUE",
 "LEFT JOIN LATERAL (",
 " SELECT count(*)::text AS chunks,",
 "  (count(*) FILTER (WHERE c.step_id<>'prepare:dataset' AND d.step_id IS NULL))::text AS chunks_without_step,",
 "  (count(*) FILTER (WHERE c.unit_name IS NOT NULL OR c.unit_token IS NOT NULL))::text AS chunks_with_unit",
 " FROM quant_research_chunks c",
 " LEFT JOIN quant_job_steps d ON d.run_id=c.run_id AND d.step_id=c.step_id",
 " WHERE c.run_id=q.run_id",
 ") h ON TRUE",
 "LEFT JOIN LATERAL (",
 " SELECT (count(*) FILTER (WHERE e.event='quant.research.queued'))::text AS audit_queued,",
 "  (count(*) FILTER (WHERE e.event='quant.research.prepared'))::text AS audit_prepared,",
 "  (count(*) FILTER (WHERE e.event='quant.research.finished'))::text AS audit_finished,",
 "  (count(*) FILTER (WHERE e.event='quant.research.cancelled'))::text AS audit_cancelled",
 " FROM audit e WHERE e.trade_id=q.run_id AND e.event LIKE 'quant.research.%'",
 ") a ON TRUE",
 "WHERE q.idempotency_key=$1",
 "ORDER BY q.created_at,q.run_id",
 "LIMIT 2"
].join('\n');

/** The seven row counts that SUBMIT compares, as one row. */
export const COUNT_FACTS_SQL=[
 "SELECT (SELECT count(*) FROM quant_jobs)::text AS quant_jobs,",
 " (SELECT count(*) FROM quant_foundation_owners)::text AS quant_foundation_owners,",
 " (SELECT count(*) FROM quant_foundation_jobs)::text AS quant_foundation_jobs,",
 " (SELECT count(*) FROM quant_research_foundation)::text AS quant_research_foundation,",
 " (SELECT count(*) FROM quant_research_chunks)::text AS quant_research_chunks,",
 " (SELECT count(*) FROM quant_job_steps)::text AS quant_job_steps,",
 " (SELECT count(*) FROM audit WHERE event LIKE 'quant.research.%')::text AS audit"
].join('\n');

// The form of each column of JOB_FACTS_SQL, in the order of the columns.
const JOB_FACTS_FORMS=Object.freeze({
 job_status:['QUEUED','RUNNING','SUCCEEDED','NO_VALID_CANDIDATE','FAILED','CANCELLED','TIMED_OUT'],
 phase:['CANDIDATES','PREPARE','CANDIDATE','SENSITIVITY','STRESS','HOLDOUT','COMPLETE'],
 job_attempts:'number',evaluations:'number',job_diagnostic:'label',contract_hash:'hash',created_at:'number',
 updated_at:'number',deadline:'number',
 foundation_status:['QUEUED','RUNNING','PAUSED','STOPPING','CANCELLED','SUCCEEDED',null],
 attempts:'number?',used_ms:'number?',
 // PROFILE_COMPLETING is in the check list of the release after the profile enrollment extension
 // (quant-profile-enrollment-schema.sql:32-33).
 stop_reason:['LEASE_EXPIRED','CANCELLED','RUNTIME_EXCEEDED','HEALTH_UNAVAILABLE','PROFILE_COMPLETING',null],
 foundation_diagnostic:'label',linked:'boolean',link_equal:'boolean',completion_reason:'label',
 candidate_count:'number?',selected_dimensions:'number?',covered_dimensions:'number?',holdout_evaluated:'flag',
 steps:'number',candidate_steps:'number',chunks:'number',chunks_without_step:'number',chunks_with_unit:'number',
 dataset_sha256:'hash?',raw_dataset_hash:'hash?',sidecar_sha256:'hash?',
 audit_queued:'number',audit_prepared:'number',audit_finished:'number',audit_cancelled:'number',
 first_step_at:'number?',gap_min_ms:'number?',gap_mid_ms:'number?',gap_max_ms:'number?'
});

export const JOB_FACTS_FIELDS=Object.freeze(Object.keys(JOB_FACTS_FORMS));

export const COUNT_FACTS_FIELDS=Object.freeze(['quant_jobs','quant_foundation_owners','quant_foundation_jobs',
 'quant_research_foundation','quant_research_chunks','quant_job_steps','audit']);

function factsFault(code){
 throw Object.assign(new Error(code),{code});
}

function factsValue(form,value){
 if(Array.isArray(form))return form.includes(value)?value:factsFault('JOB_FACTS_INVALID');
 if(value===null&&(form.endsWith('?')||form==='label'||form==='flag'))return null;
 if(form==='boolean'&&typeof value==='boolean')return value;
 if(typeof value!=='string')return factsFault('JOB_FACTS_INVALID');
 if(form==='label')return /^[A-Z][A-Z0-9_]{0,79}$/.test(value)?value:'OTHER';
 if(form==='flag'&&(value==='true'||value==='false'))return value==='true';
 if(form.startsWith('hash')&&/^[a-f0-9]{64}$/.test(value))return value;
 if(form.startsWith('number')&&/^\d{1,16}$/.test(value)&&Number.isSafeInteger(Number(value)))return Number(value);
 return factsFault('JOB_FACTS_INVALID');
}

// A row holds exactly the named columns.
function factsColumns(row,fields){
 if(row===null||typeof row!=='object'||Object.keys(row).length!==fields.length||
  !fields.every(name=>Object.hasOwn(row,name)))factsFault('JOB_FACTS_INVALID');
}

/** The rows of JOB_FACTS_SQL: null without a job, else the frozen facts with the names of the columns. */
export function parseJobFacts(rows){
 if(!Array.isArray(rows))factsFault('JOB_FACTS_INVALID');
 if(rows.length>1)factsFault('JOB_FACTS_AMBIGUOUS');
 if(!rows.length)return null;
 factsColumns(rows[0],JOB_FACTS_FIELDS);
 const facts=Object.fromEntries(JOB_FACTS_FIELDS.map(name=>[name,factsValue(JOB_FACTS_FORMS[name],rows[0][name])]));
 // A linked job has the values of its foundation row.
 if(facts.linked&&[facts.foundation_status,facts.attempts,facts.used_ms].includes(null))
  factsFault('JOB_FACTS_INVALID');
 return Object.freeze(facts);
}

/** The one row of COUNT_FACTS_SQL as frozen numbers. */
export function parseCountFacts(rows){
 if(!Array.isArray(rows)||rows.length!==1)factsFault('JOB_FACTS_INVALID');
 factsColumns(rows[0],COUNT_FACTS_FIELDS);
 return Object.freeze(Object.fromEntries(COUNT_FACTS_FIELDS.map(name=>[name,factsValue('number',rows[0][name])])));
}
