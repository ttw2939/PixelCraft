/* PixelCraft · ui
 * 负责 DOM 绑定与界面刷新，是唯一操作 DOM 的模块。
 */
(function (PC) {
  'use strict';

  // PICO-8 风格 16 色，适合像素画
  const PALETTE = [
    '#000000', '#1d2b53', '#7e2553', '#008751',
    '#ab5236', '#5f574f', '#c2c3c7', '#fff1e8',
    '#ff004d', '#ffa300', '#ffec27', '#00e436',
    '#29adff', '#83769c', '#ff77a8', '#ffccaa'
  ];

  const els = {};

  let timelineSignature = '';
  let thumbCanvases = [];

  function byId(id) {
    return document.getElementById(id);
  }

  function cacheElements() {
    els.canvas = byId('paint-canvas');
    els.frame = byId('canvas-frame');
    els.palette = byId('palette');
    els.swatch = byId('color-swatch');
    els.colorValue = byId('color-value');
    els.colorInput = byId('color-input');
    els.metaSize = byId('meta-size');
    els.infoSize = byId('info-size');
    els.btnNew = byId('btn-new');
    els.btnClear = byId('btn-clear');
    els.btnExport = byId('btn-export');
    els.modal = byId('size-modal');
    els.modalCancel = byId('btn-cancel-size');
    els.customWidth = byId('custom-width');
    els.customHeight = byId('custom-height');
    els.btnCustomCreate = byId('btn-custom-create');
    els.sizeError = byId('size-error');
    els.frameList = byId('frame-list');
    els.frameCount = byId('frame-count');
    els.btnAddFrame = byId('btn-add-frame');
    els.btnDupFrame = byId('btn-dup-frame');
    els.btnDelFrame = byId('btn-del-frame');
    els.btnPlay = byId('btn-play');
    els.btnPause = byId('btn-pause');
    els.btnStop = byId('btn-stop');
    els.fpsRange = byId('fps-range');
    els.fpsNumber = byId('fps-number');
    els.btnUndo = byId('btn-undo');
    els.btnRedo = byId('btn-redo');
    els.onionToggle = byId('onion-toggle');
    els.onionOpacity = byId('onion-opacity');
    els.onionOpacityValue = byId('onion-opacity-value');
    els.projectName = byId('project-name');
    els.btnSave = byId('btn-save');
    els.btnLibrary = byId('btn-library');
    els.libraryModal = byId('library-modal');
    els.libraryList = byId('library-list');
    els.btnLibraryClose = byId('btn-library-close');
    els.toast = byId('toast');
    els.btnExportSheet = byId('btn-export-sheet');
    els.sheetModal = byId('sheet-modal');
    els.sheetFrames = byId('sheet-frames');
    els.sheetFrameSize = byId('sheet-frame-size');
    els.sheetPerRow = byId('sheet-per-row');
    els.sheetSize = byId('sheet-size');
    els.btnSheetCancel = byId('btn-sheet-cancel');
    els.btnSheetExport = byId('btn-sheet-export');
    els.zoomOut = byId('zoom-out');
    els.zoomIn = byId('zoom-in');
    els.zoomValue = byId('zoom-value');
    els.zoomFit = byId('zoom-fit');
    els.zoomReset = byId('zoom-reset');
    els.zoomGrid = byId('zoom-grid');
    els.toolButtons = Array.prototype.slice.call(document.querySelectorAll('.tool-btn'));
    els.sizeCards = Array.prototype.slice.call(document.querySelectorAll('.size-card'));
  }

  function buildPalette() {
    PALETTE.forEach(function (color) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'swatch';
      btn.dataset.color = color;
      btn.style.backgroundColor = color;
      btn.setAttribute('aria-label', '选择颜色 ' + color);
      btn.addEventListener('click', function () {
        PC.state.setColor(color);
      });
      els.palette.appendChild(btn);
    });
  }

  function showError(message) {
    els.sizeError.textContent = message || '';
    els.sizeError.hidden = !message;
  }

  function clearError() {
    showError('');
    els.customWidth.classList.remove('is-invalid');
    els.customHeight.classList.remove('is-invalid');
  }

  function openModal() {
    els.modal.hidden = false;
    // 已有画布时才允许取消；首次进入必须选定尺寸
    els.modalCancel.hidden = !PC.state.project;
    clearError();
    if (els.sizeCards[0]) els.sizeCards[0].focus();
  }

  function closeModal() {
    els.modal.hidden = true;
    clearError();
  }

  /* ============ 轻提示 ============ */

  let toastTimer = 0;

  function showToast(message, type) {
    els.toast.textContent = message;
    els.toast.className = 'toast ' + (type === 'error' ? 'is-error' : 'is-success');
    els.toast.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      els.toast.hidden = true;
    }, 2800);
  }

  /* ============ 保存 / 作品库 ============ */

  function saveCurrent() {
    const project = PC.state.project;
    if (!project || PC.playback.isPlaying()) return false;

    PC.state.setName(els.projectName.value);
    const result = PC.storage.saveWork(PC.state.project);
    if (!result.ok) {
      showToast(result.error, 'error');
      return false;
    }
    PC.state.markSaved();
    showToast('已保存「' + PC.state.project.name + '」', 'success');
    refresh();
    if (PC.studio) PC.studio.refresh();
    return true;
  }

  function formatTime(timestamp) {
    const date = new Date(timestamp || Date.now());
    const pad = function (n) { return n < 10 ? '0' + n : String(n); };
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
      ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
  }

  function renderLibrary() {
    const works = PC.storage.listWorks();
    els.libraryList.innerHTML = '';

    if (!works.length) {
      const empty = document.createElement('p');
      empty.className = 'library-empty';
      empty.textContent = '还没有保存过作品。画完后点击顶部「保存」，作品会出现在这里。';
      els.libraryList.appendChild(empty);
      return;
    }

    works.forEach(function (work) {
      const item = document.createElement('div');
      item.className = 'work-item';

      const info = document.createElement('div');
      info.className = 'work-info';

      const name = document.createElement('span');
      name.className = 'work-name';
      name.textContent = work.name;

      const meta = document.createElement('span');
      meta.className = 'work-meta';
      meta.textContent = work.width + ' × ' + work.height + ' · ' +
        work.frames + ' 帧 · ' + (work.fps || 8) + ' FPS · ' + formatTime(work.updatedAt);

      info.appendChild(name);
      info.appendChild(meta);

      const actions = document.createElement('div');
      actions.className = 'work-actions';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-sm';
      openBtn.textContent = '打开';
      openBtn.dataset.action = 'open';
      openBtn.dataset.id = work.id;
      openBtn.dataset.name = work.name;

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-sm btn-danger';
      delBtn.textContent = '删除';
      delBtn.dataset.action = 'delete';
      delBtn.dataset.id = work.id;
      delBtn.dataset.name = work.name;

      actions.appendChild(openBtn);
      actions.appendChild(delBtn);

      item.appendChild(info);
      item.appendChild(actions);
      els.libraryList.appendChild(item);
    });
  }

  function openLibrary() {
    renderLibrary();
    els.libraryModal.hidden = false;
    if (els.btnLibraryClose) els.btnLibraryClose.focus();
  }

  function closeLibrary() {
    els.libraryModal.hidden = true;
  }

  function openWork(id) {
    if (PC.state.project && PC.state.dirty &&
        !window.confirm('当前作品有未保存的修改，打开其他作品会丢失这些修改，确定继续？')) {
      return false;
    }

    const result = PC.storage.loadWork(id);
    if (!result.ok) {
      showToast(result.error, 'error');
      return false;
    }

    PC.playback.detach();
    PC.history.clearAll();
    PC.state.load(result.project);
    PC.renderer.layout(result.project.width, result.project.height);
    PC.renderer.render(PC.state.getFrame());
    closeLibrary();
    refresh();
    showToast('已打开「' + result.project.name + '」', 'success');
    if (PC.studio) PC.studio.refresh();
    return true;
  }

  /** 删除当前打开的作品后，清空编辑器关联，避免再次保存时重建该作品。 */
  function closeProject() {
    PC.playback.detach();
    PC.history.clearAll();
    PC.state.reset();
    refresh();
  }

  function deleteWork(id, name) {
    if (!window.confirm('确定删除作品「' + name + '」？删除后无法恢复。')) return;
    const result = PC.storage.deleteWork(id);
    if (!result.ok) {
      showToast(result.error, 'error');
      return;
    }
    const isCurrent = !!(PC.state.project && PC.state.project.id === id);
    if (isCurrent) {
      closeProject();
      if (PC.studio) PC.studio.showView('gallery');
    }
    renderLibrary();
    showToast('已删除「' + name + '」', 'success');
  }

  /* ============ 导出精灵图 ============ */

  function updateSheetInfo() {
    const project = PC.state.project;
    if (!project) return;
    const count = project.frames.length;

    let perRow = Math.round(Number(els.sheetPerRow.value));
    if (!Number.isFinite(perRow)) perRow = 1;
    perRow = Math.max(1, Math.min(perRow, count));

    const layout = PC.exporter.sheetLayout(count, project.width, project.height, perRow);
    els.sheetFrames.textContent = count + ' 帧';
    els.sheetFrameSize.textContent = project.width + ' × ' + project.height;
    els.sheetSize.textContent = layout.width + ' × ' + layout.height +
      '（' + layout.columns + ' 列 × ' + layout.rows + ' 行）';
  }

  function openSheetModal() {
    const project = PC.state.project;
    if (!project || PC.playback.isPlaying()) return;

    const count = project.frames.length;
    els.sheetPerRow.min = '1';
    els.sheetPerRow.max = String(count);
    els.sheetPerRow.value = String(Math.min(4, count));
    updateSheetInfo();
    els.sheetModal.hidden = false;
    els.btnSheetExport.focus();
  }

  function closeSheetModal() {
    els.sheetModal.hidden = true;
  }

  function confirmSheetExport() {
    const project = PC.state.project;
    if (!project) return;

    const count = project.frames.length;
    let perRow = Math.round(Number(els.sheetPerRow.value));
    if (!Number.isFinite(perRow)) perRow = 1;
    perRow = Math.max(1, Math.min(perRow, count));

    PC.exporter.exportSpriteSheet(perRow);
    closeSheetModal();
    showToast('已导出精灵图（' + count + ' 帧）', 'success');
  }

  /**
   * 统一入口：预设与自定义都走这里。
   * @returns {boolean} 是否成功创建
   */
  function startNew(width, height) {
    const message = PC.state.validateSize(width, height);
    if (message) {
      showError(message);
      return false;
    }
    if (PC.state.project && !window.confirm('新建画布会丢弃当前作品，未保存的修改将丢失，确定继续？')) {
      return false;
    }

    PC.playback.detach();
    PC.history.clearAll();
    const project = PC.state.create(width, height);
    if (!project) {
      showError('无法创建该尺寸的画布。');
      return false;
    }
    PC.renderer.layout(project.width, project.height);
    PC.renderer.render(PC.state.getFrame());
    closeModal();
    refresh();
    if (PC.studio) {
      PC.studio.refresh();
      PC.studio.enterEditor();
    }
    return true;
  }

  function createCustomSize() {
    clearError();

    const widthRaw = els.customWidth.value.trim();
    const heightRaw = els.customHeight.value.trim();
    if (widthRaw === '' || heightRaw === '') {
      showError('请填写宽度和高度。');
      if (widthRaw === '') els.customWidth.classList.add('is-invalid');
      if (heightRaw === '') els.customHeight.classList.add('is-invalid');
      return;
    }

    const width = Number(widthRaw);
    const height = Number(heightRaw);
    const message = PC.state.validateSize(width, height);

    if (message) {
      const limits = PC.state.limits;
      if (!Number.isInteger(width) || width < limits.min || width > limits.max) {
        els.customWidth.classList.add('is-invalid');
      }
      if (!Number.isInteger(height) || height < limits.min || height > limits.max) {
        els.customHeight.classList.add('is-invalid');
      }
      showError(message);
      return;
    }

    startNew(width, height);
  }

  /** 同步缩放工具栏：比例文字、网格开关状态、无作品时禁用。 */
  function syncZoomUI() {
    const hasProject = !!(PC.state && PC.state.project);
    const buttons = [els.zoomOut, els.zoomIn, els.zoomFit, els.zoomReset, els.zoomGrid];
    buttons.forEach(function (btn) {
      if (btn) btn.disabled = !hasProject;
    });
    if (els.zoomValue) {
      els.zoomValue.textContent = hasProject ? PC.renderer.getZoomPercent() + '%' : '—';
    }
    if (els.zoomGrid) {
      const enabled = PC.renderer.isGridEnabled();
      els.zoomGrid.classList.toggle('is-active', enabled);
      els.zoomGrid.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    }
  }

  function bindEvents() {
    els.toolButtons.forEach(function (btn) {
      btn.addEventListener('click', function () {
        PC.state.setTool(btn.dataset.tool);
      });
    });

    els.colorInput.addEventListener('input', function () {
      PC.state.setColor(els.colorInput.value);
    });

    els.btnClear.addEventListener('click', function () {
      if (!PC.state.project || PC.playback.isPlaying()) return;
      if (!window.confirm('确定清空当前帧？')) return;
      PC.playback.detach();
      PC.history.beginStroke();
      PC.state.clearFrame();
      if (PC.history.commitStroke()) PC.state.markDirty();
      PC.renderer.render(PC.state.getFrame());
      refresh();
    });

    els.btnAddFrame.addEventListener('click', function () {
      if (PC.playback.isPlaying()) return;
      PC.playback.detach();
      if (!PC.state.addFrame()) return;
      PC.state.markDirty();
      PC.renderer.render(PC.state.getFrame());
    });

    els.btnDupFrame.addEventListener('click', function () {
      if (PC.playback.isPlaying()) return;
      PC.playback.detach();
      if (!PC.state.duplicateFrame()) return;
      PC.state.markDirty();
      PC.renderer.render(PC.state.getFrame());
    });

    els.btnDelFrame.addEventListener('click', function () {
      const project = PC.state.project;
      if (!project || project.frames.length <= 1) return;
      if (PC.playback.isPlaying()) return;
      if (!window.confirm('删除当前帧？此操作不可撤销。')) return;
      PC.playback.detach();
      const removedId = project.frames[project.currentIndex].id;
      if (PC.state.deleteFrame()) {
        PC.history.clearFrame(removedId);
        PC.state.markDirty();
        PC.renderer.render(PC.state.getFrame());
      }
    });

    els.btnUndo.addEventListener('click', function () {
      PC.history.undo();
    });

    els.btnRedo.addEventListener('click', function () {
      PC.history.redo();
    });

    els.onionToggle.addEventListener('change', function () {
      PC.onion.setEnabled(els.onionToggle.checked);
    });

    els.onionOpacity.addEventListener('input', function () {
      PC.onion.setOpacity(Number(els.onionOpacity.value) / 100);
    });

    els.btnPlay.addEventListener('click', function () {
      PC.playback.start();
    });

    els.btnPause.addEventListener('click', function () {
      PC.playback.pause();
    });

    els.btnStop.addEventListener('click', function () {
      PC.playback.stop();
    });

    els.fpsRange.addEventListener('input', function () {
      PC.state.setFps(els.fpsRange.value);
    });

    els.fpsNumber.addEventListener('change', function () {
      PC.state.setFps(els.fpsNumber.value);
      const project = PC.state.project;
      els.fpsNumber.value = String(project ? project.fps : 8);
    });

    els.btnExport.addEventListener('click', function () {
      PC.exporter.exportPNG();
    });

    els.btnNew.addEventListener('click', openModal);
    els.modalCancel.addEventListener('click', closeModal);

    els.btnSave.addEventListener('click', saveCurrent);

    els.btnLibrary.addEventListener('click', function () {
      if (PC.studio) PC.studio.showView('gallery');
    });
    els.btnLibraryClose.addEventListener('click', closeLibrary);

    els.projectName.addEventListener('change', function () {
      if (!PC.state.project) return;
      PC.state.setName(els.projectName.value);
      els.projectName.value = PC.state.project.name;
    });

    els.projectName.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        els.projectName.blur();
      }
    });

    els.libraryList.addEventListener('click', function (event) {
      const target = event.target.closest('[data-action]');
      if (!target) return;
      const id = target.dataset.id;
      const name = target.dataset.name || '未命名作品';
      if (target.dataset.action === 'open') openWork(id);
      else if (target.dataset.action === 'delete') deleteWork(id, name);
    });

    els.btnExportSheet.addEventListener('click', openSheetModal);
    els.btnSheetCancel.addEventListener('click', closeSheetModal);
    els.btnSheetExport.addEventListener('click', confirmSheetExport);

    els.zoomOut.addEventListener('click', function () {
      PC.renderer.zoomOut();
    });
    els.zoomIn.addEventListener('click', function () {
      PC.renderer.zoomIn();
    });
    els.zoomFit.addEventListener('click', function () {
      PC.renderer.fitToView();
    });
    els.zoomReset.addEventListener('click', function () {
      PC.renderer.resetView();
    });
    els.zoomGrid.addEventListener('click', function () {
      PC.renderer.toggleGrid();
    });

    els.sheetPerRow.addEventListener('input', updateSheetInfo);
    els.sheetPerRow.addEventListener('change', function () {
      const project = PC.state.project;
      if (!project) return;
      let value = Math.round(Number(els.sheetPerRow.value));
      if (!Number.isFinite(value)) value = 1;
      value = Math.max(1, Math.min(value, project.frames.length));
      els.sheetPerRow.value = String(value);
      updateSheetInfo();
    });

    els.sizeCards.forEach(function (card) {
      card.addEventListener('click', function () {
        startNew(Number(card.dataset.width), Number(card.dataset.height));
      });
    });

    els.btnCustomCreate.addEventListener('click', createCustomSize);

    [els.customWidth, els.customHeight].forEach(function (input) {
      input.addEventListener('input', function () {
        input.classList.remove('is-invalid');
        showError('');
      });
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          createCustomSize();
        }
      });
    });

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (!els.sheetModal.hidden) {
        closeSheetModal();
        return;
      }
      if (!els.libraryModal.hidden) {
        closeLibrary();
        return;
      }
      if (!els.modal.hidden && PC.state.project) closeModal();
    });

    PC.state.on(refresh);
  }

  const TIMELINE_THUMB_MAX = 40;

  /** 时间轴缩略图的 CSS 显示尺寸，保持原有显示大小。 */
  function timelineThumbSize(width, height) {
    const scale = TIMELINE_THUMB_MAX / Math.max(width, height);
    return {
      width: Math.max(2, Math.round(width * scale)),
      height: Math.max(2, Math.round(height * scale))
    };
  }

  /** 缩略图背板尺寸：不放大，且最长边不超过上限。 */
  function timelineThumbBackingSize(width, height) {
    const scale = Math.min(1, TIMELINE_THUMB_MAX / Math.max(width, height));
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale))
    };
  }

  function drawThumb(canvasEl, frame) {
    const project = PC.state.project;
    if (!project || !frame) return;
    const size = timelineThumbBackingSize(project.width, project.height);
    canvasEl.width = size.width;
    canvasEl.height = size.height;
    PC.renderer.drawPixelsScaled(canvasEl, frame.pixels, project.width, project.height);
  }

  function buildTimeline() {
    const project = PC.state.project;
    els.frameList.innerHTML = '';
    thumbCanvases = [];
    if (!project) return;

    const thumbSize = timelineThumbSize(project.width, project.height);
    const thumbW = thumbSize.width;
    const thumbH = thumbSize.height;

    project.frames.forEach(function (frame, index) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'frame-item';
      item.dataset.index = String(index);
      item.setAttribute('aria-label', '切换到第 ' + (index + 1) + ' 帧');

      const thumb = document.createElement('canvas');
      thumb.className = 'frame-thumb';
      thumb.style.width = thumbW + 'px';
      thumb.style.height = thumbH + 'px';
      drawThumb(thumb, frame);

      const label = document.createElement('span');
      label.className = 'frame-label';
      label.textContent = String(index + 1);

      item.appendChild(thumb);
      item.appendChild(label);
      item.addEventListener('click', function () {
        if (PC.playback && PC.playback.isPlaying()) return;
        // 暂停状态下点选其他帧时退出播放态，避免高亮与实际编辑帧不一致
        if (PC.playback && PC.playback.isPaused()) PC.playback.detach();
        if (PC.state.setCurrent(index)) {
          PC.renderer.render(PC.state.getFrame());
        }
      });

      els.frameList.appendChild(item);
      thumbCanvases.push(thumb);
    });
  }

  /** 播放中显示播放帧，其余情况显示编辑帧。 */
  function displayedIndex() {
    const project = PC.state.project;
    if (!project) return -1;
    if (PC.playback && PC.playback.isActive()) return PC.playback.getIndex();
    return project.currentIndex;
  }

  /** 播放推进时只更新高亮，避免整块界面重绘。 */
  function onPlaybackFrame(index) {
    const project = PC.state.project;
    if (!project) return;
    Array.prototype.forEach.call(els.frameList.children, function (item) {
      item.classList.toggle('is-active', Number(item.dataset.index) === index);
    });
    const item = els.frameList.children[index];
    if (item && item.scrollIntoView) {
      item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    els.metaSize.textContent = project.width + ' × ' + project.height +
      ' · 第 ' + (index + 1) + ' / ' + project.frames.length + ' 帧';
  }

  /** 结构变化才重建列表；切换帧只更新高亮与当前帧缩略图。 */
  function syncTimeline() {
    const project = PC.state.project;
    if (!project) {
      if (timelineSignature !== '') {
        timelineSignature = '';
        els.frameList.innerHTML = '';
        thumbCanvases = [];
      }
      return;
    }

    const signature = project.frames.map(function (frame) {
      return frame.id;
    }).join('|');

    if (signature !== timelineSignature) {
      timelineSignature = signature;
      buildTimeline();
    }

    const current = displayedIndex();
    Array.prototype.forEach.call(els.frameList.children, function (item, i) {
      item.classList.toggle('is-active', i === current);
      if (i === current) {
        item.setAttribute('aria-current', 'true');
      } else {
        item.removeAttribute('aria-current');
      }
    });

    const activeThumb = thumbCanvases[current];
    if (activeThumb) drawThumb(activeThumb, project.frames[current]);

    const activeItem = els.frameList.children[current];
    if (activeItem && activeItem.scrollIntoView) {
      activeItem.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function refresh() {
    const project = PC.state.project;
    const currentTool = PC.state.tool;
    const currentColor = PC.state.color;

    els.toolButtons.forEach(function (btn) {
      const active = btn.dataset.tool === currentTool;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    els.swatch.style.backgroundColor = currentColor;
    els.colorValue.textContent = currentColor;
    if (els.colorInput.value.toLowerCase() !== currentColor) {
      els.colorInput.value = currentColor;
    }

    Array.prototype.forEach.call(els.palette.children, function (btn) {
      btn.classList.toggle('is-active', btn.dataset.color.toLowerCase() === currentColor);
    });

    const hasProject = !!project;
    const playing = PC.playback.isPlaying();
    const paused = PC.playback.isPaused();
    const locked = playing; // 播放中锁定编辑，暂停即恢复

    els.btnExport.disabled = !hasProject || locked;
    els.btnExportSheet.disabled = !hasProject || locked;
    els.btnClear.disabled = !hasProject || locked;

    const frameTotal = hasProject ? project.frames.length : 0;
    els.frameCount.textContent = frameTotal + ' 帧';
    els.btnAddFrame.disabled = !hasProject || locked;
    els.btnDupFrame.disabled = !hasProject || locked;
    els.btnDelFrame.disabled = !hasProject || locked || frameTotal <= 1;
    els.btnNew.disabled = locked;

    els.btnUndo.disabled = !hasProject || locked || !PC.history.canUndo();
    els.btnRedo.disabled = !hasProject || locked || !PC.history.canRedo();

    els.onionToggle.disabled = !hasProject || locked;
    els.onionOpacity.disabled = !hasProject || locked;
    els.onionToggle.checked = PC.onion.isEnabled();
    els.onionOpacity.value = String(Math.round(PC.onion.getOpacity() * 100));
    els.onionOpacityValue.textContent = Math.round(PC.onion.getOpacity() * 100) + '%';

    if (document.activeElement !== els.projectName) {
      els.projectName.value = hasProject ? project.name : '未命名作品';
    }
    els.projectName.disabled = !hasProject || locked;
    els.btnSave.disabled = !hasProject || locked;
    els.btnLibrary.disabled = locked;

    els.btnPlay.disabled = !hasProject || playing;
    els.btnPause.disabled = !hasProject || !playing;
    els.btnStop.disabled = !hasProject || (!playing && !paused);

    const fps = hasProject ? project.fps : 8;
    els.fpsRange.disabled = !hasProject;
    els.fpsNumber.disabled = !hasProject;
    els.fpsRange.value = String(fps);
    if (document.activeElement !== els.fpsNumber) {
      els.fpsNumber.value = String(fps);
    }

    els.frame.classList.toggle('is-locked', locked);

    const shown = hasProject ? displayedIndex() : -1;
    const sizeLabel = hasProject ? project.width + ' × ' + project.height : '—';
    els.metaSize.textContent = hasProject
      ? sizeLabel + ' · 第 ' + (shown + 1) + ' / ' + project.frames.length + ' 帧'
      : '—';
    els.infoSize.textContent = sizeLabel;

    syncTimeline();
    syncZoomUI();
  }

  function init() {
    cacheElements();
    buildPalette();
    bindEvents();
    refresh();
  }

  PC.ui = {
    init: init,
    refresh: refresh,
    openModal: openModal,
    openWorkById: openWork,
    closeProject: closeProject,
    notify: showToast,
    onPlaybackFrame: onPlaybackFrame,
    onViewChange: syncZoomUI
  };
})(window.PC = window.PC || {});
