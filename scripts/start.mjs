import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vendor = resolve(root, 'vendor/jieqi');
const mode = process.argv[2];
if (!['gui', 'arena'].includes(mode)) {
  process.stderr.write('Usage: node scripts/start.mjs gui|arena\n');
  process.exit(2);
}
const enginesDir = resolve(vendor, 'engines');
mkdirSync(enginesDir, { recursive: true });
const registryPath = resolve(enginesDir, 'engines.json');
let registry = {};
try {
  registry = JSON.parse(readFileSync(registryPath, 'utf8'));
} catch {}
const added = Array.isArray(registry.added) ? registry.added : [];
for (const version of ['v2','v3','v4','v5d','v5','v6','v6plain','v6always','v6eval','v6mate']) {
  const args = '"{root}/../../src/jep-ismcts.mjs" '+version;
  const entry = { id: 'course/'+version, name: '揭棋 AI '+version, command: '{node}', args, cwd: vendor };
  const index = added.findIndex((item) => item.id === entry.id);
  if (index < 0) added.push(entry);
  else added[index] = entry;
}
writeFileSync(registryPath, JSON.stringify({ ...registry, added }, null, 2) + '\n');

const script = resolve(vendor, mode, 'server.js');
process.chdir(vendor);
process.argv = [process.execPath, script, '--no-open', '--stay'];
await import(pathToFileURL(script).href);
