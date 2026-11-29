/* PixelCraft · exporter
 * 当前帧导出为 PNG：1:1 输出，不缩放，保持像素边缘锐利。
 */
(function (PC) {
  'use strict';

  let busy = false;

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
    buildSheet: buildSheet
  };
})(window.PC = window.PC || {});
