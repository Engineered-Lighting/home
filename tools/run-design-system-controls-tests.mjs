import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const dir = new URL('./design-system/tests/', import.meta.url);
const files = readdirSync(dir).filter(name => name.endsWith('.test.mjs')).sort();
if (!files.length) throw new Error('No design-system control tests found');
const run = spawnSync(process.execPath, ['--test', '--test-concurrency=2', ...files.map(name => fileURLToPath(new URL(name, dir)))], {stdio:'inherit'});
if (run.error) throw run.error;
process.exitCode = run.status ?? 1;
