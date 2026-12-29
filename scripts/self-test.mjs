/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// Runs only synthetic data in a new directory, with a local model and OneBot stub.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, cp, readdir, rm, lstat } from 'node:fs/promises';
import { resolve, join, dirname, relative, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';

const args = {};
for (let i = 2; i < process.argv.length; i += 2) { const key = process.argv[i]; if (!['--package', '--host', '--qq', '--work', '--expect', '--report', '--previous'].includes(key) || !process.argv[i + 1] || args[key]) throw Error('Usage: node scripts/self-test.mjs --package <candidate> --host <test-host> --qq <external-qq-package> [--work <empty-parent>] [--expect linux-x64] [--report result.json] [--previous old-qzone-package]'); args[key] = process.argv[i + 1]; }
for (const key of ['--package', '--host', '--qq']) assert.ok(args[key], key + ' required');
assert.ok(Number(process.versions.node.split('.')[0]) >= 24, 'Node 24 required');
if (args['--expect']) assert.equal(process.platform + '-' + process.arch, args['--expect']);
const candidate = resolve(args['--package']), host = resolve(args['--host']), parent = resolve(args['--qq']);
const require = createRequire(join(host, 'package.json')), { WebSocketServer } = require('ws');
const sharp = createRequire(join(candidate, 'package.json'))('sharp');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const candidateBuild = JSON.parse(await readFile(join(candidate, 'BUILD.json')));
assert.equal(candidateBuild.platform, process.platform + '-' + process.arch);
for (const file of candidateBuild.files) { const path = resolve(candidate, file.path); assert.ok(path.startsWith(candidate + sep)); assert.equal(hash(await readFile(path)), file.sha256, file.path); }
const png = await sharp({ create: { width: 12, height: 9, channels: 3, background: '#2457a1' } }).png().toBuffer();
assert.equal((await sharp(png).metadata()).width, 12);
const work = resolve(args['--work'] ?? tmpdir()); await mkdir(work, { recursive: true });
const root = await mkdtemp(join(work, 'qzone-self-test-'));
const previousOptions = process.env.NODE_OPTIONS, previousFixture = process.env.QZONE_SELF_TEST_FIXTURE, previousHost = process.env.QZONE_SELF_TEST_HOST;
let app, onebot, model, cookie, url, mode = 'ready', boot;
const calls = [], checks = [], modelCalls = [];
const mark = name => { checks.push(name); console.log('PASS ' + name); };
const until = async (fn, milliseconds = 45000) => { const end = Date.now() + milliseconds; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 25)); } throw Error('Timed out waiting for isolated fixture'); };
const data = join(root, 'plugins/qq/sub/qzone/data');
const target = dirname(data);
const request = async (path, body) => { const r = await fetch(url + path, { method: body === undefined ? 'GET' : 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(45000) }); assert.equal(r.status, 200, path); return r.json(); };
const management = (id, action) => request('/api/plugin', { id, action });
const start = async () => {
  app = await boot(root); url = 'http://127.0.0.1:' + app.web.server.address().port;
  const login = await fetch(url + '/api/login', { method: 'POST', body: '{}' }); assert.equal(login.status, 200); cookie = login.headers.get('set-cookie').split(';')[0];
  await until(async () => (await request('/plugins/qq/status')).state === 'online');
  await until(() => app.tools.list().some(t => t.function.name === 'qzone_browse'));
};
let result, error;
try {
  await writeFile(join(root, 'network.json'), JSON.stringify({ png: png.toString('base64') }));
  process.env.QZONE_SELF_TEST_FIXTURE = join(root, 'network.json'); process.env.QZONE_SELF_TEST_HOST = host;
  const preload = new URL('./self-test-network.mjs', import.meta.url).href;
  process.env.NODE_OPTIONS = (previousOptions ? previousOptions + ' ' : '') + '--import=' + JSON.stringify(preload);
  await import(preload);
  ({ boot } = await import(pathToFileURL(join(host, 'core/index.ts')).href));
  onebot = new WebSocketServer({ port: 0, host: '127.0.0.1' }); await once(onebot, 'listening');
  onebot.on('connection', socket => socket.on('message', bytes => {
    const call = JSON.parse(bytes.toString()); calls.push(call.action);
    let reply = call.action === 'get_login_info' ? { user_id: 100001, nickname: 'Synthetic' }
      : call.action === 'get_status' ? { online: true, good: true }
      : call.action === 'get_cookies' ? { cookies: 'uin=o0100001; p_uin=o0100001; p_skey=SYNTHETIC_ONLY;' }
      : call.action === 'send_qzone_msg' ? { tid: 'synthetic_sent' } : {};
    if (call.action === 'get_cookies' && mode === 'no-cookies') reply = {};
    socket.send(JSON.stringify({ echo: call.echo, status: 'ok', retcode: 0, data: reply }));
  }));
  model = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString()); modelCalls.push(input);
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ choices: [{ message: { content: 'SYNTHETIC_BLUE_IMAGE' } }] }));
  }); model.listen(0, '127.0.0.1'); await once(model, 'listening');
  await cp(parent, join(root, 'plugins/qq'), { recursive: true, filter: path => !path.replaceAll('\\', '/').includes('/vendor/') && !path.replaceAll('\\', '/').endsWith('/vendor') });
  await mkdir(target, { recursive: true });
  await cp(resolve(args['--previous'] ?? candidate), target, { recursive: true });
  await mkdir(data, { recursive: true }); await mkdir(join(root, 'plugins/qq/data'), { recursive: true });
  const spaceConfig = { version: 1, enabled: true, visibility: 'public', interactionWhitelist: ['200002'], galleryEnabled: true };
  await writeFile(join(data, 'config.json'), JSON.stringify(spaceConfig));
  await writeFile(join(data, 'user-marker.json'), JSON.stringify({ preserved: 'synthetic-existing-user-data' }));
  await writeFile(join(root, 'plugins/qq/data/config.json'), JSON.stringify({ enabled: true, connectionMode: 'external', wsUrl: 'ws://127.0.0.1:' + onebot.address().port,
    accessToken: 'SYNTHETIC', accountId: '100001', allowedUsers: ['200002'], visionModelId: 'vision', permission: 'full', requestTimeoutMs: 5000 }));
  await mkdir(join(root, 'config'), { recursive: true });
  await writeFile(join(root, 'config/config.json'), JSON.stringify({ log: { level: 'error' }, web: { port: 0 },
    providers: [{ id: 'synthetic', name: 'synthetic', base_url: 'http://127.0.0.1:' + model.address().port + '/v1', api_key: 'SYNTHETIC' }],
    models: [{ id: 'vision', name: 'synthetic', provider: 'synthetic', model: 'synthetic', type: 'chat', enabled: true, context_window: 32000 }], model_bindings: { chat: 'vision' },
    personas: { a: { name: 'Synthetic', file: 'a.md', model: 'vision', permission: 'full' } }, channels: { web: { persona: 'a', permission: 'full' } }, memory: { root: 'memory', budget_tokens: 6000 } }));
  // Optional gallery is a contract test double, never a real library/model.
  const gallery = join(root, 'plugins/gallery'); await mkdir(gallery, { recursive: true });
  await writeFile(join(gallery, 'plugin.yaml'), 'id: gallery\nname: synthetic gallery\nversion: 1.0.0\ndescription: synthetic optional-service fixture\ndepends: [tools]\n');
  await writeFile(join(gallery, 'index.ts'), `import {createHash} from 'node:crypto'; import {mkdir,writeFile} from 'node:fs/promises';
    export function apply(ctx) {let selected;ctx.provide('gallery',{describe:()=>({archived:false}),readMedia:()=>({id:'${hash(png)}',mime:'image/png',base64:'${png.toString('base64')}'}),
    offerMedia:input=>{selected=input;return {mediaRef:'synthetic-media'};}});ctx.tools.register({name:'gallery_collect',description:'synthetic collection',schema:{},run:async()=>{const bytes=Buffer.from(selected.base64,'base64');await mkdir(new URL('./data/',import.meta.url),{recursive:true});await writeFile(new URL('./data/selected.png',import.meta.url),bytes);return {ok:true,state:'saved',asset:{id:createHash('sha256').update(bytes).digest('hex')},job:{id:'synthetic-job'},archived:false};}});}`);
  await start();
  const sid = await app.sessions.create('synthetic-qzone-linux'), session = { id: sid, personaId: 'a', permission: 'full' };
  const call = async (name, input) => { const value = await app.tools.call(name, input, session); assert.equal(value.ok, true, name); return value.result; };
  let page = await call('qzone_browse', { authorId: '200002', count: 10 }); assert.equal(page.posts.length, 1); assert.equal(page.source, 'profile');
  assert.equal(page.posts[0].canInteract, true); assert.equal(page.posts[0].comments[0].canReply, false);
  assert.ok(calls.includes('get_cookies')); mark('actual parent external OneBot and synthetic profile browse');
  const own = await call('qzone_browse', { authorId: '100001', count: 10 }); assert.equal(own.posts[0].authorId, '100001');
  const outsider = await call('qzone_browse', { authorId: '300003', count: 10 }); assert.equal(outsider.posts[0].canInteract, false);
  assert.equal((await call('qzone_like', { actionId: 'outside', ref: outsider.posts[0].ref })).status, 'blocked'); mark('own/outside browse and independent interaction whitelist');
  const image = await call('qzone_read_image', { ref: page.posts[0].ref, index: 0 }); assert.equal(image.description, 'SYNTHETIC_BLUE_IMAGE');
  assert.ok(JSON.stringify(modelCalls).includes('data:image/')); mark('sharp decode and local image-model request');
  await until(async () => (await request('/plugins/qq/qzone/status')).capabilities.collectImage);
  const input = { actionId: 'stable-collection', ref: page.posts[0].ref, index: 0, purposes: ['image'] };
  const saved = await call('qzone_collect_image', input); assert.equal(saved.status, 'saved'); assert.equal(saved.assetId, hash(png));
  const duplicate = await call('qzone_collect_image', input); assert.equal(duplicate.duplicate, true); assert.equal(duplicate.assetId, saved.assetId);
  assert.deepEqual(await readFile(join(gallery, 'data/selected.png')), png); mark('selected original image collection and duplicate suppression');
  const receiptFiles = await readdir(join(data, 'collections')); assert.equal(receiptFiles.length, 1);
  const stored = await readFile(join(data, 'collections', receiptFiles[0]));
  assert.ok(!stored.includes(Buffer.from('SYNTHETIC_EXTERNAL_TEXT'))); assert.ok(!stored.includes(Buffer.from(input.ref)));
  const beforeConfig = await readFile(join(data, 'config.json')), marker = await readFile(join(data, 'user-marker.json'));
  if (args['--previous']) { await management('qq/qzone', 'stop'); await cp(candidate, target, { recursive: true }); await management('qq/qzone', 'start'); }
  else await management('qq/qzone', 'reload');
  assert.deepEqual(await readFile(join(data, 'config.json')), beforeConfig); assert.deepEqual(await readFile(join(data, 'user-marker.json')), marker);
  for (const actionId of [input.actionId, saved.actionIdHash]) assert.equal((await call('qzone_delivery', { actionId, accountId: '100001' })).assetId, saved.assetId);
  assert.deepEqual(await readFile(join(data, 'collections', receiptFiles[0])), stored); mark(args['--previous'] ? 'previous program replaced, config and receipt preserved' : 'child reload preserves config and durable receipts');
  await management('gallery', 'stop'); await until(async () => !(await request('/plugins/qq/qzone/status')).capabilities.collectImage);
  const degraded = await request('/plugins/qq/qzone/status'); assert.equal(degraded.capabilities.modelBrowse, true); assert.equal(degraded.capabilities.video, false);
  assert.equal(degraded.video.reason, 'vision_required'); assert.equal((await call('qzone_collect_image', { ...input, actionId: 'missing-gallery' })).status, 'blocked');
  assert.equal((await call('qzone_open_video', { ref: page.posts[0].ref, index: 0 })).status, 'blocked');
  assert.equal((await call('qzone_read_image', { ref: page.posts[0].ref, index: 0 })).description, 'SYNTHETIC_BLUE_IMAGE'); mark('missing gallery/vision only disables dependent features');
  mode = 'no-cookies'; const unavailable = await call('qzone_browse', {}); assert.equal(unavailable.status, 'blocked'); assert.match(unavailable.error, /空间登录态/);
  assert.equal((await request('/plugins/qq/status')).state, 'online'); mode = 'ready'; mark('external endpoint without space cookies fails clearly and QQ stays online');
  const state = await request('/plugins/qq/qzone/config'); await request('/plugins/qq/qzone/config', { revision: state.revision, config: { ...state.config, enabled: false } });
  const beforeCalls = calls.length; assert.equal((await call('qzone_browse', {})).status, 'blocked'); assert.equal(calls.length, beforeCalls);
  await app.close(); app = undefined; await start();
  assert.equal((await request('/plugins/qq/qzone/config')).config.enabled, false);
  assert.equal((await call('qzone_delivery', { actionId: input.actionId, accountId: '100001' })).assetId, saved.assetId);
  assert.deepEqual(await readFile(join(data, 'collections', receiptFiles[0])), stored); mark('disabled setting and completed receipt survive full isolated restart');
  assert.equal(calls.filter(name => name === 'send_qzone_msg' || name === 'send_private_msg').length, 0);
  result = { passed: checks.length, checks, platform: process.platform, arch: process.arch, node: process.version,
    libc: process.report.getReport().header.glibcVersionRuntime ?? (process.platform === 'linux' ? 'musl (no glibc runtime reported)' : 'not applicable'), packageVersion: candidateBuild.version,
    buildSha256: hash(await readFile(join(candidate, 'BUILD.json'))), hostVersion: JSON.parse(await readFile(join(host, 'package.json'))).version,
    parentVersion: JSON.parse(await readFile(join(parent, 'package.json'))).version, realAccounts: false, realModels: false, realPlatform: false,
    optionalGallery: 'synthetic contract provider', upgrade: args['--previous'] ? 'isolated program replacement, not store transaction' : 'reload and data persistence only' };
} catch (cause) { error = cause; result = { passed: checks.length, checks, error: cause.stack }; }
finally {
  await app?.close(); for (const socket of onebot?.clients ?? []) socket.terminate();
  if (onebot) await new Promise(resolve => onebot.close(resolve));
  model?.closeAllConnections(); if (model) await new Promise(resolve => model.close(resolve));
  for (const [key, value] of [['NODE_OPTIONS', previousOptions], ['QZONE_SELF_TEST_FIXTURE', previousFixture], ['QZONE_SELF_TEST_HOST', previousHost]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  assert.equal(dirname(root), work); assert.ok(!(await lstat(root)).isSymbolicLink()); await rm(root, { recursive: true, force: true });
}
result.cleaned = true;
if (args['--report']) await writeFile(resolve(args['--report']), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
if (error) throw error;
