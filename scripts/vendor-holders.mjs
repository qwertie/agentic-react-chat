// Builds the @holders packages that ARC uses from a holders checkout and packs them into
// vendor/holders, which package.json depends on (`file:vendor/holders/...tgz`) until @holders is
// published to npm. Usage: node scripts/vendor-holders.mjs [path to holders] (default: the
// HOLDERS_DIR environment variable, or ../holders). Afterwards, run `npm install` here, in site/
// and in demo/ to pick up the new tarballs.
import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGES = ['core', 'html'];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const holders = resolve(process.argv[2] ?? process.env.HOLDERS_DIR ?? join(root, '..', 'holders'));
const vendor = join(root, 'vendor', 'holders');

mkdirSync(vendor, { recursive: true });
for (const file of readdirSync(vendor)) {
    if (file.endsWith('.tgz')) {
        rmSync(join(vendor, file));
    }
}
for (const name of PACKAGES) {
    const folder = join(holders, '@holders', name);
    console.log(`Building and packing @holders/${name} from ${folder}`);
    execSync('npm run build', { cwd: folder, stdio: 'inherit' });
    execSync(`npm pack --pack-destination "${vendor}"`, { cwd: folder, stdio: 'inherit' });
}
console.log(`Packed into ${vendor}: ${readdirSync(vendor).join(', ')}`);
