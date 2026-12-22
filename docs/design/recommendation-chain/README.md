# Recommendation chain: rules between a stored result and a READY package

Status: **PROPOSED; NOT ADOPTED; NOTHING IS WIRED**. Revision 3 of 2026-12-22 (UTC), after three independent reviews, for Root. Role: architecture auditor as author.

A research run ends with a stored result. Five checks between that result and a READY package have no exact text today. This paper gives the text and describes one small pure module, `src/quant-library/episode-gate.js`. No file in `src/quant-library/`, `src/quant-research/` or `src/postgres/` imports it. `EPISODE_GATE_VERSION` stays null in `src/quant-library/package-gates.js` until a later release decision of the owner. This paper gives no approval and asks for none.

Short names: CT = `docs/QL_4B_4C_QUALIFIED_PACKAGE_CONTRACT.md`. RM = `docs/ROADMAP.md`. F3 = `docs/F09_03_REVIEW_IMPORT_HANDOFF_CONTRACT.md`. RC-note = `docs/design/f09-recommendation-contract/README.md`. TR = `docs/design/f09-trace-repro/JUDGEMENT.md`. PG = `src/quant-library/package-gates.js`. SQL = `src/postgres/best-inputs-package-schema.sql`. Plan = the finish plan of 2026-12-22, a local paper that is not tracked. Python files are in `quant_lab/src/robot_quant/`. "RC-n" and "OD-n" are rows of CT section 10. **(new)** marks a rule that no accepted contract holds yet. **(E)** marks a change in a file of the engine file lists (`src/quant-research/runtime-engine-files.js`): it needs the engine release plan and the owner's GO (RC-35).

## 1. State of the code on the day of this draft

| Link | State | Place |
| --- | --- | --- |
| Round trip gate | Missing. Every package that is not a labelled fixture fails B0 with `BI_EPISODE_GATE_UNAVAILABLE` | PG:57-58, 364; CT:263, 813-815 |
| Capability | Admission of a v3 run asks a reader. Production has no reader, so every v3 run is refused | `src/postgres/quant-research.js:42-44, 62-67` |
| Last gate | Library gate G8 always fails | `src/quant-library/derive.js:298` |
| Run form | The legacy form v3 exists as a fixture path only: one engineering scope, one fixture policy version | `src/quant-research/research-contract-v3.js:9-17, 48, 93` |
| Success path | Not possible for any record today | the four rows above |

## 2. Point 1: the round trip rule ("episode gate")

### 2.1 What a round trip is

The contract asks for "at least 5 flat-to-flat episodes per partition" (CT:263; OD-4 at CT:696) and for "completed flat-to-flat episodes" (RM:1724). Here, round trip and episode mean the same.

- A round trip **opens** with the first filled BUY while the position is zero.
- It **closes** with the filled EXIT that makes the position zero again. The engine uses the same moment: it resets the loss of the trip when the quantity is zero (`bridge_paper.py:184-186`).
- Everything between these two rows belongs to the same trip: more BUYs, and EXITs that leave a rest.
- A closed trade is not a round trip. The engine records one closed trade for each EXIT fill (`ql3a.py:106-111`). Three BUYs with three EXITs can be one round trip. RM:1723: allocations are not independent episodes.

### 2.2 Which rows are counted (new)

Of the trades, the stored result holds counts and metrics, not rows. The rows exist after the trace reproduction, which replays the selected candidate once from the end of the warm-up to the end of the final test part (RC-38, CT:769). The gate reads two of its tables (`src/quant-library/trace-reproduction.js:32-35`):

1. `decisions`: the rows with `outcome = FILLED`, in recorded order. They give the event, the entry reference and the quantity.
2. `equity`: one row for each fill, in the same order, with the recorded position after it.

The table `trades` is **not** a source for the count. It has no row for an entry that is still open at the end (RC-38). Example: BUY A, BUY B, EXIT A, and B stays open. A count from `trades` would find a round trip that never closed. The gate needs both tables: a missing BUY shows as a difference in the recorded position.

### 2.3 The three parts

The search part is `train`, then `validation`, then the final test part `test`. The gate computes the borders from the run contract, never from the labels in the rows:

```text
time(i)     = dataset.start_time + i * 60000
search      = time(split.warmup)         up to, not including, time(split.train_end)
validation  = time(split.train_end)      up to, not including, time(split.validation_end)
final test  = time(split.validation_end) up to and including   time(split.test_end - 1)
```

This is the partition of the trace module (`trace-reproduction.js:171-174`) and the holdout window of the library (`derive.js:229-236`). The label in each row must equal the computed part.

### 2.4 Counting rules

| Case | Rule | Basis |
| --- | --- | --- |
| Partial exit | The round trip stays open while the position is above zero. It counts once, at the EXIT that makes the position zero | CT:263 "flat-to-flat" |
| Position open at the start or at the end of a part | That trip does not count in this part, and no close is invented at a border. The search part starts at zero, because the ledger starts at the end of the warm-up (`bridge_paper.py:88-100`) | new |
| Trip that crosses a border | It counts in **no** part. It is reported as `crossing` | new, see below |
| Position open at the end of the final test part | It counts nowhere and is reported as `open_at_end`. It fails nothing by itself | new |
| Equal times | Among filled rows, only EXIT rows may share one time. The engine opens at most one BUY in a bar and never in a bar with an exit (`bridge_replay.py:160-182`), and never exits in the entry bar (`:135-136`). So the order inside one bar cannot change the count | new |
| Unsorted rows | Refused. The gate never sorts, because a sort would hide a damaged record | new; RC-38 order |
| Zero rows | A readable, empty record is a count of zero, so the gate fails with the count code | CT:312-314 |
| Row or cell with a wrong type | The whole gate fails. A bad row is never skipped | CT:312-314, 787-788 |
| Rejected decisions | Checked for shape, never counted as a trip. A rejected EXIT of an open entry is reported as `failed_exits` | RM:1712-1717 |

**Border rule.** RC-38 gives a closed *trade* the part of its EXIT bar. CT:263 asks for episodes *per partition*. The stricter reading for a round trip is: both ends must be inside the same part. A trip whose BUY was decided on search data is not independent evidence of the validation part.

### 2.5 Threshold

CT:316-318 says that thresholds are read from the run's own frozen `rules`, never from current code constants. CT:263 and OD-4 say "at least 5". Both hold together (new):

1. The compared number is always the frozen number of the run. The first version freezes 5, 5 and 5.
2. A frozen number below 5, or one that is not a whole number, is refused. The 5 is a part of the definition of version `episode-gate-v1`. It can only refuse and never lets a run pass.
3. A later rule set may freeze a higher number. The planning targets of RM:1725 are not enforced here.

New keys inside the frozen `rules` (new):

| Key | Value in the first version |
| --- | --- |
| `episode_gate_version` | the text `episode-gate-v1` |
| `minimum_closed_episodes_train`, `minimum_closed_episodes_validation`, `minimum_closed_episodes_test` | 5 each |
| `minimum_dataset_bars`, `minimum_dataset_bars_synthetic` | Checked by B0, not by this module. See section 5.1 |

No contract form of today has these keys. v2 and v3 allow exactly five rule keys (`research-contract-v2.js:43, 104`; `research-contract-v3.js:27, 61`). So **every stored run fails this gate today**, and that is correct. The gate never falls back to `minimum_closed_trades_*` and never to the number 5. The version text is frozen too, so a later way of counting cannot qualify an old run (CT:316-318, 505).

The keys belong to the rule set of the next contract version (section 5), not to the shared constant `RULES` in `src/quant-research/contract.js`: v2 would refuse every run, and the file is part of the engine closures. For a run of that version, `current_rules` in B0 is this rule set (new). Today the builder passes `RULES` (`src/postgres/bi-package-store.js:242`), and every new package would carry the limitation `RULES_VERSION_DIFFERS` (PG:372).

### 2.6 Steps and codes

Input is `{run, trace}`: the durable run view that B0 already uses (PG:334-338) and the `trace` object of the trace reproduction. An extra field is ignored, so nobody can hand in a threshold, a fixture flag or an override.

| Order | Check | Code (all new) |
| --- | --- | --- |
| 1 | Run, contract, a start time of zero or more on a full minute, a split in rising order with a warm-up above zero, a last bar not later than the year 9999, and the three stored `closed_trades` numbers are readable. A failure here stops the gate. Any exception in any step also gives this code | `BI_EPISODE_INPUT_INVALID` |
| 2 | All four round trip keys are present | `BI_EPISODE_RULES_MISSING` |
| 2 | The frozen version is a text, and it is the version of this module | `BI_EPISODE_RULES_INVALID`, `BI_EPISODE_RULES_VERSION_UNSUPPORTED` |
| 2 | The three numbers are whole numbers of 5 or more | `BI_EPISODE_RULES_INVALID` |
| 3 | Both tables are readable. Every column name is a text, a hole in the column list is refused, and each needed column is there exactly once | `BI_EPISODE_TRACE_MISSING` |
| 4 | Every row is as long as the column list. The time is a whole number of zero or more. Part, event (BUY, EXIT) and outcome (FILLED, REJECTED) are known words, and the entry reference is not empty. A quantity or position is a decimal text without a sign: 1 to 40 digits and, if there is a point, 1 to 40 digits after it. An exponent (`e` or `E`, an optional sign, one or two digits) may follow, because the engine writes zero as `0E-18`. The value is an exact multiple of 10^-18. The quantity is above zero in a FILLED row and exactly zero in a REJECTED row | `BI_EPISODE_ROW_INVALID` |
| 5 | Times never go back. Among filled rows, only EXIT rows share a time | `BI_EPISODE_ROWS_UNORDERED` |
| 6 | Every time is inside the parts and on a full minute, and the label is right. The number of FILLED decisions equals the number of equity rows, and each pair has the same time and event. A filled BUY never uses an entry reference again, also not after that entry closed. An EXIT names a known entry and is not larger than its open rest. The recorded position is right. The number of EXIT fills in each part equals the stored `closed_trades` | `BI_EPISODE_TRACE_MISMATCH` |
| 7 | Every part has at least its frozen number of closed round trips | `BI_EPISODE_COUNT_INSUFFICIENT` |

Step 2 and steps 3 to 6 are judged independently, and each of the two groups gives at most one code: its first failure. Step 7 runs only when both groups are clean. There is one count-failure code (CT:814); the result shows which part is short. No code is retryable (CT:541-543, RC-5). A failure at B0 writes no package row (CT:373).

### 2.7 Result and version

```text
{gate:'EPISODE', state:'PASS'|'FAIL', pass:true|false, codes:[...],
 version:'episode-gate-v1',
 counts:{train:{closed, required, enough}, validation:{...}, test:{...}} | null,
 crossing: number | null, open_at_end: true | false | null, failed_exits: number | null}
```

The first four fields are the gate result of PG:95-99. All levels are frozen. `counts`, `crossing`, `open_at_end` and `failed_exits` are null when the record could not be judged. `required` and `enough` are null when the frozen rules could not be used. The module never returns `NOT_REACHED`, never throws, and has no clock, random source, file, database or import.

`failed_exits` is the number of REJECTED decisions with event EXIT whose entry reference still has an open rest at that moment of the recorded order. RM:1717 says that a failed exit of actual inventory must never be hidden. The count fails nothing by itself and goes into the manifest (section 4).

### 2.8 Limits of the gate

- It does not know a fixture. The exemption for labelled fixtures stays in B0 (RC-10, PG:364), and an unknown label is not a fixture.
- It trusts the origin of the `trace` object. Section 2.9 and gate C3 (CT:448-452) give the locks for that.
- The trace driver of today refuses a partial exit (`trace_reproduction.py:100-101`), so no record with one can reach this gate today.
- It is an engineering coverage check. Five round trips are no proof of profit and no statistical guarantee (RM:1724-1727).
- With 10,000 bars and today's daily limit the threshold is almost out of reach (Plan, section 3.1). This paper proposes no lower number, no guard reset and no change of the risk policy.

### 2.9 The trap at release time, and the order of the build (new)

B0 today only asks whether `EPISODE_GATE_VERSION` is null (PG:364). **A change of that constant alone would open the gate without any count.** So one reviewed release change (E) must do all of this: set the constant to `episode-gate-v1`; call the module for every package whose `binding.fixture` is not exactly `true`; let B0 refuse such a package, with `BI_EPISODE_GATE_UNAVAILABLE` when the gate result is absent or has another version, and with the codes of the result when it is not PASS; and add the new file to the engine file lists.

Order of a build:

1. Judge the run alone with B0, as today (`bi-package-store.js:413-415`), before the evaluator runs. No binding and no round trip result exist at this moment, so this first run, and only this one, drops `BI_BINDING_INCOMPLETE` and `BI_EPISODE_GATE_UNAVAILABLE` from the codes. It judges the number of bars and the capability answer. The later runs of B0 drop nothing.
2. Reproduce the trace. The module freezes the object (`trace-reproduction.js:273`).
3. Judge it with the round trip gate.
4. Render the package. The manifest carries the gate result.
5. Run B0 on the rendered binding, with the same gate result.
6. Render again if the limitation codes changed. The build transaction then runs B0 once more with the same gate result (RC-16).

**One trace.** The gate judges the same frozen object that is rendered. The builder also compares the SHA-256 of the canonical text of both. A difference refuses the build with `BI_EPISODE_TRACE_MISMATCH`, also when both traces have equal trade counts.

## 3. Point 2: the source of the capability record

**Rule of today.** A capability blocker must be clear at admission. A run that was created while the blocker existed can never give a qualifiable package, because "capability cannot be granted after seeing results" (CT:280-283). The code calls `isRegistered(source_hash, effective_input_hash)` and accepts only an exact `true` (`quant-research.js:62-67`).

**What is not a source.** A READY deployment returns `quant_capability: 'UNSUPPORTED'` (`src/postgres/pine-bridge-readiness.js:57`); its evidence proves the Bridge, not the evaluator. The supported script hash and the reviewed 58 inputs (`quant-research.js:97-99`) are code constants without a proof, a date or a way back.

**The record (new, with all rules below).** An append-only row of kind `quant-capability-record-v1`:

| Field | Meaning |
| --- | --- |
| `record_id`, `sequence`, `recorded_at_ms`, `operator_role`, `method` | Identity, order, time, who and how |
| `state` | `SUPPORTED` or `REVOKED` |
| `proof_kind` | `MEASURED` for a real record |
| `source_hash`, `effective_inputs_hash` | Exactly one script and one complete input set |
| `contract_version`, `engine_hash` | The run form, and the engine closure that made the proof |
| `exit_version`, `cost_model_version`, `market` | The scope of the proof |
| `proof`, `evidence_sha256` | The measured numbers, and the digest of the evidence file |
| `record_sha256` | Digest of the canonical text of all other fields |

- **Which hash.** `effectiveInputs` makes `effective_inputs_hash` over the complete map of input values (`src/postgres/pine-bridge-registry.js:8-22`). The run holds it at `contract.snapshot.membership[0].analysis.effective_inputs_hash`. It is not `effectiveInputHash(contract)` of PG:199-204, which the binding uses.
- **Who writes it.** An operator, as a separate server step with the owner's GO for each record. The runtime role may only read the table, as with the Pine evidence table today (`scripts/grant-postgres-runtime.sql:33, 71-75`). No worker, no web form and no agent writes it.
- **When.** After the measurement and before the run is submitted. A record made at or after the creation time of a run never helps that run.
- **With which proof.** The numeric criteria of CT:467-470 and CT:472, applied to the script with its *stored* inputs. `proof` has four parts with the field names of gate C4 (PG:813-818): `dataset_alignment {matched_percent, unmatched_bars, future_leakage}`, `native_parity {match_percent, missing_events, additional_events, shift_bars, sample}`, `bridge_parity {match_percent, sl_tp_diff_ticks, exit_version}` and `quant_baseline {coverage_percent, decision_match_percent, quantity_step_diff, cash_diff_minor_units}`. This proves that the evaluator can calculate the script. The parity and repaint blockers for the *chosen* values stay frozen in the run and are cleared later (CT:284-289).

**One reader, every place.** The new contract version freezes `capability_ref: {record_id, record_sha256, proof_kind}`. One injected reader answers about this reference. It returns the record only if the row exists, equals the reference, is `SUPPORTED`, passes its proof numbers again, and no later `REVOKED` row exists for the same pair of hashes. The production reader also refuses every `proof_kind` that is not `MEASURED`. In every other case, also when the table cannot be read, the answer is "no record". A reader that accepts `SYNTHETIC` exists only under `test/`. The same reader is asked at these places:

1. **Admission.** The service takes the row with the highest `sequence` for the pair of hashes, freezes the reference and asks the reader before it writes the run. The engine hash of the record must be the live hash that the run freezes, so an engine change needs a new measurement. Contract version, exit version, cost model and market must be those of the run.
2. **B0.** The builder asks before the reproduction and again inside the build transaction, and hands each new answer to B0. For a package that is not a labelled fixture, B0 refuses with `BI_CAPABILITY_RECORD_INVALID` (new) if there is no record, if it is not older than the run, or if its `source_hash`, `effective_inputs_hash` or `engine_hash` differs from the run.
3. **Every READY read, and the selection steps of section 4.** Without a record READY is false with the same code. So a later `REVOKED` row takes READY away at the next read. It changes no stored status. A new `SUPPORTED` row does not repair the old reference.

After admission the capability reader does not compare the record with the live engine hash. The build and each attempt still refuse with `BI_ENGINE_HASH_MISMATCH` when the live engine is not the engine of the run (build: RC-17, CT:748; attempt: `bi-package-store.js:617, 635`). Only for a package that is already validated is a later engine change a replay limitation (OD-13, CT:173-177).

## 4. Point 3: the last gate before READY

The last gate has two halves. Both must hold.

1. **Gate Q, once.** When C1 to C4 pass in one attempt, the server writes one append-only `ql4c_validation` record (CT:486-489). **(new)** It is written in the same transaction as the status `EXPORT_VALIDATED`. The fixture store already does this (`bi-package-store.js:630-664`), but no contract row demands it yet. The database refuses the status without the record (SQL:404-407). No other event gives that status (CT:528-539).
2. **READY, at every read.** Today: `status EXPORT_VALIDATED AND fresh AND mode ONE_PINE AND fixture false AND requester owns the Bot` (CT:576-577; PG:899-903). **(new)** Two more conditions: the matching Q record, and the capability answer of section 3. READY is derived on read and never stored (OD-8).

What must be added before a real package can pass (all new):

- A reader answers READY only if the export has exactly one Q record that passes the check at PG:214-215 and names the same `export_id`, `package_hash` and `binding_hash` as the export row. Otherwise READY is false with `BI_VALIDATION_RECORD_MISMATCH`. This is a second lock beside the database guards of RC-15 and RC-27.
- Both new conditions sit inside `readState` (PG:905-911) (E) as required inputs, and an absent answer makes READY false. Every caller hands them in: `evaluatePackage` (PG:963), `bi-package-store.js:528`, `src/postgres/selection-inputs.js:173` and `:222`, and check E2 in `src/selection/eligibility.js` (E). `evaluatePackage` runs before the Q record is stored, so its `ready` value is always false. `readState` returns the two new codes in a field of its own, `ready_codes`, and never among the freshness codes: a package with a revoked record is not stale. The route `src/postgres/qr4-routes.js:354` and check E2 (`src/selection/eligibility.js:83`) show these codes as the reason; today both would answer `BOT_NOT_OWNED`, which is not true.
- Three places read only the status and the Q record of a package: `src/postgres/quant-fixed-eval.js:177-179` (E), `src/postgres/selection-store.js:338` (E) and the database guards in `src/postgres/quant-selection.sql:415-422, 646-647`. The two services ask the capability reader too, in the same transaction, at three steps: when a participant is accepted, before each evaluation start, and before the outcome is written. The outcome step judges no participant today: it returns at `selection-store.js:380-383`, before the check of `:338`. It must ask for every participant. Without that, a record that is revoked after the last start still gives a completed selection. A refusal ends the selection as incomplete with `PARTICIPANT_INELIGIBLE`. So a later `REVOKED` row also stops a selection that is already registered. An outcome that is already stored is not changed; its label needs a READY winner at every read (`src/postgres/qr4-routes.js:292-298`). A fixture selection holds labelled fixtures only and does not ask the reader. The database guards stay as they are, as a second lock.
- Compile and evidence rows of a package that is not a labelled fixture must fit the frozen `proof_kind` (E). Today C2 only asks for some text in `operator_role` and `method` (PG:461-463), C4 does not read them (PG:767-792), and the record writer fills in `fixture-record` and `fixture` when the caller gives no record (`bi-package-store.js:77, 158-171`). So a real run could pass with test evidence once the store accepts real runs. New rule: for `MEASURED`, each of the two words must be on a closed list for measured rows. Root fixes this list in the RC row of the new contract version, and it never holds `fixture`, `fixture-record` or `synthetic-test`. For every other `proof_kind` both words must be `synthetic-test`. Every other text, also an unknown one, is refused with `BI_COMPILE_EVIDENCE_NOT_MEASURED` or `BI_EVIDENCE_NOT_MEASURED` (new, not retryable), because unknown input is a failure (CT:312-314). An absent word in a compile record stays `BI_COMPILE_EVIDENCE_MISSING`, as today; an absent word in an evidence record gives `BI_EVIDENCE_NOT_MEASURED`. The rule does not apply when `binding.fixture` is exactly `true`: such a package is never READY, and its default records stay valid (RC-28). The record writer checks the same rule before it stores a row, so one wrong word does not end the only export of a run (RC-24, RC-27). It gives its default records to labelled fixtures only. The production capability reader uses the list for measured rows for the two words of the capability record too. The words are a statement of the operator, not a proof.
- The library view receives G8 as an input. The caller computes it with `libraryG8` (PG:217-220) from the stored records. `derive.js` cannot do it, because PG imports `derive.js`.
- The library view of G6 follows CT:289: the frozen list minus the cleared candidate blockers. Today it asks for an empty frozen list (D7). Without stored rows G6 and G8 fail as today.
- These two changes make rule set `library-qualification-v3` (E). `derive.js:15` holds v2 today, and every reader that names v2 changes with it. The total comes from `qualifiedFromRecords` (PG:222-226) and no longer from the fixed zero (`derive.js:20`). The winner stays null. Limit: the total reads Q records only, so after a revocation it still counts a run whose READY is false.
- The manifest of a package that is not a fixture carries `evidence.episode_gate` with the version, the counts, `crossing`, `open_at_end` and `failed_exits`. So the package hash covers them.
- The wrong sentence about episodes in the manifest text (D1) is corrected before the first real package.
- The builder derives two values from the frozen contract, and no caller passes them. `binding.fixture` is `false` only for the scope name of real runs and `true` for every other scope. Today the renderer takes it as an input (`package-render.js:22, 247`), and the store writes or demands `true` at `bi-package-store.js:329, 413, 437, 499, 645`; each of these places takes the derived value. The service sets the scope name at admission from its own server settings, and a request cannot name it. The limitation code `SYNTHETIC_TEST_RECORD` is set for every frozen `proof_kind` that is not `MEASURED`.
- The builder adds the derived limitation codes (this one and the code of section 5.1) to the B0 codes on both sides of its comparison (`bi-package-store.js:459-461, 487`). Without that, every package with a derived code is refused.

B0 is not repeated in an attempt (RC-3), so the round trip gate has its only place at the build. READY opens nothing by itself: import and start stay locked and need their own GO (F3:538-551). READY is not a claim of profit.

## 5. Point 4: the run form

| Question | Legacy form (`ql3a-research-job-v3`) | Foundation form (new version) |
| --- | --- | --- |
| What exists | Builder, validator, active trace profile, entry in the G7 list. All for fixtures only | Admission, worker, data files, and code for a clean stop (`src/postgres/quant-research-foundation.js:514-526`) that is not yet proven on the server. Contract v2 can never pass: it freezes the capability blocker (`research-contract-v2.js:40, 108`) and is not in the G7 list |
| Server mode | Only LEGACY mode. The service refuses v3 in foundation mode (`quant-research.js:77-78`), and the stored mode is one value for the whole service (`:56-61`). The test server must be switched first | The mode that staging already uses |
| What the RW day would prove | **Nothing** about this form. The legacy worker, its stop and its clean-up are not part of that day | That the research program starts, runs two small jobs and stops cleanly in this mode. It would **not** prove a candidate, a trace, G7, the round trip gate or a package. The day failed in all four tries so far (Plan, section 4) |

**What both forms still need:** a frozen `policy_version` and `policy_hash` for real runs (OD-12), only the two candidate blockers (OD-3), a rule set with the keys of sections 2.5 and 5.1, `capability_ref` with its reader, and the entry in the G7 list (all E). A scope name for real runs, which three places refuse today: the contract modules (`research-contract-v3.js:48`, `research-contract-v2.js:94`) (E), the evaluator (legacy `research_engine.py:24`, foundation `research_chunk.py:263`) (E) and the package builder (`bi-package-store.js:407`).

**What only the foundation form needs:**

- the new contract version in admission, which lets a caller choose v1 or v3 only and always builds v2 in foundation mode (`quant-research.js:72, 126-137`) (E);
- the version checks of the foundation worker (`quant-research-foundation.js:90, 177, 212, 276`) (E);
- the storage clean-up, which knows only today's versions (`src/postgres/quant-storage-retention.js:75, 93`; RC-note:115) (E);
- the deferred trace slice S3d (TR:182-191), with proof that one pass equals the stored chunked result.

**Recommendation: the foundation form, if the RW day passes**, as a new contract version, working name `ql3a-research-job-v4`. Two papers disagree (D3). This paper follows the Plan: the RW day proves the clean stop in that mode only (inference in the Plan), and a form whose stop has no server proof should not carry the first real run. **If the RW day does not pass**, neither form has that proof. Then the new version is not released, question 1 is asked again, and the stop rule of the Plan (decision 15) applies.

**The G7 list (new).** The comment at `owner-recommendation.js:8-13` calls the entry v3 "a placeholder that must be replaced when that version is named". The owner kept the name v3 earlier (D8). So the entry of the new version replaces v3 at release only after the answer yes to question 5. From then on v3 is a labelled fixture path that fails G7. Its rows are never rewritten to the new version (RC-35). Tests that need a passing G7 move to fixtures of the new version. Each listed version also needs an active trace profile (`test/trace-reproduction-closure.test.js:212`), so S3d comes before or with this change.

### 5.1 The smallest number of bars (new)

RM:1806 allows no performance claim for 5,000 to 20,000 bars, and both forms stop at 10,000 (`research_engine.py:39`, `research_chunk.py:271`). Question 4 decides if a real run of that size may become READY. One rule serves both answers:

- The frozen rules get two keys, both whole numbers: `minimum_dataset_bars` for a run with the frozen `proof_kind` `MEASURED`, and `minimum_dataset_bars_synthetic` for every other kind. B0 compares the number of the run's own kind with `contract.dataset.bar_count`, which includes the warm-up bars. It refuses a package that is not a fixture with `BI_DATASET_TOO_SMALL_FOR_CLAIM` when one of the two keys is absent or invalid, or when the run has fewer bars. Invalid means: not a whole number, or below 10,000. The validator of the new version accepts only the exact numbers of its rule set.
- The builder sets the limitation code `SHORT_HISTORY_NO_PERFORMANCE_CLAIM` for every run of 20,000 bars or fewer, from the frozen number of bars. No caller passes it.
- **Answer yes:** `minimum_dataset_bars` is 10,000.
- **Answer no, or no answer yet:** the new version freezes 10,001. No run can reach it today, so no real package can exist. Root fixes the final number together with the work that raises the limit.
- **`minimum_dataset_bars_synthetic`** is 10,000 after both answers. The production reader refuses every such run (section 3), so this number opens nothing on a server. It lets the success path (section 6) run with the bars that the software can use today. The package carries both limitation codes.

## 6. Point 5: synthetic records for the success path

### 6.1 Two kinds of test record

| | Labelled fixture | Synthetic success record (new) |
| --- | --- | --- |
| `fixture` | `true`, set at birth, never cleared (CT:170) | `false`, because it uses the scope name of real runs |
| Can it be READY? | **Never, in no database** (CT:452, 576; F3:602) | Only with the reader under `test/`. Rule: the production reader refuses it at admission, at B0 and at every READY read |
| Where is it made? | Tests, and staging as engineering evidence (CT:871-873) | Procedure: only in a throwaway local database of one test run |
| Purpose | All refusal paths and the build path | The few tests that need a record that is not a fixture: CT:840-841, and the allowed import in F3:580 |

The contracts do not agree about such tests (D5). The stricter reading: the synthetic record is used only for the tests in the last table row. Root must confirm this with its own RC row before the first one is made.

### 6.2 How one is made

- **S-1. The data is synthetic, the code is not.** The test writes synthetic one-minute prices, one capability record and the later evidence rows. All code from admission to the READY read runs unchanged; only the capability reader is the one of S-3. There is no test flag, no environment check and no replaced gate. The round trips (5, 5 and 5) and the risk policy are the real ones. Only the number of bars has its own frozen key (section 5.1).
- **S-2. The prices do the work.** A fixed formula makes them, so that the supported script closes enough round trips in each part. The evaluator accepts that one script only (`spt_custom_evaluator.py:74-75`). Without the script the test reports NOT RUN, never PASS. A run with a stub evaluator does not count.
- **S-3. The capability answer** comes from a reader under `test/`, injected at every place of section 3. Its record has `proof_kind: 'SYNTHETIC'`.
- **S-4. The database** is created empty by the test, listens on the local machine only, takes its address from the test and never from the application settings, and is deleted at the end. A test that finds any existing user or run stops.
- **S-5. The mark.** `SYNTHETIC_TEST_RECORD` (section 4) stands in the manifest (`package-render.js:351-357`), so the package hash covers it. The compile record has the columns `operator_role` and `method` (SQL:202-203); both are `synthetic-test`. An evidence record carries the same words in the JSON fields `record.operator_role` and `record.method`: C4 reads only the fields it names (PG:767-792), and the fixture builder writes these two today (`bi-package-store.js:77, 158-166`). A clearance and a Q record have no such field. Section 4 makes C2 and C4 compare these words with the frozen `proof_kind`.
- **S-6. Nothing leaves.** No dump, no export and no copy goes to another database. The kept evidence holds counts, codes, hashes and the words "synthetic records", and no parameter values.
- **S-7. The twin.** Each success test runs a second time in its own new database, with the same data and a service that is set to the engineering scope. In the same database the twin would fail for another reason (`HOLDOUT_WINDOW_REUSED`). The twin must reach `EXPORT_VALIDATED`, the builder derives `fixture: true`, and READY must be false.
- **S-8. Release check.** Before and after each release, three read-only counts on the server must be 0: packages with `SYNTHETIC_TEST_RECORD`, capability rows whose `proof_kind` is not `MEASURED`, and compile or evidence rows on a package whose `fixture` is false with a word outside the list for measured rows (section 4). It is a check of the operator, not a gate.
- **S-9. Wording.** A passed success path is engineering evidence for a machine finish. It is no result and no recommendation, and it adds nothing to the counts of validated or qualified packages (CT:774-777).

### 6.3 Not possible before

No synthetic success record can be built today. It needs the round trip gate of section 2.9, the new contract version with its scope, the capability reader, and three answers of the owner: question 2, because until then only fixture packages may exist (RC-38, CT:769), and questions 1 and 5, because they decide the form, the version name and the scope name of the new contract version. It does not wait for question 4: without an answer the new version freezes the numbers of the answer no (section 5.1).

## 7. Rules, later place, test

EG tests are in `test/quant-library-episode-gate.test.js`. Every other test in this table is written with the later change. "Gate" is `episode-gate.js`, and "new version" is the new contract version.

| Rule | Enforced later in | Test |
| --- | --- | --- |
| N1. Count from filled decisions and recorded positions, never from `trades` | Gate, called by the builder; B0 reads the result | EG-01, 08, 09, 13, 14, 20 |
| N2. A round trip counts only if it opens and closes inside one part | Gate | EG-10, 11, 12, 15 |
| N3. No sorting; among filled rows, only EXIT rows may share a time | Gate | EG-16, 17 |
| N4. Four frozen round trip keys; no fallback; other version refused | New version; Gate | EG-03, 04, 05, 07 |
| N5. A frozen number below 5 is refused | New version; Gate | EG-06 |
| N6. Rows must agree with contract, equity rows, position and stored closed trades; no entry reference is used again | Gate | EG-14, 21 |
| N7. Bad input is a code, never an exception and never a skip | Gate | EG-02, 18, 19, 22 to 27, 30 |
| N8. Constant, call, codes and file lists change together | `package-gates.js`, engine file lists | EG-28 today: constant null; no mention in the other `.js` files of `src/quant-library/`, in `quant-library.js` and `quant-research.js` of `src/postgres/`, or in `runtime-engine-files.js`. Later: with the constant set, B0 fails for an absent gate result, for a result of another version and for a result that is not PASS |
| N9. Capability record: operator only, before the run, measured proof | Migration, grant script, operator tool | Runtime insert refused; record made after the run refused |
| N10. Current by identity; last row decides at admission; doubt is "no record" | Capability reader | Engine change, revoked, damaged and synthetic rows are refused |
| N11. The run freezes `capability_ref`; B0 asks again and compares `source_hash`, `effective_inputs_hash`, `engine_hash` and the time | New version; B0 | One negation for each cause |
| N12. READY needs the matching Q record | `readState`, as a required input | Status without record, wrong hash, two records, answer absent; each refusal shows its own reason, and the package is not shown as stale |
| N13. Library G8, G6 and the total come from stored records, as `library-qualification-v3`; winner null | `derive.js`, `src/postgres/quant-library.js` | Without rows both fail as today and the total is 0; no reader still names v2 |
| N14. The manifest carries the round trip result, and the corrected sentence | `package-render.js`, builder | Rendered result equals the gate result |
| N15. The first real contract uses the foundation form, if the RW day passes | New version, trace slice S3d | Real runs with v1, v2 or v3 stay refused |
| N16. Synthetic success records follow S-1 to S-9 | Test harness; builder; reader | Twin test S-7; no reader under `src/` accepts a kind other than `MEASURED` |
| N17. The judged trace is the rendered trace; order of section 2.9 | Builder | Another trace with equal trade counts is refused |
| N18. Both numbers of bars are frozen, and the one of the run's kind is checked | New version; B0 | Each key absent; 9,999 frozen; one bar too few; exact number; after the answer no, 10,000 bars fail with `MEASURED` and pass with `SYNTHETIC`; a labelled fixture is exempt |
| N19. `fixture`, `SYNTHETIC_TEST_RECORD` and the short history code are derived from frozen data; the scope name comes from the server settings | Service at admission; builder | A request that names a scope is refused; a caller value changes nothing; an unknown scope gives `fixture: true`; a package with one or both derived codes builds, and a rendered list without a derived code is refused |
| N20. One capability reader at admission, B0, every READY read and the three selection steps of section 4 | Service, builder, READY readers, selection services | A `REVOKED` row after the build makes READY false; the same row before a start, and after the last start but before the outcome, ends the selection; a fixture selection runs as today; `SYNTHETIC` is refused at each place |
| N21. After the answer yes to question 5, the G7 entry v3 is replaced by the new version | `owner-recommendation.js` | Exactly one entry; v3 fails G7 |
| N22. `failed_exits` is reported and fails nothing | Gate; manifest | EG-29. Later: the manifest shows it |
| N23. `current_rules` is the rule set of the run's contract version | Builder | An unchanged new run has no `RULES_VERSION_DIFFERS` |
| N24. A fixture or synthetic compile or evidence row never helps a real package | C2 and C4 in `package-gates.js`; record writer; capability reader | For the compile row and for each of the five evidence kinds: each test word, an unknown word (`test`, `Fixture`) and an absent word are refused; a synthetic record with a measured word is refused; the writer stores none of these rows; default records are refused for a package that is not a fixture; a labelled fixture with its default records still passes C1 to C4 |
| Contract: a labelled fixture is never READY | PG:900-903 | Exists in `test/quant-library-package-gates.test.js` |

## 8. Where documents or code disagree

| No. | One place | Other place | Reading used here |
| --- | --- | --- | --- |
| D1 | `package-render.js:48`: a position episode is one row of `trades.csv` | CT:263 and RM:1723-1724: flat-to-flat; allocations are not episodes | Flat-to-flat; the sentence must be corrected |
| D2 | RC-35 (CT:766), CT:450, RC-note:13-15 and the build-worker note: v3 is deferred or does not exist | `trace-reproduction.js:68-70`, `research-contract-v3.js`, `research_engine.py:16`: v3 exists and is active | v3 is a fixture path. No real v3 run can be admitted. CT needs an update |
| D3 | RC-note section 2 and Q5: legacy form first | Plan, decision 10: foundation form | Foundation form, if the RW day passes |
| D4 | CT:316: only frozen numbers | CT:263 and OD-4: at least 5 | The frozen number is compared; below 5 is refused |
| D5 | CT:775, F3:557: tests use labelled fixtures | CT:840, F3:580: a non-fixture record is needed | Section 6.1 |
| D6 | RC-38: a trade takes the part of its EXIT | CT:263: episodes per partition | Both ends in one part, for round trips only |
| D7 | `derive.js:293-294`: an empty frozen list | CT:289: frozen list minus cleared blockers | CT:289, with stored clearance rows only |
| D8 | `owner-recommendation.js:8-13`: the entry v3 must be replaced when the real version is named | `test/quant-library-package-gates.test.js:1587`: the owner kept the name v3 (RC-note Q1) | Replaced at release, after the owner's new answer to question 5 |

## 9. Questions that only the owner can answer

| No. | Question | Recommendation |
| --- | --- | --- |
| 1 | Which run form carries the first real recommendation run? | **Foundation form, if the RW day passes.** It needs more local work, but no switch of the server mode. If the day does not pass, this question is asked again. Both forms stop at 10,000 bars, so question 4 decides if the run can give a package at all |
| 2 | What may a package show from the final test part? This is the open decision OD-21 (TR:312-321) | **The default of the design note:** trades and decisions, marked "test"; the balance only at trades. These rows show some prices of the final test part (fills, stops, targets). Without an answer neither a real package nor a synthetic success record may exist |
| 3 | Who records that a script can be calculated by the research engine? | **An operator step with your GO for each script.** No web form. The measurement must be repeated for each new script, for changed inputs and after each change of the research engine, each time with a new GO from you |
| 4 | May a package from a real run of exactly 10,000 bars become READY? This is the most that the software can use today; the warm-up bars are counted | **No, for now** (Plan, decision 4). **If no:** no real package can exist before the software may use more bars. The Plan has no step for that work and guesses 3 to 11 weeks. The success path with synthetic records does not wait for it, but it is not known if that path can pass with 10,000 bars (section 10). **If yes:** the rule on the number of bars no longer stops a real package from 10,000 bars. Such a package stays unlikely: 10,000 bars are about 7 days, and with today's daily limit five closed round trips in each part are almost out of reach (section 2.8). It carries a mark that says: short history, no claim about profit. A run with fewer bars stays refused, also the small run of the Plan (decision 8) |
| 5 | Your earlier answer kept the version name `ql3a-research-job-v3` (RC-note Q1). May the first real contract get a new version name, so that v3 stays a test form? May Root also fix its scope name and the source of its policy version (RC-note Q2 and Q3)? | **Yes to both.** The names change no limit and no number. If no, the first real contract must carry the name v3, and the test form needs another name |

The rules N1 to N24 are proposals to Root. Root confirms or changes them with RC rows. N2 (border), N5 (floor) and N18 (bars) have the largest effect on how many runs can pass.

## 10. Non-claims

- Nothing is adopted, wired, deployed or approved by this paper. F09 stays open.
- No gate is weakened, no override exists, and no labelled fixture can become READY.
- No capability record, synthetic record, new contract version, table or production reader named here exists.
- The author ran no server step, no database and no test. Code places were read on 2026-12-22 and can move.
- Whether synthetic prices can lead the supported script through five round trips in each part under the real risk policy is not known.
