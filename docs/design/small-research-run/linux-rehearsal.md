# Linux rehearsal of the small research run

Status: **Draft. Nothing here is a permission.** Packages 3 and 4 of the plan. Stages A and B are written, and stage C is not written yet. Stage A has run on a runner and passed, also with leftovers in the storage folder (2026-12-23). Stage B has not run on a runner yet. The first block of a cold start took about 27 s of the 30 s limit. Later starts are far faster. So the start test makes its tries before a job is submitted. No server is used.

Short names: P2 = the source of release `e579635`, unchanged. Code places are paths in P2. S5 = [checkpoint of 2 October](../../STAGING_STEP5_CHECKPOINT_2026-10-02.md). A **block** is up to 1,000 bars in one Python process. The **start test** runs the first block three times and stores nothing.

Files: the start test is `tools/small-run/start-test-source.mjs`, the start file is built by `tools/small-run/start-file.mjs`, the rehearsal is in `tools/small-run/rehearsal/`, and the workflow is `.github/workflows/small-run-rehearsal.yml`.

## 1. Purpose

The run on the server needs parts that exist only on Linux: one systemd unit for each block with CPU, memory, task and disk limits, the 3 second ready gate, one storage record for each block, the stop proof, and the worker main program with its unit check. P2 refuses these parts on other systems (`src/quant-research/process-supervisor.js:67-83`, `src/postgres/quant-research-main.js:49`). They have not yet run together for this release.

A public GitHub runner with Ubuntu 24.04 is a real virtual machine with systemd 255, Python 3.12.3 and administrator rights ([image list](https://github.com/actions/runner-images/blob/main/images/ubuntu/Ubuntu2404-Readme.md), [runner page](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)). The real program text of PLAN, start test, SUBMIT and CANCEL, the real worker and the real Python evaluator can run there with synthetic data.

## 2. What is real and what is replaced

| Part | On the runner | Source |
| --- | --- | --- |
| PLAN, SUBMIT, READ, CANCEL | real text of `tools/small-run/submit-source.mjs`; one test constant | section 3, line 2 |
| Database | real PostgreSQL 16, schema and guards of P2 | `src/postgres/db.js:129-215` |
| Unit for each block | real | `process-supervisor.js:105-121` |
| Ready gate, 3,000 ms | real | `process-supervisor.js:245-303` |
| Storage record, 4,096 bytes | real | `process-supervisor.js:85-102, 185-204` |
| Stop proof | real | `process-supervisor.js:42-57` |
| Worker main program and unit check | real; needs values | `quant-research-main.js:25-106`; `quant-foundation-recovery.js:87-102` |
| Health gates | real; need limit values and one page that answers | `resource-health.js:7-79`; `scheduler-health.js:13-32` |
| Disk limits of the worker itself | real; need the limits in the unit | `io-controls.js:102-148` |
| Python evaluator | real; one constant replaced | section 3, line 1 |
| Stop limit 90 s, stop mode mixed | real | `quant-foundation-recovery.js:98-100` |

## 3. Stand-ins and what stays unproven

| # | Replaced | Why | What stays unproven |
| --- | --- | --- | --- |
| 1 | The accepted script hash in Python (`quant_lab/src/robot_quant/spt_evaluator.py:13`). One file `sitecustomize.py` in the package folder sets it. No P2 file changes. All other checks of the script and its inputs stay active | The private script must not be in a public place | That the private script and the ten real inputs pass |
| 2 | The accepted script hash in the tool text (`buildSmallRunProgram`, `buildSmallRunStartProgram`) | Same reason. The product checks it only at submit (`src/postgres/quant-research.js:97`) | Same |
| 3 | The health page: a small local page with the product answer | The page server is not part of this test | Load beside a live page server and trading worker |
| 4 | Owner, Bot, policy, 6,600 flat bars and the old template run. The Bot is the owner account | No private value may be used | Stale checks against the real Bot. Fills, because flat bars make no trade |
| 5 | Values of the limit and policy files | The server values are not in a tracked file | That the server values fit. The disk rate is the tracked one: 512 KiB per second (S5) |
| 6 | Unit file and settings of the worker | The server files are not tracked | The real settings, the sealed tool, its lanes and its transport |
| 7 | The database role. The programs connect with the role that owns the test database | The roles of the server are not part of this world | The rights of the server's runtime role |

The tracked Python test replaces the same constant (`quant_lab/tests/test_mp_combined_job.py:63`).

## 4. Start test

It runs in the same process as PLAN and uses the stored contract that `planSmallRun` hands over in memory. It uses the call of the worker with the same options and the same limits (`src/postgres/quant-research-foundation.js:312`), but publishes nothing. The input has 64 zeros in place of the names of the stored files; these names are never opened.

Before the first process it checks, without any change:

- Linux, an absolute path of an executable file in `QUANT_RESEARCH_PYTHON`, a valid disk limit file, and the storage folder that belongs to this database.
- A clean start: no storage lock; every storage record is a known record without a purpose; every pending entry is an empty folder that exactly one record names; no research unit except a masked, inactive stub with no process.

A research job that was stopped hard can leave small names in the storage folder. The input may name them by count in its key `kept` (fields and limits: [request-sheet.md](request-sheet.md), section 8). The clean start then reads as follows:

- No held lock `.storage-lock`. The number of real folders `.storage-lock.new-<uuid>` and `.storage-lock.old-<uuid>` is `kept.locks`. Any other name that begins with `.storage-lock` refuses.
- The number of temporary record names `<uuid>.json.tmp` in the record folder is `kept.temps`. Each is a file, and it is not read, because its text may be cut off.
- Every other record parses and has no purpose. Their number is `kept.records`.
- Every pending entry is a real folder that exactly one record names, and it holds at most the bytes of that record. The bytes of all pending folders together are `kept.pendingBytes`.

Without `kept` the three other counts are zero and the number of records is free. The test never removes a leftover. The line counts `records_before` and `records_after` count every name in the record folder, so they count a temporary record too. `pendingBytes` counts file sizes only, not the sizes of the folders. `locks_after` counts the kept crash folders too, and there is no `locks_before`.

| Try | Rule |
| --- | --- |
| 1 | recorded only. A missed ready gate or the 30 second limit is allowed if the stop is proven. Any other fault ends the test |
| 2 and 3 | ready at most 1,500 ms, whole block at most 3,500 ms |

A slow time does not end the test early. All three tries run, then the refusal is given, and a late ready time is named before a long block. A ready time that was never seen also counts as late.

**Ready time** is the time from the end of the storage reservation to the write time of the ready file. The product returns no times, so the test reads them itself. It also reads, about every 20 ms, the kernel counters of the unit: the first moment with a disk counter line, the CPU time, the throttled time, the bytes read and written, and the number of processes. CPU time is slightly too low, because the last moment is not seen. `block_ms` starts after the reservation, so a slow reservation is not in the bar.

| Fault | What can stay | Result |
| --- | --- | --- |
| Settings, disk check or reservation | nothing, if the end check agrees | refused; if the end check finds something: unknown |
| Ready gate, Python fault, time limit; stop proven | nothing: the product removes the file and the record | refused, or only recorded in try 1 |
| Stop not proven | one record, maybe the ready file, maybe the storage lock, maybe a unit for up to 30 s | unknown; the message ends |
| Stop proven, cleaning failed | one record or file | unknown; the message ends |
| Database lock lost, or the program is killed | one record, maybe the ready file, maybe the storage lock, maybe a unit for up to 30 s | unknown; the message ends |

The test never deletes a record or a file itself. It proves a clean end with four comparisons: storage names before and after (the leftovers of `kept` are among these names), no unknown research unit, equal row counts, and a release for each reservation. The service manager removes a finished unit a moment after the call has ended, so a unit list that differs is read again every 200 ms for at most 2.5 s.

The output is one JSON line. Exit 0 means `STARTED`, exit 2 means `REFUSED` with a clean end, and exit 3 means `UNKNOWN`. It holds counts, times and fixed codes, and no path, unit name, setting, script text or input value. A test build also writes one fixed word to stderr that names the check that refused; the build for the server writes nothing there.

`SMALL_RUN_START_LEFTOVER` with an empty list of tries means that no process ran and that the state before the first process was not clean, could not be read, or changed. An empty list with `_INTERRUPTED` or `SMALL_RUN_TIME_LIMIT` does not prove that no process ran.

The end check does not look for Python cache files.

The program has 240 s. After a signal or that limit it stops the running call and waits at most 45 s for it. A call that has not ended within those 45 s counts as a stop that is not proven. The counter reading then gets at most 1 s to end. The end check takes at most 10 s, and closing the database at most 3 s.

The outer limit is at least 320 s. After a signal the caller waits at least 60 s before it kills. Any exit other than 0, 2 or 3, no line, or more than one line counts as exit 3.

**An important detail.** The product gate opens when the kernel shows read and write counters in the disk line of the unit. With files in memory this line comes from the ready file. With a cold file cache the first disk read may already make this line. So a cold start may pass the gate and still be slow later. This is read from the code (`process-supervisor.js:262-281`). Stage A on a runner (2026-12-23, passed) measured about 27 s of the 30 s limit for the first block of a cold start. Later starts are far faster. So the start test makes its tries before a job is submitted. The test records both the ready time and the first moment with a disk counter line.

Stage B runs the start test also with the worker already up and idle, directly before SUBMIT, so that the files are still warm when the job starts. The release allows this: both hold the maintenance lock as shared (`src/postgres/db.js:111-123`), an idle worker has no research unit and no storage record, and PLAN repeats its lock tries while the worker holds the scheduler row. Stage B then measures how long it takes from the last try to the first block of the job, and how long the first block, the median block and the slowest block are.

## 5. Start file

P2 starts `<python> -m robot_quant.research_chunk` with `PYTHONPATH=<release>/quant_lab/src:<release>` in the release folder (`process-supervisor.js:119-121`). The unit does not get the settings of the worker. The packages lie in another folder, so a small start file is needed. It accepts only this one module and this one release path, adds the package folder, switches off the writing of Python cache files, and then becomes the pinned Python program. It takes no path and no code setting from outside, and another call ends with exit 64. The same function writes the file for the runner and for the server; only the values differ.

The old start file on the server accepts only its own Python path (see the handoff of 6 October), so a new one is planned.

## 6. Three stages

Each stage gives a result alone. A later stage runs only when A has passed.

| Stage | Content | Passes when |
| --- | --- | --- |
| **A** | disk limits for user units; PLAN alone and before each start test; start test with three start files: as planned (S), no cache at all (N), full cache (C), and once more with S after the file cache is dropped; wrong calls of the start file; leftovers in the storage folder (below) | each process ends by the rule of section 4, equal contract hash, nothing left, source unchanged, and every value of the warm tries of S was measured. The time bars are shown, but a missed bar does not fail the stage, except in the case with leftovers |
| **B** | PLAN and start test; wrong unit is refused; right worker starts; 20 s idle; start test again; SUBMIT; whole job; stop | job `NO_VALID_CANDIDATE`, foundation row `SUCCEEDED`, one attempt, 21 candidates, 105 blocks, never two units at once, one new data set folder, one new ATR file, no record, no pending file, worker stopped in 90 s, and the gap, the first block and the slowest block were measured |
| **C** | health pause and restart from the last block; CANCEL; worker stop inside a block; wrong disk; late start; stop proof that fails | each case ends in the state that P2 describes, and the leftovers are exactly those of section 4 |

In stage A the run with S decides. For N, C and the run with a dropped file cache, a missed ready gate or a proven time limit is a measurement and does not fail the stage. A run that ends in an unknown state always fails the stage, and no further process starts.

A missed time bar is a result, but a missing value is not. If one of the ready time, the disk line time, the block time, the CPU time, the bytes read or written and the number of processes was never seen in try 2 or 3 of S, the stage fails with `MEASUREMENT_MISSING`. Only the throttled time may be missing. `PASS` does not say that the bars of 1,500 and 3,500 ms were met: the word `BAR:OK`, `BAR:READY` or `BAR:BLOCK` at the start of each start test line says it.

The last case of stage A puts leftovers into the storage folder: a new and an old crash lock folder, one dataset record and its pending folder with 65,536 bytes. The start test with S runs once without `kept`: it must refuse with `SMALL_RUN_START_NOT_CLEAN` before any process, and the word on stderr must name the storage content as the check that refused. It runs once more with the right `kept`: it must end as `STARTED`, so here a missed time bar fails the stage. Then the driver removes exactly these leftovers, and the end check compares the storage names with the names before the first run.

The release folder must hold no Python cache folder. A package may ship one, so the package folder must only hold the same number of cache entries at the end as before the first run.

If the start test with S fails and the code does not say what the evaluator did, the driver runs the same first block once more outside a unit and puts the last error lines into the fault line.

Stages B and C use the start file S. If the slowest warm block of S in stage A is above 5,000 ms, they use C.

Flat bars make no trade, so "no valid candidate" is certain and the number of blocks is fixed: 21 candidates with 5 blocks each.

Stage B has its own world, and its steps are in `tools/small-run/rehearsal/stage-b.mjs`. The order is the order of the run on the server ([README.md](README.md), section 4.1), with one more start test directly before SUBMIT. The release holds no unit file of the research worker, so the driver writes one as a user unit: `KillMode=mixed` and `TimeoutStopSec=90` as the worker checks them at start (`src/postgres/quant-foundation-recovery.js:87-101`), `Restart=no` as in item 9 of the [staging packet of 1 October](../../PF2_STAGING_ACCEPTANCE_PACKET_2026-10-01.md), and the disk limits of the worker itself. The wrong unit is the same unit with `KillMode=control-group`: it must end with an exit other than 0, without the ready line, and its log must name `QUANT_WORKER_UNIT_UNVERIFIED`.

The database stores no time for a block, so the block times come from a watch on the control groups of the research units, about every 100 ms. Each block gets its own control group, also when the worker uses one unit name for the blocks of a candidate. A time is from the first moment that saw the group to the first moment without it, so it is the time the unit was loaded, with an error of about one interval. It is a little shorter than `block_ms` of the start test, so do not compare the two directly. The same watch counts how many units had a process at once. The rows of the database and the stored block size give the number of blocks: 21 candidates that reached bar 4,850, five blocks each at 1,000 bars. `BLOCKS` in the time line is only what the watch saw. The stage fails if the watch saw more units than 105 (`ROWS_WRONG`) or never saw a unit with a process (`MEASUREMENT_MISSING`).

Stage C uses two test files: a start file that waits four seconds, and a `systemctl` program that refuses the stop questions. They show the refusal codes. They do not show how often such a fault happens.

## 7. Disk limits on the runner

By default the user manager of systemd 255 gets the CPU, memory and task controls, but not the disk control ([unit file](https://github.com/systemd/systemd/blob/v255/units/user%40.service.in)). One added file with `Delegate=cpu io memory pids` for `user@.service` is needed, and the user manager must be restarted after it in every case. Without the restart the controllers are listed, but units of the old manager get no disk limit, and the release stops with `QUANT_IO_TELEMETRY_UNAVAILABLE`.

The storage folder must lie on a real disk with ext4, because only some file systems count written bytes for each unit ([kernel page](https://docs.kernel.org/admin-guide/cgroup-v2.html)). The limits name the whole disk, not the partition; P2 accepts a partition of this disk (`io-controls.js:63-76`). If the runner kernel does not accept this, stage A stops at its first steps, and that is the answer.

## 8. What the measurements can say

| Allowed | Not allowed |
| --- | --- |
| The parts work together and leave nothing | "The server will need the same time" |
| Bytes read by a cold first block. Divided by 512 KiB per second this gives a lower limit for the disk time on the server too, if the same files are cold | "The server cache is cold" or "is warm" |
| S minus C = gain of the cache package on this machine. N minus C is only the upper limit. The October cache used hash-checked files; C uses time-checked files, so C is slightly faster | A direct comparison with the October times: other release, other files, other CPU |
| If 2 x CPU seconds + 0.5 s is above 3.0 s on the runner: build the cache package now | If it is below 3.0 s: a promise that the server passes |
| `GAP`, `FIRST`, `MID` and `SLOWEST` of stage B: how soon the job reached its first block after a warm start test, and whether its first block was as fast as the median block | That files stay warm for the same time on the server, which has other load and less free memory |

October, for orientation only: the imports took 990 and 1,060 ms with a cache under the CPU limit, about 1.5 s of CPU without a cache, and the job of the older release took 200.7 s (S5). There is no common measured program, so there is no conversion factor. **The start test on the server decides.**

## 9. Form in GitHub

- Own workflow file. It starts only on a push to the working branch that changes the small-run tools, the two line modules of the Linux soak or this workflow. The two general workflows still run on every push, as today.
- A second checkout takes P2 by its full commit number. The commit and tree numbers are checked before and after.
- Results are short lines with fixed keys and a small set of characters, published as notices. They can be read without a login. Logs are not needed. No file is uploaded.
- Every key of a stage is written; a value that was not reached is `NA`. A missing or wrong line file is an error of the job, and a stage that did not start is named as not reached.
- Estimated time: 12 to 20 minutes for each run of all three stages. Standard runners are free for public repositories.
- The lines hold only counts, times, versions and fixed codes. The one exception is the fault line.

Lines of stage A:

| Key | Content |
| --- | --- |
| `RH_A_MAJORS` | major and minor numbers of Node, systemd, Python, PostgreSQL and the kernel |
| `RH_A_STATUS` | `PASS` or `FAIL`, the step, the code, and the start file of the later stages (`FILE:S` or `FILE:C`) |
| `RH_A_RUNNER` | the four controllers, the file system, and whether the storage folder is on a partition |
| `RH_A_SOURCE` | commit, tree and state of P2, Python cache entries of the release and of the package folder, and whether `pydantic` is found without and with the package folder |
| `RH_A_PLAN` | number of PLAN runs, equal contract hash, equal row counts, number of bars |
| `RH_A_S`, `RH_A_N`, `RH_A_C` | `BAR:OK`, `BAR:READY`, `BAR:BLOCK` or `BAR:NA`, then one group `n:CODE:ready:row:block:cpu:throttled:readKiB:processes` for each try; in `RH_A_S` the last group, number 4, is the first try after the file cache was dropped |
| `RH_A_CLEAN` | storage names, units, row counts, source and the empty cache folder after all runs |
| `RH_A_REFUSE` | exit of the start file for a wrong module, an extra argument and another path |
| `RH_A_KEPT` | the two runs with leftovers, without and with `kept`: `exit:refusal:tries` of each; a run that was not reached is `NA` |
| `RH_A_FAULT` | `none`, or the step, the error name, the code, the message and the last telling lines of the error log, cleaned to the small set of characters and cut at 900. It comes from the runner with synthetic data, and it can name paths of the runner |

The step names are `START`, `RUNNER`, `SOURCE`, `PYTHON`, `WORLD`, `PLAN`, `START_S`, `START_N`, `START_C`, `START_COLD`, `REFUSE`, `KEPT`, `END`, `CLEANUP` and `DONE`. A failure before the driver starts is named in an annotation of the setup step.

Lines of stage B. All times are in milliseconds.

| Key | Content |
| --- | --- |
| `RH_B_STATUS` | `PASS` or `FAIL`, the step, the code and the start file (`FILE:S` or `FILE:C`) |
| `RH_B_WRONGUNIT` | exit of the wrong unit, whether the ready line came, and whether the log names the unit check |
| `RH_B_WORKER` | ready line, label of the storage lock at start, unit state, stop mode, stop limit in seconds, and the time from start to the ready line |
| `RH_B_IDLE` | after 20 s: still active, requests to the health page, research units, storage records |
| `RH_B_SUBMIT` | time bar of the first and of the second start test (`OK`, `READY`, `BLOCK`), outcome of SUBMIT, and whether its contract hash is that of PLAN |
| `RH_B_JOB` | job state, phase, foundation state and attempts |
| `RH_B_STEPS` | evaluations started, finished steps, chunk rows, candidate rows, blocks by the rows and the stored block size, most units at once, audit events queued, prepared and finished, I/O launch and ledger rows |
| `RH_B_TIME` | job from stored to ended, used runtime, runtime divided by blocks (with the preparation of the data set), PLAN, SUBMIT, gap from the last start test unit to the first job unit, first block, slowest block, blocks seen by the watch, and the median block |
| `RH_B_STORE` | new data set folders, new ATR files, other changes of names, records, pending entries and lock names |
| `RH_B_STOP` | time of the stop, unit state and result, research units, and whether storage names and source are unchanged |
| `RH_B_FAULT` | as `RH_A_FAULT`, with lines of the worker log and, for a fault of the start test or of the job, of the evaluator outside a unit. For the start test the message holds each try: a good one as in `RH_A_S` with the written bytes after it |

The step names are `START`, `SOURCE`, `WORLD`, `PLAN`, `START_ONE`, `WRONG_UNIT`, `WORKER`, `IDLE`, `START_TWO`, `SUBMIT`, `WAIT`, `DATABASE`, `STORAGE`, `STOP`, `END`, `CLEANUP` and `DONE`. The workflow runs stage B only after a passed stage A.

## 10. Not covered

The server itself: its load, free room, limits, settings, database role, page server and trading worker; the private script and the real Bot; the sealed server tool; trades, stress and final test steps; a power loss or a killed worker; and the recovery steps of [recovery.md](recovery.md).
