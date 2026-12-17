// Soundboard. Each entry is either a synthesized placeholder or an audio file.
// To add your own audio later: put the file in public/sounds/ and add
//   airhorn: { label: 'Airhorn', file: 'sounds/airhorn.mp3' }
// and add the same key to SOUND_KEYS in server.js.
(function () {
  let ctx = null;
  const audioCache = {};

  function getCtx() {
    if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function tone(startAt, from, to, dur, type, vol) {
    const c = getCtx();
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, startAt);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), startAt + dur);
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.exponentialRampToValueAtTime(vol, startAt + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
    osc.connect(gain).connect(c.destination);
    osc.start(startAt);
    osc.stop(startAt + dur + 0.05);
  }

  function noise(startAt, dur, vol, lowpass) {
    const c = getCtx();
    const len = Math.floor(c.sampleRate * dur);
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = c.createBufferSource();
    src.buffer = buf;
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = lowpass;
    const gain = c.createGain();
    gain.gain.setValueAtTime(vol, startAt);
    gain.gain.exponentialRampToValueAtTime(0.0001, startAt + dur);
    src.connect(filter).connect(gain).connect(c.destination);
    src.start(startAt);
  }

  const synths = {
    fart() {
      const t = getCtx().currentTime;
      tone(t, 85, 45, 0.9, 'sawtooth', 0.35);
      tone(t, 120, 60, 0.9, 'square', 0.08);
      noise(t, 0.9, 0.35, 260);
    },
    quack() {
      const t = getCtx().currentTime;
      tone(t, 760, 320, 0.22, 'sawtooth', 0.28);
      tone(t + 0.26, 700, 280, 0.28, 'sawtooth', 0.28);
    },
    laugh() {
      const t = getCtx().currentTime;
      for (let i = 0; i < 5; i++) {
        const s = t + i * 0.14;
        tone(s, 420 - i * 12, 250, 0.11, 'triangle', 0.3);
        noise(s, 0.05, 0.12, 2000);
      }
    },
  };

  const sounds = {
    fart: { label: 'Fart', file: 'sounds/fart.mp3' },
    quack: { label: 'Quack', file: 'sounds/quack.mp3' },
    laugh: { label: 'Laugh', file: 'sounds/laugh.mp3' },
    squeak: { label: 'Squeak', file: 'sounds/squeak.mp3' },
  };

  function play(key) {
    const s = sounds[key];
    if (!s) return;
    if (s.file) {
      let a = audioCache[key];
      if (!a) a = audioCache[key] = new Audio(s.file);
      a.currentTime = 0;
      a.play().catch(() => {});
      return;
    }
    if (s.synth && synths[s.synth]) synths[s.synth]();
  }

  window.AuxSounds = {
    list: () => Object.keys(sounds).map((k) => ({ key: k, label: sounds[k].label })),
    play,
    unlock: () => getCtx(),
  };
})();
