/* 나이스 일일출결 입력 계획 만들기
 * 출결도구/neis/neis_planner.py 를 그대로 옮긴 것 (NEIS_출결자동입력_요구사항.md 3장 규칙).
 * 나이스에는 접속하지 않는다. 날짜별로 "무엇을 어떻게 넣을지"만 계산한다.
 */
(function (global) {
  "use strict";
  var HOE = "조회", END = "종례";
  var PRIORITY_TYPE = { "조퇴": 0, "지각": 1, "결과": 2 };          // 3-2 ③ 조퇴 > 지각 > 결과
  var REASON_NEIS = { "인정": "출석인정", "질병": "질병", "미인정": "미인정", "기타": "기타" };

  function slotOrder(maxp) { var a = [HOE]; for (var i = 1; i <= maxp; i++) a.push(String(i)); a.push(END); return a; }
  /* 나이스 칸 수보다 큰 교시는 마지막 교시로 (예: 앱 7교시 → 나이스 6교시) */
  function normPeriod(p, maxp) { return /^\d+$/.test(p) && +p > maxp ? String(maxp) : p; }
  function label(p) { return p === HOE || p === END ? p : p + "교시"; }

  function toSlots(typ, periods, maxp) {
    var order = slotOrder(maxp);
    var ps = periods.map(function (p) { return normPeriod(p, maxp); });
    if (typ === "결석") return { slots: order, warn: null };
    if (!ps.length) return { slots: [], warn: "교시가 비어 있음" };
    var idx = ps.map(function (p) { return order.indexOf(p); }).filter(function (i) { return i >= 0; })
      .sort(function (a, b) { return a - b; });
    idx = idx.filter(function (v, i) { return idx.indexOf(v) === i; });
    if (!idx.length) return { slots: [], warn: "교시 " + periods.join(",") + " 가 칸 범위를 벗어남" };
    if (typ === "결과") return { slots: idx.map(function (i) { return order[i]; }), warn: null };
    if (typ === "지각") {
      var contiguous = idx.every(function (v, i) { return v === idx[0] + i; }) && idx[0] === 0;
      var s = order.slice(0, idx[idx.length - 1] + 1);
      return { slots: s, warn: idx.length > 1 && !contiguous ? "지각 교시가 2개 이상이고 '조회부터 연속'이 아님 → 확인 필요" : null };
    }
    if (typ === "조퇴") return { slots: order.slice(idx[0]), warn: null };
    return { slots: [], warn: "알 수 없는 구분 " + typ };
  }

  function describe(r) {
    var ps = r.periods, inner = "";
    if (r.type !== "결석" && ps.length) {
      if (r.type === "지각") inner = "(" + label(ps[ps.length - 1]) + ")";
      else if (r.type === "조퇴") inner = "(" + label(ps[0]) + ")";
      else inner = "(" + ps.map(label).join(",") + ")";
    }
    return r.reason + r.type + inner;
  }

  function singleReasonText(r) {
    var memo = (r.memo || "").trim();
    if (r.type === "결석" && memo.indexOf("생리") > -1) return { text: "생리결석", warn: null };
    /* 사유를 적었으면 미인정이든 무엇이든 그대로 나이스 사유칸에 넣는다 (2026-12-28 사용자 결정) */
    if (!memo) return { text: "", warn: r.reason === "미인정" ? null : r.reason + r.type + " 사유 없음 → 사유칸 비움" };
    return { text: memo, warn: null };
  }

  /* 나이스 화면에서 누를 칸 (드롭다운을 고른 뒤) */
  function clickSlots(main) {
    var ps = main.slots;
    if (main.type === "결석") return [ps[1] || ps[0]];          // 아무 칸 하나 → 조회~종례 자동
    if (!ps.length) return [];
    if (main.type === "지각") return [ps[ps.length - 1]];        // 조회~X 자동
    if (main.type === "조퇴") return [ps[0]];                    // X~종례 자동
    return ps.slice();                                           // 결과: 칸마다
  }

  function orderPeriods(ps, maxp) {
    var o = slotOrder(maxp);
    return ps.map(function (p) { return normPeriod(p, maxp); })
      .sort(function (a, b) { return o.indexOf(a) - o.indexOf(b); });
  }

  function planStudentDay(recs, maxp) {
    var flags = [], parsed = recs.map(function (r) {
      var t = toSlots(r.type, r.periods || [], maxp);
      if (t.warn) flags.push(t.warn);
      return { type: r.type, reason: r.reason, memo: r.memo || "", periods: orderPeriods(r.periods || [], maxp), slots: t.slots };
    });
    var order = slotOrder(maxp), set = {};
    parsed.forEach(function (p) { p.slots.forEach(function (s) { set[s] = 1; }); });
    var all = order.filter(function (s) { return set[s]; });

    var main, abs = parsed.filter(function (p) { return p.type === "결석"; });
    if (abs.length) {
      main = abs[0];
      if (parsed.length > 1) flags.push("결석과 다른 기록이 같은 날 있음 → 확인");
    } else {
      var reasons = {}; parsed.forEach(function (p) { reasons[p.reason] = 1; });
      var pool = parsed;
      if (Object.keys(reasons).length > 1) {
        if (reasons["미인정"]) pool = parsed.filter(function (p) { return p.reason === "미인정"; });
        else flags.push("사유가 서로 다른데 미인정이 없음(" + Object.keys(reasons).sort().join("/") + ") → 확인");
      }
      pool = pool.slice().sort(function (a, b) {
        return (b.slots.length - a.slots.length) || ((PRIORITY_TYPE[a.type] || 9) - (PRIORITY_TYPE[b.type] || 9));
      });
      main = pool[0];
      if (pool.length > 1 && pool[1].slots.length === main.slots.length && pool[1].type === main.type) flags.push("마감 후보가 동률 → 확인");
    }

    var text;
    if (parsed.length === 1) { var s = singleReasonText(parsed[0]); text = s.text; if (s.warn) flags.push(s.warn); }
    else text = parsed.map(function (p) { var m = (p.memo || "").trim(); return describe(p) + (m ? " " + m : ""); }).join(", ");

    return {
      dropdown: (REASON_NEIS[main.reason] || main.reason) + main.type,
      reasonText: text,
      slots: all,
      click: clickSlots(main),
      extraSlots: all.filter(function (s) { return main.slots.indexOf(s) < 0; }),
      records: parsed.map(function (p) { return { type: p.type, reason: p.reason, periods: p.periods, memo: p.memo }; }),
      flags: flags
    };
  }

  /* entries: [{date,no,name,type,reason,periods,memo}] (출석 제외) → [{date, students:[...]}] */
  function build(entries, maxp) {
    var by = {};
    entries.forEach(function (e) {
      if (!e || !e.type || e.type === "출석") return;
      (by[e.date] = by[e.date] || {});
      (by[e.date][e.no] = by[e.date][e.no] || []).push(e);
    });
    return Object.keys(by).sort().map(function (d) {
      var nos = Object.keys(by[d]).sort(function (a, b) { return (+a) - (+b); });
      return {
        date: d,
        students: nos.map(function (no) {
          var p = planStudentDay(by[d][no], maxp);
          p.no = no; p.name = by[d][no][0].name || "";
          return p;
        })
      };
    });
  }

  global.TH_NEIS = { build: build, slotOrder: slotOrder, label: label };
})(window);
