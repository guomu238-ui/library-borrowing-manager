'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const WEB_EXE = path.join(REPO_ROOT, 'build', 'library_web.exe');
const APP_EXE = path.join(REPO_ROOT, 'build', 'library_app.exe');

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => resolve(addr.port));
    });
  });
}

function rawRequest(port, { method = 'GET', path: reqPath = '/', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers: {
          ...headers,
          ...(method === 'POST' ? { 'Content-Length': Buffer.byteLength(body, 'utf8') } : {})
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
    if (body) req.write(body);
    req.end();
  });
}

function postForm(port, reqPath, fields, generation, extraHeaders = {}) {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(fields || {})) {
    if (v !== undefined && v !== null) qs.set(k, String(v));
  }
  const headers = {
    Origin: `http://127.0.0.1:${port}`,
    'X-Library-Write': '1',
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    ...(generation !== undefined && generation !== null ? { 'X-Library-Data-Generation': generation } : {}),
    ...extraHeaders
  };
  return rawRequest(port, { method: 'POST', path: reqPath, headers, body: qs.toString() });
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
        return { port, child, health: JSON.parse(h.body) };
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
    try { child.kill('SIGTERM'); } catch (_e) { finish(); return; }
    setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (_e) {}
      finish();
    }, 1500);
  });
}

function buildBaselineV8() {
  return [
    'library-data 8',
    'categories 2',
    '1 "未分类"',
    '2 "文学"',
    'books 2',
    '10 2 "红楼梦" "曹雪芹" "978-7-02-000220-7"',
    '11 2 "三体" "刘慈欣" "978-7-5366-9293-0"',
    'copies 3',
    '101 10 2026-01-10 "A架1层"',
    '102 10 2026-02-15 "A架2层"',
    '103 11 2026-03-01 "B架1层"',
    'readers 3',
    '101 "张三" "13800138001" "zs@example.com" ""',
    '102 "旧读者李" "" "" "QQ:legacy-102"',
    '103 "王五" "13800138003" "" ""',
    'loans 3',
    '201 101 101 2026-04-01 2026-05-01 2026-04-20 0 1',
    '202 102 102 2026-08-15 2026-10-14 - 1 2026-09-10 2026-09-14 2026-10-14 1',
    '203 101 103 2026-07-01 2026-07-31 2026-08-10 0 1',
    'payments 1',
    '301 101 2026-08-10 100 1',
    '203 100',
    'end',
    ''
  ].join('\n');
}

async function runExclusiveLockScript(filePath, durationMs) {
  const psScript = `
$fs = [System.IO.File]::Open('${filePath.replace(/'/g, "''")}', [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::Read)
Write-Output "LOCKED"
Start-Sleep -Milliseconds ${durationMs}
$fs.Close()
`;
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', psScript], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (d) => {
      out += d.toString('utf8');
      if (out.includes('LOCKED')) resolve();
    });
    child.on('error', reject);
    setTimeout(() => reject(new Error('Lock helper timed out')), 4000);
  });
  return child;
}

async function main() {
  assert(fs.existsSync(WEB_EXE), 'Missing build/library_web.exe');
  assert(fs.existsSync(APP_EXE), 'Missing build/library_app.exe');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-p12i-http-'));
  const runningServers = [];
  const track = (srv) => { runningServers.push(srv.child); return srv; };

  try {
    // -------------------- 场景 A：backup 不升级 v8、SHA256 精确一致、损坏与路径穿越拦截 --------------------
    const dataA = path.join(tmpRoot, 'library.txt');
    fs.writeFileSync(dataA, buildBaselineV8(), 'utf8');
    const v8Hash = sha256File(dataA);

    let srv = track(await startServer(dataA));
    assert.strictEqual(srv.health.phase, 'phase12i');
    assert.match(srv.health.generation, /^g[0-9a-f]+-1$/);
    const gen1 = srv.health.generation;

    // 无 generation 或错误 generation 的 POST 一律 409 StaleGeneration
    const noGenRes = await postForm(srv.port, '/api/backups', {}, null);
    assert.strictEqual(noGenRes.status, 409);
    assert.strictEqual(JSON.parse(noGenRes.body).error.code, 'StaleGeneration');

    const badGenRes = await postForm(srv.port, '/api/categories', { name: '禁止' }, 'wrong-gen-99');
    assert.strictEqual(badGenRes.status, 409);
    assert.strictEqual(JSON.parse(badGenRes.body).error.code, 'StaleGeneration');
    assert.strictEqual(sha256File(dataA), v8Hash, 'Rejected stale writes must not touch file');

    // 创建 2 份手动备份：不升级原 v8 文件，且两份备份 ID 唯一、SHA-256 与 v8 完全一致
    const bak1 = await postForm(srv.port, '/api/backups', {}, gen1);
    assert.strictEqual(bak1.status, 201, bak1.body);
    const bak1Json = JSON.parse(bak1.body);
    assert.strictEqual(bak1Json.backup.sha256, v8Hash);
    assert.strictEqual(bak1Json.backup.formatVersion, 8);
    assert.strictEqual(sha256File(dataA), v8Hash, 'Manual backup must NOT migrate v8 live file');

    const bak2 = await postForm(srv.port, '/api/backups', {}, gen1);
    assert.strictEqual(bak2.status, 201, bak2.body);
    const bak2Json = JSON.parse(bak2.body);
    assert.notStrictEqual(bak2Json.backup.id, bak1Json.backup.id);

    // 路径穿越（%2F 解码后被路由层 404 拒绝；%5C 或非法扩展名进入校验层返回 400 InvalidBackupId）& 损坏备份识别
    const travSlash = await rawRequest(srv.port, { path: '/api/backups/..%2Flibrary.txt/preview' });
    assert.strictEqual(travSlash.status, 404);
    const travBackslash = await rawRequest(srv.port, { path: '/api/backups/..%5Clibrary.txt/preview' });
    assert.strictEqual(travBackslash.status, 400);
    assert.strictEqual(JSON.parse(travBackslash.body).error.code, 'InvalidBackupId');

    const corruptBakPath = path.join(tmpRoot, 'backups', 'manual-corrupt-test.libbak');
    fs.writeFileSync(corruptBakPath, 'bad-corrupt-content\n', 'utf8');
    const bakList = JSON.parse((await rawRequest(srv.port, { path: '/api/backups' })).body);
    const corruptEntry = bakList.items.find((x) => x.id === 'manual-corrupt-test');
    assert(corruptEntry && corruptEntry.restorable === false && corruptEntry.valid === false);
    const corruptPreview = await rawRequest(srv.port, { path: '/api/backups/manual-corrupt-test/preview' });
    assert.strictEqual(corruptPreview.status, 409);
    assert.strictEqual(JSON.parse(corruptPreview.body).error.code, 'InvalidBackupFile');

    // -------------------- 场景 B：分类维护 + 书/馆藏/读者资料修改 + 停用/下架 -> 写入 v9 --------------------
    const createCat = await postForm(srv.port, '/api/categories', { name: '科幻' }, gen1);
    assert.strictEqual(createCat.status, 201, createCat.body);
    const sciId = JSON.parse(createCat.body).category.id;

    // 系统保护分类禁止改名/删除
    assert.strictEqual((await postForm(srv.port, '/api/categories/1/rename', { name: '新名', expectedName: '未分类' }, gen1)).status, 409);
    assert.strictEqual((await postForm(srv.port, '/api/categories/1/delete', { targetCategoryId: '2', expectedBookCount: '0', expectedCopyCount: '0' }, gen1)).status, 409);

    // 把书 #11 改名并移到新分类，保留自己原 ISBN
    const updBook11 = await postForm(srv.port, '/api/books/11/update', {
      title: '三体（修订版）',
      author: '刘慈欣',
      isbn: '978-7-5366-9293-0',
      categoryId: String(sciId),
      expectedTitle: '三体',
      expectedAuthor: '刘慈欣',
      expectedIsbn: '978-7-5366-9293-0',
      expectedCategoryId: '2'
    }, gen1);
    assert.strictEqual(updBook11.status, 200, updBook11.body);
    assert.strictEqual(JSON.parse(updBook11.body).changed, true);

    // 同一数据再传（旧预期会 409；传最新预期则 changed: false 不重写）
    assert.strictEqual((await postForm(srv.port, '/api/books/11/update', {
      title: '三体（新）', author: '刘慈欣', isbn: '978-7-5366-9293-0', categoryId: String(sciId),
      expectedTitle: '三体', expectedAuthor: '刘慈欣', expectedIsbn: '978-7-5366-9293-0', expectedCategoryId: '2'
    }, gen1)).status, 409);

    const hashBeforeNoop = sha256File(dataA);
    const noopBook11 = await postForm(srv.port, '/api/books/11/update', {
      title: '三体（修订版）', author: '刘慈欣', isbn: '978-7-5366-9293-0', categoryId: String(sciId),
      expectedTitle: '三体（修订版）', expectedAuthor: '刘慈欣', expectedIsbn: '978-7-5366-9293-0', expectedCategoryId: String(sciId)
    }, gen1);
    assert.strictEqual(JSON.parse(noopBook11.body).changed, false);
    assert.strictEqual(sha256File(dataA), hashBeforeNoop, 'No-op update must not rewrite disk');

    // 删除该分类并原子迁移到 1（未分类）
    const impactRes = JSON.parse((await rawRequest(srv.port, { path: `/api/categories/${sciId}/delete-impact` })).body);
    assert.strictEqual(impactRes.bookCount, 1);
    assert.strictEqual(impactRes.copyCount, 1);
    const delCat = await postForm(srv.port, `/api/categories/${sciId}/delete`, {
      targetCategoryId: '1', expectedBookCount: '1', expectedCopyCount: '1'
    }, gen1);
    assert.strictEqual(delCat.status, 200, delCat.body);

    // 馆藏 #102 在借禁止下架，#101 在架可下架与恢复，修改入库日期/位置保留 id
    const onLoanWithdraw = await postForm(srv.port, '/api/copies/102/status', { withdrawn: '1', expectedWithdrawn: '0' }, gen1);
    assert.strictEqual(onLoanWithdraw.status, 409);
    assert.strictEqual(JSON.parse(onLoanWithdraw.body).error.code, 'CopyOnLoan');

    const withdraw101 = await postForm(srv.port, '/api/copies/101/status', { withdrawn: '1', expectedWithdrawn: '0' }, gen1);
    assert.strictEqual(withdraw101.status, 200, withdraw101.body);
    assert.strictEqual(JSON.parse(withdraw101.body).book.stockState, 'BorrowedAndWithdrawn');

    // 停用已有借阅的读者 #102 + 给无手机号老读者 #102 改名（保留 legacyContact）
    const ren102 = await postForm(srv.port, '/api/readers/102/rename', { name: '旧读者李新名', expectedName: '旧读者李' }, gen1);
    assert.strictEqual(ren102.status, 200, ren102.body);
    assert.strictEqual(JSON.parse(ren102.body).reader.contact.legacyContact, 'QQ:legacy-102');

    const dis102 = await postForm(srv.port, '/api/readers/102/status', { enabled: '0', expectedEnabled: '1' }, gen1);
    assert.strictEqual(dis102.status, 200, dis102.body);
    assert.strictEqual(JSON.parse(dis102.body).reader.eligibility.status, 'ReaderDisabled');

    // 已停用读者 #102：禁止续借与借新书，但允许还书、允许全额缴费！
    assert.strictEqual((await postForm(srv.port, '/api/loans/202/renew', {
      expectedAsOf: srv.health.localDate, expectedDueOn: '2026-10-14', expectedRenewalCount: '1'
    }, gen1)).status, 409);
    const borrowDisabled = await postForm(srv.port, '/api/loans', { readerId: '102', copyId: '103', expectedAsOf: srv.health.localDate }, gen1);
    assert.strictEqual(borrowDisabled.status, 409);
    assert.strictEqual(JSON.parse(borrowDisabled.body).error.code, 'ReaderDisabled');

    const ret202 = await postForm(srv.port, '/api/loans/202/return', {
      expectedAsOf: srv.health.localDate,
      expectedDueOn: '2026-10-14',
      expectedRenewalCount: '1'
    }, gen1);
    assert.strictEqual(ret202.status, 200, ret202.body);
    const pay102 = await postForm(srv.port, '/api/readers/102/payments', {
      expectedAsOf: srv.health.localDate,
      expectedTotalUnpaidCents: JSON.parse(ret202.body).reader.eligibility.unpaidFineCentsStr || String(JSON.parse(ret202.body).reader.eligibility.unpaidFineCents)
    }, gen1);
    assert.strictEqual(pay102.status, 201, pay102.body);

    // 验证此时落盘已升级为 library-data 9
    assert(fs.readFileSync(dataA, 'utf8').startsWith('library-data 9'));

    // -------------------- 场景 C：完整只读历史查询 --------------------
    const hReader101 = JSON.parse((await rawRequest(srv.port, { path: '/api/history/readers/101' })).body);
    assert.strictEqual(hReader101.items.length, 2);
    assert.strictEqual(hReader101.items[0].loanId, 203);
    assert.strictEqual(hReader101.items[1].loanId, 201);
    assert.strictEqual(hReader101.items[1].displayState, 'Returned'); // 含 0 元正常归还
    assert.strictEqual(hReader101.items[0].paymentAllocations.length, 1);

    const hReader102 = JSON.parse((await rawRequest(srv.port, { path: '/api/history/readers/102' })).body);
    assert.strictEqual(hReader102.reader.name, '旧读者李新名');
    assert.strictEqual(hReader102.reader.enabled, false);
    assert.strictEqual(hReader102.items[0].renewals.length, 1);
    assert.strictEqual(hReader102.payments.length, 1);

    const hBook10 = JSON.parse((await rawRequest(srv.port, { path: '/api/history/books/10' })).body);
    assert.strictEqual(hBook10.items.length, 2);

    const hCopy101 = JSON.parse((await rawRequest(srv.port, { path: '/api/history/copies/101' })).body);
    assert.strictEqual(hCopy101.copy.withdrawn, true);
    assert.strictEqual(hCopy101.items.length, 1);
    assert.strictEqual(hCopy101.items[0].loanId, 201);

    // -------------------- 场景 D：受控恢复（正常/损坏/缺失文件 + Windows 锁失败不变代数 + 旧页 409） --------------------
    // 1) Windows 独占锁模拟磁盘覆盖失败：原文件内容与当前 generation 均不得变化
    const pvLock = JSON.parse((await rawRequest(srv.port, { path: `/api/backups/${bak1Json.backup.id}/preview` })).body);
    const liveBeforeLockHash = sha256File(dataA);
    const lockChild = await runExclusiveLockScript(dataA, 1200);
    const failRestore = await postForm(srv.port, `/api/backups/${bak1Json.backup.id}/restore`, {
      expectedAsOf: pvLock.asOf,
      expectedBackupSha256: pvLock.backup.sha256,
      expectedCurrentState: pvLock.currentFile.state,
      expectedCurrentSha256: pvLock.currentFile.sha256
    }, gen1);
    await stopChild(lockChild);
    assert.strictEqual(failRestore.status, 500, `Expected 500 on locked restore, got ${failRestore.status}: ${failRestore.body}`);
    assert.strictEqual(sha256File(dataA), liveBeforeLockHash);
    assert.strictEqual(JSON.parse((await rawRequest(srv.port, { path: '/api/health' })).body).generation, gen1);

    // 2) 损坏实时文件恢复 + 轮换 generation + 拦截旧 gen1 写入
    fs.writeFileSync(dataA, 'corrupted-by-accident\n', 'utf8');
    const pvCorruptLive = JSON.parse((await rawRequest(srv.port, { path: `/api/backups/${bak1Json.backup.id}/preview` })).body);
    assert.strictEqual(pvCorruptLive.currentFile.state, 'Invalid');

    const okRestore = await postForm(srv.port, `/api/backups/${bak1Json.backup.id}/restore`, {
      expectedAsOf: pvCorruptLive.asOf,
      expectedBackupSha256: pvCorruptLive.backup.sha256,
      expectedCurrentState: 'Invalid',
      expectedCurrentSha256: pvCorruptLive.currentFile.sha256
    }, gen1);
    assert.strictEqual(okRestore.status, 200, okRestore.body);
    const okRestoreJson = JSON.parse(okRestore.body);
    assert(okRestoreJson.preRestoreBackupId && okRestoreJson.preRestoreBackupId.startsWith('pre-restore-'));
    const gen2 = okRestoreJson.generation;
    assert.notStrictEqual(gen2, gen1);
    assert(fs.readFileSync(dataA, 'utf8').startsWith('library-data 9'));

    // 旧页持 gen1 提交写操作全部 409 StaleGeneration
    const staleAfterRestore = await Promise.all([
      postForm(srv.port, '/api/categories', { name: '并发旧写' }, gen1),
      postForm(srv.port, '/api/books/11/update', {
        title: '旧页改名', author: 'A', isbn: '978-7-5366-9293-0', categoryId: '2',
        expectedTitle: '三体', expectedAuthor: '刘慈欣', expectedIsbn: '978-7-5366-9293-0', expectedCategoryId: '2'
      }, gen1)
    ]);
    for (const r of staleAfterRestore) {
      assert.strictEqual(r.status, 409);
      assert.strictEqual(JSON.parse(r.body).error.code, 'StaleGeneration');
    }

    // 3) 缺失实时文件恢复（preRestoreBackupId === null）
    fs.unlinkSync(dataA);
    const pvMissing = JSON.parse((await rawRequest(srv.port, { path: `/api/backups/${bak1Json.backup.id}/preview` })).body);
    assert.strictEqual(pvMissing.currentFile.state, 'Missing');
    const restMissing = await postForm(srv.port, `/api/backups/${bak1Json.backup.id}/restore`, {
      expectedAsOf: pvMissing.asOf,
      expectedBackupSha256: pvMissing.backup.sha256,
      expectedCurrentState: 'Missing',
      expectedCurrentSha256: pvMissing.currentFile.sha256
    }, gen2);
    assert.strictEqual(restMissing.status, 200, restMissing.body);
    const restMissingJson = JSON.parse(restMissing.body);
    assert.strictEqual(restMissingJson.preRestoreBackupId, null);
    const gen3 = restMissingJson.generation;
    assert.notStrictEqual(gen3, gen2);

    // 4) 重启服务后 generation 前缀变化，重启前旧 generation 被拒
    await stopChild(srv.child);
    const srvRestarted = track(await startServer(dataA));
    assert.notStrictEqual(srvRestarted.health.generation, gen3);
    const staleBeforeRestart = await postForm(srvRestarted.port, '/api/categories', { name: '重启前写' }, gen3);
    assert.strictEqual(staleBeforeRestart.status, 409);
    assert.strictEqual(JSON.parse(staleBeforeRestart.body).error.code, 'StaleGeneration');

    console.log('ALL PHASE 12I WEB MANAGEMENT, HISTORY, BACKUP & GENERATION TESTS PASSED');
  } finally {
    await Promise.all(runningServers.map((c) => stopChild(c)));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
