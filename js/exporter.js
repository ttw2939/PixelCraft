/* PixelCraft · exporter
 * 当前帧导出为 PNG：1:1 输出，不缩放，保持像素边缘锐利。
 */
(function (PC) {
  'use strict';

  let busy = false;
  let canvasLimitsCache = null;

  const FALLBACK_MAX_SIDE = 16384;
  const PROBE_SIDES = [2048, 4096, 8192, 16384, 32767];

  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // 稍后释放，避免部分浏览器下载尚未开始就被回收
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function exportPNG() {
    const project = PC.state.project;
    const frame = PC.state.getFrame();
    if (!project || !frame || busy) return;

    busy = true;
    try {
      const offscreen = PC.renderer.frameToCanvas(frame);
      offscreen.toBlob(function (blob) {
        if (blob) {
          download(blob, 'pixelcraft-' + project.width + 'x' + project.height + '.png');
          if (PC.ui && PC.ui.notify) {
            PC.ui.notify('已导出当前帧 PNG（' + project.width + ' × ' + project.height + '）', 'success');
          }
        } else {
          window.alert('导出失败：无法生成 PNG 图片。');
        }
        busy = false;
      }, 'image/png');
    } catch (err) {
      busy = false;
      window.alert('导出失败：' + err.message);
    }
  }

  function safeName(name) {
    const cleaned = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim();
    return cleaned || 'pixelcraft';
  }

  /** 计算精灵图布局：列数不超过总帧数，行数向上取整。 */
  function sheetLayout(frameCount, width, height, perRow) {
    const count = Math.max(1, frameCount | 0);
    const columns = Math.max(1, Math.min(Math.floor(perRow) || 1, count));
    const rows = Math.ceil(count / columns);
    return {
      columns: columns,
      rows: rows,
      width: columns * width,
      height: rows * height
    };
  }

  /**
   * 运行时探测单边上限：用 height=1 的窄 Canvas 探测，避免分配大块像素内存。
   * 不同浏览器上限不同，不能把 32767 当作所有浏览器的共同上限。
   */
  function probeMaxSide() {
    let best = 0;
    for (let i = 0; i < PROBE_SIDES.length; i++) {
      const side = PROBE_SIDES[i];
      try {
        const probe = document.createElement('canvas');
        probe.width = side;
        probe.height = 1;
        const probeCtx = probe.getContext('2d');
        if (!probeCtx || probe.width !== side) break;
        probeCtx.getImageData(0, 0, 1, 1);
        best = side;
      } catch (err) {
        // 当前尺寸不支持；更高尺寸通常也不支持，直接采用已探测到的最大值。
        break;
      }
    }
    return best;
  }

  /** 保守面积上限：移动端 Safari 等环境更保守，桌面浏览器允许更大画布。 */
  function conservativeAreaLimit() {
    const nav = typeof navigator !== 'undefined' ? navigator : null;
    const ua = nav && nav.userAgent ? nav.userAgent : '';
    const isIOS = /iPad|iPhone|iPod/.test(ua) ||
      (nav && nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    return isIOS ? 16777216 : 33554432;
  }

  /** 获取当前浏览器可安全创建的画布上限（单边 + 总面积）。 */
  function getCanvasLimits() {
    if (canvasLimitsCache) return canvasLimitsCache;

    let maxSide = FALLBACK_MAX_SIDE;
    try {
      if (typeof document !== 'undefined' && document.createElement) {
        const probed = probeMaxSide();
        if (probed > 0) maxSide = probed;
      }
    } catch (err) {
      // 探测失败时使用保守值
    }

    const maxArea = Math.min(conservativeAreaLimit(), maxSide * maxSide);
    canvasLimitsCache = { maxSide: maxSide, maxArea: maxArea };
    return canvasLimitsCache;
  }

  /** 在创建导出 Canvas 前检查最终尺寸；超限时返回可展示给用户的原因与建议。 */
  function checkSheetSize(layout) {
    const limits = getCanvasLimits();
    const width = layout.width;
    const height = layout.height;
    const area = width * height;
    if (width <= limits.maxSide && height <= limits.maxSide && area <= limits.maxArea) {
      return { ok: true };
    }
    const maxMegapixels = Math.round(limits.maxArea / 1048576);
    return {
      ok: false,
      message: '导出失败：精灵图尺寸 ' + width + ' × ' + height +
        ' 超过当前浏览器可安全创建的上限（单边最大 ' + limits.maxSide +
        ' 像素，总面积约 ' + maxMegapixels + ' 百万像素）。\n' +
        '建议：减少帧数、调整“每行帧数”让宽高更均衡，或拆分为多张精灵图后重试。'
    };
  }

  /** 按帧的真实像素生成精灵图（不经过洋葱皮 / 网格等显示层）。 */
  function buildSheet(project, perRow) {
    const layout = sheetLayout(project.frames.length, project.width, project.height, perRow);
    const sheet = document.createElement('canvas');
    sheet.width = layout.width;
    sheet.height = layout.height;
    const ctx = sheet.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    project.frames.forEach(function (frame, index) {
      const frameCanvas = PC.renderer.frameToCanvas(frame);
      ctx.drawImage(
        frameCanvas,
        (index % layout.columns) * project.width,
        Math.floor(index / layout.columns) * project.height
      );
    });

    return sheet;
  }

  function exportSpriteSheet(perRow) {
    const project = PC.state.project;
    if (!project || busy) return;

    busy = true;
    try {
      const layout = sheetLayout(project.frames.length, project.width, project.height, perRow);
      const sizeCheck = checkSheetSize(layout);
      if (!sizeCheck.ok) {
        busy = false;
        window.alert(sizeCheck.message);
        return;
      }

      const sheet = buildSheet(project, perRow);
      sheet.toBlob(function (blob) {
        if (blob) {
          download(blob, safeName(project.name) + '_spritesheet.png');
        } else {
          window.alert('导出失败：无法生成精灵图。');
        }
        busy = false;
      }, 'image/png');
    } catch (err) {
      busy = false;
      window.alert('导出失败：' + err.message);
    }
  }

  PC.exporter = {
    exportPNG: exportPNG,
    exportSpriteSheet: exportSpriteSheet,
    sheetLayout: sheetLayout,
    buildSheet: buildSheet,
    getCanvasLimits: getCanvasLimits,
    checkSheetSize: checkSheetSize
  };
})(window.PC = window.PC || {});
