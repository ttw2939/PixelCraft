/* PixelCraft · tools
 * 笔划生命周期：pointerdown → pointermove(插值) → pointerup。
 * 所有像素写入都经由 paint()，后续接入撤销只需在此处加一层记录。
 */
(function (PC) {
  'use strict';

  let canvas = null;
  let drawing = false;
  let strokeDirty = false;
  let last = null;
  let pointerId = null;

  function hexToRgba(hex) {
    const match = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!match) return [0, 0, 0, 255];
    const value = parseInt(match[1], 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255, 255];
  }

  function plot(x, y) {
    const project = PC.state.project;
    const frame = PC.state.getFrame();
    if (!project || !frame) return;

    const index = (y * project.width + x) * 4;

    if (PC.state.tool === 'eraser') {
      frame.pixels[index] = 0;
      frame.pixels[index + 1] = 0;
      frame.pixels[index + 2] = 0;
      frame.pixels[index + 3] = 0;
      return;
    }

    const rgba = hexToRgba(PC.state.color);
    frame.pixels[index] = rgba[0];
    frame.pixels[index + 1] = rgba[1];
    frame.pixels[index + 2] = rgba[2];
    frame.pixels[index + 3] = 255;
  }

  /** Bresenham 直线插值：补齐两次 pointermove 之间的像素，避免拖动断点。 */
  function line(x0, y0, x1, y1) {
    let dx = Math.abs(x1 - x0);
    let dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;

    for (;;) {
      plot(x0, y0);
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) {
        err += dy;
        x0 += sx;
      }
      if (e2 <= dx) {
        err += dx;
        y0 += sy;
      }
    }
  }

  function paint(x, y) {
    if (last) {
      line(last.x, last.y, x, y);
    } else {
      plot(x, y);
    }
    last = { x: x, y: y };
    strokeDirty = true;
    PC.renderer.render(PC.state.getFrame());
  }

  function onPointerDown(event) {
    if (PC.playback && PC.playback.isPlaying()) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const point = PC.renderer.toPixel(event.clientX, event.clientY);
    if (!point) return;

    drawing = true;
    last = null;
    pointerId = event.pointerId;
    PC.history.beginStroke();
    if (canvas.setPointerCapture) {
      try { canvas.setPointerCapture(event.pointerId); } catch (err) { /* 忽略 */ }
    }
    paint(point.x, point.y);
    event.preventDefault();
  }

  function onPointerMove(event) {
    if (!drawing) return;
    const point = PC.renderer.toPixel(event.clientX, event.clientY);
    if (!point) return; // 移出画布：保留 last，回到画布时补线
    paint(point.x, point.y);
  }

  function endStroke() {
    if (!drawing) return;
    drawing = false;
    last = null;
    // 先提交历史，再通知界面，保证撤销按钮状态同步
    if (PC.history.commitStroke() && PC.state.markDirty) {
      PC.state.markDirty();
    }
    if (canvas && pointerId !== null && canvas.hasPointerCapture) {
      try {
        if (canvas.hasPointerCapture(pointerId)) {
          canvas.releasePointerCapture(pointerId);
        }
      } catch (err) { /* 忽略 */ }
    }
    pointerId = null;
    if (strokeDirty) {
      strokeDirty = false;
      PC.state.emit();
    }
  }

  /**
   * 中断当前未完成笔画（例如绘画中按下中键平移、失焦、切标签页）。
   * 复用正常结束流程：已画出的像素会作为一条完整历史记录提交，
   * 不会影响更早的笔画，也不会留下悬空的撤销快照。
   */
  function cancelStroke() {
    if (!drawing) return;
    endStroke();
  }

  function attach(canvasEl) {
    canvas = canvasEl;
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endStroke);
    window.addEventListener('pointercancel', endStroke);
  }

  PC.tools = { attach: attach, cancelStroke: cancelStroke };
})(window.PC = window.PC || {});
