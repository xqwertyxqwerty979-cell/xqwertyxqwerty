(function () {
  'use strict';

  var INTERESTS = [
    'Müzik', 'Film & Dizi', 'Oyun', 'Spor', 'Kitap', 'Seyahat',
    'Teknoloji', 'Sanat', 'Yemek', 'Felsefe', 'Doğa', 'Mizah'
  ];
  var EMOJIS = [
    '😀', '😂', '🥰', '😍', '😊', '😎', '🤔', '😅',
    '😢', '😭', '😡', '🥺', '😴', '😉', '🙃', '😘',
    '👍', '👎', '👏', '🙏', '💪', '🤝', '🔥', '❤️',
    '💔', '🎉', '✨', '😱', '🤗', '😜', '🌙', '☕',
    '🍕', '🎵', '🎮', '📚', '🌍', '🐱', '🐶', '😇'
  ];
  var MAX_INTERESTS = 5;
  var MAX_LENGTH = 500;
  var TYPING_IDLE_MS = 2000;
  var ACK_TIMEOUT_MS = 10000;
  var PHOTO_MAX_BYTES = 10 * 1024 * 1024; // seçilen dosya için üst sınır
  var PHOTO_MAX_SIDE = 1280; // piksel
  var PHOTO_MAX_CHARS = 420000; // sunucu sınırıyla aynı
  var AUDIO_MAX_MS = 30000; // sesli mesaj üst süresi
  var AUDIO_MAX_CHARS = 350000; // sunucu sınırıyla aynı
  var KNOWN_LIMIT = 300;
  var SOUND_KEY = 'anonimdate-sound';
  var INTEREST_KEY = 'anonimdate-interests';
  var REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🔥'];
  var AUDIO_BITRATE = 24000; // 30 sn ses yaklaşık 90 KB; sınırın çok altında
  var BASE_TITLE = 'Sohbet | AnonimDate';

  var $ = function (id) { return document.getElementById(id); };
  var els = {
    status: $('status'),
    statusText: $('status-text'),
    btnSound: $('btn-sound'),
    btnReport: $('btn-report'),
    btnNext: $('btn-next'),
    btnLeave: $('btn-leave'),
    screenStart: $('screen-start'),
    screenWait: $('screen-wait'),
    screenChat: $('screen-chat'),
    interestList: $('interest-list'),
    interestEditor: $('interest-editor'),
    interestSaved: $('interest-saved'),
    interestSummary: $('interest-summary'),
    btnInterestEdit: $('btn-interest-edit'),
    ageCheck: $('age-check'),
    btnStart: $('btn-start'),
    btnCancel: $('btn-cancel'),
    messages: $('messages'),
    typing: $('typing'),
    composer: $('composer'),
    input: $('input'),
    btnSend: $('btn-send'),
    btnEmoji: $('btn-emoji'),
    btnPhoto: $('btn-photo'),
    btnVoice: $('btn-voice'),
    photoInput: $('photo-input'),
    emojiPanel: $('emoji-panel'),
    replyBar: $('reply-bar'),
    replyPreview: $('reply-preview'),
    replyCancel: $('reply-cancel'),
    charCount: $('char-count'),
    modal: $('modal-report'),
    reportCancel: $('report-cancel'),
    reportSubmit: $('report-submit'),
    viewer: $('image-viewer'),
    viewerImg: $('viewer-img'),
    toast: $('toast')
  };

  var socket = null;
  var state = 'start'; // start | wait | chat | ended
  var selected = [];
  var transcript = [];
  var known = new Map(); // mesaj id -> önizleme metni (yanıt alıntısı için)
  var replyTarget = null; // { id, preview }
  var typingTimer = null;
  var typingSent = false;
  var toastTimer = null;
  var hasConnected = false;
  var unreadCount = 0;

  // ---- Mesaj sesi (Web Audio, harici dosya gerektirmez) ----
  var audioCtx = null;
  var soundOn = localStorage.getItem(SOUND_KEY) !== 'off';

  function ensureAudio() {
    if (audioCtx) return audioCtx;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try { audioCtx = new Ctx(); } catch (err) { audioCtx = null; }
    return audioCtx;
  }

  function playMessageSound() {
    if (!soundOn) return;
    var ctx = ensureAudio();
    if (!ctx) return;
    if (ctx.state === 'suspended') ctx.resume();
    var now = ctx.currentTime;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(1320, now + 0.12);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.25, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.32);
  }

  function renderSoundButton() {
    els.btnSound.textContent = soundOn ? 'Ses açık' : 'Ses kapalı';
    els.btnSound.setAttribute('aria-pressed', String(soundOn));
  }

  // ---- Yardımcılar ----
  function uid() {
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function show(screen) {
    [els.screenStart, els.screenWait, els.screenChat].forEach(function (s) {
      s.classList.toggle('active', s === screen);
    });
  }

  function setStatus(kind, text) {
    els.status.className = 'chat-status ' + kind;
    els.statusText.textContent = text;
  }

  function toast(text) {
    els.toast.textContent = text;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.remove('show'); }, 3200);
  }

  function addSystem(text) {
    els.messages.appendChild(el('div', 'system-msg', text));
    scrollBottom();
  }

  function scrollBottom() {
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function previewOf(item) {
    if (item.image) return '📷 Fotoğraf';
    if (item.audio) return '🎤 Sesli mesaj';
    var t = item.text || '';
    return t.length > 60 ? t.slice(0, 60) + '…' : t;
  }

  function rememberKnown(id, preview) {
    known.set(id, preview);
    if (known.size > KNOWN_LIMIT) known.delete(known.keys().next().value);
  }

  function pushTranscript(item) {
    transcript.push({ mine: item.mine, text: item.image ? '[fotoğraf]' : item.audio ? '[sesli mesaj]' : item.text });
    if (transcript.length > 20) transcript.shift();
  }

  // Bir mesajı (metin veya fotoğraf) ekrana ekler ve DOM düğümünü döndürür.
  function addItem(item) {
    var wrap = el('div', 'msg-wrap ' + (item.mine ? 'mine' : 'them'));
    wrap.dataset.id = item.id;

    if (item.replyTo) {
      var quoted = known.get(item.replyTo.id) || 'Yanıtlanan mesaj';
      wrap.appendChild(el('div', 'msg-quote', '↪ ' + quoted));
    }

    var bubble = el('div', 'msg ' + (item.mine ? 'mine' : 'them') + (item.image ? ' image-msg' : ''));
    if (item.image) {
      var img = new Image();
      img.className = 'msg-image';
      img.alt = 'Gönderilen fotoğraf';
      img.src = item.image;
      img.addEventListener('click', function () { openViewer(item.image); });
      bubble.appendChild(img);
    } else if (item.audio) {
      var audio = document.createElement('audio');
      audio.className = 'msg-audio';
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = item.audio;
      bubble.appendChild(audio);
    } else {
      bubble.textContent = item.text;
    }
    wrap.appendChild(bubble);

    var rxBox = el('div', 'msg-reactions');
    rxBox.hidden = true;
    wrap.appendChild(rxBox);

    var actions = el('div', 'msg-actions');
    var replyBtn = el('button', null, 'Yanıtla');
    replyBtn.type = 'button';
    replyBtn.dataset.act = 'reply';
    actions.appendChild(replyBtn);
    if (!item.mine) {
      var reactBtn = el('button', null, 'Tepki');
      reactBtn.type = 'button';
      reactBtn.dataset.act = 'react-toggle';
      actions.appendChild(reactBtn);
    }
    wrap.appendChild(actions);

    if (!item.mine) {
      var bar = el('div', 'react-bar');
      bar.hidden = true;
      REACTIONS.forEach(function (emoji) {
        var b = el('button', null, emoji);
        b.type = 'button';
        b.dataset.emoji = emoji;
        b.setAttribute('aria-label', 'Tepki ver: ' + emoji);
        bar.appendChild(b);
      });
      wrap.appendChild(bar);
    }

    rememberKnown(item.id, previewOf(item));
    els.messages.appendChild(wrap);
    scrollBottom();
    return wrap;
  }

  function setChatInputEnabled(enabled) {
    els.input.disabled = !enabled;
    els.btnSend.disabled = !enabled;
    els.btnEmoji.disabled = !enabled;
    els.btnPhoto.disabled = !enabled;
    els.btnVoice.disabled = !enabled || !canRecord();
    els.btnReport.hidden = !enabled;
    if (!enabled) { closeEmoji(); stopRecording(false); }
    if (enabled) els.input.focus();
  }

  function setReply(target) {
    replyTarget = target;
    els.replyBar.hidden = !target;
    els.replyPreview.textContent = target ? target.preview : '';
    if (target) els.input.focus();
  }

  function closeEmoji() {
    els.emojiPanel.hidden = true;
    els.btnEmoji.setAttribute('aria-expanded', 'false');
  }

  function resetChatUi() {
    els.messages.textContent = '';
    els.typing.textContent = '';
    els.input.value = '';
    transcript = [];
    known.clear();
    setReply(null);
    updateCount();
    setChatInputEnabled(false);
    els.btnReport.hidden = true;
  }

  function updateCount() {
    els.charCount.textContent = els.input.value.length + ' / ' + MAX_LENGTH;
  }

  function updateChips() {
    els.btnStart.disabled = !els.ageCheck.checked;
  }

  function setTitleUnread(count) {
    document.title = count > 0 ? '(' + count + ') Yeni mesaj | AnonimDate' : BASE_TITLE;
  }

  function openViewer(src) {
    els.viewerImg.src = src;
    els.viewer.classList.add('open');
  }

  function closeViewer() {
    els.viewer.classList.remove('open');
    els.viewerImg.removeAttribute('src');
  }

  // Sohbet ekranına dönüş: tüm durumu sıfırlar.
  function goToStart() {
    stopTyping();
    state = 'start';
    resetChatUi();
    els.btnNext.hidden = true;
    els.btnLeave.hidden = true;
    show(els.screenStart);
    setStatus(socket && socket.connected ? 'live' : '', socket && socket.connected ? 'Bağlı' : 'Bağlanıyor…');
  }

  // ---- Fotoğraf hazırlama: küçültür ve yeniden kodlar (EXIF/konum bilgisi temizlenir) ----
  // Boyut sınırını aşmamak için kenarı ve kaliteyi kademeli düşürür.
  var PHOTO_STEPS = [1280, 960, 720];

  function encodeUnderLimit(img, srcW, srcH) {
    for (var s = 0; s < PHOTO_STEPS.length; s++) {
      var scale = Math.min(1, PHOTO_STEPS[s] / Math.max(srcW, srcH));
      var canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(srcW * scale));
      canvas.height = Math.max(1, Math.round(srcH * scale));
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff'; // şeffaf PNG'ler için beyaz zemin
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (var quality = 0.8; quality >= 0.4; quality -= 0.1) {
        var out = canvas.toDataURL('image/jpeg', quality);
        if (out.length <= PHOTO_MAX_CHARS) return out;
      }
      if (scale === 1 && srcW <= PHOTO_STEPS[0] && srcH <= PHOTO_STEPS[0]) break;
    }
    return null;
  }

  // Dosya önce data URL'ye çevrilir (blob: yerine); CSP img-src yalnızca data: ile uyumludur.
  function prepareImage(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(new Error('decode')); };
      reader.onload = function () {
        var img = new Image();
        img.onload = function () {
          var srcW = img.naturalWidth;
          var srcH = img.naturalHeight;
          if (!srcW || !srcH) return reject(new Error('decode'));
          var out = encodeUnderLimit(img, srcW, srcH);
          if (!out) return reject(new Error('large'));
          resolve(out);
        };
        img.onerror = function () { reject(new Error('decode')); };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }

  // ---- Başlangıç ekranı ----
  function buildChips() {
    INTERESTS.forEach(function (name, i) {
      var label = el('label', 'chip');
      var input = document.createElement('input');
      input.type = 'checkbox';
      input.value = name;
      input.id = 'interest-' + i;

      input.addEventListener('change', function () {
        if (input.checked && selected.length >= MAX_INTERESTS) {
          input.checked = false;
          toast('En fazla ' + MAX_INTERESTS + ' ilgi alanı seçebilirsin.');
          return;
        }
        selected = Array.prototype.map.call(
          els.interestList.querySelectorAll('input:checked'),
          function (node) { return node.value; }
        );
      });

      label.appendChild(input);
      label.appendChild(el('span', null, name));
      els.interestList.appendChild(label);
    });
  }

  // ---- Mesaj tepkileri: yalnızca karşı tarafın mesajlarına verilir ----
  function renderReactions(wrap) {
    var box = wrap.querySelector('.msg-reactions');
    if (!box) return;
    box.textContent = '';
    if (wrap.dataset.rxThem) box.appendChild(el('span', 'rx', wrap.dataset.rxThem));
    if (wrap.dataset.rxMine) box.appendChild(el('span', 'rx rx-mine', wrap.dataset.rxMine));
    box.hidden = !wrap.dataset.rxThem && !wrap.dataset.rxMine;
    wrap.querySelectorAll('.react-bar button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.emoji === wrap.dataset.rxMine);
    });
  }

  function applyReaction(wrap, emoji) {
    var next = wrap.dataset.rxMine === emoji ? '' : emoji; // aynı tepkiye tekrar basmak kaldırır
    wrap.dataset.rxMine = next;
    renderReactions(wrap);
    if (socket && state === 'chat') socket.emit('react', { id: wrap.dataset.id, emoji: next });
  }

  // ---- İlgi alanı: ilk seçim tarayıcıda saklanır, sonraki girişlerde tekrar sorulmaz ----
  function loadSavedInterests() {
    try {
      var list = JSON.parse(localStorage.getItem(INTEREST_KEY) || 'null');
      if (!Array.isArray(list)) return null;
      return list.filter(function (name) { return INTERESTS.indexOf(name) !== -1; }).slice(0, MAX_INTERESTS);
    } catch (err) {
      return null;
    }
  }

  function saveInterests() {
    try { localStorage.setItem(INTEREST_KEY, JSON.stringify(selected)); } catch (err) { /* depolama kapalıysa geç */ }
  }

  function refreshInterestUi(editing) {
    var showEditor = editing || loadSavedInterests() === null;
    els.interestEditor.hidden = !showEditor;
    els.interestSaved.hidden = showEditor;
    els.interestSummary.textContent = selected.length ? selected.join(', ') : 'yok (herkesle eşleşirsin)';
  }

  function restoreInterests() {
    var saved = loadSavedInterests();
    if (saved) {
      selected = saved;
      els.interestList.querySelectorAll('input').forEach(function (node) {
        node.checked = saved.indexOf(node.value) !== -1;
      });
    }
    refreshInterestUi(false);
  }

  function buildEmojiPanel() {
    EMOJIS.forEach(function (emoji) {
      var b = el('button', null, emoji);
      b.type = 'button';
      b.setAttribute('aria-label', 'Emoji ekle ' + emoji);
      b.addEventListener('click', function () { insertEmoji(emoji); });
      els.emojiPanel.appendChild(b);
    });
  }

  function insertEmoji(emoji) {
    var input = els.input;
    var start = input.selectionStart;
    var end = input.selectionEnd;
    var next = input.value.slice(0, start) + emoji + input.value.slice(end);
    if (next.length > MAX_LENGTH) {
      toast('Mesaj en fazla ' + MAX_LENGTH + ' karakter olabilir.');
      return;
    }
    input.value = next;
    var caret = start + emoji.length;
    input.focus();
    input.setSelectionRange(caret, caret);
    updateCount();
    notifyTyping();
  }

  // ---- Gönderim ----
  function errorText(err, res) {
    if (res && res.error === 'rate') return 'Çok hızlı gönderiyorsun. Biraz bekle.';
    if (res && res.error === 'imagerate') return 'Çok sık fotoğraf gönderiyorsun. Biraz bekle.';
    if (res && res.error === 'audiorate') return 'Çok sık sesli mesaj gönderiyorsun. Biraz bekle.';
    if (res && res.error === 'none') return 'Karşı taraf artık bağlı değil.';
    if (res && res.error === 'invalid') return 'Bu mesaj gönderilemedi.';
    return 'Mesaj gönderilemedi. Tekrar dene.';
  }

  // body: sunucuya giden yük; item: ekranda gösterilecek kayıt
  function dispatch(item, body, restoreText) {
    var wrap = addItem(item);
    wrap.classList.add('pending');
    var bubble = wrap.querySelector('.msg');
    if (bubble) bubble.classList.add('pending');

    socket.timeout(ACK_TIMEOUT_MS).emit('message', body, function (err, res) {
      if (!err && res && res.ok) {
        wrap.classList.remove('pending');
        if (bubble) bubble.classList.remove('pending');
        pushTranscript(item);
        return;
      }
      wrap.remove();
      if (restoreText !== undefined && state === 'chat' && els.input.value === '') {
        els.input.value = restoreText;
        updateCount();
      }
      toast(errorText(err, res));
    });
  }

  function sendText() {
    var raw = els.input.value;
    var text = raw.trim();
    if (!text || state !== 'chat' || !socket) return;
    if (text.length > MAX_LENGTH) text = text.slice(0, MAX_LENGTH);

    var id = uid();
    var replyTo = replyTarget ? { id: replyTarget.id } : null;
    var item = { id: id, mine: true, text: text, replyTo: replyTo };
    var body = { id: id, text: text };
    if (replyTo) body.replyTo = replyTo;

    els.input.value = '';
    updateCount();
    setReply(null);
    stopTyping();
    dispatch(item, body, raw);
  }

  function sendPhoto(dataUrl) {
    if (state !== 'chat' || !socket) return;
    var id = uid();
    var replyTo = replyTarget ? { id: replyTarget.id } : null;
    var item = { id: id, mine: true, image: dataUrl, replyTo: replyTo };
    var body = { id: id, image: dataUrl };
    if (replyTo) body.replyTo = replyTo;
    setReply(null);
    dispatch(item, body);
  }

  function onPhotoPicked(file) {
    if (!file || state !== 'chat') return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      toast('Sadece JPG, PNG veya WEBP gönderebilirsin.');
      return;
    }
    if (file.size > PHOTO_MAX_BYTES) {
      toast('Fotoğraf çok büyük (en fazla 10 MB).');
      return;
    }
    toast('Fotoğraf hazırlanıyor…');
    prepareImage(file).then(function (dataUrl) {
      sendPhoto(dataUrl);
    }).catch(function (err) {
      if (err && err.message === 'large') {
        toast('Fotoğraf sıkıştırılamadı. Daha küçük bir fotoğraf dene.');
      } else {
        toast('Bu fotoğraf okunamadı. Başka bir dosya dene.');
      }
    });
  }

  // ---- Sesli mesaj: tarayıcı kaydı (MediaRecorder), data: URL olarak gönderilir ----
  var recorder = null;
  var recStream = null;
  var recChunks = [];
  var recTimer = null;
  var recCancelled = false;

  function canRecord() {
    return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  }

  function pickAudioType() {
    var types = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    for (var i = 0; i < types.length; i++) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(types[i])) return types[i];
    }
    return '';
  }

  function stopRecording(send) {
    if (recTimer) { clearTimeout(recTimer); recTimer = null; }
    if (!recorder) return;
    recCancelled = !send;
    if (recorder.state !== 'inactive') recorder.stop();
    else finishRecording();
    els.btnVoice.classList.remove('recording');
    els.btnVoice.setAttribute('aria-label', 'Sesli mesaj kaydet');
  }

  function finishRecording() {
    // MIME'daki codec kısmı (ör. ;codecs=opus) data URL'yi bozar; yalnızca temel tür alınır.
    var mime = ((recorder && recorder.mimeType) || 'audio/webm').split(';')[0];
    var chunks = recChunks;
    if (recStream) recStream.getTracks().forEach(function (t) { t.stop(); });
    recorder = null;
    recStream = null;
    recChunks = [];
    if (recCancelled || chunks.length === 0) return;
    var blob = new Blob(chunks, { type: mime });
    blobToDataUrl(blob).then(function (dataUrl) {
      sendAudio(dataUrl);
    }).catch(function () {
      toast('Ses kaydedilemedi. Tekrar dene.');
    });
  }

  function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(blob);
    });
  }

  function startRecording() {
    if (state !== 'chat' || recorder) return;
    if (!canRecord()) { toast('Bu tarayıcı ses kaydını desteklemiyor.'); return; }
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      if (state !== 'chat') {
        stream.getTracks().forEach(function (t) { t.stop(); });
        return;
      }
      recStream = stream;
      recChunks = [];
      recCancelled = false;
      var type = pickAudioType();
      try {
        var opts = { audioBitsPerSecond: AUDIO_BITRATE };
        if (type) opts.mimeType = type;
        recorder = new MediaRecorder(stream, opts);
      } catch (err) {
        stream.getTracks().forEach(function (t) { t.stop(); });
        recStream = null;
        toast('Ses kaydı başlatılamadı.');
        return;
      }
      recorder.addEventListener('dataavailable', function (e) {
        if (e.data && e.data.size) recChunks.push(e.data);
      });
      recorder.addEventListener('stop', finishRecording);
      recorder.start();
      els.btnVoice.classList.add('recording');
      els.btnVoice.setAttribute('aria-label', 'Kaydı bitir ve gönder');
      toast('Kaydediliyor… Bitirmek için mikrofona tekrar bas.');
      recTimer = setTimeout(function () { stopRecording(true); }, AUDIO_MAX_MS);
    }).catch(function () {
      toast('Mikrofon izni verilmedi.');
    });
  }

  function sendAudio(dataUrl) {
    if (state !== 'chat' || !socket) return;
    if (!/^data:audio\/(webm|ogg|mp4);base64,/.test(dataUrl) || dataUrl.length > AUDIO_MAX_CHARS) {
      toast('Ses kaydı çok uzun. Daha kısa kaydet.');
      return;
    }
    var id = uid();
    var replyTo = replyTarget ? { id: replyTarget.id } : null;
    var item = { id: id, mine: true, audio: dataUrl, replyTo: replyTo };
    var body = { id: id, audio: dataUrl };
    if (replyTo) body.replyTo = replyTo;
    setReply(null);
    dispatch(item, body);
  }

  function notifyTyping() {
    if (state !== 'chat') return;
    if (!typingSent) {
      typingSent = true;
      if (socket) socket.emit('typing', true);
    }
    clearTimeout(typingTimer);
    typingTimer = setTimeout(stopTyping, TYPING_IDLE_MS);
  }

  function stopTyping() {
    clearTimeout(typingTimer);
    if (typingSent && socket) socket.emit('typing', false);
    typingSent = false;
  }

  function leaveToStart() {
    if (socket) socket.emit('leave');
    goToStart();
  }

  // ---- Socket ----
  function connect() {
    if (typeof io !== 'function') {
      setStatus('', 'Bağlantı kurulamadı');
      toast('Sunucuya bağlanılamadı. Sayfayı yenilemeyi dene.');
      return;
    }

    socket = io({
      transports: ['websocket', 'polling'],
      reconnectionAttempts: Infinity,
      reconnectionDelayMax: 5000
    });

    socket.on('connect', function () {
      if (hasConnected && state !== 'start') {
        goToStart();
        toast('Bağlantı yeniden kuruldu. Tekrar eşleşebilirsin.');
      }
      hasConnected = true;
      if (state === 'start') setStatus('live', 'Bağlı');
    });

    socket.on('disconnect', function () {
      setStatus('', 'Bağlantı koptu, yeniden bağlanılıyor…');
      if (state === 'chat') {
        addSystem('Bağlantı koptu.');
        state = 'ended';
      }
      if (state === 'wait') state = 'ended';
      setChatInputEnabled(false);
      els.typing.textContent = '';
      els.btnNext.hidden = true;
    });

    socket.on('searching', function () {
      state = 'wait';
      show(els.screenWait);
      setStatus('wait', 'Aranıyor');
    });

    socket.on('matched', function (data) {
      state = 'chat';
      resetChatUi();
      show(els.screenChat);
      setStatus('live', 'Eşleşildi');
      els.btnNext.hidden = false;
      els.btnLeave.hidden = false;
      addSystem('Biriyle eşleştin. Kimliğin gizli kalır.');
      if (data && data.shared && data.shared.length) {
        addSystem('Ortak ilgi alanları: ' + data.shared.join(', '));
      }
      setChatInputEnabled(true);
    });

    socket.on('message', function (msg) {
      if (state !== 'chat' || !msg || typeof msg.id !== 'string') return;

      var item = {
        id: msg.id,
        mine: false,
        replyTo: msg.replyTo && typeof msg.replyTo.id === 'string' ? { id: msg.replyTo.id } : null
      };
      if (typeof msg.image === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(msg.image)) {
        item.image = msg.image;
      } else if (typeof msg.audio === 'string' && /^data:audio\/(webm|ogg|mp4);base64,/.test(msg.audio)) {
        item.audio = msg.audio;
      } else if (typeof msg.text === 'string') {
        item.text = msg.text;
      } else {
        return;
      }

      addItem(item);
      pushTranscript(item);
      els.typing.textContent = '';
      playMessageSound();
      if (document.hidden) {
        unreadCount += 1;
        setTitleUnread(unreadCount);
      }
    });

    socket.on('reaction', function (data) {
      if (state !== 'chat' || !data || typeof data.id !== 'string') return;
      if (!/^[A-Za-z0-9_-]{6,40}$/.test(data.id)) return;
      if (data.emoji !== '' && REACTIONS.indexOf(data.emoji) === -1) return;
      var wrap = els.messages.querySelector('.msg-wrap.mine[data-id="' + data.id + '"]');
      if (!wrap) return;
      wrap.dataset.rxThem = data.emoji;
      renderReactions(wrap);
    });

    socket.on('typing', function (isTyping) {
      els.typing.textContent = isTyping ? 'Karşı taraf yazıyor…' : '';
    });

    socket.on('partner-left', function (data) {
      if (state !== 'chat') return;
      state = 'ended';
      els.typing.textContent = '';
      setChatInputEnabled(false);
      setReply(null);
      els.btnReport.hidden = true;
      setStatus('', 'Sohbet sona erdi');
      var reason = data && data.reason;
      if (reason === 'reported') addSystem('Sohbet bildirim nedeniyle sonlandırıldı.');
      else if (reason === 'disconnected') addSystem('Karşı taraf bağlantısını kapattı.');
      else addSystem('Karşı taraf sohbetten ayrıldı.');
    });

    socket.on('report-received', function () {
      toast('Bildirimin alındı. Teşekkür ederiz.');
    });

    socket.on('stats', renderStats);
  }

  function renderStats(s) {
    var node = $('online-count');
    if (node && s && typeof s.online === 'number') {
      node.textContent = s.online + ' kişi şu an çevrimiçi';
    }
  }

  function startSearch() {
    if (!socket || !socket.connected) {
      toast('Bağlantı yok. Yeniden bağlanana kadar bekle.');
      return;
    }
    state = 'wait';
    show(els.screenWait);
    setStatus('wait', 'Aranıyor');
    saveInterests();
    refreshInterestUi(false);
    socket.emit('join', { interests: selected.slice(0, MAX_INTERESTS) });
  }

  // ---- Olaylar ----
  function bindEvents() {
    // Ses tarayıcı kuralları gereği ilk kullanıcı etkileşiminde açılır.
    document.addEventListener('pointerdown', ensureAudio, { once: true });
    document.addEventListener('keydown', ensureAudio, { once: true });

    els.btnSound.addEventListener('click', function () {
      soundOn = !soundOn;
      localStorage.setItem(SOUND_KEY, soundOn ? 'on' : 'off');
      renderSoundButton();
      if (soundOn) playMessageSound();
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        unreadCount = 0;
        setTitleUnread(0);
      }
    });

    els.ageCheck.addEventListener('change', updateChips);

    els.btnStart.addEventListener('click', function () {
      if (!els.ageCheck.checked) return;
      startSearch();
    });

    els.btnCancel.addEventListener('click', leaveToStart);

    els.btnInterestEdit.addEventListener('click', function () { refreshInterestUi(true); });

    els.btnNext.addEventListener('click', function () {
      if (!socket || !socket.connected) {
        toast('Bağlantı yok. Yeniden bağlanana kadar bekle.');
        return;
      }
      stopTyping();
      state = 'wait';
      resetChatUi();
      show(els.screenWait);
      setStatus('wait', 'Aranıyor');
      socket.emit('next');
    });

    els.btnLeave.addEventListener('click', leaveToStart);

    els.composer.addEventListener('submit', function (e) {
      e.preventDefault();
      sendText();
    });

    els.input.addEventListener('input', function () {
      updateCount();
      notifyTyping();
    });

    els.input.addEventListener('keydown', function (e) {
      // Türkçe ve diğer IME girişlerinde kelime onaylanırken Enter gönderme yapmasın.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendText();
      }
    });

    els.btnEmoji.addEventListener('click', function () {
      var open = els.emojiPanel.hidden;
      els.emojiPanel.hidden = !open;
      els.btnEmoji.setAttribute('aria-expanded', String(open));
    });

    els.btnPhoto.addEventListener('click', function () {
      els.photoInput.click();
    });

    els.btnVoice.addEventListener('click', function () {
      if (recorder) stopRecording(true);
      else startRecording();
    });

    els.photoInput.addEventListener('change', function () {
      var file = els.photoInput.files && els.photoInput.files[0];
      els.photoInput.value = '';
      onPhotoPicked(file);
    });

    // Mesaj balonlarındaki "Yanıtla" düğmesi (olay devretme)
    els.messages.addEventListener('click', function (e) {
      var target = e.target.closest ? e.target : null;
      if (!target) return;
      var btn = target.closest('button[data-act="reply"]');
      if (btn) {
        var wrap = btn.closest('.msg-wrap');
        if (!wrap || state !== 'chat') return;
        var id = wrap.dataset.id;
        setReply({ id: id, preview: known.get(id) || 'Mesaj' });
        return;
      }
      var toggle = target.closest('button[data-act="react-toggle"]');
      if (toggle) {
        var tw = toggle.closest('.msg-wrap');
        var bar = tw && tw.querySelector('.react-bar');
        if (bar) bar.hidden = !bar.hidden;
        return;
      }
      var rxBtn = target.closest('.react-bar button');
      if (rxBtn) {
        var rw = rxBtn.closest('.msg-wrap');
        if (!rw || state !== 'chat') return;
        applyReaction(rw, rxBtn.dataset.emoji);
        rw.querySelector('.react-bar').hidden = true;
      }
    });

    els.replyCancel.addEventListener('click', function () { setReply(null); });

    els.viewer.addEventListener('click', closeViewer);

    els.btnReport.addEventListener('click', function () {
      els.modal.classList.add('open');
      els.reportSubmit.focus();
    });

    els.reportCancel.addEventListener('click', function () {
      els.modal.classList.remove('open');
    });

    els.modal.addEventListener('click', function (e) {
      if (e.target === els.modal) els.modal.classList.remove('open');
    });

    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      els.modal.classList.remove('open');
      closeViewer();
      closeEmoji();
    });

    els.reportSubmit.addEventListener('click', function () {
      var checked = document.querySelector('input[name="reason"]:checked');
      var reason = checked ? checked.value : 'diger';
      els.modal.classList.remove('open');
      stopTyping();
      if (socket && state === 'chat') {
        socket.emit('report', { reason: reason, transcript: transcript });
        state = 'ended';
        setChatInputEnabled(false);
        setReply(null);
        els.btnReport.hidden = true;
        setStatus('', 'Sohbet sona erdi');
        addSystem('Bildirimin alındı. Sohbet sonlandırıldı.');
      }
    });
  }

  // ---- Başlat ----
  renderSoundButton();
  buildChips();
  restoreInterests();
  buildEmojiPanel();
  bindEvents();
  connect();
})();
