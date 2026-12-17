(() => {
  const $ = (id) => document.getElementById(id);
  const CLIP_SECONDS = 15;

  let ws = null;
  let joined = false;
  let me = null;
  let roomState = null;
  let lastRound = -1;
  let reuploadMode = false;
  let rateClipId = null;
  let rateDeadline = 0;
  let rateTimer = null;
  let localStop = null;

  // ---------- parallax background: dotted triangles ----------
  const bg = $('bg');
  const triangles = [];
  const GREEN = '#2bff6a';
  const RED = '#ff2e3d';
  for (let i = 0; i < 22; i++) {
    const el = document.createElement('div');
    el.className = 'tri';
    const size = 28 + Math.random() * 90;
    el.style.left = (Math.random() * 100) + '%';
    el.style.top = (Math.random() * 100) + '%';
    el.style.width = size + 'px';
    el.style.height = size + 'px';
    el.style.opacity = (0.25 + Math.random() * 0.45).toFixed(2);
    el.style.setProperty('--dur', (12 + Math.random() * 12) + 's');
    el.style.setProperty('--rot', (Math.random() * 360) + 'deg');
    const color = Math.random() < 0.7 ? GREEN : RED;
    el.innerHTML =
      '<svg viewBox="-30 -30 60 60" width="100%" height="100%">' +
      '<polygon points="0,-26 23,13 -23,13" fill="none" stroke="' + color + '" ' +
      'stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" stroke-dasharray="0 6"/></svg>';
    bg.appendChild(el);
    triangles.push({ el, depth: 0.15 + Math.random() * 0.85 });
  }

  let tx = 0, ty = 0, mx = 0, my = 0;
  window.addEventListener('mousemove', (e) => {
    tx = e.clientX / window.innerWidth - 0.5;
    ty = e.clientY / window.innerHeight - 0.5;
  });
  function parallaxFrame() {
    mx += (tx - mx) * 0.08;
    my += (ty - my) * 0.08;
    const sy = window.scrollY;
    for (const t of triangles) {
      const x = -mx * t.depth * 120;
      const y = -my * t.depth * 120 - sy * t.depth * 0.2;
      t.el.style.transform = 'translate3d(' + x + 'px,' + y + 'px,0)';
    }
    requestAnimationFrame(parallaxFrame);
  }
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) requestAnimationFrame(parallaxFrame);

  // ---------- helpers ----------
  function toast(text, bad) {
    const t = $('toast');
    t.textContent = text;
    t.className = 'show' + (bad ? ' bad' : '');
    clearTimeout(toast.h);
    toast.h = setTimeout(() => (t.className = ''), 3000);
  }

  function send(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }

  function chatLine(cls, who, text) {
    const log = $('chatLog');
    const p = document.createElement('p');
    if (cls) p.className = cls;
    if (who) {
      const s = document.createElement('span');
      s.className = 'who';
      s.textContent = who + ': ';
      p.appendChild(s);
    }
    p.appendChild(document.createTextNode(text));
    log.appendChild(p);
    log.scrollTop = log.scrollHeight;
  }

  function setStatus(text) {
    $('status').textContent = text;
  }

  function addResult(text, bad) {
    const li = document.createElement('li');
    const s = document.createElement('span');
    s.textContent = text;
    if (bad) s.className = 'red';
    li.appendChild(s);
    $('results').appendChild(li);
  }

  function addHeading(text) {
    const li = document.createElement('li');
    li.innerHTML = '<strong class="red"></strong>';
    li.firstChild.textContent = text;
    $('results').appendChild(li);
  }

  function renderStandings(rows) {
    for (const r of rows) {
      const left = r.name + (r.id === me ? ' (you)' : '');
      const right = r.count ? r.avg.toFixed(2) + ' avg · ' + r.count + ' ratings' : 'no ratings';
      const li = document.createElement('li');
      const a = document.createElement('span');
      a.textContent = left;
      const b = document.createElement('span');
      b.className = 'dim';
      b.textContent = right;
      li.append(a, b);
      $('results').appendChild(li);
    }
  }

  // ---------- connection ----------
  function connect(name, code) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(proto + '://' + location.host);
    ws.onopen = () => send({ t: 'join', name, code });
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      handle(msg);
    };
    ws.onclose = () => {
      if (joined) toast('Disconnected. Refresh to rejoin.', true);
      else $('landingErr').textContent = 'Could not connect.';
    };
  }

  function handle(msg) {
    switch (msg.t) {
      case 'joined':
        me = msg.you;
        joined = true;
        $('landing').classList.add('hidden');
        $('room').classList.remove('hidden');
        $('roomCode').textContent = msg.code;
        break;
      case 'state':
        roomState = msg.room;
        renderState();
        break;
      case 'notice':
        chatLine('sys', '', msg.text);
        break;
      case 'chat':
        chatLine('', msg.from, msg.text);
        break;
      case 'sound':
        window.AuxSounds.play(msg.key);
        chatLine('sys', '', msg.from + ' played ' + soundLabel(msg.key));
        break;
      case 'sound_cooldown':
        toast('Sound cooldown: ' + Math.ceil(msg.ms / 1000) + 's', true);
        break;
      case 'error':
        if (!joined) {
          $('landingErr').textContent = msg.text;
          if (ws) ws.close();
          ws = null;
        } else {
          toast(msg.text, true);
        }
        break;
      case 'chat_warning':
        chatLine('sys warn', '', msg.text);
        toast(msg.text, true);
        break;
      case 'play':
        startPlay(msg);
        break;
      case 'rate':
        startRate(msg);
        break;
      case 'clip_result':
        addResult(msg.uploaderName + "'s clip: " + (msg.votes ? msg.avg + '/10 from ' + msg.votes + ' votes' : 'no votes'));
        break;
      case 'clip_failed':
        addResult(msg.uploaderName + "'s clip could not be embedded. Skipped.", true);
        break;
      case 'reupload':
        reuploadMode = true;
        $('clipErr').textContent = msg.text;
        $('clipUrl').focus();
        renderState();
        toast(msg.text, true);
        break;
      case 'round_end':
        addHeading('Round ' + msg.round + ' of ' + msg.rounds + ' standings');
        renderStandings(msg.standings);
        break;
      case 'final':
        addHeading('Final results');
        if (msg.winner) {
          const li = document.createElement('li');
          li.innerHTML = '<span class="winner"></span>';
          li.firstChild.textContent = 'WINNER: ' + msg.winner.name + ' (' + msg.winner.avg.toFixed(2) + ' avg)';
          $('results').appendChild(li);
        }
        renderStandings(msg.standings);
        setStatus('Battle over. The host can start another one.');
        break;
      default:
        break;
    }
  }

  function soundLabel(key) {
    const s = window.AuxSounds.list().find((x) => x.key === key);
    return s ? s.label : key;
  }

  // ---------- state rendering ----------
  function renderState() {
    const r = roomState;
    if (!r) return;
    $('roomCode').textContent = r.code;
    $('theme').textContent = r.theme || 'Host picks a theme';
    const idleNow = r.phase === 'lobby' || r.phase === 'final';
    const showForm = idleNow && r.host === me;
    $('themeForm').classList.toggle('hidden', !showForm);
    if (showForm && !$('themeList').dataset.built) {
      for (const t of r.themes) {
        const o = document.createElement('option');
        o.value = t;
        $('themeList').appendChild(o);
      }
      $('themeList').dataset.built = '1';
    }
    $('roundInfo').textContent =
      r.phase === 'lobby' ? 'LOBBY' : r.phase === 'final' ? 'FINAL' : 'ROUND ' + r.round + ' / ' + r.rounds;

    if (r.round !== lastRound) {
      if (r.phase === 'upload' || r.phase === 'lobby') $('results').innerHTML = '';
      lastRound = r.round;
    }

    const ul = $('members');
    ul.innerHTML = '';
    for (const m of r.members) {
      const li = document.createElement('li');
      const a = document.createElement('span');
      a.textContent = m.name + (m.id === me ? ' (you)' : '');
      const b = document.createElement('span');
      b.className = 'dim';
      if (!m.active) b.textContent = 'waiting';
      else if (r.phase === 'upload') b.textContent = m.submitted ? 'ready' : '...';
      li.append(a, b);
      if (m.id === me) li.classList.add('me');
      if (m.id === r.host) li.classList.add('host');
      ul.appendChild(li);
    }

    const idle = r.phase === 'lobby' || r.phase === 'final';
    $('startBtn').classList.toggle('hidden', r.host !== me || !idle);
    $('skipBtn').disabled = idle;
    $('skipCount').textContent = idle ? '' : r.skipCount + ' of ' + r.skipNeeded + ' want to skip';

    const mine = r.members.find((m) => m.id === me);
    if (reuploadMode && mine && mine.submitted) reuploadMode = false;
    const canSubmit = (r.phase === 'upload' && mine && mine.active && !mine.submitted) || (r.phase === 'play' && reuploadMode);
    $('clipForm').querySelector('button').disabled = !canSubmit;
    $('clipUrl').disabled = !canSubmit;

    // 'play' and 'rate' set their own status text while they run.
    if (r.phase !== 'rate') clearInterval(rateTimer);
    if (r.phase === 'lobby') setStatus('Waiting for the host to start. Need 2 or more people.');
    else if (r.phase === 'upload') {
      const active = r.members.filter((m) => m.active);
      const waiting = active.filter((m) => !m.submitted).length;
      setStatus('Upload your clip. Waiting on ' + waiting + ' of ' + active.length + '.');
    } else if (r.phase === 'round_end') setStatus('Round over. Next one is coming up.');
    else if (r.phase === 'final') setStatus('Battle over.');
  }

  // ---------- YouTube player ----------
  let ytPlayer = null;
  let ytReady = false;
  let pendingLoad = null;
  let currentPlayClip = null;

  window.onYouTubeIframeAPIReady = () => {
    ytReady = true;
    if (pendingLoad) {
      pendingLoad();
      pendingLoad = null;
    }
  };

  function onYtError() {
    if (!currentPlayClip) return;
    clearTimeout(localStop);
    send({ t: 'clip_failed', clipId: currentPlayClip.id });
  }

  function loadVideo(clip) {
    const go = () => {
      if (!ytPlayer) {
        ytPlayer = new YT.Player('player', {
          width: '100%',
          height: '100%',
          videoId: clip.videoId,
          playerVars: { autoplay: 1, controls: 0, modestbranding: 1, rel: 0, playsinline: 1, start: clip.start },
          events: {
            onReady: (e) => e.target.setVolume(80),
            onError: onYtError,
          },
        });
      } else {
        ytPlayer.loadVideoById({ videoId: clip.videoId, startSeconds: clip.start });
      }
    };
    if (ytReady) go();
    else {
      pendingLoad = go;
      setTimeout(() => {
        if (!ytReady) $('playInfo').textContent = "YouTube's player didn't load. Turn off your ad blocker for this site or try another browser.";
      }, 5000);
    }
  }

  function startPlay(msg) {
    const clip = msg.clip;
    currentPlayClip = clip;
    $('playWrap').classList.remove('hidden');
    $('rateBox').classList.add('hidden');
    $('playInfo').textContent = 'Clip ' + msg.index + ' of ' + msg.total + ' by ' + clip.uploaderName + ' · starts at ' + clip.start + 's';
    setStatus('Now playing: clip ' + msg.index + ' of ' + msg.total);
    loadVideo(clip);
    clearTimeout(localStop);
    localStop = setTimeout(() => {
      if (ytPlayer && ytPlayer.stopVideo) ytPlayer.stopVideo();
    }, msg.seconds * 1000);
  }

  // ---------- rating ----------
  function startRate(msg) {
    rateClipId = msg.clipId;
    rateDeadline = Date.now() + msg.ms;
    const isMine = msg.uploaderId === me;
    $('rateBox').classList.remove('hidden');
    $('rateHint').textContent = isMine ? 'Everyone else is rating your clip...' : 'Rate this clip from 1 to 10';

    const scale = $('scale');
    scale.innerHTML = '';
    for (let n = 1; n <= 10; n++) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = n;
      b.disabled = isMine;
      b.addEventListener('click', () => {
        send({ t: 'rate', score: n });
        for (const x of scale.querySelectorAll('button')) x.disabled = true;
        b.classList.add('picked');
        $('rateHint').textContent = 'You rated ' + n + '/10';
      });
      scale.appendChild(b);
    }

    clearInterval(rateTimer);
    rateTimer = setInterval(() => {
      const left = Math.max(0, Math.ceil((rateDeadline - Date.now()) / 1000));
      setStatus('Rating: ' + left + 's left');
      if (left <= 0) clearInterval(rateTimer);
    }, 250);
  }

  // ---------- forms and buttons ----------
  $('joinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    window.AuxSounds.unlock();
    $('landingErr').textContent = '';
    const name = $('name').value.trim();
    const code = $('code').value.trim().toUpperCase();
    if (!name) return;
    connect(name, code);
  });

  $('quickBtn').addEventListener('click', () => {
    window.AuxSounds.unlock();
    $('landingErr').textContent = '';
    const name = $('name').value.trim();
    if (!name) {
      $('landingErr').textContent = 'Pick a display name first.';
      return;
    }
    connect(name, 'QUICK');
  });

  // ---------- clip preview with start-point slider ----------
  let previewPlayer = null;
  let previewVideoId = null;
  let durationTimer = null;

  function videoIdFromUrl(text) {
    const m = String(text).match(/(?:youtu\.be\/|[?&]v=|\/shorts\/|\/embed\/|\/live\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : null;
  }

  function fmtTime(sec) {
    const s = Math.floor(sec);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function setStartPoint(sec) {
    $('clipStart').value = sec;
    $('startLabel').textContent = fmtTime(sec);
    $('startSlider').value = sec;
    if (previewPlayer && previewPlayer.seekTo) previewPlayer.seekTo(sec, true);
  }

  function setupSlider(duration) {
    // The clip is 15 seconds, so the last start point leaves room for a full clip.
    const max = Math.max(0, Math.floor(duration) - CLIP_SECONDS);
    $('startSlider').max = max;
    setStartPoint(0);
    $('previewBox').classList.remove('hidden');
  }

  function watchDuration() {
    clearInterval(durationTimer);
    const began = Date.now();
    durationTimer = setInterval(() => {
      const d = previewPlayer && previewPlayer.getDuration ? previewPlayer.getDuration() : 0;
      if (d > 0) {
        clearInterval(durationTimer);
        setupSlider(d);
      } else if (Date.now() - began > 10000) {
        clearInterval(durationTimer);
        setupSlider(600);
      }
    }, 300);
  }

  function showPreview(videoId) {
    previewVideoId = videoId;
    $('clipErr').textContent = '';
    // Show the box before the player loads. A player inside a hidden box may never load.
    $('previewBox').classList.remove('hidden');
    const go = () => {
      if (!previewPlayer) {
        previewPlayer = new YT.Player('preview', {
          width: '100%',
          height: '100%',
          videoId,
          playerVars: { controls: 1, modestbranding: 1, rel: 0, playsinline: 1 },
          events: {
            onError: () => {
              $('clipErr').textContent = "This video can't be embedded, so it will be skipped. Try another link.";
            },
          },
        });
      } else {
        previewPlayer.cueVideoById(videoId);
      }
      watchDuration();
    };
    if (ytReady) go();
    else {
      setTimeout(() => {
        if (!ytReady) $('clipErr').textContent = "YouTube's player didn't load. Turn off your ad blocker for this site or try another browser.";
      }, 5000);
      setTimeout(() => showPreview(videoId), 300);
    }
  }

  $('clipUrl').addEventListener('input', () => {
    const id = videoIdFromUrl($('clipUrl').value);
    if (!id) {
      $('previewBox').classList.add('hidden');
      previewVideoId = null;
      return;
    }
    if (id !== previewVideoId) showPreview(id);
  });

  $('startSlider').addEventListener('input', (e) => {
    setStartPoint(Number(e.target.value));
  });

  $('clipForm').addEventListener('submit', (e) => {
    e.preventDefault();
    $('clipErr').textContent = '';
    const url = $('clipUrl').value.trim();
    if (!url) return;
    send({ t: 'clip', url, start: Number($('clipStart').value) || 0 });
    $('clipUrl').value = '';
    $('previewBox').classList.add('hidden');
    previewVideoId = null;
    setStartPoint(0);
  });

  $('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('chatInput').value.trim();
    if (!text) return;
    send({ t: 'chat', text });
    $('chatInput').value = '';
  });

  $('startBtn').addEventListener('click', () => send({ t: 'start' }));
  $('themeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const theme = $('themeInput').value.trim();
    if (theme) send({ t: 'set_theme', theme });
  });
  $('skipBtn').addEventListener('click', () => send({ t: 'skip_theme' }));

  // soundboard
  const soundsEl = $('sounds');
  for (const s of window.AuxSounds.list()) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = s.label;
    b.addEventListener('click', () => {
      b.disabled = true;
      setTimeout(() => (b.disabled = false), 2000);
      send({ t: 'sound', key: s.key });
    });
    soundsEl.appendChild(b);
  }
})();
