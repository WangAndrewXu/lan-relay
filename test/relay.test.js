'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdir, mkdtemp, readFile, readdir, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const serverPath = path.join(__dirname, '..', 'server.js');
const room = '1'.repeat(32);
const messages = `/api/conversations/${room}/messages`;
const upload = `/api/conversations/${room}/files?name=${encodeURIComponent('文件 (1).txt')}`;
const headers = { 'X-Lan-Relay': '1', 'X-Device': 'test-device', 'X-Device-Type': 'windows' };

async function fixture(t, { legacy = false } = {}) {
  const data = await mkdtemp(path.join(os.tmpdir(), 'lan-relay-test-'));
  let stop;
  t.after(async () => {
    await stop?.();
    await rm(data, { recursive: true, force: true, maxRetries: 5 });
  });
  if (legacy) {
    const id = '26ebd79d-157a-45e9-bc41-2a0802e8e282';
    const dir = path.join(data, 'messages', id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'message.json'), JSON.stringify({
      id, kind: 'file', name: 'legacy.txt', size: 6, sender: 'legacy', device: '设备', at: '2025-01-01T00:00:00.000Z',
    }));
    await writeFile(path.join(dir, 'file'), 'legacy');
  }
  return {
    data,
    async start() {
      await stop?.();
      const child = spawn(process.execPath, [serverPath], {
        env: { ...process.env, PORT: '0', LAN_RELAY_DATA: data, LAN_RELAY_HOST: '127.0.0.1', LAN_RELAY_TAILSCALE: '1' },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const closed = new Promise(resolve => child.once('close', resolve));
      stop = async () => {
        child.kill();
        await closed;
      };
      const port = await new Promise((resolve, reject) => {
        let stdout = '';
        let stderr = '';
        const timer = setTimeout(() => finish(new Error(`Server startup timed out: ${stderr}`)), 10_000);
        const onClose = () => finish(new Error(`Server exited before startup: ${stderr}`));
        function finish(error, value) {
          clearTimeout(timer);
          child.off('close', onClose);
          child.off('error', finish);
          if (error) reject(error);
          else resolve(value);
        }
        child.once('close', onClose);
        child.once('error', finish);
        child.stderr.on('data', chunk => { stderr += chunk; });
        child.stdout.on('data', function onOutput(chunk) {
          stdout += chunk;
          const match = /http:\/\/localhost:(\d+)\r?\n/.exec(stdout);
          if (match) {
            child.stdout.off('data', onOutput);
            child.stdout.resume();
            finish(null, match[1]);
          }
        });
      });
      const code = (await readFile(path.join(data, 'connection-code'), 'utf8')).trim();
      const request = (route, options = {}) => fetch(`http://127.0.0.1:${port}${route}`, {
        signal: AbortSignal.timeout(8000), ...options,
      });
      const connect = (supplied, extraHeaders = {}) => request('/api/connect', {
        method: 'POST', headers: { ...headers, ...extraHeaders }, body: JSON.stringify({ code: supplied }),
      });
      const login = await connect(code);
      assert.equal(login.status, 200);
      const cookie = login.headers.get('set-cookie');
      assert.match(cookie, /HttpOnly; SameSite=Strict/);
      await login.json();
      return { request, connect, code, session: { ...headers, Cookie: cookie.split(';')[0] } };
    },
  };
}

test('pairs devices, streams attachments, and persists changes through restart', async t => {
  const store = await fixture(t);
  let { request, connect, code, session } = await store.start();
  const page = await request('/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<html lang="en">[\s\S]*<title>Lan Relay<\/title>/);
  assert.equal((await request('/api/conversations')).status, 401);
  const rejectedLogin = await connect('wrong-code');
  assert.equal(rejectedLogin.status, 401);
  assert.equal(await rejectedLogin.json(), 'Incorrect connection code.');
  assert.equal((await request(messages, { method: 'POST' })).status, 403);
  const proxyLogin = await connect(code, { 'X-Forwarded-Proto': 'https' });
  assert.match(proxyLogin.headers.get('set-cookie'), /; Secure$/);
  await proxyLogin.json();

  const bytes = Buffer.from('transfer bytes\0\xff', 'latin1');
  const create = { ...session, 'X-New-Conversation': '1' };
  const drafts = await Promise.all([
    request(messages, { method: 'POST', headers: create, body: JSON.stringify({ text: '你好，互传站' }) }),
    request(upload, { method: 'POST', headers: create, body: bytes }),
  ]);
  assert.deepEqual(drafts.map(response => response.status), [201, 201]);
  const [text, file] = await Promise.all(drafts.map(response => response.json()));
  assert.equal(file.size, bytes.length);

  const listing = `/api/conversations?active=${room}`;
  ({ request, session } = await store.start());
  const snapshot = await request(listing, { headers: session });
  const etag = snapshot.headers.get('etag');
  const state = await snapshot.json();
  assert.equal(state.conversations.length, 1);
  assert.deepEqual(new Set(state.messages.map(record => record.id)), new Set([text.id, file.id]));
  assert.equal((await request(listing, { headers: { ...session, 'If-None-Match': etag } })).status, 304);

  const download = await request(`/files/${file.id}`, { headers: session });
  assert.equal(download.status, 200);
  assert.match(download.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes);

  const rename = await request(`/api/conversations/${room}`, {
    method: 'PATCH', headers: session, body: JSON.stringify({ title: '文件交换' }),
  });
  assert.equal(rename.status, 200);
  assert.equal((await rename.json()).title, '文件交换');
  assert.equal((await request(`${messages}/${file.id}`, { method: 'DELETE', headers: session })).status, 204);
  assert.equal((await request(`/files/${file.id}`, { headers: session })).status, 404);

  ({ request, session } = await store.start());
  const saved = await (await request(listing, { headers: session })).json();
  assert.equal(saved.conversations[0].title, '文件交换');
  assert.equal(saved.messages[0].text, '你好，互传站');
  assert.equal((await request(`/api/conversations/${room}`, { method: 'DELETE', headers: session })).status, 204);
  assert.deepEqual(await (await request(listing, { headers: session })).json(), { conversations: [], messages: [] });
  assert.equal((await readdir(path.join(store.data, 'deleted'))).length, 2);
});

test('accepts JSON escaping within the text limit and rejects oversized text', async t => {
  const { request, session } = await (await fixture(t)).start();
  const send = text => request(messages, {
    method: 'POST', headers: { ...session, 'X-New-Conversation': '1' }, body: JSON.stringify({ text }),
  });
  const text = '\u0000'.repeat(128 * 1024);
  const accepted = await send(text);
  assert.equal(accepted.status, 201);
  assert.equal((await accepted.json()).text, text);
  assert.equal((await send('a' + text)).status, 413);
});

test('migrates legacy attachments and purges expired deleted data', async t => {
  const store = await fixture(t, { legacy: true });
  const expired = `${Date.now() - 31 * 24 * 60 * 60 * 1000}-26ebd79d-157a-45e9-bc41-2a0802e8e282`;
  await mkdir(path.join(store.data, 'deleted', expired), { recursive: true });
  const { request, session } = await store.start();
  const response = await request('/api/conversations?active=history', { headers: session });
  const state = await response.json();
  assert.equal(state.conversations[0].title, 'History');
  assert.equal(state.messages[0].device, 'Device');
  const file = await request(`/files/${state.messages[0].id}`, { headers: session });
  assert.equal(await file.text(), 'legacy');
  assert.deepEqual(await readdir(path.join(store.data, 'deleted')), []);
});
