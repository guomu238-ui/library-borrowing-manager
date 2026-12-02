'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(REPO_ROOT, 'build');
const WEB_EXE = path.join(BUILD_DIR, 'library_web.exe');
const QUERY_EXE = path.join(BUILD_DIR, 'library_query.exe');
const UI_DIR = path.join(REPO_ROOT, 'ui-prototype');
const FORMAL_DATA = path.join(BUILD_DIR, 'data', 'library.txt');

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex').toUpperCase();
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

function httpRequest(port, reqPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: { Connection: 'close' }
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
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
    req.end();
  });
}

async function waitForServerReady(port, child) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`library_web.exe exited prematurely with code ${child.exitCode}`);
    }
    try {
      const res = await httpRequest(port, '/api/health');
      if (res.status === 200) {
        return JSON.parse(res.body);
      }
    } catch (_err) {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for library_web.exe on port ${port}`);
}

function stopProcess(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    child.once('exit', finish);
    try {
      child.kill();
    } catch (_err) {}
    setTimeout(() => {
      if (!settled && child.exitCode === null) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore'
        });
      }
      setTimeout(finish, 300);
    }, 1000);
  });
}

function runQueryCli(dataPath, args) {
  const proc = spawnSync(QUERY_EXE, ['--data', dataPath, ...args], {
    encoding: 'utf8'
  });
  return {
    code: proc.status,
    stdout: proc.stdout.trim(),
    stderr: proc.stderr.trim()
  };
}

function buildFixtureA() {
  return [
    'library-data 6',
    'categories 4',
    '1 "未分类"',
    '2 "文学经典"',
    '3 "计算机"',
    '4 "空分类"',
    'books 3',
    '10 2 "1984" "George Orwell" "978-0-452-28423-4"',
    '25 3 "Operating Systems \\"Concepts\\"" "Andrew S. Tanenbaum" "978-0-13-359162-0"',
    '42 1 "Zero to One" "Peter Thiel" "978-0-8041-3929-8"',
    'copies 3',
    '1001 10 2025-05-01 "文学区 A-01"',
    '1002 10 2025-05-02 "文学区\\\\二楼 \\"B\\""',
    '1003 25 - ""',
    'readers 2',
    '101 "张三" "13800138001"',
    '102 "Alice Wang" "13900139002"',
    'loans 2',
    '3001 102 1001 2026-01-01 2026-01-31 2026-01-15 0',
    '3002 101 1001 2026-10-01 2026-10-31 - 0',
    'end',
    ''
  ].join('\n');
}

function buildEmptyFixture() {
  return [
    'library-data 6',
    'categories 1',
    '1 "未分类"',
    'books 0',
    'copies 0',
    'readers 0',
    'loans 0',
    'end',
    ''
  ].join('\n');
}

async function main() {
  assert(fs.existsSync(WEB_EXE), `Missing ${WEB_EXE}`);
  assert(fs.existsSync(QUERY_EXE), `Missing ${QUERY_EXE}`);

  const formalBefore = fs.existsSync(FORMAL_DATA) ? sha256File(FORMAL_DATA) : null;
  const tempRoot = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp_p12c_http_'));
  const dataFile = path.join(tempRoot, 'library.txt');
  fs.writeFileSync(dataFile, buildFixtureA(), 'utf8');
  const fixtureABefore = sha256File(dataFile);

  const port = await getFreePort();
  let serverProc = null;

  try {
    serverProc = spawn(
      WEB_EXE,
      ['--port', String(port), '--data', dataFile, '--ui-root', UI_DIR],
      { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
    );

    const startupLogs = [];
    serverProc.stdout.on('data', (d) => startupLogs.push(d.toString('utf8')));
    serverProc.stderr.on('data', (d) => startupLogs.push(d.toString('utf8')));

    const health = await waitForServerReady(port, serverProc);
    assert.strictEqual(health.ok, true);
    assert.strictEqual(health.app, 'library-borrowing-manager');
    assert.strictEqual(health.phase, 'phase12i');
    assert.strictEqual(health.mode, 'local-workbench');
    assert.match(health.localDate, /^\d{4}-\d{2}-\d{2}$/);
    const joinedLog = startupLogs.join('');
    assert(joinedLog.includes('127.0.0.1:' + port), 'Startup log must include resolved bind URL');
    assert(joinedLog.includes('library.txt'), 'Startup log must include resolved data path');

    // 1. Compare HTTP responses against library_query.exe
    const catRes = await httpRequest(port, '/api/categories');
    assert.strictEqual(catRes.status, 200, `Unexpected status ${catRes.status} for /api/categories: ${catRes.body}`);
    assert.strictEqual(catRes.headers['cache-control'], 'no-store');
    assert.match(catRes.headers['content-type'], /application\/json;\s*charset=utf-8/i);
    const cliCat = runQueryCli(dataFile, ['categories']);
    assert.strictEqual(cliCat.code, 0);
    assert.deepStrictEqual(JSON.parse(catRes.body), JSON.parse(cliCat.stdout));
    const catJson = JSON.parse(catRes.body);
    assert.strictEqual(catJson.catalog.bookCount, 3);
    assert.strictEqual(catJson.categories.length, 3);
    assert.strictEqual(catJson.categories[2].name, '空分类');
    assert.strictEqual(catJson.categories[2].bookCount, 0);

    // All books (including system category 0 book #42) + empty category + numeric title 1984 + case-insensitive author
    const allRes = await httpRequest(port, '/api/books?scopeCategoryId=0');
    assert.strictEqual(allRes.status, 200);
    assert.deepStrictEqual(
      JSON.parse(allRes.body),
      JSON.parse(runQueryCli(dataFile, ['books', '--scope', '0']).stdout)
    );
    const allJson = JSON.parse(allRes.body);
    assert.strictEqual(allJson.items.length, 3);
    assert.strictEqual(allJson.items[2].id, 42);
    assert.strictEqual(allJson.items[2].categoryLabel, '');
    assert.strictEqual(allJson.items[2].stockState, 'NoCopies');

    const emptyCatRes = await httpRequest(port, '/api/books?scopeCategoryId=4');
    assert.strictEqual(emptyCatRes.status, 200);
    assert.strictEqual(JSON.parse(emptyCatRes.body).items.length, 0);

    const res1984 = await httpRequest(port, '/api/books?scopeCategoryId=0&keyword=1984');
    assert.strictEqual(res1984.status, 200);
    const json1984 = JSON.parse(res1984.body);
    assert.strictEqual(json1984.items.length, 1);
    assert.strictEqual(json1984.items[0].id, 10);
    assert.strictEqual(json1984.items[0].title, '1984');

    const resTanen = await httpRequest(port, '/api/books?scopeCategoryId=0&keyword=TANEN');
    assert.strictEqual(resTanen.status, 200);
    const jsonTanen = JSON.parse(resTanen.body);
    assert.strictEqual(jsonTanen.items.length, 1);
    assert.strictEqual(jsonTanen.items[0].id, 25);

    const resCjkPercent = await httpRequest(
      port,
      '/api/books?scopeCategoryId=2&keyword=' + encodeURIComponent('1984')
    );
    assert.strictEqual(resCjkPercent.status, 200);
    assert.strictEqual(JSON.parse(resCjkPercent.body).items.length, 1);

    // Book detail (#10 has returned loan 3001 + active re-borrowed loan 3002 on copy 1001, plus backslash/quotes in copy 1002 location)
    const detail10 = await httpRequest(port, '/api/books/10');
    assert.strictEqual(detail10.status, 200);
    assert.deepStrictEqual(
      JSON.parse(detail10.body),
      JSON.parse(runQueryCli(dataFile, ['book', '--id', '10']).stdout)
    );
    const detail10Json = JSON.parse(detail10.body);
    assert.strictEqual(detail10Json.copies.length, 2);
    assert.strictEqual(detail10Json.copies[0].onLoan, true);
    assert.strictEqual(detail10Json.copies[0].activeLoanId, 3002);
    assert.strictEqual(detail10Json.copies[0].borrowerId, 101);
    assert.strictEqual(detail10Json.copies[0].borrowerName, '张三');
    assert.strictEqual(detail10Json.copies[1].location, '文学区\\二楼 "B"');

    // Non-existent #1 returns 404 BookNotFound
    const detail1 = await httpRequest(port, '/api/books/1');
    assert.strictEqual(detail1.status, 404);
    assert.strictEqual(JSON.parse(detail1.body).error.code, 'BookNotFound');

    // 2. Parameter validation & 400/404/405 JSON error shapes
    const badCases = [
      ['/api/books?scopeCategoryId=abc', 400, 'InvalidArguments'],
      ['/api/books?scopeCategoryId=1abc', 400, 'InvalidArguments'],
      ['/api/books?scopeCategoryId=9999999999999', 400, 'InvalidArguments'],
      ['/api/books?scopeCategoryId=', 400, 'InvalidArguments'],
      ['/api/books?scopeCategoryId=0&scopeCategoryId=2', 400, 'InvalidArguments'],
      ['/api/books?scopeCategoryId=999', 404, 'CategoryNotFound'],
      ['/api/books?scopeCategoryId=1', 404, 'CategoryNotFound'],
      ['/api/books?scopeCategoryId=-1', 404, 'CategoryNotFound'],
      ['/api/books/abc', 400, 'InvalidArguments'],
      ['/api/books/1abc', 400, 'InvalidArguments'],
      ['/api/books/9999999999999', 400, 'InvalidArguments'],
      ['/api/books/99999', 404, 'BookNotFound'],
      ['/api/books/0', 404, 'BookNotFound'],
      ['/api/not-a-route', 404, 'NotFound'],
      ['/api/books/10/extra', 404, 'NotFound']
    ];
    for (const [reqPath, expectedStatus, expectedCode] of badCases) {
      const r = await httpRequest(port, reqPath);
      assert.strictEqual(r.status, expectedStatus, `Expected ${expectedStatus} for ${reqPath}, got ${r.status}: ${r.body}`);
      assert.strictEqual(r.headers['cache-control'], 'no-store');
      assert.match(r.headers['content-type'], /application\/json/i);
      const j = JSON.parse(r.body);
      assert.strictEqual(j.ok, false);
      assert.strictEqual(j.error.code, expectedCode);
    }

    const putRes = await httpRequest(port, '/api/categories', 'PUT');
    assert.strictEqual(putRes.status, 405);
    assert.strictEqual(JSON.parse(putRes.body).error.code, 'MethodNotAllowed');
    const postHealthRes = await httpRequest(port, '/api/health', 'POST');
    assert.strictEqual(postHealthRes.status, 405);
    assert.strictEqual(JSON.parse(postHealthRes.body).error.code, 'MethodNotAllowed');

    // 3. Whitelisted static assets & strict isolation
    const staticWhitelist = [
      ['/', /text\/html/i],
      ['/index.html', /text\/html/i],
      ['/styles.css', /text\/css/i],
      ['/login-view.js', /javascript/i],
      ['/book-covers.js', /javascript/i],
      ['/demo-sandbox.js', /javascript/i],
      ['/assets/library-login-hero.svg', /image\/svg\+xml/i],
      ['/assets/empty-shelf.svg', /image\/svg\+xml/i],
      ['/mock-data.js', /javascript/i],
      ['/data-access.js', /javascript/i],
      ['/http-data-access.js', /javascript/i],
      ['/reader-picker.js', /javascript/i],
      ['/readers-view.js', /javascript/i],
      ['/circulation-view.js', /javascript/i],
      ['/fees-view.js', /javascript/i],
      ['/statistics-view.js', /javascript/i],
      ['/management-view.js', /javascript/i],
      ['/history-view.js', /javascript/i],
      ['/backup-view.js', /javascript/i],
      ['/app.js', /javascript/i],
      ['/assets/demo-payment-qr.svg', /image\/svg\+xml/i]
    ];
    for (const [sPath, mimeRe] of staticWhitelist) {
      const r = await httpRequest(port, sPath);
      assert.strictEqual(r.status, 200, `Static route ${sPath} failed: ${r.status}`);
      assert.match(r.headers['content-type'], mimeRe);
    }

    const blockedStatic = [
      '/data/library.txt',
      '/build/library_web.exe',
      '/src/main.cpp',
      '/CMakeLists.txt',
      '/ui-prototype/app.js',
      '/../src/main.cpp',
      '/docs/phase12c-task.md'
    ];
    for (const bPath of blockedStatic) {
      const r = await httpRequest(port, bPath);
      assert.notStrictEqual(r.status, 200, `Blocked path ${bPath} unexpectedly returned 200`);
    }

    // Verify zero writes & unchanged SHA-256 on Fixture A
    assert.strictEqual(sha256File(dataFile), fixtureABefore);
    assert.strictEqual(
      fs.readdirSync(tempRoot).filter((f) => f.includes('.tmp')).length,
      0
    );

    // 3.5 Book cover customization API (/api/books/covers, /api/books/:id/cover)
    const emptyCoversRes = await httpRequest(port, '/api/books/covers');
    assert.strictEqual(emptyCoversRes.status, 200);
    assert.deepStrictEqual(JSON.parse(emptyCoversRes.body).covers, {});

    const healthGen = JSON.parse((await httpRequest(port, '/api/health')).body).generation;
    const postCover = (bookId, fields, extraHeaders = {}) => new Promise((resolve, reject) => {
      const bodyStr = new URLSearchParams(fields).toString();
      const headers = Object.assign({
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        'Sec-Fetch-Site': 'same-origin',
        'X-Library-Write': '1',
        'X-Library-Data-Generation': healthGen,
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'Content-Length': Buffer.byteLength(bodyStr),
        Connection: 'close'
      }, extraHeaders);
      const req = http.request({ host: '127.0.0.1', port, path: `/api/books/${bookId}/cover`, method: 'POST', headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, rawBody: Buffer.concat(chunks), body: Buffer.concat(chunks).toString('utf8') }));
      });
      req.on('error', reject);
      req.end(bodyStr);
    });

    // Security & validation checks
    const badOriginCover = await postCover(10, { mode: 'preset', presetId: 'emerald' }, { Origin: 'http://evil.example' });
    assert.strictEqual(badOriginCover.status, 403);
    const staleGenCover = await postCover(10, { mode: 'preset', presetId: 'emerald' }, { 'X-Library-Data-Generation': 'wrong-gen' });
    assert.strictEqual(staleGenCover.status, 409);
    assert.strictEqual((await postCover(99999, { mode: 'preset', presetId: 'emerald' })).status, 404);
    assert.strictEqual((await postCover(10, { mode: 'preset', presetId: '../bad' })).status, 400);
    assert.strictEqual((await postCover(10, { mode: 'image', imageBase64: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' })).status, 400);
    assert.strictEqual((await postCover(10, { mode: 'image', imageBase64: Buffer.from('NOT_A_REAL_PNG_FILE_CONTENT').toString('base64') })).status, 400);

    // Preset save + list
    const presetSaveRes = await postCover(10, { mode: 'preset', presetId: 'emerald' });
    assert.strictEqual(presetSaveRes.status, 200);
    assert.strictEqual(JSON.parse(presetSaveRes.body).cover.presetId, 'emerald');
    const listedPresetCovers = JSON.parse((await httpRequest(port, '/api/books/covers')).body).covers;
    assert.deepStrictEqual(listedPresetCovers['10'], { mode: 'preset', presetId: 'emerald' });
    assert.strictEqual(sha256File(dataFile), fixtureABefore, 'Setting preset cover must not touch library.txt');

    // PNG upload + binary serve + nosniff + auto reset
    const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const imgSaveRes = await postCover(10, { mode: 'image', imageBase64: 'data:image/png;base64,' + tinyPngB64 });
    assert.strictEqual(imgSaveRes.status, 200);
    const savedCoverObj = JSON.parse(imgSaveRes.body).cover;
    assert.strictEqual(savedCoverObj.mode, 'image');
    assert(savedCoverObj.url.startsWith('/api/books/10/cover?v='));

    const rawCoverGet = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: savedCoverObj.url, headers: { Connection: 'close' } }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    assert.strictEqual(rawCoverGet.status, 200);
    assert.strictEqual(rawCoverGet.headers['content-type'], 'image/png');
    assert.strictEqual(rawCoverGet.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(rawCoverGet.buf.equals(Buffer.from(tinyPngB64, 'base64')), true);
    assert.strictEqual(sha256File(dataFile), fixtureABefore, 'Uploading PNG cover must not touch library.txt');

    const resetAutoRes = await postCover(10, { mode: 'auto' });
    assert.strictEqual(resetAutoRes.status, 200);
    assert.deepStrictEqual(JSON.parse((await httpRequest(port, '/api/books/covers')).body).covers, {});
    assert.strictEqual((await httpRequest(port, '/api/books/10/cover')).status, 404);
    assert.strictEqual(sha256File(dataFile), fixtureABefore);

    // 4. Fresh-load lifecycle on same running server: empty -> corrupt -> restored -> missing
    fs.writeFileSync(dataFile, buildEmptyFixture(), 'utf8');
    const emptyCat = await httpRequest(port, '/api/categories');
    assert.strictEqual(emptyCat.status, 200);
    assert.strictEqual(JSON.parse(emptyCat.body).catalog.bookCount, 0);
    assert.strictEqual(JSON.parse(emptyCat.body).categories.length, 0);

    fs.writeFileSync(dataFile, 'CORRUPT_LIBRARY_HEADER\nbad_line\n', 'utf8');
    const corruptBooks = await httpRequest(port, '/api/books?scopeCategoryId=0');
    assert.strictEqual(corruptBooks.status, 503);
    assert.strictEqual(JSON.parse(corruptBooks.body).error.code, 'InvalidDataFile');
    assert.strictEqual((await httpRequest(port, '/api/health')).status, 200);

    fs.writeFileSync(dataFile, buildFixtureA(), 'utf8');
    const recoveredBooks = await httpRequest(port, '/api/books?scopeCategoryId=0');
    assert.strictEqual(recoveredBooks.status, 200);
    assert.strictEqual(JSON.parse(recoveredBooks.body).items.length, 3);

    fs.unlinkSync(dataFile);
    const missingCat = await httpRequest(port, '/api/categories');
    assert.strictEqual(missingCat.status, 503);
    assert.strictEqual(JSON.parse(missingCat.body).error.code, 'FileNotFound');
    assert.strictEqual(fs.existsSync(dataFile), false, 'Must NEVER auto-create missing library.txt');
    assert.strictEqual((await httpRequest(port, '/api/health')).status, 200);

    fs.writeFileSync(dataFile, buildFixtureA(), 'utf8');

    // 5. Port collision (SO_EXCLUSIVEADDRUSE) & start_web.cmd guard
    const dupProc = spawnSync(
      WEB_EXE,
      ['--port', String(port), '--data', dataFile, '--ui-root', UI_DIR],
      { encoding: 'utf8', timeout: 4000 }
    );
    assert.notStrictEqual(dupProc.status, 0, 'Duplicate library_web.exe on same port must fail');
    assert.strictEqual((await httpRequest(port, '/api/health')).status, 200, 'First server must remain healthy');

    const startCmdDup = spawnSync(
      'cmd.exe',
      ['/c', path.join(REPO_ROOT, 'start_web.cmd'), '--port', String(port), '--no-browser'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 8000 }
    );
    assert.notStrictEqual(startCmdDup.status, 0, 'start_web.cmd must fail when port is already occupied');

    // Stop server 1 and verify port is immediately reusable by a fresh instance
    await stopProcess(serverProc);
    serverProc = null;

    const relaunch = spawn(
      WEB_EXE,
      ['--port', String(port), '--data', dataFile, '--ui-root', UI_DIR],
      { cwd: REPO_ROOT, stdio: 'ignore' }
    );
    const relaunchHealth = await waitForServerReady(port, relaunch);
    assert.strictEqual(relaunchHealth.ok, true);
    await stopProcess(relaunch);

    // 6. Verify start_web.cmd succeeds cleanly when port is free
    const startCmdOk = spawnSync(
      'cmd.exe',
      ['/c', path.join(REPO_ROOT, 'start_web.cmd'), '--port', String(port), '--data', dataFile, '--no-browser'],
      { cwd: REPO_ROOT, encoding: 'utf8', timeout: 10000 }
    );
    assert.strictEqual(
      startCmdOk.status,
      0,
      `start_web.cmd failed on free port ${port}: ${startCmdOk.stdout}\n${startCmdOk.stderr}`
    );
    const pidMatch = startCmdOk.stdout.match(/PID\s+(\d+)/);
    assert(pidMatch, 'start_web.cmd must report started PID');
    try {
      const viaCmdHealth = await httpRequest(port, '/api/health');
      assert.strictEqual(viaCmdHealth.status, 200);
      assert.strictEqual(JSON.parse(viaCmdHealth.body).mode, 'local-workbench');
    } finally {
      spawnSync('taskkill', ['/PID', pidMatch[1], '/T', '/F'], { stdio: 'ignore' });
    }

    if (formalBefore !== null) {
      assert.strictEqual(sha256File(FORMAL_DATA), formalBefore, 'Formal build/data/library.txt must remain untouched');
    }

    console.log('ALL PHASE 12C HTTP BACKEND CHECKS PASSED (port ' + port + ')');
  } finally {
    await stopProcess(serverProc);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
