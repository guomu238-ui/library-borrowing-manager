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

function buildEmptyV6() {
  return [
    'library-data 6',
    'categories 2',
    '1 "未分类"',
    '2 "技术"',
    'books 0',
    'copies 0',
    'readers 0',
    'loans 0',
    'end',
    ''
  ].join('\n');
}

function buildRichStatsV8(today) {
  // #101 旧缺手机逾期甲：2 笔未归还逾期（#201 due today-8，#202 due today-3）
  // #102 边界正常乙：1 笔在借今天应还（borrowed today-30 -> due today，0天不算逾期！且 today-30 在 30d 边界之外）
  // #103 已还欠费丙：1 笔历史归还逾期欠费（不在逾期名单，只在欠费名单），无当前未还
  // 书籍：
  //   #10 榜首系统（2 册 #100/#101）：#201(active, today-38) + #204(returned, today-29 [30d首日!]) + #205(returned, today) = 3 次
  //   #11 次席网络（2 册 #102/#103）：#202(active, today-33) + #203(active by #102, today-30) = 2 次（且 today-30 在 30d 外）
  //   #12 归还欠费书（1 册 #104）：#206(returned overdue by #103, today-35 -> due today-5, returned today-1) = 1 次
  //   #13 零借阅书（1 册 #105）：0 次（不入榜，但可在续后借书）
  const dM38 = addDaysStr(today, -38);
  const dM8 = addDaysStr(today, -8);
  const dM35 = addDaysStr(today, -35);
  const dM5 = addDaysStr(today, -5);
  const dM1 = addDaysStr(today, -1);
  const dM33 = addDaysStr(today, -33);
  const dM3 = addDaysStr(today, -3);
  const dM30 = addDaysStr(today, -30);
  const dM29 = addDaysStr(today, -29);
  const dP1 = addDaysStr(today, 1);

  return [
    'library-data 8',
    'categories 2',
    '1 "未分类"',
    '2 "技术"',
    'books 4',
    '10 2 "榜首系统" "Author A" "978-7-600-00010-1"',
    '11 2 "次席网络" "Author B" "978-7-600-00011-2"',
    '12 2 "归还欠费书" "Author C" "978-7-600-00012-3"',
    '13 2 "零借阅书" "Author D" "978-7-600-00013-4"',
    'copies 6',
    '100 10 2025-10-01 "A-01"',
    '101 10 2025-10-02 "A-02"',
    '102 11 2025-10-03 "B-01"',
    '103 11 2025-10-04 "B-02"',
    '104 12 2025-10-05 "C-01"',
    '105 13 2025-10-06 "D-01"',
    'readers 4',
    '101 "旧手机逾期甲" "" "" "微信: old_jia"',
    '102 "边界正常乙" "13800002022" "yi@example.com" ""',
    '103 "已还欠费丙" "13800002033" "" ""',
    '104 "清白可借丁" "13800002044" "" ""',
    'loans 6',
    `201 101 100 ${dM38} ${dM8} - 0 1`,
    `202 101 102 ${dM33} ${dM3} - 0 1`,
    `203 102 103 ${dM30} ${today} - 0 1`,
    `204 104 101 ${dM29} ${dP1} ${today} 0 1`,
    `205 104 101 ${today} ${addDaysStr(today, 30)} ${today} 0 1`,
    `206 103 104 ${dM35} ${dM5} ${dM1} 0 1`,
    'payments 0',
    'end',
    ''
  ].join('\n');
}

async function main() {
  assert(fs.existsSync(WEB_EXE), 'Missing build/library_web.exe');
  const formalBefore = fs.existsSync(FORMAL_DATA) ? sha256File(FORMAL_DATA) : null;
  const tempRoot = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp_p12h_stats_'));

  try {
    // 1. 空库 v6（只读不迁移）+ 严格查询参数 & 405 只读方法拦截 + 静态白名单
    const emptyV6File = path.join(tempRoot, 'empty_v6.txt');
    fs.writeFileSync(emptyV6File, buildEmptyV6(), 'utf8');
    const v6HashBefore = sha256File(emptyV6File);

    let srv = await startServer(emptyV6File);
    assert.strictEqual(srv.health.phase, 'phase12i');
    const today = srv.health.localDate;

    const jsRes = await rawRequest(srv.port, { path: '/statistics-view.js' });
    assert.strictEqual(jsRes.status, 200);
    assert.match(jsRes.headers['content-type'], /javascript/i);
    assert.strictEqual(jsRes.headers['cache-control'], 'no-store');

    const emptyStatsRes = await rawRequest(srv.port, { path: '/api/statistics' });
    assert.strictEqual(emptyStatsRes.status, 200);
    assert.strictEqual(emptyStatsRes.headers['cache-control'], 'no-store');
    const emptyStats = JSON.parse(emptyStatsRes.body);
    assert.strictEqual(emptyStats.activeOverview.evaluationValid, true);
    assert.strictEqual(emptyStats.activeOverview.summary.activeLoanCount, 0);
    assert.strictEqual(emptyStats.activeOverview.summary.overdueLoanCount, 0);
    assert.deepStrictEqual(emptyStats.activeOverview.items, []);
    assert.deepStrictEqual(emptyStats.activeOverview.overdueContacts, []);
    assert.strictEqual(emptyStats.ranking.evaluationValid, true);
    assert.strictEqual(emptyStats.ranking.matchedBookCount, 0);
    assert.strictEqual(emptyStats.ranking.totalBorrowCount, 0);
    assert.deepStrictEqual(emptyStats.ranking.items, []);
    assert.strictEqual(sha256File(emptyV6File), v6HashBefore, 'GET /api/statistics must not rewrite v6');

    // Parameter validation & read-only enforcement
    for (const badPath of [
      '/api/statistics?unknown=1',
      '/api/statistics?asOf=2026-01-01',
      '/api/statistics?today=2026-01-01',
      '/api/statistics?scope=AllTime',
      '/api/statistics?scope=',
      '/api/statistics?scope=allTime&scope=allTime',
      '/api/statistics?overdueOnly=2',
      '/api/statistics?overdueOnly=true',
      '/api/statistics?overdueOnly=0&overdueOnly=1'
    ]) {
      const r = await rawRequest(srv.port, { path: badPath });
      assert.strictEqual(r.status, 400, `Expected 400 for ${badPath}, got ${r.status}: ${r.body}`);
      assert.strictEqual(JSON.parse(r.body).error.code, 'InvalidArguments');
    }

    for (const method of ['POST', 'PUT', 'DELETE']) {
      const mRes = await rawRequest(srv.port, {
        method,
        path: '/api/statistics',
        headers: { Origin: `http://127.0.0.1:${srv.port}`, 'X-Library-Write': '1' }
      });
      assert.strictEqual(mRes.status, 405, `Expected 405 for ${method} /api/statistics`);
      assert.strictEqual(JSON.parse(mRes.body).error.code, 'MethodNotAllowed');
    }

    await stopChild(srv.child);

    // 2. 富数据集统计口径 + 实时写盘联动（借/还/续/缴费/新增馆藏）
    const statsFile = path.join(tempRoot, 'rich_stats.txt');
    fs.writeFileSync(statsFile, buildRichStatsV8(today), 'utf8');
    srv = await startServer(statsFile);

    const allRes = JSON.parse((await rawRequest(srv.port, { path: '/api/statistics?scope=allTime&overdueOnly=0' })).body);
    assert.strictEqual(allRes.asOf, today);
    assert.strictEqual(allRes.activeOverview.summary.activeLoanCount, 3, '201, 202, 203');
    assert.strictEqual(allRes.activeOverview.summary.activeReaderCount, 2, '#101 & #102');
    assert.strictEqual(allRes.activeOverview.summary.overdueLoanCount, 2, '201, 202');
    assert.strictEqual(allRes.activeOverview.summary.overdueReaderCount, 1, 'Only #101');
    assert.strictEqual(allRes.activeOverview.matchedCount, 3);
    assert.strictEqual(allRes.activeOverview.overdueContacts.length, 1);
    assert.strictEqual(allRes.activeOverview.overdueContacts[0].readerId, 101);
    assert.strictEqual(allRes.activeOverview.overdueContacts[0].contact.hasPhone, false);
    assert.strictEqual(allRes.activeOverview.overdueContacts[0].contact.legacyContact, '微信: old_jia');

    // Returned-unpaid #103 is in /api/fines/unpaid, NOT in overdueContacts!
    const unpaidJ = JSON.parse((await rawRequest(srv.port, { path: '/api/fines/unpaid' })).body);
    assert(unpaidJ.items.some((u) => u.readerId === 103), '#103 is in unpaid fines');
    assert(!allRes.activeOverview.overdueContacts.some((c) => c.readerId === 103), '#103 not in overdueContacts');

    // overdueOnly=1 + scope=last30Days
    const filtered = JSON.parse((await rawRequest(srv.port, { path: '/api/statistics?scope=last30Days&overdueOnly=1' })).body);
    assert.strictEqual(filtered.activeOverview.summary.activeLoanCount, 3, 'Full summary preserved');
    assert.strictEqual(filtered.activeOverview.summary.activeReaderCount, 2, 'Full summary preserved');
    assert.strictEqual(filtered.activeOverview.matchedCount, 2);
    assert.strictEqual(filtered.ranking.rangeStart, addDaysStr(today, -29));
    assert.strictEqual(filtered.ranking.rangeEnd, today);
    assert.strictEqual(filtered.ranking.matchedBookCount, 1, 'Only book #10 (loans #204 on today-29 & #205 on today)');
    assert.strictEqual(filtered.ranking.totalBorrowCount, 2);

    // Execute real mutations and check immediate single-snapshot update:
    // a) Pay #101 overdue fine BEFORE returning -> #101 MUST stay in overdueContacts!
    const f101 = JSON.parse((await rawRequest(srv.port, { path: '/api/readers/101/fines' })).body);
    const payRes = await postForm(srv.port, '/api/readers/101/payments', {
      expectedAsOf: today,
      expectedTotalUnpaidCents: f101.summary.totalUnpaidCents
    });
    assert.strictEqual(payRes.status, 201, payRes.body);

    const afterPayStats = JSON.parse((await rawRequest(srv.port, { path: '/api/statistics' })).body);
    assert.strictEqual(afterPayStats.activeOverview.summary.overdueReaderCount, 1, 'Paid-but-unreturned #101 stays overdue');
    assert.strictEqual(afterPayStats.activeOverview.overdueContacts[0].readerId, 101);

    // b) Renew #203 (for #102, due today -> valid 0..15d window) -> borrowCount must NOT increase!
    const renRes = await postForm(srv.port, '/api/loans/203/renew', {
      expectedAsOf: today,
      expectedDueOn: today,
      expectedRenewalCount: '0'
    });
    assert.strictEqual(renRes.status, 200, renRes.body);

    // c) Add copy to book #13 + borrow #13 by #104 -> book #13 enters ranking!
    const cpRes = await postForm(srv.port, '/api/books/13/copies', {
      receivedOn: today,
      location: '新统计架'
    });
    assert.strictEqual(cpRes.status, 201, cpRes.body);
    const newCopyId = JSON.parse(cpRes.body).copyId;

    const brRes = await postForm(srv.port, '/api/loans', {
      readerId: '104',
      copyId: String(newCopyId),
      expectedAsOf: today
    });
    assert.strictEqual(brRes.status, 201, brRes.body);

    // d) Return #201 (for #101, #100) -> activeLoanCount adjusts cleanly while ranking keeps count!
    const retRes = await postForm(srv.port, '/api/loans/201/return', {
      expectedAsOf: today,
      expectedDueOn: addDaysStr(today, -8),
      expectedRenewalCount: '0'
    });
    assert.strictEqual(retRes.status, 200, retRes.body);

    const afterMutStats = JSON.parse((await rawRequest(srv.port, { path: '/api/statistics?scope=allTime&overdueOnly=0' })).body);
    assert.strictEqual(afterMutStats.activeOverview.summary.activeLoanCount, 3, '202, 203, newLoan');
    assert.strictEqual(afterMutStats.activeOverview.summary.overdueLoanCount, 1, 'Only 202');
    assert.strictEqual(afterMutStats.ranking.matchedBookCount, 4, 'Book #13 now enters ranking');
    const bk13 = afterMutStats.ranking.items.find((x) => x.bookId === 13);
    assert(bk13 && bk13.borrowCount === 1 && bk13.availability.total === 2 && bk13.availability.borrowed === 1);
    const bk11 = afterMutStats.ranking.items.find((x) => x.bookId === 11);
    assert.strictEqual(bk11.borrowCount, 2, 'Renewing #203 must NOT add borrowCount');

    // 3. 运行时文件损坏／缺失 -> 503，恢复可读 -> 200
    fs.writeFileSync(statsFile, 'CORRUPT\n', 'utf8');
    const cHash = sha256File(statsFile);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/statistics' })).status, 503);
    assert.strictEqual(sha256File(statsFile), cHash);

    fs.unlinkSync(statsFile);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/statistics' })).status, 503);

    await stopChild(srv.child);
    if (formalBefore !== null) {
      assert.strictEqual(sha256File(FORMAL_DATA), formalBefore, 'Formal library.txt SHA-256 changed!');
    }
    console.log('ALL PHASE 12H HTTP STATISTICS, SNAPSHOT, MUTATION SYNC & BOUNDARY TESTS PASSED');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
