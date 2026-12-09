'use strict';

const element = id => document.getElementById(id);
const status = element('status');
const pairing = element('pairing');
const workspace = element('workspace');
const chat = element('chat');
const tabs = element('conversations');
const newConversation = element('new-conversation');
const deleteConversation = element('delete-conversation');
const deleteDialog = element('delete-dialog');
const renameConversation = element('rename-conversation');
const renameDialog = element('rename-dialog');
const feed = element('feed');
const list = element('messages');
const form = element('send-form');
const draft = element('draft');
const send = element('send');
const attach = element('attach');
const fileInput = element('files');
const attachments = element('attachments');
const progress = element('progress');
const maxFile = 10 * 1024 ** 3;
const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent;
const device = /Mac/i.test(platform) ? 'mac' : /Win/i.test(platform) ? 'windows' : 'other';
function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, '0')).join('');
}

let sender = randomId();
try {
  sender = localStorage.getItem('lan-relay-device') || sender;
  localStorage.setItem('lan-relay-device', sender);
} catch {}
const headers = { 'X-Lan-Relay': '1', 'X-Device': sender, 'X-Device-Type': device };
const rendered = new Map();
const drafts = new Map();
const seen = new Map();
const localRooms = new Map();
const deviceLabel = device === 'mac' ? 'Mac' : device === 'windows' ? 'Windows' : 'Device';
let conversations = [];
let active = '';
let deleteTarget;
let renameTarget;
let revision = 0;
let selected = [];
let sending = false;
let refreshing = false;
let refreshAgain = false;
let etag = '';

element('device-label').textContent = device === 'mac' ? 'This device · Mac' :
  device === 'windows' ? 'This device · Windows' : 'This device';

function setStatus(label, state) {
  status.textContent = label;
  status.dataset.state = state;
}

function errorMessage(message = '') {
  const error = element('send-error');
  error.textContent = message;
  error.hidden = !message;
}

function responseError(payload, fallback) {
  return (typeof payload === 'string' ? payload : payload?.error) || fallback;
}

async function request(url, values, method = 'POST', extraHeaders = {}) {
  const response = await fetch(url, {
    method,
    headers: { ...headers, ...extraHeaders, 'Content-Type': 'application/json' },
    body: values === undefined ? undefined : JSON.stringify(values),
    signal: AbortSignal.timeout(8000),
  });
  if (response.status === 204) return;
  const payload = await response.json();
  if (!response.ok) throw new Error(responseError(payload, 'Request failed. Try again.'));
  return payload;
}

function formatSize(size) {
  if (size < 1024) return size + ' B';
  const units = ['KB', 'MB', 'GB'];
  let unit = 0;
  let value = size / 1024;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value) + ' ' + units[unit];
}

function add(parent, tag, className, value) {
  const child = document.createElement(tag);
  child.className = className;
  if (value !== undefined) child.textContent = value;
  parent.append(child);
  return child;
}

async function copy(text, button, content) {
  let copied = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {}
  }
  if (!copied) {
    const input = add(document.body, 'textarea', 'clipboard');
    input.value = text;
    input.readOnly = true;
    input.focus({ preventScroll: true });
    input.select();
    try { copied = document.execCommand('copy'); } catch {}
    input.remove();
    button.focus({ preventScroll: true });
  }
  if (!copied) {
    const range = document.createRange();
    range.selectNodeContents(content);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  button.textContent = copied ? 'Copied' : 'Text selected. Use your copy shortcut.';
  window.setTimeout(() => { button.textContent = 'Copy'; }, 2200);
}

function showMessage(message) {
  if (rendered.has(message.id)) return;
  const own = message.sender === sender;
  const row = add(list, 'li', own ? 'message mine' : 'message');
  rendered.set(message.id, row);
  const meta = add(row, 'div', 'meta');
  add(meta, 'span', '', own ? 'You' : message.device);
  const time = add(meta, 'time', '', new Date(message.at).toLocaleString('en-US', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  }));
  time.dateTime = message.at;
  const bubble = add(row, 'div', 'bubble');
  if (message.kind === 'text') {
    const content = add(bubble, 'p', 'text-content', message.text);
    const actions = add(bubble, 'div', 'bubble-actions');
    const button = add(actions, 'button', 'message-action', 'Copy');
    button.addEventListener('click', () => copy(message.text, button, content));
    addDeleteButton(actions, message.id);
  } else {
    add(bubble, 'span', 'file-name', message.name);
    add(bubble, 'span', 'file-size', formatSize(message.size));
    const actions = add(bubble, 'div', 'bubble-actions');
    const download = add(actions, 'a', 'message-action', 'Download');
    download.href = '/files/' + encodeURIComponent(message.id);
    download.download = message.name;
    download.setAttribute('aria-label', 'Download ' + message.name);
    addDeleteButton(actions, message.id);
  }
}

function addDeleteButton(actions, messageId) {
  const button = add(actions, 'button', 'danger-link', 'Delete');
  button.setAttribute('aria-label', 'Delete message');
  button.addEventListener('click', () => confirmDelete(messageId));
}

function confirmDelete(messageId) {
  if (!active) return;
  deleteTarget = { room: active, messageId };
  element('delete-title').textContent = messageId ? 'Delete this message?' : 'Delete this conversation?';
  element('delete-description').textContent = localRooms.has(active) ?
    'This conversation has no messages. Deleting it will discard the draft.' :
    'The messages disappear on both devices immediately. The host removes the text and attachments from disk after 30 days.';
  deleteDialog.returnValue = '';
  deleteDialog.showModal();
}

function visibleConversations() {
  return [...Array.from(localRooms.values()).reverse(), ...conversations];
}

function renderConversations() {
  const focused = document.activeElement?.dataset.conversation;
  const fragment = document.createDocumentFragment();
  const visible = visibleConversations();
  for (const room of visible) {
    const time = new Date(room.createdAt).toLocaleString('en-US', {
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    });
    const button = add(fragment, 'button', 'conversation-tab');
    button.dataset.conversation = room.id;
    button.title = room.title;
    button.setAttribute('aria-current', room.id === active ? 'true' : 'false');
    button.disabled = sending;
    add(button, 'span', 'tab-title', room.title);
    if (room.lastId && room.id !== active && room.lastSender !== sender &&
        seen.get(room.id) !== room.lastId) {
      add(button, 'span', 'unread').setAttribute('aria-label', 'New message');
    }
    add(button, 'span', 'tab-meta', [room.device, time].filter(Boolean).join(' · '));
    button.addEventListener('click', () => {
      if (room.id === active) return;
      selectConversation(room.id);
      refresh();
    });
    if (room.id === focused) button.dataset.restoreFocus = 'true';
  }
  tabs.replaceChildren(fragment);
  tabs.querySelector('[data-restore-focus]')?.focus({ preventScroll: true });
  const room = visible.find(item => item.id === active);
  element('conversation-title').textContent = room?.title || 'Transfers';
  deleteConversation.hidden = !room;
  deleteConversation.disabled = sending;
  renameConversation.hidden = !room;
  renameConversation.disabled = sending;
  form.hidden = !room;
  newConversation.disabled = sending;
}

function selectConversation(id) {
  if (id === active) return;
  if (active && (draft.value || selected.length)) {
    drafts.set(active, { text: draft.value, files: selected });
  } else {
    drafts.delete(active);
  }
  active = id;
  const saved = drafts.get(id);
  draft.value = saved?.text || '';
  selected = saved?.files || [];
  etag = '';
  rendered.clear();
  list.replaceChildren();
  element('empty').hidden = false;
  element('empty-title').textContent = id ? 'Loading messages' : 'No conversation open';
  element('empty-detail').textContent = id ? '' : 'Choose a conversation from the sidebar or start a new one.';
  if (localRooms.has(id)) renderMessages([]);
  errorMessage();
  syncComposer();
  renderConversations();
}

function renderMessages(records) {
  const atBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 85;
  const ids = new Set(records.map(record => record.id));
  for (const [id, node] of rendered) {
    if (ids.has(id)) continue;
    node.remove();
    rendered.delete(id);
  }
  records.forEach(showMessage);
  element('empty').hidden = records.length > 0;
  element('empty-title').textContent = 'No messages yet';
  element('empty-detail').textContent = 'Send a message or drop a file here.';
  if (atBottom) feed.scrollTop = feed.scrollHeight;
}

async function snapshot(id, tag = '') {
  return fetch('/api/conversations?active=' + encodeURIComponent(id), {
    headers: tag ? { 'If-None-Match': tag } : {},
    signal: AbortSignal.timeout(8000),
  });
}

async function refresh(queue = true) {
  if (refreshing) {
    refreshAgain ||= queue;
    return;
  }
  refreshing = true;
  try {
    const requested = active;
    const pendingRevision = revision;
    const response = await snapshot(requested, etag);
    if (response.status === 401) {
      const focusCode = pairing.hidden;
      workspace.hidden = true;
      pairing.hidden = false;
      etag = '';
      rendered.clear();
      list.replaceChildren();
      setStatus('Waiting to connect', 'idle');
      if (focusCode) element('code').focus();
      return;
    }
    if (response.status !== 304) {
      if (!response.ok) throw new Error('Could not load conversations.');
      const state = await response.json();
      if (pendingRevision !== revision) {
        refreshAgain = true;
        return;
      }
      conversations = state.conversations;
      for (const room of conversations) localRooms.delete(room.id);
      const room = visibleConversations().find(item => item.id === active);
      if (active && !room && !sending) {
        const removed = active;
        selectConversation(visibleConversations()[0]?.id || '');
        drafts.delete(removed);
        refreshAgain = !!active;
      } else if (room && requested === active) {
        seen.set(active, room.lastId);
        renderMessages(state.messages);
      }
      if (requested === active) etag = response.headers.get('etag') || '';
      renderConversations();
      pairing.hidden = true;
      workspace.hidden = false;
    }
    setStatus('Connected', 'online');
  } catch {
    setStatus('Reconnecting…', 'offline');
  } finally {
    refreshing = false;
    if (refreshAgain) {
      refreshAgain = false;
      refresh(false);
    }
  }
}

function startDraft() {
  const id = randomId();
  localRooms.set(id, { id, title: 'New conversation', device: deviceLabel, createdAt: new Date().toISOString() });
  selectConversation(id);
}

newConversation.addEventListener('click', () => {
  if (!localRooms.has(active) || draft.value || selected.length || localRooms.get(active).name) startDraft();
  draft.focus();
});
deleteConversation.addEventListener('click', () => confirmDelete());

renameConversation.addEventListener('click', () => {
  const room = visibleConversations().find(item => item.id === active);
  if (!room) return;
  renameTarget = room.id;
  element('rename-input').value = room.name || '';
  element('rename-error').textContent = '';
  renameDialog.showModal();
  element('rename-input').select();
});

element('rename-cancel').addEventListener('click', () => renameDialog.close());
element('rename-form').addEventListener('submit', async event => {
  event.preventDefault();
  const title = element('rename-input').value.trim().replace(/\s+/g, ' ');
  const error = element('rename-error');
  if (!title || Array.from(title).length > 60) {
    error.textContent = 'The name must be 1 to 60 characters long.';
    return;
  }
  const id = renameTarget;
  const button = event.submitter || element('rename-save');
  button.disabled = true;
  try {
    const local = localRooms.get(id);
    if (local) {
      local.title = title;
      local.name = title;
    } else {
      const room = await request('/api/conversations/' + id, { title }, 'PATCH');
      revision++;
      conversations = conversations.map(item => item.id === id ? room : item);
      etag = '';
      refresh();
    }
    renderConversations();
    renameDialog.close();
  } catch (problem) {
    error.textContent = problem.message;
  } finally {
    button.disabled = false;
  }
});

deleteDialog.addEventListener('close', async () => {
  const target = deleteTarget;
  deleteTarget = undefined;
  if (deleteDialog.returnValue !== 'delete' || !target) return;
  if (localRooms.delete(target.room)) {
    selectConversation(visibleConversations()[0]?.id || '');
    drafts.delete(target.room);
    await refresh();
    return;
  }
  const error = element('conversation-error');
  error.hidden = true;
  const url = '/api/conversations/' + target.room +
    (target.messageId ? '/messages/' + target.messageId : '');
  try {
    await request(url, undefined, 'DELETE');
    await refresh();
  } catch (problem) {
    error.textContent = problem.message;
    error.hidden = false;
  }
});

element('connect-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter;
  const input = element('code');
  const error = element('connect-error');
  button.disabled = true;
  error.textContent = '';
  try {
    await request('/api/connect', { code: input.value });
    input.value = '';
    await refresh();
    if (!workspace.hidden && active) draft.focus();
  } catch (problem) {
    error.textContent = problem.message;
  } finally {
    button.disabled = false;
  }
});

function syncComposer() {
  send.disabled = sending || !active || (!draft.value.trim() && !selected.length);
  draft.readOnly = sending;
  attach.disabled = sending || !active;
  attachments.replaceChildren();
  attachments.hidden = !selected.length;
  selected.forEach((file, index) => {
    const item = add(attachments, 'li', '');
    add(item, 'span', '', file.name);
    const remove = add(item, 'button', '', '×');
    remove.type = 'button';
    remove.disabled = sending;
    remove.setAttribute('aria-label', 'Remove ' + file.name);
    remove.addEventListener('click', () => {
      selected.splice(index, 1);
      syncComposer();
    });
  });
}

function selectFiles(files) {
  if (sending || !active) return;
  const accepted = Array.from(files).filter(file => file.size <= maxFile);
  errorMessage(accepted.length < files.length ? 'Files over 10 GB were skipped.' : '');
  selected.push(...accepted);
  syncComposer();
  if (accepted.length) draft.focus({ preventScroll: true });
}

attach.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  selectFiles(fileInput.files);
  fileInput.value = '';
});
draft.addEventListener('input', syncComposer);
draft.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  if (!send.disabled && !event.repeat) form.requestSubmit(send);
});
document.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  const allowed = !workspace.hidden && !!active && !sending && chat.contains(event.target);
  event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
  chat.classList.toggle('dragging', allowed);
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget) chat.classList.remove('dragging');
});
document.addEventListener('drop', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  chat.classList.remove('dragging');
  if (!workspace.hidden && chat.contains(event.target) && event.dataTransfer.files.length) {
    selectFiles(event.dataTransfer.files);
  }
});

function draftHeaders(room) {
  const local = localRooms.get(room);
  return local ? {
    'X-New-Conversation': '1',
    'X-Conversation-Title': encodeURIComponent(local.name || ''),
  } : {};
}

function markSent(room, record) {
  const local = localRooms.get(room);
  if (!local) return;
  revision++;
  localRooms.delete(room);
  conversations = [{ ...local, lastId: record.id, lastSender: sender }, ...conversations];
}

function upload(room, file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/conversations/' + room + '/files?name=' + encodeURIComponent(file.name));
    xhr.responseType = 'json';
    Object.entries({ ...headers, ...draftHeaders(room) }).forEach(([key, value]) => xhr.setRequestHeader(key, value));
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) progress.value = event.loaded / event.total;
    };
    xhr.onload = () => {
      if (xhr.status === 201) resolve(xhr.response);
      else reject(new Error(responseError(xhr.response, 'Upload failed. Try again.')));
    };
    xhr.onerror = () => reject(new Error('The connection was lost during upload.'));
    progress.value = 0;
    progress.hidden = false;
    xhr.send(file);
  });
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled) return;
  const room = active;
  sending = true;
  errorMessage();
  send.textContent = 'Sending…';
  syncComposer();
  renderConversations();
  try {
    if (draft.value.trim()) {
      const record = await request('/api/conversations/' + room + '/messages',
        { text: draft.value }, 'POST', draftHeaders(room));
      markSent(room, record);
      draft.value = '';
    }
    while (selected.length) {
      markSent(room, await upload(room, selected[0]));
      selected.shift();
      syncComposer();
    }
  } catch (error) {
    errorMessage(error.message);
  } finally {
    sending = false;
    progress.hidden = true;
    send.textContent = 'Send';
    syncComposer();
    renderConversations();
    etag = '';
    await refresh();
    feed.scrollTop = feed.scrollHeight;
    if (!workspace.hidden && active) draft.focus({ preventScroll: true });
  }
});

startDraft();
refresh();
window.setInterval(() => refresh(false), 1200);
window.addEventListener('focus', () => refresh());
