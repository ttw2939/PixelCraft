/* PixelCraft Studio · 作品详情与独立动画预览
 * 预览使用 storage.loadWork 读出的只读副本，拥有自己的 rAF 循环，
 * 不引用 PC.playback，也不修改 PC.state.project。
 */
(function (PC) {
  'use strict';

  const els = {};
  let player = null;
  let activeId = null;
  let activeMeta = null;

  function byId(id) {
    return document.getElementById(id);
  }

  function formatTime(value) {
    if (!value) return '—';
    const date = new Date(value);
    const pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
      ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  /* ============ 独立播放器（与编辑器 playback 完全无关） ============ */

  function createPlayer() {
    const canvas = byId('detail-canvas');
    const ctx = canvas.getContext('2d');

    let frames = [];
    let width = 0;
    let height = 0;
    let fps = 8;
    let index = 0;
    let rafId = 0;
    let lastTs = 0;
    let acc = 0;
    let playing = false;
    let loop = true;

    function updateBadge() {
      els.badge.textContent = (frames.length ? index + 1 : 0) + ' / ' + frames.length;
    }

    function paint() {
      if (!frames.length) return;
      ctx.putImageData(new ImageData(frames[index], width, height), 0, 0);
      updateBadge();
    }

    function syncButtons() {
      const single = frames.length <= 1;
      els.play.disabled = single || playing;
      els.pause.disabled = !playing;
      els.restart.disabled = single;
      els.loop.disabled = single;
    }

    function cancel() {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = 0;
      lastTs = 0;
      acc = 0;
    }

    /** 返回 false 表示已停止（非循环到末尾）。 */
    function advance() {
      if (index + 1 < frames.length) {
        index += 1;
        paint();
        return true;
      }
      if (loop) {
        index = 0;
        paint();
        return true;
      }
      playing = false;
      cancel();
      syncButtons();
      return false;
    }

    function tick(ts) {
      if (!playing) return;

      if (!lastTs) lastTs = ts;
      let delta = ts - lastTs;
      lastTs = ts;

      const interval = 1000 / Math.max(1, Math.min(24, fps));
      if (delta > interval * 3) delta = interval; // 切换标签页回来时不快进
      acc += delta;

      let steps = 0;
      while (acc >= interval && steps < 4) {
        acc -= interval;
        steps += 1;
        if (!advance()) break;
      }

      if (!playing) {
        rafId = 0;
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    }

    function play() {
      if (!frames.length || playing || frames.length === 1) return;
      if (!loop && index >= frames.length - 1) {
        index = 0;
        paint();
      }
      playing = true;
      lastTs = 0;
      acc = 0;
      syncButtons();
      rafId = window.requestAnimationFrame(tick);
    }

    function pause() {
      if (!playing) return;
      playing = false;
      cancel();
      syncButtons();
    }

    function restart() {
      if (!frames.length) return;
      index = 0;
      paint();
      if (frames.length > 1) play();
      else syncButtons();
    }

    function setProject(project) {
      pause();
      frames = project.frames.map(function (frame) { return frame.pixels; });
      width = project.width;
      height = project.height;
      fps = project.fps;
      index = 0;

      canvas.width = width;
      canvas.height = height;
      ctx.imageSmoothingEnabled = false;

      // 整数倍放大，保持像素边缘清晰；高度由宽高比自动推导，窄窗口下等比缩小
      const scale = Math.max(1, Math.floor(Math.min(480 / width, 420 / height)));
      canvas.style.width = (width * scale) + 'px';
      canvas.style.height = 'auto';

      paint();
      syncButtons();
    }

    function destroy() {
      playing = false;
      cancel();
      frames = [];
      width = 0;
      height = 0;
      index = 0;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      updateBadge();
    }

    return {
      setProject: setProject,
      play: play,
      pause: pause,
      restart: restart,
      destroy: destroy,
      isPlaying: function () { return playing; },
      hasFrames: function () { return frames.length > 0; },
      setLoop: function (value) {
        loop = !!value;
        syncButtons();
      }
    };
  }

  /* ============ 详情视图 ============ */

  function showError(message) {
    els.content.hidden = true;
    els.error.hidden = false;
    els.errorMsg.textContent = message || '作品数据不存在或已损坏。';
    els.fav.disabled = true;
    els.edit.disabled = true;
    els.name.textContent = '—';
  }

  function fillView(meta, project) {
    els.error.hidden = true;
    els.content.hidden = false;

    els.name.textContent = project.name;
    els.size.textContent = project.width + ' × ' + project.height;
    els.frames.textContent = project.frames.length + ' 帧';
    els.fpsValue.textContent = project.fps + ' FPS';
    els.fps.textContent = project.fps + ' FPS';
    els.updated.textContent = meta ? formatTime(meta.updatedAt) : '—';

    const favorite = !!(meta && meta.favorite);
    els.favState.textContent = favorite ? '已收藏' : '未收藏';
    els.fav.textContent = favorite ? '★ 已收藏' : '☆ 收藏';
    els.fav.setAttribute('aria-pressed', favorite ? 'true' : 'false');
    els.fav.classList.toggle('is-on', favorite);
    els.fav.disabled = false;
    els.edit.disabled = false;
  }

  function open(id) {
    if (!id) return;

    activeId = id;
    activeMeta = PC.storage.listWorks().filter(function (work) {
      return work.id === id;
    })[0] || null;

    const result = PC.storage.loadWork(id);
    if (!result.ok) {
      player.destroy();
      showError(result.error);
    } else {
      fillView(activeMeta, result.project);
      player.setProject(result.project);
    }

    PC.studio.showView('detail');
  }

  function toggleFavorite() {
    if (!activeId) return;
    const next = !(activeMeta && activeMeta.favorite);
    const result = PC.storage.setFavorite(activeId, next);
    if (!result.ok) {
      PC.ui.notify(result.error, 'error');
      return;
    }

    activeMeta = Object.assign({}, activeMeta, {
      id: activeId,
      favorite: result.favorite
    });

    els.favState.textContent = result.favorite ? '已收藏' : '未收藏';
    els.fav.textContent = result.favorite ? '★ 已收藏' : '☆ 收藏';
    els.fav.setAttribute('aria-pressed', result.favorite ? 'true' : 'false');
    els.fav.classList.toggle('is-on', result.favorite);
    PC.ui.notify(result.favorite ? '已收藏' : '已取消收藏', 'success');
    PC.studio.refresh();
  }

  function editWork() {
    if (!activeId) return;
    const opened = PC.ui.openWorkById(activeId);
    if (opened) PC.studio.enterEditor();
  }

  function back() {
    PC.studio.showView('gallery');
  }

  function bind() {
    els.back.addEventListener('click', back);
    els.errorBack.addEventListener('click', back);
    els.edit.addEventListener('click', editWork);
    els.fav.addEventListener('click', toggleFavorite);
    els.play.addEventListener('click', function () { player.play(); });
    els.pause.addEventListener('click', function () { player.pause(); });
    els.restart.addEventListener('click', function () { player.restart(); });
    els.loop.addEventListener('change', function () {
      player.setLoop ? player.setLoop(els.loop.checked) : null;
    });
  }

  function init() {
    els.back = byId('btn-detail-back');
    els.errorBack = byId('btn-detail-error-back');
    els.edit = byId('btn-detail-edit');
    els.fav = byId('btn-detail-fav');
    els.favState = byId('detail-fav-state');
    els.name = byId('detail-name');
    els.size = byId('detail-size');
    els.frames = byId('detail-frames');
    els.fpsValue = byId('detail-fps-value');
    els.fps = byId('detail-fps');
    els.updated = byId('detail-updated');
    els.badge = byId('detail-frame-badge');
    els.play = byId('detail-play');
    els.pause = byId('detail-pause');
    els.restart = byId('detail-restart');
    els.loop = byId('detail-loop');
    els.content = byId('detail-content');
    els.error = byId('detail-error');
    els.errorMsg = byId('detail-error-msg');

    player = createPlayer();
    bind();
  }

  /** 离开详情页：停止 rAF 并释放预览帧引用。 */
  function onLeave() {
    if (player) player.destroy();
    activeId = null;
    activeMeta = null;
  }

  function getCurrentId() {
    return activeId;
  }

  /** 供界面/测试查询预览是否仍在运行（离开详情页后应为 false）。 */
  function isPreviewPlaying() {
    return !!(player && player.isPlaying());
  }

  PC.detail = {
    init: init,
    open: open,
    onLeave: onLeave,
    getCurrentId: getCurrentId,
    isPreviewPlaying: isPreviewPlaying
  };
})(window.PC = window.PC || {});
