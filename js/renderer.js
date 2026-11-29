/* PixelCraft · renderer
 * 负责：Canvas 逻辑尺寸与显示尺寸、像素缓冲区渲染、鼠标坐标换算、离屏导出画布。
 * 逻辑尺寸恒等于像素尺寸（16/32/64），放大完全交给 CSS，保证边缘锐利。
 */
(function (PC) {
  'use strict';

  const TARGET_DISPLAY = 512;  // 小画布的期望显示边长（像素）
  const MAX_CELL = 64;         // 单个像素格的最大屏幕尺寸
  const MIN_CELL = 1;
  const STAGE_PADDING = 56;    // .stage 左右内边距
  const STAGE_CHROME = 96;     // 上下内边距 + 尺寸标注 + 间距

  let canvas = null;
  let frameEl = null;
  let stageEl = null;
  let ctx = null;
  let width = 0;
  let height = 0;
  let cell = 1;

  // 洋葱皮合成用的两块离屏画布（逻辑尺寸，1:1 绘制）
  let ghostCanvas = null;
  let ghostCtx = null;
  let frameCanvas = null;
  let frameCtx = null;

  function init(canvasEl, frameContainer, stageElement) {
    canvas = canvasEl;
    frameEl = frameContainer;
    stageEl = stageElement || null;
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
  }

  /**
   * 计算每个像素在屏幕上的边长：
   * 同时受"编辑区可用空间"和"512px 期望显示尺寸"约束，画布不会随像素数无限撑大。
   */
  function fitCell(w, h) {
    let boxW = TARGET_DISPLAY;
    let boxH = TARGET_DISPLAY;

    if (stageEl) {
      const rect = stageEl.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        boxW = Math.max(MIN_CELL, rect.width - STAGE_PADDING);
        boxH = Math.max(MIN_CELL, rect.height - STAGE_CHROME);
      }
    }

    const fit = Math.min(boxW / w, boxH / h);
    const preferred = TARGET_DISPLAY / Math.max(w, h);
    const limit = Math.floor(Math.min(fit, preferred));
    return Math.max(MIN_CELL, Math.min(MAX_CELL, limit));
  }

  /**
   * 按画布尺寸设置逻辑分辨率与显示尺寸。
   * @param {number} w 8 ~ 256
   * @param {number} h 8 ~ 256
   */
  function layout(w, h) {
    width = w;
    height = h;
    cell = fitCell(w, h);

    canvas.width = w;
    canvas.height = h;
    canvas.style.width = (w * cell) + 'px';
    canvas.style.height = (h * cell) + 'px';

    frameEl.style.setProperty('--cell', cell + 'px');
    frameEl.style.setProperty('--canvas-w', (w * cell) + 'px');
    frameEl.style.setProperty('--canvas-h', (h * cell) + 'px');
    // 格子太小时网格会糊成一片，直接隐藏
    frameEl.classList.toggle('no-grid', cell < 4);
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
   * 屏幕坐标 → 画布像素坐标；越界返回 null。
   * 用 getBoundingClientRect 比例换算，对任意 CSS 缩放都成立。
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

  PC.renderer = {
    init: init,
    layout: layout,
    render: render,
    toPixel: toPixel,
    frameToCanvas: frameToCanvas
  };
})(window.PC = window.PC || {});
