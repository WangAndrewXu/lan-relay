'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { createWriteStream } = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');

const DAY = 24 * 60 * 60 * 1000;
const RETENTION = 30 * DAY;
const MAX_FILE = 10 * 1024 ** 3;
const ROOM_ID = /^(?:[0-9a-f]{32}|history)$/;
const MESSAGE_ID = /^[0-9a-f-]{36}$/;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function displayDevice(device) {
  return device === '设备' ? 'Device' : device;
}

async function moveLegacyHistory(source, destination) {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(source, destination);
      return;
    } catch (error) {
      // A Windows file scanner can briefly hold the directory open after metadata is written.
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY'].includes(error.code) || attempt === 4) throw error;
      await delay(50 * (attempt + 1));
    }
  }
}

async function openConversations(data) {
  const root = path.join(data, 'conversations');
  const stagingRoot = path.join(data, 'staging');
  const trash = path.join(data, 'deleted');
  const rooms = new Map();
  const files = new Map();
  const creating = new Map();
  const deleted = new Set();
  const version = crypto.randomBytes(8).toString('hex');
  let revision = 0;

  await Promise.all([root, stagingRoot, trash].map(dir => fs.mkdir(dir, { recursive: true })));

  // Move the legacy directory as a unit so attachment paths and IDs survive an upgrade.
  const legacy = path.join(data, 'messages');
  const oldEntries = await fs.readdir(legacy, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const oldMessages = oldEntries.filter(entry => entry.isDirectory() && MESSAGE_ID.test(entry.name));
  if (oldMessages.length) {
    const dates = await Promise.all(oldMessages.map(async entry =>
      JSON.parse(await fs.readFile(path.join(legacy, entry.name, 'message.json'), 'utf8')).at));
    await fs.writeFile(path.join(legacy, 'conversation.json'), JSON.stringify({
      id: 'history', createdAt: dates.sort()[0], device: '',
    }));
    await moveLegacyHistory(legacy, path.join(root, 'history'));
  }

  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !ROOM_ID.test(entry.name)) continue;
    const dir = path.join(root, entry.name);
    const metadata = JSON.parse(await fs.readFile(path.join(dir, 'conversation.json'), 'utf8'));
    const room = { ...metadata, device: displayDevice(metadata.device), dir, messages: new Map(), pending: Promise.resolve() };
    const records = [];
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      if (!item.isDirectory() || !MESSAGE_ID.test(item.name)) continue;
      const record = JSON.parse(await fs.readFile(path.join(dir, item.name, 'message.json'), 'utf8'));
      records.push({ ...record, device: displayDevice(record.device) });
    }
    records.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
    for (const record of records) {
      room.messages.set(record.id, record);
      if (record.kind === 'file') files.set(record.id, room);
    }
    if (room.id !== 'history' && room.title === undefined && !room.messages.size) {
      await moveToTrash(dir);
      continue;
    }
    rooms.set(room.id, room);
  }

  async function purge() {
    const now = Date.now();
    let next = DAY;
    try {
      for (const entry of await fs.readdir(trash, { withFileTypes: true })) {
        const match = /^(\d{13})-[0-9a-f-]{36}$/.exec(entry.name);
        if (!entry.isDirectory() || !match) continue;
        const remaining = Number(match[1]) + RETENTION - now;
        if (remaining > 0) {
          next = Math.min(next, remaining);
          continue;
        }
        try {
          await fs.rm(path.join(trash, entry.name), { recursive: true, force: true });
        } catch (error) {
          console.error('Could not purge expired deletions.', error);
          next = Math.min(next, 60 * 1000);
        }
      }
    } catch (error) {
      console.error('Could not check deleted records.', error);
      next = 60 * 1000;
    }
    setTimeout(purge, next).unref();
  }
  await purge();

  function requireRoom(id) {
    const room = rooms.get(id);
    if (!room) fail(404, 'Conversation not found.');
    return room;
  }

  function mutate(room, operation) {
    const result = room.pending.then(() => {
      if (rooms.get(room.id) !== room) fail(404, 'Conversation not found.');
      return operation();
    });
    room.pending = result.catch(() => {});
    return result;
  }

  async function moveToTrash(dir) {
    const destination = path.join(trash, Date.now() + '-' + crypto.randomUUID());
    await fs.rename(dir, destination);
  }

  function summary(room) {
    const messages = Array.from(room.messages.values());
    const first = messages[0];
    const last = messages.at(-1);
    return {
      id: room.id,
      device: room.device,
      createdAt: room.createdAt,
      name: room.title,
      title: room.title || (room.id === 'history' ? 'History' :
        first?.kind === 'text' ? Array.from(first.text.trim().replace(/\s+/g, ' ')).slice(0, 26).join('') :
          first?.name || 'New conversation'),
      lastId: last?.id,
      lastSender: last?.sender,
      updatedAt: last?.at || room.createdAt,
    };
  }

  async function renameRoom(id, title) {
    const room = requireRoom(id);
    return mutate(room, async () => {
      const temporary = path.join(room.dir, '.conversation-' + crypto.randomUUID());
      const metadata = { id, device: room.device, createdAt: room.createdAt, title };
      try {
        await fs.writeFile(temporary, JSON.stringify(metadata), { flag: 'wx' });
        await fs.rename(temporary, path.join(room.dir, 'conversation.json'));
      } catch (error) {
        await fs.rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
      room.title = title;
      revision++;
      return summary(room);
    });
  }

  async function save(id, message, req, newRoom) {
    const existing = rooms.get(id);
    if (!existing && (!newRoom || id === 'history' || deleted.has(id))) requireRoom(id);
    const stage = await fs.mkdtemp(path.join(stagingRoot, 'message-'));
    const record = { ...message, id: crypto.randomUUID() };
    const entry = path.join(stage, record.id);
    try {
      await fs.mkdir(entry);
      if (record.kind === 'file') {
        let size = 0;
        async function* fileChunks() {
          for await (const chunk of req.iterator({ destroyOnReturn: false })) {
            size += chunk.length;
            if (size > MAX_FILE) fail(413, 'Files can be up to 10 GB.');
            yield chunk;
          }
        }
        await pipeline(fileChunks(), createWriteStream(path.join(entry, 'file'), { flags: 'wx' }));
        if (message.size !== undefined && size !== message.size) fail(400, 'The file upload was incomplete.');
        record.size = size;
      }
      const committing = creating.get(id);
      const room = existing || (committing ? await committing : rooms.get(id));
      if (room) {
        return await mutate(room, async () => {
          record.at = new Date().toISOString();
          await fs.writeFile(path.join(entry, 'message.json'), JSON.stringify(record));
          await fs.rename(entry, path.join(room.dir, record.id));
          room.messages.set(record.id, record);
          if (record.kind === 'file') files.set(record.id, room);
          revision++;
          return record;
        });
      }
      if (deleted.has(id)) fail(404, 'Conversation not found.');
      record.at = new Date().toISOString();
      const metadata = { id, device: record.device, createdAt: record.at, title: newRoom.title };
      const dir = path.join(root, id);
      const commit = (async () => {
        await fs.writeFile(path.join(entry, 'message.json'), JSON.stringify(record));
        await fs.writeFile(path.join(stage, 'conversation.json'), JSON.stringify(metadata));
        await fs.rename(stage, dir);
        const published = { ...metadata, dir, pending: Promise.resolve(), messages: new Map([[record.id, record]]) };
        rooms.set(id, published);
        if (record.kind === 'file') files.set(record.id, published);
        revision++;
        return published;
      })();
      creating.set(id, commit);
      try {
        await commit;
        return record;
      } finally {
        creating.delete(id);
      }
    } finally {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function deleteRoom(id, messageId) {
    const room = rooms.get(id);
    if (!room) return;
    // Share the commit queue with sends so a staged upload cannot reappear after deletion.
    await mutate(room, async () => {
      if (messageId) {
        if (!room.messages.has(messageId)) return;
        await moveToTrash(path.join(room.dir, messageId));
        room.messages.delete(messageId);
        files.delete(messageId);
      } else {
        await moveToTrash(room.dir);
        rooms.delete(id);
        deleted.add(id);
        for (const record of room.messages.values()) files.delete(record.id);
      }
      revision++;
    }).catch(error => {
      if (error.status !== 404) throw error;
    });
  }

  return {
    renameRoom,
    save,
    deleteRoom,
    etag: id => `"${version}-${revision}-${ROOM_ID.test(id || '') ? id : ''}"`,
    snapshot(id) {
      return {
        conversations: Array.from(rooms.values(), summary)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id)),
        messages: Array.from(rooms.get(id)?.messages.values() || []),
      };
    },
    file(id) {
      const room = files.get(id);
      if (!room) fail(404, 'File not found.');
      return { record: room.messages.get(id), pathname: path.join(room.dir, id, 'file') };
    },
  };
}

module.exports = { openConversations, MAX_FILE };
