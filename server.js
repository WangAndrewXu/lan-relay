'use strict';

const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const { execFile } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { openConversations, MAX_FILE } = require('./conversations');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.LAN_RELAY_HOST || '0.0.0.0';
const tailscale = process.env.LAN_RELAY_TAILSCALE === '1';
const MAX_TEXT_BYTES = 128 * 1024;
const DATA = process.env.LAN_RELAY_DATA || (
  process.platform === 'win32'
    ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'LanRelay')
    : path.join(os.homedir(), '.lan-relay')
);
const assets = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
]);
let code;
let session;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function body(req, limit = 8 * 1024) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) fail(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  fail(400, 'Invalid request body.');
}

function sameSecret(actual, expected) {
  if (typeof actual !== 'string' || actual.length !== expected.length) return false;
  const value = Buffer.from(actual);
  const target = Buffer.from(expected);
  return value.length === target.length && crypto.timingSafeEqual(value, target);
}

function cleanName(value) {
  if (typeof value !== 'string') return 'File';
  return Array.from(value.replace(/[\x00-\x1f\x7f/\\]/g, '_').trim()).slice(0, 180).join('') || 'File';
}

function conversationTitle(value) {
  if (typeof value !== 'string') fail(400, 'Enter a conversation name.');
  const title = value.trim().replace(/\s+/g, ' ');
  if (!title || Array.from(title).length > 60) fail(400, 'The name must be 1 to 60 characters long.');
  return title;
}

async function handle(req, res, conversations) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    fail(400, 'Invalid request URL.');
  }
  const route = url.pathname;

  if (req.method === 'GET' && assets.has(route)) {
    const [file, type] = assets.get(route);
    const content = await fsp.readFile(path.join(__dirname, 'public', file));
    res.writeHead(200, { 'Content-Type': type });
    res.end(content);
    return;
  }
  if (['POST', 'PATCH', 'DELETE'].includes(req.method) && req.headers['x-lan-relay'] !== '1') {
    fail(403, 'Request source is invalid.');
  }
  if (req.method === 'POST' && route === '/api/connect') {
    const { code: supplied } = await body(req);
    if (!sameSecret(typeof supplied === 'string' && supplied.trim().toUpperCase(), code)) {
      fail(401, 'Incorrect connection code.');
    }
    const https = tailscale && HOST === '127.0.0.1' && req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', `relay=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${https ? '; Secure' : ''}`);
    return json(res, 200, { connected: true });
  }
  if (!req.headers.cookie?.split(';').some(item => sameSecret(item.trim(), `relay=${session}`))) {
    fail(401, 'Enter the connection code.');
  }
  if (req.method === 'GET' && route === '/api/conversations') {
    const active = url.searchParams.get('active');
    const etag = conversations.etag(active);
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304);
      return res.end();
    }
    return json(res, 200, conversations.snapshot(active));
  }

  const sender = req.headers['x-device'] || '';
  const device = req.headers['x-device-type'] === 'mac' ? 'Mac' :
    req.headers['x-device-type'] === 'windows' ? 'Windows' : 'Device';
  const room = /^\/api\/conversations\/([0-9a-f]{32}|history)(?:\/(messages|files)(?:\/([0-9a-f-]{36}))?)?$/.exec(route);
  if (room && !room[2] && req.method === 'PATCH') {
    const { title } = await body(req);
    return json(res, 200, await conversations.renameRoom(room[1], conversationTitle(title)));
  }
  if (room && req.method === 'DELETE' && (!room[2] || (room[2] === 'messages' && room[3]))) {
    await conversations.deleteRoom(room[1], room[3]);
    res.writeHead(204);
    return res.end();
  }
  if (room?.[2] && !room[3] && req.method === 'POST') {
    if (!/^[a-z0-9-]{1,80}$/i.test(sender)) fail(400, 'Invalid device ID.');
    let newRoom;
    if (req.headers['x-new-conversation'] === '1') {
      let title;
      try {
        title = decodeURIComponent(req.headers['x-conversation-title'] || '');
      } catch {
        fail(400, 'Invalid conversation name.');
      }
      newRoom = { title: title ? conversationTitle(title) : '' };
    }
    if (room[2] === 'messages') {
      // JSON can encode an ASCII byte as a six-character Unicode escape.
      const { text } = await body(req, 6 * MAX_TEXT_BYTES + 1024);
      if (typeof text !== 'string' || !text.trim()) fail(400, 'Enter a message.');
      if (Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES) fail(413, 'Messages can be up to 128 KB.');
      return json(res, 201, await conversations.save(room[1], { kind: 'text', text, sender, device }, undefined, newRoom));
    }
    const length = req.headers['content-length'];
    const size = length === undefined ? undefined : Number(length);
    if (size > MAX_FILE) fail(413, 'Files can be up to 10 GB.');
    const name = cleanName(url.searchParams.get('name'));
    return json(res, 201, await conversations.save(room[1], { kind: 'file', name, size, sender, device }, req, newRoom));
  }
  if (req.method === 'GET' && route.startsWith('/files/')) {
    const { record, pathname } = conversations.file(route.slice('/files/'.length));
    const name = encodeURIComponent(record.name.toWellFormed()).replace(/['()*]/g,
      char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
    const file = await fsp.open(pathname).catch(error => {
      if (error.code === 'ENOENT') fail(404, 'File not found.');
      throw error;
    });
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': record.size,
      'Content-Disposition': `attachment; filename="download"; filename*=UTF-8''${name}`,
    });
    return pipeline(file.createReadStream(), res);
  }
  fail(404, 'Page not found.');
}

async function main() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Use Node.js 22 or later.');
  if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) throw new Error('PORT must be between 0 and 65535.');
  await fsp.mkdir(DATA, { recursive: true, mode: 0o700 });
  const codePath = path.join(DATA, 'connection-code');
  try {
    await fsp.writeFile(codePath, crypto.randomBytes(9).toString('hex').toUpperCase(), {
      mode: 0o600, flag: 'wx',
    });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  code = (await fsp.readFile(codePath, 'utf8')).trim();
  if (!/^[A-F0-9]{18}$/.test(code)) throw new Error('Invalid connection code file.');
  session = crypto.createHmac('sha256', code).update('lan-relay-session').digest('hex');
  let conversations;

  const server = http.createServer(async (req, res) => {
    try {
      if (!conversations) fail(503, 'Lan Relay is loading conversations. Try again shortly.');
      await handle(req, res, conversations);
    } catch (error) {
      if (req.destroyed && !req.complete) return;
      if (res.destroyed || res.headersSent) {
        res.destroy();
        return;
      }
      if (!error.status) console.error(error);
      if (!req.complete) res.setHeader('Connection', 'close');
      json(res, error.status || 500, error.status ? error.message : 'The server could not complete the request. Check the host terminal.');
    }
  });
  server.requestTimeout = 24 * 60 * 60 * 1000;
  server.setTimeout(5 * 60 * 1000);
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Check whether Lan Relay is running.` : error);
    process.exitCode = 1;
  });
  server.listen(PORT, HOST, async () => {
    try {
      conversations = await openConversations(DATA);
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
      server.close();
      return;
    }
    const port = server.address().port;
    console.log(`\n  Lan Relay is running\n  On this host:  http://localhost:${port}`);
    if (server.address().address === '0.0.0.0') {
      for (const address of Object.values(os.networkInterfaces()).flat()) {
        if (address.family === 'IPv4' && !address.internal) {
          console.log(`  On another device:  http://${address.address}:${port}`);
        }
      }
    }
    console.log(`\n  Connection code: ${code}\n  Data directory: ${DATA}\n  Keep this terminal open. Press Ctrl+C to stop.\n`);
    if (tailscale && process.platform === 'win32') {
      const installed = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
      const cli = fs.existsSync(installed) ? installed : 'tailscale.exe';
      execFile(cli, ['status', '--json'], { timeout: 5000, windowsHide: true }, (error, output) => {
        let host;
        if (!error) {
          try {
            const node = JSON.parse(output);
            if (node.BackendState === 'Running') host = node.Self?.DNSName?.replace(/\.$/, '');
          } catch {}
        }
        if (/^[a-z0-9.-]+\.ts\.net$/i.test(host || '')) {
          console.log(`  Once Serve is enabled, open on the other device:  https://${host}/`);
        } else {
          console.log('  Tailscale Serve provides the remote address. Check that Tailscale is signed in on Windows.');
        }
        console.log(`  For first-time setup, run in an elevated PowerShell: tailscale serve --bg http://127.0.0.1:${port}\n`);
      });
    }
  });
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
