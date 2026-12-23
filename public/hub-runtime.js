// MYGameHub Universal Game Runtime: Audio Auto-Unlock + Audio-Reactive Dual-Rumble
(function () {
  'use strict';
  if (window.__MYGAMEHUB_RUNTIME__) return;
  window.__MYGAMEHUB_RUNTIME__ = true;

  const contexts = new Set();
  const analysers = new Map(); // AudioContext -> { analyser, data, avgBass, avgMid }
  let lastRumbleTs = 0;

  function isRumbleEnabled() {
    try { return localStorage.getItem('arcade_hub_rumble') !== '0'; } catch { return true; }
  }

  function triggerRumble(strong = 0.65, weak = 0.45, duration = 140) {
    if (!isRumbleEnabled()) return;
    const now = performance.now();
    if (now - lastRumbleTs < 65) return;
    lastRumbleTs = now;
    try {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      for (const p of pads) {
        if (!p || !p.connected) continue;
        if (p.vibrationActuator && typeof p.vibrationActuator.playEffect === 'function') {
          p.vibrationActuator.playEffect('dual-rumble', {
            startDelay: 0,
            duration: Math.max(40, Math.min(450, Math.round(duration))),
            weakMagnitude: Math.max(0, Math.min(1, weak)),
            strongMagnitude: Math.max(0, Math.min(1, strong))
          }).catch(() => {});
        } else if (p.hapticActuators && p.hapticActuators[0] && typeof p.hapticActuators[0].pulse === 'function') {
          p.hapticActuators[0].pulse(Math.max(strong, weak), Math.round(duration)).catch(() => {});
        }
      }
    } catch {}
  }

  window.hubRumble = triggerRumble;

  function notifyAudioState() {
    if (!window.parent || window.parent === window) return;
    let anySuspended = false;
    let anyRunning = false;
    contexts.forEach((c) => {
      if (c.state === 'suspended') anySuspended = true;
      else if (c.state === 'running') anyRunning = true;
    });
    try {
      window.parent.postMessage({
        type: anySuspended && !anyRunning ? 'HUB_AUDIO_SUSPENDED' : 'HUB_AUDIO_RUNNING'
      }, '*');
    } catch {}
  }

  function unlockAllAudio() {
    contexts.forEach((ctx) => {
      try {
        if (ctx && ctx.state === 'suspended') {
          ctx.resume().then(notifyAudioState).catch(() => {});
        }
      } catch {}
    });
  }

  function attachAnalyser(ctx) {
    if (!ctx || analysers.has(ctx)) return;
    try {
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.35;
      analysers.set(ctx, {
        analyser,
        data: new Uint8Array(analyser.frequencyBinCount),
        avgBass: 18,
        avgMid: 18
      });
    } catch {}
  }

  // Wrap AudioContext / webkitAudioContext before game scripts run
  const OrigAC = window.AudioContext || window.webkitAudioContext;
  if (OrigAC) {
    const WrappedAC = function (...args) {
      const ctx = new OrigAC(...args);
      contexts.add(ctx);
      attachAnalyser(ctx);
      try {
        ctx.addEventListener('statechange', notifyAudioState);
        if (ctx.state === 'suspended') {
          ctx.resume().then(notifyAudioState).catch(notifyAudioState);
        } else {
          notifyAudioState();
        }
      } catch {}
      return ctx;
    };
    WrappedAC.prototype = OrigAC.prototype;
    Object.setPrototypeOf(WrappedAC, OrigAC);
    if (window.AudioContext) window.AudioContext = WrappedAC;
    if (window.webkitAudioContext) window.webkitAudioContext = WrappedAC;

    // Passively tap nodes connected to ctx.destination so explosions & hits trigger gamepad rumble
    const origConnect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (dest, ...rest) {
      const res = origConnect.call(this, dest, ...rest);
      try {
        if (dest && this.context && dest === this.context.destination) {
          const entry = analysers.get(this.context);
          if (entry && this !== entry.analyser) {
            origConnect.call(this, entry.analyser);
          }
        }
      } catch {}
      return res;
    };
  }

  // Unlock audio on any user gesture inside game or message from Hub
  ['pointerdown', 'keydown', 'touchstart', 'click'].forEach((ev) => {
    window.addEventListener(ev, unlockAllAudio, { capture: true, passive: true });
  });
  window.addEventListener('message', (e) => {
    if (!e || !e.data) return;
    if (e.data.type === 'HUB_UNLOCK_AUDIO') unlockAllAudio();
    if (e.data.type === 'HUB_TEST_RUMBLE') triggerRumble(0.85, 0.7, 220);
  });

  // Real-time audio-reactive rumble detector (explosions = heavy bass spike; hits/shots = sharp transient)
  setInterval(() => {
    if (!isRumbleEnabled()) return;
    analysers.forEach((entry, ctx) => {
      if (!ctx || ctx.state !== 'running') return;
      try {
        entry.analyser.getByteFrequencyData(entry.data);
        const d = entry.data;
        // Bins 0..5 (~0-900Hz bass/explosions), Bins 6..24 (~mid impacts/shots)
        let bass = 0;
        for (let i = 0; i <= 5; i++) bass += d[i];
        bass /= 6;
        let mid = 0;
        for (let i = 6; i <= 22; i++) mid += d[i];
        mid /= 17;

        const bassJump = bass - entry.avgBass;
        const midJump = mid - entry.avgMid;

        // Smooth adaptive baseline so steady engine hum doesn't continuously vibrate
        entry.avgBass = entry.avgBass * 0.88 + bass * 0.12;
        entry.avgMid = entry.avgMid * 0.88 + mid * 0.12;

        if (bass > 105 && bassJump > 26) {
          // Big explosion / heavy collision
          const mag = Math.min(1, 0.55 + (bassJump / 95));
          triggerRumble(mag, mag * 0.72, 190 + Math.min(130, bassJump * 1.4));
        } else if ((bass > 72 && bassJump > 18) || (mid > 78 && midJump > 24)) {
          // Impact / hit / gunshot / bump
          const mag = Math.min(0.8, 0.32 + (Math.max(bassJump, midJump) / 100));
          triggerRumble(mag * 0.75, mag, 85 + Math.min(60, midJump));
        }
      } catch {}
    });
  }, 32);
})();
