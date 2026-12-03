/* PixelCraft · convert
 * 「图片转换」页面的文件、解码、预览、参数调度、导出与状态管理层（Phase 3）。
 * 负责：真实类型检查、安全解码、量化/抖动/边缘/色块参数、
 * 预设联动、原图/结果预览、最近邻导出与错误处理。纯算法在 convert-core.js。
 */
(function (PC) {
  'use strict';

  const VERSION = 'v1.0.0';
  const PREVIEW_SIZE = 512;
  const REAL_TYPES = {
    png: { mime: 'image/png', label: 'PNG' },
    jpeg: { mime: 'image/jpeg', label: 'JPEG' },
    webp: { mime: 'image/webp', label: 'WebP' }
  };

  const state = {
    initialized: false,
    file: null,
    fileName: '',
    actualType: '',
    sourceWidth: 0,
    sourceHeight: 0,
    workingWidth: 0,
    workingHeight: 0,
    workingData: null,
    grid: null,
    result: null,
    decodeToken: 0,
    renderToken: 0,
    debounceTimer: 0,
    busy: false,
    exporting: false,
    objectUrl: null,
    lastError: '',
    lastExport: null,
    lastImport: null,
    presetId: 'custom'
  };

  let els = null;
  let exportUrl = null;
  let exportUrlTimer = 0;
  let decodeQueue = Promise.resolve();

  function withTimeout(promise, ms, message) {
    let timer = 0;
    return Promise.race([
      promise,
      new Promise(function (resolve, reject) {
        timer = setTimeout(function () {
          reject(userError(message));
        }, ms);
      })
    ]).then(function (value) {
      if (timer) clearTimeout(timer);
      return value;
    }, function (error) {
      if (timer) clearTimeout(timer);
      throw error;
    });
  }

  /** 串行化解码，避免连续换图时多个 createImageBitmap 并发卡住；过期任务直接跳过。 */
  function enqueueDecode(task, token) {
    const run = decodeQueue.then(function () {
      if (token !== state.decodeToken) return null;
      return withTimeout(
        Promise.resolve().then(task),
        8000,
        '图片解码超时，请换一张图片或重试。'
      );
    });
    decodeQueue = run.then(function () {}, function () {});
    return run;
  }

  function releaseExportUrl() {
    if (exportUrlTimer) {
      clearTimeout(exportUrlTimer);
      exportUrlTimer = 0;
    }
    if (exportUrl) {
      URL.revokeObjectURL(exportUrl);
      exportUrl = null;
    }
  }

  function byId(id) {
    return document.getElementById(id);
  }

  function core() {
    return PC.convertCore;
  }

  function formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value < 0) return '未知大小';
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
    return (value / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function userError(message) {
    const error = new Error(message);
    error.userMessage = true;
    return error;
  }

  function setStatus(message, tone) {
    if (!els || !els.status) return;
    els.status.textContent = message;
    els.status.classList.toggle('is-ready', tone === 'ready');
    els.status.classList.toggle('is-error', tone === 'error');
    els.status.classList.toggle('is-busy', tone === 'busy');
  }

  function currentDensity() {
    const value = Number(els && els.density ? els.density.value : 64);
    return Number.isFinite(value) ? value : 64;
  }

  function currentScale() {
    const value = Number(els && els.scale ? els.scale.value : 4);
    return Number.isFinite(value) && value >= 1 ? value : 4;
  }

  function currentColors() {
    const value = Number(els && els.colors ? els.colors.value : 16);
    if (!Number.isFinite(value)) return 16;
    return Math.min(core().LIMITS.MAX_COLORS, Math.max(core().LIMITS.MIN_COLORS, Math.round(value)));
  }

  function currentDither() {
    const value = els && els.dither ? els.dither.value : 'none';
    return core().DITHER_MODES.indexOf(value) >= 0 ? value : 'none';
  }

  function currentBayerStrength() {
    const value = Number(els && els.bayerStrength ? els.bayerStrength.value : 60);
    if (!Number.isFinite(value)) return 60;
    return Math.min(100, Math.max(0, Math.round(value)));
  }

  function currentEdgeStrength() {
    const value = Number(els && els.edgeStrength ? els.edgeStrength.value : 20);
    if (!Number.isFinite(value)) return 20;
    return Math.min(100, Math.max(0, Math.round(value)));
  }

  function currentDespeckleStrength() {
    const value = Number(els && els.despeckleStrength ? els.despeckleStrength.value : 30);
    if (!Number.isFinite(value)) return 30;
    return Math.min(100, Math.max(0, Math.round(value)));
  }

  /* ---------------- 文件与状态清理 ---------------- */

  function cleanupObjectUrl() {
    if (state.objectUrl) {
      URL.revokeObjectURL(state.objectUrl);
      state.objectUrl = null;
    }
  }

  function clearPreview() {
    if (els.originalCtx) {
      els.originalCtx.clearRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    }
    if (els.resultCtx) {
      els.resultCtx.clearRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    }
    if (els.originalBox) els.originalBox.classList.remove('has-image');
    if (els.resultBox) els.resultBox.classList.remove('has-image');
    if (els.originalPlaceholder) els.originalPlaceholder.hidden = false;
    if (els.resultPlaceholder) els.resultPlaceholder.hidden = false;
  }

  function updateMetrics() {
    if (!els) return;
    els.originalSize.textContent = state.sourceWidth
      ? state.sourceWidth + ' × ' + state.sourceHeight
      : '—';
    els.gridSize.textContent = state.grid
      ? state.grid.width + ' × ' + state.grid.height
      : '—';

    if (state.grid && state.result) {
      const size = core().computeExportSize(state.grid.width, state.grid.height, currentScale());
      els.outputSize.textContent = size.ok ? size.width + ' × ' + size.height : '超出限制';
      if (els.paletteSize) els.paletteSize.textContent = state.result.paletteSize + ' 色';
    } else {
      els.outputSize.textContent = '—';
      if (els.paletteSize) els.paletteSize.textContent = '—';
    }
  }

  function updateExportState() {
    if (!els) return;
    const enabled = !!state.result && !state.busy && !state.exporting;
    els.exportBtn.disabled = !enabled;
    if (enabled) {
      const size = core().computeExportSize(state.result.width, state.result.height, currentScale());
      if (!size.ok) {
        els.exportBtn.disabled = true;
        setStatus(size.message, 'error');
      }
    }
    updateImportState();
  }

  /**
   * 导入按钮状态完全由转换结果与活动作品决定：
   * - 新建导入：有结果即可用；
   * - 替换当前帧：仅在存在活动项目、尺寸完全一致且没有任务时可用。
   */
  function updateImportState() {
    if (!els || !els.applyBtn) return;
    const hasResult = !!state.result;
    const usable = hasResult && !state.busy && !state.exporting;
    const project = PC.state ? PC.state.project : null;

    els.applyBtn.disabled = !usable;
    els.applyBtn.title = !hasResult
      ? '请先导入图片并生成转换结果'
      : state.busy || state.exporting
        ? '正在处理转换或导出，请稍候'
        : '将低分辨率网格结果导入为新作品';

    const replaceBtn = els.replaceBtn;
    if (!replaceBtn) return;
    replaceBtn.hidden = !project;
    if (!project) {
      replaceBtn.disabled = true;
      if (els.importNote) {
        els.importNote.textContent = hasResult
          ? '将按 ' + state.result.width + ' × ' + state.result.height +
            ' 新建并保存作品；当前没有活动作品。'
          : '导入会创建新作品并切换到编辑器；当前没有活动作品。';
      }
      return;
    }

    let reason = '';
    const frame = PC.state.getFrame ? PC.state.getFrame() : null;
    if (!hasResult) {
      reason = '请先导入图片并生成转换结果。';
    } else if (state.busy || state.exporting) {
      reason = '正在处理转换或导出，请稍候。';
    } else if (!frame) {
      reason = '当前作品没有可替换的帧。';
    } else if (state.result.width !== project.width || state.result.height !== project.height) {
      reason = '当前作品 ' + project.width + ' × ' + project.height +
        '，转换结果 ' + state.result.width + ' × ' + state.result.height +
        ' 尺寸不一致，不能替换；可导入为新建作品。';
    }

    replaceBtn.disabled = !!reason;
    if (els.importNote) {
      els.importNote.textContent = reason || (
        '仅替换当前帧（' + project.width + ' × ' + project.height +
        '），其他帧不变；替换后可用撤销恢复。'
      );
    }
  }

  function updateDensityRange() {
    if (!els) return;
    if (!state.sourceWidth || !state.sourceHeight) {
      els.density.max = String(core().LIMITS.MAX_DENSITY);
      els.densityValue.textContent = els.density.value + ' px';
      return;
    }
    const limits = core().LIMITS;
    const max = Math.max(
      limits.MIN_DENSITY,
      Math.min(limits.MAX_DENSITY, Math.max(state.sourceWidth, state.sourceHeight))
    );
    els.density.max = String(max);
    if (Number(els.density.value) > max) els.density.value = String(max);
    els.densityValue.textContent = els.density.value + ' px';
  }

  function updateBayerControl() {
    if (!els || !els.bayerStrength) return;
    const active = currentDither() === 'bayer';
    els.bayerStrength.disabled = !active;
    if (els.bayerField) els.bayerField.classList.toggle('is-disabled', !active);
    if (els.bayerValue) els.bayerValue.textContent = els.bayerStrength.value + '%';
  }

  function updateEffectOutputs() {
    if (!els) return;
    if (els.edgeValue) els.edgeValue.textContent = els.edgeStrength.value + '%';
    if (els.despeckleValue) els.despeckleValue.textContent = els.despeckleStrength.value + '%';
  }

  function updatePresetUI() {
    if (!els || !els.presets) return;
    const preset = core().getPreset(state.presetId);
    const buttons = els.presets.querySelectorAll('[data-preset]');
    for (let i = 0; i < buttons.length; i += 1) {
      const button = buttons[i];
      const active = button.getAttribute('data-preset') === state.presetId;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    if (els.presetState) {
      els.presetState.textContent = preset ? '已应用：' + preset.label : '自定义';
      els.presetState.classList.toggle('is-custom', !preset);
    }
  }

  /** 用户手动调参后明确标记为自定义，不重置任何参数。 */
  function markCustom() {
    if (state.presetId === 'custom') return;
    state.presetId = 'custom';
    updatePresetUI();
  }

  function applyPreset(id) {
    const preset = core().getPreset(id);
    if (!preset) return;
    state.presetId = preset.id;
    els.density.value = String(preset.density);
    updateDensityRange();
    els.colors.value = String(preset.colors);
    els.dither.value = preset.dither;
    els.bayerStrength.value = String(preset.bayerStrength);
    if (els.bayerValue) els.bayerValue.textContent = els.bayerStrength.value + '%';
    els.edgeStrength.value = String(preset.edge);
    els.despeckleStrength.value = String(preset.despeckle);
    updateEffectOutputs();
    updateBayerControl();
    updatePresetUI();
    if (state.workingData) scheduleRender(0);
  }

  function handlePresetClick(event) {
    const button = event.target.closest('[data-preset]');
    if (!button) return;
    applyPreset(button.getAttribute('data-preset'));
  }

  function resetForNewFile(file) {
    state.decodeToken += 1;
    state.renderToken += 1;
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = 0;
    }
    cleanupObjectUrl();
    releaseExportUrl();

    state.file = file;
    state.fileName = file && file.name ? file.name : '';
    state.actualType = '';
    state.sourceWidth = 0;
    state.sourceHeight = 0;
    state.workingWidth = 0;
    state.workingHeight = 0;
    state.workingData = null;
    state.grid = null;
    state.result = null;
    state.busy = false;
    state.exporting = false;
    state.lastError = '';
    state.lastExport = null;

    els.density.max = String(core().LIMITS.MAX_DENSITY);
    els.densityValue.textContent = els.density.value + ' px';
    els.exportBtn.disabled = true;
    updateImportState();
    clearPreview();
    updateMetrics();
    return state.decodeToken;
  }

  function failFile(error) {
    state.busy = false;
    state.sourceWidth = 0;
    state.sourceHeight = 0;
    state.workingWidth = 0;
    state.workingHeight = 0;
    state.workingData = null;
    state.grid = null;
    state.result = null;
    state.lastError = error && error.message ? error.message : '图片处理失败。';
    els.exportBtn.disabled = true;
    updateImportState();
    clearPreview();
    updateMetrics();
    setStatus(
      error && error.userMessage
        ? error.message
        : '无法解码该图片，请确认文件未损坏或换成 PNG / JPG / WebP。',
      'error'
    );
  }

  /* ---------------- 真实类型与尺寸读取 ---------------- */

  function detectImageType(bytes) {
    if (!bytes || bytes.length < 12) return null;
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 &&
        bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) {
      return 'png';
    }
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
      return 'jpeg';
    }
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
      return 'webp';
    }
    return null;
  }

  function readU32BE(bytes, offset) {
    return ((bytes[offset] << 24) >>> 0) +
      (bytes[offset + 1] << 16) +
      (bytes[offset + 2] << 8) +
      bytes[offset + 3];
  }

  function parsePng(bytes) {
    if (bytes.length < 24) return null;
    if (bytes[12] !== 0x49 || bytes[13] !== 0x48 || bytes[14] !== 0x44 || bytes[15] !== 0x52) {
      return null;
    }
    return {
      width: readU32BE(bytes, 16),
      height: readU32BE(bytes, 20),
      orientation: 1
    };
  }

  function readExifOrientation(bytes, start, length) {
    const end = Math.min(start + length, bytes.length);
    if (start + 14 > end) return 0;
    if (bytes[start] !== 0x45 || bytes[start + 1] !== 0x78 ||
        bytes[start + 2] !== 0x69 || bytes[start + 3] !== 0x66 ||
        bytes[start + 4] !== 0x00 || bytes[start + 5] !== 0x00) {
      return 0;
    }
    const tiff = start + 6;
    const little = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
    const big = bytes[tiff] === 0x4D && bytes[tiff + 1] === 0x4D;
    if (!little && !big) return 0;

    function read16(offset) {
      if (offset + 1 >= end) return 0;
      return little
        ? (bytes[offset] | (bytes[offset + 1] << 8))
        : ((bytes[offset] << 8) | bytes[offset + 1]);
    }

    function read32(offset) {
      if (offset + 3 >= end) return 0;
      return little
        ? ((bytes[offset] | (bytes[offset + 1] << 8) |
            (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0)
        : (((bytes[offset] << 24) | (bytes[offset + 1] << 16) |
            (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0);
    }

    if (read16(tiff + 2) !== 42) return 0;
    const ifd0 = tiff + read32(tiff + 4);
    if (ifd0 + 2 > end) return 0;
    const count = read16(ifd0);
    for (let index = 0; index < count; index += 1) {
      const entry = ifd0 + 2 + index * 12;
      if (entry + 12 > end) break;
      if (read16(entry) === 0x0112) {
        const type = read16(entry + 2);
        const countValue = read32(entry + 4);
        if (type === 3 && countValue >= 1) {
          const value = read16(entry + 8);
          return value >= 1 && value <= 8 ? value : 0;
        }
      }
    }
    return 0;
  }

  function parseJpeg(bytes) {
    let offset = 2;
    let orientation = 1;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xFF) {
        offset += 1;
        continue;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xFF) {
        offset += 1;
        continue;
      }
      if (marker === 0xD8 || marker === 0xD9 || marker === 0x01 ||
          (marker >= 0xD0 && marker <= 0xD7)) {
        offset += 2;
        continue;
      }
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (length < 2) break;

      if (marker === 0xE1) {
        const found = readExifOrientation(bytes, offset + 4, length - 2);
        if (found) orientation = found;
      } else if (marker >= 0xC0 && marker <= 0xCF &&
                 marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC) {
        if (offset + 9 > bytes.length) break;
        return {
          width: (bytes[offset + 7] << 8) | bytes[offset + 8],
          height: (bytes[offset + 5] << 8) | bytes[offset + 6],
          orientation: orientation
        };
      }
      offset += 2 + length;
    }
    return null;
  }

  function parseWebp(bytes) {
    if (bytes.length < 30) return null;
    const fourcc = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (fourcc === 'VP8X') {
      return {
        width: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)),
        height: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)),
        orientation: 1
      };
    }
    if (fourcc === 'VP8 ') {
      if (bytes[23] !== 0x9D || bytes[24] !== 0x01 || bytes[25] !== 0x2A) return null;
      return {
        width: (bytes[26] | (bytes[27] << 8)) & 0x3FFF,
        height: (bytes[28] | (bytes[29] << 8)) & 0x3FFF,
        orientation: 1
      };
    }
    if (fourcc === 'VP8L') {
      if (bytes[20] !== 0x2F) return null;
      const bits = (bytes[21] | (bytes[22] << 8) |
        (bytes[23] << 16) | (bytes[24] << 24)) >>> 0;
      return {
        width: (bits & 0x3FFF) + 1,
        height: ((bits >>> 14) & 0x3FFF) + 1,
        orientation: 1
      };
    }
    return null;
  }

  function readDimensions(type, bytes) {
    if (type === 'png') return parsePng(bytes);
    if (type === 'jpeg') return parseJpeg(bytes);
    if (type === 'webp') return parseWebp(bytes);
    return null;
  }

  function loadImage(url) {
    return new Promise(function (resolve, reject) {
      const img = new Image();
      img.decoding = 'async';
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('图片解码失败')); };
      img.src = url;
    });
  }

  /** 头部无法解析尺寸时的兜底；会完整解码一次，受文件大小限制保护。 */
  async function probeDimensions(file) {
    if (typeof createImageBitmap === 'function') {
      let bitmap = null;
      try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
        const result = { width: bitmap.width, height: bitmap.height, orientation: 1 };
        if (bitmap.close) bitmap.close();
        return result;
      } catch (error) {
        if (bitmap && bitmap.close) bitmap.close();
      }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      return { width: img.naturalWidth, height: img.naturalHeight, orientation: 1 };
    } catch (error) {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function readImageInfo(file) {
    const headLength = Math.min(file.size, 1024 * 1024);
    const bytes = new Uint8Array(await file.slice(0, headLength).arrayBuffer());
    const type = detectImageType(bytes);
    if (!type) {
      throw userError('文件内容不是受支持的 PNG / JPG / JPEG / WebP。');
    }
    let dims = readDimensions(type, bytes);
    if (!dims) {
      // 头部无法解析时，只有较小的文件才允许完整探测尺寸，避免超大文件绕过保护。
      if (file.size > core().LIMITS.MAX_PROBE_BYTES) {
        throw userError('无法安全读取图片尺寸，请先压缩图片或换一张图片。');
      }
      dims = await probeDimensions(file);
    }
    if (!dims || !dims.width || !dims.height) {
      throw userError('无法读取图片尺寸，请换一张图片。');
    }

    let width = dims.width;
    let height = dims.height;
    if (dims.orientation >= 5 && dims.orientation <= 8) {
      width = dims.height;
      height = dims.width;
    }

    const info = REAL_TYPES[type];
    return {
      type: type,
      mime: info.mime,
      label: info.label,
      width: width,
      height: height,
      orientation: dims.orientation
    };
  }

  /* ---------------- 解码 ---------------- */

  async function decodeOnce(file, info, token) {
    if (token !== state.decodeToken) return null;
    // 工作图按最大网格密度解码一次，后续拖动像素密度不需要重新解码。
    const working = core().computeWorkingSize(
      info.width,
      info.height,
      core().LIMITS.MAX_DENSITY
    );

    if (typeof createImageBitmap === 'function') {
      let bitmap = null;
      try {
        bitmap = await createImageBitmap(file, {
          imageOrientation: 'from-image',
          resizeWidth: working.width,
          resizeHeight: working.height,
          resizeQuality: 'high'
        });
        if (token !== state.decodeToken) {
          if (bitmap.close) bitmap.close();
          return null;
        }
        const width = bitmap.width;
        const height = bitmap.height;
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) throw new Error('无法创建解码画布');
        ctx.imageSmoothingEnabled = true;
        ctx.drawImage(bitmap, 0, 0, width, height);
        if (bitmap.close) bitmap.close();
        const data = ctx.getImageData(0, 0, width, height).data;
        canvas.width = 0;
        canvas.height = 0;
        return {
          sourceWidth: info.width,
          sourceHeight: info.height,
          width: width,
          height: height,
          data: data
        };
      } catch (error) {
        if (bitmap && bitmap.close) bitmap.close();
        // 继续走 <img> 兼容回退
      }
    }

    const url = URL.createObjectURL(file);
    state.objectUrl = url;
    try {
      const img = await loadImage(url);
      if (token !== state.decodeToken) return null;
      const width = img.naturalWidth;
      const height = img.naturalHeight;
      const dimensionCheck = core().validateSourceDimensions(width, height);
      if (!dimensionCheck.ok) throw userError(dimensionCheck.message);

      const work = core().computeWorkingSize(
        width,
        height,
        core().LIMITS.MAX_DENSITY
      );
      const canvas = document.createElement('canvas');
      canvas.width = work.width;
      canvas.height = work.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('无法创建解码画布');
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(img, 0, 0, work.width, work.height);
      const data = ctx.getImageData(0, 0, work.width, work.height).data;
      canvas.width = 0;
      canvas.height = 0;
      return {
        sourceWidth: width,
        sourceHeight: height,
        width: work.width,
        height: work.height,
        data: data
      };
    } catch (error) {
      if (error && error.userMessage) throw error;
      throw userError('无法解码该图片，请确认文件未损坏或换成 PNG / JPG / WebP。');
    } finally {
      URL.revokeObjectURL(url);
      if (state.objectUrl === url) state.objectUrl = null;
    }
  }

  function decodeImage(file, info, token) {
    return enqueueDecode(function () {
      return decodeOnce(file, info, token);
    }, token);
  }

  /* ---------------- 预览与渲染 ---------------- */

  function makeSourceCanvas(data, width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.putImageData(new ImageData(data, width, height), 0, 0);
    return canvas;
  }

  function renderOriginal(decoded) {
    const source = makeSourceCanvas(decoded.data, decoded.width, decoded.height);
    const scale = Math.min(PREVIEW_SIZE / decoded.width, PREVIEW_SIZE / decoded.height);
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));
    const x = Math.floor((PREVIEW_SIZE - width) / 2);
    const y = Math.floor((PREVIEW_SIZE - height) / 2);

    els.originalCtx.clearRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    els.originalCtx.imageSmoothingEnabled = true;
    els.originalCtx.drawImage(source, x, y, width, height);
    els.originalBox.classList.add('has-image');
    els.originalPlaceholder.hidden = true;
    source.width = 0;
    source.height = 0;
  }

  function renderResult(result) {
    const source = makeSourceCanvas(result.pixels, result.width, result.height);
    const scale = Math.max(
      1,
      Math.floor(Math.min(PREVIEW_SIZE / result.width, PREVIEW_SIZE / result.height))
    );
    const width = result.width * scale;
    const height = result.height * scale;
    const x = Math.floor((PREVIEW_SIZE - width) / 2);
    const y = Math.floor((PREVIEW_SIZE - height) / 2);

    els.resultCtx.clearRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    els.resultCtx.imageSmoothingEnabled = false;
    els.resultCtx.drawImage(source, x, y, width, height);
    els.resultBox.classList.add('has-image');
    els.resultPlaceholder.hidden = true;
    source.width = 0;
    source.height = 0;
  }

  function renderCurrent(token) {
    try {
      const grid = core().computeGridSize(
        state.sourceWidth,
        state.sourceHeight,
        currentDensity()
      );
      const result = core().createResult(
        {
          width: state.workingWidth,
          height: state.workingHeight,
          data: state.workingData
        },
        grid,
        {
          colors: currentColors(),
          dither: currentDither(),
          bayerStrength: currentBayerStrength(),
          edgeStrength: currentEdgeStrength(),
          despeckleStrength: currentDespeckleStrength()
        }
      );
      if (token !== state.renderToken) return;

      state.grid = grid;
      state.result = result;
      state.busy = false;
      state.lastError = '';
      renderResult(result);
      updateMetrics();
      updateExportState();
      if (!els.exportBtn.disabled) {
        setStatus('转换完成，可导出 PNG。', 'ready');
      }
    } catch (error) {
      if (token !== state.renderToken) return;
      state.busy = false;
      state.result = null;
      state.lastError = error && error.message ? error.message : '生成像素结果失败。';
      els.exportBtn.disabled = true;
      updateImportState();
      setStatus(state.lastError, 'error');
    }
  }

  function scheduleRender(delay) {
    if (!state.workingData) return;
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = 0;
    }
    state.renderToken += 1;
    const token = state.renderToken;
    state.busy = true;
    els.exportBtn.disabled = true;
    updateImportState();
    setStatus('正在生成像素结果…', 'busy');

    state.debounceTimer = setTimeout(function () {
      state.debounceTimer = 0;
      if (token !== state.renderToken) return;
      renderCurrent(token);
    }, delay == null ? 160 : delay);
  }

  /* ---------------- 文件入口 ---------------- */

  async function handleFile(file) {
    if (!file) return;
    const token = resetForNewFile(file);

    els.fileInfo.textContent = state.fileName + ' · ' + formatBytes(file.size);
    setStatus('正在检查图片信息…', 'busy');

    try {
      const sizeCheck = core().validateFileSize(file.size);
      if (!sizeCheck.ok) throw userError(sizeCheck.message);

      const info = await readImageInfo(file);
      if (token !== state.decodeToken) return;

      const dimensionCheck = core().validateSourceDimensions(info.width, info.height);
      if (!dimensionCheck.ok) throw userError(dimensionCheck.message);

      state.actualType = info.label;
      state.sourceWidth = info.width;
      state.sourceHeight = info.height;
      updateDensityRange();
      els.fileInfo.textContent = state.fileName + ' · ' + info.label + ' · ' +
        formatBytes(file.size) + ' · ' + info.width + ' × ' + info.height;
      updateMetrics();
      setStatus('正在解码并生成像素结果…', 'busy');

      const decoded = await decodeImage(file, info, token);
      if (!decoded || token !== state.decodeToken) return;

      state.sourceWidth = decoded.sourceWidth;
      state.sourceHeight = decoded.sourceHeight;
      state.workingWidth = decoded.width;
      state.workingHeight = decoded.height;
      state.workingData = decoded.data;
      updateDensityRange();
      renderOriginal(decoded);
      state.grid = core().computeGridSize(state.sourceWidth, state.sourceHeight, currentDensity());
      updateMetrics();
      scheduleRender(0);
    } catch (error) {
      if (token !== state.decodeToken) return;
      failFile(error);
    }
  }

  /* ---------------- PNG 导出 ---------------- */

  function pad2(value) {
    return value < 10 ? '0' + value : String(value);
  }

  function makeFileName() {
    const now = new Date();
    return 'PixelCraft_' +
      now.getFullYear() + pad2(now.getMonth() + 1) + pad2(now.getDate()) + '_' +
      pad2(now.getHours()) + pad2(now.getMinutes()) + pad2(now.getSeconds()) + '.png';
  }

  function canvasToBlob(canvas) {
    return new Promise(function (resolve, reject) {
      try {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob);
          else reject(new Error('PNG 编码失败，请重试或降低放大倍数。'));
        }, 'image/png');
      } catch (error) {
        reject(new Error('PNG 编码失败，请重试或降低放大倍数。'));
      }
    });
  }

  async function exportPng() {
    if (!state.result) {
      setStatus('请先导入图片并生成结果。', 'error');
      return;
    }
    if (state.busy || state.exporting) {
      setStatus('正在处理，请稍候。', 'busy');
      return;
    }

    const result = state.result;
    const scale = currentScale();
    const exportToken = state.decodeToken;
    const size = core().computeExportSize(result.width, result.height, scale);
    if (!size.ok) {
      setStatus(size.message, 'error');
      return;
    }

    state.exporting = true;
    els.exportBtn.disabled = true;
    updateImportState();
    setStatus('正在生成 PNG…', 'busy');

    let canvas = null;
    let objectUrl = null;
    try {
      const scaled = core().upscaleNearest(result.pixels, result.width, result.height, scale);
      canvas = document.createElement('canvas');
      canvas.width = scaled.width;
      canvas.height = scaled.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法创建导出画布。');
      ctx.putImageData(new ImageData(scaled.pixels, scaled.width, scaled.height), 0, 0);

      const blob = await canvasToBlob(canvas);
      if (exportToken !== state.decodeToken) {
        // 导出期间已经换图：丢弃旧结果，不覆盖新文件的状态。
        return;
      }
      const url = URL.createObjectURL(blob);
      objectUrl = url;
      releaseExportUrl();
      exportUrl = url;
      const fileName = makeFileName();
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();

      state.lastExport = {
        fileName: fileName,
        width: scaled.width,
        height: scaled.height,
        scale: scale
      };
      setStatus('PNG 已导出：' + scaled.width + ' × ' + scaled.height, 'ready');

      exportUrlTimer = window.setTimeout(function () {
        exportUrlTimer = 0;
        if (exportUrl === url) exportUrl = null;
        URL.revokeObjectURL(url);
      }, 2000);
      objectUrl = null;
    } catch (error) {
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
        if (exportUrl === objectUrl) exportUrl = null;
      }
      setStatus(
        error && error.message ? error.message : 'PNG 导出失败，请重试。',
        'error'
      );
    } finally {
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      state.exporting = false;
      updateExportState();
    }
  }

  /* ---------------- 导入编辑器 ---------------- */

  function notifyUser(message, type) {
    if (PC.ui && PC.ui.notify) PC.ui.notify(message, type || 'success');
    setStatus(message, type === 'error' ? 'error' : 'ready');
  }

  /** 原文件名去扩展名后追加「像素画」，清理 Windows 非法字符并限制长度。 */
  function buildImportName(fileName) {
    const suffix = '像素画';
    let base = String(fileName || '').trim();
    const dot = base.lastIndexOf('.');
    if (dot > 0) base = base.slice(0, dot);
    base = base
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/g, '');
    if (!base) base = '图片';
    const maxBase = 40 - suffix.length;
    if (base.length > maxBase) base = base.slice(0, maxBase);
    return base + suffix;
  }

  /**
   * 纯校验：不读写项目、不触碰 LocalStorage。
   * 供导入入口与回归测试共用，确保调用方在创建/替换前就能拒绝非法结果。
   */
  function validateImportPayload(result) {
    if (!result) {
      return { ok: false, error: '请先导入图片并生成转换结果。' };
    }
    const width = result.width;
    const height = result.height;
    const sizeMessage = PC.state && PC.state.validateSize
      ? PC.state.validateSize(width, height)
      : '编辑器尺寸校验不可用。';
    if (sizeMessage) return { ok: false, error: sizeMessage };
    if (!Number.isInteger(width) || !Number.isInteger(height)) {
      return { ok: false, error: '转换结果宽高必须是整数，已中止导入。' };
    }
    if (!(result.pixels instanceof Uint8ClampedArray)) {
      return { ok: false, error: '转换结果像素必须是 Uint8ClampedArray，已中止导入。' };
    }
    if (result.pixels.length !== width * height * 4) {
      return { ok: false, error: '转换结果像素长度与宽高不一致，已中止导入。' };
    }
    return {
      ok: true,
      width: width,
      height: height,
      pixels: new Uint8ClampedArray(result.pixels)
    };
  }

  /** 只读取转换完成后的低分辨率网格像素，绝不复用预览 Canvas 或放大 PNG。 */
  function readImportPayload() {
    if (!state.result) {
      return { ok: false, error: '请先导入图片并生成转换结果。' };
    }
    if (state.busy || state.exporting) {
      return { ok: false, error: '正在处理转换或导出，请稍候。' };
    }
    return validateImportPayload(state.result);
  }

  /**
   * 新建作品导入：走 state.create → 写入帧像素 → state.setName → 保存 → 切编辑器。
   * 保存失败时保留完整的内存作品并明确提示，不回滚成半创建状态。
   */
  function importAsNewProject(payloadOverride) {
    const payload = payloadOverride === undefined
      ? readImportPayload()
      : validateImportPayload(payloadOverride);
    if (!payload.ok) {
      notifyUser(payload.error, 'error');
      updateImportState();
      return { ok: false, error: payload.error };
    }

    const previous = PC.state.project;
    const previousDirty = !!(PC.state && PC.state.dirty);
    if (previous && previousDirty &&
        !window.confirm('导入为新建作品会切换当前作品，未保存的修改将丢失，确定继续？')) {
      setStatus('已取消导入。', 'idle');
      return { ok: false, canceled: true };
    }

    if (PC.playback) PC.playback.detach();

    let project = null;
    try {
      project = PC.state.create(payload.width, payload.height);
      if (!project) throw new Error('无法创建该尺寸的作品。');
      project.frames[0].pixels.set(payload.pixels);
      PC.state.setName(buildImportName(state.fileName));
      PC.state.emit();
    } catch (error) {
      // 创建或写入失败：恢复原作品，不留下半创建项目。
      if (previous) {
        PC.state.load(previous);
        if (previousDirty && PC.state.markDirty) PC.state.markDirty();
      } else {
        PC.state.reset();
      }
      if (PC.ui) PC.ui.refresh();
      const message = '导入失败：' + ((error && error.message) || '未知错误') + '。';
      notifyUser(message, 'error');
      updateImportState();
      return { ok: false, error: message };
    }

    PC.history.clearAll();
    PC.renderer.layout(project.width, project.height);
    PC.renderer.render(PC.state.getFrame());

    let saveResult;
    try {
      saveResult = PC.storage && PC.storage.saveWork
        ? PC.storage.saveWork(project)
        : { ok: false, error: '本地保存不可用。' };
    } catch (error) {
      saveResult = { ok: false, error: (error && error.message) || '本地保存异常。' };
    }

    if (saveResult.ok) {
      PC.state.markSaved();
    } else {
      PC.state.markDirty();
    }
    if (PC.ui) PC.ui.refresh();
    if (PC.studio) {
      PC.studio.refresh();
      if (PC.studio.enterEditor) PC.studio.enterEditor();
    }

    state.lastImport = {
      mode: 'new',
      ok: true,
      saved: !!saveResult.ok,
      projectId: project.id,
      width: project.width,
      height: project.height,
      error: saveResult.ok ? '' : (saveResult.error || '保存失败。')
    };
    updateImportState();

    if (saveResult.ok) {
      notifyUser('已导入为新作品「' + project.name + '」。', 'success');
    } else {
      notifyUser('作品已导入编辑器，但保存失败：' + (saveResult.error || '未知错误'), 'error');
    }
    return state.lastImport;
  }

  /**
   * 替换当前帧：尺寸必须完全一致；用 beginStroke/commitStroke 记录整帧旧像素，
   * 撤销恢复旧帧、重做恢复新帧，其他帧不参与。
   */
  function replaceCurrentFrame(payloadOverride) {
    const payload = payloadOverride === undefined
      ? readImportPayload()
      : validateImportPayload(payloadOverride);
    if (!payload.ok) {
      notifyUser(payload.error, 'error');
      updateImportState();
      return { ok: false, error: payload.error };
    }

    const project = PC.state.project;
    const frame = PC.state.getFrame ? PC.state.getFrame() : null;
    if (!project || !frame) {
      notifyUser('当前没有可替换的活动作品帧。', 'error');
      updateImportState();
      return { ok: false, error: '当前没有可替换的活动作品帧。' };
    }
    if (project.width !== payload.width || project.height !== payload.height) {
      const message = '当前作品 ' + project.width + ' × ' + project.height +
        '，转换结果 ' + payload.width + ' × ' + payload.height +
        ' 尺寸不一致，不能替换。';
      notifyUser(message, 'error');
      updateImportState();
      return { ok: false, error: message };
    }
    if (PC.playback && PC.playback.isPlaying()) {
      notifyUser('播放中不能替换当前帧，请先停止播放。', 'error');
      return { ok: false, error: '播放中不能替换当前帧。' };
    }
    if (!PC.history || !PC.history.beginStroke || !PC.history.commitStroke) {
      notifyUser('撤销系统不可用，已中止替换。', 'error');
      return { ok: false, error: '撤销系统不可用。' };
    }
    if (!window.confirm('将当前帧完全替换为 ' + payload.width + ' × ' + payload.height +
        ' 的转换结果，其他帧不变。替换后可用撤销恢复，确定继续？')) {
      setStatus('已取消替换。', 'idle');
      return { ok: false, canceled: true };
    }

    const before = new Uint8ClampedArray(frame.pixels);
    let changed = false;
    PC.history.beginStroke();
    try {
      frame.pixels.set(payload.pixels);
      changed = PC.history.commitStroke();
    } catch (error) {
      // 写入异常时恢复旧帧并清掉 pending 快照，避免留下悬空历史。
      try { frame.pixels.set(before); } catch (restoreError) { /* 保持原数据 */ }
      if (PC.history.cancelStroke) {
        PC.history.cancelStroke();
      } else {
        try { PC.history.commitStroke(); } catch (commitError) { /* 兼容旧历史实现 */ }
      }
      const message = '替换失败：' + ((error && error.message) || '未知错误') + '。';
      notifyUser(message, 'error');
      if (PC.ui) PC.ui.refresh();
      updateImportState();
      return { ok: false, error: message };
    }

    if (changed && PC.state.markDirty) PC.state.markDirty();
    PC.renderer.render(frame);
    if (PC.ui) PC.ui.refresh();
    if (PC.studio) PC.studio.refresh();

    state.lastImport = {
      mode: 'replace',
      ok: true,
      saved: false,
      changed: changed,
      width: project.width,
      height: project.height,
      error: ''
    };
    updateImportState();

    if (changed) {
      notifyUser('已替换当前帧（' + project.width + ' × ' + project.height + '），可用撤销恢复。', 'success');
    } else {
      notifyUser('当前帧像素与转换结果相同，无需替换。', 'success');
    }
    return state.lastImport;
  }

  /* ---------------- 事件绑定 ---------------- */

  function handleDensityInput() {
    markCustom();
    els.densityValue.textContent = els.density.value + ' px';
    if (state.workingData) scheduleRender(160);
  }

  function handleDensityChange() {
    markCustom();
    els.densityValue.textContent = els.density.value + ' px';
    if (state.workingData) scheduleRender(0);
  }

  function handleColorsChange() {
    markCustom();
    if (state.workingData) scheduleRender(0);
  }

  function handleDitherChange() {
    markCustom();
    updateBayerControl();
    if (state.workingData) scheduleRender(0);
  }

  function handleBayerInput() {
    markCustom();
    if (els.bayerValue) els.bayerValue.textContent = els.bayerStrength.value + '%';
    if (state.workingData) scheduleRender(140);
  }

  function handleBayerChange() {
    markCustom();
    if (els.bayerValue) els.bayerValue.textContent = els.bayerStrength.value + '%';
    if (state.workingData) scheduleRender(0);
  }

  function handleEdgeInput() {
    markCustom();
    if (els.edgeValue) els.edgeValue.textContent = els.edgeStrength.value + '%';
    if (state.workingData) scheduleRender(140);
  }

  function handleEdgeChange() {
    markCustom();
    if (els.edgeValue) els.edgeValue.textContent = els.edgeStrength.value + '%';
    if (state.workingData) scheduleRender(0);
  }

  function handleDespeckleInput() {
    markCustom();
    if (els.despeckleValue) els.despeckleValue.textContent = els.despeckleStrength.value + '%';
    if (state.workingData) scheduleRender(140);
  }

  function handleDespeckleChange() {
    markCustom();
    if (els.despeckleValue) els.despeckleValue.textContent = els.despeckleStrength.value + '%';
    if (state.workingData) scheduleRender(0);
  }

  function handleScaleChange() {
    updateMetrics();
    updateExportState();
    if (state.result) {
      const size = core().computeExportSize(state.result.width, state.result.height, currentScale());
      if (size.ok) {
        setStatus('导出尺寸已更新：' + size.width + ' × ' + size.height + '。', 'ready');
      }
    }
  }

  function bind() {
    els.fileInput.addEventListener('change', function () {
      const file = els.fileInput.files && els.fileInput.files[0];
      handleFile(file || null);
    });

    els.drop.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        els.fileInput.click();
      }
    });

    els.density.addEventListener('input', handleDensityInput);
    els.density.addEventListener('change', handleDensityChange);
    els.colors.addEventListener('change', handleColorsChange);
    els.dither.addEventListener('change', handleDitherChange);
    els.bayerStrength.addEventListener('input', handleBayerInput);
    els.bayerStrength.addEventListener('change', handleBayerChange);
    els.edgeStrength.addEventListener('input', handleEdgeInput);
    els.edgeStrength.addEventListener('change', handleEdgeChange);
    els.despeckleStrength.addEventListener('input', handleDespeckleInput);
    els.despeckleStrength.addEventListener('change', handleDespeckleChange);
    els.presets.addEventListener('click', handlePresetClick);
    els.scale.addEventListener('change', handleScaleChange);
    els.exportBtn.addEventListener('click', exportPng);
    if (els.applyBtn) els.applyBtn.addEventListener('click', function () { importAsNewProject(); });
    if (els.replaceBtn) els.replaceBtn.addEventListener('click', function () { replaceCurrentFrame(); });
  }

  function cache() {
    const view = byId('view-convert');
    if (!view) return false;

    els = {
      view: view,
      drop: byId('convert-drop'),
      fileInput: byId('convert-file'),
      fileInfo: byId('convert-file-info'),
      status: byId('convert-status'),
      originalBox: byId('convert-original-box'),
      originalCanvas: byId('convert-original-canvas'),
      originalPlaceholder: byId('convert-original-placeholder'),
      resultBox: byId('convert-result-box'),
      resultCanvas: byId('convert-result-canvas'),
      resultPlaceholder: byId('convert-result-placeholder'),
      originalSize: byId('convert-original-size'),
      gridSize: byId('convert-grid-size'),
      outputSize: byId('convert-output-size'),
      paletteSize: byId('convert-palette-size'),
      density: byId('convert-density'),
      densityValue: byId('convert-density-value'),
      colors: byId('convert-colors'),
      dither: byId('convert-dither'),
      bayerField: byId('convert-bayer-field'),
      bayerStrength: byId('convert-bayer'),
      bayerValue: byId('convert-bayer-value'),
      edgeStrength: byId('convert-edge'),
      edgeValue: byId('convert-edge-value'),
      despeckleStrength: byId('convert-speckle'),
      despeckleValue: byId('convert-speckle-value'),
      presets: byId('convert-presets'),
      presetState: byId('convert-preset-state'),
      scale: byId('convert-scale'),
      exportBtn: byId('btn-convert-export'),
      applyBtn: byId('btn-convert-apply'),
      replaceBtn: byId('btn-convert-replace'),
      importNote: byId('convert-import-note')
    };

    if (!els.fileInput || !els.drop || !els.status || !els.fileInfo ||
        !els.density || !els.colors || !els.dither || !els.bayerStrength ||
        !els.edgeStrength || !els.despeckleStrength ||
        !els.presets || !els.presetState || !els.scale || !els.exportBtn ||
        !els.originalCanvas || !els.resultCanvas) {
      return false;
    }

    els.originalCtx = els.originalCanvas.getContext('2d');
    els.resultCtx = els.resultCanvas.getContext('2d');
    return !!(els.originalCtx && els.resultCtx);
  }

  function init() {
    if (state.initialized) return false;
    if (!cache()) return false;

    els.originalCanvas.width = PREVIEW_SIZE;
    els.originalCanvas.height = PREVIEW_SIZE;
    els.resultCanvas.width = PREVIEW_SIZE;
    els.resultCanvas.height = PREVIEW_SIZE;

    bind();
    clearPreview();
    updateMetrics();
    updateBayerControl();
    updateEffectOutputs();
    updatePresetUI();
    els.exportBtn.disabled = true;
    updateImportState();
    state.initialized = true;
    setStatus('等待导入图片', 'idle');

    if (PC.state && PC.state.on) {
      PC.state.on(function () {
        if (state.initialized) updateImportState();
      });
    }
    if (PC.convertCore && PC.convertCore.init) PC.convertCore.init();
    return true;
  }

  function onEnter() {
    if (!state.initialized) init();
    updateImportState();
    if (state.initialized && !state.fileName) setStatus('等待导入图片', 'idle');
  }

  function onLeave() {
    // Phase 1 的异步任务都带有令牌校验，切换视图不会影响编辑器状态。
    // 保留钩子给后续阶段做任务取消/清理。
  }

  function getState() {
    return {
      initialized: state.initialized,
      fileName: state.fileName,
      actualType: state.actualType,
      sourceWidth: state.sourceWidth,
      sourceHeight: state.sourceHeight,
      workingWidth: state.workingWidth,
      workingHeight: state.workingHeight,
      density: currentDensity(),
      colors: currentColors(),
      dither: currentDither(),
      bayerStrength: currentBayerStrength(),
      edgeStrength: currentEdgeStrength(),
      despeckleStrength: currentDespeckleStrength(),
      preset: state.presetId,
      scale: currentScale(),
      grid: state.grid ? {
        width: state.grid.width,
        height: state.grid.height,
        contentWidth: state.grid.contentWidth,
        contentHeight: state.grid.contentHeight,
        offsetX: state.grid.offsetX,
        offsetY: state.grid.offsetY,
        density: state.grid.density
      } : null,
      result: state.result ? {
        width: state.result.width,
        height: state.result.height,
        pixelLength: state.result.pixels.length,
        paletteSize: state.result.paletteSize,
        colorLimit: state.result.colorLimit,
        dither: state.result.dither,
        bayerStrength: state.result.bayerStrength,
        edgeStrength: state.result.edgeStrength,
        despeckleStrength: state.result.despeckleStrength,
        despeckleChanged: state.result.despeckleChanged,
        palette: Array.from(state.result.palette),
        pixels: state.result.pixels
      } : null,
      busy: state.busy,
      exporting: state.exporting,
      lastError: state.lastError,
      lastExport: state.lastExport,
      lastImport: state.lastImport
    };
  }

  PC.convert = {
    version: VERSION,
    init: init,
    onEnter: onEnter,
    onLeave: onLeave,
    importAsNewProject: importAsNewProject,
    replaceCurrentFrame: replaceCurrentFrame,
    validateImportPayload: validateImportPayload,
    getState: getState
  };
})(window.PC = window.PC || {});
