import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { controlTestFiles } from './design-system/control-test-files.mjs';

const files = controlTestFiles().map(name => fileURLToPath(new URL(name, import.meta.url)));
// Each full-shell test starts a real software renderer. On Windows two concurrent
// SwiftShader rooms can stall each other before React even mounts.
const workers = process.platform === 'win32' && process.env.M2_SWIFTSHADER === '1' ? 1 : 2;
const run = spawnSync(process.execPath, ['--test', '--test-concurrency=' + workers, ...files], {stdio:'inherit'});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
