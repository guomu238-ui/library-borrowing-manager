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
    '2 "文学"',
    'books 0',
    'copies 0',
    'readers 0',
    'loans 0',
    'payments 0',
    'end',
    ''
  ].join('\n');
}

function buildRichV6Fixture() {
  return [
    'library-data 6',
    'categories 2',
    '1 "未分类"',
    '2 "文学"',
    'books 2',
    '10 2 "SICP" "Harold Abelson" "978-0-262-51087-5"',
    '11 2 "Clean Code" "Robert C. Martin" "978-0-132-35088-4"',
    'copies 2',
    '100 10 2025-10-01 "文学-01"',
    '101 11 2025-10-02 "文学-02"',
    'readers 2',
    '101 "王五" "微信号: old_wangwu"',
    '102 "赵六" "13800001020"',
    'loans 2',
    '201 101 100 2025-10-10 2025-11-09 - 0',
    '202 102 101 2025-10-12 2025-11-11 2025-11-20 0',
    'end',
    ''
  ].join('\n');
}

async function main() {
  assert(fs.existsSync(WEB_EXE), `Missing ${WEB_EXE}`);
  const formalBefore = fs.existsSync(FORMAL_DATA) ? sha256File(FORMAL_DATA) : null;
  const tempRoot = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp_p12e_readers_'));

  try {
    // -------------------- 1. 合法空库新增中文/英文空格/同名读者 + 查找 + 重启保留 --------------------
    const emptyFile = path.join(tempRoot, 'empty.txt');
    fs.writeFileSync(emptyFile, buildEmptyV8(), 'utf8');
    let srv = await startServer(emptyFile);

    const rChinese = await postForm(srv.port, '/api/readers', {
      name: '  陈知微\u3000',
      phone: '13800138001',
      email: ''
    });
    assert.strictEqual(rChinese.status, 201, rChinese.body);
    const j1 = JSON.parse(rChinese.body);
    assert.strictEqual(j1.readerId, 1);
    assert.strictEqual(j1.reader.name, '陈知微');
    assert.strictEqual(j1.reader.contact.hasEmail, false);

    const rEnglishSpaces = await postForm(srv.port, '/api/readers', {
      name: '  Grace   Hopper  ',
      phone: '13900139002',
      email: 'Grace.H@example.org'
    });
    assert.strictEqual(rEnglishSpaces.status, 201, rEnglishSpaces.body);
    const j2 = JSON.parse(rEnglishSpaces.body);
    assert.strictEqual(j2.readerId, 2);
    assert.strictEqual(j2.reader.name, 'Grace   Hopper');

    // 同名读者允许且分配独立编号 #3 #4；字面量 \n、引号、反斜杠往返保留
    const dup1 = JSON.parse((await postForm(srv.port, '/api/readers', {
      name: '张\\n"三"\\甲',
      phone: '13800138001',
      email: ''
    })).body);
    const dup2 = JSON.parse((await postForm(srv.port, '/api/readers', {
      name: '张\\n"三"\\甲',
      phone: '13700000003',
      email: ''
    })).body);
    assert.strictEqual(dup1.readerId, 3);
    assert.strictEqual(dup2.readerId, 4);

    // 按英文小写关键词匹配 & 按正整数精确 ID 匹配 & 排序
    const kwRes = JSON.parse((await rawRequest(srv.port, { path: '/api/readers?keyword=hopper&filter=all' })).body);
    assert.strictEqual(kwRes.totalReaders, 4);
    assert.strictEqual(kwRes.matchedCount, 1);
    assert.strictEqual(kwRes.items[0].id, 2);

    const idRes = JSON.parse((await rawRequest(srv.port, { path: '/api/readers?keyword=%204%E3%80%80' })).body);
    assert.strictEqual(idRes.matchedCount, 1);
    assert.strictEqual(idRes.items[0].id, 4);

    const sameNameRes = JSON.parse((await rawRequest(srv.port, {
      path: '/api/readers?keyword=' + encodeURIComponent('张\\n"三"\\甲')
    })).body);
    assert.strictEqual(sameNameRes.matchedCount, 2);
    assert.deepStrictEqual(sameNameRes.items.map((x) => x.id), [3, 4]);

    // 关闭重启留存检查
    await stopChild(srv.child);
    srv = await startServer(emptyFile);
    const afterRestartList = JSON.parse((await rawRequest(srv.port, { path: '/api/readers' })).body);
    assert.strictEqual(afterRestartList.totalReaders, 4);
    assert.strictEqual(afterRestartList.items[2].name, '张\\n"三"\\甲');

    // -------------------- 2. 全面输入校验拒绝（原文件 SHA-256 与后续编号 #5 不变） --------------------
    const hashBeforeRejects = sha256File(emptyFile);
    const invalidCreateCases = [
      [{ name: '  \u3000 ', phone: '13800000001', email: '' }, 400, 'EmptyName'],
      [{ name: '合法', phone: '', email: '' }, 400, 'EmptyPhone'],
      [{ name: '合法', phone: '1380000000', email: '' }, 400, 'InvalidPhone'],
      [{ name: '合法', phone: '138000000012', email: '' }, 400, 'InvalidPhone'],
      [{ name: '合法', phone: '23800000001', email: '' }, 400, 'InvalidPhone'],
      [{ name: '合法', phone: '１３８０００００００１', email: '' }, 400, 'InvalidPhone'],
      [{ name: '合法', phone: '138 0000 0001', email: '' }, 400, 'InvalidPhone'],
      [{ name: '合法', phone: '+8613800000001', email: '' }, 400, 'InvalidPhone'],
      [{ name: '合法', phone: '13800000001', email: 'not-an-email' }, 400, 'InvalidEmail'],
      [{ name: '合法', phone: '13800000001', email: 'a@b' }, 400, 'InvalidEmail'],
      [{ name: '合法', phone: '13800000001', email: 'a..b@x.com' }, 400, 'InvalidEmail'],
      [{ name: '跨\n行', phone: '13800000001', email: '' }, 400, 'InvalidName'],
      [{ name: '跨\r行', phone: '13800000001', email: '' }, 400, 'InvalidName'],
      [{ name: '跨\r\n行', phone: '13800000001', email: '' }, 400, 'InvalidName'],
      [{ name: '合法', phone: '138\n00000001', email: '' }, 400, 'InvalidPhone'],
      [{ name: '合法', phone: '13800000001', email: 'a@x\n.com' }, 400, 'InvalidEmail']
    ];
    for (const [payload, expStatus, expCode] of invalidCreateCases) {
      const r = await postForm(srv.port, '/api/readers', payload);
      assert.strictEqual(r.status, expStatus, `Case ${JSON.stringify(payload)}: got ${r.status} ${r.body}`);
      assert.strictEqual(JSON.parse(r.body).error.code, expCode, r.body);
    }

    // 原始编码 %0A / NUL / 重复字段 / 非法参数
    const rawBadBodies = [
      ['encoded-nl', '/api/readers', 'name=%E5%89%8D%0A%E5%90%8E&phone=13800000001&email=', 400, 'InvalidName'],
      ['embedded-nul', '/api/readers', 'name=A%00B&phone=13800000001&email=', 400, 'InvalidArguments'],
      ['dup-key', '/api/readers', 'name=A&name=A&phone=13800000001&email=', 400, 'InvalidArguments'],
      ['forbidden-id-key', '/api/readers', 'id=99&name=A&phone=13800000001&email=', 400, 'InvalidArguments'],
      ['missing-email-on-contact', '/api/readers/1/contact', 'phone=13800000009', 400, 'InvalidArguments'],
      ['missing-phone-on-contact', '/api/readers/1/contact', 'email=x@y.com', 400, 'InvalidArguments'],
      ['forbidden-name-on-contact', '/api/readers/1/contact', 'name=X&phone=13800000009&email=', 400, 'InvalidArguments'],
      ['forbidden-legacy-on-contact', '/api/readers/1/contact', 'phone=13800000009&email=&legacyContact=hack', 400, 'InvalidArguments']
    ];
    for (const [label, reqPath, body, expStatus, expCode] of rawBadBodies) {
      const r = await rawRequest(srv.port, {
        method: 'POST',
        path: reqPath,
        headers: {
          Origin: `http://127.0.0.1:${srv.port}`,
          'X-Library-Write': '1',
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
        },
        body
      });
      assert.strictEqual(r.status, expStatus, `[${label}] ${r.status} ${r.body}`);
      assert.strictEqual(JSON.parse(r.body).error.code, expCode, `[${label}] ${r.body}`);
    }
    assert.strictEqual(sha256File(emptyFile), hashBeforeRejects, 'Rejected requests must keep file untouched');

    const r5 = JSON.parse((await postForm(srv.port, '/api/readers', {
      name: '连续编号五',
      phone: '13600000005',
      email: ''
    })).body);
    assert.strictEqual(r5.readerId, 5);

    // -------------------- 3. 同名隔离修改 / 未变化不写文件 / 整体回滚 / 清空限制 --------------------
    // 只改同名读者 #3 的联系资料，绝不影响 #4
    const upd3 = await postForm(srv.port, '/api/readers/3/contact', {
      phone: '13800138009',
      email: 'three@example.com'
    });
    assert.strictEqual(upd3.status, 200, upd3.body);
    const upd3Json = JSON.parse(upd3.body);
    assert.strictEqual(upd3Json.changed, true);
    const detail4 = JSON.parse((await rawRequest(srv.port, { path: '/api/readers/4' })).body);
    assert.strictEqual(detail4.reader.contact.phone, '13700000003');
    assert.strictEqual(detail4.reader.contact.email, '');

    // 无变化再提交一次：changed:false 且不写文件（SHA-256 与 mtimeMs 均不变）
    const hashBeforeNoop = sha256File(emptyFile);
    const mtimeBeforeNoop = fs.statSync(emptyFile).mtimeMs;
    await new Promise((r) => setTimeout(r, 30));
    const noopResp = await postForm(srv.port, '/api/readers/3/contact', {
      phone: '13800138009',
      email: 'three@example.com'
    });
    assert.strictEqual(noopResp.status, 200, noopResp.body);
    assert.strictEqual(JSON.parse(noopResp.body).changed, false);
    assert.strictEqual(sha256File(emptyFile), hashBeforeNoop);
    assert.strictEqual(fs.statSync(emptyFile).mtimeMs, mtimeBeforeNoop);

    // 已有手机号不允许清空；合法新手机 + 非法邮箱整体回滚不生效
    const clrPhone = await postForm(srv.port, '/api/readers/3/contact', {
      phone: '',
      email: 'three@example.com'
    });
    assert.strictEqual(clrPhone.status, 400);
    assert.strictEqual(JSON.parse(clrPhone.body).error.code, 'CannotClearPhone');

    const badCombo = await postForm(srv.port, '/api/readers/3/contact', {
      phone: '13999999999',
      email: 'invalid-email'
    });
    assert.strictEqual(badCombo.status, 400);
    assert.strictEqual(JSON.parse(badCombo.body).error.code, 'InvalidEmail');
    assert.strictEqual(sha256File(emptyFile), hashBeforeNoop, 'Partial failure must rollback completely');

    // 允许清空邮箱
    const clrEmail = await postForm(srv.port, '/api/readers/3/contact', {
      phone: '13800138009',
      email: '  '
    });
    assert.strictEqual(clrEmail.status, 200);
    assert.strictEqual(JSON.parse(clrEmail.body).changed, true);
    assert.strictEqual(JSON.parse(clrEmail.body).reader.contact.hasEmail, false);

    // -------------------- 4. 真实文件锁阻塞替换 -> SaveFailed 500 -> 解锁重试成功 --------------------
    const hashBeforeLock = sha256File(emptyFile);
    const locker = await acquireWindowsReadLock(emptyFile);
    try {
      const lockedCreate = await postForm(srv.port, '/api/readers', {
        name: '锁失败测试',
        phone: '13500001111',
        email: ''
      });
      assert.strictEqual(lockedCreate.status, 500, lockedCreate.body);
      assert.strictEqual(JSON.parse(lockedCreate.body).error.code, 'SaveFailed');
      assert.strictEqual(sha256File(emptyFile), hashBeforeLock);
    } finally {
      await stopChild(locker);
    }
    const unlockedRetry = await postForm(srv.port, '/api/readers', {
      name: '解锁后重试成功',
      phone: '13500001111',
      email: ''
    });
    assert.strictEqual(unlockedRetry.status, 201, unlockedRetry.body);
    assert.strictEqual(JSON.parse(unlockedRetry.body).readerId, 6);

    // -------------------- 5. 同进程并发：跨模块新增/修改不丢写 --------------------
    // 先添加一本书 #1 供并发加馆藏用
    const seedBook = await postForm(srv.port, '/api/books', {
      title: 'SeedBook',
      author: 'Author',
      isbn: '978-seed-001'
    });
    assert.strictEqual(seedBook.status, 201);

    const [crReader, crBook, crCopy] = await Promise.all([
      postForm(srv.port, '/api/readers', { name: '并发新读者', phone: '13511112222', email: '' }),
      postForm(srv.port, '/api/books', { title: '并发新书', author: 'A', isbn: '978-conc-book-1' }),
      postForm(srv.port, '/api/books/1/copies', { receivedOn: '2026-11-26', location: '并发A架' })
    ]);
    assert.strictEqual(crReader.status, 201, crReader.body);
    assert.strictEqual(crBook.status, 201, crBook.body);
    assert.strictEqual(crCopy.status, 201, crCopy.body);

    const [updContactConc, crCopyConc2] = await Promise.all([
      postForm(srv.port, '/api/readers/6/contact', { phone: '13500009999', email: 'six@example.com' }),
      postForm(srv.port, '/api/books/1/copies', { receivedOn: '2026-11-26', location: '并发B架' })
    ]);
    assert.strictEqual(updContactConc.status, 200, updContactConc.body);
    assert.strictEqual(crCopyConc2.status, 201, crCopyConc2.body);

    const concReaders = JSON.parse((await rawRequest(srv.port, { path: '/api/readers' })).body);
    const concBooks = JSON.parse((await rawRequest(srv.port, { path: '/api/books?scopeCategoryId=0' })).body);
    const concBook1 = JSON.parse((await rawRequest(srv.port, { path: '/api/books/1' })).body);
    assert.strictEqual(concReaders.totalReaders, 7);
    assert.strictEqual(concBooks.items.length, 2);
    assert.strictEqual(concBook1.copies.length, 2);
    assert.strictEqual(
      concReaders.items.find((r) => r.id === 6).contact.email,
      'six@example.com'
    );
    await stopChild(srv.child);

    // -------------------- 6. 合法 v6 旧库含逾期在借/欠费/旧缺手机/legacyContact 兼容及持久化保护 --------------------
    const legacyFile = path.join(tempRoot, 'legacy_v6.txt');
    fs.writeFileSync(legacyFile, buildRichV6Fixture(), 'utf8');
    const v6Hash = sha256File(legacyFile);
    srv = await startServer(legacyFile);

    // 只读不改 v6
    const missList = JSON.parse((await rawRequest(srv.port, { path: '/api/readers?filter=missingPhone' })).body);
    assert.strictEqual(missList.totalReaders, 2);
    assert.strictEqual(missList.matchedCount, 1);
    assert.strictEqual(missList.items[0].id, 101);
    assert.strictEqual(missList.items[0].contact.hasLegacy, true);
    assert.strictEqual(missList.items[0].contact.legacyContact, '微信号: old_wangwu');
    assert.strictEqual(missList.items[0].eligibility.status, 'HasOverdueAndUnpaidFine');
    assert.strictEqual(missList.items[0].eligibility.canBorrow, false);
    assert.strictEqual(sha256File(legacyFile), v6Hash, 'GET /api/readers must not touch v6 file');

    // 详情携带实时未归还逾期记录
    const d101 = JSON.parse((await rawRequest(srv.port, { path: '/api/readers/101' })).body);
    assert.strictEqual(d101.activeLoans.length, 1);
    assert.strictEqual(d101.activeLoans[0].loanId, 201);
    assert.strictEqual(d101.activeLoans[0].displayState, 'Overdue');
    const unpaidBefore = d101.reader.eligibility.unpaidFineCents;
    assert(unpaidBefore > 0);

    // 补录 #101 手机号后：legacyContact 保留，且逾期/欠费限制与欠费金额绝不自动解除或丢失
    const patch101 = JSON.parse((await postForm(srv.port, '/api/readers/101/contact', {
      phone: '13812345678',
      email: 'wangwu@example.com'
    })).body);
    assert.strictEqual(patch101.changed, true);
    assert.strictEqual(patch101.reader.contact.legacyContact, '微信号: old_wangwu');
    assert.strictEqual(patch101.reader.eligibility.status, 'HasOverdueAndUnpaidFine');
    assert.strictEqual(patch101.reader.eligibility.canBorrow, false);
    assert.strictEqual(patch101.reader.eligibility.unpaidFineCents, unpaidBefore);

    // 确认 v6 写后迁移到 v8 且重开服务一切历史完好
    assert(fs.readFileSync(legacyFile, 'utf8').startsWith('library-data 9'));
    await stopChild(srv.child);
    srv = await startServer(legacyFile);
    const d101Reloaded = JSON.parse((await rawRequest(srv.port, { path: '/api/readers/101' })).body);
    assert.strictEqual(d101Reloaded.reader.contact.phone, '13812345678');
    assert.strictEqual(d101Reloaded.reader.contact.legacyContact, '微信号: old_wangwu');
    assert.strictEqual(d101Reloaded.activeLoans.length, 1);
    await stopChild(srv.child);

    // -------------------- 7. 缺失路径 / 损坏文件保护 & 读者编号上限 ReaderIdExhausted --------------------
    const missingFile = path.join(tempRoot, 'missing_reader_lib.txt');
    srv = await startServer(missingFile);
    assert.strictEqual((await rawRequest(srv.port, { path: '/api/readers' })).status, 503);
    assert.strictEqual((await postForm(srv.port, '/api/readers', { name: 'NoAutoCreate', phone: '13800000001', email: '' })).status, 503);
    assert.strictEqual(fs.existsSync(missingFile), false, 'Reader write must NEVER auto-create missing file');
    await stopChild(srv.child);

    const badFile = path.join(tempRoot, 'corrupt_readers.txt');
    fs.writeFileSync(badFile, 'corrupt-content\nbad\n', 'utf8');
    const badHash = sha256File(badFile);
    srv = await startServer(badFile);
    assert.strictEqual((await postForm(srv.port, '/api/readers', { name: 'Bad', phone: '13800000001', email: '' })).status, 503);
    assert.strictEqual(sha256File(badFile), badHash, 'Reader write must NEVER overwrite corrupt file');
    await stopChild(srv.child);

    const maxReaderFile = path.join(tempRoot, 'max_reader.txt');
    fs.writeFileSync(maxReaderFile, [
      'library-data 8',
      'categories 1',
      '1 "未分类"',
      'books 0',
      'copies 0',
      'readers 1',
      '2147483647 "MaxReader" "13800000001" "" ""',
      'loans 0',
      'payments 0',
      'end',
      ''
    ].join('\n'), 'utf8');
    srv = await startServer(maxReaderFile);
    const exResp = await postForm(srv.port, '/api/readers', {
      name: 'OverMax',
      phone: '13800000002',
      email: ''
    });
    assert.strictEqual(exResp.status, 409, exResp.body);
    assert.strictEqual(JSON.parse(exResp.body).error.code, 'ReaderIdExhausted');
    await stopChild(srv.child);

    if (formalBefore !== null) {
      assert.strictEqual(sha256File(FORMAL_DATA), formalBefore, 'Formal build/data/library.txt must remain untouched');
    }

    console.log('ALL PHASE 12E HTTP READER CRUD, CONCURRENCY, LOCK & LEGACY COMPAT TESTS PASSED');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
