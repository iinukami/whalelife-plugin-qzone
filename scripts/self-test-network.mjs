/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
// Test-only preload inherited by isolated host/plugin workers. Real network is blocked.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
if (!process.env.QZONE_SELF_TEST_FIXTURE || !process.env.QZONE_SELF_TEST_HOST) throw Error('Missing isolated self-test inputs');
const require = createRequire(process.env.QZONE_SELF_TEST_HOST + '/package.json');
const { MockAgent, setGlobalDispatcher } = require('undici');
const fixture = JSON.parse(readFileSync(process.env.QZONE_SELF_TEST_FIXTURE, 'utf8'));
const agent = new MockAgent(); agent.disableNetConnect(); agent.enableNetConnect(/^127\.0\.0\.1:\d+$/);
const html = author => `<div id="feed_${author}_311_0_1700000000_0_1" data-key="synthetic_${author}"><div class="f-nick"><a link="nameCard_${author}" class="f-name">Synthetic</a></div><i name="feed_data" data-uin="${author}" data-tid="1700000000" data-fkey="synthetic_${author}"></i><div class="f-info">SYNTHETIC_EXTERNAL_TEXT</div><img src="https://a1.qpic.cn/qzone-self-test.png"><video></video><li class="comments-item" data-type="commentroot" data-tid="1" data-uin="300003"><div class="comments-content">SYNTHETIC_COMMENT</div></li></div>`;
const pool = agent.get('https://user.qzone.qq.com');
pool.intercept({ path: /\/feeds3_html_more\?/, method: 'GET' }).reply(200, { code: 0, data: { main: {}, data: ['100001', '200002', '300003'].map(author => ({ html: html(author) })) } }).persist();
pool.intercept({ path: /\/feeds_html_act_all\?/, method: 'GET' }).reply(options => {
  const author = new URL('https://user.qzone.qq.com' + options.path).searchParams.get('uin');
  return { statusCode: 200, data: { code: 0, data: { main: { hasMoreFeeds_0: false }, friend_data: [{ html: html(author) }] } } };
}).persist();
pool.intercept({ path: /\/internal_dolike_app\?/, method: 'POST' }).reply(200, { code: 0 }).persist();
agent.get('https://a1.qpic.cn').intercept({ path: '/qzone-self-test.png', method: 'GET' })
  .reply(200, Buffer.from(fixture.png, 'base64'), { headers: { 'content-type': 'image/png' } }).persist();
setGlobalDispatcher(agent);
