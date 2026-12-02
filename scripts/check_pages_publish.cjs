'use strict';
// 只检查路径与静态依赖，不输出正式数据内容。工作流以 ui-prototype 为唯一发布根。
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const root = path.resolve(__dirname, '..');
const ui = path.join(root, 'ui-prototype');
const allowed = /\.(html|css|js|svg)$/;
function inspect(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) throw Error('Static symlink is forbidden: ' + entry.name);
    if (entry.isDirectory()) { inspect(full); continue; }
    if (!allowed.test(entry.name)) throw Error('Unexpected static artifact: ' + full);
    const text = fs.readFileSync(full, 'utf8');
    if (/(?:src|href)\s*=\s*["'](?:https?:)?\/\//i.test(text) || /@import\s|url\(\s*["']?(?:https?:)?\/\//i.test(text)) {
      throw Error('External asset dependency: ' + full);
    }
  }
}
inspect(ui);
const historicalPaths = cp.execFileSync('git', ['log', '--all', '--format=', '--name-only'], { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const trackedPaths = cp.execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' });
const unsafe = (historicalPaths + '\n' + trackedPaths).split(/\r?\n/).filter(p => /(^|\/)(?:data|backups|build_ds|verify_build)(\/|$)|(^|\/)library(?:-backup)?\.txt$|\.tmp(?:\.|$)|^build_ds_(?:cfg|make)\.cmd$/.test(p));
if (unsafe.length) throw Error('Review private/runtime paths in Git history before publishing: ' + [...new Set(unsafe)].join(', '));
console.log('PASS: Pages contains only local HTML/CSS/JS/SVG; no runtime data/backup paths in tracked files or reachable history.');
