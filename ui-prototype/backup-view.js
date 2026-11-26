(function (global) {
  'use strict';

  function abortSafe(ctrl) {
    if (ctrl && typeof ctrl.abort === 'function') {
      try {
        ctrl.abort();
      } catch (_err) {
        // 忽略取消异常
      }
    }
  }

  function createAbort() {
    return typeof global.AbortController === 'function' ? new global.AbortController() : null;
  }

  function shortHash(sha) {
    if (!sha) return '—';
    return sha.length > 16 ? (sha.slice(0, 12) + '…' + sha.slice(-6)) : sha;
  }

  function createBackupView(host) {
    var dom = host.dom;
    var httpApi = host.httpApi;
    var esc = host.esc;
    var badgeHtml = host.badgeHtml;
    var announce = host.announce;

    var lastFocused = null;
    var backupState = {
      dirty: true,
      reqSeq: 0,
      abortCtrl: null,
      loading: false,
      error: null,
      data: null,
      creatingBackup: false,
      bannerNotice: null,
      modal: {
        open: false,
        step: 'previewLoading', // 'previewLoading' | 'previewReady' | 'submitting' | 'ambiguous' | 'success'
        backupId: '',
        previewData: null,
        topError: '',
        result: null,
        refreshWarning: ''
      }
    };

    function getWriteTimeoutOpt() {
      if (typeof global.__LIBRARY_WRITE_TIMEOUT_MS__ === 'number' && global.__LIBRARY_WRITE_TIMEOUT_MS__ > 0) {
        return { timeoutMs: global.__LIBRARY_WRITE_TIMEOUT_MS__ };
      }
      return {};
    }

    function cancelPendingRequests() {
      backupState.reqSeq += 1;
      abortSafe(backupState.abortCtrl);
      backupState.abortCtrl = null;
      backupState.loading = false;
    }

    function markDirty() {
      backupState.dirty = true;
    }

    function resetForRestore() {
      cancelPendingRequests();
      backupState.error = null;
      backupState.dirty = true;
      if (host.isPageActive()) {
        loadBackups();
      }
    }

    function loadBackups(opts) {
      var o = opts || {};
      if (!httpApi || host.getInitError()) {
        return Promise.resolve({ ok: false });
      }
      cancelPendingRequests();
      var seq = ++backupState.reqSeq;
      var ctrl = createAbort();
      backupState.abortCtrl = ctrl;
      backupState.loading = true;
      backupState.error = null;
      if (o.clearOld) backupState.data = null;
      updateBodySlot();

      return httpApi.listBackups({ signal: ctrl ? ctrl.signal : undefined }).then(
        function (data) {
          if (seq !== backupState.reqSeq) {
            return { ok: false, superseded: true };
          }
          backupState.abortCtrl = null;
          backupState.loading = false;
          backupState.dirty = false;
          backupState.error = null;
          backupState.data = data;
          if (data && data.asOf && typeof host.updateLocalDate === 'function') {
            host.updateLocalDate(data.asOf);
          }
          if (host.isPageActive()) updateBodySlot();
          return { ok: true, data: data };
        },
        function (err) {
          if (err && err.aborted) return { ok: false, aborted: true };
          if (seq !== backupState.reqSeq) {
            return { ok: false, superseded: true };
          }
          backupState.abortCtrl = null;
          backupState.loading = false;
          backupState.error = err || { code: 'BackupListError', message: '读取备份列表失败。' };
          if (host.isPageActive()) updateBodySlot();
          return { ok: false, error: backupState.error };
        }
      );
    }

    function syncIfDirty() {
      if (!backupState.dirty) return null;
      backupState.dirty = false;
      return loadBackups();
    }

    function openRestorePreviewModal(backupId) {
      if (!backupId || !httpApi) return;
      host.ensureWriteModalExclusive('backup');
      lastFocused = document.activeElement;
      backupState.modal = {
        open: true,
        step: 'previewLoading',
        backupId: backupId,
        previewData: null,
        topError: '',
        result: null,
        refreshWarning: ''
      };
      if (dom.appShell) {
        dom.appShell.setAttribute('aria-hidden', 'true');
        if ('inert' in dom.appShell) dom.appShell.inert = true;
      }
      if (dom.writeModalBackdrop) dom.writeModalBackdrop.hidden = false;
      renderModal();

      httpApi.previewRestore(backupId).then(
        function (pv) {
          if (!backupState.modal.open || backupState.modal.backupId !== backupId) return;
          backupState.modal.previewData = pv;
          backupState.modal.step = 'previewReady';
          renderModal();
        },
        function (err) {
          if (!backupState.modal.open || backupState.modal.backupId !== backupId) return;
          backupState.modal.topError = (err && err.message) || '生成恢复预览失败。';
          backupState.modal.step = 'ambiguous';
          renderModal();
        }
      );
    }

    function closeModal(force) {
      var m = backupState.modal;
      if (!m.open) return;
      if (m.step === 'submitting' && !force) return;
      m.open = false;
      if (dom.writeModalBackdrop) dom.writeModalBackdrop.hidden = true;
      if (dom.appShell) {
        dom.appShell.removeAttribute('aria-hidden');
        if ('inert' in dom.appShell) dom.appShell.inert = false;
      }
      if (lastFocused && typeof lastFocused.focus === 'function') {
        try {
          lastFocused.focus();
        } catch (_err) {
          // 忽略聚焦异常
        }
      }
      lastFocused = null;
    }

    function renderModal() {
      var m = backupState.modal;
      if (!m.open) return;
      dom.writeModalKicker.textContent = '受控数据恢复 · ' + m.backupId;

      if (m.step === 'previewLoading') {
        dom.writeModalTitle.textContent = '正在核对备份与实时文件指纹...';
        dom.writeModalBody.innerHTML = '<div class="callout">正在向本机后端获取实时 library.txt 与备份文件的 SHA-256 校验对比...</div>';
        dom.writeModalFooter.innerHTML = '<button type="button" class="btn btn-secondary" id="bak-close-modal-btn">取消</button>';
        return;
      }

      if (m.step === 'previewReady' || m.step === 'submitting') {
        var pv = m.previewData;
        var busy = m.step === 'submitting';
        var b = pv.backup || {};
        var cf = pv.currentFile || {};
        var cfDesc = cf.state === 'Valid'
          ? ('正常可读 · v' + (cf.formatVersion || '?') + ' · 书 ' + (cf.summary ? cf.summary.books : '?') + ' / 读者 ' + (cf.summary ? cf.summary.readers : '?') + ' / 借阅 ' + (cf.summary ? cf.summary.loans : '?'))
          : (cf.state === 'Missing' ? '实时文件当前缺失' : ('实时文件损坏（' + (cf.errorMessage || 'ParseError') + '）'));

        dom.writeModalTitle.textContent = busy ? '正在执行保护与覆盖恢复...' : '确认从备份覆盖恢复';
        dom.writeModalBody.innerHTML =
          (m.topError ? '<div class="callout callout-danger" style="margin-bottom:12px;">' + esc(m.topError) + '</div>' : '') +
          '<div class="callout callout-danger" style="margin-bottom:12px;">' +
            '<strong>不可轻视覆盖风险：</strong>' + esc(pv.warningMessage || '此操作将覆盖当前实时库文件；若实时文件存在，恢复前会先保留一份自动保护副本。') +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>目标备份文件</dt><dd class="mono">' + esc(b.fileName || m.backupId) + '</dd>' +
            '<dt>备份摘要</dt><dd>v' + esc(b.formatVersion || '?') + ' · 书 ' + esc(b.summary ? b.summary.books : 0) + ' / 副本 ' + esc(b.summary ? b.summary.copies : 0) + ' / 读者 ' + esc(b.summary ? b.summary.readers : 0) + ' / 借阅 ' + esc(b.summary ? b.summary.loans : 0) + '</dd>' +
            '<dt>备份 SHA-256</dt><dd class="mono wrap-anywhere" style="font-size:11.5px;">' + esc(b.sha256 || '') + '</dd>' +
            '<dt>当前实时文件状态</dt><dd>' + esc(cfDesc) + '</dd>' +
            '<dt>实时 SHA-256</dt><dd class="mono wrap-anywhere" style="font-size:11.5px;">' + esc(cf.sha256 || '（无内容）') + '</dd>' +
            '<dt>预期新生成代数</dt><dd class="mono">恢复成功后将轮换 Generation，旧打开页写入将被 409 拦截</dd>' +
          '</dl>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-secondary" id="bak-close-modal-btn"' + (busy ? ' disabled' : '') + '>取消</button>' +
          '<button type="button" class="btn btn-danger" id="bak-confirm-restore-btn"' + (busy ? ' disabled' : '') + '>' +
            (busy ? '正在恢复...' : '确认覆盖恢复') +
          '</button>';
        return;
      }

      if (m.step === 'ambiguous') {
        dom.writeModalTitle.textContent = '备份恢复未完成或待核对';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-danger" style="margin-bottom:12px;">' + esc(m.topError || '恢复未成功或结果不明确，请刷新页面核对最新状态。') + '</div>';
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-primary" id="bak-close-refresh-btn">关闭并刷新状态</button>';
        return;
      }

      if (m.step === 'success' && m.result) {
        var r = m.result;
        dom.writeModalTitle.textContent = '备份恢复成功';
        dom.writeModalBody.innerHTML =
          '<div class="callout callout-ok" style="margin-bottom:12px;">' +
            '<strong>已恢复本机实时数据并切换新代数（Generation: <span class="mono">' + esc(r.generation || '') + '</span>）</strong>' +
          '</div>' +
          '<dl class="slip-list">' +
            '<dt>恢复来源</dt><dd class="mono">' + esc(r.restoredFromBackupId || m.backupId) + '</dd>' +
            '<dt>恢复后写入格式</dt><dd class="mono">library-data ' + esc(r.formatVersion || 9) + '</dd>' +
            '<dt>恢复前保护副本</dt><dd class="mono">' + esc(r.preRestoreBackupId || '无（恢复前实时文件缺失）') + '</dd>' +
            '<dt>最新文件 SHA-256</dt><dd class="mono wrap-anywhere" style="font-size:11.5px;">' + esc(r.fileSha256 || '') + '</dd>' +
          '</dl>' +
          (m.refreshWarning ? '<div class="callout callout-warn" style="margin-top:12px;">' + esc(m.refreshWarning) + '</div>' : '');
        dom.writeModalFooter.innerHTML =
          '<button type="button" class="btn btn-primary" id="bak-close-modal-btn">完成并浏览恢复后数据</button>';
      }
    }

    function submitRestore() {
      var m = backupState.modal;
      if (!m.open || m.step !== 'previewReady' || !m.previewData) return;
      var pv = m.previewData;
      var b = pv.backup || {};
      var cf = pv.currentFile || {};
      m.step = 'submitting';
      m.topError = '';
      renderModal();

      httpApi.restoreBackup(m.backupId, {
        expectedAsOf: pv.asOf || '',
        expectedBackupSha256: b.sha256 || '',
        expectedCurrentState: cf.state || 'Missing',
        expectedCurrentSha256: cf.sha256 || ''
      }, getWriteTimeoutOpt()).then(
        function (res) {
          m.result = res;
          m.step = 'success';
          var refreshPromise = host.onGlobalRestoreComplete
            ? Promise.resolve(host.onGlobalRestoreComplete(res))
            : loadBackups();
          refreshPromise.then(
            function (ref) {
              if (ref && ref.warning) m.refreshWarning = ref.warning;
              if (backupState.modal.open) renderModal();
            },
            function (err) {
              m.refreshWarning = '数据已恢复，但页面同步刷新遇到异常：' + ((err && err.message) || '请手动刷新页面。');
              if (backupState.modal.open) renderModal();
            }
          );
          announce('备份恢复成功，已切换到新代数 ' + (res.generation || ''));
        },
        function (err) {
          if (err && err.isAmbiguousOutcome) {
            m.topError = err.message;
            m.step = 'ambiguous';
          } else if (err && (err.code === 'StaleConfirmation' || err.code === 'StaleGeneration')) {
            m.topError = (err && err.message) || '恢复前检测到文件已变化，请关闭后重新生成预览。';
            m.step = 'ambiguous';
          } else {
            m.topError = (err && err.message) || '执行恢复失败，原实时文件未覆盖。';
            m.step = 'previewReady';
          }
          renderModal();
        }
      );
    }

    function buildBodyHtml() {
      if (backupState.loading && !backupState.data) {
        return '<div class="callout" style="margin-top:14px;">正在读取本机实时数据指纹与 backups 备份清单…</div>';
      }
      if (backupState.error) {
        return (
          '<div class="callout callout-danger" style="margin-top:14px;">' +
            '<strong>' + esc(backupState.error.code || 'BackupError') + '</strong><br>' +
            esc(backupState.error.message || '读取备份目录失败。') +
            '<div style="margin-top:8px;"><button type="button" class="btn btn-secondary btn-sm" id="retry-real-backups-btn">重试读取</button></div>' +
          '</div>'
        );
      }
      if (!backupState.data) return '';

      var d = backupState.data;
      var cf = d.currentFile || {};
      var items = d.items || [];
      var liveTone = cf.state === 'Valid' ? 'ok' : (cf.state === 'Missing' ? 'warn' : 'danger');
      var liveLabel = cf.state === 'Valid'
        ? ('有效（v' + cf.formatVersion + '）')
        : (cf.state === 'Missing' ? '文件缺失' : '损坏待恢复');

      var noticeHtml = backupState.bannerNotice
        ? '<div class="callout ' + (backupState.bannerNotice.tone === 'danger' ? 'callout-danger' : 'callout-ok') + '" style="margin-top:14px;">' + esc(backupState.bannerNotice.text) + '</div>'
        : '';

      var liveSummaryHtml =
        '<div class="panel-card" style="margin-top:14px;">' +
          '<div class="section-header">' +
            '<h4 class="section-title" style="margin:0;">当前实时数据文件状态</h4>' +
            badgeHtml(liveTone, liveLabel) +
          '</div>' +
          '<div class="kv-grid">' +
            '<span class="kv-label">数据路径</span><span class="kv-value mono wrap-anywhere">' + esc(d.dataPath || '') + '</span>' +
            '<span class="kv-label">备份目录</span><span class="kv-value mono wrap-anywhere">' + esc(d.backupDir || '') + '</span>' +
            '<span class="kv-label">当前写防护代数</span><span class="kv-value mono">' + esc(d.generation || '') + '</span>' +
            '<span class="kv-label">实时 SHA-256</span><span class="kv-value mono wrap-anywhere">' + esc(cf.sha256 || '（无）') + '</span>' +
            '<span class="kv-label">当前实体规模</span><span class="kv-value mono">' +
              (cf.summary ? ('书 ' + cf.summary.books + ' / 馆藏 ' + cf.summary.copies + ' / 读者 ' + cf.summary.readers + ' / 借阅 ' + cf.summary.loans + ' / 缴费 ' + cf.summary.payments) : (cf.errorMessage || '无可用摘要')) +
            '</span>' +
          '</div>' +
        '</div>';

      var rowsHtml = items.length === 0
        ? '<tr><td colspan="6" style="text-align:center;color:var(--ink-muted);padding:20px;">尚无备份文件，可点击右上角“立即创建手动备份”。</td></tr>'
        : items.map(function (it) {
            var kindBadge = it.kind === 'pre-restore' ? badgeHtml('warn', '恢复前保护') : badgeHtml('ok', '手动备份');
            var stateBadge = it.restorable
              ? badgeHtml('ok', '有效 · v' + (it.formatVersion || '?'))
              : badgeHtml('danger', '损坏不可恢复');
            var sumText = it.summary
              ? ('书 ' + it.summary.books + ' / 副 ' + it.summary.copies + ' / 读 ' + it.summary.readers + ' / 借 ' + it.summary.loans)
              : (it.errorMessage || '校验或解析失败');
            return (
              '<tr>' +
                '<td><div class="mono"><strong>' + esc(it.id) + '</strong></div><div class="cell-sub mono" title="' + esc(it.sha256 || '') + '">SHA256: ' + esc(shortHash(it.sha256)) + '</div></td>' +
                '<td>' + kindBadge + '</td>' +
                '<td class="mono">' + esc(it.createdAt || '') + '<div class="cell-sub">' + esc(it.sizeBytes || 0) + ' B</div></td>' +
                '<td>' + stateBadge + '</td>' +
                '<td class="mono">' + esc(sumText) + '</td>' +
                '<td><button type="button" class="btn ' + (it.restorable ? 'btn-primary' : 'btn-secondary') + ' btn-sm" data-real-preview-backup="' + esc(it.id) + '"' + (it.restorable ? '' : ' disabled') + '>预览恢复</button></td>' +
              '</tr>'
            );
          }).join('');

      return (
        noticeHtml +
        liveSummaryHtml +
        '<div class="panel-card" style="margin-top:14px;">' +
          '<div class="section-header">' +
            '<h4 class="section-title" style="margin:0;">本地备份清单（共 ' + esc(items.length) + ' 份）</h4>' +
            '<button type="button" class="btn btn-secondary btn-sm" id="refresh-real-backups-btn">刷新清单</button>' +
          '</div>' +
          '<div class="table-wrap">' +
            '<table class="data-table">' +
              '<thead><tr><th>备份 ID / SHA-256</th><th>类型</th><th>创建时间 / 大小</th><th>校验状态</th><th>内容摘要</th><th>操作</th></tr></thead>' +
              '<tbody>' + rowsHtml + '</tbody>' +
            '</table>' +
          '</div>' +
        '</div>'
      );
    }

    function updateBodySlot() {
      if (!host.isPageActive()) return;
      var slot = document.getElementById('real-backup-body-slot');
      if (slot) slot.innerHTML = buildBodyHtml();
      var createBtn = document.getElementById('real-create-backup-btn');
      if (createBtn) {
        createBtn.disabled = Boolean(backupState.creatingBackup);
        createBtn.textContent = backupState.creatingBackup ? '正在创建备份...' : '+ 立即创建手动备份';
      }
    }

    function renderPage() {
      if (host.getInitError()) {
        var err = host.getInitError();
        dom.contentPane.innerHTML =
          '<div class="panel-card"><div class="callout callout-danger"><strong>' + esc(err.code || 'InitError') + '</strong><br>' + esc(err.message || '') + '</div></div>';
        return;
      }

      dom.contentPane.innerHTML =
        '<div class="panel-card">' +
          '<div class="section-header">' +
            '<div>' +
              '<h3 class="section-title">本机数据手动备份与受控恢复</h3>' +
              '<div class="cell-sub">按字节原样备份并校验 SHA-256；创建备份不改写实时库，恢复前先自动保留保护副本</div>' +
            '</div>' +
            '<button type="button" class="btn btn-primary" id="real-create-backup-btn"' + (backupState.creatingBackup ? ' disabled' : '') + '>' +
              (backupState.creatingBackup ? '正在创建备份...' : '+ 立即创建手动备份') +
            '</button>' +
          '</div>' +
        '</div>' +
        '<div id="real-backup-body-slot">' + buildBodyHtml() + '</div>';
    }

    function handleClick(target) {
      if (backupState.modal.open) {
        if (target.id === 'bak-close-modal-btn') {
          closeModal(false);
          return true;
        }
        if (target.id === 'bak-close-refresh-btn') {
          closeModal(false);
          loadBackups();
          return true;
        }
        if (target.id === 'bak-confirm-restore-btn') {
          submitRestore();
          return true;
        }
        return false;
      }

      if (!host.isPageActive()) return false;

      if (target.id === 'real-create-backup-btn') {
        if (backupState.creatingBackup || !httpApi) return true;
        backupState.creatingBackup = true;
        backupState.bannerNotice = null;
        updateBodySlot();
        httpApi.createBackup(getWriteTimeoutOpt()).then(
          function (res) {
            backupState.creatingBackup = false;
            var bid = res && res.backup ? res.backup.id : '';
            var sha = res && res.backup ? res.backup.sha256 : '';
            backupState.bannerNotice = {
              tone: 'ok',
              text: '已创建手动备份 ' + bid + '（SHA-256: ' + shortHash(sha) + '），原实时库未被改动或升级。'
            };
            loadBackups();
            announce('已创建手动备份 ' + bid);
          },
          function (err) {
            backupState.creatingBackup = false;
            backupState.bannerNotice = {
              tone: 'danger',
              text: '创建手动备份失败：' + ((err && err.message) || '请检查磁盘权限后重试。')
            };
            updateBodySlot();
          }
        );
        return true;
      }

      if (target.id === 'refresh-real-backups-btn' || target.id === 'retry-real-backups-btn') {
        loadBackups();
        return true;
      }

      var pvBtn = target.closest('[data-real-preview-backup]');
      if (pvBtn) {
        var bid = pvBtn.getAttribute('data-real-preview-backup');
        if (bid) openRestorePreviewModal(bid);
        return true;
      }

      return false;
    }

    return {
      renderPage: renderPage,
      loadBackups: loadBackups,
      cancelPendingRequests: cancelPendingRequests,
      markDirty: markDirty,
      syncIfDirty: syncIfDirty,
      resetForRestore: resetForRestore,
      isModalOpen: function () { return Boolean(backupState.modal.open); },
      closeModal: closeModal,
      handleClick: handleClick,
      hasData: function () { return Boolean(backupState.data); },
      getStateSnapshot: function () {
        return {
          loading: backupState.loading,
          creatingBackup: backupState.creatingBackup,
          modalOpen: backupState.modal.open,
          modalStep: backupState.modal.step
        };
      }
    };
  }

  global.LibraryBackupView = {
    create: createBackupView
  };
})(window);
