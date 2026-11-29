/* PixelCraft Studio · 开场动画控制
 * 仅在本浏览会话首次进入时播放；跳过或播完后写入 sessionStorage。
 * 首页与编辑器由 main.js 正常初始化，覆盖层只负责遮挡与淡出。
 */
(function () {
  'use strict';

  const STORAGE_KEY = 'pixelcraft:splash:v1';
  const SOUND_KEY = 'pixelcraft:splash:sound:v1';
  const TOTAL_MS = 2400;   // 播放时长（含 Logo / 进度条）
  const EXIT_MS = 420;     // 淡出时长
  const FAILSAFE_MS = 4000;
  const MASTER_LEVEL = 0.9; // 音效总增益（配合压缩器，避免削波）

  const splash = document.getElementById('splash');
  if (!splash) return;

  const skipBtn = document.getElementById('splash-skip');
  const particles = document.getElementById('splash-particles');
  const logo = document.getElementById('splash-logo');

  let finished = false;
  let exitTimer = 0;
  let sound = null;

  function markSeen() {
    try {
      sessionStorage.setItem(STORAGE_KEY, '1');
    } catch (err) { /* 隐私模式下忽略 */ }
  }

  function hasSeen() {
    try {
      return sessionStorage.getItem(STORAGE_KEY) === '1';
    } catch (err) {
      return false;
    }
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function removeOverlay() {
    window.clearTimeout(exitTimer);
    splash.hidden = true;
    splash.classList.remove('is-leaving');
    document.body.classList.remove('is-splashing');
    document.removeEventListener('keydown', onKeyDown);
    if (sound) sound.dispose();
  }

  function finish(instant) {
    if (finished) return;
    finished = true;
    if (sound) sound.stopAll();
    markSeen();
    if (instant) {
      removeOverlay();
      return;
    }
    splash.classList.add('is-leaving');
    exitTimer = window.setTimeout(removeOverlay, EXIT_MS);
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') finish(false);
  }

  /** 5×5 像素 "P"，逐块拼入；右上两格用青色点缀。 */
  function buildLogo() {
    const rows = ['11111', '10001', '11111', '10000', '10000'];
    let index = 0;

    rows.forEach(function (row, r) {
      for (let c = 0; c < row.length; c++) {
        const cell = document.createElement('span');
        cell.className = 'splash-cell';

        if (row.charAt(c) === '1') {
          if ((r === 1 && c === 4) || (r === 2 && c === 4)) {
            cell.classList.add('is-cyan');
          }
          cell.style.setProperty('--d', (120 + index * 45) + 'ms');
          index += 1;
        } else {
          cell.classList.add('is-empty');
        }

        logo.appendChild(cell);
      }
    });
  }

  function buildParticles() {
    const colors = ['#8b5cf6', '#22d3ee', '#8b5cf6', '#5eead4'];
    for (let i = 0; i < 18; i++) {
      const dot = document.createElement('span');
      dot.className = 'splash-particle';
      const size = 3 + (i % 4);
      dot.style.width = size + 'px';
      dot.style.height = size + 'px';
      dot.style.left = ((i * 37) % 96 + 2) + '%';
      dot.style.top = ((i * 53) % 88 + 4) + '%';
      dot.style.background = colors[i % colors.length];
      dot.style.animationDelay = (i * 55) + 'ms';
      dot.style.animationDuration = (1200 + (i % 5) * 200) + 'ms';
      particles.appendChild(dot);
    }
  }

  /**
   * 开场音效：原生 Web Audio 实时合成，无外部资源。
   * 默认开启；遵循自动播放策略，首次用户交互后才创建/恢复音频上下文。
   */
  function createSoundSystem() {
    const btn = document.getElementById('splash-sound');
    const promptBtn = document.getElementById('splash-audio-prompt');
    let ctx = null;
    let master = null;
    let enabled = readSoundPref();
    let supported = !!(window.AudioContext || window.webkitAudioContext);
    let disposed = false;
    const timers = [];
    const voices = [];

    function tag(state) {
      splash.dataset.audio = state;
    }

    function updateButton() {
      if (!btn) return;
      btn.classList.toggle('is-on', enabled);
      btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
      btn.disabled = !supported;
      btn.setAttribute('aria-disabled', supported ? 'false' : 'true');
      const label = !supported ? '当前浏览器不支持音效' : (enabled ? '关闭音效' : '开启音效');
      btn.setAttribute('aria-label', label);
      btn.title = label;
      if (!supported) tag('unsupported');
    }

    function showPrompt() {
      if (!promptBtn || disposed || !enabled) return;
      promptBtn.hidden = false;
      tag('blocked');
    }

    function hidePrompt() {
      if (!promptBtn) return;
      promptBtn.hidden = true;
    }

    function ensureContext() {
      if (ctx || disposed || !supported) return ctx;
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) {
        supported = false;
        updateButton();
        return null;
      }
      try {
        ctx = new AudioCtor();
        master = ctx.createGain();
        master.gain.value = 0.0001;
        // 总增益后接压缩器，给多声部 8-bit 音效留足响度，同时抑制峰值避免削波
        let limiter = null;
        try {
          limiter = ctx.createDynamicsCompressor ? ctx.createDynamicsCompressor() : null;
        } catch (err) {
          limiter = null;
        }
        if (limiter) {
          limiter.threshold.value = -10;
          limiter.knee.value = 8;
          limiter.ratio.value = 6;
          limiter.attack.value = 0.003;
          limiter.release.value = 0.25;
          master.connect(limiter);
          limiter.connect(ctx.destination);
        } else {
          master.connect(ctx.destination);
        }
        ctx.addEventListener('statechange', function () {
          if (!ctx || disposed) return;
          if (!enabled) {
            tag('off');
            return;
          }
          if (ctx.state === 'running') {
            hidePrompt();
            tag('running');
          } else {
            tag('on');
          }
        });
      } catch (err) {
        ctx = null;
        master = null;
        supported = false;
        updateButton();
        return null;
      }
      return ctx;
    }

    function rampMaster(target, seconds) {
      if (!ctx || !master) return;
      const now = ctx.currentTime;
      const from = Math.max(master.gain.value || 0.0001, 0.0001);
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(from, now);
      master.gain.exponentialRampToValueAtTime(Math.max(target, 0.0001), now + seconds);
    }

    function canPlay() {
      return !disposed && enabled && !!ctx && ctx.state === 'running';
    }

    /** 单音：短促音符，使用包络避免爆音；可选低通柔化方波高频。 */
    function tone(freq, offset, duration, options) {
      if (!canPlay()) return;
      const opts = options || {};
      const start = ctx.currentTime + Math.max(0, offset);
      const attack = opts.attack || 0.008;
      const release = opts.release != null
        ? Math.min(duration, opts.release)
        : Math.min(duration, 0.12);
      const peak = opts.peak || 0.05;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const nodes = [osc, gain];

      osc.type = opts.type || 'sine';
      osc.frequency.setValueAtTime(freq, start);
      if (opts.to) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(opts.to, 1), start + duration);
      }

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak, start + attack);
      gain.gain.setValueAtTime(peak, Math.max(start + attack, start + duration - release));
      gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

      if (opts.filter) {
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(Math.max(opts.filter, 200), start);
        filter.Q.value = opts.q != null ? opts.q : 0.7;
        osc.connect(filter);
        filter.connect(gain);
        nodes.push(filter);
      } else {
        osc.connect(gain);
      }
      gain.connect(master);
      osc.start(start);
      osc.stop(start + duration + 0.03);

      const voice = { osc: osc, gain: gain };
      voices.push(voice);
      osc.onended = function () {
        const index = voices.indexOf(voice);
        if (index >= 0) voices.splice(index, 1);
        nodes.forEach(function (node) {
          try { node.disconnect(); } catch (err) {}
        });
      };
    }

    /** 8-bit 旋律音：方波主音 + 低八度三角波补厚度，低通收敛高频。 */
    function leadNote(freq, offset, duration, peak) {
      tone(freq, offset, duration, {
        type: 'square',
        attack: 0.005,
        release: Math.min(0.09, duration * 0.65),
        peak: peak,
        filter: 4200
      });
      tone(freq / 2, offset + 0.004, duration, {
        type: 'triangle',
        attack: 0.008,
        release: Math.min(0.12, duration * 0.7),
        peak: peak * 0.34
      });
    }

    /** 第一、二段：低音铺底 + 逐渐上升的 8-bit 主旋律。 */
    function cueStartup() {
      // 柔和低音铺底（A2 / E2）与一层轻和声
      tone(110, 0, 0.55, { type: 'triangle', attack: 0.04, release: 0.32, peak: 0.085 });
      tone(82.41, 0.18, 0.5, { type: 'triangle', attack: 0.05, release: 0.3, peak: 0.07 });
      tone(329.63, 0.06, 0.42, { type: 'sine', attack: 0.08, release: 0.26, peak: 0.026 });

      // 旋律主体：C 大调上行，音符之间错开 ~130ms
      const melody = [
        [523.25, 0.46, 0.13],
        [659.25, 0.59, 0.13],
        [783.99, 0.72, 0.13],
        [880.00, 0.85, 0.13],
        [783.99, 0.98, 0.11],
        [1046.50, 1.11, 0.15],
        [1174.66, 1.25, 0.13],
        [1318.51, 1.38, 0.16]
      ];
      melody.forEach(function (note) {
        leadNote(note[0], note[1], note[2], 0.052);
      });
    }

    /** Logo 像素块拼接时的清脆短音。 */
    function cueCell(index) {
      const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5];
      tone(scale[index % scale.length], 0, 0.045, {
        type: 'square',
        attack: 0.004,
        release: 0.03,
        peak: 0.018,
        filter: 5000
      });
    }

    /** 第三段：清脆高音点缀、确认和弦与自然衰减余韵。 */
    function cueConfirm() {
      tone(1318.51, 0.06, 0.14, { type: 'triangle', attack: 0.005, release: 0.1, peak: 0.034 });
      tone(1567.98, 0.14, 0.14, { type: 'triangle', attack: 0.005, release: 0.1, peak: 0.032 });
      tone(2093.00, 0.22, 0.18, { type: 'sine', attack: 0.004, release: 0.14, peak: 0.03 });

      // 柔和的确认和弦
      [523.25, 659.25, 783.99].forEach(function (freq, index) {
        tone(freq, 0.30 + index * 0.015, 0.52, {
          type: 'sine', attack: 0.06, release: 0.32, peak: 0.028
        });
      });

      // 尾音：高音与低音同时自然衰减
      tone(1046.50, 0.45, 0.72, { type: 'sine', attack: 0.02, release: 0.6, peak: 0.036 });
      tone(783.99, 0.52, 0.62, { type: 'triangle', attack: 0.02, release: 0.5, peak: 0.022 });
      tone(130.81, 0.40, 0.55, { type: 'triangle', attack: 0.05, release: 0.4, peak: 0.03 });
    }

    function cueToggleOn() {
      tone(660, 0, 0.09, { type: 'triangle', peak: 0.024 });
      tone(880, 0.06, 0.1, { type: 'triangle', peak: 0.02 });
    }

    function stopVoices() {
      if (!ctx || !voices.length) {
        voices.length = 0;
        return;
      }
      const now = ctx.currentTime;
      voices.slice().forEach(function (voice) {
        try {
          voice.gain.gain.cancelScheduledValues(now);
          voice.gain.gain.setValueAtTime(Math.max(voice.gain.gain.value || 0.0001, 0.0001), now);
          voice.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.03);
        } catch (err) {}
        try { voice.osc.stop(now + 0.04); } catch (err) {}
      });
      voices.length = 0;
    }

    function stopAll() {
      while (timers.length) window.clearTimeout(timers.pop());
      hidePrompt();
      stopVoices();
      if (ctx && master) {
        rampMaster(0.0001, 0.02);
        tag(enabled ? 'on' : 'off');
      }
    }

    function dispose() {
      if (disposed) return;
      stopAll();
      disposed = true;
      hidePrompt();
      if (btn) btn.removeEventListener('click', onToggle);
      if (promptBtn) promptBtn.removeEventListener('click', onPromptClick);
      const old = ctx;
      ctx = null;
      master = null;
      tag('off');
      if (old) {
        window.setTimeout(function () {
          try {
            if (old.state !== 'closed') old.close();
          } catch (err) {}
        }, 80);
      }
    }

    function unlock(playFeedback) {
      if (disposed || !enabled) return;
      const audio = ensureContext();
      if (!audio) return;

      function start() {
        if (disposed || !enabled) return;
        hidePrompt();
        tag('running');
        rampMaster(MASTER_LEVEL, 0.08);
        if (playFeedback) cueToggleOn();
      }

      if (audio.state === 'running') {
        start();
        return;
      }
      tag('on');
      let resumed = null;
      try { resumed = audio.resume(); } catch (err) { resumed = null; }
      if (resumed && typeof resumed.then === 'function') {
        resumed.then(start).catch(function () {
          tag(enabled ? 'on' : 'off');
        });
      } else {
        start();
      }
    }

    /** 页面加载后主动尝试自动播放；被拒绝时展示醒目的开启按钮。 */
    function attemptAutoplay() {
      if (!enabled || disposed) return;
      const audio = ensureContext();
      if (!audio) return;

      if (audio.state === 'running') {
        hidePrompt();
        tag('running');
        rampMaster(MASTER_LEVEL, 0.08);
        return;
      }

      tag('on');
      let settled = false;

      function blocked() {
        if (settled || disposed || !enabled) return;
        settled = true;
        if (audio.state !== 'running') showPrompt();
      }

      try {
        const resumed = audio.resume();
        if (resumed && typeof resumed.then === 'function') {
          resumed.then(function () {
            settled = true;
            if (audio.state === 'running') {
              hidePrompt();
              tag('running');
              rampMaster(MASTER_LEVEL, 0.08);
            } else {
              showPrompt();
            }
          }).catch(blocked);
        } else {
          blocked();
        }
      } catch (err) {
        blocked();
      }

      // 部分浏览器的 resume() Promise 会一直挂起，用超时兜底提示，且不影响动画
      timers.push(window.setTimeout(function () {
        if (!settled || audio.state !== 'running') showPrompt();
      }, 480));
    }

    function onPromptClick(event) {
      event.preventDefault();
      event.stopPropagation();
      hidePrompt();
      unlock(true);
    }

    function onToggle(event) {
      event.preventDefault();
      event.stopPropagation();
      if (!supported) return;

      if (enabled) {
        enabled = false;
        saveSoundPref(false);
        hidePrompt();
        stopVoices();
        if (ctx && master) rampMaster(0.0001, 0.02);
        tag('off');
        updateButton();
        return;
      }

      enabled = true;
      saveSoundPref(true);
      hidePrompt();
      updateButton();
      unlock(true);
    }

    /** 与 buildLogo 的 --d 延迟对齐，保证音画同步。 */
    function schedule() {
      timers.push(window.setTimeout(cueStartup, 90));
      const cells = logo ? logo.querySelectorAll('.splash-cell:not(.is-empty)') : [];
      let lastDelay = 0;
      Array.prototype.forEach.call(cells, function (cell, index) {
        const raw = parseFloat(cell.style.getPropertyValue('--d')) || (120 + index * 45);
        const delay = raw + 35;
        if (delay > lastDelay) lastDelay = delay;
        timers.push(window.setTimeout(function () { cueCell(index); }, delay));
      });
      timers.push(window.setTimeout(cueConfirm, lastDelay + 330));
    }

    function setup() {
      if (!btn) return;
      updateButton();
      if (supported) tag(enabled ? 'on' : 'off');
      btn.addEventListener('click', onToggle);
      if (promptBtn) promptBtn.addEventListener('click', onPromptClick);
      schedule();
      if (enabled) attemptAutoplay();
    }

    return { setup: setup, stopAll: stopAll, dispose: dispose };
  }

  function readSoundPref() {
    try {
      // 默认开启；只有用户手动关闭过（存为 '0'）才静音
      return localStorage.getItem(SOUND_KEY) !== '0';
    } catch (err) {
      return true;
    }
  }

  function saveSoundPref(on) {
    try {
      localStorage.setItem(SOUND_KEY, on ? '1' : '0');
    } catch (err) { /* 隐私模式下忽略 */ }
  }

  // 已经看过（同会话），或系统要求减少动态效果：直接进入首页
  if (hasSeen() || prefersReducedMotion()) {
    markSeen();
    removeOverlay();
    return;
  }

  document.body.classList.add('is-splashing');
  buildLogo();
  buildParticles();
  sound = createSoundSystem();
  sound.setup();

  skipBtn.addEventListener('click', function () {
    finish(false);
  });
  document.addEventListener('keydown', onKeyDown);

  window.setTimeout(function () {
    finish(false);
  }, TOTAL_MS);

  // 兜底：任何异常都不允许开场页一直停留
  window.setTimeout(function () {
    if (!splash.hidden) removeOverlay();
  }, FAILSAFE_MS);
})();
