/* 문서 도구: PDF 합치기 · 한글→PDF · 용량 줄이기
   모든 처리는 브라우저 안에서만 한다(파일을 어디에도 올리지 않음).
   필요한 라이브러리는 도구를 처음 쓸 때만 jsdelivr에서 내려받는다. */
(function () {
  "use strict";
  var CDN = "https://cdn.jsdelivr.net/npm/";
  var LIB = {
    pdflib: CDN + "pdf-lib@1.17.1/dist/pdf-lib.min.js",
    jszip: CDN + "jszip@3.10.1/dist/jszip.min.js",
    pdfjs: CDN + "pdfjs-dist@4.10.38/build/pdf.min.mjs",
    pdfjsWorker: CDN + "pdfjs-dist@4.10.38/build/pdf.worker.min.mjs",
    rhwp: CDN + "@rhwp/core@0.9.1/rhwp.js",
    rhwpWasm: CDN + "@rhwp/core@0.9.1/rhwp_bg.wasm",
    fonts: "https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;700&family=Noto+Serif+KR:wght@400;700&family=Nanum+Gothic&family=Nanum+Myeongjo&display=swap"
  };
  function $(id) { return document.getElementById(id); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function toast(m) { if (window.toast) window.toast(m); }
  function kb(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + "MB" : Math.max(1, Math.round(n / 1024)) + "KB"; }
  function baseName(n) { return String(n).replace(/\.[^.]+$/, ""); }
  function ext(n) { var m = /\.([^.]+)$/.exec(n); return m ? m[1].toLowerCase() : ""; }
  function save(bytes, name, type) {
    var blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type: type || "application/octet-stream" });
    var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
  }
  var loaded = {};
  function script(url) {
    if (loaded[url]) return loaded[url];
    return (loaded[url] = new Promise(function (res, rej) {
      var s = document.createElement("script"); s.src = url; s.onload = res;
      s.onerror = function () { delete loaded[url]; rej(new Error("라이브러리를 내려받지 못했습니다. 인터넷 연결을 확인해 주세요.")); };
      document.head.appendChild(s);
    }));
  }
  function pdfLib() { return script(LIB.pdflib).then(function () { return window.PDFLib; }); }
  function jsZip() { return script(LIB.jszip).then(function () { return window.JSZip; }); }
  var pdfjsP = null;
  function pdfjs() {
    if (pdfjsP) return pdfjsP;
    return (pdfjsP = import(LIB.pdfjs).then(function (m) {
      // 다른 주소의 worker 파일은 바로 못 띄우므로 같은 주소의 작은 blob이 불러오게 한다
      var src = "import '" + LIB.pdfjsWorker + "';";
      var w = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })), { type: "module" });
      m.GlobalWorkerOptions.workerPort = w;
      return m;
    }).catch(function (e) { pdfjsP = null; throw e; }));
  }
  var rhwpP = null;
  function rhwp() {
    if (rhwpP) return rhwpP;
    if (!document.querySelector('link[data-hwpfonts]')) {
      var l = document.createElement("link"); l.rel = "stylesheet"; l.href = LIB.fonts; l.setAttribute("data-hwpfonts", "");
      document.head.appendChild(l);
    }
    var ctx = null, last = "";
    window.measureTextWidth = function (font, text) {
      if (!ctx) ctx = document.createElement("canvas").getContext("2d");
      if (font !== last) { ctx.font = font; last = font; }
      return ctx.measureText(text).width;
    };
    return (rhwpP = import(LIB.rhwp).then(function (m) {
      return m.default({ module_or_path: LIB.rhwpWasm }).then(function () {
        var fams = ["Noto Sans KR", "Noto Serif KR", "Nanum Gothic", "Nanum Myeongjo"];
        return Promise.all(fams.map(function (f) { return document.fonts.load('16px "' + f + '"', "가나다").catch(function () {}); }))
          .then(function () { return m; });
      });
    }).catch(function (e) { rhwpP = null; throw e; }));
  }
  function canvasJpeg(cv, q) {
    return new Promise(function (res) { cv.toBlob(function (b) { b.arrayBuffer().then(function (ab) { res(new Uint8Array(ab)); }); }, "image/jpeg", q); });
  }
  function tick() { return new Promise(function (r) { setTimeout(r, 0); }); }

  /* ---------- 공통 화면: 파일 놓는 곳 + 목록 ---------- */
  var files = [], cur = null;
  function pane() { return $("toolPane"); }
  function setMsg(html) { var m = pane().querySelector(".toolmsg"); if (m) m.innerHTML = html; }
  function setProg(p) { var b = pane().querySelector(".prog"); if (!b) return; b.hidden = p == null; if (p != null) b.firstChild.style.width = Math.round(p * 100) + "%"; }
  function busy(on) { Array.prototype.forEach.call(pane().querySelectorAll("button,input"), function (x) { x.disabled = on; }); if (!on) renderList(); }

  var TOOLS = {
    merge: {
      title: "PDF 합치기", accept: ".pdf,.jpg,.jpeg,.png", multi: true,
      drop: "PDF나 사진(jpg·png) 파일을 여기에 끌어다 놓거나 눌러서 고르세요.<br>▲▼로 순서를 바꾼 뒤 합칩니다.",
      opts: "", go: "합쳐서 내려받기", run: runMerge
    },
    hwp: {
      title: "한글 → PDF", accept: ".hwp,.hwpx", multi: true,
      drop: "한글 파일(hwp·hwpx)을 여기에 끌어다 놓거나 눌러서 고르세요.",
      opts: '<label class="tchk"><input type="checkbox" id="hwpOne"> 여러 파일을 PDF 하나로 합치기</label>' +
        '<p class="hint">처음 한 번은 변환 프로그램(약 8MB)을 내려받느라 시간이 걸립니다. 쪽을 그림으로 담기 때문에 PDF에서 글자 복사는 안 됩니다. ' +
        '글꼴·표가 원본과 조금 다를 수 있으니 <b>내려받은 뒤 꼭 열어서 확인</b>하세요.</p>',
      go: "PDF로 바꾸기", run: runHwp
    },
    shrink: {
      title: "용량 줄이기", accept: ".pdf,.hwpx,.hwp", multi: true,
      drop: "PDF나 한글(hwpx) 파일을 여기에 끌어다 놓거나 눌러서 고르세요.",
      opts: '<div class="seg" id="shrinkLv" style="margin-top:10px"><button type="button" data-v="1" aria-pressed="true">조금 (화질 좋게)</button><button type="button" data-v="2" aria-pressed="false">많이 (용량 작게)</button></div>' +
        '<p class="hint"><b>PDF</b>: 쪽을 그림으로 다시 담아 줄입니다(글자 복사·검색은 안 됨). 스캔본·사진이 많은 PDF에 효과가 큽니다.<br>' +
        '<b>한글(hwpx)</b>: 문서 안의 큰 사진만 줄이고 글·표는 그대로 둡니다. <b>hwp</b> 파일은 한글에서 <b>다른 이름으로 저장 → HWPX</b>로 저장한 뒤 넣어 주세요.</p>',
      go: "줄여서 내려받기", run: runShrink
    }
  };

  function open(k) {
    var T = TOOLS[k], p = pane();
    Array.prototype.forEach.call(document.querySelectorAll("[data-tool]"), function (b) { b.setAttribute("aria-pressed", b.getAttribute("data-tool") === k && cur !== k ? "true" : "false"); });
    if (cur === k) { cur = null; p.hidden = true; p.innerHTML = ""; return; }
    cur = k; files = [];
    p.hidden = false;
    p.innerHTML = '<div class="drop" tabindex="0" role="button">' + T.drop + '</div>' +
      '<input type="file" hidden accept="' + T.accept + '"' + (T.multi ? " multiple" : "") + '>' +
      '<div class="flist"></div>' + T.opts +
      '<div class="actions" style="margin-top:10px"><button class="btn primary" type="button" data-go>' + T.go + '</button>' +
      '<button class="btn" type="button" data-clear>비우기</button></div>' +
      '<div class="prog" hidden><i></i></div><div class="toolmsg"></div>';
    var drop = p.querySelector(".drop"), inp = p.querySelector("input[type=file]");
    drop.addEventListener("click", function () { inp.click(); });
    drop.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); inp.click(); } });
    drop.addEventListener("dragover", function (e) { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", function () { drop.classList.remove("over"); });
    drop.addEventListener("drop", function (e) { e.preventDefault(); drop.classList.remove("over"); add(e.dataTransfer.files); });
    inp.addEventListener("change", function () { add(inp.files); inp.value = ""; });
    p.querySelector("[data-go]").addEventListener("click", function () {
      if (!files.length) { toast("파일을 먼저 넣어 주세요"); return; }
      busy(true); setMsg("준비 중…"); setProg(0);
      T.run().then(function (m) { setMsg(m || "끝났습니다."); }).catch(function (e) {
        console.error(e); setMsg('<b>하지 못했습니다.</b> ' + esc(e && e.message || e));
      }).then(function () { setProg(null); busy(false); });
    });
    p.querySelector("[data-clear]").addEventListener("click", function () { files = []; renderList(); setMsg(""); });
    Array.prototype.forEach.call(p.querySelectorAll("#shrinkLv button"), function (b) {
      b.addEventListener("click", function () { Array.prototype.forEach.call(p.querySelectorAll("#shrinkLv button"), function (x) { x.setAttribute("aria-pressed", x === b ? "true" : "false"); }); });
    });
    renderList();
  }
  function add(list) {
    var T = TOOLS[cur], ok = T.accept.split(","), skip = 0;
    Array.prototype.forEach.call(list, function (f) { if (ok.indexOf("." + ext(f.name)) >= 0) files.push(f); else skip++; });
    if (skip) toast(skip + "개는 이 도구에서 쓸 수 없는 파일이라 뺐습니다");
    renderList(); setMsg("");
  }
  function renderList() {
    var box = pane().querySelector(".flist"); if (!box) return; box.innerHTML = "";
    files.forEach(function (f, i) {
      var r = document.createElement("div"); r.className = "f";
      r.innerHTML = '<span class="nm" title="' + esc(f.name) + '">' + (i + 1) + ". " + esc(f.name) + '</span><span class="sz">' + kb(f.size) + '</span>' +
        '<button type="button" aria-label="위로">▲</button><button type="button" aria-label="아래로">▼</button><button type="button" aria-label="빼기">✕</button>';
      var b = r.querySelectorAll("button");
      b[0].disabled = i === 0; b[1].disabled = i === files.length - 1;
      b[0].onclick = function () { files.splice(i - 1, 0, files.splice(i, 1)[0]); renderList(); };
      b[1].onclick = function () { files.splice(i + 1, 0, files.splice(i, 1)[0]); renderList(); };
      b[2].onclick = function () { files.splice(i, 1); renderList(); };
      box.appendChild(r);
    });
  }

  /* ---------- PDF 합치기 ---------- */
  function runMerge() {
    return pdfLib().then(function (P) {
      return P.PDFDocument.create().then(function (out) {
        var i = 0, skipped = [];
        function next() {
          if (i >= files.length) return out.save();
          var f = files[i++]; setProg(i / files.length); setMsg("합치는 중… " + i + "/" + files.length + " " + esc(f.name));
          return f.arrayBuffer().then(function (ab) {
            var e = ext(f.name);
            if (e === "pdf") {
              return P.PDFDocument.load(ab, { ignoreEncryption: true }).then(function (src) {
                return out.copyPages(src, src.getPageIndices()).then(function (ps) { ps.forEach(function (pg) { out.addPage(pg); }); });
              });
            }
            return (e === "png" ? out.embedPng(ab) : out.embedJpg(ab)).then(function (img) {
              // 사진은 A4 한 쪽에 맞춰 넣는다
              var W = 595.28, H = 841.89, m = 24, sc = Math.min((W - 2 * m) / img.width, (H - 2 * m) / img.height, 1);
              var w = img.width * sc, h = img.height * sc, pg = out.addPage([W, H]);
              pg.drawImage(img, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
            });
          }).catch(function (err) { console.warn(err); skipped.push(f.name); }).then(next);
        }
        return next().then(function (bytes) {
          if (!out.getPageCount()) throw new Error("합칠 수 있는 쪽이 없습니다. (암호가 걸린 PDF는 못 엽니다)");
          save(bytes, "합친파일.pdf", "application/pdf");
          return "<b>합친파일.pdf</b>를 내려받았습니다 · " + out.getPageCount() + "쪽 · " + kb(bytes.length) +
            (skipped.length ? '<br>못 연 파일: ' + skipped.map(esc).join(", ") : "");
        });
      });
    });
  }

  /* ---------- 한글 → PDF ---------- */
  function hwpToPdf(m, P, f, out, onPage) {
    return f.arrayBuffer().then(function (ab) {
      var doc;
      try { doc = new m.HwpDocument(new Uint8Array(ab)); }
      catch (e) { throw new Error(f.name + ": 열 수 없는 한글 파일입니다 (암호가 걸렸거나 손상된 파일일 수 있음)"); }
      var n = doc.pageCount(), i = 0, cv = document.createElement("canvas"), SC = 2;
      function next() {
        if (i >= n) { try { doc.free(); } catch (e) {} return Promise.resolve(n); }
        var k = i++; onPage(k, n);
        doc.renderPageToCanvas(k, cv, SC);
        var w = cv.width / SC * 0.75, h = cv.height / SC * 0.75; // 화면 px(96dpi) → pt(72dpi)
        return canvasJpeg(cv, 0.9).then(function (jpg) { return out.embedJpg(jpg); }).then(function (img) {
          var pg = out.addPage([w, h]); pg.drawImage(img, { x: 0, y: 0, width: w, height: h });
        }).then(tick).then(next);
      }
      return next();
    });
  }
  function runHwp() {
    setMsg("변환 프로그램 내려받는 중… (처음 한 번만)");
    return Promise.all([rhwp(), pdfLib()]).then(function (r) {
      var m = r[0], P = r[1], one = $("hwpOne") && $("hwpOne").checked, done = [], fail = [];
      var shared = null, idx = 0;
      function next() {
        if (idx >= files.length) return Promise.resolve();
        var f = files[idx++];
        var mk = (one && shared) ? Promise.resolve(shared) : P.PDFDocument.create();
        return mk.then(function (out) {
          if (one) shared = out;
          return hwpToPdf(m, P, f, out, function (k, n) {
            setProg(((idx - 1) + k / n) / files.length);
            setMsg("바꾸는 중… " + esc(f.name) + " " + (k + 1) + "/" + n + "쪽");
          }).then(function (n) {
            done.push(f.name + " (" + n + "쪽)");
            if (!one) return out.save().then(function (b) { save(b, baseName(f.name) + ".pdf", "application/pdf"); });
          });
        }).catch(function (e) { console.warn(e); fail.push(e.message || f.name); }).then(next);
      }
      return next().then(function () {
        if (one && shared && shared.getPageCount()) return shared.save().then(function (b) { save(b, (files.length > 1 ? "한글합친파일" : baseName(files[0].name)) + ".pdf", "application/pdf"); });
      }).then(function () {
        if (!done.length) throw new Error(fail.join(" / ") || "바꾼 파일이 없습니다");
        return "<b>" + done.length + "개</b>를 PDF로 바꿔 내려받았습니다: " + done.map(esc).join(", ") +
          (fail.length ? "<br>못 바꾼 파일: " + fail.map(esc).join(" / ") : "") +
          "<br>내려받은 PDF를 열어 원본과 같은지 꼭 확인해 주세요.";
      });
    });
  }

  /* ---------- 용량 줄이기 ---------- */
  function level() { var b = pane().querySelector('#shrinkLv [aria-pressed="true"]'); return b ? +b.getAttribute("data-v") : 1; }
  function shrinkPdf(f, lv) {
    return Promise.all([pdfjs(), pdfLib(), f.arrayBuffer()]).then(function (r) {
      var lib = r[0], P = r[1], ab = r[2];
      var dpi = lv === 2 ? 100 : 144, q = lv === 2 ? 0.6 : 0.78;
      return lib.getDocument({ data: new Uint8Array(ab.slice(0)) }).promise.then(function (src) {
        return P.PDFDocument.create().then(function (out) {
          var i = 1, cv = document.createElement("canvas"), cx = cv.getContext("2d");
          function next() {
            if (i > src.numPages) return out.save();
            var k = i++;
            return src.getPage(k).then(function (pg) {
              setMsg("줄이는 중… " + esc(f.name) + " " + k + "/" + src.numPages + "쪽");
              var vp1 = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: dpi / 72 });
              cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
              cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height);
              return pg.render({ canvasContext: cx, viewport: vp }).promise.then(function () {
                return canvasJpeg(cv, q);
              }).then(function (jpg) { return out.embedJpg(jpg); }).then(function (img) {
                var p2 = out.addPage([vp1.width, vp1.height]); p2.drawImage(img, { x: 0, y: 0, width: vp1.width, height: vp1.height });
              });
            }).then(next);
          }
          return next();
        });
      });
    });
  }
  function shrinkHwpx(f, lv) {
    var maxSide = lv === 2 ? 1200 : 1800, q = lv === 2 ? 0.62 : 0.8;
    return Promise.all([jsZip(), f.arrayBuffer()]).then(function (r) {
      var Z = r[0];
      return Z.loadAsync(r[1]).then(function (zip) {
        var names = Object.keys(zip.files).filter(function (n) { return /^BinData\/.+\.(jpe?g|png)$/i.test(n); });
        var i = 0;
        function next() {
          if (i >= names.length) return Promise.resolve();
          var n = names[i++]; setMsg("사진 줄이는 중… " + esc(f.name) + " " + i + "/" + names.length);
          return zip.file(n).async("blob").then(function (b) {
            if (b.size < (lv === 2 ? 40 : 90) * 1024) return; // 작은 그림은 그대로
            return createImageBitmap(b).then(function (bm) {
              var sc = Math.min(1, maxSide / Math.max(bm.width, bm.height));
              var cv = document.createElement("canvas"); cv.width = Math.round(bm.width * sc); cv.height = Math.round(bm.height * sc);
              var cx = cv.getContext("2d"), isPng = /\.png$/i.test(n);
              if (!isPng) { cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height); }
              cx.drawImage(bm, 0, 0, cv.width, cv.height);
              return new Promise(function (res) { cv.toBlob(res, isPng ? "image/png" : "image/jpeg", q); }).then(function (nb) {
                if (nb && nb.size < b.size) zip.file(n, nb);
              });
            }).catch(function (e) { console.warn(n, e); });
          }).then(next);
        }
        return next().then(function () {
          // mimetype은 맨 앞에 압축 없이 (hwpx/odf 규칙)
          var out = new Z(), mt = zip.file("mimetype");
          var order = Object.keys(zip.files).filter(function (n) { return n !== "mimetype"; });
          var jobs = [];
          if (mt) jobs.push(mt.async("uint8array").then(function (d) { out.file("mimetype", d, { compression: "STORE" }); }));
          return Promise.all(jobs).then(function () {
            return Promise.all(order.map(function (n) {
              var e = zip.files[n];
              if (e.dir) { out.folder(n); return; }
              return e.async("uint8array").then(function (d) { out.file(n, d, { compression: "DEFLATE", compressionOptions: { level: 9 } }); });
            }));
          }).then(function () { return out.generateAsync({ type: "uint8array", mimeType: "application/hwp+zip" }); });
        });
      });
    });
  }
  function runShrink() {
    var lv = level(), res = [], idx = 0;
    function next() {
      if (idx >= files.length) return Promise.resolve();
      var f = files[idx++], e = ext(f.name); setProg((idx - 1) / files.length);
      if (e === "hwp") { res.push(esc(f.name) + ": hwp는 한글에서 <b>HWPX로 저장</b>한 뒤 넣어 주세요"); return next(); }
      var job = e === "pdf" ? shrinkPdf(f, lv) : shrinkHwpx(f, lv);
      return job.then(function (bytes) {
        if (bytes.length >= f.size * 0.97) { res.push(esc(f.name) + ": 더 줄일 수 없어 그대로 둡니다 (" + kb(f.size) + ")"); return; }
        var nm = baseName(f.name) + "_줄임." + e;
        save(bytes, nm, e === "pdf" ? "application/pdf" : "application/hwp+zip");
        res.push("<b>" + esc(nm) + "</b> " + kb(f.size) + " → <b>" + kb(bytes.length) + "</b> (" + Math.round((1 - bytes.length / f.size) * 100) + "% 줄어듦)");
      }).catch(function (err) { console.warn(err); res.push(esc(f.name) + ": 줄이지 못했습니다 (" + esc(err.message || err) + ")"); }).then(next);
    }
    return next().then(function () { return res.join("<br>") + "<br>내려받은 파일을 열어 내용이 그대로인지 확인해 주세요."; });
  }

  Array.prototype.forEach.call(document.querySelectorAll("[data-tool]"), function (b) {
    b.addEventListener("click", function () { open(b.getAttribute("data-tool")); });
  });
})();
