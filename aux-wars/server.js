'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const PUBLIC = path.join(__dirname, 'public');

const MAX_MEMBERS = 6;
const ROUNDS = 3;
const CLIP_SECONDS = 15;
const RATE_MS = 12000;
const UPLOAD_MS = 90000;
const ROUND_BREAK_MS = 8000;
const SOUND_COOLDOWN_MS = 2000;
const CHAT_COOLDOWN_MS = 500;

const THEMES = ['rage', 'hyperpop', 'digicore', 'experimental'];
// Built-in sounds. Uploaded audio files get added here later as well.
const SOUND_KEYS = ['fart', 'quack', 'laugh', 'squeak'];

// ---------- chat filter ----------
// Words come from chat-blocklist.txt, one per line. Common curses are not on the list, so they're allowed.
// 3 blocked messages = 1 mute of 1 hour. 3 mutes = permanent chat ban.
const WARNINGS_PER_MUTE = 3;
const MUTES_PER_BAN = 3;
const MUTE_MS = 60 * 60 * 1000;
const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's' };

function normalizeChat(s) {
  return String(s)
    .toLowerCase()
    .replace(/[013457@$]/g, (c) => LEET[c])
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function loadBlocklist() {
  try {
    return fs
      .readFileSync(path.join(__dirname, 'chat-blocklist.txt'), 'utf8')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s && !s.startsWith('#'))
      .map(normalizeChat)
      .filter(Boolean);
  } catch {
    return [];
  }
}

const BLOCKLIST = loadBlocklist();
if (!BLOCKLIST.length) console.log('Note: chat-blocklist.txt is empty or missing, so no words are filtered.');

function containsBlocked(text) {
  const norm = normalizeChat(text);
  const tokens = norm.split(' ');
  const squashed = tokens.join('');
  for (const term of BLOCKLIST) {
    if (term.includes(' ')) {
      if (` ${norm} `.includes(` ${term} `)) return true;
    } else if (tokens.includes(term)) {
      return true;
    } else if (term.length >= 4 && squashed.includes(term)) {
      // Catches spaced-out spellings like "n i g" without matching ordinary words.
      return true;
    }
  }
  return false;
}

// Moderation is kept per IP address, so it survives leaving and rejoining. It resets when the server restarts.
const moderation = new Map();
function modRecord(ipKey) {
  if (!moderation.has(ipKey)) moderation.set(ipKey, { warnings: 0, mutes: 0, mutedUntil: 0, banned: false });
  return moderation.get(ipKey);
}

const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function makeCode() {
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  } while (rooms.has(code));
  return code;
}

function pickTheme(prev) {
  let t;
  do {
    t = THEMES[crypto.randomInt(THEMES.length)];
  } while (t === prev && THEMES.length > 1);
  return t;
}

function extractVideoId(url) {
  try {
    const u = new URL(String(url).trim());
    let id = null;
    if (u.hostname === 'youtu.be') {
      id = u.pathname.slice(1);
    } else if (/(^|\.)youtube\.com$/.test(u.hostname)) {
      if (u.pathname === '/watch') {
        id = u.searchParams.get('v');
      } else {
        const m = u.pathname.match(/^\/(shorts|embed|live)\/([^/?#]+)/);
        if (m) id = m[2];
      }
    } else {
      return null;
    }
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function send(ws, obj) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
}

// Adds a clip for a member. Returns an error message, or null on success.
function addClip(room, member, videoId, start) {
  if (!member.active) return 'You will join the next round.';
  if (room.phase === 'upload') {
    if (room.clips.some((c) => c.uploaderId === member.id && c.status !== 'failed')) {
      return 'You already uploaded a clip this round.';
    }
    room.clips.push({ id: crypto.randomUUID(), uploaderId: member.id, videoId, start, status: 'pending', ratings: new Map() });
    sendState(room);
    if (activeMembers(room).every((m) => room.clips.some((c) => c.uploaderId === m.id && c.status !== 'failed'))) {
      beginPlay(room);
    }
    return null;
  }
  if (room.phase === 'play' && member.needsReplacement) {
    room.clips.push({ id: crypto.randomUUID(), uploaderId: member.id, videoId, start, status: 'pending', ratings: new Map() });
    member.needsReplacement = false;
    sendState(room);
    return null;
  }
  return 'Clips can only be uploaded during the upload phase.';
}

function broadcast(room, obj) {
  for (const m of room.members.values()) send(m.ws, obj);
}

function activeMembers(room) {
  return [...room.members.values()].filter((m) => m.active);
}

function skipNeeded(room) {
  return Math.max(1, Math.ceil(activeMembers(room).length * 5 / 6));
}

function standings(room) {
  const rows = [];
  for (const m of room.members.values()) {
    const scores = room.ratingsByUploader.get(m.id) || [];
    const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
    rows.push({ id: m.id, name: m.name, avg: Math.round(avg * 100) / 100, count: scores.length });
  }
  rows.sort((a, b) => b.avg - a.avg || b.count - a.count);
  return rows;
}

function sendState(room) {
  const submitted = new Set(room.clips.filter((c) => c.status !== 'failed').map((c) => c.uploaderId));
  broadcast(room, {
    t: 'state',
    room: {
      code: room.code,
      phase: room.phase,
      round: room.round,
      rounds: ROUNDS,
      theme: room.theme,
      themes: THEMES,
      skipCount: room.skipVotes.size,
      skipNeeded: skipNeeded(room),
      host: room.host,
      members: [...room.members.values()].map((m) => ({
        id: m.id,
        name: m.name,
        active: m.active,
        submitted: submitted.has(m.id),
      })),
      standings: standings(room),
      clipCount: room.clips.length,
    },
  });
}

function clearTimer(room) {
  if (room.timer) clearTimeout(room.timer);
  room.timer = null;
}

function setPhaseTimer(room, ms, fn) {
  clearTimer(room);
  room.timer = setTimeout(() => {
    room.timer = null;
    fn();
  }, ms);
}

function startBattle(room) {
  room.round = 0;
  room.ratingsByUploader = new Map();
  for (const m of room.members.values()) m.active = true;
  nextRound(room);
}

function nextRound(room) {
  room.round += 1;
  if (room.round > ROUNDS) return endBattle(room);
  for (const m of room.members.values()) m.active = true;
  room.clips = [];
  room.current = null;
  room.playIndex = 0;
  room.skipVotes.clear();
  room.phase = 'upload';
  setPhaseTimer(room, UPLOAD_MS, () => beginPlay(room));
  sendState(room);
  broadcast(room, { t: 'notice', text: `Round ${room.round} of ${ROUNDS}. Upload your clip.` });
}

function beginPlay(room) {
  clearTimer(room);
  room.phase = 'play';
  room.playIndex = 0;
  // Shuffle the play order so nobody knows who plays when.
  for (let i = room.clips.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [room.clips[i], room.clips[j]] = [room.clips[j], room.clips[i]];
  }
  sendState(room);
  playNext(room);
}

function playNext(room) {
  if (room.phase !== 'play' && room.phase !== 'upload') return;
  if (room.playIndex >= room.clips.length) return endRound(room);

  const clip = room.clips[room.playIndex];
  const uploader = room.members.get(clip.uploaderId);
  if (!uploader || clip.status === 'failed') {
    room.playIndex += 1;
    return playNext(room);
  }

  room.phase = 'play';
  clip.status = 'playing';
  room.current = clip;
  broadcast(room, {
    t: 'play',
    clip: { id: clip.id, videoId: clip.videoId, start: clip.start, uploaderId: clip.uploaderId, uploaderName: uploader.name },
    seconds: CLIP_SECONDS,
    index: room.playIndex + 1,
    total: room.clips.length,
  });
  sendState(room);
  setPhaseTimer(room, CLIP_SECONDS * 1000, () => startRating(room, clip));
}

function startRating(room, clip) {
  room.phase = 'rate';
  clip.status = 'rating';
  clip.ratings = new Map();
  broadcast(room, { t: 'rate', clipId: clip.id, uploaderId: clip.uploaderId, ms: RATE_MS });
  sendState(room);
  setPhaseTimer(room, RATE_MS, () => finishClip(room, clip));
}

function finishClip(room, clip) {
  clearTimer(room);
  clip.status = 'done';
  if (!room.ratingsByUploader.has(clip.uploaderId)) room.ratingsByUploader.set(clip.uploaderId, []);
  room.ratingsByUploader.get(clip.uploaderId).push(...clip.ratings.values());
  const scores = [...clip.ratings.values()];
  const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  broadcast(room, { t: 'clip_result', clipId: clip.id, uploaderName: room.members.get(clip.uploaderId)?.name ?? 'someone', avg: Math.round(avg * 10) / 10, votes: scores.length });
  room.current = null;
  room.playIndex += 1;
  room.phase = 'play';
  setPhaseTimer(room, 1500, () => playNext(room));
}

function endRound(room) {
  clearTimer(room);
  room.phase = 'round_end';
  room.current = null;
  broadcast(room, { t: 'round_end', round: room.round, rounds: ROUNDS, standings: standings(room) });
  sendState(room);
  if (room.round < ROUNDS) {
    setPhaseTimer(room, ROUND_BREAK_MS, () => nextRound(room));
  } else {
    setPhaseTimer(room, ROUND_BREAK_MS, () => endBattle(room));
  }
}

function endBattle(room) {
  clearTimer(room);
  room.phase = 'final';
  room.current = null;
  const rows = standings(room);
  const winner = rows.length && rows[0].count > 0 ? rows[0] : null;
  broadcast(room, { t: 'final', winner, standings: rows });
  sendState(room);
}

function stopBattle(room, reason) {
  clearTimer(room);
  room.phase = 'lobby';
  room.round = 0;
  room.clips = [];
  room.current = null;
  room.skipVotes.clear();
  broadcast(room, { t: 'notice', text: reason });
  sendState(room);
}

function fail(ws, text) {
  send(ws, { t: 'error', text });
}

function removeMember(room, memberId) {
  room.members.delete(memberId);
  room.skipVotes.delete(memberId);
  if (room.members.size === 0) {
    clearTimer(room);
    rooms.delete(room.code);
    return;
  }
  if (room.host === memberId) room.host = room.members.keys().next().value;
  // Drop the leaver's clips that have not played yet.
  room.clips = room.clips.filter((c) => c.uploaderId !== memberId || c.status === 'done');
  const inBattle = room.phase !== 'lobby' && room.phase !== 'final';
  if (inBattle && activeMembers(room).length < 2) {
    stopBattle(room, 'Not enough people left. Back to the lobby.');
    return;
  }
  // Re-check whether the round can move on without the leaver.
  if (room.phase === 'upload' && room.clips.length && activeMembers(room).every((m) => room.clips.some((c) => c.uploaderId === m.id))) {
    beginPlay(room);
    return;
  }
  if (room.phase === 'rate' && room.current) {
    const eligible = activeMembers(room).filter((m) => m.id !== room.current.uploaderId);
    if (eligible.every((m) => room.current.ratings.has(m.id))) finishClip(room, room.current);
  }
  sendState(room);
}

const server = http.createServer((req, res) => {
  let p;
  try {
    p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    res.writeHead(400);
    return res.end('Bad request');
  }
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg' };
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws, req) => {
  const memberId = crypto.randomUUID();
  const forwarded = req.headers['x-forwarded-for'];
  const ipKey = (forwarded ? String(forwarded).split(',')[0].trim() : req.socket.remoteAddress) || 'unknown';
  let room = null;
  let lastChat = 0;
  let lastSound = 0;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.t === 'join') {
      if (room) return fail(ws, 'You are already in a room.');
      const name = String(msg.name || '').trim().slice(0, 16);
      if (!name) return fail(ws, 'Pick a display name.');
      let code = String(msg.code || '').trim().toUpperCase();
      if (code === 'QUICK') {
        // Quick play: the first lobby with a free seat, otherwise a new room.
        const open = [...rooms.values()].find((r) => r.phase === 'lobby' && r.members.size < MAX_MEMBERS);
        code = open ? open.code : '';
      }
      if (code) {
        room = rooms.get(code);
        if (!room) return fail(ws, 'No room with that code.');
      } else {
        room = { code: makeCode(), members: new Map(), host: null, phase: 'lobby', round: 0, theme: null, clips: [], current: null, playIndex: 0, skipVotes: new Set(), ratingsByUploader: new Map(), timer: null };
        rooms.set(room.code, room);
      }
      if (room.members.size >= MAX_MEMBERS) {
        room = null;
        return fail(ws, 'That room is full (6 people).');
      }
      const inBattle = room.phase !== 'lobby' && room.phase !== 'final';
      room.members.set(memberId, { id: memberId, name, ws, active: !inBattle });
      if (!room.host) room.host = memberId;
      send(ws, { t: 'joined', you: memberId, code: room.code });
      broadcast(room, { t: 'notice', text: `${name} joined.` });
      sendState(room);
      return;
    }

    if (!room || !room.members.has(memberId)) return fail(ws, 'Join a room first.');
    const me = room.members.get(memberId);

    switch (msg.t) {
      case 'chat': {
        const text = String(msg.text || '').trim().slice(0, 300);
        if (!text) return;
        const now = Date.now();
        if (now - lastChat < CHAT_COOLDOWN_MS) return;
        const rec = modRecord(ipKey);
        if (rec.banned) return fail(ws, 'You are banned from chat.');
        if (rec.mutedUntil > now) {
          return fail(ws, `You are muted from chat for ${Math.ceil((rec.mutedUntil - now) / 60000)} more minute(s).`);
        }
        if (containsBlocked(text)) {
          rec.warnings += 1;
          if (rec.warnings < WARNINGS_PER_MUTE) {
            return send(ws, { t: 'chat_warning', text: `Blocked word. Warning ${rec.warnings} of ${WARNINGS_PER_MUTE}.` });
          }
          rec.warnings = 0;
          rec.mutes += 1;
          if (rec.mutes >= MUTES_PER_BAN) {
            rec.banned = true;
            return send(ws, { t: 'chat_warning', text: 'You are now banned from chat.' });
          }
          rec.mutedUntil = now + MUTE_MS;
          return send(ws, { t: 'chat_warning', text: `Muted from chat for 1 hour (mute ${rec.mutes} of ${MUTES_PER_BAN}).` });
        }
        lastChat = now;
        broadcast(room, { t: 'chat', from: me.name, fromId: memberId, text, ts: now });
        return;
      }

      case 'sound': {
        const key = String(msg.key || '');
        if (!SOUND_KEYS.includes(key)) return;
        const now = Date.now();
        if (now - lastSound < SOUND_COOLDOWN_MS) {
          return send(ws, { t: 'sound_cooldown', ms: SOUND_COOLDOWN_MS - (now - lastSound) });
        }
        lastSound = now;
        broadcast(room, { t: 'sound', key, from: me.name });
        return;
      }

      case 'start': {
        if (memberId !== room.host) return fail(ws, 'Only the host can start the battle.');
        if (room.phase !== 'lobby' && room.phase !== 'final') return fail(ws, 'A battle is already running.');
        if (room.members.size < 2) return fail(ws, 'Need at least 2 people to start.');
        if (!room.theme) return fail(ws, 'Pick a theme first.');
        return startBattle(room);
      }

      case 'clip': {
        const videoId = extractVideoId(msg.url);
        if (!videoId) return fail(ws, 'That does not look like a YouTube link.');
        const start = Math.min(36000, Math.max(0, Math.floor(Number(msg.start) || 0)));
        const err = addClip(room, me, videoId, start);
        if (err) fail(ws, err);
        return;
      }

      case 'clip_failed': {
        // Sent by a client whose YouTube player could not embed the current clip.
        const clip = room.current;
        if (room.phase !== 'play' || !clip || clip.status !== 'playing' || clip.id !== msg.clipId) return;
        clearTimer(room);
        clip.status = 'failed';
        const uploader = room.members.get(clip.uploaderId);
        if (uploader) {
          uploader.needsReplacement = true;
          send(uploader.ws, { t: 'reupload', text: 'Your clip could not be played (embedding is blocked). Paste a different link.' });
        }
        broadcast(room, { t: 'clip_failed', clipId: clip.id, uploaderName: uploader ? uploader.name : 'someone' });
        room.current = null;
        room.playIndex += 1;
        setPhaseTimer(room, 1500, () => playNext(room));
        sendState(room);
        return;
      }

      case 'rate': {
        const clip = room.current;
        if (room.phase !== 'rate' || !clip || clip.status !== 'rating') return fail(ws, 'Nothing to rate right now.');
        if (memberId === clip.uploaderId) return fail(ws, 'You cannot rate your own clip.');
        if (!me.active) return fail(ws, 'You are not in this round.');
        const score = Math.floor(Number(msg.score));
        if (!(score >= 1 && score <= 10)) return fail(ws, 'Score must be 1 to 10.');
        if (clip.ratings.has(memberId)) return;
        clip.ratings.set(memberId, score);
        const eligible = activeMembers(room).filter((m) => m.id !== clip.uploaderId);
        if (eligible.every((m) => clip.ratings.has(m.id))) return finishClip(room, clip);
        return;
      }

      case 'set_theme': {
        if (memberId !== room.host) return fail(ws, 'Only the host picks the theme.');
        if (room.phase !== 'lobby' && room.phase !== 'final') return fail(ws, 'The theme can only change between battles.');
        const theme = String(msg.theme || '').trim().slice(0, 40);
        if (!theme) return fail(ws, 'Type a theme first.');
        room.theme = theme;
        sendState(room);
        return;
      }

      case 'skip_theme': {
        if (room.phase === 'lobby' || room.phase === 'final') return fail(ws, 'No theme to skip right now.');
        if (!me.active) return;
        room.skipVotes.add(memberId);
        if (room.skipVotes.size >= skipNeeded(room)) {
          room.theme = pickTheme(room.theme);
          room.skipVotes.clear();
          broadcast(room, { t: 'notice', text: `Theme skipped. New theme: ${room.theme}.` });
        }
        sendState(room);
        return;
      }

      default:
        return;
    }
  });

  ws.on('close', () => {
    if (room && room.members.has(memberId)) {
      const name = room.members.get(memberId).name;
      const current = room;
      removeMember(current, memberId);
      if (rooms.has(current.code)) broadcast(current, { t: 'notice', text: `${name} left.` });
    }
  });
});

server.listen(PORT, () => {
  console.log(`Aux Wars running on http://localhost:${PORT}`);
});
