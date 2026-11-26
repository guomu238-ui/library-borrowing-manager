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

function rawRequest(port, { method = 'GET', path: reqPath = '/', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const bodyBuf = Buffer.from(body, 'utf8');
    const finalHeaders = {
      Host: `127.0.0.1:${port}`,
      Connection: 'close',
      ...headers
    };
    if (method !== 'GET' && method !== 'HEAD') {
      finalHeaders['Content-Length'] = String(bodyBuf.length);
    }

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: finalHeaders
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
    if (method !== 'GET' && method !== 'HEAD' && bodyBuf.length > 0) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

const generationByPort = new Map();

function postForm(port, reqPath, paramsObj, extraHeaders = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(paramsObj || {})) {
    if (v !== undefined && v !== null) {
      qs.set(k, String(v));
    }
  }
  const gen = generationByPort.get(port);
  return rawRequest(port, {
    method: 'POST',
    path: reqPath,
    headers: {
      Origin: `http://127.0.0.1:${port}`,
      'X-Library-Write': '1',
      ...(gen ? { 'X-Library-Data-Generation': gen } : {}),
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      ...extraHeaders
    },
    body: qs.toString()
  });
}

async function waitForReady(port, child) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`library_web exited prematurely with code ${child.exitCode}`);
    }
    try {
      const r = await rawRequest(port, { path: '/api/health' });
      if (r.status === 200) {
        const parsed = JSON.parse(r.body);
        if (parsed && parsed.generation) {
          generationByPort.set(port, parsed.generation);
        }
        return parsed;
      }
    } catch (_err) {}
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Timed out waiting for port ${port}`);
}

function stopChild(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    child.once('exit', finish);
    try { child.kill(); } catch (_err) {}
    setTimeout(() => {
      if (!done && child.exitCode === null) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      }
      setTimeout(finish, 250);
    }, 800);
  });
}

async function startServer(dataFile) {
  const port = await getFreePort();
  const child = spawn(
    WEB_EXE,
    ['--port', String(port), '--data', dataFile, '--ui-root', UI_DIR],
    { cwd: REPO_ROOT, stdio: 'ignore' }
  );
  const health = await waitForReady(port, child);
  return { port, child, health };
}

function buildBaselineV6() {
  return [
    'library-data 6',
    'categories 3',
    '1 "未分类"',
    '2 "文学"',
    '3 "计算机"',
    'books 1',
    '10 3 "SICP" "Harold Abelson" "978-0-262-51087-5"',
    'copies 1',
    '100 10 2025-01-01 "A-01"',
    'readers 1',
    '1 "张三" "13800138001"',
    'loans 1',
    '200 1 100 2026-10-01 2026-10-31 - 0',
    'end',
    ''
  ].join('\n');
}

async function acquireWindowsReadLock(filePath) {
  // 以 FileShare.Read 独占写/删除共享方式打开文件，真实触发 MoveFileExW 替换失败
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    `$fs = [System.IO.File]::Open('${filePath.replace(/'/g, "''")}', [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::Read)`,
    'Write-Output "LOCKED"',
    '[Console]::Out.Flush()',
    'while ($true) { Start-Sleep -Milliseconds 100 }'
  ].join('; ');
  const locker = spawn('powershell.exe', ['-NoProfile', '-Command', psScript], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    let buf = '';
    const onData = (d) => {
      buf += d.toString('utf8');
      if (buf.includes('LOCKED')) {
        locker.stdout.off('data', onData);
        resolve();
      }
    };
    locker.stdout.on('data', onData);
    locker.once('exit', (code) => reject(new Error(`Locker exited early: ${code}`)));
  });
  return locker;
}

async function main() {
  assert(fs.existsSync(WEB_EXE), `Missing ${WEB_EXE}`);
  assert(fs.existsSync(QUERY_EXE), `Missing ${QUERY_EXE}`);

  const formalBefore = fs.existsSync(FORMAL_DATA) ? sha256File(FORMAL_DATA) : null;
  const tempRoot = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp_p12d_write_'));

  try {
    // -------------------- 测试一：v6 旧库只读不改 -> 新增 1984 -> 两册馆藏 -> 重启留存 -> CLI 一致 --------------------
    const dataA = path.join(tempRoot, 'lib_a.txt');
    fs.writeFileSync(dataA, buildBaselineV6(), 'utf8');
    const v6HashBefore = sha256File(dataA);

    let srv = await startServer(dataA);
    assert.strictEqual(srv.health.mode, 'local-workbench');
    assert.strictEqual(srv.health.phase, 'phase12i');
    assert.match(srv.health.localDate, /^\d{4}-\d{2}-\d{2}$/);

    // 纯 GET 查询不改写 v6 文件字节
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/books?scopeCategoryId=0' })).status, 200);
    assert.strictEqual(sha256File(dataA), v6HashBefore, 'GET must not migrate or touch v6 file');

    // 新增 《1984》（含全角空格围绕，测试裁剪）
    const add1984 = await postForm(srv.port, '/api/books', {
      title: '\u30001984 \u3000',
      author: '  George Orwell\u3000',
      isbn: ' 978-0-452-28423-4 ',
      categoryId: '2'
    });
    assert.strictEqual(add1984.status, 201, `Expected 201, got ${add1984.status}: ${add1984.body}`);
    assert.strictEqual(add1984.headers['cache-control'], 'no-store');
    const add1984Json = JSON.parse(add1984.body);
    assert.strictEqual(add1984Json.ok, true);
    assert.strictEqual(add1984Json.createdLibrary, false);
    assert.strictEqual(add1984Json.bookId, 11);
    assert.strictEqual(add1984Json.book.title, '1984');
    assert.strictEqual(add1984Json.book.author, 'George Orwell');
    assert.strictEqual(add1984Json.book.stockState, 'NoCopies');

    // 文件已升级为 v9 且保留原有借阅历史
    assert(fs.readFileSync(dataA, 'utf8').startsWith('library-data 9'), 'Write should output library-data 9');

    // 为《1984》新增第 1 册（显式日期 + 带空格与反斜杠/引号的位置）
    const copy1 = await postForm(srv.port, '/api/books/11/copies', {
      receivedOn: '2026-11-26',
      location: ' 文学区\\二楼 "A-01" \u3000'
    });
    assert.strictEqual(copy1.status, 201, copy1.body);
    const copy1Json = JSON.parse(copy1.body);
    assert.strictEqual(copy1Json.copyId, 101);
    assert.strictEqual(copy1Json.copy.receivedOn, '2026-11-26');
    assert.strictEqual(copy1Json.copy.location, '文学区\\二楼 "A-01"');

    // 为《1984》新增第 2 册（清空入库日期与位置，不得由后端暗中补回当天）
    const copy2 = await postForm(srv.port, '/api/books/11/copies', {
      receivedOn: '  \u3000 ',
      location: ''
    });
    assert.strictEqual(copy2.status, 201, copy2.body);
    const copy2Json = JSON.parse(copy2.body);
    assert.strictEqual(copy2Json.copyId, 102);
    assert.strictEqual(copy2Json.copy.receivedOn, null);
    assert.strictEqual(copy2Json.copy.location, '');
    assert.strictEqual(copy2Json.book.availability.total, 2);
    assert.strictEqual(copy2Json.book.availability.available, 2);

    // 为部分借出的书（#10 SICP：1 册且在借）增加 1 册：只增可借数，原有在借记录不变
    const addSicpCopy = await postForm(srv.port, '/api/books/10/copies', {
      receivedOn: '2026-11-20',
      location: 'CS-B2'
    });
    assert.strictEqual(addSicpCopy.status, 201, addSicpCopy.body);
    const sicpCopyJson = JSON.parse(addSicpCopy.body);
    assert.strictEqual(sicpCopyJson.copyId, 103);
    assert.strictEqual(sicpCopyJson.book.availability.total, 2);
    assert.strictEqual(sicpCopyJson.book.availability.borrowed, 1);
    assert.strictEqual(sicpCopyJson.book.availability.available, 1);

    // 关闭并重启后台，验证重启留存 & CLI 共读一致
    await stopChild(srv.child);
    srv = await startServer(dataA);

    const detailAfterRestart = await rawRequest(srv.port, { path: '/api/books/11' });
    assert.strictEqual(detailAfterRestart.status, 200);
    const cliDetail = spawnSync(QUERY_EXE, ['--data', dataA, 'book', '--id', '11'], { encoding: 'utf8' });
    assert.strictEqual(cliDetail.status, 0);
    assert.deepStrictEqual(JSON.parse(detailAfterRestart.body), JSON.parse(cliDetail.stdout));

    const sicpDetail = JSON.parse((await rawRequest(srv.port, { path: '/api/books/10' })).body);
    assert.strictEqual(sicpDetail.copies.length, 2);
    assert.strictEqual(sicpDetail.copies[0].onLoan, true);
    assert.strictEqual(sicpDetail.copies[0].activeLoanId, 200);
    assert.strictEqual(sicpDetail.copies[0].borrowerName, '张三');

    // -------------------- 测试二：输入校验失败不改文件、不消耗后续编号 --------------------
    const hashBeforeFailures = sha256File(dataA);
    const invalidBookCases = [
      [{ title: '  \u3000 ', author: 'A', isbn: 'X' }, 400, 'EmptyTitle'],
      [{ title: '  \n\r\t ', author: 'A', isbn: 'X' }, 400, 'EmptyTitle'],
      [{ title: 'T', author: '\u3000', isbn: 'X' }, 400, 'EmptyAuthor'],
      [{ title: 'T', author: 'A', isbn: '  ' }, 400, 'EmptyIsbn'],
      [{ title: '前半\n后半', author: 'A', isbn: '978-9-101' }, 400, 'InvalidTitle'],
      [{ title: '前半\r后半', author: 'A', isbn: '978-9-102' }, 400, 'InvalidTitle'],
      [{ title: '前半\r\n后半', author: 'A', isbn: '978-9-103' }, 400, 'InvalidTitle'],
      [{ title: 'T', author: '作者\n甲', isbn: '978-9-104' }, 400, 'InvalidAuthor'],
      [{ title: 'T', author: '作者\r甲', isbn: '978-9-105' }, 400, 'InvalidAuthor'],
      [{ title: 'T', author: '作者\r\n甲', isbn: '978-9-106' }, 400, 'InvalidAuthor'],
      [{ title: 'T', author: 'A', isbn: '978\n001' }, 400, 'InvalidIsbn'],
      [{ title: 'T', author: 'A', isbn: '978\r002' }, 400, 'InvalidIsbn'],
      [{ title: 'T', author: 'A', isbn: '978\r\n003' }, 400, 'InvalidIsbn'],
      [{ title: 'Dup', author: 'A', isbn: ' 978-0-452-28423-4\u3000' }, 409, 'DuplicateIsbn'],
      [{ title: 'Cat0', author: 'A', isbn: '978-9-1', categoryId: '0' }, 400, 'InvalidArguments'],
      [{ title: 'CatBad', author: 'A', isbn: '978-9-2', categoryId: 'abc' }, 400, 'InvalidArguments'],
      [{ title: 'CatMiss', author: 'A', isbn: '978-9-3', categoryId: '999' }, 404, 'CategoryNotFound']
    ];
    for (const [payload, expectedStatus, expectedCode] of invalidBookCases) {
      const r = await postForm(srv.port, '/api/books', payload);
      assert.strictEqual(r.status, expectedStatus, `Expected ${expectedStatus} for ${JSON.stringify(payload)}, got ${r.status}: ${r.body}`);
      const j = JSON.parse(r.body);
      assert.strictEqual(j.ok, false);
      assert.strictEqual(j.error.code, expectedCode);
      assert.strictEqual(j.bookId, undefined);
    }

    const encodedNewlineBook = await rawRequest(srv.port, {
      method: 'POST',
      path: '/api/books',
      headers: {
        Origin: `http://127.0.0.1:${srv.port}`,
        'X-Library-Write': '1',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
      },
      body: 'title=%E5%89%8D%0A%E5%90%8E&author=A&isbn=978-9-107'
    });
    assert.strictEqual(encodedNewlineBook.status, 400, encodedNewlineBook.body);
    assert.strictEqual(JSON.parse(encodedNewlineBook.body).error.code, 'InvalidTitle');

    const invalidCopyCases = [
      ['/api/books/abc/copies', { receivedOn: '', location: '' }, 400, 'InvalidArguments'],
      ['/api/books/9999/copies', { receivedOn: '', location: '' }, 404, 'BookNotFound'],
      ['/api/books/11/copies', { receivedOn: '2026-02-29', location: '' }, 400, 'InvalidDate'],
      ['/api/books/11/copies', { receivedOn: 'not-a-date', location: '' }, 400, 'InvalidDate'],
      ['/api/books/11/copies', { receivedOn: '2026-11-26', location: '一楼\nA架' }, 400, 'InvalidLocation'],
      ['/api/books/11/copies', { receivedOn: '2026-11-26', location: '一楼\rA架' }, 400, 'InvalidLocation'],
      ['/api/books/11/copies', { receivedOn: '2026-11-26', location: '一楼\r\nA架' }, 400, 'InvalidLocation']
    ];
    for (const [reqPath, payload, expectedStatus, expectedCode] of invalidCopyCases) {
      const r = await postForm(srv.port, reqPath, payload);
      assert.strictEqual(r.status, expectedStatus, `Expected ${expectedStatus} for ${reqPath}: ${r.body}`);
      assert.strictEqual(JSON.parse(r.body).error.code, expectedCode);
    }

    const encodedNewlineCopy = await rawRequest(srv.port, {
      method: 'POST',
      path: '/api/books/11/copies',
      headers: {
        Origin: `http://127.0.0.1:${srv.port}`,
        'X-Library-Write': '1',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
      },
      body: 'receivedOn=2026-11-26&location=A%0D%0AB'
    });
    assert.strictEqual(encodedNewlineCopy.status, 400, encodedNewlineCopy.body);
    assert.strictEqual(JSON.parse(encodedNewlineCopy.body).error.code, 'InvalidLocation');

    assert.strictEqual(sha256File(dataA), hashBeforeFailures, 'Rejected writes must leave file untouched');

    // 验证紧接着成功添加时编号连续（#12），且字面量 "\\n"、引号、反斜杠与中文空格可落盘并在重启后正常重读
    const literalEscapedTitle = '中文\\n"书名"\\测 试';
    const literalEscapedAuthor = '李四\\n甲';
    const literalEscapedIsbn = '978-7-\\n-0012-3';
    const literalEscapedLocation = '东区\\n三层 "B-02"';
    const nextBook = JSON.parse((await postForm(srv.port, '/api/books', {
      title: literalEscapedTitle,
      author: literalEscapedAuthor,
      isbn: literalEscapedIsbn
    })).body);
    assert.strictEqual(nextBook.bookId, 12, 'Failed attempts must NOT consume bookId');
    assert.strictEqual(nextBook.book.categoryLabel, '');
    assert.strictEqual(nextBook.book.title, literalEscapedTitle);
    assert.strictEqual(nextBook.book.author, literalEscapedAuthor);
    assert.strictEqual(nextBook.book.isbn, literalEscapedIsbn);

    const nextCopyResp = await postForm(srv.port, '/api/books/12/copies', {
      receivedOn: '2026-11-26',
      location: literalEscapedLocation
    });
    assert.strictEqual(nextCopyResp.status, 201, nextCopyResp.body);
    const nextCopyJson = JSON.parse(nextCopyResp.body);
    assert.strictEqual(nextCopyJson.copy.location, literalEscapedLocation);

    // 验证紧邻首尾空白裁剪后无内部换行仍可正常写入（如首尾 \n 会被 text::trim 裁去）
    await stopChild(srv.child);
    srv = await startServer(dataA);
    const reloadedBook12 = await rawRequest(srv.port, { path: '/api/books/12' });
    assert.strictEqual(reloadedBook12.status, 200, reloadedBook12.body);
    const reloadedBook12Json = JSON.parse(reloadedBook12.body);
    assert.strictEqual(reloadedBook12Json.book.title, literalEscapedTitle);
    assert.strictEqual(reloadedBook12Json.book.author, literalEscapedAuthor);
    assert.strictEqual(reloadedBook12Json.book.isbn, literalEscapedIsbn);
    assert.strictEqual(reloadedBook12Json.copies[0].location, literalEscapedLocation);
    const cliBook12 = spawnSync(QUERY_EXE, ['--data', dataA, 'book', '--id', '12'], { encoding: 'utf8' });
    assert.strictEqual(cliBook12.status, 0);
    assert.deepStrictEqual(reloadedBook12Json, JSON.parse(cliBook12.stdout));

    // -------------------- 测试三：真实文件锁阻塞替换 -> SaveFailed 500 -> 解锁重试成功 --------------------
    const hashBeforeLock = sha256File(dataA);
    const locker = await acquireWindowsReadLock(dataA);
    try {
      const lockedSave = await postForm(srv.port, '/api/books', {
        title: 'ShouldFailUnderLock',
        author: 'LockAuthor',
        isbn: '978-7-000-00099-9',
        categoryId: '2'
      });
      assert.strictEqual(lockedSave.status, 500, `Expected 500 under file lock, got ${lockedSave.status}: ${lockedSave.body}`);
      const lockErr = JSON.parse(lockedSave.body);
      assert.strictEqual(lockErr.ok, false);
      assert.strictEqual(lockErr.error.code, 'SaveFailed');
      assert.strictEqual(sha256File(dataA), hashBeforeLock, 'Locked SaveFailed must keep old file intact');
    } finally {
      await stopChild(locker);
    }

    // 解锁后重试同一请求 -> 必须成功并分配连续编号 #13
    const retryAfterUnlock = await postForm(srv.port, '/api/books', {
      title: 'ShouldFailUnderLock',
      author: 'LockAuthor',
      isbn: '978-7-000-00099-9',
      categoryId: '2'
    });
    assert.strictEqual(retryAfterUnlock.status, 201, retryAfterUnlock.body);
    assert.strictEqual(JSON.parse(retryAfterUnlock.body).bookId, 13);

    // -------------------- 测试四：同进程并发两个独立新增馆藏请求 + 并发只读查询 --------------------
    const [conc1, conc2, concRead] = await Promise.all([
      postForm(srv.port, '/api/books/11/copies', { receivedOn: '2026-11-26', location: '并发-1' }),
      postForm(srv.port, '/api/books/11/copies', { receivedOn: '2026-11-26', location: '并发-2' }),
      rawRequest(srv.port, { path: '/api/books/11' })
    ]);
    assert.strictEqual(conc1.status, 201, conc1.body);
    assert.strictEqual(conc2.status, 201, conc2.body);
    assert.strictEqual(concRead.status, 200);
    const c1Id = JSON.parse(conc1.body).copyId;
    const c2Id = JSON.parse(conc2.body).copyId;
    assert.notStrictEqual(c1Id, c2Id, 'Concurrent copy adds must produce distinct IDs');
    const final11 = JSON.parse((await rawRequest(srv.port, { path: '/api/books/11' })).body);
    assert.strictEqual(final11.copies.length, 4);
    assert.strictEqual(fs.readdirSync(tempRoot).filter((f) => f.includes('.tmp')).length, 0);

    // -------------------- 测试五：安全边界（Origin/Host/Header/URL偷渡/重复字段/非法方法） --------------------
    const securityCases = [
      ['missing-origin', { method: 'POST', path: '/api/books', headers: { 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'title=a&author=b&isbn=1' }, 403, 'ForbiddenOrigin'],
      ['evil-origin', { method: 'POST', path: '/api/books', headers: { Origin: 'http://evil.example', 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'title=a&author=b&isbn=2' }, 403, 'ForbiddenOrigin'],
      ['null-origin', { method: 'POST', path: '/api/books', headers: { Origin: 'null', 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'title=a&author=b&isbn=3' }, 403, 'ForbiddenOrigin'],
      ['evil-host', { method: 'POST', path: '/api/books', headers: { Host: `localhost:${srv.port}`, Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'title=a&author=b&isbn=4' }, 403, 'ForbiddenOrigin'],
      ['cross-site-fetch', { method: 'POST', path: '/api/books', headers: { Origin: `http://127.0.0.1:${srv.port}`, 'Sec-Fetch-Site': 'cross-site', 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'title=a&author=b&isbn=5' }, 403, 'ForbiddenOrigin'],
      ['missing-write-header', { method: 'POST', path: '/api/books', headers: { Origin: `http://127.0.0.1:${srv.port}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'title=a&author=b&isbn=6' }, 403, 'MissingWriteHeader'],
      ['url-query-smuggling', { method: 'POST', path: '/api/books?title=Smuggled&author=A&isbn=7', headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: '' }, 400, 'InvalidArguments'],
      ['duplicate-identical-key', { method: 'POST', path: '/api/books', headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'title=A&title=A&author=B&isbn=8' }, 400, 'InvalidArguments'],
      ['unknown-form-key', { method: 'POST', path: '/api/books', headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'title=A&author=B&isbn=9&evil=1' }, 400, 'InvalidArguments'],
      ['wrong-content-type', { method: 'POST', path: '/api/books', headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1', 'Content-Type': 'application/json' }, body: '{}' }, 400, 'InvalidContentType'],
      ['disallowed-method-payments', { method: 'POST', path: '/api/payments', headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1' }, body: '' }, 405, 'MethodNotAllowed'],
      ['disallowed-delete-reader-payments', { method: 'DELETE', path: '/api/readers/1/payments', headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1' }, body: '' }, 405, 'MethodNotAllowed'],
      ['disallowed-waive-fees', { method: 'POST', path: '/api/fees/1/waive', headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1' }, body: '' }, 405, 'MethodNotAllowed'],
      ['disallowed-delete-book', { method: 'DELETE', path: '/api/books/11', headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1' }, body: '' }, 405, 'MethodNotAllowed']
    ];
    for (const [label, opts, expStatus, expCode] of securityCases) {
      const r = await rawRequest(srv.port, opts);
      assert.strictEqual(r.status, expStatus, `[${label}] expected ${expStatus}, got ${r.status}: ${r.body}`);
      assert.strictEqual(JSON.parse(r.body).error.code, expCode, `[${label}] unexpected error code: ${r.body}`);
    }

    await stopChild(srv.child);

    // -------------------- 测试六：编号用尽上限 BookIdExhausted / CopyIdExhausted --------------------
    const maxIdFile = path.join(tempRoot, 'max_id.txt');
    fs.writeFileSync(maxIdFile, [
      'library-data 6',
      'categories 2',
      '1 "未分类"',
      '2 "文学"',
      'books 1',
      '2147483647 2 "MaxBook" "A" "ISBN-MAX"',
      'copies 1',
      '2147483647 2147483647 2026-01-01 "Top"',
      'readers 0',
      'loans 0',
      'end',
      ''
    ].join('\n'), 'utf8');
    const maxHashBefore = sha256File(maxIdFile);
    srv = await startServer(maxIdFile);
    const bookEx = await postForm(srv.port, '/api/books', { title: 'OverMax', author: 'A', isbn: 'ISBN-NEW' });
    assert.strictEqual(bookEx.status, 409, bookEx.body);
    assert.strictEqual(JSON.parse(bookEx.body).error.code, 'BookIdExhausted');
    const copyEx = await postForm(srv.port, '/api/books/2147483647/copies', { receivedOn: '', location: '' });
    assert.strictEqual(copyEx.status, 409, copyEx.body);
    assert.strictEqual(JSON.parse(copyEx.body).error.code, 'CopyIdExhausted');
    assert.strictEqual(sha256File(maxIdFile), maxHashBefore);
    await stopChild(srv.child);

    // -------------------- 测试七：首次缺文件明确创建 + 损坏文件绝不覆盖 --------------------
    const newLibFile = path.join(tempRoot, 'first_time', 'library.txt');
    srv = await startServer(newLibFile);

    assert.strictEqual((await rawRequest(srv.port, { path: '/api/books?scopeCategoryId=0' })).status, 503);
    assert.strictEqual((await postForm(srv.port, '/api/books', { title: 'NoCreate', author: 'A', isbn: '1' })).status, 503);
    assert.strictEqual((await postForm(srv.port, '/api/books/1/copies', { receivedOn: '', location: '' })).status, 503);
    for (const [badInitPayload, expectedCode] of [
      [{ title: '首本\n跨行', author: '作者', isbn: '978-1', createIfMissing: '1' }, 'InvalidTitle'],
      [{ title: '首本', author: '作者\r跨行', isbn: '978-1', createIfMissing: '1' }, 'InvalidAuthor'],
      [{ title: '首本', author: '作者', isbn: '978\r\n1', createIfMissing: '1' }, 'InvalidIsbn']
    ]) {
      const badInit = await postForm(srv.port, '/api/books', badInitPayload);
      assert.strictEqual(badInit.status, 400, badInit.body);
      assert.strictEqual(JSON.parse(badInit.body).error.code, expectedCode);
      assert.strictEqual(fs.existsSync(newLibFile), false, 'createIfMissing=1 must NOT create file when line-break validation fails');
    }
    assert.strictEqual(fs.existsSync(newLibFile), false, 'Must NOT auto-create missing file without explicit createIfMissing=1');

    const firstCreate = await postForm(srv.port, '/api/books', {
      title: '首本入库',
      author: '初始作者',
      isbn: '978-7-000-00001-1',
      categoryId: '1',
      createIfMissing: '1'
    });
    assert.strictEqual(firstCreate.status, 201, firstCreate.body);
    const firstJson = JSON.parse(firstCreate.body);
    assert.strictEqual(firstJson.createdLibrary, true);
    assert.strictEqual(firstJson.bookId, 1);
    assert.strictEqual(fs.existsSync(newLibFile), true);

    const catsAfterInit = JSON.parse((await rawRequest(srv.port, { path: '/api/categories' })).body);
    assert.strictEqual(catsAfterInit.catalog.bookCount, 1);
    assert(catsAfterInit.categories.length >= 5, 'Default ordinary categories should exist after fresh init');
    await stopChild(srv.child);

    // 损坏文件即便携带 createIfMissing=1 也绝不按空库覆盖
    const corruptFile = path.join(tempRoot, 'corrupt.txt');
    fs.writeFileSync(corruptFile, 'corrupt-content\nbad\n', 'utf8');
    const corruptHash = sha256File(corruptFile);
    srv = await startServer(corruptFile);
    const badCreate = await postForm(srv.port, '/api/books', {
      title: 'ShouldNotOverwrite',
      author: 'A',
      isbn: '978-9',
      createIfMissing: '1'
    });
    assert.strictEqual(badCreate.status, 503, badCreate.body);
    assert.strictEqual(JSON.parse(badCreate.body).error.code, 'InvalidDataFile');
    assert.strictEqual(sha256File(corruptFile), corruptHash, 'Corrupt file must NEVER be overwritten');
    await stopChild(srv.child);

    if (formalBefore !== null) {
      assert.strictEqual(sha256File(FORMAL_DATA), formalBefore, 'Formal build/data/library.txt must remain untouched');
    }

    console.log('ALL PHASE 12D HTTP WRITE, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
