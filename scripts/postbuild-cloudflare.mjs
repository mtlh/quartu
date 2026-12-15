// adapter-cloudflare v10 writes the deployable Worker to the build-output
// spec under .cloudflare/output. `wrangler preview` (the Workers Builds
// preview deploy command) refuses to run while that directory exists, and
// plain `wrangler deploy` reads wrangler.jsonc instead of the spec output.
// Copy the bundle and assets to the locations wrangler.jsonc points at and
// remove the spec output so both commands deploy the same artifact.
import { cpSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const workersDir = join('.cloudflare', 'output', 'v1', 'workers');
const [worker] = readdirSync(workersDir);
if (!worker) throw new Error(`No worker build output found in ${workersDir}`);

const source = join(workersDir, worker);
const target = join('.svelte-kit', 'cloudflare');
cpSync(join(source, 'bundle'), join(target, 'bundle'), { recursive: true, force: true });
cpSync(join(source, 'assets'), join(target, 'assets'), { recursive: true, force: true });
rmSync(join('.cloudflare', 'output'), { recursive: true, force: true });

if (!existsSync(join(target, 'bundle', 'index.js'))) {
	throw new Error(`Expected ${join(target, 'bundle', 'index.js')} after copying the build output`);
}
console.log(`Copied ${source} to ${target} and removed .cloudflare/output`);
