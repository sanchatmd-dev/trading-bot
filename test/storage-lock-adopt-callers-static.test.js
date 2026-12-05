import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// AM-5 (F2/F3 judge section 6, SB748 ruling 2): StorageBudget.adoptDeadLock is the only way a storage lock owner is broken, so who
// calls it, in which mode, and with which other-boot proof is pinned by source text. This test reads files only; it imports no product code.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAUNCHER = 'src/quant-research/io-runtime-launcher.js';
const MAIN = 'src/postgres/quant-research-main.js';
const BUDGET = 'src/quant-research/storage-budget.js';
const RETENTION = 'src/postgres/quant-storage-retention.js';
const SCRIPT = 'scripts/quant-storage-maintenance.mjs';
const SOURCE_FILE = /\.(?:js|mjs|cjs|ts)$/;

/** Every source file below `dir`, as sorted repository-relative POSIX paths. Plain fs; no Git. */
function walk(dir) {
  const found = [];
  for (const entry of fs.readdirSync(path.join(root, dir), {withFileTypes: true})) {
    const relative = dir + '/' + entry.name;
    if (entry.isDirectory()) found.push(...walk(relative));
    else if (SOURCE_FILE.test(entry.name)) found.push(relative);
  }
  return found.sort();
}
const readSource = file => fs.readFileSync(path.join(root, file), 'latin1').replace(/\r\n/g, '\n');

/** Removes comments, keeping string, template and regular-expression literals. A small scanner, enough for these modules. */
function stripComments(text) {
  const regexAllowedAfter = '(,=:[!&|?{};+-*%<>~^';
  let out = '';
  let previous = '';
  for (let i = 0; i < text.length;) {
    const ch = text[i], next = text[i + 1];
    if (ch === '/' && next === '/') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (ch === '/' && next === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; out += ' '; continue; }
    if (ch === '\'' || ch === '"' || ch === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== ch) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1); previous = ch; i = j + 1; continue;
    }
    if (ch === '/' && (previous === '' || regexAllowedAfter.includes(previous))) {
      let j = i + 1, inClass = false;
      while (j < text.length && (inClass || text[j] !== '/')) {
        if (text[j] === '\\') j++;
        else if (text[j] === '[') inClass = true;
        else if (text[j] === ']') inClass = false;
        j++;
      }
      out += text.slice(i, j + 1); previous = '/'; i = j + 1; continue;
    }
    out += ch;
    if (!/\s/.test(ch)) previous = ch;
    i++;
  }
  return out;
}
/** Comment-free text with whitespace collapsed and removed around punctuation, so a match does not depend on formatting. */
const normalise = text => stripComments(text).replace(/\s+/g, ' ').replace(/ ?([{}()[\];,=?:]) ?/g, '$1').trim();
const count = (text, pattern) => (text.match(pattern) ?? []).length;

/** The mode token of each adoptDeadLock call (the method definition `async adoptDeadLock(` is not a call). */
function adoptCalls(code) {
  return [...code.matchAll(/(?<!async )\badoptDeadLock\(/g)].map(match => {
    const rest = code.slice(match.index + match[0].length, match.index + match[0].length + 40);
    return /^\{mode:('[A-Z_]+')/.exec(rest)?.[1] ?? (/^\{mode[,}]/.test(rest) ? 'mode' : '?');
  }).sort();
}
const adoptLockArguments = code => [...code.matchAll(/\badoptLock\(([^,)]*)/g)].map(match => match[1]).sort();

const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Returns a list of violations of the caller pins for `sources` ({path: text}). The real run must return []. */
function auditCallers(sources) {
  const problems = [];
  const allowedDirect = {[LAUNCHER]: ['mode'], [MAIN]: ["'STARTUP'"], [BUDGET]: ["'OFFLINE'"]};
  for (const [file, text] of Object.entries(sources)) {
    if (!(file in allowedDirect)) {
      // Not even a mention: the raw text, comments included, so this never depends on the scanner.
      if (/adoptDeadLock/.test(text)) problems.push(file + ': mentions adoptDeadLock but is not an allowed caller');
      continue;
    }
    const calls = adoptCalls(normalise(text));
    if (!sameList(calls, allowedDirect[file])) problems.push(file + ': adoptDeadLock calls ' + JSON.stringify(calls) + ', expected ' + JSON.stringify(allowedDirect[file]));
  }
  const launcher = sources[LAUNCHER] === undefined ? undefined : normalise(sources[LAUNCHER]);
  if (launcher !== undefined) {
    // The launcher reaches adoptDeadLock through one helper, and the helper is called with the two online modes only.
    if (!launcher.includes('storageBudget.adoptDeadLock({mode,...(bind?{bind}:{}),otherBootProof:await bootProof()})'))
      problems.push(LAUNCHER + ': the single launcher call form changed');
    const modes = adoptLockArguments(launcher);
    if (!sameList(modes, ["'GATE'", "'ONLINE_CHILD'"])) problems.push(LAUNCHER + ': adoptLock modes ' + JSON.stringify(modes) + ', expected GATE and ONLINE_CHILD');
  }
  const retention = sources[RETENTION] === undefined ? undefined : normalise(sources[RETENTION]);
  if (retention !== undefined) {
    // The offline repair reaches the lock only through budget.maintenance (its OFFLINE call lives in storage-budget.js).
    const members = [...new Set([...retention.matchAll(/(?<![\w.-])budget\.(\w+)/g)].map(match => match[1]))].sort();
    if (!sameList(members, ['maintenance', 'root'])) problems.push(RETENTION + ': budget members used ' + JSON.stringify(members) + ', expected maintenance and root');
    if (count(retention, /(?<![\w.-])budget\.maintenance\(/g) !== 2) problems.push(RETENTION + ': expected exactly two budget.maintenance calls');
  }
  if (sources[SCRIPT] !== undefined) {
    const script = normalise(sources[SCRIPT]);
    if (count(script, /\bmaintainQuantStorage\(/g) !== 1) problems.push(SCRIPT + ': expected exactly one maintainQuantStorage call');
    for (const seam of ['orphanRead', 'orphanSeams', 'deviceSeams'])
      if (new RegExp('\\b' + seam + '\\b').test(script)) problems.push(SCRIPT + ': passes the test seam ' + seam);
  }
  return problems;
}

/** STORAGE_OTHER_BOOT_PROOF is used only on a path after a successful assertIoStorageDevice. Returns violations. */
function auditBootProof(sources) {
  const problems = [];
  const uses = code => count(code.replace(/import\{[^}]*\}from ?'[^']*';/g, ''), /\bSTORAGE_OTHER_BOOT_PROOF\b/g);
  if (sources[LAUNCHER] !== undefined) {
    const code = normalise(sources[LAUNCHER]);
    // SB752 ruling 1 D: one use of the proof label, in a helper that returns it only after a fresh, successful device check of the root,
    // and undefined when the check fails. No flag carries a proof from an earlier call.
    if (uses(code) !== 1 || !code.includes('const bootProof=async()=>{try{await assertIoStorageDevice(storageBudget.root,approved.device,{statter:host.stat,resolver:host.realpath});return STORAGE_OTHER_BOOT_PROOF;}catch{return undefined;}};'))
      problems.push(LAUNCHER + ': the proof must have one use, returned only after a fresh assertIoStorageDevice, and undefined on failure');
    // adoptDeadLock and every readLockState take the proof from `await bootProof()`; no other source of it exists.
    const passed = count(code, /\botherBootProof:/g);
    if (passed < 1 || passed !== count(code, /\botherBootProof:await bootProof\(\)/g))
      problems.push(LAUNCHER + ': otherBootProof must be passed only as await bootProof()');
    if (count(code, /\bbootProof\(/g) !== passed) problems.push(LAUNCHER + ': bootProof() must be called only where otherBootProof is passed');
    if (count(code, /\bdeviceProven\b/g) !== 0) problems.push(LAUNCHER + ': no flag may carry the device proof (deviceProven)');
  }
  if (sources[MAIN] !== undefined) {
    const code = normalise(sources[MAIN]);
    if (uses(code) !== 1 || !/try\{await assertIoStorageDevice\([^;]*\);otherBootProof=STORAGE_OTHER_BOOT_PROOF;\}catch\{\}/.test(code))
      problems.push(MAIN + ': the proof must be set only inside the try after assertIoStorageDevice');
    if (count(code, /\botherBootProof=(?!=)/g) !== 1) problems.push(MAIN + ': otherBootProof must be assigned exactly once');
    if (!code.includes("adoptDeadLock({mode:'STARTUP',...(otherBootProof?{otherBootProof}:{})})"))
      problems.push(MAIN + ': the STARTUP call must pass the proof only when set');
    if (!/import\{setQuantIoFailStopHandler\}from ?'[^']*io-runtime-launcher\.js';/.test(code))
      problems.push(MAIN + ': setQuantIoFailStopHandler must be imported from the launcher');
    if (count(code, /(?<!import\{)\bsetQuantIoFailStopHandler\(\(\)=>/g) !== 1) problems.push(MAIN + ': main must register one fail-stop handler');
  }
  if (sources[RETENTION] !== undefined) {
    const code = normalise(sources[RETENTION]);
    if (uses(code) !== 1 || !code.includes('try{await assertIoStorageDevice(root,controls.device,deviceSeams);return STORAGE_OTHER_BOOT_PROOF;}catch{return undefined;}'))
      problems.push(RETENTION + ': the proof must be returned only after assertIoStorageDevice, and undefined on failure');
  }
  return problems;
}

/** Main's fail-stop handler (AM-4, SB752 ruling 1 G gap 10): exit code 1, an unref'd 60 s hard exit, then stop(), in that order. Returns violations. */
function auditFailStopHandler(source) {
  const problems = [];
  const code = normalise(source);
  const body = /(?<!import\{)\bsetQuantIoFailStopHandler\(\(\)=>\{([^}]*)\}\);/.exec(code)?.[1];
  if (body === undefined) return [MAIN + ': the fail-stop handler body was not found'];
  const exit = body.indexOf('process.exitCode=1;');
  const timer = body.indexOf('setTimeout(()=>process.exit(1),60000).unref();');
  const stop = body.indexOf('stop().catch(()=>process.exit(1));');
  if (exit !== 0) problems.push(MAIN + ': the handler must set process.exitCode=1 first');
  if (timer < 0) problems.push(MAIN + ': the handler must arm a hard exit of 60000 ms that is unref-ed');
  if (stop < 0) problems.push(MAIN + ': the handler must call stop() and exit 1 if it rejects');
  if (exit === 0 && timer >= 0 && stop >= 0 && !(exit < timer && timer < stop)) problems.push(MAIN + ': the hard exit must be armed before stop() runs');
  if (body.length !== 'process.exitCode=1;setTimeout(()=>process.exit(1),60000).unref();stop().catch(()=>process.exit(1));'.length) problems.push(MAIN + ': the handler holds more than the three pinned steps');
  return problems;
}

const realSources = () => Object.fromEntries([...walk('src'), ...walk('scripts')].map(file => [file, readSource(file)]));

test('AM-5: adoptDeadLock is called only by the launcher (ONLINE_CHILD, GATE), worker main (STARTUP) and the budget maintenance (OFFLINE)', () => {
  const sources = realSources();
  for (const file of [LAUNCHER, MAIN, BUDGET, RETENTION, SCRIPT]) assert.ok(file in sources, file + ' is scanned');
  // The scan covers the whole src folder, so a new caller anywhere is refused.
  assert.ok(Object.keys(sources).filter(file => file.startsWith('src/')).length > 50);
  assert.deepEqual(auditCallers(sources), []);
  // The three allowed files are the only ones that mention it at all.
  assert.deepEqual(Object.keys(sources).filter(file => /adoptDeadLock/.test(sources[file])).sort(), [MAIN, LAUNCHER, BUDGET].sort());
});

test('AM-5: the retention module never names adoptDeadLock and reaches the lock only through budget.maintenance', () => {
  const text = readSource(RETENTION);
  assert.equal(/adoptDeadLock/.test(text), false);
  assert.deepEqual(auditCallers({[RETENTION]: text}), []);
});

test('AM-5: the maintenance script passes none of orphanRead, orphanSeams or deviceSeams to maintainQuantStorage', () => {
  assert.deepEqual(auditCallers({[SCRIPT]: readSource(SCRIPT)}), []);
});

test('AM-5: the other-boot proof is used only after a successful assertIoStorageDevice (launcher, main, retention)', () => {
  const sources = Object.fromEntries([LAUNCHER, MAIN, RETENTION].map(file => [file, readSource(file)]));
  assert.deepEqual(auditBootProof(sources), []);
});

test('AM-5: worker main registers setQuantIoFailStopHandler', () => {
  const code = normalise(readSource(MAIN));
  assert.equal(count(code, /(?<!import\{)\bsetQuantIoFailStopHandler\(\(\)=>/g), 1);
  assert.match(code, /setQuantIoFailStopHandler\(\(\)=>\{process\.exitCode=1;/);
});

test('AM-5 (SB752 G gap 10): main fail-stop handler sets process.exitCode=1, arms an unref-ed 60000 ms hard exit, then calls stop()', () => {
  assert.deepEqual(auditFailStopHandler(readSource(MAIN)), []);
  const code = normalise(readSource(MAIN));
  assert.ok(code.includes('setQuantIoFailStopHandler(()=>{process.exitCode=1;setTimeout(()=>process.exit(1),60000).unref();stop().catch(()=>process.exit(1));});'));
});

test('AM-5 negative self-check: the matchers flag forbidden callers, modes, seams and proof uses, and ignore comments', () => {
  const real = {[LAUNCHER]: readSource(LAUNCHER), [MAIN]: readSource(MAIN), [BUDGET]: readSource(BUDGET), [RETENTION]: readSource(RETENTION), [SCRIPT]: readSource(SCRIPT)};
  assert.deepEqual([...auditCallers(real), ...auditBootProof(real)], []);
  // A forbidden mode in the launcher, a new caller file, a direct call in retention and a changed budget mode are all found.
  const withMode = {...real, [LAUNCHER]: real[LAUNCHER] + "\nconst extra=()=>adoptLock('OFFLINE');\n"};
  assert.ok(auditCallers(withMode).some(problem => problem.includes('adoptLock modes')));
  const withCaller = {...real, 'src/postgres/other.js': "export const x=b=>b.adoptDeadLock({mode:'GATE'});\n"};
  assert.ok(auditCallers(withCaller).some(problem => problem.includes('not an allowed caller')));
  const withRetention = {...real, [RETENTION]: real[RETENTION] + "\nexport const y=b=>b.adoptDeadLock({mode:'OFFLINE'});\n"};
  assert.ok(auditCallers(withRetention).some(problem => problem.startsWith(RETENTION)));
  const badMain = {...real, [MAIN]: real[MAIN].replace("mode:'STARTUP'", "mode:'GATE'")};
  assert.ok(auditCallers(badMain).some(problem => problem.startsWith(MAIN)));
  const budgetOnline = {...real, [BUDGET]: real[BUDGET].replace("mode:'OFFLINE'", "mode:'ONLINE_CHILD'")};
  assert.ok(auditCallers(budgetOnline).some(problem => problem.startsWith(BUDGET)));
  for (const seam of ['orphanRead', 'orphanSeams', 'deviceSeams']) {
    const seamed = {...real, [SCRIPT]: real[SCRIPT].replace('ioControls});', 'ioControls,' + seam + ':null});')};
    assert.notEqual(seamed[SCRIPT], real[SCRIPT]);
    assert.ok(auditCallers(seamed).some(problem => problem.includes(seam)), seam);
  }
  // A proof used with no device check, or set before the check, is found.
  const unguarded = {...real, [MAIN]: real[MAIN].replace('otherBootProof=STORAGE_OTHER_BOOT_PROOF;', 'otherBootProof=STORAGE_OTHER_BOOT_PROOF;}catch{}otherBootProof=STORAGE_OTHER_BOOT_PROOF;try{')};
  assert.ok(auditBootProof(unguarded).some(problem => problem.startsWith(MAIN)));
  // SB752 ruling 1 D: a second use of the proof label, a direct or un-awaited proof, a carried flag, a helper without the device check
  // and a helper that returns the proof on failure are all found.
  const launcherWith = change => ({...real, [LAUNCHER]: change(real[LAUNCHER])});
  const mutants = {
    'a second use': launcherWith(text => text + ' const extra=STORAGE_OTHER_BOOT_PROOF; '),
    'a direct proof': launcherWith(text => text.replace('otherBootProof:await bootProof()', "otherBootProof:'LOCAL_BLOCK_DEVICE'")),
    'a proof that is not awaited': launcherWith(text => text.replace('otherBootProof:await bootProof()', 'otherBootProof:bootProof()')),
    'a carried flag': launcherWith(text => text + ' let deviceProven=false; '),
    'no device check': launcherWith(text => text.replace(/await assertIoStorageDevice\(storageBudget\.root[^;]*;/, '')),
    'the proof on failure': launcherWith(text => text.replace('catch{return undefined;}', 'catch{return STORAGE_OTHER_BOOT_PROOF;}')),
    'a bootProof() call outside a proof argument': launcherWith(text => text + ' const extra=async()=>bootProof(); ')
  };
  for (const [name, mutant] of Object.entries(mutants)) {
    assert.notEqual(mutant[LAUNCHER], real[LAUNCHER], name);
    assert.ok(auditBootProof(mutant).some(problem => problem.startsWith(LAUNCHER)), name + ' is found');
  }
  // The handler pins find a missing exit code, a missing or longer timer, a missing stop() and a changed order.
  const handler = 'setTimeout(()=>process.exit(1),60000).unref();';
  const handlerMutants = {
    'no exit code': real[MAIN].replace('process.exitCode=1;', ''),
    'no timer': real[MAIN].replace(handler, ''),
    'a timer that keeps the loop alive': real[MAIN].replace('process.exit(1),60000).unref();', 'process.exit(1),60000);'),
    'a longer timer': real[MAIN].replace('process.exit(1),60000)', 'process.exit(1),600000)'),
    'no stop()': real[MAIN].replace('stop().catch(()=>process.exit(1));', ''),
    'stop() before the timer': real[MAIN].replace(handler + 'stop().catch(()=>process.exit(1));', 'stop().catch(()=>process.exit(1));' + handler),
    'an extra step': real[MAIN].replace('process.exitCode=1;', 'process.exitCode=1;console.log(1);')
  };
  for (const [name, source] of Object.entries(handlerMutants)) {
    assert.notEqual(source, real[MAIN], name);
    assert.ok(auditFailStopHandler(source).length > 0, name + ' is found');
  }
  const lateProof = {...real, [RETENTION]: real[RETENTION].replace('return STORAGE_OTHER_BOOT_PROOF;', 'return STORAGE_OTHER_BOOT_PROOF; /* x */} catch {return STORAGE_OTHER_BOOT_PROOF;')};
  assert.ok(auditBootProof(lateProof).some(problem => problem.startsWith(RETENTION)));
  const noHandler = {...real, [MAIN]: real[MAIN].replace('setQuantIoFailStopHandler(()=>', 'noop(()=>')};
  assert.ok(auditBootProof(noHandler).some(problem => problem.includes('fail-stop handler')));
  // Comments never count as calls, and the scanner keeps code after a string or regular expression that holds a slash.
  const commented = "// b.adoptDeadLock({mode:'GATE'})\n/* adoptDeadLock({mode:'X'}) */ const s='//'; const r=/'/; b.adoptDeadLock({mode:'STARTUP'});\n";
  assert.deepEqual(adoptCalls(normalise(commented)), ["'STARTUP'"]);
});
