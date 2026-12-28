# Small research run: recovery

Status on 2026-12-28: **Nothing here is a permission.** The server tool is sealed locally and has not run on a server. Every repair that is named here needs its own decision of the owner.

Short names as in [README.md](README.md). QR, QF, SCH = the files of the [request sheet](request-sheet.md). REC = `src/postgres/quant-foundation-recovery.js`. "C8" and other C numbers are paragraphs of the code contract there. Basis: plan section 6 and the independent check of the plan.

## 1. Three rules for every case

1. **Never submit a second time.** A lost answer is solved by a read of the same request key (C8).
2. **Never stop the research worker by hand.** The worker that started a process is the only online part that can close its row. A new worker leaves the row open (QF:146-160).
3. **If RUN had an effect, ARCHIVE follows.** If the GO message has ended before ARCHIVE, ARCHIVE needs its own GO. ARCHIVE may repeat once. RUN is never repeated.

## 2. Table of cases

| Case | What happens | What we do | Source |
| --- | --- | --- | --- |
| The answer of PREP is lost | PREP may still work on the server | The evening ends. Read nothing until 1,325 s after the GO time plus 120 s | tool limits |
| PREP refuses before it wrote anything | Nothing stays, except used sequence numbers | The message ends. Find the cause. A new evening | plan section 3 |
| PREP stops after it wrote the start file | The file stays. It changes no service | No ARCHIVE and no own GO for the file. The next PREP accepts it only if the folder holds exactly the sealed files: same names, hash, owner and mode, and no link | plan section 3 |
| A start-test process is not proven stopped, in PREP or RUN | One 4,096-byte storage record may stay, and perhaps the process | The message ends. The next PREP first proves that no such process is left | plan section 3; `src/quant-research/process-supervisor.js:90, 191-192` |
| PLAN, SUBMIT, READ or CANCEL gets 55P03 | The live worker or another writer holds the scheduler. This try wrote nothing | Repeat after 500 ms, for at most 30 s; CANCEL at most 120 s (C7) | plan 4(a); SCH:149-161 |
| Contract hash in RUN differs from PREP | Bot, policy, capital, bars, release or settings changed | No submit. Before the settings of RUN part 2: the message ends. After them: stop the worker with proof, then ARCHIVE | plan section 3; C5 |
| Worker not ready, or not idle with good health | Nothing was submitted | RUN stops it with proof, then ARCHIVE. No second start | plan section 6 |
| SUBMIT answer lost | The job may exist | READ with the same key. Found: go on. Not found: stop. Not readable: treat as a lost receipt | plan section 6; C8 |
| One bad health reading during the run | The job pauses and goes on from the last block. The 900 s keep running | Wait. The time is "not clean" | SCH:213-218, 311 |
| Third health pause | The product cancels the job. The result is `FAILED` or `TIMED_OUT` | Not a pass. ARCHIVE | SCH:163-166, 311; QF:163-168 |
| Job does not end | With good health the product ends it at the next check after 900 s. With bad health it can stay open | RUN cancels at the deadline plus 60 s in every case, **while the worker still runs**. It waits at most 120 s until both rows are final. Then it stops the worker with proof | SCH:160-166; QR:198-206; plan section 6 |
| CANCEL gets no lock in 120 s, or the rows are not final after 120 s | The job may still be open | Stop the worker with proof. A normal stop ends a running job. A paused or waiting job stays open, and ARCHIVE cancels it. ARCHIVE reads the rows first | [durable jobs](../../QL_3A_DURABLE_JOBS.md), "Cancellation and recovery"; plan section 6 |
| CANCEL answers `NOT_FOUND` because the owner or the Bot is not active | This call changed nothing. The job may be open or already final | READ first. If the job is final: go on. If it is open: stop the worker with proof, then ARCHIVE. The same cancel refuses again while the account is not active, so the open row then needs a later step, with the owner's decision. The freeze forbids this status change | QR:197; `src/postgres/pine-bridge.js:16-19` |
| Row stays `STOPPING` | It blocks every job kind of the research program, and the idle check before a later release step. Paper trading goes on | Leave the row. See section 4 | SCH:154-158; `scripts/check-quant-foundation-idle.mjs:15, 23` |
| Job cancelled or failed | One 4,096-byte storage record may stay | Leave it. It only uses room. See section 3 for the proof | plan section 6 |
| Owner wants to stop | There is no page button, because the page route is closed (QR:214) | RUN ends by itself. See section 5 | plan section 6 |
| Receipt of RUN lost, or the PC restarts during RUN | RUN may still work on the server | Read nothing until 3,785 s after the GO time plus 120 s. Then ARCHIVE: it first reads job, worker, processes and storage, then cancels an open job, stops the worker and archives. No extra read step. Never repeat RUN | plan section 6 |
| Receipt of ARCHIVE lost | ARCHIVE may still work on the server | Read nothing until 1,795 s after the GO time plus 120 s. Then the second and last attempt | tool limits |
| Server restarts | The worker does not start by itself | ARCHIVE. An open running row: see section 4 | plan section 6 |
| Bot no longer READY, or stale | PLAN refuses (C10). During the run the worker ends the job | Stop. The repair of the Bot is a separate round | QF:94-109; plan 4(c) |

## 3. Proof that no process is left

Use three facts together: the system units of the server, the foundation row, and the launch table. Do not use the unit name in the block rows alone. After a cancelled or failed block that name can stay, because only a finished block clears it (QF:309, 323).

## 4. A row that stays `STOPPING`

1. A new worker never closes it. Only the offline repair can (QF:152-157).
2. The repair needs the research worker stopped and masked, and no page server or other worker active, because it needs the maintenance lock alone and each of them holds a share of it (REC:104-106, 198, 207-208; `src/postgres/db.js:111-123`).
3. So it needs its own window, its own GO, and stopped Paper services.
4. Plan this window before any other research job or release step. It adds one message (plan section 3).

## 5. How RUN ends by itself

| Moment | Time after the submit |
| --- | --- |
| The deadline of the job | 900 s |
| RUN starts the cancel, if the job is still open | 960 s |
| Longest cancel: 120 s for the lock and 120 s for both final rows | about 240 s more; the hard limit of the CANCEL process is 300 s (C8) |
| Stop of the worker with proof | after the cancel; the stop limit of the service is 90 s |

The plan says "at the latest 960 s after the submit plus the stop proof". That is right for the start of the cancel. The two limits of 120 s come on top.

## 6. Extra messages and time

| If | Extra messages | Extra time (estimate) |
| --- | --- | --- |
| PREP finds a problem | 1, on a new evening | the repair time |
| The start test fails without a file cache | 1, on a new evening, with the cache build first | 2 to 4 days |
| Not enough storage room | 2: clean-up, then a new evening | at least 24 h; Paper stopped for up to about 20 min |
| A row stays `STOPPING` | 1: the repair, on another day | an own window; Paper services stopped |
