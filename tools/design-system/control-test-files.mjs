import { readdirSync } from 'node:fs';

export function controlTestFiles(directory = new URL('./tests/', import.meta.url)) {
  const files = readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map(entry => 'design-system/tests/' + entry.name)
    .sort();
  if (!files.length) throw new Error('No design-system control tests found');
  return files;
}
