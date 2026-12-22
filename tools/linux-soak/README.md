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

## The one stand-in

The worker accepts PROFILE jobs for one accepted script only. `worker-preload.mjs` makes that one value return
the hash of the synthetic script. Nothing else is patched.

The tool adds one trigger of its own to the test database. It writes each launch state into a side table, so
that the tool can tell whether a payload was ever released.

## Settings of the runner

The runner uses fixed write-back settings that match the test policy. The result says nothing about a host with
other settings. The I/O limit of the worker and of the calculation unit is 512 KiB per second.

## Sets

| Set | What it does |
| --- | --- |
| `smoke` | One full cycle with long waits. Both stops must come within 500 ms after the run start. |
| `plain` | A bench of 200 harmless units, then full and short cycles for the given minutes. |
| `control` | Positive controls: `systemd-run` is delayed by 5 seconds, or fails at once. Both must leave a leak. |

## Reading the lines

Each job publishes its lines as notice annotations named `LINUX_SOAK <set> <KEY>`. A value is a list of
`name_value` items. `none` means empty and `other` means a word that the tool does not know.

| Line | Content |
| --- | --- |
| `LS_ENV` | systemd, kernel and Node major versions, CPUs, memory, write-back values before the change. |
| `LS_SETUP` | One word per set-up part: `ok`, `fail` or `todo`. |
| `LS_STAGE` | The last part or step that began, and the cycle number. |
| `LS_J1`, `LS_J2`, `LS_CA`, `LS_CB` | One stop: job state, offset of the stop after the run start in ms, what stayed. |
| `LS_STORE` | The three store checks of the smoke cycle. |
| `LS_COUNT` | Cycles and stops. `at_*` counts SIGTERM stops by the launch state at the signal. |
| `LS_LEAK`, `LS_CASES` | What stayed behind, and the case of each leaking stop. |
| `LS_RATE` | Leaks of started units per kind, and the 95 % upper bound when there was no leak. |
| `LS_REG` | Time from spawn to registration (bench and cycles), and the smallest margin of the 3,000 ms window. |
| `LS_FIRST` | All fields of the first leak. |
| `LS_VERDICT` | Verdict and number of stops for SIGTERM (`term`) and for cancel, and `asday`. |
| `LS_FAULT` | The first error: step, name, code, message, and the last error in the worker log or its last three lines. |

Only stops with a started unit count for the bound. SIGTERM stops and cancels have separate numbers and
separate bounds; one does not speak for the other.

`PASS` needs at least 100 SIGTERM stops and 8 cancels with a started unit, no leak, no deviation and no broken
cycle. `BROKEN` is a failure before the stop, `DEVIATION` a wrong result after it. `PASS_WITH_EARLY_STOP` means
that some jobs ended by their own stop before the signal had an effect. `PASS_LOW_MARGIN` means that a start
was registered less than one second before the end of the window. `asday` counts the cycles that would also pass
a stricter readback: the stopped job cancelled with no diagnostic and no result after one attempt, a clean unit
stop, nothing left in the store and at most two new data set records per job.

## What a green result does not prove

- Registration time and load of any other host.
- A host with other write-back settings, another file system or another systemd version.
- Stop moments that the runs did not hit. A narrow bad window can be missed.
- Any behaviour of a release other than the tested commit.
