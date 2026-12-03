/* PixelCraft · renderer
 * 负责：Canvas 逻辑尺寸与显示尺寸、像素缓冲区渲染、鼠标坐标换算、离屏导出画布。
 * 逻辑分辨率恒等于作品像素尺寸（16/32/…/256），缩放与平移只改变"显示尺寸与位置"，
 * 不修改 canvas.width/height，也不触碰任何帧像素数据。
 */
(function (PC) {
  'use strict';

  const TARGET_DISPLAY = 512;   // 默认视图下小画布的期望显示边长（像素）
  const MAX_CELL = 64;          // 单个像素格的最大屏幕尺寸
  const MIN_CANVAS_PX = 96;     // 缩到最小时画布短边至少保留的屏幕像素
  const STAGE_PADDING = 32;     // 适应窗口时四周留白
  const PAN_MARGIN = 48;        // 平移时画布至少保留在视口内的像素
  const ZOOM_STEP = 1.25;       // 滚轮 / 按钮每一档的缩放倍率

  let canvas = null;
  let frameEl = null;
  let gridEl = null;
  let viewportEl = null;
  let stageEl = null;
  let ctx = null;

  let width = 0;
  let height = 0;
  let baseCell = 1;   // 默认视图下每个像素的屏幕尺寸
  let cell = 1;       // 当前每个像素的屏幕尺寸（整数，保证像素边界对齐）
  let panX = 0;       // 画布左上角相对视口左上角的偏移
  let panY = 0;
  let lastViewW = 0;  // 上一次布局/渲染时的视口尺寸，供 resize 计算相对构图
  let lastViewH = 0;
  let gridEnabled = true;

  // 洋葱皮合成用的两块离屏画布（逻辑尺寸，1:1 绘制）
  let ghostCanvas = null;
  let ghostCtx = null;
  let frameCanvas = null;
  let frameCtx = null;

  function init(canvasEl, frameContainer, stageElement, viewportElement, gridElement) {
    canvas = canvasEl;
    frameEl = frameContainer;
    stageEl = stageElement || null;
    viewportEl = viewportElement || null;
    gridEl = gridElement || null;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
    bindViewport();
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  /** 画布缩到最小时每个像素的屏幕尺寸（整数）。 */
  function minCell() {
    return Math.max(1, Math.ceil(MIN_CANVAS_PX / Math.max(width, height)));
  }

  function viewportSize() {
    if (viewportEl) {
      const rect = viewportEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return { width: rect.width, height: rect.height };
      }
    }
    if (stageEl) {
      const rect = stageEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return { width: rect.width, height: rect.height };
      }
    }
    return { width: TARGET_DISPLAY, height: TARGET_DISPLAY };
  }

  /**
   * 计算默认视图下每个像素的屏幕边长：
   * 同时受"编辑区可用空间"和"512px 期望显示尺寸"约束，画布不会随像素数无限撑大。
   */
  function computeBaseCell(w, h) {
    const size = viewportSize();
    const boxW = Math.max(1, size.width - STAGE_PADDING * 2);
    const boxH = Math.max(1, size.height - STAGE_PADDING * 2);
    const fit = Math.min(boxW / w, boxH / h);
    const preferred = TARGET_DISPLAY / Math.max(w, h);
    const limit = Math.floor(Math.min(fit, preferred));
    return clamp(limit, minCell(), MAX_CELL);
  }

  /**
   * 网格间隔（以像素为单位）。
   * 缩放很小时隐藏 1×1 网格，中等缩放显示辅助网格，像素足够大时显示完整 1×1。
   * 阈值直接依据"每个像素在屏幕上的实际大小"判断，与画布尺寸无关。
   */
  function gridStepForCell(size) {
    if (size >= 12) return 1;   // 单像素 >= 12px：完整 1×1 网格
    if (size >= 6) return 4;    // 中等：每 4 像素一条辅助线
    if (size >= 3) return 8;    // 较远：每 8 像素一条辅助线
    if (size >= 2) return 16;   // 更远：仅保留方向参考的粗网格
    return 0;                   // 太小：隐藏网格
  }

  function updateGrid() {
    if (!gridEl) return;
    const step = gridEnabled ? gridStepForCell(cell) : 0;
    if (!step) {
      gridEl.style.display = 'none';
      return;
    }
    gridEl.style.display = 'block';
    const size = cell * step;
    gridEl.style.backgroundSize = size + 'px ' + size + 'px';
    // 像素很大时网格更清晰，但保持半透明避免遮挡内容
    gridEl.style.opacity = cell >= 12 ? '1' : '0.85';
  }

  function centerPan() {
    const size = viewportSize();
    panX = Math.round((size.width - width * cell) / 2);
    panY = Math.round((size.height - height * cell) / 2);
  }

  /** 计算平移钳制范围，保证任一方向至少留 PAN_MARGIN 可见。 */
  function panBounds(size, displayW, displayH) {
    const margin = Math.min(PAN_MARGIN, size.width / 2, size.height / 2);
    const centerX = (size.width - displayW) / 2;
    const centerY = (size.height - displayH) / 2;
    return {
      minX: Math.min(centerX, margin - displayW),
      maxX: Math.max(centerX, size.width - margin),
      minY: Math.min(centerY, margin - displayH),
      maxY: Math.max(centerY, size.height - margin)
    };
  }

  /** 只更新画布位置（平移期间使用），避免重复写入宽高与网格。 */
  function applyPanPosition() {
    if (!width || !height || !frameEl) return;
    const size = viewportSize();
    lastViewW = size.width;
    lastViewH = size.height;
    const displayW = width * cell;
    const displayH = height * cell;
    const bounds = panBounds(size, displayW, displayH);
    // 取整到整数 CSS 像素，消除网格线与像素边界的亚像素模糊
    panX = Math.round(clamp(panX, bounds.minX, bounds.maxX));
    panY = Math.round(clamp(panY, bounds.minY, bounds.maxY));
    frameEl.style.left = panX + 'px';
    frameEl.style.top = panY + 'px';
  }

  /**
   * 把当前 cell / pan 写入 DOM。
   * skipClamp 仅供缩放使用：以指针为锚点时保持锚点不动，画布仍必然可见；
   * 布局、适应窗口、恢复默认与平移仍严格钳制。
   */
  function applyView(skipClamp) {
    if (!width || !height || !frameEl || !canvas) return;

    const size = viewportSize();
    lastViewW = size.width;
    lastViewH = size.height;
    const displayW = width * cell;
    const displayH = height * cell;

    if (skipClamp) {
      panX = Math.round(panX);
      panY = Math.round(panY);
    } else {
      const bounds = panBounds(size, displayW, displayH);
      panX = Math.round(clamp(panX, bounds.minX, bounds.maxX));
      panY = Math.round(clamp(panY, bounds.minY, bounds.maxY));
    }

    frameEl.style.width = displayW + 'px';
    frameEl.style.height = displayH + 'px';
    frameEl.style.left = panX + 'px';
    frameEl.style.top = panY + 'px';
    canvas.style.width = displayW + 'px';
    canvas.style.height = displayH + 'px';

    updateGrid();
  }

  function notifyView() {
    if (PC.ui && PC.ui.onViewChange) PC.ui.onViewChange();
  }

  /** 以视口内某点为中心调整缩放，保持该点下的像素不动。 */
  function setCell(targetCell, anchorX, anchorY) {
    if (!width || !height) return;
    if (panRafId) {
      window.cancelAnimationFrame(panRafId);
      panRafId = 0;
    }
    const next = clamp(Math.round(targetCell), minCell(), MAX_CELL);
    if (next === cell) {
      applyView();
      notifyView();
      return;
    }

    const oldCell = cell;
    let ax = anchorX;
    let ay = anchorY;
    if (ax === undefined || ay === undefined) {
      const size = viewportSize();
      ax = size.width / 2;
      ay = size.height / 2;
    }

    const pixelX = (ax - panX) / oldCell;
    const pixelY = (ay - panY) / oldCell;

    cell = next;
    panX = ax - pixelX * cell;
    panY = ay - pixelY * cell;

    // 缩放时不做可见性钳制，否则在平移边界附近会破坏指针锚点；
    // 锚点始终位于画布内，画布不会因此完全消失。
    applyView(true);
    notifyView();
  }

  function zoomIn(anchorX, anchorY) {
    // 单像素很小（例如 256×256 默认 1~2px）时，四舍五入可能让倍率原地踏步，
    // 这里保证每次放大至少增加 1px，缩放按钮与滚轮才会有反馈。
    let target = Math.round(cell * ZOOM_STEP);
    if (target <= cell) target = cell + 1;
    setCell(target, anchorX, anchorY);
  }

  function zoomOut(anchorX, anchorY) {
    let target = Math.round(cell / ZOOM_STEP);
    if (target >= cell) target = cell - 1;
    setCell(target, anchorX, anchorY);
  }

  /** 适应窗口：完整显示整幅作品（四周留白）。 */
  function fitToView() {
    if (!width || !height) return;
    const size = viewportSize();
    const boxW = Math.max(1, size.width - STAGE_PADDING * 2);
    const boxH = Math.max(1, size.height - STAGE_PADDING * 2);
    const fit = Math.floor(Math.min(boxW / width, boxH / height));
    cell = clamp(fit, minCell(), MAX_CELL);
    centerPan();
    applyView();
    notifyView();
  }

  /** 恢复默认视图：回到初始适配比例并居中。 */
  function resetView() {
    if (!width || !height) return;
    baseCell = computeBaseCell(width, height);
    cell = baseCell;
    centerPan();
    applyView();
    notifyView();
  }

  /** 视口尺寸变化：保持缩放倍率与相对构图，重新计算基准与画布位置。 */
  function resize() {
    if (!width || !height) return;
    const current = viewportSize();
    // resize 事件到达时视口已经是新尺寸，用上次渲染记录的旧尺寸计算相对构图
    const prevW = lastViewW > 0 ? lastViewW : current.width;
    const prevH = lastViewH > 0 ? lastViewH : current.height;
    const oldCell = cell;
    const ratio = baseCell > 0 ? cell / baseCell : 1;

    baseCell = computeBaseCell(width, height);
    cell = clamp(Math.round(baseCell * ratio), minCell(), MAX_CELL);

    const next = viewportSize();
    if (prevW > 0 && prevH > 0) {
      const oldW = width * oldCell;
      const oldH = height * oldCell;
      const newW = width * cell;
      const newH = height * cell;
      // 以"居中位置"为基准保留原相对偏移，窗口缩放后仍尽量居中
      const offsetX = panX - (prevW - oldW) / 2;
      const offsetY = panY - (prevH - oldH) / 2;
      panX = (next.width - newW) / 2 + offsetX * (next.width / prevW);
      panY = (next.height - newH) / 2 + offsetY * (next.height / prevH);
    } else {
      centerPan();
    }

    applyView();
    notifyView();
  }

  function setGridEnabled(next) {
    gridEnabled = !!next;
    updateGrid();
    notifyView();
  }

  function toggleGrid() {
    setGridEnabled(!gridEnabled);
  }

  function isGridEnabled() {
    return gridEnabled;
  }

  function getZoomPercent() {
    if (!baseCell) return 100;
    return Math.round((cell / baseCell) * 100);
  }

  /**
   * 按画布尺寸设置逻辑分辨率与默认显示尺寸。
   * 只改显示参数，canvas 的真实像素宽高始终等于作品尺寸。
   */
  function layout(w, h) {
    width = w;
    height = h;

    canvas.width = w;
    canvas.height = h;
    ctx.imageSmoothingEnabled = false;

    baseCell = computeBaseCell(w, h);
    cell = baseCell;
    centerPan();
    applyView();
    notifyView();
  }

  /** 复用两块离屏画布，避免每次渲染都新建 DOM 节点。 */
  function ensureScratch() {
    if (!ghostCanvas) {
      ghostCanvas = document.createElement('canvas');
      frameCanvas = document.createElement('canvas');
      ghostCtx = ghostCanvas.getContext('2d');
      frameCtx = frameCanvas.getContext('2d');
    }
    if (ghostCanvas.width !== width || ghostCanvas.height !== height) {
      ghostCanvas.width = frameCanvas.width = width;
      ghostCanvas.height = frameCanvas.height = height;
      ghostCtx.imageSmoothingEnabled = false;
      frameCtx.imageSmoothingEnabled = false;
    }
  }

  /**
   * 判断当前是否需要叠加洋葱皮，返回上一帧；不需要时返回 null。
   * 只在渲染"正在编辑的那一帧"且未处于播放态时显示。
   */
  function onionFrame(frame) {
    if (!PC.state || !PC.onion || !PC.onion.isEnabled()) return null;
    if (PC.playback && PC.playback.isPlaying()) return null;
    const project = PC.state.project;
    if (!project) return null;
    const index = project.currentIndex;
    if (index <= 0) return null;                    // 第一帧没有上一帧
    if (project.frames[index] !== frame) return null; // 播放/预览的其他帧不叠加
    return project.frames[index - 1];
  }

  function render(frame) {
    if (!frame || !ctx || !width || !height) return;

    const ghost = onionFrame(frame);
    if (!ghost) {
      // 快速路径：直接写入，不经过合成
      ctx.putImageData(new ImageData(frame.pixels, width, height), 0, 0);
      return;
    }

    ensureScratch();
    frameCtx.putImageData(new ImageData(frame.pixels, width, height), 0, 0);
    ghostCtx.clearRect(0, 0, width, height);
    ghostCtx.putImageData(new ImageData(ghost.pixels, width, height), 0, 0);

    ctx.clearRect(0, 0, width, height);
    ctx.globalAlpha = PC.onion.getOpacity();
    ctx.drawImage(ghostCanvas, 0, 0);   // 上一层参考帧（半透明）
    ctx.globalAlpha = 1;
    ctx.drawImage(frameCanvas, 0, 0);   // 当前帧真实像素（不透明覆盖）
  }

  /**
   * 屏幕坐标 → 画布原始像素坐标；越界返回 null。
   * 用 getBoundingClientRect 比例换算，对任意显示缩放都成立，且始终基于原始分辨率。
   */
  function toPixel(clientX, clientY) {
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const x = Math.floor((clientX - rect.left) / rect.width * width);
    const y = Math.floor((clientY - rect.top) / rect.height * height);
    if (x < 0 || y < 0 || x >= width || y >= height) return null;
    return { x: x, y: y };
  }

  /** 帧数据 → 1:1 离屏 Canvas，供导出使用（无缩放，不插入模糊）。 */
  function frameToCanvas(frame) {
    const off = document.createElement('canvas');
    off.width = width;
    off.height = height;
    const offCtx = off.getContext('2d');
    offCtx.putImageData(new ImageData(frame.pixels, width, height), 0, 0);
    return off;
  }

  /**
   * 把 RGBA 像素按最近邻缩放到目标 Canvas，用于缩略图等有界预览。
   * 只读取像素，不创建原始分辨率背板，也不修改帧数据。
   */
  function drawPixelsScaled(canvasEl, pixels, srcW, srcH) {
    if (!canvasEl || !pixels || !srcW || !srcH) return;
    if (pixels.length !== srcW * srcH * 4) return;

    const dstW = canvasEl.width;
    const dstH = canvasEl.height;
    if (!dstW || !dstH) return;

    const targetCtx = canvasEl.getContext('2d');
    targetCtx.imageSmoothingEnabled = false;

    if (dstW === srcW && dstH === srcH) {
      targetCtx.putImageData(new ImageData(pixels, srcW, srcH), 0, 0);
      return;
    }

    const image = targetCtx.createImageData(dstW, dstH);
    const out = image.data;
    for (let y = 0; y < dstH; y++) {
      const sy = Math.min(srcH - 1, Math.floor(y * srcH / dstH));
      const srcRow = sy * srcW;
      const dstRow = y * dstW;
      for (let x = 0; x < dstW; x++) {
        const sx = Math.min(srcW - 1, Math.floor(x * srcW / dstW));
        const si = (srcRow + sx) * 4;
        const di = (dstRow + x) * 4;
        out[di] = pixels[si];
        out[di + 1] = pixels[si + 1];
        out[di + 2] = pixels[si + 2];
        out[di + 3] = pixels[si + 3];
      }
    }
    targetCtx.putImageData(image, 0, 0);
  }

  /* ============ 滚轮缩放 / 中键平移 ============ */

  let panning = false;
  let panPointerId = null;
  let panStartX = 0;
  let panStartY = 0;
  let panOriginX = 0;
  let panOriginY = 0;
  let panRafId = 0;

  /** 平移期间用 rAF 合并高频 pointermove，避免每个事件都触发布局。 */
  function schedulePanRender() {
    if (panRafId) return;
    panRafId = window.requestAnimationFrame(function () {
      panRafId = 0;
      applyPanPosition();
    });
  }

  function flushPanRender() {
    if (panRafId) {
      window.cancelAnimationFrame(panRafId);
      panRafId = 0;
    }
    applyPanPosition();
  }

  function pointInsideCanvas(clientX, clientY) {
    if (!canvas) return false;
    const rect = canvas.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      clientX >= rect.left && clientX <= rect.right &&
      clientY >= rect.top && clientY <= rect.bottom;
  }

  function onWheel(event) {
    if (!width || !height) return;
    // 只有指针确实位于画布上时才接管滚轮，其他区域保持页面正常滚动
    if (!pointInsideCanvas(event.clientX, event.clientY)) return;

    event.preventDefault();
    const rect = viewportEl.getBoundingClientRect();
    const anchorX = event.clientX - rect.left;
    const anchorY = event.clientY - rect.top;
    if (event.deltaY < 0) zoomIn(anchorX, anchorY);
    else if (event.deltaY > 0) zoomOut(anchorX, anchorY);
  }

  function onPanDown(event) {
    if (event.button !== 1 || !width || !height || panning) return;

    // 左键正在绘画时启动平移：先按正常流程结束当前笔画，
    // 防止平移结束后用旧坐标补线，同时保持已完成像素与撤销历史一致。
    if (PC.tools && PC.tools.cancelStroke) PC.tools.cancelStroke();

    panning = true;
    panPointerId = event.pointerId;
    panStartX = event.clientX;
    panStartY = event.clientY;
    panOriginX = panX;
    panOriginY = panY;
    if (viewportEl) {
      viewportEl.classList.add('is-panning');
      if (viewportEl.setPointerCapture) {
        try { viewportEl.setPointerCapture(event.pointerId); } catch (err) { /* 忽略 */ }
      }
    }
    event.preventDefault();
  }

  function onPanMove(event) {
    if (!panning || event.pointerId !== panPointerId) return;
    // 窗口外松开可能收不到 pointerup：用 buttons 兜底结束平移
    if ((event.buttons & 4) === 0) {
      finishPan(event);
      return;
    }
    panX = panOriginX + (event.clientX - panStartX);
    panY = panOriginY + (event.clientY - panStartY);
    schedulePanRender();
    event.preventDefault();
  }

  /** 结束平移：先落盘待渲染位置，再清理捕获、指针与光标状态。 */
  function finishPan(event) {
    if (!panning) return;
    if (event && event.pointerId !== undefined && event.pointerId !== panPointerId) return;

    const pointerId = panPointerId;
    flushPanRender();
    panning = false;
    panPointerId = null;

    if (viewportEl) {
      viewportEl.classList.remove('is-panning');
      if (pointerId !== null && viewportEl.hasPointerCapture) {
        try {
          if (viewportEl.hasPointerCapture(pointerId)) {
            viewportEl.releasePointerCapture(pointerId);
          }
        } catch (err) { /* 忽略 */ }
      }
    }
  }

  /** 窗口失焦 / 切标签页：同时清理平移与未完成笔画，避免状态遗留。 */
  function interruptInteraction() {
    if (panning) finishPan();
    if (PC.tools && PC.tools.cancelStroke) PC.tools.cancelStroke();
  }

  function bindViewport() {
    if (!viewportEl) return;
    viewportEl.addEventListener('wheel', onWheel, { passive: false });
    viewportEl.addEventListener('pointerdown', onPanDown);
    viewportEl.addEventListener('pointermove', onPanMove);
    viewportEl.addEventListener('pointerup', finishPan);
    viewportEl.addEventListener('pointercancel', finishPan);
    // 阻止中键默认的自动滚动，避免平移时页面跟着动
    viewportEl.addEventListener('mousedown', function (event) {
      if (event.button === 1) event.preventDefault();
    });
    viewportEl.addEventListener('auxclick', function (event) {
      if (event.button === 1) event.preventDefault();
    });
    window.addEventListener('pointerup', finishPan);
    window.addEventListener('blur', interruptInteraction);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') interruptInteraction();
    });
  }

  PC.renderer = {
    init: init,
    layout: layout,
    resize: resize,
    render: render,
    toPixel: toPixel,
    frameToCanvas: frameToCanvas,
    drawPixelsScaled: drawPixelsScaled,
    zoomIn: zoomIn,
    zoomOut: zoomOut,
    fitToView: fitToView,
    resetView: resetView,
    setGridEnabled: setGridEnabled,
    toggleGrid: toggleGrid,
    isGridEnabled: isGridEnabled,
    getZoomPercent: getZoomPercent
  };
})(window.PC = window.PC || {});
