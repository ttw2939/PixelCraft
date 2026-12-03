/* PixelCraft · convert-core
 * 图片像素转换的纯逻辑层（Phase 3）。
 * 只处理尺寸与 Uint8ClampedArray，不访问 DOM、不读取 PC.state、
 * 不负责文件解码与下载。解码、Canvas、Blob 与 UI 都在 convert.js。
 */
(function (PC) {
  'use strict';

  const VERSION = 'v1.0.0';

  /*
   * 集中定义的尺寸与安全限制。
   * 取值理由：
   * - 文件 30 MB：避免误选超大原图造成解码失败或长时间卡顿，常规像素化素材远小于此值。
   * - 头部无法解析时，仅对 ≤10 MB 文件做完整尺寸探测，防止回退路径绕过超大图保护。
   * - 源图 24 MP / 单边 12000 px：覆盖常见手机照片，同时限制一次性解码的内存峰值。
   * - 工作图长边 1024 px：最多约 4 MB RGBA，足以给 512 网格提供 2 倍超采样。
   * - 网格 8~512 px、总量 262144：与现有编辑器画布尺寸体系一致。
   * - 导出 4096 px / 16.7 M 像素：与现有导出器保守画布上限一致。
   */
  const LIMITS = Object.freeze({
    MAX_FILE_BYTES: 30 * 1024 * 1024,
    MAX_PROBE_BYTES: 10 * 1024 * 1024,
    MAX_SOURCE_PIXELS: 24 * 1000 * 1000,
    MAX_SOURCE_SIDE: 12000,
    MAX_WORKING_SIDE: 1024,
    MIN_GRID_SIDE: 8,
    MAX_GRID_SIDE: 512,
    MAX_GRID_PIXELS: 262144,
    MIN_DENSITY: 16,
    MAX_DENSITY: 512,
    MIN_COLORS: 8,
    MAX_COLORS: 128,
    MIN_BAYER_STRENGTH: 0,
    MAX_BAYER_STRENGTH: 100,
    MIN_EDGE_STRENGTH: 0,
    MAX_EDGE_STRENGTH: 100,
    MIN_DESPECKLE_STRENGTH: 0,
    MAX_DESPECKLE_STRENGTH: 100,
    MAX_EXPORT_SCALE: 8,
    MAX_EXPORT_SIDE: 4096,
    MAX_EXPORT_PIXELS: 16777216
  });

  const DITHER_MODES = Object.freeze(['none', 'bayer', 'floyd', 'atkinson']);
  const BAYER4 = Object.freeze([
    0, 8, 2, 10,
    12, 4, 14, 6,
    3, 11, 1, 9,
    15, 7, 13, 5
  ]);

  /*
   * 预设不是只改高亮：每个预设同时映射密度、颜色数、抖动与 Bayer 强度。
   * 数值按实际效果调过：8bit 强 Bayer + 轮廓，16bit 轻 Bayer，modern 干净高密度，复古抖动 8 色 Floyd。
   * edge/despeckle 为 Phase 3 后处理默认值；dither 预设两项都是 0，保持纯 Phase 2 效果。
   */
  const PRESETS = Object.freeze({
    '8bit': Object.freeze({
      id: '8bit', label: '8-bit 复古',
      density: 96, colors: 16, dither: 'bayer', bayerStrength: 35,
      edge: 30, despeckle: 10
    }),
    '16bit': Object.freeze({
      id: '16bit', label: '16-bit 游戏',
      density: 128, colors: 32, dither: 'bayer', bayerStrength: 15,
      edge: 20, despeckle: 20
    }),
    'modern': Object.freeze({
      id: 'modern', label: '现代像素插画',
      density: 192, colors: 64, dither: 'none', bayerStrength: 0,
      edge: 10, despeckle: 30
    }),
    'dither': Object.freeze({
      id: 'dither', label: '复古抖动',
      density: 64, colors: 8, dither: 'floyd', bayerStrength: 0,
      edge: 0, despeckle: 0
    })
  });

  const CAPABILITIES = {
    decode: false,      // 解码由 convert.js 负责
    resize: true,       // 面积平均降采样
    preprocess: false,
    quantize: true,     // Median Cut 调色板
    dither: true,       // Bayer / Floyd–Steinberg / Atkinson
    edge: true,          // Sobel 边缘增强
    despeckle: true,     // 保守色块优化
    upscale: true,      // 整数倍最近邻放大
    worker: false
  };

  let initialized = false;

  function status() {
    return {
      version: VERSION,
      initialized: initialized,
      ready: true,
      capabilities: Object.assign({}, CAPABILITIES)
    };
  }

  function init() {
    initialized = true;
    return status();
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function isPositiveInteger(value) {
    return Number.isFinite(value) && value > 0 && Math.floor(value) === value;
  }

  /** 校验源图尺寸并返回用户可读的错误信息。 */
  function validateSourceDimensions(width, height) {
    if (!isPositiveInteger(width) || !isPositiveInteger(height)) {
      return { ok: false, message: '图片尺寸无效，无法解码。' };
    }
    const longest = Math.max(width, height);
    const pixels = width * height;
    if (pixels > LIMITS.MAX_SOURCE_PIXELS) {
      return {
        ok: false,
        message: '图片像素总量 ' + pixels + ' 超过 ' +
          (LIMITS.MAX_SOURCE_PIXELS / 1000000) + ' MP 限制。'
      };
    }
    if (longest > LIMITS.MAX_SOURCE_SIDE) {
      return {
        ok: false,
        message: '图片单边 ' + longest + ' px 超过 ' + LIMITS.MAX_SOURCE_SIDE + ' px 限制。'
      };
    }
    return { ok: true, message: '' };
  }

  function validateFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return { ok: false, message: '文件为空或大小无效。' };
    }
    if (bytes > LIMITS.MAX_FILE_BYTES) {
      return {
        ok: false,
        message: '文件大小 ' + (bytes / (1024 * 1024)).toFixed(1) +
          ' MB 超过 ' + (LIMITS.MAX_FILE_BYTES / (1024 * 1024)) + ' MB 限制。'
      };
    }
    return { ok: true, message: '' };
  }

  /**
   * 计算输出网格与内容区域。
   * - density 是网格长边目标，但不会超过源图长边，避免对源图做无意义的上采样。
   * - 内容尺寸按原图比例取整；短边不足 8 px 时，网格短边补到 8 px，
   *   内容居中，四周为透明留边，不做拉伸。
   */
  function computeGridSize(sourceWidth, sourceHeight, density) {
    if (!isPositiveInteger(sourceWidth) || !isPositiveInteger(sourceHeight)) {
      throw new Error('源图尺寸无效');
    }

    const sourceLong = Math.max(sourceWidth, sourceHeight);
    const maxDensity = Math.max(
      LIMITS.MIN_DENSITY,
      Math.min(LIMITS.MAX_DENSITY, sourceLong)
    );
    const target = clamp(
      Math.round(Number(density) || LIMITS.MIN_DENSITY),
      LIMITS.MIN_DENSITY,
      maxDensity
    );

    const scale = target / sourceLong;
    const contentWidth = clamp(Math.round(sourceWidth * scale), 1, sourceWidth);
    const contentHeight = clamp(Math.round(sourceHeight * scale), 1, sourceHeight);

    const gridWidth = clamp(Math.max(LIMITS.MIN_GRID_SIDE, contentWidth), 1, LIMITS.MAX_GRID_SIDE);
    const gridHeight = clamp(Math.max(LIMITS.MIN_GRID_SIDE, contentHeight), 1, LIMITS.MAX_GRID_SIDE);

    if (gridWidth * gridHeight > LIMITS.MAX_GRID_PIXELS) {
      throw new Error('输出网格超过 262144 像素限制');
    }

    return {
      width: gridWidth,
      height: gridHeight,
      contentWidth: contentWidth,
      contentHeight: contentHeight,
      offsetX: Math.floor((gridWidth - contentWidth) / 2),
      offsetY: Math.floor((gridHeight - contentHeight) / 2),
      density: target,
      sourceWidth: sourceWidth,
      sourceHeight: sourceHeight
    };
  }

  /** 解码后工作图尺寸：最多 2 倍于最大网格，且不超过源图分辨率。 */
  function computeWorkingSize(sourceWidth, sourceHeight, density) {
    const sourceLong = Math.max(sourceWidth, sourceHeight);
    const desired = Math.min(
      LIMITS.MAX_WORKING_SIDE,
      Math.max(512, (Number(density) || LIMITS.MIN_DENSITY) * 2)
    );
    const workingLong = Math.min(sourceLong, desired);
    const scale = workingLong / sourceLong;
    return {
      width: Math.max(1, Math.round(sourceWidth * scale)),
      height: Math.max(1, Math.round(sourceHeight * scale))
    };
  }

  /** 为目的地坐标预计算源图覆盖区间与权重。 */
  function buildRanges(dstSize, srcSize) {
    const ranges = new Array(dstSize);
    const step = srcSize / dstSize;
    for (let d = 0; d < dstSize; d += 1) {
      const start = d * step;
      const end = (d + 1) * step;
      const first = Math.floor(start);
      const last = Math.min(srcSize, Math.ceil(end));
      const items = [];
      let area = 0;
      for (let i = first; i < last; i += 1) {
        const weight = Math.min(i + 1, end) - Math.max(i, start);
        if (weight > 0) {
          items.push(i, weight);
          area += weight;
        }
      }
      ranges[d] = { items: items, area: area };
    }
    return ranges;
  }

  /**
   * 面积平均降采样，保留透明通道。
   * 使用预乘 alpha 求颜色，避免透明像素把颜色带到边缘；
   * 透明留边区域写入 (0,0,0,0)。
   */
  function downsampleToGrid(source, grid) {
    const srcWidth = source.width;
    const srcHeight = source.height;
    const src = source.data;
    if (!isPositiveInteger(srcWidth) || !isPositiveInteger(srcHeight) || !src) {
      throw new Error('源图数据无效');
    }
    if (src.length !== srcWidth * srcHeight * 4) {
      throw new Error('源图像素长度与尺寸不一致');
    }

    const outWidth = grid.width;
    const outHeight = grid.height;
    const contentWidth = grid.contentWidth;
    const contentHeight = grid.contentHeight;
    const out = new Uint8ClampedArray(outWidth * outHeight * 4);
    const xRanges = buildRanges(contentWidth, srcWidth);
    const yRanges = buildRanges(contentHeight, srcHeight);

    for (let dy = 0; dy < contentHeight; dy += 1) {
      const yRange = yRanges[dy];
      for (let dx = 0; dx < contentWidth; dx += 1) {
        const xRange = xRanges[dx];
        const totalArea = xRange.area * yRange.area;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumA = 0;
        let weightSum = 0;

        for (let yi = 0; yi < yRange.items.length; yi += 2) {
          const sy = yRange.items[yi];
          const wy = yRange.items[yi + 1];
          const rowOffset = sy * srcWidth;
          for (let xi = 0; xi < xRange.items.length; xi += 2) {
            const sx = xRange.items[xi];
            const wx = xRange.items[xi + 1];
            const index = (rowOffset + sx) * 4;
            const alpha = src[index + 3];
            const area = wx * wy;
            sumA += alpha * area;
            if (alpha > 0) {
              const weight = area * (alpha / 255);
              sumR += src[index] * weight;
              sumG += src[index + 1] * weight;
              sumB += src[index + 2] * weight;
              weightSum += weight;
            }
          }
        }

        const outIndex = ((grid.offsetY + dy) * outWidth + (grid.offsetX + dx)) * 4;
        if (weightSum > 0) {
          out[outIndex] = Math.round(sumR / weightSum);
          out[outIndex + 1] = Math.round(sumG / weightSum);
          out[outIndex + 2] = Math.round(sumB / weightSum);
          out[outIndex + 3] = Math.round(sumA / totalArea);
        } else {
          out[outIndex] = 0;
          out[outIndex + 1] = 0;
          out[outIndex + 2] = 0;
          out[outIndex + 3] = 0;
        }
      }
    }

    return out;
  }

  /** 计算 PNG 输出尺寸，并检查浏览器画布上限。 */
  function computeExportSize(gridWidth, gridHeight, scale) {
    if (!isPositiveInteger(gridWidth) || !isPositiveInteger(gridHeight)) {
      return { ok: false, message: '网格尺寸无效。' };
    }
    const factor = Math.floor(Number(scale));
    if (!Number.isFinite(factor) || factor < 1 || factor > LIMITS.MAX_EXPORT_SCALE) {
      return { ok: false, message: '放大倍数必须在 1~' + LIMITS.MAX_EXPORT_SCALE + ' 之间。' };
    }
    const width = gridWidth * factor;
    const height = gridHeight * factor;
    if (width > LIMITS.MAX_EXPORT_SIDE || height > LIMITS.MAX_EXPORT_SIDE) {
      return {
        ok: false,
        message: '导出尺寸 ' + width + '×' + height + ' 超过单边 ' +
          LIMITS.MAX_EXPORT_SIDE + ' px 限制。'
      };
    }
    if (width * height > LIMITS.MAX_EXPORT_PIXELS) {
      return {
        ok: false,
        message: '导出像素总量 ' + (width * height) + ' 超过 ' +
          LIMITS.MAX_EXPORT_PIXELS + ' 限制。'
      };
    }
    return { ok: true, width: width, height: height, scale: factor, message: '' };
  }

  /** 整数倍最近邻放大：每个源像素复制成 scale×scale 的纯色块。 */
  function upscaleNearest(pixels, width, height, scale) {
    const size = computeExportSize(width, height, scale);
    if (!size.ok) throw new Error(size.message);
    if (!pixels || pixels.length !== width * height * 4) {
      throw new Error('像素数据长度与尺寸不一致');
    }

    const factor = size.scale;
    const outWidth = size.width;
    const outHeight = size.height;
    const out = new Uint8ClampedArray(outWidth * outHeight * 4);
    const row = new Uint8ClampedArray(outWidth * 4);

    for (let sy = 0; sy < height; sy += 1) {
      for (let sx = 0; sx < width; sx += 1) {
        const sourceIndex = (sy * width + sx) * 4;
        const r = pixels[sourceIndex];
        const g = pixels[sourceIndex + 1];
        const b = pixels[sourceIndex + 2];
        const a = pixels[sourceIndex + 3];
        let target = sx * factor * 4;
        for (let k = 0; k < factor; k += 1) {
          row[target] = r;
          row[target + 1] = g;
          row[target + 2] = b;
          row[target + 3] = a;
          target += 4;
        }
      }
      const rowStart = sy * factor * outWidth * 4;
      for (let k = 0; k < factor; k += 1) {
        out.set(row, rowStart + k * outWidth * 4);
      }
    }

    return { width: outWidth, height: outHeight, pixels: out, scale: factor };
  }

  function normalizeColorCount(value) {
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) return LIMITS.MIN_COLORS;
    return clamp(number, LIMITS.MIN_COLORS, LIMITS.MAX_COLORS);
  }

  function normalizeDither(value) {
    return DITHER_MODES.indexOf(value) >= 0 ? value : 'none';
  }

  function normalizeBayerStrength(value) {
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) return 60;
    return clamp(number, LIMITS.MIN_BAYER_STRENGTH, LIMITS.MAX_BAYER_STRENGTH);
  }

  function normalizeEdgeStrength(value) {
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) return 0;
    return clamp(number, LIMITS.MIN_EDGE_STRENGTH, LIMITS.MAX_EDGE_STRENGTH);
  }

  function normalizeDespeckleStrength(value) {
    const number = Math.round(Number(value));
    if (!Number.isFinite(number)) return 0;
    return clamp(number, LIMITS.MIN_DESPECKLE_STRENGTH, LIMITS.MAX_DESPECKLE_STRENGTH);
  }

  function smoothstep(edge0, edge1, value) {
    if (edge0 === edge1) return value >= edge1 ? 1 : 0;
    const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  /** Rec.709 相对亮度；只用于边缘检测，不改变颜色本身。 */
  function rgbLuminance(r, g, b) {
    return r * 0.2126 + g * 0.7152 + b * 0.0722;
  }

  /**
   * 在网格上计算 Sobel 梯度。
   * strictOpaque=true 时，透明/半透明邻居用中心像素亮度替代，
   * 防止透明边界因为“0 亮度”被误判成黑色边缘。
   */
  function sobelMaps(pixels, width, height, strictOpaque) {
    const size = width * height;
    const luminance = new Float32Array(size);
    const gx = new Float32Array(size);
    const gy = new Float32Array(size);
    const average = new Float32Array(size);

    for (let i = 0, p = 0; i < pixels.length; i += 4, p += 1) {
      if (pixels[i + 3]) {
        luminance[p] = rgbLuminance(pixels[i], pixels[i + 1], pixels[i + 2]);
      }
    }

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const p = y * width + x;
        const alpha = pixels[p * 4 + 3];
        if (!alpha || (strictOpaque && alpha !== 255)) continue;
        const center = luminance[p];

        function sample(dx, dy) {
          const sx = x + dx;
          const sy = y + dy;
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) return center;
          const q = sy * width + sx;
          const sampleAlpha = pixels[q * 4 + 3];
          if (!sampleAlpha || (strictOpaque && sampleAlpha !== 255)) return center;
          return luminance[q];
        }

        const tl = sample(-1, -1);
        const tc = sample(0, -1);
        const tr = sample(1, -1);
        const ml = sample(-1, 0);
        const mr = sample(1, 0);
        const bl = sample(-1, 1);
        const bc = sample(0, 1);
        const br = sample(1, 1);
        gx[p] = -tl + tr - 2 * ml + 2 * mr - bl + br;
        gy[p] = -tl - 2 * tc - tr + bl + 2 * bc + br;
        average[p] = (tl + tc + tr + ml + mr + bl + bc + br) / 8;
      }
    }

    return { gx: gx, gy: gy, luminance: luminance, average: average };
  }

  /** 公开的 Sobel 梯度，供测试与后续扩展读取。 */
  function sobelGradients(pixels, width, height) {
    if (!pixels || pixels.length !== width * height * 4) {
      throw new Error('像素数据长度与尺寸不一致');
    }
    const maps = sobelMaps(pixels, width, height, false);
    const magnitude = new Float32Array(width * height);
    for (let i = 0; i < magnitude.length; i += 1) {
      magnitude[i] = Math.sqrt(maps.gx[i] * maps.gx[i] + maps.gy[i] * maps.gy[i]);
    }
    return {
      gx: maps.gx,
      gy: maps.gy,
      magnitude: magnitude,
      luminance: maps.luminance
    };
  }

  /**
   * Sobel 边缘增强（原地修改 RGB，alpha 不变）。
   * 只在 alpha=255 的像素上工作；明显边缘按亮度对比压暗暗侧、轻微提亮亮侧，
   * 最大压暗到原色的 40%，不会把边缘统一替换为纯黑。
   */
  function applySobelEdgeInPlace(pixels, width, height, strength) {
    const amount = normalizeEdgeStrength(strength);
    if (!pixels || pixels.length !== width * height * 4) {
      throw new Error('像素数据长度与尺寸不一致');
    }
    if (!amount) return { pixels: pixels, strength: 0, changed: 0 };

    const maps = sobelMaps(pixels, width, height, true);
    let changed = 0;
    for (let p = 0; p < width * height; p += 1) {
      const i = p * 4;
      if (pixels[i + 3] !== 255) continue;
      const magnitude = Math.sqrt(maps.gx[p] * maps.gx[p] + maps.gy[p] * maps.gy[p]);
      const normalized = Math.min(1, magnitude / 1020);
      const edge = smoothstep(0.08, 0.45, normalized);
      if (edge <= 0.001) continue;

      const ratio = (amount / 100) * edge;
      const factor = maps.luminance[p] <= maps.average[p]
        ? 1 - ratio * 0.6
        : 1 + ratio * 0.25;
      const bounded = clamp(factor, 0.35, 1.25);
      const r = clamp(Math.round(pixels[i] * bounded), 0, 255);
      const g = clamp(Math.round(pixels[i + 1] * bounded), 0, 255);
      const b = clamp(Math.round(pixels[i + 2] * bounded), 0, 255);
      if (r !== pixels[i] || g !== pixels[i + 1] || b !== pixels[i + 2]) {
        pixels[i] = r;
        pixels[i + 1] = g;
        pixels[i + 2] = b;
        changed += 1;
      }
    }
    return { pixels: pixels, strength: amount, changed: changed };
  }

  /**
   * 保守色块优化（原地修改 RGB 与 palette index，alpha 不变）。
   * 8 邻域中，只有当中心色几乎没有同色支持、某个邻居色占据绝对多数，
   * 且中心与替换色不是高对比细节时才替换为多数邻居色，不做平均/模糊。
   */
  function optimizeColorBlocksInPlace(pixels, width, height, palette, indices, strength) {
    const amount = normalizeDespeckleStrength(strength);
    if (!pixels || pixels.length !== width * height * 4 || !palette || !indices) {
      throw new Error('色块优化参数无效');
    }
    if (!amount) return { pixels: pixels, strength: 0, changed: 0 };

    const paletteSize = palette.length / 3;
    const source = indices.slice();
    const counts = new Uint16Array(paletteSize);
    const minDominant = amount >= 70 ? 5 : amount >= 40 ? 6 : 7;
    const maxOwn = amount >= 70 ? 1 : 0;
    let changed = 0;

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const p = y * width + x;
        const i = p * 4;
        if (pixels[i + 3] !== 255) continue;

        let boundary = false;
        counts.fill(0);
        for (let dy = -1; dy <= 1 && !boundary; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (!dx && !dy) continue;
            const sx = x + dx;
            const sy = y + dy;
            if (sx < 0 || sy < 0 || sx >= width || sy >= height) {
              boundary = true;
              break;
            }
            const q = sy * width + sx;
            if (pixels[q * 4 + 3] !== 255) {
              boundary = true;
              break;
            }
            counts[source[q]] += 1;
          }
        }
        if (boundary) continue;

        const centerIndex = source[p];
        const ownCount = counts[centerIndex];
        let dominantIndex = centerIndex;
        let dominantCount = 0;
        let secondCount = 0;
        for (let k = 0; k < paletteSize; k += 1) {
          const count = counts[k];
          if (count > dominantCount) {
            secondCount = dominantCount;
            dominantCount = count;
            dominantIndex = k;
          } else if (count > secondCount) {
            secondCount = count;
          }
        }
        if (ownCount > maxOwn || dominantCount < minDominant) continue;
        if (dominantIndex === centerIndex) continue;
        if (dominantCount - secondCount < 3) continue;

        const ci = centerIndex * 3;
        const di = dominantIndex * 3;
        const dr = palette[di] - palette[ci];
        const dg = palette[di + 1] - palette[ci + 1];
        const db = palette[di + 2] - palette[ci + 2];
        if (dr * dr + dg * dg + db * db >= 80 * 80) continue;

        pixels[i] = palette[di];
        pixels[i + 1] = palette[di + 1];
        pixels[i + 2] = palette[di + 2];
        indices[p] = dominantIndex;
        changed += 1;
      }
    }
    return { pixels: pixels, strength: amount, changed: changed };
  }

  /** 统计不透明/半透明像素的实际 RGB 分布；alpha=0 的像素完全排除。 */
  function buildHistogram(pixels) {
    const map = new Map();
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] === 0) continue;
      const key = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2];
      const count = map.get(key);
      map.set(key, count === undefined ? 1 : count + 1);
    }

    const size = map.size;
    const colors = new Uint8Array(size * 3);
    const counts = new Uint32Array(size);
    let index = 0;
    map.forEach(function (count, key) {
      colors[index * 3] = (key >> 16) & 0xff;
      colors[index * 3 + 1] = (key >> 8) & 0xff;
      colors[index * 3 + 2] = key & 0xff;
      counts[index] = count;
      index += 1;
    });
    return { colors: colors, counts: counts, size: size };
  }

  function makeBox(order, start, end, colors, counts) {
    let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
    let total = 0;
    for (let i = start; i < end; i += 1) {
      const index = order[i];
      const r = colors[index * 3];
      const g = colors[index * 3 + 1];
      const b = colors[index * 3 + 2];
      if (r < rMin) rMin = r;
      if (r > rMax) rMax = r;
      if (g < gMin) gMin = g;
      if (g > gMax) gMax = g;
      if (b < bMin) bMin = b;
      if (b > bMax) bMax = b;
      total += counts[index];
    }

    let channel = 0;
    let range = rMax - rMin;
    if (gMax - gMin > range) {
      channel = 1;
      range = gMax - gMin;
    }
    if (bMax - bMin > range) {
      channel = 2;
      range = bMax - bMin;
    }

    return {
      start: start,
      end: end,
      total: total,
      range: range,
      channel: channel
    };
  }

  /**
   * Median Cut：在 RGB 空间中反复选择范围最大的盒子，沿最大通道按像素数中位数切分。
   * 透明像素已被排除；盒子不足时停止，不生成重复色来凑数。
   */
  function medianCutPalette(pixels, colorCount) {
    const target = normalizeColorCount(colorCount);
    const histogram = buildHistogram(pixels);
    if (!histogram.size) {
      return { palette: new Uint8Array(0), length: 0 };
    }

    const colors = histogram.colors;
    const counts = histogram.counts;
    const order = new Uint32Array(histogram.size);
    for (let i = 0; i < histogram.size; i += 1) order[i] = i;

    const boxes = [makeBox(order, 0, histogram.size, colors, counts)];
    while (boxes.length < target) {
      let best = -1;
      let bestRange = -1;
      let bestTotal = -1;
      for (let i = 0; i < boxes.length; i += 1) {
        const box = boxes[i];
        if (box.end - box.start < 2 || box.range <= 0) continue;
        if (box.range > bestRange ||
            (box.range === bestRange && box.total > bestTotal)) {
          best = i;
          bestRange = box.range;
          bestTotal = box.total;
        }
      }
      if (best < 0) break;

      const box = boxes[best];
      const channel = box.channel;
      order.subarray(box.start, box.end).sort(function (a, b) {
        const av = colors[a * 3 + channel];
        const bv = colors[b * 3 + channel];
        return av - bv || a - b;
      });

      let accumulated = 0;
      let split = box.start + 1;
      const half = box.total / 2;
      for (let i = box.start; i < box.end; i += 1) {
        accumulated += counts[order[i]];
        if (accumulated >= half) {
          split = i + 1;
          break;
        }
      }
      if (split <= box.start) split = box.start + 1;
      if (split >= box.end) split = box.end - 1;

      boxes[best] = makeBox(order, box.start, split, colors, counts);
      boxes.push(makeBox(order, split, box.end, colors, counts));
    }

    const palette = new Uint8Array(boxes.length * 3);
    const seen = new Set();
    let paletteSize = 0;
    for (let b = 0; b < boxes.length; b += 1) {
      const box = boxes[b];
      let sumR = 0, sumG = 0, sumB = 0, total = 0;
      for (let i = box.start; i < box.end; i += 1) {
        const index = order[i];
        const count = counts[index];
        sumR += colors[index * 3] * count;
        sumG += colors[index * 3 + 1] * count;
        sumB += colors[index * 3 + 2] * count;
        total += count;
      }
      if (!total) continue;
      const r = Math.round(sumR / total);
      const g = Math.round(sumG / total);
      const blue = Math.round(sumB / total);
      const key = (r << 16) | (g << 8) | blue;
      if (seen.has(key)) continue;
      seen.add(key);
      palette[paletteSize * 3] = r;
      palette[paletteSize * 3 + 1] = g;
      palette[paletteSize * 3 + 2] = blue;
      paletteSize += 1;
    }

    return {
      palette: palette.slice(0, paletteSize * 3),
      length: paletteSize
    };
  }

  /** RGB 欧氏距离最近色；调色板为空时返回 0。 */
  function nearestPaletteIndex(r, g, b, palette) {
    let best = 0;
    let bestDistance = Infinity;
    for (let i = 0; i < palette.length; i += 3) {
      const dr = r - palette[i];
      const dg = g - palette[i + 1];
      const db = b - palette[i + 2];
      const distance = dr * dr + dg * dg + db * db;
      if (distance < bestDistance) {
        bestDistance = distance;
        best = i / 3;
        if (distance === 0) break;
      }
    }
    return best;
  }

  /**
   * 量化 + 抖动。输入/输出均为未预乘 RGBA 的网格数据。
   * - alpha=0：输出 (0,0,0,0)，不进入调色板，也不接收/传播误差。
   * - alpha>0：映射到最近调色板色，保留原 alpha（含半透明）。
   * - Bayer：4x4 阈值偏移，strength 0~100；Floyd/Atkinson 使用误差扩散。
   */
  function quantizePixels(pixels, width, height, palette, options) {
    if (!pixels || pixels.length !== width * height * 4) {
      throw new Error('像素数据长度与尺寸不一致');
    }
    if (!palette || palette.length % 3 !== 0) {
      throw new Error('调色板数据无效');
    }

    const opts = options || {};
    const dither = normalizeDither(opts.dither);
    const strength = normalizeBayerStrength(opts.bayerStrength);
    const paletteSize = palette.length / 3;
    const out = new Uint8ClampedArray(pixels.length);
    const collectIndices = opts.collectIndices === true;
    const indices = collectIndices ? new Uint16Array(width * height) : null;

    if (!paletteSize) {
      // 只有透明像素时，保持全透明。
      return {
        pixels: out,
        indices: indices,
        paletteSize: 0,
        dither: dither,
        bayerStrength: strength
      };
    }

    if (dither === 'none') {
      for (let i = 0; i < pixels.length; i += 4) {
        const alpha = pixels[i + 3];
        if (!alpha) continue;
        const index = nearestPaletteIndex(pixels[i], pixels[i + 1], pixels[i + 2], palette);
        out[i] = palette[index * 3];
        out[i + 1] = palette[index * 3 + 1];
        out[i + 2] = palette[index * 3 + 2];
        out[i + 3] = alpha;
        if (indices) indices[i / 4] = index;
      }
    } else if (dither === 'bayer') {
      const amplitude = (strength / 100) * 96;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const i = (y * width + x) * 4;
          const alpha = pixels[i + 3];
          if (!alpha) continue;
          const threshold = ((BAYER4[(y & 3) * 4 + (x & 3)] + 0.5) / 16 - 0.5) * amplitude;
          const r = clamp(Math.round(pixels[i] + threshold), 0, 255);
          const g = clamp(Math.round(pixels[i + 1] + threshold), 0, 255);
          const b = clamp(Math.round(pixels[i + 2] + threshold), 0, 255);
          const index = nearestPaletteIndex(r, g, b, palette);
          out[i] = palette[index * 3];
          out[i + 1] = palette[index * 3 + 1];
          out[i + 2] = palette[index * 3 + 2];
          out[i + 3] = alpha;
          if (indices) indices[y * width + x] = index;
        }
      }
    } else {
      const work = new Float32Array(width * height * 3);
      for (let i = 0, p = 0; i < pixels.length; i += 4, p += 3) {
        if (pixels[i + 3]) {
          work[p] = pixels[i];
          work[p + 1] = pixels[i + 1];
          work[p + 2] = pixels[i + 2];
        }
      }

      function addError(x, y, er, eg, eb, weight) {
        if (x < 0 || y < 0 || x >= width || y >= height) return;
        const pixelIndex = (y * width + x) * 4;
        if (!pixels[pixelIndex + 3]) return;
        const workIndex = (y * width + x) * 3;
        work[workIndex] += er * weight;
        work[workIndex + 1] += eg * weight;
        work[workIndex + 2] += eb * weight;
      }

      for (let y = 0; y < height; y += 1) {
        const reverse = (y & 1) === 1;
        for (let step = 0; step < width; step += 1) {
          const x = reverse ? width - 1 - step : step;
          const i = (y * width + x) * 4;
          const alpha = pixels[i + 3];
          if (!alpha) continue;

          const workIndex = (y * width + x) * 3;
          const r = clamp(Math.round(work[workIndex]), 0, 255);
          const g = clamp(Math.round(work[workIndex + 1]), 0, 255);
          const b = clamp(Math.round(work[workIndex + 2]), 0, 255);
          const index = nearestPaletteIndex(r, g, b, palette);
          out[i] = palette[index * 3];
          out[i + 1] = palette[index * 3 + 1];
          out[i + 2] = palette[index * 3 + 2];
          out[i + 3] = alpha;
          if (indices) indices[y * width + x] = index;

          const er = work[workIndex] - out[i];
          const eg = work[workIndex + 1] - out[i + 1];
          const eb = work[workIndex + 2] - out[i + 2];
          const dir = reverse ? -1 : 1;

          if (dither === 'floyd') {
            addError(x + dir, y, er, eg, eb, 7 / 16);
            addError(x - dir, y + 1, er, eg, eb, 3 / 16);
            addError(x, y + 1, er, eg, eb, 5 / 16);
            addError(x + dir, y + 1, er, eg, eb, 1 / 16);
          } else {
            addError(x + dir, y, er, eg, eb, 1 / 8);
            addError(x + dir * 2, y, er, eg, eb, 1 / 8);
            addError(x - dir, y + 1, er, eg, eb, 1 / 8);
            addError(x, y + 1, er, eg, eb, 1 / 8);
            addError(x + dir, y + 1, er, eg, eb, 1 / 8);
            addError(x, y + 2, er, eg, eb, 1 / 8);
          }
        }
      }
    }

    return {
      pixels: out,
      indices: indices,
      paletteSize: paletteSize,
      dither: dither,
      bayerStrength: strength
    };
  }

  function getPresets() {
    return Object.keys(PRESETS).map(function (id) {
      const preset = PRESETS[id];
      return {
        id: preset.id,
        label: preset.label,
        density: preset.density,
        colors: preset.colors,
        dither: preset.dither,
        bayerStrength: preset.bayerStrength,
        edge: preset.edge,
        despeckle: preset.despeckle
      };
    });
  }

  function getPreset(id) {
    const preset = PRESETS[id];
    if (!preset) return null;
    return {
      id: preset.id,
      label: preset.label,
      density: preset.density,
      colors: preset.colors,
      dither: preset.dither,
      bayerStrength: preset.bayerStrength,
      edge: preset.edge,
      despeckle: preset.despeckle
    };
  }

  /**
   * 生成最终网格结果。
   * Phase 3 顺序：降采样 → Sobel（增强后的图参与调色板）→ Median Cut →
   * 量化/抖动 → 色块优化。Sobel 放在调色板之前，避免在抖动结果上产生
   * 调色板之外的新颜色；色块优化只使用已有调色板色，不会扩大颜色数。
   */
  function createResult(working, grid, options) {
    if (!working || !grid) throw new Error('缺少工作图或网格参数');
    const base = downsampleToGrid(working, grid);
    const opts = options || {};
    const edgeStrength = normalizeEdgeStrength(opts.edgeStrength);
    const despeckleStrength = normalizeDespeckleStrength(opts.despeckleStrength);
    if (edgeStrength > 0) {
      applySobelEdgeInPlace(base, grid.width, grid.height, edgeStrength);
    }
    const colorLimit = normalizeColorCount(opts.colors == null ? 16 : opts.colors);
    const paletteResult = medianCutPalette(base, colorLimit);
    const quantized = quantizePixels(
      base,
      grid.width,
      grid.height,
      paletteResult.palette,
      {
        dither: opts.dither,
        bayerStrength: opts.bayerStrength,
        collectIndices: despeckleStrength > 0
      }
    );
    let despeckleChanged = 0;
    if (despeckleStrength > 0) {
      const optimized = optimizeColorBlocksInPlace(
        quantized.pixels,
        grid.width,
        grid.height,
        paletteResult.palette,
        quantized.indices,
        despeckleStrength
      );
      despeckleChanged = optimized.changed;
    }

    return {
      width: grid.width,
      height: grid.height,
      pixels: quantized.pixels,
      palette: paletteResult.palette,
      paletteSize: paletteResult.length,
      colorLimit: colorLimit,
      dither: quantized.dither,
      bayerStrength: quantized.bayerStrength,
      edgeStrength: edgeStrength,
      despeckleStrength: despeckleStrength,
      despeckleChanged: despeckleChanged,
      contentWidth: grid.contentWidth,
      contentHeight: grid.contentHeight,
      offsetX: grid.offsetX,
      offsetY: grid.offsetY,
      density: grid.density,
      sourceWidth: grid.sourceWidth,
      sourceHeight: grid.sourceHeight
    };
  }

  function describePipeline() {
    return [
      { id: 'decode', label: '解码图片（convert.js）', implemented: true },
      { id: 'preprocess', label: '亮度 / 对比度 / 降噪', implemented: false },
      { id: 'resize', label: '面积平均降采样', implemented: true },
      { id: 'edge', label: 'Sobel 边缘增强（调色板前）', implemented: true },
      { id: 'quantize', label: 'Median Cut 调色板量化', implemented: true },
      { id: 'dither', label: 'Bayer / Floyd–Steinberg / Atkinson 抖动', implemented: true },
      { id: 'despeckle', label: '保守色块优化', implemented: true },
      { id: 'upscale', label: '最近邻放大', implemented: true }
    ];
  }

  PC.convertCore = {
    version: VERSION,
    LIMITS: LIMITS,
    init: init,
    getStatus: status,
    validateFileSize: validateFileSize,
    validateSourceDimensions: validateSourceDimensions,
    computeGridSize: computeGridSize,
    computeWorkingSize: computeWorkingSize,
    downsampleToGrid: downsampleToGrid,
    computeExportSize: computeExportSize,
    upscaleNearest: upscaleNearest,
    createResult: createResult,
    medianCutPalette: medianCutPalette,
    quantizePixels: quantizePixels,
    nearestPaletteIndex: nearestPaletteIndex,
    sobelGradients: sobelGradients,
    applySobelEdgeInPlace: applySobelEdgeInPlace,
    optimizeColorBlocksInPlace: optimizeColorBlocksInPlace,
    normalizeEdgeStrength: normalizeEdgeStrength,
    normalizeDespeckleStrength: normalizeDespeckleStrength,
    getPresets: getPresets,
    getPreset: getPreset,
    DITHER_MODES: DITHER_MODES,
    PRESETS: PRESETS,
    describePipeline: describePipeline
  };
})(window.PC = window.PC || {});
