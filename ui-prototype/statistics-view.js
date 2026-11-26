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

  function createStatisticsView(host) {
    var dom = host.dom;
    var httpApi = host.httpApi;
    var esc = host.esc;
    var badgeHtml = host.badgeHtml;
    var announce = host.announce;

    var statState = {
      section: 'overview', // 'overview' | 'ranking'
      overviewView: 'loans', // 'loans' | 'contacts'
      overdueOnly: false,
      rankingScope: 'allTime', // 'allTime' | 'last30Days'
      rankingTopOnly: true,
      dirty: true,
      reqSeq: 0,
      abortCtrl: null,
      loading: false,
      error: null,
      data: null,
      localDate: ''
    };

    function cancelPendingRequests() {
      statState.reqSeq += 1;
      abortSafe(statState.abortCtrl);
      statState.abortCtrl = null;
      statState.loading = false;
    }

    function markDirty() {
      statState.dirty = true;
    }

    function forceRenderIfActive() {
      if (host.isPageActive()) {
        host.onStateChange();
      }
    }

    function updateMetaBadge() {
      if (!host.isPageActive()) return;
      var badge = document.getElementById('real-stats-date-badge');
      if (badge) {
        badge.textContent = statState.localDate
          ? ('核算日期：' + statState.localDate)
          : '核算日期：读取中…';
      }
    }

    function updateBodySlot() {
      updateMetaBadge();
      if (!host.isPageActive()) return;
      var slot = document.getElementById('real-stats-body-slot');
      if (slot) {
        slot.innerHTML = buildBodyHtml();
      }
    }

    function loadStatistics(opts) {
      if (!httpApi || host.getInitError()) {
        return Promise.resolve();
      }
      var o = opts || {};
      var reqScope = statState.rankingScope;
      var reqOverdueOnly = Boolean(statState.overdueOnly);

      cancelPendingRequests();
      var seq = ++statState.reqSeq;
      var ctrl = createAbort();
      statState.abortCtrl = ctrl;
      statState.loading = true;
      statState.error = null;
      if (o.clearOldData) {
        statState.data = null;
      }
      updateBodySlot();

      return httpApi.getStatistics({
        scope: reqScope,
        overdueOnly: reqOverdueOnly
      }, {
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (data) {
        if (seq !== statState.reqSeq) {
          return { ok: false, superseded: true };
        }
        if (statState.rankingScope !== reqScope || Boolean(statState.overdueOnly) !== reqOverdueOnly) {
          return { ok: false, superseded: true };
        }
        statState.abortCtrl = null;
        statState.loading = false;
        statState.error = null;
        statState.dirty = false;
        statState.data = data;
        if (data.asOf) {
          statState.localDate = data.asOf;
          if (typeof host.updateLocalDate === 'function') {
            host.updateLocalDate(data.asOf);
          }
        }
        if (host.isPageActive()) {
          forceRenderIfActive();
        }
        return { ok: true, data: data };
      }).catch(function (err) {
        if (err && (err.aborted || err.code === 'RequestAborted')) {
          return { ok: false, aborted: true };
        }
        if (seq !== statState.reqSeq) {
          return { ok: false, superseded: true };
        }
        if (statState.rankingScope !== reqScope || Boolean(statState.overdueOnly) !== reqOverdueOnly) {
          return { ok: false, superseded: true };
        }
        statState.abortCtrl = null;
        statState.loading = false;
        // 断连或损坏绝不保留未说明的旧统计数值冒充最新实盘快照
        statState.data = null;
        statState.error = err || { code: 'StatisticsLoadFailed', message: '读取统计数据失败。' };
        if (host.isPageActive()) {
          forceRenderIfActive();
        }
        return { ok: false, error: statState.error };
      });
    }

    function syncIfDirty() {
      if (host.getInitError()) return;
      if (!statState.dirty && statState.data) {
        return;
      }
      loadStatistics();
    }

    function renderLoanDeltaBadge(it) {
      if (it.overdue) {
        return badgeHtml('danger', '已逾期 ' + it.daysDelta + ' 天');
      }
      if (it.daysDelta === 0) {
        return badgeHtml('warn', '今日应还（0 天）');
      }
      return badgeHtml('ok', '剩余 ' + it.daysDelta + ' 天');
    }

    function buildOverviewHtml() {
      var data = statState.data;
      var ov = data.activeOverview;
      if (!ov.evaluationValid) {
        return (
          '<div class="callout callout-danger">' +
            '<strong>当前在借与逾期总览暂无法核算（' + esc(ov.status) + '）</strong><br>' +
            esc(ov.errorMessage || '服务器日期异常，绝不将异常结果伪装为零在借或零逾期。') +
          '</div>'
        );
      }

      var s = ov.summary;
      var kpiHtml =
        '<div class="kpi-grid">' +
          '<div class="kpi-box"><div class="kpi-label">全库在借总册数</div><div class="kpi-value">' + esc(s.activeLoanCount) + ' 册</div></div>' +
          '<div class="kpi-box"><div class="kpi-label">涉及在借读者</div><div class="kpi-value">' + esc(s.activeReaderCount) + ' 位</div></div>' +
          '<div class="kpi-box"><div class="kpi-label">当前逾期册数</div><div class="kpi-value ' + (s.overdueLoanCount > 0 ? 'is-danger' : '') + '">' + esc(s.overdueLoanCount) + ' 册</div></div>' +
          '<div class="kpi-box"><div class="kpi-label">逾期涉及读者</div><div class="kpi-value ' + (s.overdueReaderCount > 0 ? 'is-danger' : '') + '">' + esc(s.overdueReaderCount) + ' 位</div></div>' +
        '</div>';

      var subSwitchHtml =
        '<div class="toolbar-row" style="margin-bottom:12px;">' +
          '<div class="chip-group">' +
            '<button type="button" class="chip-btn ' + (statState.overviewView === 'loans' && !statState.overdueOnly ? 'is-active' : '') + '" data-real-stats-overview="allActive">全部未归还（' + esc(s.activeLoanCount) + '）</button>' +
            '<button type="button" class="chip-btn ' + (statState.overviewView === 'loans' && statState.overdueOnly ? 'is-active' : '') + '" data-real-stats-overview="overdue">仅逾期未还（' + esc(s.overdueLoanCount) + '）</button>' +
            '<button type="button" class="chip-btn ' + (statState.overviewView === 'contacts' ? 'is-active' : '') + '" data-real-stats-overview="contacts">逾期联系名单（' + esc(ov.overdueContacts.length) + ' 位）</button>' +
          '</div>' +
          '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-fees-unpaid="true">查看全库欠费名单（前往费用页）</button>' +
        '</div>';

      var scopeHint = '';
      var tableHtml = '';

      if (statState.overviewView === 'loans') {
        var matchedText = ov.overdueOnly
          ? ('当前筛选仅显示「逾期未还」明细（命中 ' + ov.matchedCount + ' 条）；上方四项数字卡片始终保持全库汇总，不受筛选切换影响。已缴清费用但尚未还书的记录仍会保留在逾期未还清单中。注：本页统计仅按借阅记录与服务器日期口径核算（evaluationValid=' + (ov.evaluationValid ? 'true' : 'false') + '），不代表所有读者的缴费日期校验与欠费余额均通过核验，费用与缴费校验请以「费用」页为准。')
          : ('当前显示「全部未归还」明细（共 ' + ov.matchedCount + ' 条），按应还日期升序、同日借阅号升序；应还当天不算逾期，次日计逾期。注：本页统计仅按借阅记录与服务器日期口径核算，不代替「费用」页对缴费时间与欠费资格的校验。');
        scopeHint = '<div class="callout" style="margin-bottom:12px;">' + esc(matchedText) + '</div>';

        if (ov.items.length === 0) {
          tableHtml =
            '<div class="empty-box">' +
              (ov.overdueOnly ? '截至 ' + esc(ov.asOf) + '，全库没有逾期未还借阅记录（注：书已归还但仍欠费的读者请点击右上角「查看全库欠费名单」核对）。' : '截至 ' + esc(ov.asOf) + '，全库没有尚未归还的借阅记录。') +
            '</div>';
        } else {
          tableHtml =
            '<div class="table-wrap"><table class="data-table">' +
              '<thead><tr><th>借阅 #</th><th>借出 → 应还日</th><th>状态与天数</th><th>书名与馆藏</th><th>借阅读者</th><th>快捷办理</th></tr></thead>' +
              '<tbody>' +
                ov.items.map(function (it) {
                  return (
                    '<tr>' +
                      '<td class="mono">#' + esc(it.loanId) + '</td>' +
                      '<td class="mono">' + esc(it.borrowedOn) + ' → ' + esc(it.dueOn) + '</td>' +
                      '<td>' + renderLoanDeltaBadge(it) + '</td>' +
                      '<td>' +
                        '<button type="button" class="cell-title-btn wrap-anywhere" data-real-jump-book-detail="' + esc(it.bookId) + '">《' + esc(it.bookTitle) + '》</button>' +
                        '<div class="cell-sub mono">馆藏 #' + esc(it.copyId) + '</div>' +
                      '</td>' +
                      '<td>' +
                        '<button type="button" class="cell-title-btn nowrap" data-real-jump-reader-detail="' + esc(it.readerId) + '">#' + esc(it.readerId) + ' ' + esc(it.readerName) + '</button>' +
                      '</td>' +
                      '<td>' +
                        '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
                          '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-return-loan="' + esc(it.loanId) + '" data-real-jump-return-copy="' + esc(it.copyId) + '">去还书</button>' +
                          '<button type="button" class="btn btn-ghost btn-sm" data-real-jump-fees-reader="' + esc(it.readerId) + '">查费用</button>' +
                        '</div>' +
                      '</td>' +
                    '</tr>'
                  );
                }).join('') +
              '</tbody>' +
            '</table></div>';
        }
      } else {
        scopeHint =
          '<div class="callout" style="margin-bottom:12px;">' +
            '按读者编号去重（一名逾期未还读者一行），按最早应还日期升序、同日按编号升序。仅作管理员线下或手工联系参考，不自动发送催还消息；<strong>书已全部归还但仍欠费的读者属于费用页欠费名单</strong>，不列入本表。' +
          '</div>';

        if (ov.overdueContacts.length === 0) {
          tableHtml = '<div class="empty-box">截至 ' + esc(ov.asOf) + '，全库没有逾期未还读者。</div>';
        } else {
          tableHtml =
            '<div class="table-wrap"><table class="data-table">' +
              '<thead><tr><th>编号</th><th>姓名</th><th>手机号 ／ 邮箱 ／ 旧联系资料</th><th>逾期未还</th><th>最早应还日</th><th>快捷入口</th></tr></thead>' +
              '<tbody>' +
                ov.overdueContacts.map(function (c) {
                  var ct = c.contact;
                  var phoneHtml = ct.hasPhone
                    ? '<span class="mono">' + esc(ct.phoneText) + '</span>'
                    : badgeHtml('warn', ct.phoneText);
                  var legacyHtml = ct.hasLegacy
                    ? '<div class="cell-sub wrap-anywhere">' + esc(ct.legacyText) + '</div>'
                    : '';
                  return (
                    '<tr>' +
                      '<td class="mono">#' + esc(c.readerId) + '</td>' +
                      '<td><button type="button" class="cell-title-btn nowrap" data-real-jump-reader-detail="' + esc(c.readerId) + '">' + esc(c.readerName) + '</button></td>' +
                      '<td>' +
                        '<div>' + phoneHtml + '</div>' +
                        '<div class="cell-sub wrap-anywhere">邮箱：' + esc(ct.emailText) + '</div>' +
                        legacyHtml +
                      '</td>' +
                      '<td class="mono">' + esc(c.overdueCount) + ' 册</td>' +
                      '<td class="mono">' + esc(c.earliestDueOn) + '</td>' +
                      '<td>' +
                        '<div style="display:flex;gap:6px;flex-wrap:wrap;">' +
                          '<button type="button" class="btn btn-secondary btn-sm" data-real-jump-reader-detail="' + esc(c.readerId) + '">读者详情</button>' +
                          '<button type="button" class="btn btn-ghost btn-sm" data-real-jump-fees-reader="' + esc(c.readerId) + '">查费用</button>' +
                        '</div>' +
                      '</td>' +
                    '</tr>'
                  );
                }).join('') +
              '</tbody>' +
            '</table></div>';
        }
      }

      return kpiHtml + subSwitchHtml + scopeHint + tableHtml;
    }

    function buildRankingHtml() {
      var rk = statState.data.ranking;
      var topControls =
        '<div class="toolbar-row">' +
          '<div class="chip-group">' +
            '<button type="button" class="chip-btn ' + (statState.rankingScope === 'allTime' ? 'is-active' : '') + '" data-real-rank-scope="allTime">累计榜</button>' +
            '<button type="button" class="chip-btn ' + (statState.rankingScope === 'last30Days' ? 'is-active' : '') + '" data-real-rank-scope="last30Days">最近 30 天榜</button>' +
          '</div>' +
          '<div class="chip-group">' +
            '<button type="button" class="chip-btn ' + (statState.rankingTopOnly ? 'is-active' : '') + '" data-real-rank-limit="top10">仅前 10 项</button>' +
            '<button type="button" class="chip-btn ' + (!statState.rankingTopOnly ? 'is-active' : '') + '" data-real-rank-limit="all">全部结果</button>' +
          '</div>' +
        '</div>';

      if (!rk.evaluationValid) {
        return (
          topControls +
          '<div class="callout callout-danger">' +
            '<strong>书籍借阅排行榜暂无法核算（' + esc(rk.status) + '）</strong><br>' +
            esc(rk.errorMessage || '服务器日期无效，绝不展示为 0 本或假空榜。') +
          '</div>'
        );
      }

      var rangeText = rk.rangeStart
        ? (rk.rangeStart + ' 至 ' + rk.rangeEnd + '（含首尾共 30 日）')
        : ('截至 ' + rk.rangeEnd + ' 累计');
      var visibleItems = statState.rankingTopOnly ? rk.items.slice(0, 10) : rk.items;
      var sliceHint = (statState.rankingTopOnly && rk.items.length > 10)
        ? ('当前展示前 10 名；切换「全部结果」可查看全部 ' + rk.items.length + ' 种入榜书籍。')
        : '';

      var summaryCallout =
        '<div class="callout" style="margin-bottom:12px;">' +
          '<strong>' + esc(rk.scopeLabel) + '</strong>（统计区间：' + esc(rangeText) + '）· ' +
          '区间入榜书籍 <strong>' + esc(rk.matchedBookCount) + '</strong> 种，合计成功借阅 <strong>' + esc(rk.totalBorrowCount) + '</strong> 次' +
          '（续借不另加次数、归还不扣减、未来日期借出不计入、零借阅书不入榜；「仅前 10 项／全部」仅影响下方显示行数）。' +
          (sliceHint ? ('<div class="cell-sub" style="margin-top:4px;">' + esc(sliceHint) + '</div>') : '') +
        '</div>';

      var tableHtml = visibleItems.length === 0
        ? '<div class="empty-box">选定统计区间（' + esc(rangeText) + '）内暂无成功借阅记录，绝不回退展示演示榜单。</div>'
        : '<div class="table-wrap"><table class="data-table">' +
            '<thead><tr><th style="width:68px;">名次</th><th style="width:74px;">书号</th><th>书名与作者（点击看详情）</th><th style="width:110px;">成功借阅次数</th><th style="width:190px;">当前实时馆藏状态</th></tr></thead>' +
            '<tbody>' +
              visibleItems.map(function (item) {
                var av = item.availability;
                return (
                  '<tr>' +
                    '<td class="mono"><strong>#' + esc(item.rank) + '</strong></td>' +
                    '<td class="mono">#' + esc(item.bookId) + '</td>' +
                    '<td>' +
                      '<button type="button" class="cell-title-btn wrap-anywhere" data-real-jump-book-detail="' + esc(item.bookId) + '">《' + esc(item.title) + '》</button>' +
                      '<div class="cell-sub wrap-anywhere">' + esc(item.author) + '</div>' +
                    '</td>' +
                    '<td class="mono"><strong>' + esc(item.borrowCount) + ' 次</strong></td>' +
                    '<td>' +
                      badgeHtml(item.stockBadge.tone, item.stockBadge.text) +
                      '<div class="cell-sub mono">共 ' + esc(av.total) + ' 册 · 在借 ' + esc(av.borrowed) + ' · 可借 ' + esc(av.available) + '</div>' +
                    '</td>' +
                  '</tr>'
                );
              }).join('') +
            '</tbody>' +
          '</table></div>';

      return topControls + summaryCallout + tableHtml;
    }

    function buildBodyHtml() {
      if (statState.loading && !statState.data) {
        return '<div class="callout callout-neutral">正在从本机后台按同一快照加载统计总览与借阅排行榜…</div>';
      }
      if (statState.error) {
        var err = statState.error;
        var extraAction = err.code === 'FileNotFound'
          ? '<button type="button" class="btn btn-secondary btn-sm" data-jump-books-page="1">前往「图书与馆藏」新建首次书库</button>'
          : '';
        return (
          '<div class="callout callout-danger">' +
            '<strong>' + esc(err.code || 'StatisticsLoadFailed') + '</strong><br>' +
            esc(err.message || '读取统计数据失败，已清除旧展示以避免展示过期数值。') +
            '<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">' +
              '<button type="button" class="btn btn-secondary btn-sm" id="retry-real-stats-btn">重试加载统计</button>' +
              extraAction +
            '</div>' +
          '</div>'
        );
      }
      if (!statState.data) {
        return '<div class="callout callout-neutral">等待拉取统计数据…</div>';
      }
      var loadingNote = statState.loading
        ? '<div class="callout callout-neutral" style="margin-bottom:10px;">正在后台重新核算最新筛选范围与实时快照…</div>'
        : '';
      return loadingNote + (statState.section === 'overview' ? buildOverviewHtml() : buildRankingHtml());
    }

    function renderPage() {
      var initErr = host.getInitError();
      if (initErr) {
        dom.contentPane.innerHTML =
          '<div class="panel-card">' +
            '<div class="section-header">' +
              '<h3 class="section-title">本机统计模块初始化失败</h3>' +
              '<button type="button" class="btn btn-primary btn-sm" id="reload-page-btn">重新加载页面</button>' +
            '</div>' +
            '<div class="callout callout-danger">' +
              '<strong>' + esc(initErr.code || 'InitError') + '</strong><br>' +
              esc(initErr.message || '前端统计适配器未加载成功。') +
            '</div>' +
          '</div>';
        return;
      }

      var tabBar =
        '<div class="section-header" style="margin-bottom:12px;">' +
          '<div class="subtab-bar" style="border-bottom:none;margin-bottom:0;padding-bottom:0;">' +
            '<button type="button" class="subtab-btn ' + (statState.section === 'overview' ? 'is-active' : '') + '" data-real-stats-section="overview">在借与逾期总览</button>' +
            '<button type="button" class="subtab-btn ' + (statState.section === 'ranking' ? 'is-active' : '') + '" data-real-stats-section="ranking">书籍借阅排行榜</button>' +
          '</div>' +
          '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">' +
            '<span class="badge badge-neutral mono" id="real-stats-date-badge">' +
              (statState.localDate ? ('核算日期：' + esc(statState.localDate)) : '核算日期：读取中…') +
            '</span>' +
            '<button type="button" class="btn btn-secondary btn-sm" id="refresh-real-stats-btn">刷新统计</button>' +
          '</div>' +
        '</div>';

      dom.contentPane.innerHTML =
        '<div class="panel-card">' +
          tabBar +
          '<div id="real-stats-body-slot">' + buildBodyHtml() + '</div>' +
        '</div>';
    }

    function handleClick(target) {
      if (!target) return false;

      if (target.id === 'refresh-real-stats-btn' || target.id === 'retry-real-stats-btn') {
        loadStatistics();
        announce('正在刷新本机真实统计');
        return true;
      }

      var secBtn = target.closest('[data-real-stats-section]');
      if (secBtn) {
        var nextSec = secBtn.getAttribute('data-real-stats-section');
        if (nextSec === 'overview' || nextSec === 'ranking') {
          statState.section = nextSec;
          forceRenderIfActive();
          if (statState.dirty || (!statState.data && !statState.loading)) {
            loadStatistics();
          }
        }
        return true;
      }

      var ovBtn = target.closest('[data-real-stats-overview]');
      if (ovBtn) {
        var mode = ovBtn.getAttribute('data-real-stats-overview');
        if (mode === 'allActive' || mode === 'overdue') {
          var nextOverdue = (mode === 'overdue');
          var needFetch = (Boolean(statState.overdueOnly) !== nextOverdue) || statState.dirty || !statState.data;
          statState.overviewView = 'loans';
          statState.overdueOnly = nextOverdue;
          if (needFetch) {
            loadStatistics();
          } else {
            updateBodySlot();
          }
          return true;
        }
        if (mode === 'contacts') {
          statState.overviewView = 'contacts';
          if (statState.dirty || !statState.data) {
            loadStatistics();
          } else {
            updateBodySlot();
          }
          return true;
        }
      }

      var rkScopeBtn = target.closest('[data-real-rank-scope]');
      if (rkScopeBtn) {
        var nextScope = rkScopeBtn.getAttribute('data-real-rank-scope');
        if (nextScope === 'allTime' || nextScope === 'last30Days') {
          var scopeChanged = statState.rankingScope !== nextScope;
          statState.rankingScope = nextScope;
          if (scopeChanged || statState.dirty || !statState.data) {
            loadStatistics();
          } else {
            updateBodySlot();
          }
        }
        return true;
      }

      var rkLimitBtn = target.closest('[data-real-rank-limit]');
      if (rkLimitBtn) {
        statState.rankingTopOnly = rkLimitBtn.getAttribute('data-real-rank-limit') === 'top10';
        updateBodySlot();
        return true;
      }

      return false;
    }

    return {
      renderPage: renderPage,
      handleClick: handleClick,
      cancelPendingRequests: cancelPendingRequests,
      markDirty: markDirty,
      syncIfDirty: syncIfDirty,
      loadStatistics: loadStatistics,
      resetForRestore: function () {
        cancelPendingRequests();
        statState.data = null;
        statState.error = null;
        statState.dirty = true;
        if (host.isPageActive()) {
          loadStatistics({ clearOldData: true });
        }
      },
      hasData: function () { return Boolean(statState.data); },
      isLoading: function () { return Boolean(statState.loading); },
      hasNetworkError: function () {
        return Boolean(statState.error && statState.error.isNetworkError);
      },
      getStateSnapshot: function () {
        return {
          section: statState.section,
          overviewView: statState.overviewView,
          overdueOnly: statState.overdueOnly,
          rankingScope: statState.rankingScope,
          rankingTopOnly: statState.rankingTopOnly,
          dirty: statState.dirty,
          loading: statState.loading
        };
      }
    };
  }

  global.LibraryStatisticsView = {
    create: createStatisticsView
  };
})(window);
