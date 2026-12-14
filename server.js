'use strict';

const path = require('path');
const http = require('http');
const express = require('express');
const helmet = require('helmet');
const { Server } = require('socket.io');

const PORT = process.env.PORT || 3000;

const MAX_MESSAGE_LENGTH = 500;
const MAX_IMAGE_CHARS = 420000; // base64 olarak yaklaşık 300 KB fotoğraf
const IMAGE_WINDOW_MS = 30 * 1000;
const IMAGE_LIMIT = 3; // 30 saniyede en fazla 3 fotoğraf
const MAX_AUDIO_CHARS = 350000; // base64 olarak yaklaşık 260 KB (en fazla ~30 sn ses)
const AUDIO_LIMIT = 4; // 30 saniyede en fazla 4 sesli mesaj
const MESSAGE_ID_RE = /^[A-Za-z0-9_-]{6,40}$/;
const IMAGE_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
const AUDIO_RE = /^data:audio\/(webm|ogg|mp4);base64,[A-Za-z0-9+/]+=*$/;
const MAX_INTERESTS = 5;
const INTEREST_WAIT_MS = 10 * 1000; // ilgi alanı eşleşmesi bulunamazsa herkesle eşleş
const RATE_WINDOW_MS = 5 * 1000;
const RATE_LIMIT = 6; // 5 saniyede en fazla 6 mesaj
const MAX_SOCKETS_PER_IP = 5; // aynı IP'den en fazla eşzamanlı bağlantı
const EVENT_LIMITS = {
  join: { max: 5, windowMs: 10 * 1000 },
  next: { max: 10, windowMs: 10 * 1000 },
  typing: { max: 30, windowMs: 10 * 1000 },
  report: { max: 5, windowMs: 60 * 1000 },
  react: { max: 30, windowMs: 10 * 1000 },
};
const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];
const MAX_REPORTS = 1000;
const REPORT_REASONS = ['taciz', 'cinsel-icerik', 'spam', 'tehdit', 'diger'];
const INTERESTS = [
  'Müzik', 'Film & Dizi', 'Oyun', 'Spor', 'Kitap', 'Seyahat',
  'Teknoloji', 'Sanat', 'Yemek', 'Felsefe', 'Doğa', 'Mizah',
];

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 5e5,
  // Yalnızca kendi sitemizden gelen bağlantıları kabul et (başka sitelerden WebSocket açılmasını engeller).
  allowRequest: (req, callback) => {
    const origin = req.headers.origin;
    if (!origin) return callback(null, true);
    let originHost;
    try {
      originHost = new URL(origin).host;
    } catch (err) {
      return callback(null, false);
    }
    return callback(null, originHost === req.headers.host);
  },
});

app.disable('x-powered-by');

app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'script-src': ["'self'"],
        'style-src': ["'self'"],
        'img-src': ["'self'", 'data:'],
        'media-src': ["'self'", 'data:'],
        'connect-src': ["'self'", 'ws:', 'wss:'],
        'upgrade-insecure-requests': null,
      },
    },
  })
);

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

app.get('/api/stats', (req, res) => {
  res.json(getStats());
});

app.use((req, res) => {
  res.status(404).sendFile(path.join(__dirname, 'public', '404.html'));
});

// ---- Eşleştirme durumu (bellekte tutulur) ----
const waiting = new Map(); // socketId -> { socket, interests, expired, timer }
const partnerOf = new Map(); // socketId -> partnerSocketId
const ipConnections = new Map(); // ip -> açık bağlantı sayısı
const reports = [];

function getStats() {
  return {
    online: io.engine.clientsCount,
    searching: waiting.size,
    chatting: partnerOf.size / 2,
  };
}

function sharedInterests(a, b) {
  return a.filter((item) => b.includes(item));
}

function sanitizeInterests(list) {
  if (!Array.isArray(list)) return [];
  const unique = [...new Set(list)].filter((item) => INTERESTS.includes(item));
  return unique.slice(0, MAX_INTERESTS);
}

function sanitizeTranscript(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(-20).flatMap((item) => {
    if (!item || typeof item.text !== 'string') return [];
    return [{
      author: item.mine ? 'bildiren' : 'karşı taraf',
      text: item.text.slice(0, MAX_MESSAGE_LENGTH),
    }];
  });
}

// Önce ortak ilgi alanı olan biri aranır. Yoksa, ilgi alanı olup bekleme süresi
// dolmamış kullanıcılar dışındaki herkesle eşleşilir.
function findMatch(entry) {
  let fallback = null;
  for (const other of waiting.values()) {
    if (other === entry) continue;
    if (sharedInterests(entry.interests, other.interests).length > 0) return other;
    if (!fallback && !isPatient(entry) && !isPatient(other)) fallback = other;
  }
  return fallback;
}

function isPatient(entry) {
  return entry.interests.length > 0 && !entry.expired;
}

function removeFromWaiting(socketId) {
  const entry = waiting.get(socketId);
  if (!entry) return;
  clearTimeout(entry.timer);
  waiting.delete(socketId);
}

function pair(a, b) {
  removeFromWaiting(a.socket.id);
  removeFromWaiting(b.socket.id);
  partnerOf.set(a.socket.id, b.socket.id);
  partnerOf.set(b.socket.id, a.socket.id);

  const shared = sharedInterests(a.interests, b.interests);
  a.socket.emit('matched', { shared });
  b.socket.emit('matched', { shared });
}

function joinQueue(socket, interests) {
  const entry = { socket, interests, expired: false, timer: null };
  const match = findMatch(entry);
  if (match) {
    pair(entry, match);
    return;
  }

  waiting.set(socket.id, entry);
  socket.emit('searching');

  if (interests.length > 0) {
    entry.timer = setTimeout(() => {
      entry.expired = true;
      entry.timer = null;
      if (!waiting.has(socket.id)) return;
      const match = findMatch(entry);
      if (match) pair(entry, match);
    }, INTEREST_WAIT_MS);
  }
}

// Sohbeti sonlandırır ve karşı tarafa haber verir.
function endChat(socketId, reason) {
  const partnerId = partnerOf.get(socketId);
  if (!partnerId) return false;

  partnerOf.delete(socketId);
  partnerOf.delete(partnerId);

  const partnerSocket = io.sockets.sockets.get(partnerId);
  if (partnerSocket) partnerSocket.emit('partner-left', { reason });
  return true;
}

function allowMessage(socket) {
  const now = Date.now();
  socket.data.timestamps = (socket.data.timestamps || []).filter(
    (t) => now - t < RATE_WINDOW_MS
  );
  if (socket.data.timestamps.length >= RATE_LIMIT) return false;
  socket.data.timestamps.push(now);
  return true;
}

function allowImage(socket) {
  const now = Date.now();
  socket.data.imageTimes = (socket.data.imageTimes || []).filter(
    (t) => now - t < IMAGE_WINDOW_MS
  );
  if (socket.data.imageTimes.length >= IMAGE_LIMIT) return false;
  socket.data.imageTimes.push(now);
  return true;
}

function allowAudio(socket) {
  const now = Date.now();
  socket.data.audioTimes = (socket.data.audioTimes || []).filter(
    (t) => now - t < IMAGE_WINDOW_MS
  );
  if (socket.data.audioTimes.length >= AUDIO_LIMIT) return false;
  socket.data.audioTimes.push(now);
  return true;
}

// Diğer olaylar (join, next, typing, report) için genel hız sınırı.
function allowEvent(socket, name) {
  const { max, windowMs } = EVENT_LIMITS[name];
  const now = Date.now();
  const hits = (socket.data.hits[name] || []).filter((t) => now - t < windowMs);
  const allowed = hits.length < max;
  if (allowed) hits.push(now);
  socket.data.hits[name] = hits;
  return allowed;
}

// Proxy arkasında (Render) gerçek istemci IP'si, zincirin sonundaki değerdir.
function clientIp(socket) {
  const forwarded = socket.handshake.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',').pop().trim();
  }
  return socket.handshake.address;
}

io.on('connection', (socket) => {
  const ip = clientIp(socket);
  const openCount = ipConnections.get(ip) || 0;
  if (openCount >= MAX_SOCKETS_PER_IP) {
    socket.disconnect(true);
    return;
  }
  ipConnections.set(ip, openCount + 1);

  socket.data.interests = [];
  socket.data.timestamps = [];
  socket.data.hits = {};

  socket.on('join', (payload) => {
    if (!allowEvent(socket, 'join')) return;
    if (partnerOf.has(socket.id) || waiting.has(socket.id)) return;
    const interests = sanitizeInterests(payload && payload.interests);
    socket.data.interests = interests;
    joinQueue(socket, interests);
  });

  // payload: { id, text? | image?, replyTo? }; ack: { ok, error }
  socket.on('message', (payload, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    const partnerId = partnerOf.get(socket.id);
    if (!partnerId) return reply({ ok: false, error: 'none' });
    if (!payload || typeof payload !== 'object') return reply({ ok: false, error: 'invalid' });
    if (typeof payload.id !== 'string' || !MESSAGE_ID_RE.test(payload.id)) {
      return reply({ ok: false, error: 'invalid' });
    }

    const replyTo =
      payload.replyTo && typeof payload.replyTo.id === 'string' && MESSAGE_ID_RE.test(payload.replyTo.id)
        ? { id: payload.replyTo.id }
        : null;

    const message = { id: payload.id, replyTo, at: Date.now() };

    if (payload.image !== undefined) {
      if (typeof payload.image !== 'string' || payload.image.length > MAX_IMAGE_CHARS || !IMAGE_RE.test(payload.image)) {
        return reply({ ok: false, error: 'invalid' });
      }
      if (!allowMessage(socket)) return reply({ ok: false, error: 'rate' });
      if (!allowImage(socket)) return reply({ ok: false, error: 'imagerate' });
      message.image = payload.image;
    } else if (payload.audio !== undefined) {
      if (typeof payload.audio !== 'string' || payload.audio.length > MAX_AUDIO_CHARS || !AUDIO_RE.test(payload.audio)) {
        return reply({ ok: false, error: 'invalid' });
      }
      if (!allowMessage(socket)) return reply({ ok: false, error: 'rate' });
      if (!allowAudio(socket)) return reply({ ok: false, error: 'audiorate' });
      message.audio = payload.audio;
    } else {
      if (typeof payload.text !== 'string') return reply({ ok: false, error: 'invalid' });
      const clean = payload.text
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .trim();
      if (clean.length === 0 || clean.length > MAX_MESSAGE_LENGTH) {
        return reply({ ok: false, error: 'invalid' });
      }
      if (!allowMessage(socket)) return reply({ ok: false, error: 'rate' });
      message.text = clean;
    }

    const partnerSocket = io.sockets.sockets.get(partnerId);
    if (!partnerSocket) return reply({ ok: false, error: 'none' });

    partnerSocket.emit('message', message);
    return reply({ ok: true });
  });

  socket.on('react', (payload) => {
    if (!allowEvent(socket, 'react')) return;
    const partnerId = partnerOf.get(socket.id);
    if (!partnerId || !payload || typeof payload !== 'object') return;
    if (typeof payload.id !== 'string' || !MESSAGE_ID_RE.test(payload.id)) return;
    // Boş emoji tepkiyi kaldırır.
    const emoji = payload.emoji === '' ? '' : REACTIONS.includes(payload.emoji) ? payload.emoji : null;
    if (emoji === null) return;
    const partnerSocket = io.sockets.sockets.get(partnerId);
    if (partnerSocket) partnerSocket.emit('reaction', { id: payload.id, emoji });
  });

  socket.on('typing', (isTyping) => {
    if (!allowEvent(socket, 'typing')) return;
    const partnerId = partnerOf.get(socket.id);
    if (!partnerId) return;
    const partnerSocket = io.sockets.sockets.get(partnerId);
    if (partnerSocket) partnerSocket.emit('typing', Boolean(isTyping));
  });

  socket.on('next', () => {
    if (!allowEvent(socket, 'next')) return;
    endChat(socket.id, 'left');
    removeFromWaiting(socket.id);
    joinQueue(socket, socket.data.interests);
  });

  socket.on('leave', () => {
    endChat(socket.id, 'left');
    removeFromWaiting(socket.id);
  });

  socket.on('report', (payload) => {
    if (!allowEvent(socket, 'report')) return;
    const partnerId = partnerOf.get(socket.id);
    if (!partnerId) return;

    const reason = payload && REPORT_REASONS.includes(payload.reason) ? payload.reason : 'diger';
    reports.push({
      at: new Date().toISOString(),
      reason,
      transcript: sanitizeTranscript(payload && payload.transcript),
    });
    if (reports.length > MAX_REPORTS) reports.shift();
    console.log(`[bildirim] neden=${reason} toplam=${reports.length}`);

    endChat(socket.id, 'reported');
    socket.emit('report-received');
  });

  socket.on('disconnect', () => {
    const remaining = (ipConnections.get(ip) || 1) - 1;
    if (remaining > 0) ipConnections.set(ip, remaining);
    else ipConnections.delete(ip);

    removeFromWaiting(socket.id);
    endChat(socket.id, 'disconnected');
  });
});

setInterval(() => {
  io.emit('stats', getStats());
}, 10 * 1000);

server.listen(PORT, () => {
  console.log(`AnonimDate çalışıyor: http://localhost:${PORT}`);
});

// Render yeniden başlatırken (SIGTERM) bağlantıları nazikçe kapat.
function shutdown() {
  console.log('Kapatılıyor...');
  io.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
