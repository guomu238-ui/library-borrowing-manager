(function (global) {
  'use strict';
  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c];
    });
  }
  function hash(value) {
    var n = 2166136261;
    Array.from(value).forEach(function (c) { n = Math.imul(n ^ c.codePointAt(0), 16777619); });
    return n >>> 0;
  }
  var PRESETS = [
    { id: 'systems', name: '计算机系统', match: /深入理解计算机系统|978.?7.?111.?54493/, ink: '#173e43', paper: '#e6e5cf', label: 'SYSTEMS', art: 'chip' },
    { id: 'algorithms', name: '算法数学', match: /算法|具体数学|数学/, ink: '#254a72', paper: '#e7edf1', label: 'ALGORITHMS', art: 'nodes' },
    { id: 'classics', name: '古典名著', match: /红楼梦/, ink: '#763d4c', paper: '#f3e8d7', label: 'CLASSICS', art: 'flower' },
    { id: 'scifi', name: '科幻星海', match: /三体|银河|1984/, ink: '#282c55', paper: '#e2dce8', label: 'FICTION', art: 'orbit' },
    { id: 'cosmos', name: '宇宙探索', match: /时间简史|宇宙|物理/, ink: '#234f69', paper: '#e1ece8', label: 'COSMOS', art: 'orbit' },
    { id: 'humanity', name: '人文社科', match: /人类简史|历史|近代史/, ink: '#735535', paper: '#f0e6cd', label: 'HUMANITY', art: 'arch' },
    { id: 'art', name: '艺术工艺', match: /古籍|修复|艺术|设计/, ink: '#395d4b', paper: '#ebe8d7', label: 'ART & CRAFT', art: 'leaf' },
    { id: 'literature', name: '现当代文学', match: /文学|小说|战争与和平/, ink: '#704638', paper: '#f1e4cf', label: 'LITERATURE', art: 'arch' },
    { id: 'emerald', name: '林间典藏', match: null, ink: '#1f4d3b', paper: '#e6f1eb', label: 'COLLECTION', art: 'leaf' },
    { id: 'terracotta', name: '陶土手记', match: null, ink: '#824334', paper: '#f5e8dd', label: 'ESSAYS', art: 'flower' },
    { id: 'indigo', name: '靛蓝图谱', match: null, ink: '#223c63', paper: '#e4ebf5', label: 'ATLAS', art: 'nodes' },
    { id: 'ochre', name: '琥珀年轮', match: null, ink: '#6d5628', paper: '#f4ebd3', label: 'ARCHIVE', art: 'chip' }
  ];
  var AUTO_THEMES = PRESETS.slice(0, 8);
  var ARTS = {
    chip: '<rect x="56" y="115" width="88" height="72" rx="8"/><rect x="72" y="131" width="56" height="40" rx="3"/><path d="M67 105v10m22-10v10m22-10v10m22-10v10M67 187v10m22-10v10m22-10v10m22-10v10M46 128h10m-10 22h10m-10 22h10m88-44h10m-10 22h10m-10 22h10"/>',
    nodes: '<path d="M53 177l47-65 47 65H53l77-38-30-27-23 64 70 1"/><circle cx="53" cy="177" r="8"/><circle cx="100" cy="112" r="8"/><circle cx="147" cy="177" r="8"/><circle cx="130" cy="139" r="6"/>',
    flower: '<path d="M100 185v-55m0 36c-35 3-39-16-39-16 24-6 39 16 39 16m0 4c34 1 38-19 38-19-24-4-38 19-38 19"/><circle cx="100" cy="125" r="12"/><path d="M100 113c-33-31-48 12-12 20-45 4-25 41 4 10-5 44 34 31 19 1 32 27 49-13 12-16 33-20 0-45-15-14"/>',
    orbit: '<ellipse cx="100" cy="153" rx="67" ry="23" transform="rotate(-28 100 153)"/><circle cx="100" cy="153" r="37"/><circle cx="153" cy="126" r="7"/><path d="M57 112v12m-6-6h12m72 65v10m-5-5h10m-27-93v6"/>',
    arch: '<path d="M52 189v-55a48 48 0 0 1 96 0v55M68 189v-55a32 32 0 0 1 64 0v55M47 189h106M83 189v-39h34v39m-34-39 17-20 17 20"/>',
    leaf: '<path d="M75 191c8-60 52-65 54-91 34 75-31 90-48 67m-6 24c-6-42-37-50-32-76 44 4 58 28 38 52m0 0 34-41m-34 41-24-32"/>'
  };
  function getPreset(presetId) {
    if (!presetId) return null;
    for (var i = 0; i < PRESETS.length; i += 1) {
      if (PRESETS[i].id === presetId) return PRESETS[i];
    }
    return null;
  }
  function isSafeImageSource(src) {
    if (typeof src !== 'string' || !src) return false;
    return /^\/api\/books\/\d+\/cover(?:\?[A-Za-z0-9_=&-]+)?$/.test(src) ||
      /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(src);
  }
  function render(book, size) {
    book = book || {};
    var custom = book.customCover;
    var sizeCls = size === 'lg' ? 'lg' : 'sm';
    if (custom && custom.mode === 'image') {
      var imgSrc = custom.dataUrl || custom.url || '';
      if (isSafeImageSource(imgSrc)) {
        return '<img class="book-cover book-cover-img book-cover-' + sizeCls + '" src="' + esc(imgSrc) +
          '" alt="' + esc(book.title || '馆藏书籍') + '的封面图片" title="' +
          esc(String(book.title || '') + (book.author ? ' · ' + book.author : '')) + '">';
      }
    }
    var seed = hash(String(book.title || '') + '|' + String(book.isbn || ''));
    var theme = (custom && custom.mode === 'preset') ? getPreset(custom.presetId) : null;
    if (!theme) {
      theme = AUTO_THEMES.find(function (t) {
        return t.match && t.match.test(String(book.title || '') + ' ' + String(book.isbn || ''));
      });
    }
    if (!theme) theme = AUTO_THEMES[(seed + Number(book.categoryId || 0)) % AUTO_THEMES.length];
    var chars = Array.from(String(book.title || '馆藏书籍'));
    var lines = [];
    for (var i = 0; i < Math.min(chars.length, 24); i += 8) lines.push(chars.slice(i, i + 8).join(''));
    if (chars.length > 24) lines[2] = Array.from(lines[2]).slice(0, 7).join('') + '…';
    var title = lines.map(function (s, index) { return '<tspan x="108" y="' + (52 + index * 21) + '">' + esc(s) + '</tspan>'; }).join('');
    return '<svg class="book-cover book-cover-' + sizeCls + '" viewBox="0 0 200 280" role="img" aria-label="' + esc(book.title) + '的矢量封面" xmlns="http://www.w3.org/2000/svg">' +
      '<title>' + esc(book.title) + ' · ' + esc(book.author) + '</title>' +
      '<rect width="200" height="280" rx="5" fill="' + theme.ink + '"/>' +
      '<rect x="0" y="0" width="16" height="280" rx="3" fill="#000" opacity=".16"/>' +
      '<rect x="14" y="0" width="2" height="280" fill="#fff" opacity=".2"/>' +
      '<path d="M18 0h182v84L18 168z" fill="#fff" opacity=".04"/>' +
      '<rect x="20" y="12" width="168" height="256" rx="2" fill="none" stroke="' + theme.paper + '" opacity=".42"/>' +
      '<path d="M28 225h152" stroke="' + theme.paper + '" opacity=".38"/>' +
      '<g fill="' + theme.paper + '" font-family="Microsoft YaHei UI, Microsoft YaHei, sans-serif" text-anchor="middle"><text x="108" font-size="15" font-weight="600">' + title + '</text>' +
      '<text x="108" y="218" font-size="8" letter-spacing="2" opacity=".88">' + esc(theme.label) + '</text><text x="108" y="246" font-size="9" opacity=".95">' + esc(Array.from(String(book.author || '')).slice(0, 19).join('')) + '</text>' +
      '<text x="108" y="261" font-size="6.5" opacity=".75">' + esc(String(book.isbn || '').slice(0, 28)) + '</text></g>' +
      '<g fill="none" stroke="' + theme.paper + '" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" transform="translate(8 0)">' + ARTS[theme.art] +
      '<path opacity=".3" d="M25 ' + (94 + seed % 8) + 'h22m106 107h22"/></g></svg>';
  }
  function prepareImageFile(file) {
    return new Promise(function (resolve, reject) {
      if (!file) { reject(new Error('请先选择一张图片文件。')); return; }
      var name = String(file.name || '').toLowerCase();
      var type = String(file.type || '').toLowerCase();
      var isAllowedType = type === 'image/png' || type === 'image/jpeg' || type === 'image/webp' ||
        (!type && /\.(png|jpg|jpeg|webp)$/.test(name));
      if (!isAllowedType) {
        reject(new Error('仅支持 PNG、JPG/JPEG 或 WebP 格式的图片（不支持 SVG 或其他文件）。'));
        return;
      }
      if (typeof file.size === 'number' && file.size > 8 * 1024 * 1024) {
        reject(new Error('原图文件不能超过 8 MB，请选择更小的图片。'));
        return;
      }
      if (typeof global.FileReader !== 'function') {
        reject(new Error('当前环境不支持读取本地图片文件。'));
        return;
      }
      var reader = new global.FileReader();
      reader.onerror = function () { reject(new Error('读取图片文件失败，请重试。')); };
      reader.onload = function () {
        var rawDataUrl = String(reader.result || '');
        if (!isSafeImageSource(rawDataUrl)) {
          reject(new Error('图片编码无效，仅支持标准 PNG、JPEG 或 WebP 图片。'));
          return;
        }
        var doc = global.document;
        if (typeof global.Image !== 'function' || !doc || typeof doc.createElement !== 'function') {
          if (rawDataUrl.length > 900000) {
            reject(new Error('当前环境不支持自动压缩，请选择小于 650 KB 的图片。'));
            return;
          }
          resolve({ dataUrl: rawDataUrl, bytes: rawDataUrl.length, width: 0, height: 0 });
          return;
        }
        var img = new global.Image();
        img.onerror = function () { reject(new Error('无法解码图片内容，请更换一张图片。')); };
        img.onload = function () {
          try {
            var w = img.naturalWidth || img.width || 400;
            var h = img.naturalHeight || img.height || 560;
            var maxW = 420, maxH = 600;
            var scale = Math.min(1, maxW / w, maxH / h);
            var tw = Math.max(1, Math.round(w * scale));
            var th = Math.max(1, Math.round(h * scale));
            var canvas = doc.createElement('canvas');
            canvas.width = tw;
            canvas.height = th;
            var ctx = canvas.getContext && canvas.getContext('2d');
            if (!ctx) {
              resolve({ dataUrl: rawDataUrl, bytes: rawDataUrl.length, width: w, height: h });
              return;
            }
            ctx.drawImage(img, 0, 0, tw, th);
            var outUrl = canvas.toDataURL('image/webp', 0.86);
            if (!/^data:image\/webp;base64,/.test(outUrl)) {
              outUrl = canvas.toDataURL('image/jpeg', 0.88);
            }
            if (!isSafeImageSource(outUrl) || outUrl.length > 420000) {
              outUrl = canvas.toDataURL('image/jpeg', 0.72);
            }
            if (!isSafeImageSource(outUrl)) {
              reject(new Error('图片压缩导出失败，请换一张图片重试。'));
              return;
            }
            resolve({ dataUrl: outUrl, bytes: outUrl.length, width: tw, height: th });
          } catch (err) {
            reject(err);
          }
        };
        img.src = rawDataUrl;
      };
      reader.readAsDataURL(file);
    });
  }
  global.LibraryBookCovers = {
    render: render,
    PRESETS: PRESETS,
    getPreset: getPreset,
    isSafeImageSource: isSafeImageSource,
    prepareImageFile: prepareImageFile
  };
})(window);
