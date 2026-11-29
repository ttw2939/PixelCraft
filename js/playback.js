/* PixelCraft · playback
 * 动画播放：requestAnimationFrame + 时间累加器，只负责"显示哪一帧"，不修改帧数据。
 * 播放期间不改变 project.currentIndex，避免与编辑操作互相干扰。
 */
(function (PC) {
  'use strict';

  const STATUS = { IDLE: 'idle', PLAYING: 'playing', PAUSED: 'paused' };

  let status = STATUS.IDLE;
  let index = 0;     // 当前显示的帧索引
  let acc = 0;       // 时间累加器（毫秒）
  let lastTs = 0;    // 上一帧 rAF 时间戳
  let rafId = 0;     // rAF 句柄，保证同一时刻最多一个循环

  function cancelLoop() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
  }

  function renderAt(i) {
    const project = PC.state.project;
    if (!project) return;
    const frame = project.frames[i];
    if (frame) PC.renderer.render(frame);
  }

  function tick(ts) {
    rafId = 0;
    if (status !== STATUS.PLAYING) return;

    const project = PC.state.project;
    if (!project || !project.frames.length) {
      stop();
      return;
    }

    if (!lastTs) lastTs = ts;
    const fps = project.fps || 8;
    const interval = 1000 / fps;
    // 限制单次推进幅度：切回标签页时不会瞬间跳过大量帧
    const delta = Math.min(ts - lastTs, interval);
    lastTs = ts;
    acc += delta;

    let changed = false;
    while (acc >= interval) {
      acc -= interval;
      index = (index + 1) % project.frames.length;
      changed = true;
    }

    if (changed) {
      renderAt(index);
      if (PC.ui && PC.ui.onPlaybackFrame) PC.ui.onPlaybackFrame(index);
    }

    rafId = requestAnimationFrame(tick);
  }

  function start() {
    const project = PC.state.project;
    if (!project) return;
    if (status === STATUS.PLAYING) return;

    // 从当前编辑帧开始；暂停后继续时沿用暂停位置
    if (status === STATUS.IDLE) index = project.currentIndex;
    if (index >= project.frames.length) index = 0;

    status = STATUS.PLAYING;
    acc = 0;
    lastTs = 0;
    cancelLoop();
    rafId = requestAnimationFrame(tick);

    renderAt(index);
    if (PC.ui) PC.ui.refresh();
  }

  function pause() {
    if (status !== STATUS.PLAYING) return;
    cancelLoop();
    status = STATUS.PAUSED;
    // 把编辑目标对齐到当前显示帧，暂停后可以直接修改这一帧
    PC.state.setCurrent(index);
    renderAt(index);
    if (PC.ui) PC.ui.refresh();
  }

  /** 停止：回到第一帧并恢复编辑。 */
  function stop() {
    if (status === STATUS.IDLE) return;
    cancelLoop();
    status = STATUS.IDLE;
    index = 0;
    acc = 0;
    lastTs = 0;
    PC.state.setCurrent(0);
    renderAt(0);
    if (PC.ui) PC.ui.refresh();
  }

  /** 编辑操作前的静默退出：不回到第一帧，只解除播放锁定。 */
  function detach() {
    if (status === STATUS.IDLE) return;
    cancelLoop();
    status = STATUS.IDLE;
    index = 0;
    acc = 0;
    lastTs = 0;
    if (PC.ui) PC.ui.refresh();
  }

  function isPlaying() { return status === STATUS.PLAYING; }
  function isPaused() { return status === STATUS.PAUSED; }
  function isActive() { return status !== STATUS.IDLE; }
  function getIndex() { return index; }

  PC.playback = {
    start: start,
    pause: pause,
    stop: stop,
    detach: detach,
    isPlaying: isPlaying,
    isPaused: isPaused,
    isActive: isActive,
    getIndex: getIndex
  };
})(window.PC = window.PC || {});
