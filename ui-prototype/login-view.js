(function (global) {
  'use strict';

  // 体验门禁：公开的固定凭证只管理界面会话，不提供服务器身份认证或权限隔离。
  var ACCOUNTS = {
    admin: { password: 'Lib@2026', label: '馆长 · 全业务工作台' },
    librarian: { password: 'Book#101', label: '值班馆员' }
  };

  function resolveMode(loc) {
    loc = loc || {};
    var explicit = '';
    if (typeof global.URLSearchParams === 'function') explicit = new global.URLSearchParams(loc.search || '').get('mode') || '';
    else { var match = /[?&]mode=(demo|real)(?:&|$)/.exec(loc.search || ''); explicit = match ? match[1] : ''; }
    if (explicit === 'demo' || explicit === 'real') return explicit;
    if (loc.protocol === 'http:' || loc.protocol === 'https:') {
      var host = String(loc.hostname || '').toLowerCase();
      return ['', '127.0.0.1', 'localhost', '[::1]', '::1'].indexOf(host) >= 0 ? 'real' : 'demo';
    }
    return 'demo';
  }

  function create(options) {
    var doc = global.document;
    var mode = options.mode;
    var key = 'library_experience_session_v1_' + mode;
    var user = null;
    function el(id) { return doc.getElementById(id); }
    function clearStorage() { try { global.sessionStorage.removeItem(key); } catch (_ignore) {} }
    // 存储被浏览器禁用时，当前页面仍可体验；刷新后重新登录。
    try {
      var stored = JSON.parse(global.sessionStorage.getItem(key) || 'null');
      if (stored && stored.mode === mode && Object.prototype.hasOwnProperty.call(ACCOUNTS, stored.account)) {
        user = { account: stored.account, label: ACCOUNTS[stored.account].label };
      }
    } catch (_ignore) { clearStorage(); }

    function sync() {
      el('login-screen').hidden = Boolean(user);
      el('app-shell').hidden = !user;
      el('app-shell').setAttribute('aria-hidden', user ? 'false' : 'true');
      if ('inert' in el('app-shell')) el('app-shell').inert = !user;
      el('operator-badge').textContent = user ? user.label + (mode === 'demo' ? ' · 演示体验' : ' · 本机管理员') : '';
      el('login-environment').textContent = mode === 'demo'
        ? '当前为在线演示体验环境（浏览器沙盒运行，不连接本地 C++ 后台）'
        : '已连接本机工作台入口（演示型前端门禁，写入仍受本机 C++ 后台校验）';
    }
    function submit() {
      var account = el('login-account').value.trim();
      var password = el('login-password').value;
      if (!Object.prototype.hasOwnProperty.call(ACCOUNTS, account) || ACCOUNTS[account].password !== password) {
        el('login-error').textContent = '账号或密码不匹配，再核对一下下方的体验凭证吧。';
        el('login-password').setAttribute('aria-invalid', 'true');
        el('login-card').classList.remove('login-shake');
        void el('login-card').offsetWidth;
        el('login-card').classList.add('login-shake');
        return false;
      }
      user = { account: account, label: ACCOUNTS[account].label };
      try { global.sessionStorage.setItem(key, JSON.stringify({ mode: mode, account: account })); } catch (_ignore) {}
      el('login-password').value = '';
      el('login-password').type = 'password';
      el('login-error').textContent = '';
      el('login-password').removeAttribute('aria-invalid');
      sync();
      options.onLogin(user);
      return true;
    }
    function lock() {
      user = null;
      clearStorage();
      sync();
      options.onLock();
      el('login-account').focus();
    }
    doc.addEventListener('submit', function (event) {
      if (event.target.id === 'login-form') { event.preventDefault(); submit(); }
    });
    doc.addEventListener('click', function (event) {
      var target = event.target.closest ? event.target.closest('[data-login-fill]') : null;
      if (target) {
        var account = target.getAttribute('data-login-fill');
        if (Object.prototype.hasOwnProperty.call(ACCOUNTS, account)) {
          el('login-account').value = account;
          el('login-password').value = ACCOUNTS[account].password;
          el('login-error').textContent = '';
          el('login-submit').focus();
        }
      }
      if (event.target.id === 'login-toggle-password') {
        var shown = el('login-password').type === 'password';
        el('login-password').type = shown ? 'text' : 'password';
        event.target.setAttribute('aria-pressed', String(shown));
        event.target.textContent = shown ? '隐藏' : '显示';
      }
      if (event.target.id === 'lock-workbench-btn' || event.target.id === 'logout-btn') lock();
    });
    sync();
    return { isAuthenticated: function () { return Boolean(user); }, submit: submit, lock: lock };
  }
  global.LibraryLoginView = { create: create, resolveMode: resolveMode };
})(window);
