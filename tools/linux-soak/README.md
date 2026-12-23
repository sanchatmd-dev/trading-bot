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

A job of set `sweep` can end by itself before its moment comes. The tool looks at the job once more just before
the signal; if the job has ended, the signal is sent all the same and the stop counts as `over`. Such a stop is
not an early stop, and its job state and terminal line are not judged. The unit stop, what stayed behind and the
product's own stop proof are still judged.

## Reading the lines

Each job publishes its lines as notice annotations named `LINUX_SOAK <set> <shard> <KEY>`. A value is a list of
`name_value` items. `none` means empty and `other` means a word that the tool does not know. The sets `plain` and
`sweep` run in two shards each; each shard is a job of its own with its own numbers and its own verdict.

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
| `LS_C01` to `LS_C16` | Set `sweep`, one line per moment (`at_` ms): stops with a signal (`n`), with a started unit (`spawn`), after the job had ended (`over`), early stops, leaking stops, stops that left new data set records (`dsleft`), payload already released in the last look (`rel`), and the offsets and stop times. A moment that no cycle reached has `n_0` and `none`. |
| `LS_FIRST` | All fields of the first leak. |
| `LS_VERDICT` | Verdict and number of stops for SIGTERM (`term`) and for cancel, and `asday`. In set `sweep`: the verdict, the stops with a started unit (`n`), the moments with enough of them (`cells`), `over`, `early` and `asday`. |
| `LS_FAULT` | The first error: step, name, code, message, and the last error in the worker log or its last three lines. |

Only stops with a started unit count for the bound. SIGTERM stops and cancels have separate numbers and
separate bounds; one does not speak for the other. The bound assumes independent stops with one constant rate.
It holds only for this runner and this load; zero leaks does not mean that the rate is zero. In set `sweep` the
bound also counts `over` stops, which test no stop of a running job.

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

## What a green result does not prove

- Registration time and load of any other host.
- A host with other write-back settings, another file system or another systemd version.
- Stop moments that the runs did not hit. A narrow bad window can be missed.
- A start with cold files. The tool reads the program files first, and the user manager is new and idle.
- A stop during the calculation at any other moment. The stops of `smoke` and `plain` come at the start of the
  run. Set `sweep` covers chosen moments up to 3 seconds after the run start, with about 50 stops each per shard; a
  narrow bad window can still be missed, and a moment after the end of the job tests no stop of the calculation.
- `systemctl stop` while a job runs. The tool sends SIGTERM to the main process with `systemctl kill`.
- Any behaviour of a release other than the tested commit.
