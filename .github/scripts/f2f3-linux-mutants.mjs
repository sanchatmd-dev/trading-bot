// Temporary, owner decision O-F2-6, remove before merge.
// Proves on a Linux runner that test/quant-storage-budget.test.js kills three
// mutants whose killing rows skip off Linux. Mutates only the runner's own
// checkout; every mutation is restored in a finally block and verified by sha256.
// Modes: --check (read only, count finds) and --run (CI only).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TIMEOUT_MS = 600_000;

const MUTANTS = [
  {
    id: 'M-F2-16',
    file: 'src/quant-research/storage-budget.js',
    find: "try {await fs.lstat(lock);} catch(error) {if(error?.code!=='ENOENT')throw error;held=false;}",
    replace: 'held=false;',
    kill: 'test/quant-storage-budget.test.js',
    row: 'acquisition stages an owner record and takes the lock by rename; unlock is a rename',
  },
  {
    id: 'GAP-11a',
    file: 'src/quant-research/storage-budget.js',
    find: "procLstat:pid=>lstat('/proc/'+pid),",
    replace: "procLstat:pid=>lstat('/proc/self'),",
    kill: 'test/quant-storage-budget.test.js',
    row: 'a real child holding a lock on Linux: rule L reads the real /proc',
  },
  {
    id: 'GAP-11b',
    file: 'src/quant-research/storage-budget.js',
    find: "readPidNs:()=>readlink('/proc/self/ns/pid'),",
    replace: "readPidNs:()=>readlink('/proc/self/ns/net'),",
    kill: 'test/quant-storage-budget.test.js',
    row: 'selfIdentity reads the real /proc on Linux',
  },
];

// Bytes are handled as latin1 so the round trip is lossless for LF and CRLF files.
// Every find is single line, so it matches the same way under either line ending.
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const readBytes = (rel) => readFileSync(resolve(ROOT, rel));

function countOccurrences(text, needle) {
  let count = 0;
  let from = 0;
  for (;;) {
    const at = text.indexOf(needle, from);
    if (at === -1) return count;
    count += 1;
    from = at + needle.length;
  }
}

function esc(value) {
  return String(value).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}
function escTitle(value) {
  return esc(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
}
function annotate(level, title, message) {
  console.log(`::${level} title=${escTitle(title)}::${esc(message)}`);
}

// TAP lines for one row: { ok, directive } for each top-level or nested line naming it.
function rowLines(tap, row) {
  const found = [];
  for (const line of tap.split(/\r?\n/)) {
    const m = /^\s*(not ok|ok) \d+ - (.*)$/.exec(line);
    if (!m) continue;
    const rest = m[2];
    if (rest !== row && !rest.startsWith(`${row} #`)) continue;
    found.push({ ok: m[1] === 'ok', directive: /#\s*(SKIP|TODO)\b/i.test(rest.slice(row.length)) });
  }
  return found;
}

function runKillFile(kill) {
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=tap', kill], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
    killSignal: 'SIGKILL',
    maxBuffer: 256 * 1024 * 1024,
  });
  const timedOut = res.error?.code === 'ETIMEDOUT' || (res.signal === 'SIGKILL' && res.status === null);
  return { status: res.status, timedOut, tap: res.stdout ?? '', spawnError: res.error && !timedOut ? res.error : null };
}

function check() {
  let bad = false;
  for (const m of MUTANTS) {
    const count = countOccurrences(readBytes(m.file).toString('latin1'), m.find);
    console.log(`${m.id} find-count=${count} file=${m.file}`);
    if (count !== 1) bad = true;
  }
  return bad ? 1 : 0;
}

let pending = null; // { path, original } while a mutant is applied
process.on('exit', () => {
  if (pending) {
    try {
      writeFileSync(pending.path, pending.original);
    } catch {
      // nothing more can be done at exit
    }
  }
});

function run() {
  // Baseline: kill file unmutated must pass and each row must run (not SKIP/TODO).
  const kills = [...new Set(MUTANTS.map((m) => m.kill))];
  const baselineProblems = [];
  for (const kill of kills) {
    const base = runKillFile(kill);
    if (base.timedOut) baselineProblems.push(`${kill}: TIMEOUT`);
    else if (base.spawnError) baselineProblems.push(`${kill}: spawn ${base.spawnError.code}`);
    else if (base.status !== 0) baselineProblems.push(`${kill}: exit=${base.status}`);
    for (const m of MUTANTS.filter((x) => x.kill === kill)) {
      const lines = rowLines(base.tap, m.row);
      const good = lines.some((l) => l.ok && !l.directive);
      if (!good || lines.some((l) => !l.ok)) {
        baselineProblems.push(`${m.id}: row not a plain ok (${lines.length} line(s), skip/todo=${lines.some((l) => l.directive)})`);
      }
    }
  }
  if (baselineProblems.length) {
    annotate('error', 'F2F3 baseline', `BASELINE_BAD ${baselineProblems.join('; ')}`);
    return 1;
  }
  annotate('notice', 'F2F3 baseline', `baseline ok: exit=0, ${MUTANTS.length} rows ran without SKIP or TODO`);

  let killed = 0;
  for (const m of MUTANTS) {
    const path = resolve(ROOT, m.file);
    const original = readFileSync(path);
    const originalSha = sha256(original);
    let verdict = 'SURVIVED';
    let detail = '';
    try {
      const text = original.toString('latin1');
      const count = countOccurrences(text, m.find);
      if (count !== 1) {
        annotate('error', `F2F3 mutant ${m.id}`, `SURVIVED find-count=${count} (refused to mutate)`);
        continue;
      }
      const at = text.indexOf(m.find);
      const mutated = text.slice(0, at) + m.replace + text.slice(at + m.find.length);
      pending = { path, original };
      writeFileSync(path, Buffer.from(mutated, 'latin1'));
      const result = runKillFile(m.kill);
      const lines = rowLines(result.tap, m.row);
      const rowNotOk = lines.some((l) => !l.ok);
      if (result.timedOut) {
        verdict = 'TIMEOUT';
        detail = `timeout=${TIMEOUT_MS / 1000}s`;
      } else if (result.status !== 0 && result.status !== null && rowNotOk) {
        verdict = 'KILLED';
        detail = `exit=${result.status} row=not-ok`;
      } else {
        detail = `exit=${result.status} row=${rowNotOk ? 'not-ok' : lines.length ? 'ok' : 'absent'}`;
      }
    } finally {
      if (pending) {
        writeFileSync(path, original);
        pending = null;
      }
      const after = sha256(readFileSync(path));
      if (after !== originalSha) {
        annotate('error', `F2F3 mutant ${m.id}`, `RESTORE_BAD sha256 ${originalSha} != ${after}`);
        process.exit(1);
      }
    }
    if (verdict === 'KILLED') {
      killed += 1;
      annotate('notice', `F2F3 mutant ${m.id}`, `KILLED ${detail}`);
    } else {
      annotate('error', `F2F3 mutant ${m.id}`, `${verdict} ${detail}`);
    }
  }
  annotate(killed === MUTANTS.length ? 'notice' : 'error', 'F2F3 summary', `F2F3 linux mutants: ${killed}/${MUTANTS.length} KILLED`);
  return killed === MUTANTS.length ? 0 : 1;
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--check') process.exitCode = check();
else if (args.length === 1 && args[0] === '--run') process.exitCode = run();
else {
  console.error('usage: f2f3-linux-mutants.mjs --check | --run');
  process.exitCode = 2;
}
