// Builds the @holders packages that ARC uses from a holders checkout and packs them into
// vendor/holders, which package.json depends on (`file:vendor/holders/...tgz`) until @holders is
// published to npm. Usage: node scripts/vendor-holders.mjs [path to holders] (default: the
// HOLDERS_DIR environment variable, or ../holders). It then installs the tarballs by path, since a
// plain `npm install` would keep the old ones, whose integrity package-lock.json records.
// `@holders/html-3d`, `@holders/html-mui` and `@holders/native` are devDependencies: only the homepage's
// demo (site/) uses html-3d and html-mui, and only the React Native smoke test (src/tests/native/) uses
// native.
import { execSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGES = ['core', 'html'];
const DEV_PACKAGES = ['html-3d', 'html-mui', 'native'];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const holders = resolve(process.argv[2] ?? process.env.HOLDERS_DIR ?? join(root, '..', 'holders'));
const vendor = join(root, 'vendor', 'holders');

mkdirSync(vendor, { recursive: true });
for (const file of readdirSync(vendor)) {
    if (file.endsWith('.tgz')) {
        rmSync(join(vendor, file));
    }
}
for (const name of [...PACKAGES, ...DEV_PACKAGES]) {
    const folder = join(holders, '@holders', name);
    console.log(`Building and packing @holders/${name} from ${folder}`);
    execSync('npm run build', { cwd: folder, stdio: 'inherit' });
    execSync(`npm pack --pack-destination "${vendor}"`, { cwd: folder, stdio: 'inherit' });
}
const tarballs = readdirSync(vendor).filter(file => file.endsWith('.tgz'));
console.log(`Packed into ${vendor}: ${tarballs.join(', ')}; installing them`);
install(PACKAGES, '');
install(DEV_PACKAGES, '--save-dev ');

/** Installs the tarballs of `names` with npm's `flags`. */
function install(names, flags) {
    const paths = tarballs.filter(file => names.some(name => new RegExp(`^holders-${name}-\\d+\\.`).test(file)))
        .map(file => `./vendor/holders/${file}`);
    execSync(`npm install ${flags}${paths.join(' ')}`, { cwd: root, stdio: 'inherit' });
}
