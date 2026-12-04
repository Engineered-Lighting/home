import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const dir = new URL('./design-system/tests/', import.meta.url);
const files = readdirSync(dir).filter(name => name.endsWith('.test.mjs')).sort();
if (!files.length) throw new Error('No design-system control tests found');
// Each full-shell test starts a real software renderer. On Windows two concurrent
// SwiftShader rooms can stall each other before React even mounts.
const workers = process.platform === 'win32' && process.env.M2_SWIFTSHADER === '1' ? 1 : 2;
const run = spawnSync(process.execPath, ['--test', '--test-concurrency=' + workers, ...files.map(name => fileURLToPath(new URL(name, dir)))], {stdio:'inherit'});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
