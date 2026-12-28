# Small research run: request sheet and code contract

Status on 2026-12-28: **Nothing here is a permission.** The server tool, which includes the code contract of section 7, is built, tested and sealed locally. It has not run on a server. The owner has accepted the decisions that the README lists, except the evening. A value marked "proposed" comes from the plan and no numbered decision names it. Purpose, pass rule and owner decisions: [README.md](README.md). Failure cases: [recovery.md](recovery.md).

Short names: P2 = the source of release `e579635`; code places are paths in P2. Plan = the local plan of 2026-12-23, revision 2.1 (not tracked). S5 = [checkpoint of 2 October](../../STAGING_STEP5_CHECKPOINT_2026-10-02.md). QR = `src/postgres/quant-research.js`. QF = `src/postgres/quant-research-foundation.js`. SCH = `src/postgres/quant-foundation-scheduler.js`. C2 = `src/quant-research/research-contract-v2.js`. CT = `src/quant-research/contract.js`. ML = `scripts/enqueue-quant-profile-diagnostic.mjs`, the model script. PREP, RUN and ARCHIVE are the three steps of the README.

## 1. Fixed values of the request

| Value | Content | State and source |
| --- | --- | --- |
| Market | BINANCE BTCUSDT Spot, standard 1-minute bars, Paper only | QR:94-95; C2:21-28 |
| First bar (included) | 2026-09-27 17:31 UTC = `1790530260000` | decided, plan 4(b), decision 2 |
| Last bar (included) | 2026-10-01 09:00 UTC = `1790845200000` | decided, plan 4(b), decision 2 |
| Bars | 5,250, no gap | QR:124, 129 |
| Warm-up | 3,250 bars, as on 2 October | S5 "Declared run"; allowed 1,250 (5 x 250) to 5,000: QR:110-111 |
| Split after the warm-up | 1,200 search, 400 validation, 400 last part | 60/20/20 rule: C2:66 |
| Budget | 21 candidates: the baseline plus two neighbours for each of ten inputs | proposed, plan 4(c); CT:80-86 |
| Largest number of evaluations | 46 = 21 + 2 x 10 + 2 + 3 | C2:67 |
| Seed | `20261002`, the seed of 2 October | fixed on 2026-12-22; plan 4(c) says only "fixed seed"; S5 "Declared run" |
| Deadline | 900 s after the submit | proposed, plan 4(c); largest allowed value: QR:114 |
| Executor mode | FOUNDATION, contract version `ql3a-research-job-v2` | QR:56-61, 134; C2:12 |
| Bot and deployment | the Bot and the READY setup of the 2 October run that ended | decided, plan 4(c), decision 3 |

1. With a warm-up of 3,250 bars, 5,250 bars are the exact minimum, because at least 2,000 bars must follow the warm-up (QR:129). One missing bar is a refusal.
2. The run of 2 October searched up to 2026-10-01 20:20 UTC (plan 4(b); S5: 3,250 + 2,010 + 670 bars from the same first bar). So these dates use 0 new days and open no unseen test data. The result can never support a Bot package.
3. The baseline and its 20 neighbours fill all 21 places, so the seed adds no candidate here (CT:80-95; S5 "Declared run": 21 candidates cover all ten inputs). It is still part of the contract hash, so it must be fixed.

## 2. The ten inputs

These are the approved ranges of the lock `9db0f7723ecff6d05ce9c618b1a5798039d2081c83c698a8b3c9c51f3a1cb184`. Source: [approved input lock](../../evidence/QL_3A_APPROVED_INPUT_LOCK_2026-09-27.json) and [durable jobs](../../QL_3A_DURABLE_JOBS.md). The run of 2 October used the approved lock (S5 "Declared run" and "Declared run result"). The later local lock with `minRiskATRInput` is not used.

| Slot | Input | Smallest | Largest | Step |
| ---: | --- | ---: | ---: | ---: |
| 3 | `emaFastInput` | 30 | 70 | 10 |
| 4 | `emaSlowInput` | 150 | 250 | 25 |
| 5 | `atrLenInput` | 10 | 20 | 2 |
| 6 | `stFactorInput` | 2.4 | 4.0 | 0.4 |
| 7 | `zoneAtrMultInput` | 0.75 | 1.55 | 0.2 |
| 8 | `setupExpiryInput` | 24 | 72 | 12 |
| 9 | `cooldownInput` | 4 | 12 | 2 |
| 10 | `confirmLookback` | 3 | 7 | 1 |
| Bridge | `atr_multiplier` | 40 | 80 | 10 |
| Bridge | `rr` | 1 | 2 | 0.25 |

## 3. The stored run that gives the private values

The tool rebuilds the request on the server from one stored run. The Bot, the deployment, the owner, the script and the setup values never leave the server. The caller passes only this selector:

| Field | Value | Source |
| --- | --- | --- |
| Status | `NO_VALID_CANDIDATE` | S5 "Declared run result". The same request had failed once before on that day, so the status is part of the selector (S5 "First submission") |
| Range, warm-up, budget, seed | `1790530260000` to `1790926200000` (2026-10-02 07:30 UTC), 3,250, 21, `20261002` | S5 "Declared run" |
| Script hash | `0be2c64c85ea2c7ef15b00b3bc1d73df1b9ee140398ef2a23a7858209999f01a` | CT:4 |
| Input lock hash | the hash of section 2 | the evidence file of section 2 |
| Stored contract hash | read on the staging research page on 2026-12-22, where the page showed it as verified; the value stays in the local plan record. The caller passes it as `template.contract_hash` and the server program compares it | not in a tracked file |

The new run ends at another time, so it can never fit this selector.

## 4. Hashes and who fills them

| Hash | First known | Used by |
| --- | --- | --- |
| Engine hash | before the seal, from the byte-checked checkout (plan section 5, check 8) | PLAN, SUBMIT |
| Contract hash | PREP. Two PLANs must give the same value (plan section 5, check 7) | the sealed fill step writes it into RUN; every PLAN of RUN, SUBMIT, READ and CANCEL |
| Bar hashes | PREP | the server tool compares them with the output of each PLAN of RUN |

The contract holds no time of the submit and no request key, so the hash is the same each time while Bot, policy, capital, bars and release stay the same (C2:41-42; QR:134-137).

The contract hash also does **not** cover the deadline of the job, because the contract does not store it (C2:178-181). So the program checks the deadline separately: the input rule passes only 900 s (C2), and the read back of a new job checks the three stored values (C5 step 7).

## 5. The one request key

1. The sealed tool holds one request key for the whole run: 8 to 128 letters, digits, `_` or `-` (QR:74).
2. PREP and RUN use the same key. PLAN refuses if a job with this key exists.
3. After a lost answer the tool reads this same key. A second key is never made, by nobody and for no reason.
4. The same key with the same body gives the old job. The same key with another body gives `IDEMPOTENCY_CONFLICT` (QR:82-84). The database also refuses a second row (`src/postgres/quant-research-schema.sql:12`).

## 6. Basis of the lock and retry rule

| Fact | Source |
| --- | --- |
| `enqueue` and `get` open no transaction. They use the transaction of the caller. A normal return commits, a thrown error rolls back | QR:68-169, 189-208; `src/postgres/db.js:89-106` |
| `LOCK TABLE` takes no snapshot. A SERIALIZABLE snapshot starts at the first query after it, so it holds every change of an earlier lock holder. The product and the model script use this form | SCH:280-286; ML:261-264 |
| The live worker holds the scheduler row during each health probe. The table lock must wait for it, so SQLSTATE 55P03 after 1 s is normal | SCH:149-161, 204-218; ML:60-65 |
| Every lock wait of PLAN, SUBMIT and CANCEL lies before the commit. So 55P03 proves that this attempt wrote nothing | `src/postgres/db.js:98-104` |
| The page server repeats 40001 and 40P01 at most twice and never repeats 55P03. The 500 ms and 30 s or 120 s rule is new for this tool | `src/postgres/request-dispatch.js:17-23, 86-89`; plan 4(a) |
| An old session that still waits for its commit holds the table lock. The server ends it after 20 s without a statement. So a later read that gets the lock sees the final state | `src/postgres/db.js:45-46` |
| Lost maintenance lock: the product helper ends the process with code 1 and prints no result line | `src/postgres/db.js:12, 111-123` |

## 7. Code contract

**C1 Form.** `tools/small-run/request.mjs` builds the input from the fixed values of this sheet. `tools/small-run/submit-source.mjs` exports two texts: `SMALL_RUN_LIBRARY` (functions, no main call, for package 4) and `SMALL_RUN_PROGRAM` (library plus main). The server tool sends the program to `node --input-type=module - <input>`, working directory = release folder, environment = the one RUN gives the worker. PREP and RUN part 1 run before the worker has its new settings, so they pass the same planned values in the process environment only and write no setting. The database role, the dataset root and the limits file are those of the research worker. All other values also come from its server files, because the risk defaults of the release are read from the environment and can fill missing fields of a saved policy. The package that builds PREP tests this case. Static imports: node built-ins only. Release modules: only `await import('./src/...')` inside main, after the reporter (C9) is active, because a failed static import ends node without a line. The test runs the same text in the same way against P2. `buildSmallRunProgram({testSourceHash})` may set one constant, the accepted script hash, because P2 refuses a synthetic script. The production text holds `null` there; no input and no setting can change it.

**C2 Input.** One JSON text in `process.argv[2]`, at most 4,096 bytes, exact keys, no private value.
- `mode`: `PLAN`, `SUBMIT`, `READ`, `CANCEL`. `request_key`: `^[A-Za-z0-9_-]{8,128}$`.
- `contract_hash`: 64 hex; null only for PLAN in PREP.
- PLAN and SUBMIT also: `engine_hash`; `template` {start_time, end_time, warmup_bars, budget, seed, source_hash, input_lock_hash, contract_hash or null}; `request` {start_time, end_time, warmup_bars, budget, seed, deadline_seconds}. `deadline_seconds` must be 900; every other value is `SMALL_RUN_INPUT_INVALID`.

**C3 Open.** Need `PINE_BRIDGE_ENV=staging`, `PAPER_TRADING=true`, `QUANT_RESEARCH_ENABLED=1`, `QUANT_RESEARCH_FOUNDATION_ENABLED=1` and values for `DATABASE_URL`, `QUANT_STORAGE_LIMITS_FILE`, `QUANT_RESEARCH_DATASET_ROOT`. Then `PostgresDatabase`, `runtimeLock()`, `verifySchema()`, the 14 tables of the program present, `QuantResearchService({pineService, foundation:true})` as in `quant-research-main.js:42-46`. PLAN, SUBMIT: `engineHash(true)` equals `engine_hash`. `PG_POOL_SIZE` below 2 is `SMALL_RUN_ENVIRONMENT`; a held maintenance lock is `SMALL_RUN_MAINTENANCE`.

Database role: the runtime role of the research worker, not the schema owner (P2 `scripts/grant-postgres-runtime.sql:4-5`). It needs the rights of that script: SELECT, INSERT and UPDATE on the tables of the path (UPDATE also carries the table lock and `FOR UPDATE` / `FOR SHARE`), SELECT on `schema_version`, `pine_market_bars` and `pine_bridge_evidence`, and USAGE on the sequences. PREP has no separate read of the rights. GATE_RUN_FIT proves the reads, and PLAN_1 proves the write rights in a transaction that is rolled back. A missing right shows as `SMALL_RUN_FAILED` with `sqlstate` 42501.

**C4 Template and body.** Select `quant_jobs` rows: status `NO_VALID_CANDIDATE`, contract version `ql3a-research-job-v2`, and `dataset`, `plan.requested_budget`, `plan.seed`, `source_hash` equal to `template`. None: `SMALL_RUN_TEMPLATE_NOT_FOUND`. More than one: `SMALL_RUN_TEMPLATE_AMBIGUOUS`; never take the newest. `hash(canonical(contract))` must equal the stored hash and, if given, `template.contract_hash`: `SMALL_RUN_TEMPLATE_INVALID`. Other lock hash: `SMALL_RUN_INPUT_LOCK_MISMATCH`. Body: `bot_id`, `deployment_id`; `parameter_slots` from `input_lock.selection.bindings` as {slot, input_id, min, max, step} of `search_domain`; `bridge_domains` from `input_lock.domains` (min = first, max = last, step = second minus first, Decimal); dataset, budget, seed, deadline of `request`; no `contract_version`. Owner = `owner_id` of the row.

**C5 PLAN and SUBMIT.** `db.transaction(fn,{isolation:'SERIALIZABLE'})`, never inside another transaction: the database layer would then open no transaction of its own (`src/postgres/db.js:89-91`), so the program refuses with `SMALL_RUN_FAILED`. Order:
1. `SET LOCAL lock_timeout='1000ms'`.
2. `LOCK TABLE quant_foundation_scheduler IN EXCLUSIVE MODE`.
3. Read rows with this key. PLAN: any row = `SMALL_RUN_KEY_USED`. SUBMIT: one row = go to 5; more = `SMALL_RUN_KEY_AMBIGUOUS`.
4. Idle gate: no `quant_jobs` row QUEUED or RUNNING; no `quant_foundation_jobs` row QUEUED, PAUSED, RUNNING or STOPPING; no launch other than STOP_PROVEN; no ledger operation other than SETTLED or CRASHED. Else `SMALL_RUN_NOT_IDLE`.
5. Template and body (C4).
6. The real `enqueue(owner, body, request_key)`.
7. Read back by run id: job, foundation and link row. `hash(canonical(contract))` equals the stored hash; lock hash equals the template; new job is QUEUED. For a new job, the deadline is checked separately from the contract hash: job `deadline` minus `created_at` is 900,000 ms, foundation `deadline_at` equals the job `deadline`, and `budget.max_runtime_ms` of the foundation request is 900,000, else `SMALL_RUN_FAILED`. `contract_hash` given and different: `SMALL_RUN_CONTRACT_HASH_MISMATCH`.
8. PLAN: keep the contract in memory, then `throw PLAN_ROLLBACK` as last statement, without a condition. SUBMIT: set phase COMMITTING, return.

PLAN succeeds only if this same error object comes back. A normal return is `SMALL_RUN_ROLLBACK_MISSING`, exit 3. A throw in 1 to 7 writes nothing. SUBMIT with a used key returns the old job (`EXISTING`), or `IDEMPOTENCY_CONFLICT`, and writes nothing.

`EXISTING` has `ok` true and exit 0, also for a job that already ended. RUN accepts only `SUBMITTED`, so it checks `outcome` and `job_status`, not the exit code alone. `EXISTING` at the first SUBMIT means that another writer used the key: it is a stop. Read the job, submit nothing, then ARCHIVE.

SUBMIT reads no bar. The contract holds the stored bar hashes, so a bar that changes between PLAN and SUBMIT while its `content_hash` stays is not seen by SUBMIT; only the bar check of the worker sees it, during the job. RUN therefore makes its PLAN (C6, with the bar check) directly before SUBMIT and keeps the gap short. The run record states this gap in seconds.

**C6 PLAN proof.** Before and after C5, in own READ ONLY transactions: row counts of `quant_jobs`, `quant_foundation_owners`, `quant_foundation_jobs`, `quant_research_foundation`, `quant_research_chunks`, `quant_job_steps`, and of `audit` only events `quant.research.%`. Different: `SMALL_RUN_COUNTS_CHANGED`, exit 3. Bar check in the second one, after the rollback, so no lock is held: pages of 1,000, all tests of `quant-research-foundation.js:235-257` against the contract in memory: order, gap, profile, hash of each bar, `validateBar`, price step, quantity step, count, `contentDigest(rows)` equals `content_digest`, then `dataset_sha256`.
`planSmallRun(input, deps)` returns `{report, held}`; `deps` comes from `openSmallRun()` (C3). `held` = {contract, contract_hash, dataset_sha256, first_block}; `first_block` = first 1,000 bars as {time, open, high, low, close, volume, atr14}, the worker form. Only `report` is printed. `held` never goes to output, file or log; it is null after a refusal.

**C7 Retry.** Each try is a new transaction. 55P03: wait 500 ms, try again, for at most 30 s in all (CANCEL 120 s), then `SMALL_RUN_LOCK_TIMEOUT`. 40001 and 40P01, also at COMMIT: at most two retries in all. Any other error stops.

**C8 Lost answer, READ, CANCEL.**
- An error in phase COMMITTING other than 40001 or 40P01 is a lost answer. Never submit again. New transaction, steps 1 and 2 (they wait for the old session), then read this key. Found with the pinned hash and the run id of this call: `SUBMITTED`. Found with the pinned hash, but the job existed before or has another run id: `EXISTING`. Both carry `confirmed_by_read:true`. Not found: `SMALL_RUN_NOT_STORED`, exit 2. Not readable: `SMALL_RUN_OUTCOME_UNKNOWN`, exit 3.
- READ does this same read in a new process: `FOUND`, or `SMALL_RUN_JOB_NOT_FOUND` with exit 2; every other end is exit 3. After SUBMIT the caller uses READ for exit 3, any other code, or no valid line. It never repeats SUBMIT.
- CANCEL: SERIALIZABLE, steps 1 and 2, find the job by key and hash, `get(owner, run_id, true)`, commit. A lost answer: once more (a final job is not changed). Then read both rows each second, without a lock, for at most 120 s. Final = job status in `TERMINAL` and foundation row CANCELLED or SUCCEEDED: `CANCELLED` or `ALREADY_FINAL`. Else `SMALL_RUN_CANCEL_NOT_FINAL`, exit 3.
- Whole process: PLAN 90 s, SUBMIT 120 s, READ 60 s, CANCEL 300 s, then `SMALL_RUN_TIME_LIMIT`.

**C9 Output.** One canonical JSON line, always the same keys: version, ok, mode, outcome, refusal, sqlstate, contract_hash, engine_hash, input_lock_hash, run_id (null for PLAN), job_status, foundation_status, confirmed_by_read, counts_before, counts_after, bars {count, first_time, last_time, gaps, content_digest, dataset_sha256, hashes_equal, steps_equal}, retries {lock, serialization}, elapsed_ms. No path, host, address, SQL, private value or error text. `sqlstate` only for a server fault. The reporter handles `uncaughtException`, `unhandledRejection` and `exit`: if no line was written, it writes one with `fs.writeSync(1)` and sets the exit code. Exit 0 = ok. 2 = refused, this call wrote nothing. 3 = unknown or not final (also every fault in phase COMMITTING).

**C10 Refusals.** A code of the program passes. A code of the product passes if it is a coded refusal as in the model script (ML:99-103): it matches `^[A-Z][A-Z0-9_]{2,80}$` and carries an integer status. All else, driver and system errors included, is `SMALL_RUN_FAILED`. The table names the expected cases; it is not the whole list.

| Case | Code |
| --- | --- |
| Bot not READY; Bot or owner not active | `RESEARCH_DEPLOYMENT_NOT_READY`; `NOT_FOUND` |
| Membership; policy | `STALE_MEMBERSHIP`; `STALE_POLICY` |
| Capital changed, or a new funding row; no capital | `STALE_CAPITAL`; `RESEARCH_CAPITAL_REQUIRED` |
| Missing bar; bad bar or bar hash | `INSUFFICIENT_OR_GAPPED_RESEARCH_DATASET`; `VERIFIED_MARKET_DATA_REQUIRED` |
| Bars changed after the contract; wrong step | `RESEARCH_DATASET_CHANGED`; `MARKET_METADATA_MISMATCH` |
| Wrong mode; wrong storage owner | `RESEARCH_EXECUTOR_MODE_MISMATCH`; `STORAGE_DATABASE_BINDING_MISMATCH` |
| Open job of any kind; held lock | `SMALL_RUN_NOT_IDLE`; `SMALL_RUN_LOCK_TIMEOUT` |
| Bad input; settings; tables; engine | `SMALL_RUN_INPUT_INVALID`; `SMALL_RUN_ENVIRONMENT`; `SMALL_RUN_SCHEMA_REQUIRED`; `SMALL_RUN_ENGINE_HASH_MISMATCH` |
| Maintenance lock held by another process | `SMALL_RUN_MAINTENANCE` |

**C11 Writes.** No mode writes a file or changes `quant_foundation_scheduler`.

| Table | PLAN | SUBMIT, new job | CANCEL, open job |
| --- | --- | --- | --- |
| `quant_jobs`, `quant_foundation_jobs` | 1 each, rolled back | +1 each | 1 update each |
| `quant_research_foundation` | 1, rolled back | +1 | - |
| `quant_foundation_owners` | 0 or 1, rolled back | +0 or +1 | - |
| `audit` | 1, rolled back | +1 queued | +1 cancelled |

READ, a repeated SUBMIT and CANCEL of a final job write nothing. Each PLAN try that reaches the audit insert uses one number of the `audit.id` sequence for good; no other sequence is used (job ids are UUIDs).

**C12 Tests.** Real PostgreSQL, synthetic bars, P2: every refusal of C10; two PLANs give one hash; a live worker with a 3 s health probe, where PLAN, SUBMIT and CANCEL succeed with one job; a wrong hash changes no count; a lost answer at COMMIT; a repeated SUBMIT; no private value in the output. The program runs as the runtime role that the grant script of P2 sets up.

Not covered by the local tests: the stored run of the server was written by an older release. The test run is written by P2 itself, so the first PREP is the first proof that the program can rebuild a request from the older row.

## 8. Answers of the start test

The start test (package 4, `tools/small-run/start-test-source.mjs`, design in [linux-rehearsal.md](linux-rehearsal.md), section 4) prints one JSON line. The caller reads the exit first, then `refusal`.

Its input is the PLAN input. It may hold one more key, `kept`, for the leftovers that stopped jobs may keep in the storage folder:

```json
"kept": {"locks": 0, "temps": 0, "records": 0, "pendingBytes": 0}
```

| Count | Range | What it counts |
| --- | --- | --- |
| `locks` | 0 to 2 | folders `.storage-lock.new-<uuid>` and `.storage-lock.old-<uuid>` |
| `temps` | 0 to 2 | temporary record names `<uuid>.json.tmp` in the record folder; `locks` and `temps` together are at most 2 |
| `records` | 0 to 4 | all other records of the record folder |
| `pendingBytes` | 0 to 268435456 | the bytes in all pending folders together |

`kept` is closed: it holds exactly these four whole numbers, else the refusal is `SMALL_RUN_INPUT_INVALID`. The whole input still has at most 4,096 bytes. Only the start test knows the key; PLAN, SUBMIT, READ and CANCEL refuse it. With `kept` each count must fit exactly, else the refusal is `SMALL_RUN_START_NOT_CLEAN`. Without `kept` there is no crash lock folder, no temporary record and no byte in a pending folder, and the number of records is free. A held lock `.storage-lock` always refuses. A pending entry that is a file, such as `.pending-atr14-<uuid>.json`, also always refuses, with or without `kept`.

`pendingBytes` is the sum of the sizes of the files in the pending folders. The sizes of the folders themselves are not counted. In the output, `locks_after` counts every name that begins with `.storage-lock`, so it counts the kept crash folders too. There is no `locks_before`. After a good run it equals `kept.locks`, which may be above 0.

| Exit | `outcome` | `refusal` | Meaning for the caller |
| --- | --- | --- | --- |
| 0 | `STARTED` | none | three tries ran, both time bars were met, nothing stayed |
| 2 | `REFUSED` | a refusal of PLAN (C10), `SMALL_RUN_INPUT_INVALID` | no process was started |
| 2 | `REFUSED` | `SMALL_RUN_START_ENVIRONMENT`, `_NOT_CLEAN` | no process was started; the settings, the owner of the storage folder or the clean start did not fit |
| 2 | `REFUSED` | `SMALL_RUN_START_STORAGE`, `_GATE`, `_PROCESS`, `_RESPONSE`, `_READY_SLOW`, `_BLOCK_SLOW` | the test failed or was too slow; the end check found nothing left |
| 3 | `UNKNOWN` | `SMALL_RUN_START_STOP_UNPROVEN`, `_CLEANUP`, `_LEFTOVER`, `_INTERRUPTED`, `SMALL_RUN_TIME_LIMIT`, `SMALL_RUN_FAILED` | something may be left; the message ends. `_LEFTOVER` with an empty list of tries: no process ran; the state before was not clean, could not be read, or changed. An empty list with `_INTERRUPTED` or `SMALL_RUN_TIME_LIMIT` does not prove that no process ran |
| 3 | `UNKNOWN` | `SMALL_RUN_ROLLBACK_MISSING`, `SMALL_RUN_COUNTS_CHANGED` | PLAN did not prove its rollback; no evaluator process was started, but a job row may exist; the message ends; read the key |

`SMALL_RUN_FAILED` has exit 2 from PLAN and exit 3 from the start test. `SMALL_RUN_START_INTERRUPTED` stands for a signal, a lost database lock or an error outside the test.

The outer limit is at least 320 s. After a signal the caller waits at least 60 s before it kills. Any exit other than 0, 2 or 3, no line, or more than one line counts as exit 3.

The end check does not look for Python cache files. So the caller compares SHA-256, owner and mode of the start file with the expected file directly before the start test, and counts cache folders of the release before and after.
