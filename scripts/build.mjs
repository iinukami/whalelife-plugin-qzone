/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
import { build } from 'esbuild';
import { mkdir, mkdtemp, copyFile, writeFile, readFile, readdir, lstat, realpath, open, rename, rm, unlink } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const copied = ['plugin.yaml', 'README.md', 'LICENSE', 'LICENSE-ADDITIONAL', 'NOTICE.md', 'THIRD_PARTY_NOTICES.md',
  'sub/gallery/plugin.yaml', 'scripts/qzone-gallery-migration.mjs'];
const required = [...copied, 'index.ts', 'sub/gallery/index.ts', 'package.json', 'package-lock.json'];
const json = async path => JSON.parse(await readFile(path, 'utf8'));
const exists = async path => lstat(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
export function targetPlatform(value = process.platform + '-' + process.arch) {
  if (!['win32-x64', 'linux-x64', 'linux-arm64'].includes(value)) throw Error('Unsupported build target: ' + value);
  return value;
}

async function installLocked(output, flags = []) {
  const candidates = [process.env.npm_execpath, resolve(process.execPath, '..', 'node_modules/npm/bin/npm-cli.js'),
    resolve(process.execPath, '..', '../node_modules/npm/bin/npm-cli.js')].filter(Boolean);
  let npm;
  for (const candidate of candidates) if (await exists(candidate)) { npm = candidate; break; }
  const args = ['ci', '--omit=dev', '--include=optional', '--ignore-scripts', '--bin-links=false', '--no-audit', '--no-fund', ...flags];
  const result = spawnSync(npm ? process.execPath : 'npm', npm ? [npm, ...args] : args,
    { cwd: output, stdio: 'inherit', windowsHide: true, timeout: 300000 });
  if (result.error || result.status !== 0) throw Error('Locked dependency installation failed', { cause: result.error });
}

/** One OS/CPU package must run on both Debian/Ubuntu and Alpine. */
async function installDependencies(output, stage, platform) {
  if (!platform.startsWith('linux-')) return installLocked(output);
  const arch = platform.slice(6), flags = ['--os=linux', '--cpu=' + arch];
  await installLocked(output, [...flags, '--libc=glibc']);
  const musl = join(stage, 'musl'); await mkdir(musl);
  for (const name of ['package.json', 'package-lock.json']) await copyFile(join(output, name), join(musl, name));
  await installLocked(musl, [...flags, '--libc=musl']);
  const copyTree = async (from, to) => {
    await ordinaryDirectory(from); await mkdir(to, { recursive: true });
    for (const entry of await readdir(from, { withFileTypes: true })) {
      if (entry.isDirectory()) await copyTree(join(from, entry.name), join(to, entry.name));
      else if (entry.isFile()) await copyFile(join(from, entry.name), join(to, entry.name));
      else throw Error('Dependency contains a link: ' + entry.name);
    }
  };
  for (const name of ['sharp-linuxmusl-' + arch, 'sharp-libvips-linuxmusl-' + arch])
    await copyTree(join(musl, 'node_modules/@img', name), join(output, 'node_modules/@img', name));
  // npm's hidden installation lock also describes the merged optional packages.
  const installedPath = join(output, 'node_modules/.package-lock.json'), installed = await json(installedPath);
  const extra = await json(join(musl, 'node_modules/.package-lock.json'));
  for (const [name, value] of Object.entries(extra.packages)) if (name.startsWith('node_modules/@img/') && name.includes('linuxmusl-' + arch)) installed.packages[name] = value;
  await writeFile(installedPath, JSON.stringify(installed, null, 2) + '\n');
}

export async function validateNative(target, files, platform) {
  if (!platform.startsWith('linux-')) return;
  const arch = platform.slice(6), machine = arch === 'x64' ? 62 : 183;
  const expected = ['sharp-linux-', 'sharp-libvips-linux-', 'sharp-linuxmusl-', 'sharp-libvips-linuxmusl-'].map(name => 'node_modules/@img/' + name + arch + '/');
  for (const prefix of expected) if (!files.some(file => file.path.startsWith(prefix) && /\.(node|so(\.\d+)*)$/.test(file.path))) throw Error('Missing Linux native runtime: ' + prefix);
  for (const file of files) {
    if (/\.(exe|dll|dylib)$/i.test(file.path)) throw Error('Unexpected non-Linux runtime: ' + file.path);
    if (!/\.(node|so(\.\d+)*)$/.test(file.path)) continue;
    if (!expected.some(prefix => file.path.startsWith(prefix))) throw Error('Unexpected native runtime: ' + file.path);
    const bytes = await readFile(join(target, file.path));
    if (bytes.length < 20 || bytes.subarray(0, 4).toString('hex') !== '7f454c46' || bytes[4] !== 2 || bytes[5] !== 1 || bytes.readUInt16LE(18) !== machine)
      throw Error('Wrong ELF architecture: ' + file.path);
  }
}
async function ordinaryDirectory(path) {
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || resolve(await realpath(path)) !== resolve(path))
    throw Error('Build directory must not be a link: ' + path);
}

/** Validate all emitted paths, installed versions and bytes before replacing an output. */
export async function validatePackage(target, lock) {
  const allowed = new Set([...required, 'BUILD.json', 'node_modules/.package-lock.json']);
  const packages = Object.entries(lock.packages).filter(([path, entry]) => path && !entry.dev && !entry.link)
    .map(([path]) => path).sort((a, b) => b.length - a.length);
  const files = [], seen = new Set();
  const walk = async (directory, prefix = '') => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = prefix + entry.name, path = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw Error('Package contains a link: ' + relative);
      if (entry.isDirectory()) {
        const known = [...allowed].some(file => file.startsWith(relative + '/'))
          || packages.some(pkg => pkg === relative || pkg.startsWith(relative + '/') || relative.startsWith(pkg + '/'));
        if (!known) throw Error('Unexpected package directory: ' + relative);
        await walk(path, relative + '/');
      } else if (entry.isFile()) {
        const owner = packages.find(pkg => relative.startsWith(pkg + '/'));
        if (!allowed.has(relative) && !owner) throw Error('Unexpected package file: ' + relative);
        if (owner && relative === owner + '/package.json' && (await json(path)).version !== lock.packages[owner].version)
          throw Error('Installed version differs from source lock: ' + owner);
        seen.add(relative);
        if (relative !== 'BUILD.json') { const bytes = await readFile(path); files.push({ path: relative, bytes: bytes.length, sha256: sha256(bytes) }); }
      } else throw Error('Unsupported package entry: ' + relative);
    }
  };
  await ordinaryDirectory(target); await walk(target);
  for (const path of required) if (!seen.has(path)) throw Error('Missing package file: ' + path);
  for (const name of Object.keys(lock.packages[''].dependencies ?? {}))
    if (!seen.has('node_modules/' + name + '/package.json')) throw Error('Missing production dependency: ' + name);
  return files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}

export async function buildPackage(options = {}) {
  // Anchor to this source checkout, never the caller's cwd or an installed plugin.
  const source = fileURLToPath(new URL('..', import.meta.url));
  await ordinaryDirectory(source);
  const pkg = await json(join(source, 'package.json')), lockBytes = await readFile(join(source, 'package-lock.json'));
  const lock = JSON.parse(lockBytes), manifest = await readFile(join(source, 'plugin.yaml'), 'utf8');
  if (pkg.name !== 'whalelife-plugin-qzone' || pkg.scripts?.build !== 'node scripts/build.mjs' || !pkg.devDependencies?.esbuild
    || !await exists(join(source, 'src/index.ts'))) throw Error('Build requires the QZone source checkout');
  if (lock.lockfileVersion !== 3 || lock.name !== pkg.name || lock.version !== pkg.version || lock.packages['']?.version !== pkg.version
    || JSON.stringify(lock.packages[''].dependencies) !== JSON.stringify(pkg.dependencies)
    || !manifest.split(/\r?\n/).includes('version: ' + pkg.version)) throw Error('Package, manifest and source lock must agree');
  const platform = targetPlatform(options.target), candidate = options.target !== undefined;
  if (platform.startsWith('win32-') && (process.platform !== 'win32' || process.arch !== 'x64')) throw Error('Windows build requires Windows x64');
  const dist = join(source, 'dist');
  if (!await exists(dist)) await mkdir(dist);
  await ordinaryDirectory(dist);
  let parent = dist;
  if (candidate) for (const name of ['candidates', pkg.version, platform]) {
    parent = join(parent, name); if (!await exists(parent)) await mkdir(parent); await ordinaryDirectory(parent);
  }
  const target = join(parent, 'qzone');
  if (candidate && await exists(target)) throw Error('Candidate already exists; preserve it and use a fresh source checkout: ' + target);
  if (await exists(target)) await ordinaryDirectory(target);
  const lockPath = join(dist, '.qzone-build.lock');
  const handle = await open(lockPath, 'wx'); // Exclusive; never steal another build's lock.
  let stage, preserve = false;
  try {
    stage = await mkdtemp(join(dist, '.qzone-build-'));
    const output = join(stage, 'qzone'); await mkdir(join(output, 'sub/gallery'), { recursive: true });
    for (const [entry, out] of [['src/index.ts', 'index.ts'], ['src/gallery.ts', 'sub/gallery/index.ts']])
      await build({ absWorkingDir: source, entryPoints: [entry], outfile: join(output, out), bundle: true, platform: 'node', format: 'esm', target: 'node24', packages: 'external' });
    for (const name of copied) { await mkdir(dirname(join(output, name)), { recursive: true }); await copyFile(join(source, name), join(output, name)); }
    const runtimePackage = { ...pkg }; delete runtimePackage.devDependencies; delete runtimePackage.scripts;
    // Keep the source's exact resolved graph and integrity; only omit development root declarations.
    const runtimeLock = structuredClone(lock); delete runtimeLock.packages[''].devDependencies;
    await writeFile(join(output, 'package.json'), JSON.stringify(runtimePackage, null, 2) + '\n');
    await writeFile(join(output, 'package-lock.json'), JSON.stringify(runtimeLock, null, 2) + '\n');
    await installDependencies(output, stage, platform);
    if (JSON.stringify(await json(join(output, 'package-lock.json'))) !== JSON.stringify(runtimeLock)) throw Error('Dependency installation changed the lock');
    const files = await validatePackage(output, lock);
    await validateNative(output, files, platform);
    await writeFile(join(output, 'BUILD.json'), JSON.stringify({ schema: 1, name: pkg.name, version: pkg.version, platform,
      ...(platform.startsWith('linux-') ? { libc: ['glibc', 'musl'] } : {}), sourceLockSha256: sha256(lockBytes), files }, null, 2) + '\n');
    if (!(await readFile(join(source, 'package-lock.json'))).equals(lockBytes)) throw Error('Source lock changed during build');
    await ordinaryDirectory(dist); await ordinaryDirectory(parent);
    if (candidate && await exists(target)) throw Error('Candidate appeared during build; refusing to replace it');
    const previous = join(stage, 'previous'); let moved = false;
    if (await exists(target)) { await ordinaryDirectory(target); await rename(target, previous); moved = true; }
    try { await rename(output, target); }
    catch (error) {
      if (moved) { try { await rename(previous, target); } catch (rollback) { preserve = true; throw new AggregateError([error, rollback], 'Previous build preserved at ' + previous); } }
      throw error;
    }
    console.log('Built ' + target);
    return target;
  } finally {
    try {
      if (stage && !preserve) {
        await ordinaryDirectory(dist); await ordinaryDirectory(stage);
        if (dirname(resolve(stage)) !== resolve(dist)) throw Error('Refusing cleanup outside owned build directory');
        await rm(stage, { recursive: true, force: true });
      }
    } finally { await handle.close(); await unlink(lockPath); }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length > 3 || (process.argv[2] && !/^--target=(linux-(x64|arm64)|win32-x64)$/.test(process.argv[2])))
    throw Error('Usage: node scripts/build.mjs [--target=linux-x64 | --target=linux-arm64 | --target=win32-x64]');
  await buildPackage({ target: process.argv[2]?.slice(9) });
}
