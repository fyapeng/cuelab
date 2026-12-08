// Web Audio API 物理音效合成器：无需外部音频文件，按碰撞法向速度实时调制音色与音量。

export function createSoundEngine() {
  let ctx = null;
  let noiseBuf = null;
  let muted = false;
  let lastBallHitTime = 0;

  function ensure() {
    if (muted) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (!noiseBuf) {
      const len = Math.floor(ctx.sampleRate * 0.25);
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    return ctx;
  }

  return {
    unlock() {
      ensure();
    },
    setMuted(v) {
      muted = !!v;
    },
    isMuted() {
      return muted;
    },
    cueStrike(speed, miscue = false) {
      const ac = ensure();
      if (!ac) return;
      const now = ac.currentTime;
      const gainVal = Math.min(0.65, 0.14 + speed * 0.08);

      // 杆头击球瞬态：清脆木质/皮头声（滑杆时偏高频刮擦）
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = miscue ? 'sawtooth' : 'triangle';
      osc.frequency.setValueAtTime(miscue ? 1350 : 520, now);
      osc.frequency.exponentialRampToValueAtTime(miscue ? 420 : 125, now + 0.048);
      gain.gain.setValueAtTime(gainVal, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);
      osc.connect(gain).connect(ac.destination);
      osc.start(now);
      osc.stop(now + 0.06);

      const src = ac.createBufferSource();
      src.buffer = noiseBuf;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = miscue ? 2600 : 1200;
      bp.Q.value = 1.6;
      const ng = ac.createGain();
      ng.gain.setValueAtTime(gainVal * 0.45, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
      src.connect(bp).connect(ng).connect(ac.destination);
      src.start(now);
      src.stop(now + 0.035);
    },
    ballHit(speed) {
      const ac = ensure();
      if (!ac) return;
      const now = ac.currentTime;
      // 开球堆球密集连撞时做 6ms 节流，防止多音叠加刺耳削波
      if (now - lastBallHitTime < 0.006) return;
      lastBallHitTime = now;

      const amp = Math.min(0.75, Math.max(0.03, speed * 0.17));
      const jitter = 0.94 + Math.random() * 0.12;

      // 1. 酚醛树脂球实心撞击低中频体量感（去除了 4kHz 刺耳高频）
      const bodyOsc = ac.createOscillator();
      const bodyGain = ac.createGain();
      bodyOsc.type = 'triangle';
      bodyOsc.frequency.setValueAtTime(980 * jitter, now);
      bodyOsc.frequency.exponentialRampToValueAtTime(420 * jitter, now + 0.022);
      bodyGain.gain.setValueAtTime(amp * 0.55, now);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.024);
      bodyOsc.connect(bodyGain).connect(ac.destination);
      bodyOsc.start(now);
      bodyOsc.stop(now + 0.028);

      // 2. 干脆厚实的硬质碰撞瞬态（带通 + 低通滤波，消除金属尖锐感）
      const src = ac.createBufferSource();
      src.buffer = noiseBuf;
      const bp = ac.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1750 * jitter;
      bp.Q.value = 2.0;
      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 3100;
      const ng = ac.createGain();
      ng.gain.setValueAtTime(amp * 0.65, now);
      ng.gain.exponentialRampToValueAtTime(0.001, now + 0.016);
      src.connect(bp).connect(lp).connect(ng).connect(ac.destination);
      src.start(now);
      src.stop(now + 0.02);

      // 3. 轻微瓷感收尾点缀
      const clickOsc = ac.createOscillator();
      const clickGain = ac.createGain();
      clickOsc.type = 'sine';
      clickOsc.frequency.setValueAtTime(1950 * jitter, now);
      clickOsc.frequency.exponentialRampToValueAtTime(1100, now + 0.012);
      clickGain.gain.setValueAtTime(amp * 0.22, now);
      clickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.013);
      clickOsc.connect(clickGain).connect(ac.destination);
      clickOsc.start(now);
      clickOsc.stop(now + 0.016);
    },
    cushionHit(speed) {
      const ac = ensure();
      if (!ac) return;
      const now = ac.currentTime;
      const amp = Math.min(0.55, Math.max(0.02, speed * 0.12));

      const osc = ac.createOscillator();
      const g = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(165, now);
      osc.frequency.exponentialRampToValueAtTime(58, now + 0.085);
      g.gain.setValueAtTime(amp, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.connect(g).connect(ac.destination);
      osc.start(now);
      osc.stop(now + 0.095);
    },
    pocketDrop() {
      const ac = ensure();
      if (!ac) return;
      const now = ac.currentTime;
      for (const [delay, f0, f1, amp] of [[0, 230, 85, 0.34], [0.065, 190, 75, 0.22], [0.13, 155, 68, 0.12]]) {
        const t = now + delay;
        const osc = ac.createOscillator();
        const g = ac.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f0, t);
        osc.frequency.exponentialRampToValueAtTime(f1, t + 0.07);
        g.gain.setValueAtTime(amp, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.075);
        osc.connect(g).connect(ac.destination);
        osc.start(t);
        osc.stop(t + 0.08);
      }
    },
  };
}
