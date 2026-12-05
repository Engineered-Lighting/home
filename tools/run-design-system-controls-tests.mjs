import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { controlTestFiles } from './design-system/control-test-files.mjs';

const files = controlTestFiles().map(name => fileURLToPath(new URL(name, import.meta.url)));
const run = spawnSync(process.execPath, ['--test', '--test-concurrency=2', ...files], {stdio:'inherit'});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
