# Linux soak

The Linux soak repeats the service cycle of the research worker on a GitHub runner (`ubuntu-24.04`) and counts
what stays behind. One cycle enqueues a synthetic PROFILE job, starts the worker as a systemd user unit, stops
it while the job runs (by cancel, or by SIGTERM to the worker), and looks at the storage root, the units, the
job, its launch and its ledger. After a full cycle the worker starts again and must leave the job alone.

It tests one fixed release commit, checked out into the folder `release`: unchanged product files, one constant
replaced in memory.

## What is synthetic

- The database is a fresh PostgreSQL 16 service of the job.
- The owner, script, deployment and price data are the fixtures of the release tests. The raw data set is 515
  one-minute bars built in the tool; nothing is downloaded from an exchange.
- The policy is the test fixture policy with the environment set to `staging`.

## The one stand-in inside the worker

The worker accepts PROFILE jobs for one accepted script only. `worker-preload.mjs` makes that one value return
the hash of the synthetic script. Nothing else is patched.

The worker asks a small local page of the tool for the health of the API, with wide limits, so the health gate
only delays the claim.

The tool adds one trigger of its own to the test database. It writes each launch state into a side table, so
that the tool can tell whether a payload was ever released.

## Settings of the runner

The runner uses fixed write-back settings that match the test policy. The result says nothing about a host with
other settings. The I/O limit of the worker and of the calculation unit is 512 KiB per second.

## Sets

| Set | What it does |
| --- | --- |
| `smoke` | One full cycle with long waits. Both stops must come within 500 ms after the run start. The SIGTERM must meet a started unit; for the cancel, `LS_J1` says whether it did (`spawn_yes`). |
| `plain` | A bench of 200 harmless units, then full and short cycles for the given minutes. |
| `control` | Positive controls: `systemd-run` is delayed by 5 seconds, or fails at once. Both must leave a leak. |
| `sweep` | Short cycles for the given minutes, with the SIGTERM at 16 chosen moments: 0, 50, 100, 150, 200, 300, 400, 500, 600, 800, 1000, 1250, 1500, 2000, 2500 and 3000 ms after the run start. No bench. The cycles take the 16 moments in turn; each shard starts 8 moments further on. A moment before the first sight of the claim is used as soon as the claim is seen; `off_p50` shows the real offset. |
| `csweep` | Short cycles for the given minutes, with one cancel through the database at 16 chosen moments: 100, 150, 170, 190, 210, 230, 250, 270, 290, 310, 330, 360, 400, 500, 1000 and 3000 ms after the run start. The moment is when the cancel is written; the worker ends the child at its next look, or the child has finished first. After the cancel the worker is stopped as usual. No bench, no second job and no restart. It measures what a cancel leaves behind that falls into the writing of the data set. |

A job of set `sweep` or `csweep` can end by itself before its moment comes. The tool looks at the job once more just
before it acts. In set `sweep` the signal is sent all the same. In set `csweep` no cancel is sent, because the
cancel of an ended job answers something else. A job that ends between that look and the cancel call shows it twice:
the cancel answers with a final state (`CANCELLED` or `SUCCEEDED`), and the final row has that state after one
attempt with no diagnostic. All these stops count as `over`. Such a stop is not an early stop, and its job state and
terminal line are not judged. The unit stop, what stayed behind and the product's own stop proof are still judged.
A cancel that answers `STOPPING` is never `over`: the job must then end `CANCELLED` with no result and no
diagnostic, or it is a deviation.

## The clean store of set `csweep`

The world remembers the names in the storage root and in its reservation folder after the set-up, with the raw data
set and before the first job. After each cycle, with the worker stopped, the tool removes what is new and has a
known form: pending entries, lock folders under a crash name, published data set folders, `atr14-v2-` folders and
reservation records. So every job starts from the same store, and what it leaves is its own. It works only inside
the storage root of its own world and follows no link. A new entry of any other form stays, and the world is built
again; `LS_FAULT` then names it as `NOT_RESTORED`, unless it already holds an error.

## Reading the lines

Each job publishes its lines as notice annotations named `LINUX_SOAK <set> <shard> <KEY>`. A value is a list of
`name_value` items. `none` means empty and `other` means a word that the tool does not know. The set `csweep` runs
in three shards; each shard is a job of its own with its own numbers and its own verdict. The other sets run once.

| Line | Content |
| --- | --- |
| `LS_ENV` | systemd, kernel and Node major versions, CPUs, memory, write-back values before the change. `io_yes` says only that the manager names the controller; `probe_ok` in `LS_SETUP` is the proof. |
| `LS_SETUP` | One word per set-up part: `ok`, `fail` or `todo`. |
| `LS_STAGE` | The last part or step that began, and the cycle number. |
| `LS_J1`, `LS_J2`, `LS_CA`, `LS_CB` | One stop: job state, what stayed, and the offset: ms from the run start until the cancel or signal call had returned, so an upper value. A late stop has none. |
| `LS_STORE` | The three store checks of the smoke cycle. |
| `LS_COUNT` | Cycles and stops. `at_*` counts SIGTERM stops by the launch state in the last look before the signal. |
| `LS_LEAK`, `LS_CASES` | What stayed behind, and the case of each leaking stop. |
| `LS_RATE` | Leaks of started units per kind, and the 95 % upper bound when there was no leak. |
| `LS_REG` | Time from spawn to registration (bench and cycles), and the smallest margin of the 3,000 ms window. |
| `LS_C01` to `LS_C16` | Sets `sweep` and `csweep`, one line per moment (`at_` ms): stops that reached their moment (`n`), with a started unit (`spawn`), after the job had ended (`over`), early stops, leaking stops, stops that left new data set records (`dsleft`), payload already released in the last look (`rel`), and the offsets and stop times. `csweep` adds `ok` and `com`: the `today_ok` stops and the stops with a new published name, both as in `LS_LEFT`. In `csweep` a job that had ended before its moment got no cancel and has no offset. A moment that no cycle reached has `n_0` and `none`. |
| `LS_CRASH` | Set `csweep`: folders of the storage lock under a crash name. `stops` counts the cancels of a started unit whose job was not over. `new` and `old` count the folders `.storage-lock.new-*` and `.storage-lock.old-*` of all cycles. `adopted`: stops whose terminal line says that the lock was adopted. `ds0`, `ds1`, `ds2`: stops that left no, one, or two or more new data set records. `crash_with_ds`: stops with a crash name among the stops with new records. `settled` and `charged`: stops with proof `MEASURED_FINAL_SETTLED` and `UNKNOWN_FINAL_CHARGED`. `run_p50`: the middle run time of those stops, as the terminal line reports it (else until the final row was seen); it ends with the cancel and the stop, so it is not the length of a whole run. |
| `LS_LEFT` | Set `csweep`: what the same stops as in `LS_CRASH` (`n`) left in the store that was not there before the job. `today_ok`: stops after which a strict check of the store finds nothing but dataset records (no crash name, no `.json.tmp`, no new published name, at most two new records). `clean`: nothing new at all. `rec`: at least one new record. `crash`: a crash name. `tmp_alone` and `tmp_pair`: a `.json.tmp` record without or with its final record. `raw`: a new data set folder. `side`: a new `atr14-v2-` folder. `side_part`: a new one without `manifest.json`. `raw_only`: a data set folder without a new `atr14-v2-` folder. `two_forms`: two or more of record, crash name, `.json.tmp` and published name at once. `max_raw`, `max_side`, `max_crash`, `max_tmp`: the largest number in one stop. `other`: stops with an item that is a leak. |
| `LS_FIRST` | All fields of the first leak. In set `csweep` a finding gives way to a later leak of another kind. |
| `LS_VERDICT` | Verdict and number of stops for SIGTERM (`term`) and for cancel, and `asday`. In set `sweep`: the verdict, the stops with a started unit (`n`), the moments with enough of them (`cells`), `over`, `early` and `asday`. Set `csweep` adds `crash`, the cycles that left a crash name; above 0 the job also shows a warning. |
| `LS_FAULT` | The first error: step, name, code, message, and the last error in the worker log or its last three lines. |

Only stops with a started unit count for the bound. SIGTERM stops and cancels have separate numbers and
separate bounds; one does not speak for the other. The bound assumes independent stops with one constant rate.
It holds only for this runner and this load; zero leaks does not mean that the rate is zero. In set `sweep` the
bound also counts `over` stops, which test no stop of a running job; the same holds for set `csweep`.

`PASS` needs at least 100 SIGTERM stops and 8 cancels with a started unit, no leak, no deviation and no broken
cycle. Data set records or pending folders that a stopped calculation leaves after its payload was released are
counted (`dsleft`, `dsover`) but are not a leak. `BROKEN` is a failure before the stop, `DEVIATION` a wrong
result after it. `PASS_WITH_EARLY_STOP` means that some jobs ended by their own stop before the signal had an
effect. `PASS_LOW_MARGIN` means that a start was registered less than one second before the end of the window,
or that no margin could be measured. `asday` counts the cycles that would also pass a stricter readback: the
stopped job cancelled with no diagnostic and no result after one attempt, a clean unit stop, no leak and at most
two new data set records per job.

Set `sweep` has its own rule. `PASS` needs no leak, no deviation and no broken cycle, at least 10 stops with a
signal at every moment, and at least 10 moments that each have 10 or more stops of a started unit whose job was still
running, so neither `over` nor early. Otherwise the word is `SMALL_N`. Early stops do not fail the set. The low margin rule of `plain` is not
used: the set has no bench and judges no margin.

Set `csweep` follows the rule of `sweep`, with `MEASURED` in place of `PASS`, and one difference. What the set
measures is a finding, never a leak: crash names, `.json.tmp` records, data set records with their pending folder
and published names. Records with their folders and published names are no leak item in any set, except data set
records of a job whose payload was never released (`dsearly`). A stop whose only
leak items are crash names or `.json.tmp` records counts in the cell (`leak`), in `LS_CRASH` or `LS_LEFT`, in
`LS_LEAK` (`store`) and in `LS_CASES` (`STORE_OTHER`), but not in the leaks of `LS_RATE`, not for the verdict `LEAK`
and not for the end of the set after five leaking cycles. No new world is built for it; the clean store does that
work. Any other leftover is a leak as usual. So `MEASURED` says that the set has enough stops; it does not say that
nothing was left. Read `crash` and `LS_LEFT`.

## What a green result does not prove

- Registration time and load of any other host.
- A host with other write-back settings, another file system or another systemd version.
- Stop moments that the runs did not hit. A narrow bad window can be missed.
- A start with cold files. The tool reads the program files first, and the user manager is new and idle.
- A stop during the calculation at any other moment. The stops of `smoke` and `plain` come at the start of the
  run. Set `sweep` covers chosen moments up to 3 seconds after the run start, with about 50 stops each per shard; a
  narrow bad window can still be missed, and a moment after the end of the job tests no stop of the calculation.
- How often a cancel leaves a crash folder on another machine. Another disk writes the data set at another speed, so
  the window lies at other moments. The ratio of `LS_CRASH` (`crash_with_ds`) counts, not the number.
- `systemctl stop` while a job runs. The tool sends SIGTERM to the main process with `systemctl kill`.
- Any behaviour of a release other than the tested commit.
