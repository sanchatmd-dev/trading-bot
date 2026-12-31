# Small research run: one limited run on the present release, then research off

Status on 2026-12-28: **Nothing here is a permission.** Package 1 of the plan was written on 2026-12-23. The RW day has passed and is closed. The owner has accepted the decisions of section 8. The server tool is built, tested and sealed locally. On 2026-12-30 its first step ran on staging and refused at the check of the Python folder, before any change; the run did not start. The second round of the tool was sealed on 2026-12-30: it adds a read-only look in the daytime before the evening. That look ran on staging on 2026-12-31 and passed. The numbers on these pages are those of the first round; where they differ, the guide inside the sealed tool counts. The next evening is not fixed.

This packet describes one small research run on staging (Spot, Paper only). The aim is technical: show that the present release can run one limited research job under its real limits, store a readable result and close research again. The aim is not a good strategy result.

| Document | Content |
| --- | --- |
| This file | purpose, pass rule, steps, storage rule, meaning of the result, owner decisions |
| [request-sheet.md](request-sheet.md) | the exact request, the request key rule and the code contract |
| [recovery.md](recovery.md) | what happens and what to do when something fails |
| [owner-page-th.md](owner-page-th.md) | one page in Thai for the owner |
| [linux-rehearsal.md](linux-rehearsal.md) | the start test, and a rehearsal of the whole run on a public Linux runner with synthetic data |

Short names: P2 = the source of release `e579635`, the release that staging runs as P'' ([Roadmap](../../ROADMAP.md), entry of 2026-12-20). Code places are paths in P2. Plan = the local plan of 2026-12-23, revision 2.1, with its independent check. It is not tracked. S5 = [checkpoint of 2 October](../../STAGING_STEP5_CHECKPOINT_2026-10-02.md). "Estimate" is a word of the plan and stays an estimate here.

Words: a **step** is one fixed program of one sealed server tool. **PLAN** is the real submit code in a transaction that is always rolled back. **SUBMIT** is the same code with a commit. A **block** is up to 1,000 bars in one Python process (`src/quant-research/research-contract-v2.js:147`; `src/postgres/quant-research-foundation.js:302`). **RW** and **RWR** are the two lanes of the earlier staging day that this run waits for.

## 1. When it can start

1. RW has passed and RWR is done (met: the RW day is closed). No job of any kind is open (plan section 3).
2. The owner has fixed the evening (decision 6), and a separate GO message exists. This packet does not contain, propose or replace such a message.
3. All checks of plan section 5 are green. Any difference means no run.

## 2. Pass rule

All seven points are needed (plan section 1).

| # | Point | Source of the fact |
| --- | --- | --- |
| 1 | Exactly one new job, with the contract hash that PREP showed | request sheet, C5 |
| 2 | Job status `NO_VALID_CANDIDATE` or `SUCCEEDED`, phase `COMPLETE`, foundation row `SUCCEEDED` | `src/postgres/quant-research-foundation.js:345-347`; `src/postgres/quant-research-worker.js:115, 137` |
| 3 | 21 of 21 candidates, all ten inputs varied, completion reason and `holdout_evaluated` recorded | `src/postgres/quant-research-worker.js:109-137` |
| 4 | Total time, time per step and number of attempts recorded. With more than one attempt the result counts, but the time is "not clean" | plan section 1 |
| 5 | No open job, child process or launch. No new storage reservation record and no new pending file. New records only as in section 3 | plan section 1 |
| 6 | The research worker is stopped with proof, its temporary settings are archived, and the page server process is unchanged | plan section 1 |
| 7 | The owner opens the result while research is closed | plan section 1 |

- **"No valid candidate" is a pass.** It is also the likely result. No rule is made easier to avoid it.
- `FAILED`, `TIMED_OUT` or `CANCELLED` is stored, but it is not a pass. There is no automatic second try.

## 3. Records that are expected and stay

| Place | Expected change | Source |
| --- | --- | --- |
| `quant_jobs`, `quant_foundation_jobs`, `quant_research_foundation` | one new row each | `src/postgres/quant-research.js:158-163` |
| `quant_foundation_owners` | one new row, only if the owner had none | `src/postgres/quant-research.js:161` |
| `quant_research_chunks` | one row that names the data set, and one row for each finished step | `src/postgres/quant-research-foundation.js:265, 296` |
| `quant_job_steps` | one result row for each finished step | `src/postgres/quant-research-foundation.js:324` |
| `audit` | three rows: queued, prepared, finished | `src/postgres/quant-research.js:165`; `src/postgres/quant-research-foundation.js:274, 347` |
| Data folder | at most one new data set folder and one new ATR file | `src/quant-research/research-dataset-store.js:56-77` |
| Start file | one small file in its own folder, only if PREP wrote it | plan sections 1 and 3 |
| Counters and sequence numbers | may rise. The number of an `audit` row that PLAN wrote and rolled back stays used | request sheet, C11 |

This storage state is the new reference for later lanes. A later lane with old fixed counts will refuse.

## 4. The three steps

| Step | What it may change | What it may never do |
| --- | --- | --- |
| **PREP** | Nothing that stays, with three exceptions: used sequence numbers, one small start file, and one 4,096-byte storage record if a start-test process is not proven stopped | commit a job; start the research worker, the page server or the trading worker |
| **RUN** | temporary settings of the research worker; the research worker process; the one job and the records of section 3 | touch the page server or the trading worker; submit twice; use a second request key |
| **ARCHIVE** | moves the temporary settings away, so the worker goes back to its recorded stopped state. If needed, it first cancels an open job and stops the worker | start anything |

**PREP is not read-only.** PLAN takes the scheduler lock, writes rows, locks the owner and Bot rows for a moment and then always throws, because a normal return would commit (`src/postgres/db.js:89-106`; `src/postgres/quant-research.js:80-81, 158-168, 194-195`). The start test makes one 4,096-byte storage record for each process and releases it (`src/quant-research/process-supervisor.js:90`). A request for a GO must say this.

### 4.1 Order

1. The tool with all three steps is sealed.
2. The owner decides about the GO message. One message covers PREP, RUN and ARCHIVE (decision 5).
3. PREP runs PLAN twice, with the planned settings in the process environment only, and gives the contract hash and the storage list. A sealed fill step writes them into RUN. Root checks them and shows the hash in chat. The owner answers with one line before RUN. No answer is needed before ARCHIVE. A lost PREP ends the evening.
4. RUN, part 1: all values equal to PREP; PLAN with the same hash; then the start test, built from the contract of this PLAN. A stop here needs no ARCHIVE. If a start-test process is not proven stopped, the message ends.
5. RUN, part 2: settings; read them back (right release, stop mode mixed, 90 s stop limit, no automatic restart, research flags 1,1,1,0,0 in the order `QUANT_RESEARCH_ENABLED`, `QUANT_RESEARCH_FOUNDATION_ENABLED`, `QUANT_PROFILE_V2_ENABLED`, `QUANT_PROFILE_V2_ENROLLMENT_ENABLED`, `QUANT_PREFLIGHT_ENABLED`; Python path); worker start, ready line, at least 20 s idle with good health.
6. RUN, part 3: PLAN again, then SUBMIT. SUBMIT compares the hash in its own transaction.
7. RUN, part 4: wait, stop with proof, last reads.
8. ARCHIVE. If RUN had an effect, ARCHIVE follows in every case. ARCHIVE may repeat once (decision 14). RUN runs once for each message (decision 15).

A step starts only if the step before ended as written. The first refusal without an effect ends the message (plan section 3).

### 4.2 Start test

| Try | Bar | Source |
| --- | --- | --- |
| 1 | only recorded | plan 4(d) |
| 2 and 3 | ready at most 1,500 ms after the start, whole block at most 3.5 s | plan 4(d); the product limit for ready is 3,000 ms (`process-supervisor.js:247`) and stays as it is |

It uses the first 1,000 bars. They are warm-up bars, so no result comes out. No Python file cache is built first (decision 9).

### 4.3 Time (all estimates of the plan)

| Part | Time |
| --- | --- |
| PREP | tool limit 1,180 s (about 20 min) |
| Fill and check | 30 min |
| RUN | 10 to 40 min; tool limit 3,640 s |
| ARCHIVE | 15 min; tool limit 1,650 s |
| Owner needs | 2 to 2.5 h, and stays reachable until the ARCHIVE result is judged; the message can take up to 4 h |
| Processes, search only | 105: 168 s at 1.6 s each, 368 s at 3.5 s each |
| Processes, all steps (largest) | 216: 346 s at 1.6 s each, 756 s at 3.5 s each |
| Wait after a lost receipt | PREP 1,325 s, RUN 3,785 s, ARCHIVE 1,795 s, each counted from the GO time plus 120 s |

With W as the start of the window, the GO message is valid from W to W+240 min (decision 14). The last starts are PREP at W+15 min, RUN at W+60 min and ARCHIVE at W+180 min. The proposed W is 19:00 Thai time; the evening itself is open. If the message has ended before ARCHIVE, ARCHIVE needs its own GO.

## 5. Storage rule

1. The records in the storage folder must equal the list of PREP by name and count, before RUN and again at the end.
2. Old records of the RW day may stay, at most 4 (decision 8). They only use room (`src/quant-research/storage-budget.js:317-384`). They must still be there, unchanged, at the end. The limit of 3 of the RW lane does not apply. A job that was stopped hard can also leave small lock folders, temporary record names and bytes in pending folders. The input of the start test must then name each count in its key `kept` (limits and rules: [request-sheet.md](request-sheet.md), section 8).
3. Room must be enough for 7,473,152 bytes (bars), 2,097,152 bytes (ATR file) and 4,096 bytes for each process. Sources: 5,250 x 1,024 + 2,097,152 (`src/quant-research/dataset-store.js:9, 82`); `src/quant-research/research-dataset-store.js:10, 68`; `src/quant-research/process-supervisor.js:90`.
4. If room is not enough, there is no run. A clean-up is a separate round: at least 24 h, own GOs, and Paper stopped for up to about 20 min.

## 6. Freeze

From the GO until RUN has ended for the Bot (plan 4(c)), and until ARCHIVE is judged for the server, releases, restarts and the owner PC:

- **This Bot:** no Run, Pause, Stop or Reset (`src/postgres/store.js:255, 282`); no saved risk change; no Paper capital change (`src/postgres/ledger.js:40`); no setup generated, activated or revoked (`src/postgres/pine-bridge-readiness.js:54`); no script connected, disconnected or changed; no change of Bot or owner status.
- **System:** no new release; no settings change for the page server or a worker; no other research, data, profile or Preflight job.
- **Allowed:** normal Paper signals and fills. The checks compare only the configured capital and the last funding row (`src/postgres/pine-bridge-readiness.js:22-33`).

The worker repeats these checks during the job (`src/postgres/quant-research-foundation.js:94-109`). A change ends the job.

**Owner PC:** Windows Update paused, sleep off, no other heavy work. The owner stays reachable (plan section 5, check 11).

## 7. What the run proves

| It proves, if it passes | It does not prove |
| --- | --- |
| This release can run one limited Python research job under its real limits | Submit from the page. The last proof is the run of 2 October |
| It stores a result that the owner can read | The stress and final-test steps, if the search finds nothing (likely) |
| It shows the time of each step | Larger runs, or 100 candidates |
| It stops cleanly, and research stays closed | Any value of the strategy, a recommendation, or a Bot package |

The result can never support a Bot package, because the run of 2 October already searched these dates (plan 4(b)). The job record names the owner, although the tool submitted the job.

## 8. Owner decisions

The owner has accepted the recommendations below. Decision 6, the evening, is open. Numbers 11 to 13 are not part of this table. An answer here is not a permission to run.

| # | Question | Accepted answer |
| --- | --- | --- |
| 1 | May the checked server tool submit this one job, instead of a click on the page? | Yes. The job record names you as owner. The page submit stays unproven on this release |
| 2 | Use the old dates, 2026-09-27 17:31 to 2026-10-01 09:00 UTC, that were already searched? | Yes. 0 new days, no unseen test data. The result can never support a Bot package |
| 3 | Use the Bot of the 2 October run with the same ten inputs? | Yes |
| 4 | One try only, and no stop button during the run? | Yes. If it fails: stop, find the cause, ask again |
| 5 | One GO message with three fixed steps, or three messages with a stop between them? | One. The hash does not exist yet when you send it; Root shows it before RUN starts, and you answer with one line |
| 6 | Which evening after the RW day? | Open. It needs 2 to 2.5 h (estimate) |
| 7 | Do you accept the freeze of section 6? If the Bot is no longer usable: stop, repair in a separate round | Yes |
| 8 | May old storage records of the RW day stay, if there is enough room? | Yes |
| 9 | Build a Python file cache only if the start test fails without it? | Yes. If it fails, one more evening is needed |
| 10 | Accept that the page submit and the stress and final-test steps may stay unproven? | Yes |
| 14 | How long is the message valid, and may ARCHIVE repeat? | 4 hours. ARCHIVE may repeat once |
| 15 | How often may RUN run? | Once for each message |
| 16 | Does a result with an unclean time count? | Yes. Its time is not used |
| 17 | What if a row cannot be closed? | It gets its own repair window on another day |

One request that needs no GO: open "Risk manager", then "Readiness report", with this Bot selected, and tell Root what it shows. It takes about 5 minutes, outside a server window, at a time that Root names. The report saves nothing and starts nothing (`src/postgres/pf3-readiness-service.js:9-11`).

## 9. Not known today

The live state of the server, its health limits, its free room and the state of the Bot. The real block time of this release. Whether the old start file fits this release. The limits in seconds are those of the sealed tool. They are upper limits, not times measured on the server.
