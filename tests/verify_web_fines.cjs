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
const FORMAL_DATA = path.join(BUILD_DIR, 'data', 'library.txt');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').toUpperCase();
}

function addDaysStr(ymd, deltaDays) {
  const parts = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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

function rawRequest(port, { method = 'GET', path: reqPath, headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          Connection: 'close',
          ...(method === 'POST' ? { 'Content-Length': String(buf.length) } : {}),
          ...headers
        }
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
    if (buf.length > 0) {
      req.write(buf);
    }
    req.end();
  });
}

const generationByPort = new Map();

function postForm(port, reqPath, fields) {
  const qs = new URLSearchParams(fields).toString();
  const gen = generationByPort.get(port);
  return rawRequest(port, {
    method: 'POST',
    path: reqPath,
    headers: {
      Origin: `http://127.0.0.1:${port}`,
      'X-Library-Write': '1',
      ...(gen ? { 'X-Library-Data-Generation': gen } : {}),
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
    },
    body: qs
  });
}

async function startServer(dataPath) {
  const port = await getFreePort();
  const child = spawn(WEB_EXE, ['--port', String(port), '--data', dataPath], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const logs = [];
  child.stdout.on('data', (d) => logs.push(d.toString('utf8')));
  child.stderr.on('data', (d) => logs.push(d.toString('utf8')));

  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`library_web.exe exited prematurely (${child.exitCode}): ${logs.join('')}`);
    }
    try {
      const h = await rawRequest(port, { path: '/api/health' });
      if (h.status === 200) {
        const parsed = JSON.parse(h.body);
        if (parsed && parsed.generation) {
          generationByPort.set(port, parsed.generation);
        }
        return { port, child, health: parsed };
      }
    } catch (_e) {}
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('Timed out waiting for library_web.exe');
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
    try { child.kill(); } catch (_e) {}
    setTimeout(() => {
      if (!done && child.exitCode === null) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      }
      setTimeout(finish, 250);
    }, 800);
  });
}

function acquireWindowsReadLock(targetPath) {
  return new Promise((resolve, reject) => {
    const script = [
      'const fs = require("fs");',
      'const p = process.argv[1];',
      'const fd = fs.openSync(p, "r");',
      'process.stdout.write("LOCKED\\n");',
      'setInterval(() => {}, 1000);'
    ].join('\n');
    const child = spawn(process.execPath, ['-e', script, targetPath], {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8');
      if (out.includes('LOCKED')) {
        resolve(child);
      }
    });
    child.on('error', reject);
    setTimeout(() => {
      if (!out.includes('LOCKED')) {
        reject(new Error('Failed to acquire read lock'));
      }
    }, 3000);
  });
}

function buildEmptyV8() {
  return [
    'library-data 8',
    'categories 2',
    '1 "未分类"',
    '2 "计算机"',
    'books 0',
    'copies 0',
    'readers 0',
    'loans 0',
    'payments 0',
    'end',
    ''
  ].join('\n');
}

function buildLegacyV6Fixture(today) {
  // v6 旧库规则：在借未还的 #201 保留追收（100 分 AccruingUnpaid）；
  // v6 中已归还的 #202 / #203 迁移为免追收（ExemptLegacy，0 分）。
  const b201 = addDaysStr(today, -40);
  const d201 = addDaysStr(today, -10);
  const b202 = addDaysStr(today, -35);
  const d202 = addDaysStr(today, -5);
  const r202 = addDaysStr(today, -2);
  const b203 = addDaysStr(today, -34);
  const d203 = addDaysStr(today, -4);
  const r203 = addDaysStr(today, -1);

  return [
    'library-data 6',
    'categories 2',
    '1 "未分类"',
    '2 "工程"',
    'books 3',
    '10 2 "系统架构" "Author A" "978-7-300-00010-1"',
    '11 2 "编译原理" "Author B" "978-7-300-00011-2"',
    '12 2 "网络协议" "Author C" "978-7-300-00012-3"',
    'copies 3',
    '100 10 2025-10-01 "A-01"',
    '101 10 2025-10-02 "A-02"',
    '102 11 2025-10-03 "B-01"',
    'readers 3',
    '101 "王五旧在借" "13800001011"',
    '102 "赵六旧已还" "13800001022"',
    '103 "孙七清白" "13800001033"',
    'loans 3',
    `201 101 100 ${b201} ${d201} - 0`,
    `202 101 101 ${b202} ${d202} ${r202} 0`,
    `203 102 102 ${b203} ${d203} ${r203} 0`,
    'end',
    ''
  ].join('\n');
}

function buildFinesV8Fixture(today) {
  // v8 启用追收后，#101 欠费总额 130 分（在借 #201 100 分 + 已还 #202 30 分）
  // #102 欠费总额 30 分（已还 #203）+ 3 册未逾期在借（#204..206，结清后变为 LimitReached）
  const b201 = addDaysStr(today, -40);
  const d201 = addDaysStr(today, -10);
  const b202 = addDaysStr(today, -35);
  const d202 = addDaysStr(today, -5);
  const r202 = addDaysStr(today, -2);
  const b203 = addDaysStr(today, -34);
  const d203 = addDaysStr(today, -4);
  const r203 = addDaysStr(today, -1);
  const bAct = addDaysStr(today, -5);
  const dAct = addDaysStr(today, 25);

  return [
    'library-data 8',
    'categories 2',
    '1 "未分类"',
    '2 "工程"',
    'books 3',
    '10 2 "系统架构" "Author A" "978-7-300-00010-1"',
    '11 2 "编译原理" "Author B" "978-7-300-00011-2"',
    '12 2 "网络协议" "Author C" "978-7-300-00012-3"',
    'copies 6',
    '100 10 2025-10-01 "A-01"',
    '101 10 2025-10-02 "A-02"',
    '102 11 2025-10-03 "B-01"',
    '103 11 2025-10-04 "B-02"',
    '104 12 2025-10-05 "C-01"',
    '105 12 2025-10-06 "C-02"',
    'readers 3',
    '101 "王五欠费" "13800001011" "" ""',
    '102 "赵六多笔" "13800001022" "" ""',
    '103 "孙七清白" "13800001033" "" ""',
    'loans 6',
    `201 101 100 ${b201} ${d201} - 0 1`,
    `202 101 101 ${b202} ${d202} ${r202} 0 1`,
    `203 102 102 ${b203} ${d203} ${r203} 0 1`,
    `204 102 103 ${bAct} ${dAct} - 0 1`,
    `205 102 104 ${bAct} ${dAct} - 0 1`,
    `206 102 105 ${bAct} ${dAct} - 0 1`,
    'payments 0',
    'end',
    ''
  ].join('\n');
}

function buildFuturePaymentV8(today) {
  const tomorrow = addDaysStr(today, 1);
  const b = addDaysStr(today, -40);
  const d = addDaysStr(today, -10);
  const r = addDaysStr(today, -5);
  return [
    'library-data 8',
    'categories 2',
    '1 "未分类"',
    '2 "工程"',
    'books 1',
    '10 2 "未来日期夹具" "Author F" "978-7-300-00099-9"',
    'copies 1',
    '100 10 2025-10-01 "F-01"',
    'readers 1',
    '101 "未来缴费张" "13800009999" "" ""',
    'loans 1',
    `201 101 100 ${b} ${d} ${r} 0 1`,
    'payments 1',
    `1 101 ${tomorrow} 50 1`,
    '201 50',
    'end',
    ''
  ].join('\n');
}

async function main() {
  assert(fs.existsSync(WEB_EXE), 'Missing build/library_web.exe');
  const formalBefore = fs.existsSync(FORMAL_DATA) ? sha256File(FORMAL_DATA) : null;
  const tempRoot = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp_p12g_fines_'));

  try {
    // -------------------- 1. 安全与参数边界 / 空库行为 --------------------
    const emptyFile = path.join(tempRoot, 'fines_empty.txt');
    fs.writeFileSync(emptyFile, buildEmptyV8(), 'utf8');
    let srv = await startServer(emptyFile);
    assert.strictEqual(srv.health.phase, 'phase12i');
    const today = srv.health.localDate;
    assert.match(today, /^\d{4}-\d{2}-\d{2}$/);

    // Static assets check for fees-view.js & QR svg
    for (const [sPath, mimeRe] of [
      ['/fees-view.js', /javascript/i],
      ['/assets/demo-payment-qr.svg', /image\/svg\+xml/i]
    ]) {
      const asset = await rawRequest(srv.port, { path: sPath });
      assert.strictEqual(asset.status, 200, `${sPath} status=${asset.status}`);
      assert.match(asset.headers['content-type'], mimeRe);
    }

    // Security header checks on POST /api/readers/1/payments
    const noOrigin = await rawRequest(srv.port, {
      method: 'POST',
      path: '/api/readers/1/payments',
      headers: { 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `expectedAsOf=${today}&expectedTotalUnpaidCents=10`
    });
    assert.strictEqual(noOrigin.status, 403);
    assert.strictEqual(JSON.parse(noOrigin.body).error.code, 'ForbiddenOrigin');

    const noHdr = await rawRequest(srv.port, {
      method: 'POST',
      path: '/api/readers/1/payments',
      headers: { Origin: `http://127.0.0.1:${srv.port}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `expectedAsOf=${today}&expectedTotalUnpaidCents=10`
    });
    assert.strictEqual(noHdr.status, 403);
    assert.strictEqual(JSON.parse(noHdr.body).error.code, 'MissingWriteHeader');

    const badCt = await rawRequest(srv.port, {
      method: 'POST',
      path: '/api/readers/1/payments',
      headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1', 'Content-Type': 'application/json' },
      body: '{}'
    });
    assert.strictEqual(badCt.status, 400);
    assert.strictEqual(JSON.parse(badCt.body).error.code, 'InvalidContentType');

    const smuggled = await rawRequest(srv.port, {
      method: 'POST',
      path: `/api/readers/1/payments?expectedAsOf=${today}&expectedTotalUnpaidCents=10`,
      headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: ''
    });
    assert.strictEqual(smuggled.status, 400);
    assert.strictEqual(JSON.parse(smuggled.body).error.code, 'InvalidArguments');

    const dupKey = await rawRequest(srv.port, {
      method: 'POST',
      path: '/api/readers/1/payments',
      headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `expectedAsOf=${today}&expectedAsOf=${today}&expectedTotalUnpaidCents=10`
    });
    assert.strictEqual(dupKey.status, 400);
    assert.strictEqual(JSON.parse(dupKey.body).error.code, 'InvalidArguments');

    // Disallowed HTTP methods -> 405
    for (const [method, p] of [
      ['DELETE', '/api/readers/1/payments'],
      ['POST', '/api/readers/1/fines'],
      ['POST', '/api/fines/unpaid']
    ]) {
      const mRes = await rawRequest(srv.port, {
        method,
        path: p,
        headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1' }
      });
      assert.strictEqual(mRes.status, 405, `${method} ${p}`);
      assert.strictEqual(JSON.parse(mRes.body).error.code, 'MethodNotAllowed');
    }

    // Empty DB overview & missing reader
    const emptyOv = await rawRequest(srv.port, { path: '/api/fines/unpaid' });
    assert.strictEqual(emptyOv.status, 200);
    const emptyOvJ = JSON.parse(emptyOv.body);
    assert.strictEqual(emptyOvJ.evaluationValid, true);
    assert.strictEqual(emptyOvJ.unpaidReaderCount, 0);
    assert.strictEqual(emptyOvJ.totalUnpaidCents, '0');
    assert.deepStrictEqual(emptyOvJ.items, []);

    const missingGet = await rawRequest(srv.port, { path: '/api/readers/9999/fines' });
    assert.strictEqual(missingGet.status, 404);
    assert.strictEqual(JSON.parse(missingGet.body).error.code, 'ReaderNotFound');

    const badReaderGet = await rawRequest(srv.port, { path: '/api/readers/abc/fines' });
    assert.strictEqual(badReaderGet.status, 400);

    // Strict decimal string rejection on expectedTotalUnpaidCents
    for (const badCents of ['', ' 30', '-1', '1.5', '1e2', '9223372036854775808']) {
      const res = await postForm(srv.port, '/api/readers/101/payments', {
        expectedAsOf: today,
        expectedTotalUnpaidCents: badCents
      });
      assert.strictEqual(res.status, 400, `Expected 400 for "${badCents}", got ${res.status}: ${res.body}`);
    }

    await stopChild(srv.child);

    // -------------------- 2. v6 旧库免追收与只读不改 -> 文件锁 500 -> 解锁重试 -> 201 升 v8 -> 重启留存 --------------------
    const fileV6 = path.join(tempRoot, 'fines_v6.txt');
    fs.writeFileSync(fileV6, buildLegacyV6Fixture(today), 'utf8');
    const v6HashBefore = sha256File(fileV6);

    srv = await startServer(fileV6);

    const ovV6Res = await rawRequest(srv.port, { path: '/api/fines/unpaid' });
    assert.strictEqual(ovV6Res.status, 200);
    assert.strictEqual(ovV6Res.headers['cache-control'], 'no-store');
    const ovV6 = JSON.parse(ovV6Res.body);
    assert.strictEqual(ovV6.evaluationValid, true);
    assert.strictEqual(ovV6.unpaidReaderCount, 1, 'v6 exempts #102 historical returned loan');
    assert.strictEqual(ovV6.totalUnpaidCents, '100');

    const detV6Res = await rawRequest(srv.port, { path: '/api/readers/101/fines' });
    assert.strictEqual(detV6Res.status, 200);
    const detV6 = JSON.parse(detV6Res.body);
    assert.strictEqual(detV6.summary.totalUnpaidCents, '100');
    assert.strictEqual(detV6.items[0].fineStatus, 'AccruingUnpaid');
    assert.strictEqual(detV6.items[1].fineStatus, 'ExemptLegacy');
    assert.strictEqual(detV6.items[1].unpaidCents, '0');

    // Pure GET must not modify v6 bytes
    assert.strictEqual(sha256File(fileV6), v6HashBefore, 'GET must not modify v6 file');

    // Windows read lock -> 500 SaveFailed, rollback in memory, unlock retry succeeds -> 201
    const lockProc = await acquireWindowsReadLock(fileV6);
    try {
      const failSave = await postForm(srv.port, '/api/readers/101/payments', {
        expectedAsOf: today,
        expectedTotalUnpaidCents: '100'
      });
      assert.strictEqual(failSave.status, 500, `Expected 500 SaveFailed, got ${failSave.status}: ${failSave.body}`);
      assert.strictEqual(JSON.parse(failSave.body).error.code, 'SaveFailed');
    } finally {
      await stopChild(lockProc);
    }

    assert.strictEqual(sha256File(fileV6), v6HashBefore, 'SaveFailed must leave v6 untouched');

    const payV6 = await postForm(srv.port, '/api/readers/101/payments', {
      expectedAsOf: today,
      expectedTotalUnpaidCents: '100'
    });
    assert.strictEqual(payV6.status, 201, payV6.body);
    assert.strictEqual(JSON.parse(payV6.body).paymentId, 1);
    assert(fs.readFileSync(fileV6, 'utf8').startsWith('library-data 9'), 'Payment write migrates v6 to v9');

    await stopChild(srv.child);
    srv = await startServer(fileV6);
    const afterRestartV6 = JSON.parse((await rawRequest(srv.port, { path: '/api/readers/101/fines' })).body);
    assert.strictEqual(afterRestartV6.payments.length, 1);
    assert.strictEqual(afterRestartV6.summary.totalPaidCents, '100');
    assert.strictEqual(afterRestartV6.summary.totalUnpaidCents, '0');
    assert.strictEqual(afterRestartV6.reader.eligibility.status, 'HasOverdue');
    await stopChild(srv.child);

    // -------------------- 3. v8 多笔追收（在借+已还）-> 409 StaleConfirmation / NoUnpaidFine -> 201 -> 同进程并发 --------------------
    const fileV8 = path.join(tempRoot, 'fines_v8.txt');
    fs.writeFileSync(fileV8, buildFinesV8Fixture(today), 'utf8');
    const v8HashBefore = sha256File(fileV8);

    srv = await startServer(fileV8);

    const ovRes = await rawRequest(srv.port, { path: '/api/fines/unpaid' });
    assert.strictEqual(ovRes.status, 200);
    const ov = JSON.parse(ovRes.body);
    assert.strictEqual(ov.evaluationValid, true);
    assert.strictEqual(ov.unpaidReaderCount, 2);
    assert.strictEqual(ov.totalUnpaidCents, '160');
    assert.strictEqual(typeof ov.totalUnpaidCents, 'string');
    assert.strictEqual(ov.items[0].readerId, 101);
    assert.strictEqual(ov.items[0].unpaidCents, '130');
    assert.strictEqual(ov.items[1].readerId, 102);
    assert.strictEqual(ov.items[1].unpaidCents, '30');

    const det101Res = await rawRequest(srv.port, { path: '/api/readers/101/fines' });
    assert.strictEqual(det101Res.status, 200);
    const det101 = JSON.parse(det101Res.body);
    assert.strictEqual(det101.evaluationValid, true);
    assert.strictEqual(det101.canSettle, true);
    assert.strictEqual(det101.summary.totalAccruedCents, '130');
    assert.strictEqual(det101.summary.totalPaidCents, '0');
    assert.strictEqual(det101.summary.totalUnpaidCents, '130');
    assert.strictEqual(det101.items.length, 2);
    assert.strictEqual(det101.items[0].fineStatus, 'AccruingUnpaid');
    assert.strictEqual(det101.items[1].fineStatus, 'ReturnedUnpaid');

    // StaleConfirmation checks (wrong date, wrong amount)
    const staleDate = await postForm(srv.port, '/api/readers/101/payments', {
      expectedAsOf: addDaysStr(today, -1),
      expectedTotalUnpaidCents: '130'
    });
    assert.strictEqual(staleDate.status, 409);
    assert.strictEqual(JSON.parse(staleDate.body).error.code, 'StaleConfirmation');

    const staleAmt = await postForm(srv.port, '/api/readers/101/payments', {
      expectedAsOf: today,
      expectedTotalUnpaidCents: '100'
    });
    assert.strictEqual(staleAmt.status, 409);
    assert.strictEqual(JSON.parse(staleAmt.body).error.code, 'StaleConfirmation');

    // 0 balance on #103 -> 409 NoUnpaidFine
    const zeroSettle = await postForm(srv.port, '/api/readers/103/payments', {
      expectedAsOf: today,
      expectedTotalUnpaidCents: '0'
    });
    assert.strictEqual(zeroSettle.status, 409);
    assert.strictEqual(JSON.parse(zeroSettle.body).error.code, 'NoUnpaidFine');
    assert.strictEqual(sha256File(fileV8), v8HashBefore, 'Failed 409 must leave file untouched');

    const retryPay = await postForm(srv.port, '/api/readers/101/payments', {
      expectedAsOf: today,
      expectedTotalUnpaidCents: '130'
    });
    assert.strictEqual(retryPay.status, 201, retryPay.body);
    const payJson = JSON.parse(retryPay.body);
    assert.strictEqual(payJson.ok, true);
    assert.strictEqual(payJson.paymentId, 1);
    assert.strictEqual(payJson.paidOn, today);
    assert.strictEqual(payJson.totalCents, '130');
    assert.strictEqual(payJson.payment.allocations.length, 2);
    assert.strictEqual(payJson.fineSummary.totalUnpaidCents, '0');
    assert.strictEqual(payJson.reader.eligibility.status, 'HasOverdue', 'Active overdue #201 still restricts borrowing');

    // Restart server to verify payment persistence & updated fine summary
    await stopChild(srv.child);
    srv = await startServer(fileV8);

    const afterRestart101 = JSON.parse((await rawRequest(srv.port, { path: '/api/readers/101/fines' })).body);
    assert.strictEqual(afterRestart101.payments.length, 1);
    assert.strictEqual(afterRestart101.payments[0].paymentId, 1);
    assert.strictEqual(afterRestart101.summary.totalPaidCents, '130');
    assert.strictEqual(afterRestart101.summary.totalUnpaidCents, '0');
    assert.strictEqual(afterRestart101.items[0].fineStatus, 'Settled');
    assert.strictEqual(afterRestart101.reader.eligibility.status, 'HasOverdue');

    const repeat101 = await postForm(srv.port, '/api/readers/101/payments', {
      expectedAsOf: today,
      expectedTotalUnpaidCents: '0'
    });
    assert.strictEqual(repeat101.status, 409);
    assert.strictEqual(JSON.parse(repeat101.body).error.code, 'NoUnpaidFine');

    // 同进程并发（重复缴费 + 还书 + 改联系方式 + 新增馆藏）
    const d201Str = addDaysStr(today, -10);
    const [sA, sB, retRes, rcRes, cpRes] = await Promise.all([
      postForm(srv.port, '/api/readers/102/payments', {
        expectedAsOf: today,
        expectedTotalUnpaidCents: '30'
      }),
      postForm(srv.port, '/api/readers/102/payments', {
        expectedAsOf: today,
        expectedTotalUnpaidCents: '30'
      }),
      postForm(srv.port, '/api/loans/201/return', {
        expectedAsOf: today,
        expectedDueOn: d201Str,
        expectedRenewalCount: '0'
      }),
      postForm(srv.port, '/api/readers/103/contact', {
        phone: '13900001039',
        email: 'concur103@example.com'
      }),
      postForm(srv.port, '/api/books/10/copies', {
        receivedOn: today,
        location: '并发新增架'
      })
    ]);

    const settleCodes = [sA.status, sB.status].sort((a, b) => a - b);
    assert.deepStrictEqual(settleCodes, [201, 409], `Expected [201,409], got ${settleCodes}`);
    const winner = sA.status === 201 ? JSON.parse(sA.body) : JSON.parse(sB.body);
    assert.strictEqual(winner.reader.eligibility.status, 'LimitReached', '#102 has 3 active loans -> LimitReached');
    assert.strictEqual(retRes.status, 200, retRes.body);
    assert.strictEqual(rcRes.status, 200, rcRes.body);
    assert.strictEqual(cpRes.status, 201, cpRes.body);

    // Restart again to verify all 4 concurrent mutations survived on disk
    await stopChild(srv.child);
    srv = await startServer(fileV8);

    const check101 = JSON.parse((await rawRequest(srv.port, { path: '/api/readers/101/fines' })).body);
    assert.strictEqual(check101.reader.eligibility.status, 'Ok', '#101 paid all and returned #201 -> Ok');
    const check102 = JSON.parse((await rawRequest(srv.port, { path: '/api/readers/102/fines' })).body);
    assert.strictEqual(check102.payments.length, 1);
    assert.strictEqual(check102.summary.totalUnpaidCents, '0');
    const check103 = JSON.parse((await rawRequest(srv.port, { path: '/api/readers/103' })).body);
    assert.strictEqual(check103.reader.contact.phone, '13900001039');
    const checkB10 = JSON.parse((await rawRequest(srv.port, { path: '/api/books/10' })).body);
    assert.strictEqual(checkB10.copies.length, 3);
    assert.strictEqual(fs.readdirSync(tempRoot).filter((f) => f.includes('.tmp')).length, 0);

    // -------------------- 4. 未来缴费日期 InvalidDate & 破损/缺失文件 503 安全恢复 --------------------
    await stopChild(srv.child);
    const futureFile = path.join(tempRoot, 'future_pay.txt');
    fs.writeFileSync(futureFile, buildFuturePaymentV8(today), 'utf8');
    srv = await startServer(futureFile);

    const futGet = await rawRequest(srv.port, { path: '/api/readers/101/fines' });
    assert.strictEqual(futGet.status, 200);
    const futJ = JSON.parse(futGet.body);
    assert.strictEqual(futJ.evaluationValid, false);
    assert.strictEqual(futJ.calculationStatus, 'InvalidDate');
    assert.strictEqual(futJ.totalUnpaidCents, undefined);
    assert.strictEqual(futJ.summary.totalUnpaidCents, null);
    assert.strictEqual(futJ.canSettle, false);
    assert.strictEqual(futJ.reader.name, '未来缴费张');

    const futOv = JSON.parse((await rawRequest(srv.port, { path: '/api/fines/unpaid' })).body);
    assert.strictEqual(futOv.evaluationValid, false);
    assert.strictEqual(futOv.totalUnpaidCents, null);

    const futPost = await postForm(srv.port, '/api/readers/101/payments', {
      expectedAsOf: today,
      expectedTotalUnpaidCents: '10'
    });
    assert.strictEqual(futPost.status, 409);
    assert.strictEqual(JSON.parse(futPost.body).error.code, 'InvalidDate');

    // Corrupt -> 503 InvalidDataFile
    fs.writeFileSync(futureFile, 'BAD_HEADER\nbroken\n', 'utf8');
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/fines/unpaid' })).status, 503);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/readers/101/fines' })).status, 503);
    assert.strictEqual((await postForm(srv.port, '/api/readers/101/payments', {
      expectedAsOf: today,
      expectedTotalUnpaidCents: '10'
    })).status, 503);

    // Missing -> 503 FileNotFound
    fs.unlinkSync(futureFile);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/fines/unpaid' })).status, 503);

    await stopChild(srv.child);

    if (formalBefore !== null) {
      assert.strictEqual(sha256File(FORMAL_DATA), formalBefore, 'Formal library.txt SHA-256 changed!');
    }
    console.log('ALL PHASE 12G HTTP FINES, CONCURRENCY, LOCK & PERSISTENCE TESTS PASSED');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
