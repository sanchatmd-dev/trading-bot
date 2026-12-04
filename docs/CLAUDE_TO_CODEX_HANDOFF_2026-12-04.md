# Claude to Codex: project and latest-work handoff

Note, 2026-12-04: this handoff was not taken up. At about 18:55 UTC on 2026-12-03 the owner asked this Claude session to continue as sole root at the maximum agent cap and to keep the staging login alive (SB671; SB673 corrects the heading times). The Claude root is the sole root again, and the text below is kept as history of the first request (SB670).

Date: 2026-12-03 UTC (2026-12-04 in Asia/Bangkok). Repository: `sanchatmd-dev/trading-bot`.

## Authority and transfer state

At about 18:05Z on 2026-12-03 the owner asked the Claude root for a text handoff of the latest work and of the whole project to Codex. The Claude root stops dispatch with this handoff. No tool chain, mutant run, rehearsal, PostgreSQL cluster, keep-alive helper or host run is active, and no GO is open or pending. The owner had the Claude staging keep-alive cron cancelled on 2026-12-01. Codex becomes the sole root only after it verifies this handoff, the Git state, file ownership, runtime and its own usage. Claude must not resume as root at the same time.

This is a local file handoff, so delivery and Codex acceptance are not claimed. The ignored entry point is `.qa-local/codex-handoff-2026-12-04/checkpoint.md` in the active worktree. It holds the locations, the evidence inventory with hashes (`manifest.json` beside it) and the exact continuation commands. The REPIN-3 tools, seals, fills, attempt folders and rulings are ignored local evidence. A fresh cloud clone cannot continue the REPIN-3 line; a cloud root can read this document and the tracked records only.

Authority carried:

- Every host effect needs its own owner GO, with the owner awake and reachable for the whole run and the lost-receipt wait. The owner pastes the GO line, and the root checks that it is byte-equal to the requested line before running.
- The owner's standing word on 2026-12-01 binds the next root: r13l chain run 4 waits until the owner says to start it ("wait until I say").
- The owner's earlier Claude-only permissions (the maximum agent cap, usage down to the 3% floor and overnight local work) bind the Claude root only. Codex uses its own column of AGENTS.md and its own usage reading.

## Read order and authoritative sources

1. `AGENTS.md` (Codex column), `.agents/skills/caveman/SKILL.md`, `docs/AGENT_TEAM.md` and `.agents/TASK_PACKET_TEMPLATE.md`.
2. The ignored entry point `.qa-local/codex-handoff-2026-12-04/checkpoint.md`. Then the top notes of `README.md`, `Context.md`, `docs/ROADMAP.md` and `docs/TIME_MANAGEMENT.md`. This commit brings them up to date through ruling SB670. Roadmap owns the next action.
3. For earlier whole-project context: [the 2026-11-20 handoff](CLAUDE_TO_CODEX_HANDOFF_2026-11-20.md) and [the 2026-10-23 handoff](CLAUDE_TO_CODEX_HANDOFF_2026-10-23.md).
4. For the latest work, all of these are ignored local files:
   - rulings SB557 to SB670 in `.qa-local/s6-setb-p5b-design-2026-10-30/root-ruling-sb1.md` (CRLF, append only);
   - the root log `.qa-local/claude-takeover-2026-11-22/INTAKE.md`;
   - the r13l review folder `.qa-local/r13l-review-2026-11-29/`;
   - the J1 designs `.qa-local/j1-recovery-design-2026-11-23/` and `.qa-local/j1g-design-2026-11-26/`;
   - the product-fix proposal `.qa-local/product-fix-design-2026-11-28/product-fix-design-r1.md`.

## Git and ownership

- Active worktree branch: `codex/fe2b-ci-local-fix`.
  - Push only with `git push origin HEAD:refs/heads/codex/app3a-market-wait-checkpoint-gwylmk`. Pushing by branch name pushes a stale local branch and is rejected.
  - Base before this commit: `8aa226b`, equal to origin `-gwylmk`.
  - Never use `main`. No force push, no reset and no `git add -A`.
- The original checkout stays read-only. Its nine dirty paths are unchanged: `docs/ROADMAP.md`, `docs/TIME_MANAGEMENT.md`, `src/postgres/mp-package-store.js`, `test/postgres/mp-package-build.test.mjs` and five untracked test or helper files. Its local `-gwylmk` branch is at `85f5331`.
- Both protected stashes are intact. Never drop or apply either of them:
  - `ae7db28e0494ea502f37b4da806518518bcdef9d` holds owner-protected files.
  - `7a5f3f4c370cb424ed019d966060c242ba14e6ad` holds old RS-5 WIP.
- After this commit the worktree has no tracked change. Since the 2026-11-20 handoff (`e344cb5`), the Claude period changed tracked files in two ways only:
  - status documents and one evidence record (`docs/evidence/PM1_STAGING_UI_READBACK_2026-11-21.json`);
  - two CI systemd probes: the user-manager probe used by check run 137985876396, and the masked-forms probe at `78899f2` and `8aa226b`.
  - No product source, migration or deployment changed. Everything else is local tools, records and host runs.

## Whole-project position

The project is a Spot/Paper trading and research system. It has not been accepted for a production launch. The newest frozen, Root-accepted scorecard is still PM-1 S6 (2026-11-12, source commit `5f05ade`): project 70.28 to 75.75 percent, prototype 76.08 to 81.08 percent. No new percentage may be inferred from this period. The minimal prototype journey, the launch and Live are not accepted, and production is untouched.

Staging, as last recorded. Unit and J1 state date from the GO-J1R a02 restore on 2026-11-29 at 06:35Z, and there has been no host read since:

- **Pins and flags** (last read 2026-11-18 to 2026-11-20; see the 2026-11-20 handoff): the API and the trading worker run the REPIN-3 pin `ab1c1f1`. The QR-2 flag is 1. The QR-3 flag and the five research flags are 0. The GO-J1R a02 gates on 2026-11-29 found the API and trading command lines unchanged.
- **I/O delegation (F1 and F4):** installed on 2026-11-22. In RW a02 the research worker passed READY for the first time.
- **Research worker:** inactive on its old configuration since RWR a02.
- **Stuck job J1:** the foundation row is still STOPPING, with its launch RELEASED and its I/O operation ACTIVE. The research scheduler waits for the offline recovery (J1R).
  - The crashed J1 child left a stale storage lock.
  - J1R a02 left an empty runtime control folder, which stays until a reboot.
- **Market stream and protected units:** the stream runs, and the protected units were active at the last gates.
- **Owner's access:** since about 2026-12-01 the owner's port forward to the staging UI has been refused, and the web login has probably expired. The root never reopens the forward and never enters credentials.

## Latest work, 2026-11-21 to 2026-12-03

The Roadmap top notes hold the full sequence with ruling numbers. In short:

1. **I/O fix and RW a02 (2026-11-21 and 2026-11-22).**
   - F1 added io to the deploy account's delegated controllers (F1-I a02 install, F1-L l03 reload). F4 re-executed the user manager. RC a02 and RC a03 were the read-only checks.
   - RW a02: the research worker passed READY, the first job (J1) was claimed and its owner cancel was accepted. J1 then stayed STOPPING, so RW stopped, and RWR a02 rolled the layer and policy back. Request set a02 is spent. REPIN-3 RW (H3) has not passed.
2. **J1 diagnosis (r13g, GO-JD a01 on 2026-11-23).**
   - J1's I/O child was killed about 27 seconds after it started, and the stop proof was never confirmed.
   - The product's own offline recovery is a crash acknowledgement (OFFLINE_IO_CRASH_ACK).
   - The owner chose a revised mask method (O9 a): a `/dev/null` link in the runtime control folder.
3. **J1 recovery attempts and the survey lane (r13h to r13k).**
   - r13h built J1R and its restore-only partner J1RR.
   - GO-J1R a01 (2026-11-26) refused before any effect (PRE_ENV_SAFETY), because the Paper keys live in the Node env files.
   - r13i fixed that and added the read-only survey lane J1G.
   - GO-J1G a01 and a02 found a monotonic user timer and a D-Bus link. r13j and r13k ruled both.
   - GO-J1G a03 (2026-11-29 06:10Z) answered J1G_CLEAN.
4. **GO-J1R a02 (2026-11-29 06:35Z, sealed r13k).** The run answered J1R_STOPPED_AFTER_EFFECT with EFF_MASK at its MASK_RESEARCH step. By reading the sealed code, the refusal came from the E2 proof right after the mask; the receipt carries no sub-label.
   - The lane restored what it changed: the link was removed, the unit is LOADED again with its fragment equal, the policy was archived and both reloads answered OK.
   - The Paper pair was never stopped, so there was no outage. J1 was not recovered.
   - The likely cause is an inference that no staging run has named yet. On systemd 255, a unit masked by a runtime link reports NeedDaemonReload=yes when it has drop-ins. The CI masked-forms probe recorded this in check run 141263029633 at `8aa226b`, and the staging research unit has 10 drop-ins.
5. **Tool round r13l (owner start 2026-11-29 06:41Z).** Build `.qa-local/s6-staging-repin3-build-r13l-2026-11-29`.
   - EFF_MASK now names which E2 check refused (closed sub-labels), and the masked show forms are recorded as labels and counts.
   - For the masked research unit at E2 only, NeedDaemonReload=yes is accepted under strict conditions:
     - LoadState is masked;
     - the unit is inactive with no job;
     - the link identity is unchanged;
     - the drop-in names equal the gate's names.
   - Any other yes still refuses.
   - The round adds no new host effect and no new bound, and the stated time figures are unchanged.
   - The review and six fix rounds also repaired the mutant harness:
     - Mutant rows that had "killed" only by a crash since r13h were re-run alone and now die by an assertion, or are listed as equivalents with proof.
     - The chain now runs every test pattern unmutated first, as a baseline step.
     - The table has 3731 rows.
6. **r13l chain runs.**
   - Run 1 was void: the baseline step stopped it on a clock-dependent test, which fix round 6 made clock-independent.
   - Run 2 was stopped on a load flake. The chain now reruns failing files alone.
   - Run 3 (2026-11-30, 07:34Z to 18:34Z) was void (SB668). The machine was starved. Free RAM was 0.39 GB during the rehearsals and 0.06 GB just after the run, and the PRE_HEALTH refusal implies under 64 MiB available at that gate.
     - Mutants: 3730 of 3731 killed (one allowlisted).
     - Suites: two files (fr9 and r13h-gate) hit the 900-second per-file timeout.
     - Rehearsals: three failed, including one PRE_HEALTH refusal.
     - TOOL prefix: `6b8c6842`.
   - The diagnosis found that all five failures pass alone (SB669). There is no fix round and no bar change.
   - The fr9 margin is thin: fr9 alone still took 914 seconds against its 900-second per-file timeout (r13h-gate took 747 seconds). Run 4 needs real headroom, not one good reading.
   - Run 4 has not started. On 2026-12-01 the owner said to wait for their word.

## Next action (owner-gated)

1. **r13l chain run 4.** Only when the owner says so.
   - Start bar, read just before the start:
     - at least 1.5 GB of free RAM;
     - CPU clearly below saturation;
     - no foreign whole-disk process.
   - Run it alone, with no other test work on the machine. It takes about 5 hours on a quiet machine and about 11 hours under load.
   - It must reproduce TOOL `6b8c6842`; a different TOOL stops the seal.
2. **After a passing run.** In order:
   1. a ruling entry;
   2. the set-record and the seal;
   3. two independent seal checks and the erratum;
   4. the r13l fill folder (a re-point of the accepted r13k fill folder);
   5. both dry fills.
3. **GO-J1R a03.** Under its own owner GO, built from the sealed r13l template.
   - Before it, the owner restores the port forward and signs in to staging.
   - The owner stays awake and reachable for the whole run (at most about 53 minutes) and the lost-receipt wait.
4. **After J1 is recovered.** Each item needs owner answers and its own GO:
   1. the O12 (b) storage repair;
   2. the product fixes F0, F2 and F3, with owner questions O-12-1 to O-12-3, O-F2-1 to O-F2-3 and O-F3-1. The design is a proposal that is ready for the owner and not accepted for a build.
   3. the RW redesign, then a new RW request set.

## Open items carried

- **r13l build hashes:** the build's `SHA256SUMS` no longer matches 10 rehearsal result files.
  - The SB669 single-file diagnosis rehearsals rewrote them on 2026-11-30 between 19:48Z and 19:56Z.
  - The chain rewrites them and checks the sums only at its end (chain script line 113; SB670 ruling 3), so run 4 is not blocked. No other file differs.
- **Disk and entry count:**
  - Free disk is about 35 GB (93% used, against about 73 GB free on 2026-11-20).
  - `.qa-local` holds about 1.27 million entries. Most sit in the `scratch/` and `rehearsal/` folders of the five build folders r13h to r13l, about 240,000 to 270,000 entries each.
  - The 100,000-entry cap belongs to the sealed set C admission scans. The REPIN-3 fills were admitted on 2026-11-29 with these folders present.
  - Before any admission that uses a set C scan, recount and archive the sealed build folders r13h to r13k outside the worktree; their sealed snapshots live in the review folders.
- **Residuals:**
  - The J1RR GONE-branch read is unlabelled (SB654 Q2).
  - A drop-in content change that keeps the same name before the mask reload passes the gates (an older residual that r13l does not widen).
- **Backlog:**
  - mutant-harness ERROR status for runs that print no summary;
  - the TR track;
  - the OPS1-E8 pages;
  - QR-3 stays off.

## Runtime, usage and gates

- **At handoff (2026-12-03, about 18:10Z):**
  - Windows, local Node 24.19.0. There is no PostgreSQL process and no Root node or chain process. The Codex desktop runtime is running.
  - Free RAM is about 0.8 GB, because the machine is shared with the owner's other sessions.
- **Usage:**
  - Claude weekly usage is 3% used (it reset on 2026-12-02).
  - Codex usage is separate and unknown to Claude. Read it before dispatch and keep the 3% reserve.
- **Gates (unchanged):**
  - Spot/Paper only; `BINANCE:BTCUSDT` Spot 1m; reduce-only EXIT; immutable research evidence and independent holdout gates.
  - No Live, guard reset, Best Inputs apply or optimizer loop.
  - No deployment, migration or host change without its own packet and owner GO.

## Incoming root checklist

1. Confirm that the Claude root is stopped and no other root commands this checkout. Open the ignored entry point.
2. Verify the worktree state:
   - the branch, HEAD and remote;
   - both stashes;
   - the original checkout's nine dirty paths.
3. Verify the evidence:
   - every hash in `manifest.json`;
   - the r13k sealed snapshot (`sha256sum -c` of SHA256SUMS);
   - the r13l build state as described above.
4. Read the machine state: free RAM, disk and running processes. Read Codex usage. Record the actual Codex model and effort, or UNKNOWN.
5. Ask the owner whether r13l chain run 4 may start. Do not start it without that word.
6. Before any dispatch, write the packet: exact paths, acceptance evidence, stop condition, usage reservation and one writer per file. Root keeps acceptance, Git integration and GO decisions.

This handoff is documentation and checkpoint work only. It claims no new product test, runtime acceptance, deployment or progress percentage. The project and the prototype remain incomplete.
