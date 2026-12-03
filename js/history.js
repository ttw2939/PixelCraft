/* PixelCraft · history
 * 按帧独立的撤销 / 重做历史。
 * 每条记录保存一份"操作前"或"操作后"的完整像素快照，不做增量差分，实现简单且不会串帧。
 */
(function (PC) {
  'use strict';

  const MAX_STEPS_PER_FRAME = 20;              // 单帧最多保留步数
  const MAX_TOTAL_BYTES = 32 * 1024 * 1024;    // 全局内存上限 32MB

  const histories = new Map();   // frameId -> { undo: Entry[], redo: Entry[] }
  let totalBytes = 0;
  let seq = 0;
  let pending = null;            // { frameId, pixels } 笔划开始时的快照

  function samePixels(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function makeEntry(pixels) {
    seq += 1;
    return { seq: seq, pixels: pixels };
  }

  function ensure(frameId) {
    let h = histories.get(frameId);
    if (!h) {
      h = { undo: [], redo: [] };
      histories.set(frameId, h);
    }
    return h;
  }

  function clearRedo(h) {
    h.redo.forEach(function (entry) { totalBytes -= entry.pixels.length; });
    h.redo.length = 0;
  }

  function pushUndo(frameId, pixels) {
    const h = ensure(frameId);
    clearRedo(h);
    h.undo.push(makeEntry(pixels));
    totalBytes += pixels.length;
    trim();
  }

  /** 超出单帧步数或全局内存上限时，丢弃最旧的撤销记录。 */
  function trim() {
    histories.forEach(function (h) {
      while (h.undo.length > MAX_STEPS_PER_FRAME) {
        const dropped = h.undo.shift();
        totalBytes -= dropped.pixels.length;
      }
    });

    while (totalBytes > MAX_TOTAL_BYTES) {
      let target = null;
      histories.forEach(function (h) {
        if (!h.undo.length) return;
        if (!target || h.undo[0].seq < target[0].seq) target = h.undo;
      });
      if (!target) break;
      const dropped = target.shift();
      totalBytes -= dropped.pixels.length;
    }
  }

  function notify() {
    if (PC.renderer) PC.renderer.render(PC.state.getFrame());
    if (PC.ui && PC.ui.refresh) PC.ui.refresh();
  }

  /** 笔划开始：记下当前帧像素。 */
  function beginStroke() {
    pending = null;
    const project = PC.state.project;
    const frame = PC.state.getFrame();
    if (!project || !frame) return;
    pending = { frameId: frame.id, pixels: new Uint8ClampedArray(frame.pixels) };
  }

  /** 放弃当前笔划：只清临时快照，不写入撤销栈。 */
  function cancelStroke() {
    pending = null;
  }

  /** 笔划结束：与快照不同才入栈，返回是否真的记录了一条历史。 */
  function commitStroke() {
    if (!pending) return false;
    const snapshot = pending;
    pending = null;

    const project = PC.state.project;
    if (!project) return false;
    const frame = project.frames.filter(function (f) { return f.id === snapshot.frameId; })[0];
    if (!frame) return false;
    if (samePixels(frame.pixels, snapshot.pixels)) return false;

    pushUndo(snapshot.frameId, snapshot.pixels);
    return true;
  }

  function currentHistory() {
    const frame = PC.state.getFrame();
    if (!frame) return null;
    return histories.get(frame.id) || null;
  }

  function canUndo() {
    const h = currentHistory();
    return !!(h && h.undo.length);
  }

  function canRedo() {
    const h = currentHistory();
    return !!(h && h.redo.length);
  }

  function undo() {
    if (PC.playback && PC.playback.isPlaying()) return false;
    const frame = PC.state.getFrame();
    if (!frame) return false;
    const h = histories.get(frame.id);
    if (!h || !h.undo.length) return false;

    const entry = h.undo.pop();
    totalBytes -= entry.pixels.length;

    h.redo.push(makeEntry(new Uint8ClampedArray(frame.pixels)));
    totalBytes += frame.pixels.length;

    frame.pixels.set(entry.pixels);
    if (PC.state && PC.state.markDirty) PC.state.markDirty();
    notify();
    return true;
  }

  function redo() {
    if (PC.playback && PC.playback.isPlaying()) return false;
    const frame = PC.state.getFrame();
    if (!frame) return false;
    const h = histories.get(frame.id);
    if (!h || !h.redo.length) return false;

    const entry = h.redo.pop();
    totalBytes -= entry.pixels.length;

    h.undo.push(makeEntry(new Uint8ClampedArray(frame.pixels)));
    totalBytes += frame.pixels.length;

    frame.pixels.set(entry.pixels);
    if (PC.state && PC.state.markDirty) PC.state.markDirty();
    notify();
    return true;
  }

  /** 删除帧时同步清理该帧的历史，避免内存泄漏。 */
  function clearFrame(frameId) {
    const h = histories.get(frameId);
    if (!h) return;
    h.undo.forEach(function (e) { totalBytes -= e.pixels.length; });
    h.redo.forEach(function (e) { totalBytes -= e.pixels.length; });
    histories.delete(frameId);
  }

  /** 新建作品时清空全部历史。 */
  function clearAll() {
    histories.clear();
    totalBytes = 0;
    pending = null;
  }

  function getStats() {
    let steps = 0;
    histories.forEach(function (h) { steps += h.undo.length + h.redo.length; });
    return { frames: histories.size, steps: steps, bytes: totalBytes };
  }

  PC.history = {
    beginStroke: beginStroke,
    commitStroke: commitStroke,
    cancelStroke: cancelStroke,
    undo: undo,
    redo: redo,
    canUndo: canUndo,
    canRedo: canRedo,
    clearFrame: clearFrame,
    clearAll: clearAll,
    getStats: getStats
  };
})(window.PC = window.PC || {});
