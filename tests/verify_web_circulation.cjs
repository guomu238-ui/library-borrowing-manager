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

function buildRichV6Fixture(today) {
  // #101 旧缺手机且有 1 笔逾期在借（借期 40 天前 -> 应还 10 天前）
  // #102 正常读者无在借
  const overdueBorrow = addDaysStr(today, -40);
  const overdueDue = addDaysStr(today, -10);
  // #202 给 #102 也可准备稍后测试，#203 是 #102 即将到期可续借借阅（借于 20 天前，应还 10 天后）
  const winBorrow = addDaysStr(today, -20);
  const winDue = addDaysStr(today, 10);

  return [
    'library-data 6',
    'categories 2',
    '1 "未分类"',
    '2 "文学"',
    'books 3',
    '10 2 "SICP" "Harold Abelson" "978-0-262-51087-5"',
    '11 2 "Clean Code" "Robert C. Martin" "978-0-132-35088-4"',
    '12 2 "DDIA" "Martin Kleppmann" "978-1-449-37332-0"',
    'copies 3',
    '100 10 2025-10-01 "文学-01"',
    '101 11 2025-10-02 "文学-02"',
    '102 12 2025-10-03 "文学-03"',
    'readers 2',
    '101 "旧手机王五" "微信号: old_wangwu"',
    '102 "赵六" "13800001020"',
    'loans 2',
    `201 101 100 ${overdueBorrow} ${overdueDue} - 0`,
    `203 102 101 ${winBorrow} ${winDue} - 0`,
    'end',
    ''
  ].join('\n');
}

async function main() {
  assert(fs.existsSync(WEB_EXE), 'Missing build/library_web.exe');
  const formalBefore = fs.existsSync(FORMAL_DATA) ? sha256File(FORMAL_DATA) : null;
  const tempRoot = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp_p12f_circ_'));

  try {
    // -------------------- 1. 安全头校验 / 400 / 404 / 空库行为 --------------------
    const emptyFile = path.join(tempRoot, 'circ_empty.txt');
    fs.writeFileSync(emptyFile, buildEmptyV8(), 'utf8');
    let srv = await startServer(emptyFile);
    assert.strictEqual(srv.health.phase, 'phase12i');
    const today = srv.health.localDate;
    assert.match(today, /^\d{4}-\d{2}-\d{2}$/);

    // Same-origin / header guard on POST endpoints
    for (const p of ['/api/loans', '/api/loans/1/return', '/api/loans/1/renew']) {
      const noOrigin = await rawRequest(srv.port, {
        method: 'POST',
        path: p,
        headers: { 'X-Library-Write': '1', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'expectedAsOf=2026-11-26'
      });
      assert.strictEqual(noOrigin.status, 403, `Missing Origin on ${p}`);

      const noHeader = await rawRequest(srv.port, {
        method: 'POST',
        path: p,
        headers: { Origin: `http://127.0.0.1:${srv.port}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'expectedAsOf=2026-11-26'
      });
      assert.strictEqual(noHeader.status, 403, `Missing X-Library-Write on ${p}`);

      const badCt = await rawRequest(srv.port, {
        method: 'POST',
        path: p,
        headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1', 'Content-Type': 'application/json' },
        body: '{}'
      });
      assert.strictEqual(badCt.status, 400, `Wrong Content-Type on ${p}`);
    }

    // Query validation 400 / 404
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/loans' })).status, 400);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/loans?readerId=1&copyId=1' })).status, 400);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/loans?readerId=abc' })).status, 400);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/loans?readerId=999' })).status, 404);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/loans?copyId=999' })).status, 404);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/loans/999' })).status, 404);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/loans/notnum' })).status, 400);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/circulation/borrow-preview?readerId=1' })).status, 400);

    // 建 2 本书（#1 有 2 册副本，#2 有 3 册副本）与 2 位读者（#1 干净，#2 干净用于上限/重借）
    const b1 = JSON.parse((await postForm(srv.port, '/api/books', { title: '系统导论', author: 'Bryant', isbn: '978-c-1' })).body).bookId;
    const b2 = JSON.parse((await postForm(srv.port, '/api/books', { title: '编译设计', author: 'Aho', isbn: '978-c-2' })).body).bookId;
    const c1 = JSON.parse((await postForm(srv.port, `/api/books/${b1}/copies`, { receivedOn: today, location: 'A-1' })).body).copyId;
    const c2 = JSON.parse((await postForm(srv.port, `/api/books/${b1}/copies`, { receivedOn: today, location: 'A-2' })).body).copyId;
    const c3 = JSON.parse((await postForm(srv.port, `/api/books/${b2}/copies`, { receivedOn: today, location: 'B-1' })).body).copyId;
    const c4 = JSON.parse((await postForm(srv.port, `/api/books/${b2}/copies`, { receivedOn: today, location: 'B-2' })).body).copyId;
    const c5 = JSON.parse((await postForm(srv.port, `/api/books/${b2}/copies`, { receivedOn: today, location: 'B-3' })).body).copyId;
    const r1 = JSON.parse((await postForm(srv.port, '/api/readers', { name: '林测试', phone: '13800001111', email: 'lin@test.com' })).body).readerId;
    const r2 = JSON.parse((await postForm(srv.port, '/api/readers', { name: '陈测试', phone: '13800002222', email: '' })).body).readerId;

    // 空在借清单
    const emptyLoans = JSON.parse((await rawRequest(srv.port, { path: `/api/loans?readerId=${r1}&state=active` })).body);
    assert.strictEqual(emptyLoans.matchedCount, 0);
    assert.strictEqual(emptyLoans.items.length, 0);

    // 借出 #c1 -> 书目可借减至 1 -> 重复借 #c1 409 -> 同书 #c2 仍可借
    const pv1 = JSON.parse((await rawRequest(srv.port, { path: `/api/circulation/borrow-preview?readerId=${r1}&copyId=${c1}` })).body);
    assert.strictEqual(pv1.allowed, true);
    assert.strictEqual(pv1.proposedBorrowedOn, today);
    assert.strictEqual(pv1.proposedDueOn, addDaysStr(today, 30));

    // Stale expectedAsOf on borrow -> 409 StaleConfirmation
    const staleBorrow = await postForm(srv.port, '/api/loans', {
      readerId: String(r1),
      copyId: String(c1),
      expectedAsOf: addDaysStr(today, -1)
    });
    assert.strictEqual(staleBorrow.status, 409);
    assert.strictEqual(JSON.parse(staleBorrow.body).error.code, 'StaleConfirmation');

    const br1Res = await postForm(srv.port, '/api/loans', {
      readerId: String(r1),
      copyId: String(c1),
      expectedAsOf: today
    });
    assert.strictEqual(br1Res.status, 201, br1Res.body);
    const br1 = JSON.parse(br1Res.body);
    const loanA = br1.loanId;
    assert.strictEqual(br1.book.availability.available, 1);

    // 按 copyId 查到在借记录 loanA
    const copyActive = JSON.parse((await rawRequest(srv.port, { path: `/api/loans?copyId=${c1}&state=active` })).body);
    assert.strictEqual(copyActive.matchedCount, 1);
    assert.strictEqual(copyActive.items[0].loanId, loanA);

    // 同副本重复借出 -> 409 AlreadyBorrowed
    const dupRes = await postForm(srv.port, '/api/loans', {
      readerId: String(r2),
      copyId: String(c1),
      expectedAsOf: today
    });
    assert.strictEqual(dupRes.status, 409);
    assert.strictEqual(JSON.parse(dupRes.body).error.code, 'AlreadyBorrowed');

    // 同书另一副本 c2 仍可借，直到 r1 达到上限 3 册
    assert.strictEqual((await postForm(srv.port, '/api/loans', { readerId: String(r1), copyId: String(c2), expectedAsOf: today })).status, 201);
    assert.strictEqual((await postForm(srv.port, '/api/loans', { readerId: String(r1), copyId: String(c3), expectedAsOf: today })).status, 201);
    const pvLimit = JSON.parse((await rawRequest(srv.port, { path: `/api/circulation/borrow-preview?readerId=${r1}&copyId=${c4}` })).body);
    assert.strictEqual(pvLimit.allowed, false);
    assert.strictEqual(pvLimit.reasonCode, 'LimitReached');
    const postLimit = await postForm(srv.port, '/api/loans', { readerId: String(r1), copyId: String(c4), expectedAsOf: today });
    assert.strictEqual(postLimit.status, 409);
    assert.strictEqual(JSON.parse(postLimit.body).error.code, 'LimitReached');

    // 新借 30 天内尚不到续借窗口 -> 409 NotYetOpen
    const renewEarly = await postForm(srv.port, `/api/loans/${loanA}/renew`, {
      expectedAsOf: today,
      expectedDueOn: br1.dueOn,
      expectedRenewalCount: '0'
    });
    assert.strictEqual(renewEarly.status, 409);
    assert.strictEqual(JSON.parse(renewEarly.body).error.code, 'NotYetOpen');

    // 归还 loanA -> 重新借出 c1 给 r2 (loanB) -> 再拿着旧 loanA 去归还绝不误还 loanB！
    const retA = await postForm(srv.port, `/api/loans/${loanA}/return`, {
      expectedAsOf: today,
      expectedDueOn: br1.dueOn,
      expectedRenewalCount: '0'
    });
    assert.strictEqual(retA.status, 200, retA.body);
    assert.strictEqual(JSON.parse(retA.body).returnedOn, today);

    const brB = await postForm(srv.port, '/api/loans', {
      readerId: String(r2),
      copyId: String(c1),
      expectedAsOf: today
    });
    assert.strictEqual(brB.status, 201);
    const loanB = JSON.parse(brB.body).loanId;
    assert(loanB !== loanA);

    const staleRetA = await postForm(srv.port, `/api/loans/${loanA}/return`, {
      expectedAsOf: today,
      expectedDueOn: br1.dueOn,
      expectedRenewalCount: '0'
    });
    assert.strictEqual(staleRetA.status, 409);
    assert.strictEqual(JSON.parse(staleRetA.body).error.code, 'AlreadyReturned');
    const stillActiveB = JSON.parse((await rawRequest(srv.port, { path: `/api/loans/${loanB}` })).body);
    assert.strictEqual(stillActiveB.loan.returnedOn, null);

    // -------------------- 2. 真实 Windows 文件锁拦截与解锁重试（borrow / return / renew） --------------------
    // 先准备一笔可续借的借阅到测试文件或等下在 richFixture 上锁 renew；先在此文件测 borrow + return 锁恢复
    let lockChild = await acquireWindowsReadLock(emptyFile);
    const hashLocked = sha256File(emptyFile);
    try {
      const lockedBorrow = await postForm(srv.port, '/api/loans', {
        readerId: String(r1),
        copyId: String(c4),
        expectedAsOf: today
      });
      assert.strictEqual(lockedBorrow.status, 500, lockedBorrow.body);
      assert.strictEqual(JSON.parse(lockedBorrow.body).error.code, 'SaveFailed');

      const lockedReturn = await postForm(srv.port, `/api/loans/${loanB}/return`, {
        expectedAsOf: today,
        expectedDueOn: addDaysStr(today, 30),
        expectedRenewalCount: '0'
      });
      assert.strictEqual(lockedReturn.status, 500, lockedReturn.body);
      assert.strictEqual(JSON.parse(lockedReturn.body).error.code, 'SaveFailed');
      assert.strictEqual(sha256File(emptyFile), hashLocked);
    } finally {
      await stopChild(lockChild);
    }
    // 解锁后重试 borrow 与 return 立即成功
    const retryBorrow = await postForm(srv.port, '/api/loans', {
      readerId: String(r1),
      copyId: String(c4),
      expectedAsOf: today
    });
    assert.strictEqual(retryBorrow.status, 201, retryBorrow.body);

    const retryReturn = await postForm(srv.port, `/api/loans/${loanB}/return`, {
      expectedAsOf: today,
      expectedDueOn: addDaysStr(today, 30),
      expectedRenewalCount: '0'
    });
    assert.strictEqual(retryReturn.status, 200, retryReturn.body);

    // -------------------- 3. 同进程并发：借书 + 还书 + 续借(准备) + 新增馆藏 + 改联系方式 --------------------
    // 让 r2 借 c1, 先归还无；给 conc准备 c1(刚还) 借出、conc return r1 的 c2、conc copy、conc contact
    const r1LoansBefore = JSON.parse((await rawRequest(srv.port, { path: `/api/loans?readerId=${r1}&state=active` })).body).items;
    const loanC2 = r1LoansBefore.find((l) => l.copyId === c2);
    assert(loanC2);

    const [pBorrow, pReturn, pCopy, pContact] = await Promise.all([
      postForm(srv.port, '/api/loans', { readerId: String(r2), copyId: String(c5), expectedAsOf: today }),
      postForm(srv.port, `/api/loans/${loanC2.loanId}/return`, {
        expectedAsOf: today,
        expectedDueOn: loanC2.dueOn,
        expectedRenewalCount: String(loanC2.renewalCount)
      }),
      postForm(srv.port, `/api/books/${b1}/copies`, { receivedOn: today, location: '并发新架' }),
      postForm(srv.port, `/api/readers/${r2}/contact`, { phone: '13800002222', email: 'conc2@test.com' })
    ]);
    assert.strictEqual(pBorrow.status, 201, pBorrow.body);
    assert.strictEqual(pReturn.status, 200, pReturn.body);
    assert.strictEqual(pCopy.status, 201, pCopy.body);
    assert.strictEqual(pContact.status, 200, pContact.body);

    await stopChild(srv.child);
    srv = await startServer(emptyFile);
    assert.strictEqual(JSON.parse((await rawRequest(srv.port, { path: `/api/books/${b1}` })).body).copies.length, 3);
    assert.strictEqual(JSON.parse((await rawRequest(srv.port, { path: `/api/readers/${r2}` })).body).reader.contact.email, 'conc2@test.com');
    assert.strictEqual(JSON.parse((await rawRequest(srv.port, { path: `/api/loans/${loanC2.loanId}` })).body).loan.returnedOn, today);
    assert.strictEqual(JSON.parse((await rawRequest(srv.port, { path: `/api/loans?copyId=${c5}&state=active` })).body).matchedCount, 1);
    await stopChild(srv.child);

    // -------------------- 4. v6 升级 v8 + 逾期/欠费/旧缺手机 + 续借锁与上限 --------------------
    const richV6 = path.join(tempRoot, 'rich_v6.txt');
    fs.writeFileSync(richV6, buildRichV6Fixture(today), 'utf8');
    const v6Hash = sha256File(richV6);
    srv = await startServer(richV6);

    // 纯 GET 绝不修改 v6 文件
    const r101Loans = JSON.parse((await rawRequest(srv.port, { path: '/api/loans?readerId=101&state=active' })).body);
    assert.strictEqual(r101Loans.matchedCount, 1);
    assert.strictEqual(r101Loans.items[0].displayState, 'Overdue');
    assert.strictEqual(r101Loans.items[0].fine.overdueDays, 10);
    assert.strictEqual(r101Loans.items[0].fine.unpaidCents, 100);
    assert.strictEqual(sha256File(richV6), v6Hash, 'GET /api/loans must keep v6 untouched');

    // #101 有逾期未还，借 #102 被拦截
    const pv101 = JSON.parse((await rawRequest(srv.port, { path: '/api/circulation/borrow-preview?readerId=101&copyId=102' })).body);
    assert.strictEqual(pv101.allowed, false);
    assert.strictEqual(pv101.reasonCode, 'HasOverdueAndUnpaidFine');

    // #102 对 #203 续借：先测试 Stale expectedDueOn，再测试 Windows 锁 500 SaveFailed，解锁重试成功（200，renewalCount=1）
    const d203Before = JSON.parse((await rawRequest(srv.port, { path: '/api/loans/203' })).body);
    assert.strictEqual(d203Before.loan.renewal.eligible, true);
    const staleRenew = await postForm(srv.port, '/api/loans/203/renew', {
      expectedAsOf: today,
      expectedDueOn: addDaysStr(today, 11),
      expectedRenewalCount: '0'
    });
    assert.strictEqual(staleRenew.status, 409);
    assert.strictEqual(JSON.parse(staleRenew.body).error.code, 'StaleConfirmation');

    lockChild = await acquireWindowsReadLock(richV6);
    try {
      const lockedRenew = await postForm(srv.port, '/api/loans/203/renew', {
        expectedAsOf: today,
        expectedDueOn: d203Before.loan.dueOn,
        expectedRenewalCount: '0'
      });
      assert.strictEqual(lockedRenew.status, 500);
      assert.strictEqual(JSON.parse(lockedRenew.body).error.code, 'SaveFailed');
    } finally {
      await stopChild(lockChild);
    }

    const okRenew = await postForm(srv.port, '/api/loans/203/renew', {
      expectedAsOf: today,
      expectedDueOn: d203Before.loan.dueOn,
      expectedRenewalCount: '0'
    });
    assert.strictEqual(okRenew.status, 200, okRenew.body);
    const renData = JSON.parse(okRenew.body);
    assert.strictEqual(renData.renewalCount, 1);
    assert.strictEqual(renData.newDueOn, addDaysStr(d203Before.loan.dueOn, 30));

    // v6 写后自动升级为 library-data 9，且 #101 逾期归还后仍提示有未结清 100 分欠费并阻止同日再借
    assert(fs.readFileSync(richV6, 'utf8').startsWith('library-data 9'));
    const ret101 = await postForm(srv.port, '/api/loans/201/return', {
      expectedAsOf: today,
      expectedDueOn: addDaysStr(today, -10),
      expectedRenewalCount: '0'
    });
    assert.strictEqual(ret101.status, 200);
    const ret101Json = JSON.parse(ret101.body);
    assert.strictEqual(ret101Json.loan.fine.unpaidCents, 100);
    assert.strictEqual(ret101Json.reader.eligibility.status, 'HasUnpaidFine');
    await stopChild(srv.child);

    // 重启验证持久化
    srv = await startServer(richV6);
    const d203After = JSON.parse((await rawRequest(srv.port, { path: '/api/loans/203' })).body);
    assert.strictEqual(d203After.loan.renewalCount, 1);
    assert.strictEqual(d203After.loan.dueOn, addDaysStr(d203Before.loan.dueOn, 30));
    await stopChild(srv.child);

    // -------------------- 5. 缺库不自动建库 / 损坏文件不覆盖 --------------------
    const missingFile = path.join(tempRoot, 'missing_circ.txt');
    srv = await startServer(missingFile);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/loans?readerId=1' })).status, 503);
    assert.strictEqual((await postForm(srv.port, '/api/loans', { readerId: '1', copyId: '1', expectedAsOf: today })).status, 503);
    assert.strictEqual(fs.existsSync(missingFile), false, 'Circulation must never auto-create missing file');
    await stopChild(srv.child);

    const corruptFile = path.join(tempRoot, 'corrupt_circ.txt');
    fs.writeFileSync(corruptFile, 'corrupt-circ\n', 'utf8');
    const cHash = sha256File(corruptFile);
    srv = await startServer(corruptFile);
    assert.strictEqual((await postForm(srv.port, '/api/loans/1/return', { expectedAsOf: today, expectedDueOn: today, expectedRenewalCount: '0' })).status, 503);
    assert.strictEqual(sha256File(corruptFile), cHash, 'Circulation must never overwrite corrupt file');
    await stopChild(srv.child);

    if (formalBefore !== null) {
      assert.strictEqual(sha256File(FORMAL_DATA), formalBefore, 'Formal build/data/library.txt must remain untouched');
    }

    console.log('ALL PHASE 12F HTTP CIRCULATION, LOCK, CONCURRENCY & PERSISTENCE TESTS PASSED');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
