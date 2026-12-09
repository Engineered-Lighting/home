// Contract for tools/run-touched-harnesses.mjs --shard i/n: for the same base,
// the n shard plans are pairwise disjoint, keep the unsharded order, and their
// union is exactly the unsharded --list. Receipt verification accepts only an
// exact, all-green cover of that plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { controlTestFiles } from './design-system/control-test-files.mjs';
import { qualifiedRunnerTemp, createEnvironmentDirectory, cleanupEnvironmentDirectory, hostedPython312, verifyPython312 } from './test-den-model-topology.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const runner = path.join(root, 'tools', 'run-touched-harnesses.mjs');
const run = (argv, timeout = 60000) => {
  const result = spawnSync(process.execPath, [runner, ...argv], { cwd: root, encoding: 'utf8', timeout, windowsHide: true });
  assert.ifError(result.error); assert.equal(result.signal, null);
  return result;
};
function planOf(argv) {
  const result = run([...argv, '--list']);
  assert.equal(result.status, 0, `--list ${argv.join(' ')}\n${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(result.stdout, /^ {2}(?:RUN|FAIL) /m, 'listing executes nothing');
  assert.doesNotMatch(result.stdout, /compiled \d+ JSX files/, 'listing only plans the browser build');
  return [...result.stdout.matchAll(/^ {2}PLAN (\S+)$/gm)].map(match => match[1]);
}

test('shared mounted UI and labeler fixtures select every affected browser consumer',()=>{
  const fullUi=['test-home-full-ui-lights-browser.mjs','test-home-full-ui-people-browser.mjs','test-home-full-ui-intelligence-browser.mjs',
    'test-home-full-ui-metrics-browser.mjs','test-home-full-ui-lab-browser.mjs','test-apartment-connected-view-browser.mjs',
    'test-home-full-ui-connection-browser.mjs','test-home-full-ui-simulation-browser.mjs','test-home-full-ui-labeler-browser.mjs','test-home-full-ui-labeler-editor-browser.mjs'];
  for(const [file,expected] of [['tools/fixtures/home-full-ui-harness.mjs',fullUi],
    ['app/src/home-overlay.js',fullUi],
    ...['web-gateway/server.mjs','app/src/index.html','app/src/home-3d/adaptive-performance.mjs',
      'tools/fixtures/apartment-setup-fixtures.mjs','tools/test-web-gateway-apartment-browser.mjs']
      .map(file=>[file,['test-web-gateway-apartment-browser.mjs']]),
    ['tools/fixtures/home-video-labeler-harness.mjs',fullUi.filter(name=>name.includes('labeler'))],
    ['app/src/home-video-labeler-data.js',fullUi.filter(name=>name.includes('labeler'))],
    ['app/src/simulation/scenarios.js',['test-home-full-ui-simulation-browser.mjs']]]){
    const plan=planOf(['--files',file]);assert.ok(expected.every(name=>plan.includes(name)),'all mounted consumers are selected for '+file);
  }
});

test('People action browsers and both precision contracts are included in the complete plan',()=>{
  const people=['run-people-agent-tray-ui-tests.cjs','run-people-bridge-ui-tests.cjs'];
  const lighting=['test-apartment-lit-splats-browser.mjs','test-apartment-lit-splats-browser-part2.mjs',
    'test-apartment-lit-splats-native-browser.mjs','test-apartment-lit-splats-native-browser-part2.mjs','test-apartment-lit-splats-native-browser-part3.mjs','test-apartment-lit-splats-native-browser-part4.mjs'];
  const all=planOf(['--all']);assert.ok([...people,...lighting].every(name=>all.includes(name)));
  assert.ok(people.every(name=>planOf(['--files','app/src/home-people.jsx']).includes(name)));
  const argv=['--files','tools/fixtures/apartment-lit-splats-browser-proof.mjs'];
  const shards=Array.from({length:8},(_,i)=>planOf([...argv,'--shard',`${i+1}/8`]));
  const owners=lighting.map(name=>shards.findIndex(plan=>plan.includes(name)));
  assert.ok(owners.every(index=>index>=0));assert.equal(new Set(owners).size,lighting.length);
  assert.ok(fs.readFileSync(path.join(root,'tools/test-apartment-lit-splats-native-browser.mjs'),'utf8').includes("phase:'frames'"));
  assert.ok(fs.readFileSync(path.join(root,'tools/test-apartment-lit-splats-native-browser-part3.mjs'),'utf8').includes("phase:'controls'"));
  assert.ok(fs.readFileSync(path.join(root,'tools/test-apartment-lit-splats-native-browser-part4.mjs'),'utf8').includes("phase:'calibration'"));
  assert.ok(fs.readFileSync(path.join(root,'tools/fixtures/apartment-lit-splats-browser-proof.mjs'),'utf8').includes("phase==='calibration'?12:1"));
});

test('Den latency collection and reporting select their regression harnesses', () => {
  const collector = planOf(['--files', 'app/src/home-den-latency.mjs']);
  assert.ok(collector.includes('test-den-latency.mjs'));
  assert.ok(collector.includes('test-den-latency-report.mjs'));
  for (const file of ['app/src/home-den-live-view.mjs', 'app/src/home-den-spot-playback.mjs',
    'app/src/home-3d/lighting-render-evidence.mjs']) {
    assert.ok(planOf(['--files', file]).includes('test-den-latency.mjs'), file);
  }
  for (const file of ['tools/den-latency-report.mjs', 'tools/test-den-latency-report.mjs']) {
    assert.ok(planOf(['--files', file]).includes('test-den-latency-report.mjs'), file);
  }
});
function assertExactCover(argv, counts) {
  const full = planOf(argv);
  assert.equal(new Set(full).size, full.length, 'the unsharded plan names each item once');
  for (const count of counts) {
    const shards = Array.from({ length: count }, (_, index) => planOf([...argv, '--shard', `${index + 1}/${count}`]));
    const union = shards.flat();
    assert.equal(new Set(union).size, union.length, `shards of ${count} are pairwise disjoint for ${argv.join(' ')}`);
    assert.deepEqual([...union].sort(), [...full].sort(), `union of ${count} shards equals the unsharded plan for ${argv.join(' ')}`);
    for (const shard of shards) assert.deepEqual(shard, full.filter(name => shard.includes(name)), 'each shard keeps the unsharded order');
    assert.deepEqual(planOf([...argv, '--shard', `1/${count}`]), shards[0], 'partition is reproducible');
  }
  return full;
}

test('every control test is a separate CI item and each full-room browser gets its own worker', () => {
  const argv = ['--files', 'tools/run-design-system-controls-tests.mjs'];
  const expected = fs.readdirSync(path.join(root, 'tools/design-system/tests'))
    .filter(name => name.endsWith('.test.mjs')).map(name => 'design-system/tests/' + name).sort();
  assert.deepEqual(assertExactCover(argv, [1, 16]), expected);
  for (const file of ['app/src/design-system/den-scan-fixtures.jsx', 'tools/design-system/tests/den-fixtures.test.mjs',
    'tools/design-system/control-test-files.mjs', 'tools/design-system/tray-proof/app-shell.mjs']) {
    const plan = planOf(['--files', file]);
    assert.deepEqual(plan.filter(name => name.startsWith('design-system/tests/')), expected, file);
    assert.ok(!plan.includes('run-design-system-controls-tests.mjs'), file);
  }
  const shards = Array.from({length: 16}, (_, i) => planOf([...argv, '--shard', (i + 1) + '/16']));
  const owners = ['chrome', 'fixtures', 'scene'].map(part =>
    shards.findIndex(shard => shard.includes('design-system/tests/den-scan-' + part + '.test.mjs')));
  assert.ok(owners.every(i => i >= 0));
  assert.equal(new Set(owners).size, owners.length);
});

test('the checked JSX fixture and compiler select their source verifier and browser consumers', () => {
  const expected = ['test-authored-precompiled-jsx.mjs', 'test-apartment-aim-wiring-keys-browser.mjs',
    'test-apartment-aim-library-shell-browser.mjs',
    ...['den-chat-session', 'den-installed-hue-scan-editor', 'den-scan-gesture'].map(name => 'design-system/tests/' + name + '.test.mjs'),
    ...['chrome', 'fixtures', 'scene'].map(part => 'design-system/tests/den-scan-' + part + '.test.mjs')];
  for (const file of ['tools/fixtures/authored-precompiled-jsx.mjs', 'tools/test-authored-precompiled-jsx.mjs', 'tools/lib/precompiled-jsx.mjs']) {
    const plan = planOf(['--files', file]);
    for (const name of expected) assert.equal(plan.filter(item => item === name).length, 1, file + ' selects ' + name);
  }
});

test('control discovery follows test additions and removals in stable order', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'den-control-discovery-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  fs.writeFileSync(path.join(dir, 'b.test.mjs'), '');
  fs.writeFileSync(path.join(dir, 'fixture.mjs'), '');
  assert.deepEqual(controlTestFiles(dir), ['design-system/tests/b.test.mjs']);
  fs.writeFileSync(path.join(dir, 'a.test.mjs'), '');
  assert.deepEqual(controlTestFiles(dir), ['design-system/tests/a.test.mjs', 'design-system/tests/b.test.mjs']);
  fs.unlinkSync(path.join(dir, 'b.test.mjs'));
  assert.deepEqual(controlTestFiles(dir), ['design-system/tests/a.test.mjs']);
});

test('Den Serve selects every part and assigns each to a different hosted shard', () => {
  const parts = ['test-den-live-serve-browser.mjs', 'test-den-live-serve-browser-part2.mjs',
    ...Array.from({length:8}, (_, index) => `test-den-live-serve-browser-part${index + 3}.mjs`)];
  for (const argv of [['--all'], ...['app/src/home-app.jsx', 'web-gateway/serve-home.mjs', ...parts.map(name => 'tools/' + name)]
    .map(file => ['--files', file])]) {
    const plan = planOf(argv);
    for (const name of parts) assert.equal(plan.filter(item => item === name).length, 1, argv.join(' ') + ' selects ' + name);
  }
  const argv = ['--files', 'tools/test-den-live-serve-browser-part3.mjs'];
  for (const count of [10, 16, 24]) {
    const plans = Array.from({length:count}, (_, index) => planOf([...argv, '--shard', (index + 1) + '/' + count]));
    const owners = parts.map(name => plans.flatMap((plan, index) => plan.includes(name) ? [index] : []));
    assert.ok(owners.every(indices => indices.length === 1), 'every Serve part has one worker');
    assert.equal(new Set(owners.flat()).size, parts.length);
  }
});

test('model presentation and shared fixtures select explicit experimental browser acceptance', () => {
  const units = ['test-den-model-runtime.mjs', 'test-den-forecast-layer.mjs', 'test-den-pipeline-cards.mjs'];
  const sources = ['model-runtime', 'forecast-layer', 'live-view', 'pipeline-layer'].map(name => `app/src/home-den-${name}.mjs`);
  sources.push('tools/fixtures/den-model-pipeline.mjs', 'tools/test-den-model-runtime.mjs', 'tools/test-den-forecast-layer.mjs');
  for (const file of sources) {
    const plan = planOf(['--files', file]);
    assert.ok(units.every(name => plan.includes(name)), file);
    assert.equal(plan.filter(name => name === 'test-den-model-pipeline-browser.mjs').length, 1, file);
  }
  sources.push('tools/test-den-model-pipeline-browser.mjs', 'tools/test-den-live-serve-browser.mjs',
    'tools/test-den-live-serve-browser-part2.mjs', 'tools/test-den-live-serve-browser-part3.mjs', 'tools/test-den-live-serve-browser-part4.mjs',
    'tools/test-den-live-serve-browser-part5.mjs');
  const plan = assertExactCover(['--files', sources.join(',')], [1, 3, 16]);
  assert.equal(plan.filter(name => name === 'test-den-model-pipeline-browser.mjs').length, 1);
});

test('voice caller startup and recovery changes select the fake-only retirement guard', () => {
  const files = ['stack/.env.example', 'stack/docker-compose.yml', 'stack/scripts/stack.sh',
    'stack/services/supervisor/main.py', 'stack/services/supervisor/retire_voice.py',
    'stack/services/supervisor/test_retire_voice.py', 'stack/services/video-labeler/videolabeler/gpuexclusive.py',
    'stack/services/video-labeler/tests/test_gpuexclusive.py', 'ha-config/packages/homeai_good_morning.yaml',
    'tools/test-voice-retirement-contracts.py', 'tools/test-supervisor-service-actions.py', 'tools/test-den-voice-retirement.mjs'];
  for (const file of files) assert.equal(planOf(['--files', file]).filter(name => name === 'test-den-voice-retirement.mjs').length, 1, file);
  assertExactCover(['--files', files.join(',')], [1, 3, 16]);
});

test('walking lighting contracts guard every provider and consumer seam exactly once across shards', () => {
  const guard = 'test-den-walking-lighting.mjs';
  const modules = ['walking', 'walking_intent', 'walking_intent_receipts', 'intent', 'motion', 'motion_native_clock', 'preview', 'contracts', 'direction',
    'model_projection', 'perceive', 'person_state', 'stream'];
  const files = modules.flatMap(name => [`tools/den-live/${name}.py`, `tools/den-live/test_${name}.py`]);
  files.push('tools/den-live/test_preview_walking.py', `tools/${guard}`);
  files.push('tools/den-live/native_clock_fixture.json');
  for (const file of files) {
    const plan = planOf(['--files', file]);
    assert.equal(plan.filter(name => name === guard).length, 1, 'the complete walking contracts guard ' + file);
  }
  const full = assertExactCover(['--files', files.join(',')], [1, 2, 3, 5]);
  assert.equal(full.filter(name => name === guard).length, 1, 'combining all seams never drops or duplicates the guard');
});

test('model topology contracts guard worker, enrichment, installer and replay seams without replacing walking guards', () => {
  const guard = 'test-den-model-topology.mjs';
  const files = ['tools/den-models/den_models/runtime.py', 'tools/den-models/den_models/resources.py',
    'tools/den-models/den_models/specialists.py', 'tools/den-models/profiles/specialists/rtmw-l-384.json',
    'tools/den-models/requirements-test.lock', 'tools/den-models/tests/test_runtime.py',
    ...['motion', 'contracts', 'perceive', 'enrichment_link', 'run_service', 'install_la', 'path_replay',
      'test_enrichment_service', 'test_enrichment_install', 'test_path_replay', 'test_motion_native_clock'].map(name => `tools/den-live/${name}.py`),
    'tools/den-live/fixtures/path-replay-contract.json', 'tools/den-live/native_clock_fixture.json',
    'stack/services/den-live/install.sh', `tools/${guard}`];
  for (const file of files) {
    const plan = planOf(['--files', file]);
    assert.equal(plan.filter(name => name === guard).length, 1, 'CPU topology guard selects ' + file);
  }
  const motionPlan = planOf(['--files', 'tools/den-live/motion.py']);
  assert.ok(motionPlan.includes('test-den-walking-lighting.mjs'));
  const full = assertExactCover(['--files', files.join(',')], [1, 3, 5]);
  assert.equal(full.filter(name => name === guard).length, 1);
});

test('CI-only fixture preparation qualifies a real temporary scope and cleans only owned directories', () => {
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'den-model-ci-scope-test-')));
  try {
    const environment = { GITHUB_ACTIONS: 'true', RUNNER_OS: 'Linux', RUNNER_ENVIRONMENT: 'github-hosted',
      RUNNER_TEMP: temporary, GITHUB_WORKSPACE: root };
    assert.equal(qualifiedRunnerTemp(environment, { platform: 'linux' }), temporary);
    assert.equal(qualifiedRunnerTemp({ ...environment, GITHUB_ACTIONS: 'false' }, { platform: 'linux' }), null);
    assert.equal(qualifiedRunnerTemp({ ...environment, RUNNER_ENVIRONMENT: 'self-hosted' }, { platform: 'linux' }), null);
    assert.equal(qualifiedRunnerTemp({ ...environment, RUNNER_TEMP: root }, { platform: 'linux' }), null);
    const own = createEnvironmentDirectory(temporary), unrelated = path.join(temporary, 'unrelated');
    fs.mkdirSync(unrelated);
    assert.throws(() => cleanupEnvironmentDirectory(temporary, unrelated), /Refusing cleanup/);
    cleanupEnvironmentDirectory(temporary, own);
    assert.equal(fs.existsSync(own), false);
    assert.equal(fs.existsSync(unrelated), true);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test('hosted fixtures select completed CPython 3.12 instead of the runner default', () => {
  const temporaryRoot = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(temporaryRoot, 'den-python312-'));
  const checkout = path.join(directory, 'checkout'), runnerTemp = path.join(directory, 'runner-temp');
  const cache = path.join(directory, 'toolcache');
  for (const folder of [checkout, runnerTemp, cache]) fs.mkdirSync(folder);
  const env = { GITHUB_ACTIONS: 'true', RUNNER_OS: 'Linux', RUNNER_ENVIRONMENT: 'github-hosted',
    GITHUB_WORKSPACE: checkout, RUNNER_TEMP: runnerTemp, RUNNER_TOOL_CACHE: cache };
  const options = { platform: 'linux', arch: 'x64', repo: checkout };
  const install = (version, complete = true) => {
    const home = path.join(cache, 'Python', version, 'x64');
    fs.mkdirSync(path.join(home, 'bin'), { recursive: true });
    const executable = path.join(home, 'bin', 'python');
    fs.writeFileSync(executable, 'synthetic executable marker', { mode: 0o755 });
    if (complete) fs.writeFileSync(home + '.complete', '');
    return executable;
  };
  try {
    install('3.14.4');
    assert.throws(() => hostedPython312(env, options), /Preinstalled CPython 3.12/);
    install('3.12.1');
    const expected = install('3.12.16');
    install('3.12.99', false);
    assert.equal(hostedPython312(env, options), expected, 'newest completed supported patch, ignoring 3.14 and incomplete installs');
    assert.throws(() => hostedPython312({ ...env, RUNNER_ENVIRONMENT: 'self-hosted' }, options), /qualified Linux x64/);
    assert.throws(() => hostedPython312(env, { ...options, arch: 'arm64' }), /qualified Linux x64/);
    assert.throws(() => hostedPython312({ ...env, RUNNER_TOOL_CACHE: checkout }, options), /toolcache scope/);
    const identity = { implementation: 'cpython', version: [3, 12], platform: 'linux', machine: 'x86_64' };
    verifyPython312(identity, true);
    assert.throws(() => verifyPython312({ ...identity, version: [3, 14] }, true), /CPython 3.12/);
    assert.throws(() => verifyPython312({ ...identity, machine: 'aarch64' }, true), /Linux x86_64/);
    if (process.platform !== 'win32') {
      const escaped = install('3.12.17');
      fs.unlinkSync(escaped);
      const outside = path.join(directory, 'outside-python');
      fs.writeFileSync(outside, 'escaped executable', { mode: 0o755 });
      fs.symlinkSync(outside, escaped);
      assert.throws(() => hostedPython312(env, options), /escaped its toolcache home/);
    }
  } finally {
    assert.equal(path.dirname(directory), temporaryRoot);
    assert.ok(path.basename(directory).startsWith('den-python312-'));
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const git = argv => execFileSync('git', argv, { cwd: root, encoding: 'utf8' }).trim();
function actualBase() {
  const candidates = [process.env.GITHUB_BASE_REF && `origin/${process.env.GITHUB_BASE_REF}`, 'origin/main'].filter(Boolean);
  for (const ref of candidates) {
    if (spawnSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: root, windowsHide: true }).status === 0) return ref;
  }
  assert.fail(`no base ref available among ${candidates.join(', ')}; the workflow checks out full history`);
}

const FILE_SETS = [
  [], ['README.md'], ['app/src/home-app.jsx'], ['app/src/home-tokens.css'],
  ['app/src/home-apartment.jsx', 'app/src/home-3d/engine.js'],
  ['app/src/home-apartment-aim.jsx', 'app/src/home-apartment-cards.jsx', 'app/src/home-3d/equipment-virtual-fixtures.mjs'],
  ['tools/run-touched-harnesses.mjs'], ['web-gateway/server.mjs', 'app/src/index.html'],
];

test('for the actual base, worker counts through the hosted 24 partition the unsharded --list exactly', () => {
  const base = actualBase();
  const full = assertExactCover(['--base', base], [1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 24]);
  const listed = run(['--base', base, '--list']).stdout.split('\n')[0];
  assert.match(listed, new RegExp(`^\\[touched-harnesses\\] \\d+ changed files → ${full.filter(name => name !== 'check-jsx.js').length} harnesses`));
});

test('fixed file sets and --all partition exactly for 1, 2, 3 and 5 workers', () => {
  for (const files of FILE_SETS) assertExactCover(files.length ? ['--files', files.join(',')] : ['--files', ','], [1, 2, 3, 5]);
  const all = assertExactCover(['--all'], [2, 3]);
  assert.ok(all.length > 40 && all.includes('check-jsx.js'), '--all still lists every run-* harness, mapped suite and check-jsx');
});

test('the partition depends on the plan, not on the order files are given', () => {
  const files = FILE_SETS.flat();
  const forward = [1, 2, 3].map(index => planOf(['--files', files.join(','), '--shard', `${index}/3`]));
  const reverse = [1, 2, 3].map(index => planOf(['--files', [...files].reverse().join(','), '--shard', `${index}/3`]));
  assert.deepEqual(reverse, forward);
});

test('the weight table names only real plan items', () => {
  const source = fs.readFileSync(runner, 'utf8');
  const table = /const SHARD_WEIGHT_S = \{\n([\s\S]*?)\n\};/.exec(source);
  assert.ok(table, 'weight table present');
  const names = [...table[1].matchAll(/^ {2}"([^"]+)": (\d+),$/gm)];
  assert.equal(names.length, table[1].split('\n').length, 'one literal integer weight per line');
  for (const [, name, seconds] of names) {
    assert.ok(fs.existsSync(path.join(root, 'tools', name)), `weighted item exists: ${name}`);
    assert.ok(Number(seconds) >= 1 && Number(seconds) <= 180, `${name} weight within the 180 s per-file deadline`);
  }
});

test('malformed shard and verification arguments are refused before anything runs', () => {
  const readme = ['--files', 'README.md'];
  for (const argv of [[...readme, '--shard', '0/3'], [...readme, '--shard', '4/3'], [...readme, '--shard', '3'],
    [...readme, '--shard', 'a/b'], [...readme, '--shard', '1/0'], [...readme, '--shard', '1/33'], [...readme, '--shard'],
    [...readme, '--shard=1/3'], ['--all', '--base', 'origin/main'], ['--files', 'a', '--base', 'b'],
    [...readme, '--verify-receipts', '.tmp/x'], [...readme, '--shards', '3'],
    [...readme, '--verify-receipts', '.tmp/x', '--shards', '2', '--shard', '1/2'],
    [...readme, '--receipt', '.tmp/x.json', '--list'], [...readme, '--receipt']]) {
    const result = run(argv);
    assert.equal(result.status, 2, `refused: ${argv.join(' ')}\n${result.stdout}${result.stderr}`);
    assert.doesNotMatch(result.stdout, /^ {2}(?:RUN|PLAN) /m);
  }
});

test('receipts from real sharded runs verify, and every inexact or failing cover is rejected', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'touched-shards-'));
  try {
    const files = ['--files', 'tools/test-apartment-travel-guard.cjs,tools/test-apartment-chat-presenter.cjs'];
    const plan = planOf(files);
    assert.deepEqual(plan, ['test-apartment-chat-presenter.cjs', 'test-apartment-travel-guard.cjs']);
    for (const count of [2, 3, 8, 24]) {
      const sub = path.join(dir, String(count)); fs.mkdirSync(sub);
      for (let index = 1; index <= count; index++) {
        const result = run([...files, '--shard', `${index}/${count}`, '--receipt', path.join(sub, `shard-${index}-of-${count}.json`)], 180000);
        assert.equal(result.status, 0, result.stdout + result.stderr);
      }
      const receipts = Array.from({ length: count }, (_, index) => JSON.parse(fs.readFileSync(path.join(sub, `shard-${index + 1}-of-${count}.json`), 'utf8')));
      assert.deepEqual(receipts.flatMap(receipt => receipt.shard_plan).sort(), [...plan].sort());
      for (const receipt of receipts) {
        assert.equal(receipt.schema, 'touched-harness-shard-receipt/v1'); assert.equal(receipt.head, git(['rev-parse', 'HEAD']));
        assert.deepEqual(receipt.plan, plan); assert.deepEqual(receipt.results.map(result => result.name), receipt.shard_plan);
        assert.ok(receipt.results.every(result => result.status === 'ok' && Number.isInteger(result.duration_ms)));
      }
      const verify = run([...files, '--verify-receipts', sub, '--shards', String(count)]);
      assert.equal(verify.status, 0, verify.stdout + verify.stderr);
      assert.match(verify.stdout, new RegExp(`OK {3}${count} receipts, disjoint, union = unsharded plan \\(2 items\\), all green`));
    }

    const good = path.join(dir, '2'), read = name => JSON.parse(fs.readFileSync(path.join(good, name), 'utf8'));
    const tamper = (label, mutate, verifyArgs = [...files, '--shards', '2'], pattern = /receipts REJECTED/) => {
      const sub = fs.mkdtempSync(path.join(dir, 'bad-'));
      const receipts = { 'shard-1-of-2.json': read('shard-1-of-2.json'), 'shard-2-of-2.json': read('shard-2-of-2.json') };
      mutate(receipts);
      for (const [name, receipt] of Object.entries(receipts)) if (receipt !== undefined) {
        fs.writeFileSync(path.join(sub, name), typeof receipt === 'string' ? receipt : JSON.stringify(receipt));
      }
      const result = run([...verifyArgs, '--verify-receipts', sub]);
      assert.equal(result.status, 1, `${label} must be rejected\n${result.stdout}${result.stderr}`);
      assert.match(result.stdout, pattern, label);
    };
    tamper('a missing worker', receipts => { delete receipts['shard-2-of-2.json']; }, undefined, /shard 2\/2: receipt missing/);
    tamper('a failed harness', receipts => { receipts['shard-1-of-2.json'].results[0].status = 'fail'; }, undefined, /test-apartment-chat-presenter\.cjs fail/);
    tamper('a skipped harness', receipts => { receipts['shard-2-of-2.json'].results = []; }, undefined, /results do not match/);
    tamper('a harness run twice', receipts => {
      receipts['shard-2-of-2.json'].results.push(receipts['shard-1-of-2.json'].results[0]);
    }, undefined, /also ran in shard 1/);
    tamper('a narrowed full plan', receipts => { receipts['shard-1-of-2.json'].plan.pop(); }, undefined, /full plan differs/);
    tamper('a moved harness', receipts => {
      const [one, two] = [receipts['shard-1-of-2.json'], receipts['shard-2-of-2.json']];
      two.shard_plan.unshift(...one.shard_plan); two.results.unshift(...one.results); one.shard_plan = []; one.results = [];
    }, undefined, /shard plan differs from the partition/);
    tamper('another head', receipts => { receipts['shard-2-of-2.json'].head = '0'.repeat(40); }, undefined, /head .* differs/);
    tamper('another change set', receipts => { receipts['shard-1-of-2.json'].changed_files = ['README.md']; }, undefined, /changed_files .* differs/);
    tamper('a stray worker', receipts => { receipts['shard-3-of-2.json'] = receipts['shard-2-of-2.json']; }, undefined, /not a receipt for shards 1\.\.2/);
    tamper('an unreadable receipt', receipts => { receipts['shard-1-of-2.json'] = '{'; }, undefined, /unreadable/);
    tamper('receipts for a different worker count', () => {}, [...files, '--shards', '3'], /not a receipt for shards 1\.\.3/);
    tamper('receipts for a different plan', () => {}, ['--files', 'tools/test-apartment-travel-guard.cjs', '--shards', '2'], /full plan differs/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the two directional browser parts are both planned together and run on different workers', () => {
  const parts = ['test-apartment-directional-browser.mjs', 'test-apartment-directional-browser-part2.mjs'];
  for (const argv of [['--base', actualBase()], ['--files', 'app/src/home-apartment-directional.js'],
    ['--files', 'tools/fixtures/apartment-directional-browser-proof.mjs'], ['--files', 'app/src/home-apartment.jsx,app/src/home-3d/engine.js']]) {
    const full = planOf(argv);
    assert.equal(parts.filter(name => full.includes(name)).length === 0 || parts.every(name => full.includes(name)), true,
      'a change that triggers one directional part triggers both: ' + argv.join(' '));
    if (!full.includes(parts[0])) continue;
    for (const count of [2, 3, 4]) {
      const owners = parts.map(name => [...Array(count).keys()].filter(index => planOf([...argv, '--shard', `${index + 1}/${count}`]).includes(name)));
      assert.ok(owners.every(list => list.length === 1), 'each part has exactly one worker');
      assert.notEqual(owners[0][0], owners[1][0], `the parts run on different workers with ${count} shards: ${argv.join(' ')}`);
    }
  }
});

test('all five WebGPU lighting proof parts are planned together and use separate workers', () => {
  const parts = ['test-apartment-lit-webgpu-browser.mjs', 'test-apartment-lit-webgpu-browser-part2.mjs',
    'test-apartment-lit-webgpu-browser-part3.mjs', 'test-apartment-lit-webgpu-browser-part4.mjs', 'test-apartment-lit-webgpu-browser-part5.mjs'];
  for (const file of ['app/src/home-3d/lit-exposure.mjs', 'tools/fixtures/apartment-lit-webgpu-browser-proof.mjs',
    'tools/test-apartment-lit-webgpu-browser-part3.mjs', 'tools/test-apartment-lit-webgpu-browser-part5.mjs']) {
    const argv = ['--files', file], full = planOf(argv);
    assert.ok(parts.every(name => full.includes(name)), 'the complete lighting proof guards ' + file);
    for (const count of [5, 6, 8]) {
      const shards = Array.from({ length: count }, (_, index) => planOf([...argv, '--shard', `${index + 1}/${count}`]));
      const owners = parts.map(name => shards.flatMap((plan, index) => plan.includes(name) ? [index] : []));
      assert.ok(owners.every(list => list.length === 1), 'each proof part has exactly one worker');
      assert.equal(new Set(owners.flat()).size, parts.length, 'lighting proof parts use separate workers with ' + count + ' shards');
    }
  }
});

test('renderer parity always selects Cloud, Mesh and Photo on separate workers', () => {
  const formats = ['test-apartment-webgpu-renderer-browser.mjs', 'test-apartment-webgpu-mesh-browser.mjs',
    'test-apartment-webgpu-mesh-browser-part2.mjs',
    'test-apartment-webgpu-photo-browser.mjs', 'test-apartment-webgpu-photo-browser-part2.mjs'];
  for (const file of ['app/src/home-apartment.jsx', 'app/src/home-3d/markers.js', 'app/src/home-3d/engine.js',
    ...formats.map(name => 'tools/' + name)]) {
    const full = planOf(['--files', file]);
    assert.ok(formats.every(name => full.includes(name)), 'all scan formats guard ' + file);
    const shards = Array.from({ length: 8 }, (_, index) => planOf(['--files', file, '--shard', `${index + 1}/8`]));
    const owners = formats.map(name => shards.flatMap((plan, index) => plan.includes(name) ? [index] : []));
    assert.ok(owners.every(list => list.length === 1), 'each format runs once');
    assert.equal(new Set(owners.flat()).size, formats.length, 'renderer formats use separate workers for ' + file);
  }
});

test('all Setup rail phases are selected together and distributed across workers', () => {
  const parts = ['test-apartment-setup-rail-browser.mjs', 'test-apartment-setup-rail-browser-part2.mjs', 'test-apartment-setup-rail-browser-part3.mjs'];
  for (const file of ['app/src/home-apartment.jsx', 'tools/fixtures/apartment-setup-rail-proof.mjs', 'tools/test-apartment-setup-rail-browser-part3.mjs']) {
    const argv = ['--files', file], full = planOf(argv);
    assert.ok(parts.every(name => full.includes(name)), 'all nine Setup checks guard ' + file);
    for (const count of [3, 8]) {
      const shards = Array.from({length:count}, (_,index) => planOf([...argv, '--shard', `${index+1}/${count}`]));
      const owners = parts.map(name => shards.flatMap((plan,index) => plan.includes(name) ? [index] : []));
      assert.ok(owners.every(list => list.length === 1));
      assert.equal(new Set(owners.flat()).size, parts.length);
    }
  }
});

for (const [format, mode] of [['photo', 'splat'], ['mesh', 'mesh']]) test(`the two ${format} parity parts retain frames and contracts without dropping either phase`, () => {
  const files = [`test-apartment-webgpu-${format}-browser.mjs`, `test-apartment-webgpu-${format}-browser-part2.mjs`];
  const phases = files.map(file => {
    const source = fs.readFileSync(path.join(root, 'tools', file), 'utf8');
    assert.ok(source.includes(`__HOME_WEBGPU_PROOF_MODES = ['${mode}']`));
    const match = /__HOME_WEBGPU_PROOF_PHASE = '(frames|contracts)'/.exec(source);
    assert.ok(match, file + ' selects its parity phase');
    return match[1];
  });
  assert.deepEqual(phases.sort(), ['contracts', 'frames']);
});
