/* 교사 도우미 — 저장·동기화
 *
 * 항상 이 기기(localStorage)에 먼저 저장하고, 구글 드라이브에 연결돼 있으면
 * 선생님 드라이브의 "교사도우미/teacher-helper-data.json" 파일과 합친다.
 * 서버는 없다. 데이터는 이 기기와 선생님 드라이브에만 있다.
 *
 * 폰과 PC가 같은 파일을 고치므로, 덮어쓰지 않고 "합치기"를 한다.
 *   - 출결 기록: 기록마다 마지막 수정 시각(u)을 달고, 더 늦게 고친 쪽을 쓴다.
 *     지운 기록은 _del[key] = 지운 시각 으로 남겨서 다른 기기에서 되살아나지 않게 한다.
 *   - 설정·명단·시간표: 덩어리째, 더 늦게 고친 쪽을 쓴다 (_meta).
 */
(function (global) {
  "use strict";

  var FILE_NAME = "teacher-helper-data.json";
  var FOLDER_NAME = "교사도우미";
  var SCOPE = "https://www.googleapis.com/auth/drive.file"; // 이 앱이 만든 파일만 접근
  var TOKEN_KEY = "th_drive_token";
  var ON_KEY = "th_drive_on";
  var EMAIL_KEY = "th_drive_email"; // 자동 재연결 때 계정 고르기 창을 건너뛰려고 기억
  var RENEW_BEFORE = 10 * 60000;    // 만료 10분 전부터는 화면을 누를 때 미리 새 열쇠를 받는다
  var BLOCKS = ["cfg", "roster", "timetable", "contacts"]; // contacts: 보호자 연락처(선택 기능)

  /* ---------- 고친 시각 찍기 ---------- */
  function now() { return Date.now(); }
  function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
  function isEmpty(v) { return v == null || (typeof v === "object" && Object.keys(v).length === 0); }
  function stripU(e) { if (!e) return e; var c = {}; for (var k in e) if (k !== "u") c[k] = e[k]; return c; }

  /* 직전 저장본(prev)과 비교해서, 바뀐 부분에만 시각을 찍는다. */
  function stamp(state, prev) {
    var t = now();
    state._meta = state._meta || {};
    state._del = state._del || {};
    BLOCKS.forEach(function (b) {
      if (prev && !same(state[b], prev[b])) state._meta[b] = t;
      // 한 번도 안 쓴 빈 덩어리는 시각 0 → 다른 기기에 있는 내용을 빈 값으로 덮어쓰지 않는다
      else if (!state._meta[b]) state._meta[b] = (prev && prev._meta && prev._meta[b]) || (isEmpty(state[b]) ? 0 : t);
    });
    var pe = (prev && prev.entries) || {};
    for (var k in state.entries) {
      var e = state.entries[k];
      if (!e) continue;
      var p = pe[k];
      if (!p || !same(stripU(e), stripU(p))) e.u = t;
      else if (!e.u) e.u = p.u || t;
      delete state._del[k];
    }
    for (var k2 in pe) if (!state.entries[k2]) state._del[k2] = t;
    // 오래된 삭제 표시는 정리 (180일)
    var cut = t - 180 * 86400000;
    for (var k3 in state._del) if (state._del[k3] < cut) delete state._del[k3];
    return state;
  }

  /* 두 상태를 합친다. 같은 항목은 늦게 고친 쪽이 이긴다. */
  function merge(a, b) {
    if (!b) return a;
    if (!a) return b;
    var out = { _meta: {}, _del: {}, entries: {} };
    BLOCKS.forEach(function (k) {
      var ta = (a._meta && a._meta[k]) || 0, tb = (b._meta && b._meta[k]) || 0;
      var win = tb > ta ? b : a;
      out[k] = JSON.parse(JSON.stringify(win[k] === undefined ? (k === "roster" ? [] : {}) : win[k]));
      out._meta[k] = Math.max(ta, tb);
    });
    var da = a._del || {}, db = b._del || {};
    var keys = {};
    [a.entries || {}, b.entries || {}, da, db].forEach(function (o) { for (var k in o) keys[k] = 1; });
    for (var key in keys) {
      var ea = a.entries && a.entries[key], eb = b.entries && b.entries[key];
      var ua = ea ? (ea.u || 0) : -1, ub = eb ? (eb.u || 0) : -1;
      var del = Math.max(da[key] || 0, db[key] || 0);
      var best = ua >= ub ? ea : eb, bu = Math.max(ua, ub);
      if (best && bu >= del) out.entries[key] = JSON.parse(JSON.stringify(best));
      else if (del) out._del[key] = del;
    }
    // 앞으로 추가될 다른 칸(예: 새 기능)도 잃지 않게 넘긴다
    [a, b].forEach(function (s) { for (var k in s) if (!(k in out)) out[k] = JSON.parse(JSON.stringify(s[k])); });
    return out;
  }

  /* ---------- 구글 드라이브 ---------- */
  var cfg = global.TH_CONFIG || {};
  var tokenClient = null, token = null, tokenExp = 0, fileId = null;
  var pending = null, failedAt = 0;
  var hooks = { get: null, set: null, status: function () {} };
  var chain = Promise.resolve(), timer = null, lastStatus = "";

  function setStatus(s, detail) { lastStatus = s; try { hooks.status(s, detail || ""); } catch (e) {} }
  function enabled() { return !!cfg.GOOGLE_CLIENT_ID; }

  function loadToken() {
    try {
      var t = JSON.parse(localStorage.getItem(TOKEN_KEY) || "null");
      if (t && t.exp > now() + 60000) { tokenExp = t.exp; return t.v; }
    } catch (e) {}
    return null;
  }
  function saveToken(v, sec) {
    token = v;
    tokenExp = now() + (sec || 3600) * 1000;
    try { localStorage.setItem(TOKEN_KEY, JSON.stringify({ v: v, exp: tokenExp })); } catch (e) {}
  }
  function dropToken() { token = null; tokenExp = 0; try { localStorage.removeItem(TOKEN_KEY); } catch (e) {} }
  function tokenValid() { return !!token && tokenExp > now() + 60000; }

  function gisReady() {
    return new Promise(function (res, rej) {
      var n = 0;
      (function wait() {
        if (global.google && google.accounts && google.accounts.oauth2) return res();
        if (++n > 100) return rej(new Error("구글 로그인 스크립트를 불러오지 못했습니다"));
        setTimeout(wait, 100);
      })();
    });
  }

  function api(method, url, body, type) {
    var h = { Authorization: "Bearer " + token };
    if (type) h["Content-Type"] = type;
    return fetch(url, { method: method, headers: h, body: body }).then(function (r) {
      if (r.status === 401) { dropToken(); throw Object.assign(new Error("로그인이 만료됐습니다"), { auth: true }); }
      if (!r.ok) return r.text().then(function (t) { throw new Error("드라이브 오류 " + r.status + ": " + t.slice(0, 120)); });
      return r;
    });
  }
  function q(s) { return encodeURIComponent(s); }
  var D = "https://www.googleapis.com/drive/v3/files";
  var U = "https://www.googleapis.com/upload/drive/v3/files";

  function findOne(query) {
    return api("GET", D + "?q=" + q(query + " and trashed=false") + "&fields=files(id)&spaces=drive")
      .then(function (r) { return r.json(); })
      .then(function (j) { return j.files && j.files[0] ? j.files[0].id : null; });
  }
  function ensureFile(initial) {
    if (fileId) return Promise.resolve(fileId);
    return findOne("name='" + FILE_NAME + "'").then(function (id) {
      if (id) return (fileId = id);
      return findOne("name='" + FOLDER_NAME + "' and mimeType='application/vnd.google-apps.folder'")
        .then(function (fid) {
          if (fid) return fid;
          return api("POST", D + "?fields=id", JSON.stringify({ name: FOLDER_NAME, mimeType: "application/vnd.google-apps.folder" }), "application/json")
            .then(function (r) { return r.json(); }).then(function (j) { return j.id; });
        })
        .then(function (folder) {
          var bnd = "th" + now();
          var meta = { name: FILE_NAME, mimeType: "application/json", parents: [folder] };
          var body = "--" + bnd + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + JSON.stringify(meta) +
            "\r\n--" + bnd + "\r\nContent-Type: application/json\r\n\r\n" + JSON.stringify(initial) + "\r\n--" + bnd + "--";
          return api("POST", U + "?uploadType=multipart&fields=id", body, "multipart/related; boundary=" + bnd)
            .then(function (r) { return r.json(); }).then(function (j) { fileId = j.id; return { created: true, id: j.id }; });
        });
    });
  }

  function syncOnce() {
    if (token && !tokenValid()) dropToken();
    if (!token) token = loadToken();
    if (!token) { setStatus(localStorage.getItem(ON_KEY) ? "expired" : "off"); return Promise.resolve(); }
    setStatus("syncing");
    var local = hooks.get();
    return ensureFile(local).then(function (r) {
      if (r && r.created) return local; // 방금 만든 파일 = 지금 상태
      return api("GET", D + "/" + fileId + "?alt=media").then(function (x) { return x.text(); })
        .then(function (t) {
          var remote = null;
          try { remote = t ? JSON.parse(t) : null; } catch (e) { remote = null; }
          var merged = merge(hooks.get(), remote);
          if (!same(merged, hooks.get())) hooks.set(merged);
          if (!same(merged, remote))
            return api("PATCH", U + "/" + fileId + "?uploadType=media", JSON.stringify(merged), "application/json").then(function () { return merged; });
          return merged;
        });
    }).then(function () {
      setStatus("ok", new Date().toTimeString().slice(0, 5));
    }).catch(function (e) {
      setStatus(e.auth ? "expired" : "error", e.message);
    });
  }

  function sync() { chain = chain.then(syncOnce, syncOnce); return chain; }

  /* ---------- 열쇠(토큰) 받기 ----------
   * 구글은 서버 없는 웹앱에 1시간짜리 열쇠만 준다. 그래서
   *  - 한 번 허용한 뒤에는 prompt:"" + 계정 힌트로 다시 요청하면 창이 잠깐 떴다가 저절로 닫힌다.
   *  - 브라우저는 "사용자가 누른 순간"에만 그 창을 허락하므로, 만료됐거나 곧 만료될 때
   *    화면을 아무 데나 누르는 순간에 조용히 새 열쇠를 받는다 (renewOnTap). */
  function initClient() {
    if (tokenClient || !(global.google && google.accounts && google.accounts.oauth2)) return tokenClient;
    tokenClient = google.accounts.oauth2.initTokenClient({ client_id: cfg.GOOGLE_CLIENT_ID, scope: SCOPE, callback: function () {} });
    return tokenClient;
  }

  function rememberEmail() {
    return api("GET", "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)")
      .then(function (r) { return r.json(); })
      .then(function (j) { if (j.user && j.user.emailAddress) localStorage.setItem(EMAIL_KEY, j.user.emailAddress); })
      .catch(function () {});
  }

  /* 반드시 사용자가 누른 이벤트 안에서 (기다리지 않고) 불러야 창이 막히지 않는다. */
  function requestToken(first) {
    if (pending) return pending;
    var tc = initClient();
    if (!tc) return Promise.reject(new Error("구글 로그인 스크립트를 아직 불러오지 못했습니다. 잠시 뒤 다시 눌러 주세요"));
    pending = new Promise(function (res, rej) {
      tc.callback = function (r) {
        if (r.error) return rej(new Error(r.error_description || r.error));
        saveToken(r.access_token, r.expires_in);
        localStorage.setItem(ON_KEY, "1");
        failedAt = 0;
        if (!localStorage.getItem(EMAIL_KEY)) rememberEmail();
        sync().then(res);
      };
      tc.error_callback = function (e) {
        rej(new Error(e && e.type === "popup_closed" ? "로그인 창을 닫았습니다" : e && e.type === "popup_failed_to_open" ? "로그인 창이 막혔습니다. 팝업 허용 후 다시 눌러 주세요" : "로그인하지 못했습니다"));
      };
      var opt = { prompt: first ? "consent" : "" };
      var email = localStorage.getItem(EMAIL_KEY);
      if (email && !first) { opt.login_hint = email; }
      tc.requestAccessToken(opt);
    }).then(function (v) { pending = null; return v; }, function (e) { pending = null; failedAt = now(); throw e; });
    return pending;
  }

  function needRenew() {
    if (!enabled() || !localStorage.getItem(ON_KEY) || pending) return false;
    if (failedAt && now() - failedAt < 2 * 60000) return false; // 방금 실패했으면 2분은 다시 띄우지 않는다
    return !token || tokenExp - now() < RENEW_BEFORE;
  }

  function renewOnTap(ev) {
    if (!needRenew()) return;
    // 연결 버튼을 누른 경우는 그 버튼이 직접 처리한다
    var t = ev.target;
    if (t && t.closest && t.closest("[data-sync-connect]")) return;
    requestToken(false).catch(function (e) { setStatus("expired", e.message); });
  }

  var TH_SYNC = {
    stamp: stamp,
    merge: merge,
    enabled: enabled,
    status: function () { return lastStatus; },
    init: function (h) {
      hooks.get = h.get; hooks.set = h.set; hooks.status = h.status || hooks.status;
      if (!enabled()) { setStatus("unconfigured"); return; }
      token = loadToken();
      if (token) sync(); else setStatus(localStorage.getItem(ON_KEY) ? "expired" : "off");
      document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") sync(); });
      setInterval(function () { if (document.visibilityState === "visible") sync(); }, 60000);
      // 만료됐거나 곧 만료될 때, 화면을 누르는 순간 조용히 다시 연결
      document.addEventListener("pointerdown", renewOnTap, true);
      document.addEventListener("keydown", renewOnTap, true);
      gisReady().then(function () {
        initClient();
        if (token && localStorage.getItem(ON_KEY) && !localStorage.getItem(EMAIL_KEY)) rememberEmail();
      }).catch(function () {});
    },
    /* 저장할 때마다 부른다. 잠깐 모았다가 한 번에 올린다. */
    changed: function () {
      if (!token) return;
      clearTimeout(timer);
      timer = setTimeout(sync, 1500);
    },
    syncNow: sync,
    /* 버튼을 눌렀을 때만 부른다 (팝업이 막히지 않게). */
    connect: function () {
      if (!enabled()) return Promise.reject(new Error("구글 연결이 아직 설정되지 않았습니다 (config.js)"));
      failedAt = 0;
      var first = !localStorage.getItem(ON_KEY);
      if (initClient()) return requestToken(first);
      return gisReady().then(function () { return requestToken(first); });
    },
    disconnect: function () {
      try { if (token && global.google) google.accounts.oauth2.revoke(token, function () {}); } catch (e) {}
      dropToken(); fileId = null;
      localStorage.removeItem(ON_KEY); localStorage.removeItem(EMAIL_KEY);
      setStatus("off");
    }
  };
  global.TH_SYNC = TH_SYNC;
})(window);
