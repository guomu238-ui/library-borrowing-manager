'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(REPO_ROOT, 'build');
const WEB_EXE = path.join(BUILD_DIR, 'library_web.exe');
const UI_SRC_DIR = path.join(REPO_ROOT, 'ui-prototype');
const START_CMD = path.join(REPO_ROOT, 'start_web.cmd');
const START_PS1 = path.join(REPO_ROOT, 'scripts', 'start_web.ps1');
const FORMAL_DATA = path.join(BUILD_DIR, 'data', 'library.txt');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function httpGet(port, reqPath) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        headers: { Connection: 'close' }
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8')
          });
        });
      }
    );
    req.on('error', reject);
  });
}

function buildMarkerFixture(bookId, title) {
  return [
    'library-data 6',
    'categories 2',
    '1 "未分类"',
    '2 "启动回归分类"',
    'books 1',
    `${bookId} 2 "${title}" "Test Author" "978-0-00-000${bookId}-1"`,
    'copies 1',
    `1001 ${bookId} 2026-11-26 "测试专架 L-1"`,
    'readers 0',
    'loans 0',
    'end',
    ''
  ].join('\n');
}

function copyUiDir(destDir, markerHtmlComment) {
  fs.mkdirSync(path.join(destDir, 'assets'), { recursive: true });
  const files = [
    'index.html',
    'styles.css',
    'login-view.js',
    'book-covers.js',
    'demo-sandbox.js',
    'assets/library-login-hero.svg',
    'assets/empty-shelf.svg',
    'mock-data.js',
    'data-access.js',
    'http-data-access.js',
    'reader-picker.js',
    'readers-view.js',
    'circulation-view.js',
    'fees-view.js',
    'statistics-view.js',
    'management-view.js',
    'history-view.js',
    'backup-view.js',
    'app.js',
    path.join('assets', 'demo-payment-qr.svg')
  ];
  for (const rel of files) {
    const src = path.join(UI_SRC_DIR, rel);
    const dst = path.join(destDir, rel);
    if (rel === 'index.html' && markerHtmlComment) {
      const html = fs.readFileSync(src, 'utf8');
      fs.writeFileSync(dst, html + `\n<!-- ${markerHtmlComment} -->\n`, 'utf8');
    } else {
      fs.copyFileSync(src, dst);
    }
  }
}

function killPidOnly(pid) {
  if (!pid) return;
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
}

function runViaPowerShell(psArgs, cwd = REPO_ROOT) {
  return spawnSync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', START_PS1, ...psArgs],
    { cwd, encoding: 'utf8', timeout: 12000 }
  );
}

function runViaCmd(cmdArgs, cwd = REPO_ROOT) {
  return spawnSync(
    'cmd.exe',
    ['/c', START_CMD, ...cmdArgs],
    { cwd, encoding: 'utf8', timeout: 12000 }
  );
}

function extractPid(stdoutText) {
  const m = (stdoutText || '').match(/PID\s+(\d+)/);
  return m ? Number(m[1]) : null;
}

async function runCase(label, runnerFn, extraArgs, verifyFn) {
  const port = await getFreePort();
  const proc = runnerFn(['--port', String(port), '--no-browser', '--hidden', ...extraArgs]);
  const pid = extractPid(proc.stdout);
  try {
    assert.strictEqual(
      proc.status,
      0,
      `[${label}] launcher failed (exit ${proc.status}):\nSTDOUT:\n${proc.stdout}\nSTDERR:\n${proc.stderr}`
    );
    assert(pid, `[${label}] expected PID in stdout: ${proc.stdout}`);
    await verifyFn(port);
  } finally {
    killPidOnly(pid);
  }
}

async function main() {
  assert(fs.existsSync(WEB_EXE), `Missing ${WEB_EXE}`);
  assert(fs.existsSync(START_CMD), `Missing ${START_CMD}`);
  assert(fs.existsSync(START_PS1), `Missing ${START_PS1}`);

  const formalBefore = fs.existsSync(FORMAL_DATA) ? sha256File(FORMAL_DATA) : null;
  const tempRoot = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp_p12c_launch_'));

  try {
    // 1. 普通路径夹具 + 确认 /api/books 读到的是指定夹具而不是默认正式数据
    const plainData = path.join(tempRoot, 'plain_library.txt');
    fs.writeFileSync(plainData, buildMarkerFixture(801, 'PlainPathFixture801'), 'utf8');
    await runCase(
      'plain-path-ps1',
      (a) => runViaPowerShell(a),
      ['--data', plainData],
      async (port) => {
        const health = await httpGet(port, '/api/health');
        assert.strictEqual(health.status, 200);
        const healthJson = JSON.parse(health.body);
        assert.strictEqual(healthJson.app, 'library-borrowing-manager');
        assert.strictEqual(healthJson.mode, 'local-workbench');
        assert.strictEqual(healthJson.phase, 'phase12i');
        const books = await httpGet(port, '/api/books?scopeCategoryId=0');
        assert.strictEqual(books.status, 200);
        const parsed = JSON.parse(books.body);
        assert.strictEqual(parsed.items.length, 1);
        assert.strictEqual(parsed.items[0].id, 801);
        assert.strictEqual(parsed.items[0].title, 'PlainPathFixture801');
      }
    );

    // 2. 带空格与中文的数据文件名 `测试 数据.txt`（分别通过 cmd 与 PowerShell 调用）
    const spaceDir = path.join(tempRoot, '带空格 中文目录');
    fs.mkdirSync(spaceDir, { recursive: true });
    const spaceData = path.join(spaceDir, '测试 数据.txt');
    fs.writeFileSync(spaceData, buildMarkerFixture(802, 'SpaceCjkFile802'), 'utf8');

    for (const [modeName, runner] of [
      ['space-data-cmd', (a) => runViaCmd(a)],
      ['space-data-ps1', (a) => runViaPowerShell(a)]
    ]) {
      await runCase(
        modeName,
        runner,
        ['--data', spaceData],
        async (port) => {
          const books = await httpGet(port, '/api/books?scopeCategoryId=0');
          assert.strictEqual(books.status, 200);
          const parsed = JSON.parse(books.body);
          assert.strictEqual(parsed.items.length, 1);
          assert.strictEqual(parsed.items[0].id, 802);
          assert.strictEqual(parsed.items[0].title, 'SpaceCjkFile802');
        }
      );
    }

    // 3. 带空格+中文的 --ui-root（含目录末尾反斜杠 \），且数据也位于带空格中文子目录
    const spaceUiDir = path.join(spaceDir, '前端 静态目录');
    copyUiDir(spaceUiDir, 'CUSTOM_SPACE_UI_MARKER_803');
    const spaceDataWithTrailingUi = path.join(spaceDir, '第二份 测试 数据.txt');
    fs.writeFileSync(spaceDataWithTrailingUi, buildMarkerFixture(803, 'UiTrailingSlash803'), 'utf8');

    await runCase(
      'space-ui-root-trailing-backslash',
      (a) => runViaPowerShell(a),
      ['--data', spaceDataWithTrailingUi, '--ui-root', spaceUiDir + '\\'],
      async (port) => {
        const html = await httpGet(port, '/');
        assert.strictEqual(html.status, 200);
        assert(html.body.includes('CUSTOM_SPACE_UI_MARKER_803'), 'Expected custom --ui-root with trailing backslash to be served');
        const books = await httpGet(port, '/api/books?scopeCategoryId=0');
        assert.strictEqual(books.status, 200);
        const parsed = JSON.parse(books.body);
        assert.strictEqual(parsed.items[0].id, 803);
        assert.strictEqual(parsed.items[0].title, 'UiTrailingSlash803');
      }
    );

    // 4. 从包含空格与中文的子目录作为 cwd 调用 start_web.ps1，确保工作目录无干扰
    const nestedCwd = path.join(spaceDir, '工作 目录 占位');
    fs.mkdirSync(nestedCwd, { recursive: true });
    await runCase(
      'cwd-with-spaces-and-cjk',
      (a) => runViaPowerShell(a, nestedCwd),
      ['--data', spaceData],
      async (port) => {
        const books = await httpGet(port, '/api/books?scopeCategoryId=0');
        assert.strictEqual(books.status, 200);
        assert.strictEqual(JSON.parse(books.body).items[0].id, 802);
      }
    );

    // 4b. 将整套运行目录部署到带空格并含中文的项目路径下，不传 --data/--ui-root 直接通过 cmd 运行 start_web.cmd
    const spacedProject = path.join(spaceDir, '项目 空格 根目录');
    fs.mkdirSync(path.join(spacedProject, 'build', 'data'), { recursive: true });
    fs.mkdirSync(path.join(spacedProject, 'scripts'), { recursive: true });
    fs.copyFileSync(WEB_EXE, path.join(spacedProject, 'build', 'library_web.exe'));
    fs.copyFileSync(START_CMD, path.join(spacedProject, 'start_web.cmd'));
    fs.copyFileSync(START_PS1, path.join(spacedProject, 'scripts', 'start_web.ps1'));
    copyUiDir(path.join(spacedProject, 'ui-prototype'), 'SPACED_PROJECT_ROOT_UI_804');
    fs.writeFileSync(
      path.join(spacedProject, 'build', 'data', 'library.txt'),
      buildMarkerFixture(804, 'SpacedProjectDefault804'),
      'utf8'
    );
    const spacedProjPort = await getFreePort();
    const spacedProjProc = spawnSync(
      'cmd.exe',
      ['/c', path.join(spacedProject, 'start_web.cmd'), '--port', String(spacedProjPort), '--no-browser', '--hidden'],
      { cwd: spacedProject, encoding: 'utf8', timeout: 12000 }
    );
    const spacedProjPid = extractPid(spacedProjProc.stdout);
    try {
      assert.strictEqual(
        spacedProjProc.status,
        0,
        `[spaced-project-root] failed (exit ${spacedProjProc.status}):\n${spacedProjProc.stdout}\n${spacedProjProc.stderr}`
      );
      const uiRes = await httpGet(spacedProjPort, '/');
      assert.strictEqual(uiRes.status, 200);
      assert(uiRes.body.includes('SPACED_PROJECT_ROOT_UI_804'));
      const booksRes = await httpGet(spacedProjPort, '/api/books?scopeCategoryId=0');
      assert.strictEqual(booksRes.status, 200);
      assert.strictEqual(JSON.parse(booksRes.body).items[0].id, 804);
    } finally {
      killPidOnly(spacedProjPid);
    }

    // 5. 指定带空格的不存在数据文件：health 就绪，/api/books 返回 503 FileNotFound 且不自动新建文件，不回退正式库
    const missingData = path.join(spaceDir, '不存在 的 数据.txt');
    assert.strictEqual(fs.existsSync(missingData), false);
    await runCase(
      'missing-space-data-returns-503',
      (a) => runViaPowerShell(a),
      ['--data', missingData],
      async (port) => {
        const health = await httpGet(port, '/api/health');
        assert.strictEqual(health.status, 200);
        const books = await httpGet(port, '/api/books?scopeCategoryId=0');
        assert.strictEqual(books.status, 503);
        const err = JSON.parse(books.body);
        assert.strictEqual(err.ok, false);
        assert.strictEqual(err.error.code, 'FileNotFound');
        assert.strictEqual(fs.existsSync(missingData), false, 'Missing fixture must never be auto-created');
      }
    );

    // 6. 指定带空格的不存在 --ui-root：启动必须明确失败返回非零
    const missingUiPort = await getFreePort();
    const badUiRes = runViaPowerShell([
      '--port',
      String(missingUiPort),
      '--no-browser',
      '--hidden',
      '--ui-root',
      path.join(spaceDir, '不存在 前端 目录') + '\\'
    ]);
    assert.notStrictEqual(badUiRes.status, 0, 'Missing --ui-root must fail cleanly');
    assert.strictEqual(extractPid(badUiRes.stdout), null, 'Failed launch must not report ready PID');

    if (formalBefore !== null) {
      assert.strictEqual(sha256File(FORMAL_DATA), formalBefore, 'Formal build/data/library.txt must remain untouched');
    }

    console.log('ALL PHASE 12C LAUNCHER ARGUMENT BOUNDARY TESTS PASSED');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
