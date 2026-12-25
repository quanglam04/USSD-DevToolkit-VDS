// USSD DevToolkit – panel chạy trên trang CMS (content script).
// Bấm Emulator như người dùng, nghe màn hình trả về qua WebSocket (hook.js), so với mong đợi.
(() => {
  if (window.__ussdAutoTestPanel) return;
  window.__ussdAutoTestPanel = true;

  const K_CASES = 'ussdAutoTest.cases';
  const K_VARS = 'ussdAutoTest.vars';
  const K_SETTINGS = 'ussdAutoTest.settings';
  const K_COMPARE = 'ussdAutoTest.compare';
  // Số version đọc thẳng từ manifest.json để header luôn đúng bản đang cài
  const APP_VERSION = (() => { try { return chrome.runtime.getManifest().version; } catch (e) { return ''; } })();
  const WAIT_SEC = 90; // chờ màn hình trả về tối đa (giây), mặc định; đổi được ở Cấu hình theo môi trường
  const KEY_DELAY_MS = 40;
  const GLOBAL_BAD = ['System is under maintenance', 'Timeout Error', 'Muda umekwisha'];
  const HOST = location.host;

  // ---------- Lưu trữ: bộ nhớ extension + localStorage của trang (dự phòng khi Firefox gỡ add-on tạm) ----------
  const store = {
    async get(key, fallback) {
      let v;
      try { v = (await chrome.storage.local.get(key))[key]; } catch (e) { /* */ }
      if (v === undefined) {
        try { const raw = localStorage.getItem(key); if (raw) v = JSON.parse(raw); } catch (e) { /* */ }
      }
      return v === undefined ? fallback : v;
    },
    async set(key, value) {
      try { await chrome.storage.local.set({ [key]: value }); } catch (e) { /* */ }
      try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* */ }
    },
  };

  // ---------- Nghe WebSocket (dữ liệu do hook.js gửi sang) ----------
  const screenListeners = new Set();
  let wsFrames = 0;
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source === window && d && d.__ussdAutoTestRaw) { wsFrames++; return; }
    if (ev.source !== window || !d || !d.__ussdAutoTest) return;
    if (d.dir === 'in' && d.frame.command === 'MESSAGE') {
      let obj = null;
      try { obj = JSON.parse(d.frame.body.replace(/\0+$/, '')); } catch (e) { return; }
      if (obj && typeof obj.ussd_string === 'string') {
        for (const fn of [...screenListeners]) fn({ text: obj.ussd_string, raw: obj, t: d.t });
      }
    }
  });

  // Các lần chờ đang treo, để nút Dừng huỷ được ngay
  const pendingWaits = new Set();
  const ABORTED = { aborted: true };

  // Chờ màn hình mới: ưu tiên message WebSocket; dự phòng theo dõi khung màn hình của Emulator đổi chữ
  function waitScreen(timeoutMs, screenEl) {
    return new Promise((resolve) => {
      const before = screenEl ? screenEl.value : null;
      let poll = null;
      const done = (v) => {
        clearTimeout(timer); clearInterval(poll);
        screenListeners.delete(fn); pendingWaits.delete(cancel); resolve(v);
      };
      const timer = setTimeout(() => done(null), timeoutMs);
      function fn(s) { done(s); }
      function cancel() { done(ABORTED); }
      screenListeners.add(fn);
      pendingWaits.add(cancel);
      if (screenEl) {
        poll = setInterval(() => {
          const v = screenEl.value;
          if (v && v !== before) setTimeout(() => done({ text: screenEl.value, source: 'dom' }), 150);
        }, 150);
      }
    });
  }

  function cancelAllWaits() {
    for (const c of [...pendingWaits]) c();
  }

  // ---------- Tìm Emulator trên trang ----------
  const visible = (el) => !!(el && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
  const textOf = (el) => (el.innerText || el.textContent || '').trim();

  function findLeafByText(root, text) {
    const all = [...root.querySelectorAll('button, [role="button"], a, div, span, td, li')];
    const hits = all.filter((el) => visible(el) && textOf(el) === text);
    const leaf = hits.filter((el) => !hits.some((o) => o !== el && el.contains(o)));
    return leaf.find((el) => el.tagName === 'BUTTON') || leaf[0] || null;
  }

  function emulator() {
    const send = findLeafByText(document, 'Send');
    if (!send) return null;
    let root = send.parentElement;
    while (root && !(/New Session/.test(textOf(root)) && root.querySelector('textarea') && root.querySelectorAll('input').length >= 2)) {
      root = root.parentElement;
    }
    if (!root) return null;
    const inputs = [...root.querySelectorAll('input')].filter(visible);
    return {
      root,
      send,
      newSession: findLeafByText(root, 'New Session'),
      msisdn: inputs[0] || null,
      transId: inputs[1] || null,
      dial: inputs.length >= 3 ? inputs[inputs.length - 1] : null,
      screen: [...root.querySelectorAll('textarea')].find(visible) || null,
    };
  }

  function setValue(el, v) {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Bộ đếm "đang chờ 35s / 90s" trên thanh chạy và màn Kết quả: chỉ đổi chữ, không vẽ lại cả panel
  let waitTicker = null;
  const waitLabel = () => `đang chờ màn hình ${Math.floor((Date.now() - lastSentAt) / 1000)}s / ${limits().waitSec}s`;
  function startWaitTicker() {
    stopWaitTicker();
    waitTicker = setInterval(() => shadow.querySelectorAll('[data-wait]').forEach((el) => { el.textContent = waitLabel(); }), 1000);
  }
  function stopWaitTicker() { clearInterval(waitTicker); waitTicker = null; shadow.querySelectorAll('[data-wait]').forEach((el) => { el.textContent = ''; }); }

  let lastSentAt = 0;
  async function typeAndSend(emu, input) {
    if (!emu.dial) throw new Error('Không tìm thấy ô nhập phím trên Emulator');
    // Ô nhập đã có sẵn đúng giá trị (vd New Session tự điền *2309*01#) thì bấm Send luôn, không xoá rồi gõ lại
    const prefilled = emu.dial.value.trim() === input;
    if (!prefilled) setValue(emu.dial, '');
    for (const ch of prefilled ? '' : input) {
      const key = findLeafByText(emu.root, ch);
      if (abortRun) return ABORTED;
      if (key) { key.click(); await sleep(limits().keyDelay); }
    }
    if (emu.dial.value !== input) setValue(emu.dial, input);
    await sleep(limits().keyDelay); // nghỉ sau khi nhập xong rồi mới bấm Send
    if (abortRun) return ABORTED;
    const wait = waitScreen(limits().waitSec * 1000, emu.screen);
    lastSentAt = Date.now(); // tính thời gian phản hồi từ lúc bấm Send, không tính thời gian gõ phím
    startWaitTicker();
    emu.send.click();
    return wait.finally(stopWaitTicker);
  }

  // ---------- Cấu hình (biến theo từng môi trường) ----------
  // Một bảng biến duy nhất cho mỗi môi trường. #MSISDN tự điền vào Emulator, #PIN... dùng trong các bước.
  let allVars = {};
  const envVars = () => allVars[HOST] || [];
  const VAR_RE = /#([A-Z][A-Z0-9_]*)/g;
  const findVar = (name) => envVars().find((x) => x.name === name) || null;

  function resolveVars(str) {
    return String(str || '').replace(VAR_RE, (m, name) => {
      const v = findVar(name);
      if (!v || v.value === '') throw new Error(`Chưa khai báo giá trị cho #${name} trong tab Cấu hình (${HOST})`);
      return v.value;
    });
  }

  // Khi Record: nếu tester gõ đúng giá trị của một biến bí mật (vd PIN) thì ghi thành #TÊN
  function maskWithVars(input) {
    const v = envVars().find((x) => x.secret && x.value && x.value === input);
    return v ? `#${v.name}` : input;
  }

  // ---------- Placeholder & so sánh ----------
  const PH = {
    '{số}': '-?(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\\.[0-9]+)?',
    '{chữ}': '\\S+',
    '{bất kỳ}': '[^\\n]*',
  };
  const PH_SPLIT = /(\{số\}|\{chữ\}|\{bất kỳ\})/;
  const hasPH = (s) => PH_SPLIT.test(s || '');
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const phToRegex = (s) => String(s).split(PH_SPLIT).map((p) => PH[p] || escRe(p)).join('');
  // Kiểu regex: giữ nguyên regex người dùng viết, chỉ thay placeholder
  const phInRegex = (s) => String(s).split(PH_SPLIT).map((p) => PH[p] || p).join('');

  const norm = (s) => String(s || '').replace(/\r\n/g, '\n').split('\n').map((l) => l.trimEnd()).join('\n').trim();

  function matchText(expect, actual, mode) {
    const a = norm(actual);
    const e = norm(expect);
    switch (mode) {
      case 'equals': return hasPH(e) ? new RegExp('^' + phToRegex(e) + '$').test(a) : a === e;
      case 'not_contains': return hasPH(e) ? !new RegExp(phToRegex(e)).test(a) : !a.includes(e);
      case 'regex': try { return new RegExp(phInRegex(norm(expect)), 'm').test(a); } catch (_) { return false; }
      case 'any': return true;
      default: return hasPH(e) ? new RegExp(phToRegex(e)).test(a) : a.includes(e);
    }
  }

  // Luật chung: tự kiểm tra ở mọi bước, không cần khai báo
  function globalRules(a, e) {
    // Vượt giới hạn ký tự: chuỗi dài hơn ngưỡng, hoặc đã bị cắt (kết thúc bằng "..." / dòng cuối "#. ...")
    const truncated = /(\.\.\.|…)\s*$/.test(a) && !/(\.\.\.|…)\s*$/.test(e);
    if (a.length > limits().maxChars || truncated) return 'Luật chung: vượt giới hạn ký tự';
    const bad = GLOBAL_BAD.find((b) => a.includes(b) && !e.includes(b));
    if (bad) return `Luật chung: màn hình chứa "${bad}"`;
    if (a === 'Success' && e !== 'Success') return 'Luật chung: màn hình chỉ có "Success"';
    const unresolved = a.match(/#[A-Z][A-Z0-9_]{2,}/);
    if (unresolved && !e.includes(unresolved[0])) return `Luật chung: biến chưa được thay giá trị "${unresolved[0]}"`;
    if (a.includes("''") && !e.includes("''")) return "Luật chung: dấu nháy bị nhân đôi ('')";
    const enc = a.match(/\uFEFF|ï»¿|Ã.|Â./);
    if (enc && !e.includes(enc[0])) return `Luật chung: lỗi font/encoding ("${enc[0] === '\uFEFF' ? 'BOM' : enc[0]}")`;
    // Số có dấu phẩy sai định dạng, vd "11,,951", "1,23", "12,3456"
    const badNum = (a.match(/\d[\d,]*\d/g) || []).find((t) => t.includes(',') && !/^\d{1,3}(,\d{3})+$/.test(t));
    // Số sai định dạng không bao giờ là cố ý: báo sai kể cả khi mong đợi ghi đúng chuỗi đó (vd ghi lại bằng Record lúc đang lỗi)
    if (badNum) return `Luật chung: số sai định dạng ("${badNum}")`;
    const opts = a.split('\n').map((l) => l.match(/^\s*\d+\s*\.\s*(.+)$/)).filter(Boolean).map((m) => m[1].trim().toLowerCase());
    const dup = opts.find((o, k) => opts.indexOf(o) !== k);
    if (dup) {
      const eopts = e.split('\n').map((l) => l.match(/^\s*\d+\s*\.\s*(.+)$/)).filter(Boolean).map((m) => m[1].trim().toLowerCase());
      if (eopts.filter((o) => o === dup).length < 2) return `Luật chung: menu có lựa chọn trùng nhau ("${dup}")`;
    }
    return '';
  }

  function check(step, actual) {
    const a = norm(actual);
    const e = norm(step.expect);
    let ok = matchText(step.expect, actual, step.mode);
    let note = '';
    if (ok) {
      note = globalRules(a, e);
      if (note) ok = false;
    }
    return { ok, note };
  }

  // Đánh dấu từng dòng thực tế khác mong đợi (chỉ áp dụng cho "khớp chính xác")
  function diffLines(expect, actual, mode) {
    const el = norm(expect).split('\n');
    const al = norm(actual).split('\n');
    const lineOk = (e, a) => {
      if (e === undefined) return false;
      try {
        if (mode === 'regex') return new RegExp('^' + phInRegex(e) + '$').test(a);
        return hasPH(e) ? new RegExp('^' + phToRegex(e) + '$').test(a) : e === a;
      } catch (_) { return e === a; }
    };
    const rows = al.map((a, i) => ({ text: a, bad: !lineOk(el[i], a) }));
    for (let i = al.length; i < el.length; i++) rows.push({ text: `(thiếu dòng: ${el[i]})`, bad: true });
    return rows;
  }

  // Record: đổi số liệu thay đổi thành {số}, giữ nguyên số thứ tự menu ("1. ...")
  function numbersToPH(text) {
    return String(text).split('\n').map((line) => {
      const m = line.match(/^(\s*\d+\.\s?)(.*)$/);
      const prefix = m ? m[1] : '';
      const rest = m ? m[2] : line;
      return prefix + rest.replace(/(?<![\w.,])-?\d[\d,]*(?:\.\d+)?(?![\w])/g,
        (tok) => (tok.replace(/\D/g, '').length >= 2 || tok.includes(',')) ? '{số}' : tok);
    }).join('\n');
  }

  // ---------- Chạy ----------
  let settings = { continueOnFail: false, recordNumbers: true, collapsed: {}, limits: {} };
  // Ngưỡng theo môi trường: thời gian phản hồi (giây) và số ký tự tối đa mỗi màn hình
  const limits = () => ({ slowSec: 5, maxChars: 182, keyDelay: KEY_DELAY_MS, waitSec: WAIT_SEC, ...(settings.limits[HOST] || {}) });
  let abortRun = false;

  async function runCase(tc, onStep) {
    const emu = emulator();
    if (!emu) throw new Error('Không thấy Emulator. Hãy mở khung Emulator trên CMS trước.');
    const mv = findVar('MSISDN');
    const msisdn = mv && mv.value ? mv.value : ''; // trống thì giữ nguyên số trên Emulator
    const inputs = tc.steps.map((s) => resolveVars(s.input)); // báo lỗi biến trước khi bấm
    if (msisdn && emu.msisdn) setValue(emu.msisdn, msisdn);
    if (emu.newSession) { emu.newSession.click(); await sleep(600); }
    if (abortRun) throw new Error('Đã dừng chạy.');
    const results = [];
    const startedAt = new Date();
    for (let i = 0; i < tc.steps.length; i++) {
      if (abortRun) throw new Error('Đã dừng chạy.');
      const step = tc.steps[i];
      const s = await typeAndSend(emu, inputs[i]);
      const respMs = Date.now() - lastSentAt;
      if (abortRun || s === ABORTED) throw new Error('Đã dừng chạy.');
      const actual = s ? s.text : null;
      const r = actual === null
        ? { ok: false, note: `Không nhận được màn hình sau ${limits().waitSec}s (đã nghe ${wsFrames} frame WebSocket${wsFrames ? '' : ' – hãy F5 trang sau khi cài/reload extension'}). Nếu API cần lâu hơn, tăng "Thời gian chờ màn hình tối đa" ở ⋯ → Cấu hình.` }
        : check(step, actual);
      const ms = respMs;
      const L = limits();
      const warn = actual !== null && ms > L.slowSec * 1000 ? `Phản hồi chậm: ${(ms / 1000).toFixed(1)}s (ngưỡng ${L.slowSec}s)` : '';
      results.push({ index: i + 1, input: step.input, expect: step.expect, mode: step.mode, actual, ms, warn, open: !r.ok, ...r });
      onStep && onStep(results);
      if (!r.ok && (!settings.continueOnFail || actual === null)) break;
    }
    const em2 = emulator();
    return {
      caseId: tc.id,
      caseName: tc.name,
      jira: tc.jira || '',
      msisdn: (em2 && em2.msisdn && em2.msisdn.value) || msisdn,
      transId: (em2 && em2.transId && em2.transId.value) || '',
      startedAt,
      results,
      passed: results.length === tc.steps.length && results.every((r) => r.ok),
    };
  }

  // ---------- Ghi lại (Record) ----------
  let recording = null;
  document.addEventListener('click', (ev) => {
    if (!recording) return;
    const emu = emulator();
    if (!emu || !emu.send.contains(ev.target)) return;
    const input = maskWithVars(emu.dial ? emu.dial.value : '');
    waitScreen(limits().waitSec * 1000, emu.screen).then((s) => {
      if (!recording) return;
      const raw = s ? s.text : '';
      recording.steps.push({ input, expect: settings.recordNumbers ? numbersToPH(raw) : raw, mode: 'equals' });
      render();
    });
  }, true);

  // ---------- Copy bug (format Jira) ----------
  function optionLabel(prevScreen, input) {
    if (!prevScreen) return null;
    for (const line of String(prevScreen).split(/\r?\n/)) {
      const l = line.trim();
      if (l.startsWith(input + '.') || l.startsWith(input + ' .')) return l.replace(/^(\S+?)\.\s*/, '$1. ');
    }
    return null;
  }

  function stepLine(results, i) {
    const r = results[i];
    if (i === 0) return `Quay ${r.input}`;
    const label = optionLabel(results[i - 1].actual, r.input);
    return label ? `Chọn ${label}` : `Nhập ${r.input}`;
  }

  function bugText(run) {
    const fail = run.results.find((r) => !r.ok);
    const lines = [];
    const lineOf = [];
    run.results.forEach((r, i) => {
      const text = stepLine(run.results, i);
      const isBack = i > 0 && r.input === '#' && /Back|Rudi|Nyuma/i.test(text);
      if (isBack && lines.length) lines[lines.length - 1] += ' >> Back';
      else lines.push(text);
      lineOf[i] = lines.length;
    });
    let expected = '';
    if (fail) {
      if (fail.mode === 'not_contains') expected = `Không chứa: ${fail.expect}`;
      else if (fail.mode === 'regex') expected = `Khớp mẫu: ${fail.expect}`;
      else expected = fail.expect;
    }
    const actual = fail ? (fail.actual === null ? '(không có phản hồi)' : fail.actual) : '';
    return [
      `Acc: ${run.msisdn}`,
      `Link: ${location.href}`,
      '',
      'Step:',
      lines.map((t, i) => `${i + 1}. ${t}`).join('\n'),
      '',
      'Actual:',
      `${fail ? lineOf[fail.index - 1] : ''}. ${actual}`,
      fail && fail.note ? `(${fail.note})` : null,
      '',
      'Expected:',
      expected,
    ].filter((l) => l !== null).join('\n');
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    } catch (e) { /* thử cách khác */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  // ---------- Giao diện ----------
  const host = document.createElement('div');
  host.id = 'ussd-autotest-host';
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
  <style>
    :host { all: initial; }
    * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    .fab { position: fixed; left: 16px; bottom: 16px; z-index: 2147483646; background: #e8590c; color: #fff;
      border: 0; border-radius: 22px; padding: 10px 18px; font-size: 14px; font-weight: 600; cursor: pointer;
      box-shadow: 0 4px 14px rgba(232,89,12,.35); transition: transform .12s, box-shadow .12s; display: flex; align-items: center; gap: 8px; }
    .fab:hover { transform: translateY(-1px); box-shadow: 0 6px 18px rgba(232,89,12,.45); }
    .fab .dot { width: 9px; height: 9px; border-radius: 50%; background: #fff; display: none; }
    .fab.pass .dot { display: inline-block; background: #4ade80; }
    .fab.fail .dot { display: inline-block; background: #fecaca; box-shadow: 0 0 0 2px #dc2626 inset; }
    .fab.running .dot { display: inline-block; background: #fde68a; }
    .panel { position: fixed; left: 16px; top: 80px; width: 600px; height: 82vh; min-width: 380px; min-height: 300px;
      max-width: calc(100vw - 8px); max-height: calc(100vh - 8px); resize: both;
      z-index: 2147483647; background: #fff; color: #1f2328; border: 1px solid #e5e7eb; border-radius: 12px;
      box-shadow: 0 12px 32px rgba(0,0,0,.22); display: flex; flex-direction: column; overflow: hidden; font-size: 13px; }
    .panel[hidden] { display: none; }
    .hd { cursor: move; display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid #fde3cf;
      background: linear-gradient(90deg, #fff4e6, #fffaf5); }
    .hd b { flex: 1; font-size: 14px; color: #9a3412; }
    .hd .ver { font-size: 11px; font-weight: 600; color: #c2410c; background: #fff; border: 1px solid #fed7aa; padding: 1px 6px; border-radius: 8px; margin-left: 4px; vertical-align: 1px; }
    .env { font-size: 11px; background: #fff; border: 1px solid #fed7aa; color: #9a3412; padding: 2px 8px; border-radius: 10px; }
    .body { flex: 1; overflow: auto; padding: 12px; position: relative; background: #fcfcfd; }
    .row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 8px; }
    button.b { border: 1px solid #d0d7de; background: #fff; border-radius: 6px; padding: 5px 11px; cursor: pointer; font-size: 12px; color: #1f2328;
      transition: background .12s, border-color .12s, transform .05s; }
    button.b:hover { background: #f3f4f6; border-color: #b6bec8; }
    button.b:active { transform: translateY(1px); }
    button.b:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible { outline: 2px solid #93c5fd; outline-offset: 1px; }
    button.b:disabled { opacity: .5; cursor: not-allowed; }
    button.p { background: #2563eb; border-color: #2563eb; color: #fff; }
    button.p:hover { background: #1d4ed8; border-color: #1d4ed8; }
    button.r { background: #dc2626; border-color: #dc2626; color: #fff; }
    button.r:hover { background: #b91c1c; border-color: #b91c1c; }
    button.g { background: #f0fdf4; border-color: #86efac; color: #166534; }
    button.g:hover { background: #dcfce7; }
    .case { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 9px 11px; margin-bottom: 8px; transition: border-color .12s, box-shadow .12s; }
    .case.click { cursor: pointer; }
    .case.click:hover { border-color: #93c5fd; box-shadow: 0 2px 8px rgba(37,99,235,.08); }
    .case.pass { border-left: 4px solid #16a34a; }
    .case.fail { border-left: 4px solid #dc2626; }
    .case.running { border-left: 4px solid #f59e0b; }
    .case.stopped { border-left: 4px solid #9ca3af; opacity: .85; }
    .chip.stop, .st.stop { background: #f3f4f6; color: #4b5563; }
    .cnote { font-size: 12px; color: #4b5563; margin: 2px 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    textarea.f.note-in { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; min-height: 44px; }
    .case .t { font-weight: 600; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .tag { font-size: 11px; font-weight: 500; padding: 1px 7px; border-radius: 10px; background: #eef2ff; color: #3730a3; text-decoration: none; }
    a.tag:hover { background: #e0e7ff; text-decoration: underline; }
    .st { font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 10px; }
    .st.pass { background: #dcfce7; color: #166534; }
    .st.fail { background: #fee2e2; color: #991b1b; }
    .grp { display: flex; align-items: center; gap: 6px; font-weight: 600; color: #9a3412; font-size: 12px; margin: 12px 0 6px;
      padding: 6px 8px; border-radius: 8px; background: #fff7ed; border: 1px solid #fde3cf; cursor: pointer; user-select: none; transition: background .12s; }
    .grp:hover { background: #ffedd5; }
    .fbody { margin-left: 10px; padding-left: 10px; border-left: 2px solid #fde3cf; }
    .folder.lv1 > .grp { background: #fffbf7; font-size: 12px; }
    .folder.lv2 > .grp, .folder.lv3 > .grp { background: #fff; font-size: 12px; }
    .grp input.rn { padding: 3px 6px; }
    .folder.lv1 .gname, .folder.lv2 .gname, .folder.lv3 .gname { text-transform: none; letter-spacing: 0; }
    .grp .gname { text-transform: uppercase; letter-spacing: .04em; }
    .grp .caret { display: inline-block; transition: transform .15s; color: #c2410c; font-size: 11px; }
    .grp .caret.open { transform: rotate(90deg); }

    button.b.sm { padding: 3px 9px; font-size: 11px; }
    .hd button { cursor: pointer; }
    .runbar { position: sticky; top: -12px; z-index: 3; margin: -12px -12px 10px; padding: 8px 12px; display: flex; align-items: center; gap: 8px;
      background: #fffbeb; border-bottom: 1px solid #fde68a; }
    .runbar.done-pass { background: #f0fdf4; border-color: #bbf7d0; }
    .runbar.done-fail { background: #fef2f2; border-color: #fecaca; }
    .case.is-running { border-color: #f59e0b; box-shadow: 0 0 0 2px #fde68a; }
    .st.click { cursor: pointer; }
    .st.click:hover { text-decoration: underline; }
    .saved { font-size: 11px; color: #16a34a; margin-left: auto; transition: opacity .3s; }
    .kbd { font-size: 11px; color: #6b7280; }
    .body.anim > * { animation: fadein .12s ease-out; }
    @keyframes fadein { from { opacity: .4; } to { opacity: 1; } }
    .muted { color: #6b7280; font-size: 12px; }
    input.f, select.f, textarea.f { width: 100%; border: 1px solid #d0d7de; border-radius: 6px; padding: 6px 8px; font-size: 12px; color: #1f2328; background: #fff; transition: border-color .12s; }
    input.f:focus, select.f:focus, textarea.f:focus { border-color: #60a5fa; outline: none; }
    textarea.f { font-family: ui-monospace, Menlo, Consolas, monospace; min-height: 56px; resize: vertical; }
    label { display: block; font-size: 12px; color: #6b7280; margin: 6px 0 3px; }
    label.inline { display: inline-flex; align-items: center; gap: 4px; margin: 0; cursor: pointer; }
    .step { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 8px; margin-bottom: 8px; }
    .step .sh { display: flex; gap: 6px; align-items: center; margin-bottom: 6px; }
    .step .sh input { width: 160px; }
    .res { border-left: 4px solid #16a34a; background: #f0fdf4; padding: 6px 8px; margin-top: 6px; border-radius: 6px; }
    .res.bad { border-color: #dc2626; background: #fef2f2; }
    .res.warn { border-color: #f59e0b; background: #fffbeb; }
    .res .rh { display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; }
    .res .rh .chev { margin-left: auto; color: #9ca3af; font-size: 11px; }
    .res .rd { margin-top: 4px; }
    .note { color: #991b1b; font-size: 12px; margin-top: 2px; }
    .note.w { color: #92400e; }
    pre { margin: 4px 0 0; white-space: pre-wrap; word-break: break-word; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; background: #fff; border: 1px solid #eef0f3; border-radius: 6px; padding: 6px 8px; }
    pre span { display: block; font-family: ui-monospace, Menlo, Consolas, monospace; }
    pre .bad { background: #fecaca; border-radius: 3px; }
    .rec { color: #dc2626; font-weight: 600; }
    .sum { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
    .chip { font-size: 12px; font-weight: 600; padding: 3px 10px; border-radius: 12px; }
    .chip.pass { background: #dcfce7; color: #166534; }
    .chip.fail { background: #fee2e2; color: #991b1b; }
    .chip.run { background: #fef3c7; color: #92400e; }
    .toast { position: sticky; top: 0; z-index: 2; background: #16a34a; color: #fff; padding: 7px 10px; border-radius: 6px; margin-bottom: 8px; font-size: 12px; box-shadow: 0 2px 8px rgba(0,0,0,.12); }
    .err { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; padding: 6px 10px; border-radius: 6px; margin-bottom: 8px; }
    .modal { position: absolute; inset: 0; background: rgba(0,0,0,.35); display: flex; align-items: center; justify-content: center; padding: 16px; }
    .modal .box { background: #fff; border-radius: 10px; padding: 12px; width: 100%; }
    .modal textarea { width: 100%; height: 300px; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
    table.v { width: 100%; border-collapse: collapse; }
    table.v td { padding: 3px; vertical-align: middle; }
    ol.help { padding-left: 18px; margin: 0; line-height: 1.6; }
    ol.help li { margin-bottom: 4px; }
    .schip { position: fixed; left: 16px; bottom: 62px; z-index: 2147483646; display: flex; align-items: center; gap: 2px;
      background: #EEEDFE; color: #3C3489; border: 1px solid #AFA9EC; border-radius: 14px; font-size: 12px; box-shadow: 0 2px 8px rgba(83,74,183,.18); }
    .schip[hidden], .hchip[hidden] { display: none; }
    .schip button, .hchip button { border: 0; background: transparent; color: inherit; cursor: pointer; font-size: 12px; padding: 5px 8px; border-radius: 12px; }
    .schip button:hover, .hchip button:hover { background: #CECBF6; }
    .hchip { display: flex; align-items: center; background: #EEEDFE; color: #3C3489; border: 1px solid #AFA9EC; border-radius: 12px; font-size: 11px; max-width: 220px; }
    .hchip .qn { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 2px 4px 2px 8px; }
    .hchip button { padding: 2px 7px; font-size: 11px; }
    .vsum { padding: 6px 10px; border-radius: 6px; font-size: 12px; font-weight: 600; margin: 8px 0; background: #EEEDFE; color: #3C3489; }
    .vsum.warn { background: #fffbeb; color: #92400e; border: 1px solid #fde68a; }
    .vsec { font-size: 12px; font-weight: 600; color: #4b5563; margin: 12px 0 4px; padding-bottom: 3px; border-bottom: 1px solid #eef0f3; }
    .vrow { display: flex; gap: 8px; align-items: baseline; padding: 5px 8px; border-radius: 6px; cursor: pointer; border: 1px solid transparent; }
    .vrow:hover { background: #f5f5ff; border-color: #e0defc; }
    .vrow.cur { background: #EEEDFE; border-color: #AFA9EC; }
    .vrow .vid { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11px; color: #534AB7; min-width: 44px; font-weight: 600; }
    .vrow .vsn { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11px; color: #1f2328; white-space: pre-wrap; word-break: break-all; }
    .vrow .vsn mark { background: #fde68a; color: inherit; border-radius: 2px; }
    .vnav { display: flex; align-items: center; gap: 6px; }
    .vlink { color: #534AB7; cursor: pointer; text-decoration: underline; background: none; border: 0; padding: 0; font: inherit; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 12px; }
    button.findvar { margin-left: 6px; }
    .slots { display: grid; grid-template-columns: minmax(0,1fr) auto minmax(0,1fr); gap: 8px; align-items: stretch; }
    .slot { background: #fff; border: 1px solid #e5e7eb; border-radius: 10px; padding: 9px 10px; display: flex; flex-direction: column; gap: 3px; min-height: 108px; }
    .slot.filled { border-color: #c7d2fe; background: #fafaff; }
    .slot .sl { font-size: 11px; font-weight: 700; letter-spacing: .05em; color: #6b7280; }
    .slot .sn { font-weight: 600; word-break: break-word; }
    .slot .sm2 { font-size: 11px; color: #6b7280; }
    .slot .sb { margin-top: auto; display: flex; gap: 6px; flex-wrap: wrap; padding-top: 6px; }
    .swap { align-self: center; }
    .dsum { padding: 7px 10px; border-radius: 6px; font-size: 12px; font-weight: 600; margin: 10px 0 8px; background: #fffbeb; color: #92400e; border: 1px solid #fde68a; }
    .dsum.same { background: #f0fdf4; color: #166534; border-color: #bbf7d0; }
    .dk { font-size: 11px; font-weight: 600; padding: 1px 7px; border-radius: 10px; }
    .dk.added { background: #dcfce7; color: #166534; } .dk.changed { background: #fef3c7; color: #92400e; }
    .dk.removed { background: #fee2e2; color: #991b1b; } .dk.edge { background: #ede9fe; color: #5b21b6; }
    .drow { border: 1px solid #eef0f3; border-radius: 8px; margin-bottom: 6px; background: #fff; }
    .drow.cur { border-color: #a5b4fc; box-shadow: 0 0 0 2px #e0e7ff; }
    .drow .dh { display: flex; gap: 8px; align-items: baseline; padding: 6px 8px; cursor: pointer; }
    .drow .dh .vid { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11px; font-weight: 600; color: #374151; min-width: 46px; }
    .drow .dh .dt { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11px; color: #4b5563; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; }
    .drow .dd { padding: 0 8px 8px; }
    .dk.lv-error { background: #fee2e2; color: #991b1b; } .dk.lv-warn { background: #fef3c7; color: #92400e; } .dk.lv-info { background: #dbeafe; color: #1e40af; }
    .drow .dh .lt { font-size: 12px; color: #1f2328; flex: 1; }
    .drow .ldet { padding: 0 8px 7px; font-size: 11px; color: #6b7280; line-height: 1.45; }
    .drow.lgo { cursor: pointer; } .drow.lgo:hover { border-color: #c7d2fe; background: #fafbff; }
    .lgrp { display: flex; align-items: center; gap: 7px; margin: 10px 0 6px; padding: 6px 8px; border-radius: 6px; background: #f6f7f9;
      font-size: 12px; font-weight: 600; color: #374151; cursor: pointer; user-select: none; }
    .lgrp:hover { background: #eef0f3; }
    .lgrp .caret { display: inline-block; transition: transform .15s; color: #6b7280; font-size: 11px; }
    .lgrp .caret.open { transform: rotate(90deg); }
    .lgrp .gn { flex: 1; }
    .lgrp .gc { display: flex; gap: 4px; }
    .lgrp .lbar { width: 3px; align-self: stretch; border-radius: 2px; }
    .lgrp .lbar.lv-error { background: #dc2626; } .lgrp .lbar.lv-warn { background: #d97706; } .lgrp .lbar.lv-info { background: #2563eb; }
    .lgbody { margin-left: 6px; }
    .ld { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11px; white-space: pre-wrap; word-break: break-all; border: 1px solid #eef0f3; border-radius: 6px; overflow: hidden; }
    .ld div { padding: 1px 6px; }
    .ld .a { background: #dcfce7; color: #14532d; } .ld .r { background: #fee2e2; color: #7f1d1d; text-decoration: line-through; } .ld .c { color: #6b7280; }
    .maybe { font-size: 11px; color: #6d28d9; margin-top: 4px; }
    code { background: #f3f4f6; padding: 0 4px; border-radius: 4px; font-family: ui-monospace, Menlo, Consolas, monospace; }
    /* Tab công cụ, thanh trên (cố định) và thanh dưới (cố định) của từng màn */
    .tabs { display: flex; gap: 2px; padding: 6px 10px 0; background: #fff; border-bottom: 1px solid #e5e7eb; }
    .tabs button { border: 0; background: transparent; padding: 6px 12px 7px; font-size: 12px; font-weight: 600; color: #6b7280; cursor: pointer;
      border-bottom: 2px solid transparent; margin-bottom: -1px; border-radius: 6px 6px 0 0; }
    .tabs button:hover { color: #1f2328; background: #f6f7f9; }
    .tabs button.on { color: #c2410c; border-bottom-color: #e8590c; }
    .tabs .tdot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #7F77DD; margin-left: 5px; vertical-align: 2px; }
    .sub { padding: 8px 12px; background: #fff; border-bottom: 1px solid #eef0f3; display: flex; flex-direction: column; gap: 6px; }
    .sub:empty { display: none; }
    .sub .row { margin-bottom: 0; }
    .sub .ttl { font-weight: 600; font-size: 13px; color: #1f2328; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
    .sub .sp { margin-left: auto; }
    button.b.back { padding: 4px 9px; }
    button.b.q { width: 26px; padding: 3px 0; border-radius: 13px; font-weight: 600; color: #6b7280; }
    button.b.q.on { background: #eef2ff; border-color: #a5b4fc; color: #3730a3; }
    .foot { padding: 8px 12px; background: #fff; border-top: 1px solid #eef0f3; display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
    .foot[hidden] { display: none; }
    .helpbox { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px 10px 8px 26px; margin-bottom: 10px; }
    .helpbox ol, .helpbox ul { margin: 0; padding: 0; line-height: 1.55; }
    .helpbox li { margin-bottom: 3px; }
    .hsec { font-weight: 600; color: #9a3412; margin: 12px 0 4px; }
    .hsec:first-child { margin-top: 0; }
    .menu { position: relative; }
    .menu .pop { position: absolute; right: 0; top: calc(100% + 4px); z-index: 10; background: #fff; border: 1px solid #e5e7eb; border-radius: 8px;
      box-shadow: 0 8px 20px rgba(0,0,0,.14); padding: 4px; min-width: 170px; display: flex; flex-direction: column; }
    .menu .pop[hidden] { display: none; }
    .menu .pop button { border: 0; background: transparent; text-align: left; padding: 7px 10px; font-size: 12px; border-radius: 6px; cursor: pointer; color: #1f2328; }
    .menu .pop button:hover { background: #f3f4f6; }
    .recent { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 6px; }
    .recent button { border: 1px solid #e0defc; background: #f8f7ff; color: #3C3489; border-radius: 12px; padding: 3px 10px; font-size: 11px; cursor: pointer;
      font-family: ui-monospace, Menlo, Consolas, monospace; }
    .recent button:hover { background: #EEEDFE; border-color: #AFA9EC; }
    .recent button .rk { font-family: system-ui, sans-serif; color: #6b7280; margin-left: 4px; }
  </style>
  <button class="fab" id="fab"><span class="dot"></span>DevToolkit</button>
  <div class="schip" id="schip" hidden><button id="schipOpen" title="Mở kết quả tìm"></button><button id="schipOff" title="Tắt tìm (Esc)" aria-label="Tắt tìm">✕</button></div>
  <div class="panel" id="panel" hidden>
    <div class="hd"><b>USSD DevToolkit${APP_VERSION ? ` <span class="ver">v${APP_VERSION}</span>` : ''}</b><span class="hchip" id="hchip" hidden><span class="qn" id="hchipQ"></span><button id="hchipOff" title="Tắt tìm (Esc)" aria-label="Tắt tìm">✕</button></span><span class="env">${HOST}</span><button class="b sm" id="resetPos" title="Đưa panel về vị trí và kích thước mặc định">Đặt lại</button><button class="b" id="close" title="Thu nhỏ">–</button></div>
    <nav class="tabs" id="tabs">
      <button data-tab="tc">Test case</button>
      <button data-tab="search" title="Tìm biến hoặc chuỗi trong kịch bản đang mở (Ctrl+Shift+F)">Tìm</button>
      <button data-tab="compare" title="So sánh hai lần chụp kịch bản">So sánh</button>
      <button data-tab="lint" title="Soát lỗi kịch bản đang mở: node cụt, thiếu nhánh default, nhãn trùng…">Soát lỗi</button>
    </nav>
    <div class="sub" id="sub"></div>
    <div class="body" id="body"></div>
    <div class="foot" id="foot" hidden></div>
  </div>`;

  const $ = (sel) => shadow.querySelector(sel);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const uid = () => Math.random().toString(36).slice(2, 10);
  const MODES = [['contains', 'chứa'], ['equals', 'khớp chính xác'], ['not_contains', 'không chứa'], ['regex', 'regex'], ['any', 'không kiểm']];
  const modeName = (m) => (MODES.find((x) => x[0] === m) || [m, m])[1];
  const JIRA_BASE = 'https://jira.viettelmoney.vn/browse/';
  const jiraTag = (k) => (k ? `<a class="tag" href="${JIRA_BASE}${encodeURIComponent(k)}" target="_blank" rel="noopener" data-stop>${esc(k)}</a>` : '');
  const statusTag = (c) => {
    if (runInfo && runInfo.currentId === c.id) return '<span class="st" style="background:#fef3c7;color:#92400e">Đang chạy…</span>';
    if (!c.last) return '';
    const has = !!lastRunById[c.id];
    return `<span class="st ${c.last.passed ? 'pass' : 'fail'} ${has ? 'click' : ''}" ${has ? `data-showrun="${c.id}" data-stop` : ''}
      title="${has ? 'Bấm để xem chi tiết · ' : ''}Lần chạy gần nhất: ${esc(new Date(c.last.at).toLocaleString('vi-VN'))}">${c.last.passed ? 'PASS' : 'FAIL'}</span>`;
  };

  let cases = [];
  let view = { name: 'list' };
  let lastRuns = [];
  let search = '';

  // ---------- Tab công cụ, thanh trên / thanh dưới ----------
  // Mỗi màn thuộc một tab. Tab Test case nhớ màn con gần nhất (đang sửa case nào, đang ở Cấu hình…)
  const TAB_OF = { list: 'tc', edit: 'tc', result: 'tc', vars: 'tc', help: 'tc', sample: 'tc', search: 'search', compare: 'compare', lint: 'lint' };
  const tabOf = (v) => TAB_OF[v.name] || 'tc';
  let tcLast = { name: 'list' };
  const helpOpen = {};
  const subEl = $('#sub'), footEl = $('#foot');
  const BACK_BTN = '<button class="b back" id="goBack" title="Về danh sách (Esc)">‹ Danh sách</button>';
  const HELP_BTN = '<button class="b q" id="helpQ" title="Hướng dẫn cho màn này">?</button>';
  function setSub(html) { subEl.innerHTML = html; subEl.dataset.v = view.name; }
  function setFoot(html) { footEl.hidden = !html; footEl.innerHTML = html || ''; }

  // Khung chú thích của màn đang mở, nằm dưới thanh trên. Bật/tắt không vẽ lại màn (giữ chữ đang gõ)
  function updateHelp() {
    const hk = recording && tabOf(view) === 'tc' ? 'list' : view.name;
    const hq = $('#helpQ');
    if (hq) { hq.classList.toggle('on', !!helpOpen[hk]); hq.onclick = () => { helpOpen[hk] = !helpOpen[hk]; updateHelp(); }; }
    let hb = subEl.querySelector(':scope > .helpbox');
    if (hq && helpOpen[hk] && HELP[hk]) {
      if (!hb) { hb = document.createElement('div'); hb.className = 'helpbox'; hb.style.cssText = 'margin:0;max-height:38vh;overflow:auto'; subEl.appendChild(hb); }
      hb.innerHTML = helpList(hk);
    } else if (hb) hb.remove();
  }

  async function goList() {
    if (view.name === 'edit' && leaveEdit) await leaveEdit();
    view = { name: 'list' }; render();
  }
  async function switchTab(t) {
    const cur = tabOf(view);
    if (t === 'search') return openSearch();
    if (t === 'compare') return openCompare();
    if (t === 'lint') return openLint();
    // Bấm lại tab Test case khi đang ở màn con thì về danh sách; từ tab khác sang thì về màn con gần nhất
    if (cur === 'tc') return view.name === 'list' ? undefined : goList();
    view = tcLast.name === 'edit' && !cases.some((c) => c.id === tcLast.id) ? { name: 'list' } : tcLast;
    render();
  }
  shadow.querySelectorAll('#tabs [data-tab]').forEach((b) => b.onclick = () => switchTab(b.dataset.tab));

  // Nhớ tab và màn đang mở để mở lại panel (kể cả sau F5) về đúng chỗ
  let lastViewSaved = '';
  function rememberView() {
    const tcv = ['list', 'edit', 'vars', 'help', 'sample'].includes(tcLast.name) ? { name: tcLast.name, id: tcLast.id } : { name: 'list' };
    const lv = { tab: tabOf(view), tc: tcv };
    const js = JSON.stringify(lv);
    if (js === lastViewSaved) return;
    lastViewSaved = js; settings.lastView = lv; store.set(K_SETTINGS, settings);
  }
  function restoreView() {
    const lv = settings.lastView;
    if (!lv) return;
    lastViewSaved = JSON.stringify(lv);
    const t = lv.tc || { name: 'list' };
    tcLast = t.name === 'edit' && !cases.some((c) => c.id === t.id) ? { name: 'list' } : t;
    if (lv.tab === 'search') { view = { name: 'search' }; vsSend('status'); } else if (lv.tab === 'compare') view = { name: 'compare' };
    else if (lv.tab === 'lint') { view = { name: 'lint' }; lint.tries = 0; lintRun(true); }
    else view = tcLast;
  }

  // Menu ⋯ đóng khi bấm ra ngoài
  shadow.addEventListener('click', (e) => {
    const pop = shadow.querySelector('.menu .pop:not([hidden])');
    if (pop && !e.composedPath().includes(pop.parentElement)) pop.hidden = true;
  });

  $('#fab').onclick = () => { $('#panel').hidden = !$('#panel').hidden; updateChips(); };
  $('#close').onclick = () => { $('#panel').hidden = true; updateChips(); };

  const saveCases = () => store.set(K_CASES, cases);

  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg;
    $('#body').prepend(t);
    setTimeout(() => t.remove(), 2500);
  }

  function errorMsg(msg) {
    const t = document.createElement('div');
    t.className = 'err'; t.textContent = msg;
    $('#body').prepend(t);
  }

  function showText(title, text) {
    const m = document.createElement('div');
    m.className = 'modal';
    m.innerHTML = `<div class="box"><div class="muted" style="margin-bottom:6px">${esc(title)}</div><textarea readonly>${esc(text)}</textarea><div class="row" style="margin:8px 0 0"><button class="b">Đóng</button></div></div>`;
    $('#panel').appendChild(m);
    const ta = m.querySelector('textarea'); ta.focus(); ta.select();
    m.querySelector('button').onclick = () => m.remove();
  }

  // Nhớ vị trí cuộn theo từng màn để không bị nhảy lên đầu khi vẽ lại
  const scrollMem = {};
  let lastViewKey = '';
  let running = false;
  let runInfo = null;          // { total, doneCount, currentId }
  const lastRunById = {};      // kết quả chạy gần nhất của từng case (trong phiên)

  function render() {
    const body = $('#body');
    const key = recording && tabOf(view) === 'tc' ? 'rec' : view.name + ':' + (view.id || view.caseId || '');
    if (lastViewKey) scrollMem[lastViewKey] = body.scrollTop;
    const active = shadow.activeElement;
    const activeSel = active && active.id ? '#' + active.id : null;
    const caret = active && typeof active.selectionStart === 'number' ? active.selectionStart : null;
    const prevKey = lastViewKey;
    body.oninput = null; body.onchange = null;
    body.classList.toggle('anim', key !== prevKey); // chỉ hiệu ứng khi chuyển màn, không nháy khi cập nhật
    if (key !== prevKey) setFoot('');
    renderView(body);
    if (tabOf(view) === 'tc') tcLast = view;
    // Tab đang mở; chấm tím trên tab nào đang tô lên graph
    shadow.querySelectorAll('#tabs [data-tab]').forEach((b) => {
      const t = b.dataset.tab;
      b.classList.toggle('on', t === tabOf(view));
      const lit = (t === 'search' && vs.active) || (t === 'compare' && cmp.shown) || (t === 'lint' && lint.shown);
      const dot = b.querySelector('.tdot');
      if (lit && !dot) b.insertAdjacentHTML('beforeend', '<span class="tdot"></span>'); else if (!lit && dot) dot.remove();
    });
    // Nút ← Danh sách và ? (chú thích của màn đang mở) trên thanh trên
    const gb = $('#goBack'); if (gb) gb.onclick = goList;
    updateHelp();
    rememberView();
    updateChips();
    body.scrollTop = scrollMem[key] || 0;
    lastViewKey = key;
    if (activeSel && key === prevKey) {
      const el = shadow.querySelector(activeSel);
      if (el && el !== active) { el.focus(); if (caret !== null && el.setSelectionRange) try { el.setSelectionRange(caret, caret); } catch (e) { /* */ } }
    }
  }

  function renderView(body) {
    if (recording && tabOf(view) === 'tc') return renderRecording(body);
    ({ list: renderList, edit: renderEdit, result: renderResult, vars: renderVars, help: renderHelp, sample: renderSample, search: renderSearch, compare: renderCompare, lint: renderLint }[view.name] || renderList)(body);
  }

  function renderRecording(body) {
    setSub(`<div class="row"><span class="rec">● Đang ghi</span><span class="muted">${recording.steps.length} bước</span>
      <span class="sp"></span><button class="b p" id="stopRec">Dừng & lưu</button><button class="b" id="cancelRec">Huỷ</button>${HELP_BTN}</div>`);
    body.innerHTML = `
      <div class="row"><span class="muted">Bấm tay trên Emulator như bình thường. Mỗi lần Send sẽ được ghi lại.</span></div>
      <div class="row"><label class="inline"><input type="checkbox" id="recNum" ${settings.recordNumbers ? 'checked' : ''}> Tự đổi số liệu thành {số}</label></div>
      ${recording.steps.map((s, i) => `<div class="step"><b>${i + 1}. ${esc(s.input)}</b><pre>${esc(s.expect)}</pre></div>`).join('') || '<div class="muted">Chưa có bước nào.</div>'}`;
    $('#recNum').onchange = async (e) => { settings.recordNumbers = e.target.checked; await store.set(K_SETTINGS, settings); };
    $('#stopRec').onclick = async () => {
      const tc = { id: uid(), name: 'Case mới (ghi lại)', group: '', jira: '', msisdn: '', steps: recording.steps };
      recording = null;
      cases.push(tc); await saveCases();
      view = { name: 'edit', id: tc.id }; render();
    };
    $('#cancelRec').onclick = () => { recording = null; render(); };
  }

  function filteredCases() {
    const q = search.trim().toLowerCase();
    if (!q) return cases;
    return cases.filter((c) => [c.name, c.jira, c.group, c.note].some((x) => String(x || '').toLowerCase().includes(q)));
  }

  // ---------- Thư mục phân cấp: "Blackswan - FAQ" = thư mục Blackswan, con FAQ ----------
  const NONE = '__none';
  const normGroup = (g) => String(g || '').split('-').map((x) => x.trim()).filter(Boolean).join(' - ');
  const pathOf = (c) => normGroup(c.group) || NONE;
  const inPath = (c, path) => { const p = pathOf(c); return p === path || p.startsWith(path + ' - '); };
  const lastSeg = (path) => path.split(' - ').pop();
  let renaming = null; // đường dẫn thư mục đang đổi tên

  function buildTree(list) {
    const root = { path: '', name: '', children: new Map(), cases: [] };
    for (const c of list) {
      const p = pathOf(c);
      const parts = p === NONE ? [NONE] : p.split(' - ');
      let node = root;
      parts.forEach((part, i) => {
        const path = parts.slice(0, i + 1).join(' - ');
        if (!node.children.has(part)) node.children.set(part, { path, name: part === NONE ? 'Chưa phân nhóm' : part, children: new Map(), cases: [] });
        node = node.children.get(part);
      });
      node.cases.push(c);
    }
    return root;
  }
  const allCasesOf = (node) => [...node.cases, ...[...node.children.values()].flatMap(allCasesOf)];
  const allPaths = (node) => [...node.children.values()].flatMap((n) => [n.path, ...allPaths(n)]);
  const sortedChildren = (node) => [...node.children.values()].sort((a, b) => (a.path === NONE ? 1 : b.path === NONE ? -1 : a.name.localeCompare(b.name)));

  function downloadJson(data, name) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const fileSlug = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase();

  function renderList(body) {
    const list = filteredCases();
    const tree = buildTree(list);
    const folderPaths = allPaths(tree);
    const dis = running ? 'disabled' : '';
    const card = (c) => `
      <div class="case click ${runInfo && runInfo.currentId === c.id ? 'is-running' : ''}" data-open="${c.id}">
        <div class="t">${esc(c.name)} ${jiraTag(c.jira)} ${statusTag(c)}</div>
        ${c.note ? `<div class="cnote" title="${esc(c.note)}">${esc(c.note)}</div>` : ''}
        <div class="muted">${c.steps.length} bước</div>
        <div class="row" style="margin:6px 0 0">
          <button class="b p" data-run="${c.id}" ${dis}>Run</button>
          <button class="b" data-dup="${c.id}">Nhân bản</button>
          <button class="b" data-del="${c.id}">Xoá</button>
        </div>
      </div>`;
    const nPassAll = lastRuns.filter((r) => r.passed).length;
    const nFailAll = lastRuns.filter((r) => r.done && !r.passed && !r.stopped).length;
    const runbar = running
      ? `<div class="runbar"><b>Đang chạy ${Math.min(runInfo.doneCount + 1, runInfo.total)}/${runInfo.total}…</b><span class="muted" data-wait>${waitTicker ? waitLabel() : ''}</span>
           <span class="st pass">${nPassAll} PASS</span><span class="st fail">${nFailAll} FAIL</span>
           <button class="b sm" id="viewRun" style="margin-left:auto">Xem tiến trình</button><button class="b sm r" id="stopList">Dừng</button></div>`
      : (lastRuns.length && lastRuns.every((r) => r.done) && !runbarDismissed
        ? `<div class="runbar ${nFailAll ? 'done-fail' : 'done-pass'}"><b>Lần chạy vừa xong:</b>
             <span class="st pass">${nPassAll} PASS</span><span class="st fail">${nFailAll} FAIL</span>
             <button class="b sm" id="viewRun" style="margin-left:auto">Xem chi tiết</button><button class="b sm" id="hideRunbar">Ẩn</button></div>` : '');
    const folderHtml = (node, level) => {
      const items = allCasesOf(node);
      const nPass = items.filter((c) => c.last && c.last.passed).length;
      const nFail = items.filter((c) => c.last && !c.last.passed).length;
      const closed = !search.trim() && settings.collapsed[node.path];
      const isNone = node.path === NONE;
      const nameHtml = renaming === node.path
        ? `<input class="f rn" id="rnInput" value="${esc(node.name)}" data-rnpath="${esc(node.path)}" style="width:200px">`
        : `<span class="gname">${esc(node.name)} (${items.length})</span>`;
      return `<div class="folder lv${Math.min(level, 3)}">
        <div class="grp" data-grp="${esc(node.path)}">
          <span class="caret ${closed ? '' : 'open'}">▸</span>
          ${nameHtml}
          ${nPass ? `<span class="st pass">${nPass} PASS</span>` : ''}${nFail ? `<span class="st fail">${nFail} FAIL</span>` : ''}
          <span style="margin-left:auto"></span>
          <button class="b sm p" data-rungrp="${esc(node.path)}" ${dis}>Run</button>
          ${isNone ? '' : `<button class="b sm" data-rngrp="${esc(node.path)}">Đổi tên</button>`}
          <button class="b sm" data-expgrp="${esc(node.path)}">Export</button>
          <button class="b sm" data-delgrp="${esc(node.path)}" ${dis}>Xoá</button>
        </div>
        ${closed ? '' : `<div class="fbody">${sortedChildren(node).map((c) => folderHtml(c, level + 1)).join('')}${node.cases.map(card).join('')}</div>`}
      </div>`;
    };
    // Thanh trên: nút chính + ô lọc luôn hiện khi cuộn; nút ít dùng gom vào menu ⋯
    setSub(`
      <div class="row">
        <button class="b p" id="new">+ Case mới</button>
        <button class="b r" id="rec">Record</button>
        <button class="b" id="runAll" ${dis}>Chạy tất cả</button>
        <span class="sp"></span>
        <div class="menu"><button class="b" id="more" title="Cấu hình, Export, Import, Chú thích">⋯</button>
          <div class="pop" id="morePop" hidden>
            <button id="vars">Cấu hình biến (${esc(HOST)})</button>
            <button id="exp">Export tất cả case</button>
            <button id="imp">Import từ file…</button>
            <button id="sample">Mẫu test case (cho AI)</button>
            <button id="help">Chú thích đầy đủ</button>
          </div></div>
        ${HELP_BTN}
        <input type="file" id="file" accept=".json,application/json" hidden>
      </div>
      <div class="row">
        <input class="f" id="search" placeholder="Lọc theo tên, mã Jira, nhóm, ghi chú…" value="${esc(search)}" style="flex:1">
        <label class="inline"><input type="checkbox" id="cont" ${settings.continueOnFail ? 'checked' : ''}> Chạy hết khi gặp lỗi</label>
      </div>`);
    body.innerHTML = `
      ${runbar}
      ${folderPaths.length > 1 ? `<div class="row" style="justify-content:flex-end;margin-bottom:0">
        <button class="b sm" id="expandAll">Mở hết</button><button class="b sm" id="collapseAll">Đóng hết</button></div>` : ''}
      ${list.length ? sortedChildren(tree).map((n) => folderHtml(n, 0)).join('')
        : `<div class="muted">${cases.length ? 'Không có case khớp ô tìm kiếm.' : 'Chưa có test case. Bấm Record rồi thao tác trên Emulator, hoặc tạo case mới.'}</div>`}`;

    $('#new').onclick = async () => {
      const tc = { id: uid(), name: 'Case mới', group: '', jira: '', msisdn: '', steps: [{ input: '*2309*01#', expect: '', mode: 'contains' }] };
      cases.push(tc); await saveCases(); view = { name: 'edit', id: tc.id }; render();
    };
    $('#rec').onclick = () => {
      const emu = emulator();
      if (!emu) { errorMsg('Không thấy Emulator. Hãy mở khung Emulator trên CMS trước.'); return; }
      recording = { steps: [], msisdn: emu.msisdn ? emu.msisdn.value : '' }; render();
    };
    $('#runAll').onclick = () => runMany(filteredCases());
    const vr = $('#viewRun'); if (vr) vr.onclick = () => { view = { name: 'result' }; render(); };
    const sl = $('#stopList'); if (sl) sl.onclick = () => { stopRun(); sl.disabled = true; sl.textContent = 'Đang dừng…'; };
    const hr = $('#hideRunbar'); if (hr) hr.onclick = () => { runbarDismissed = true; render(); };
    body.querySelectorAll('[data-showrun]').forEach((el) => el.onclick = (e) => {
      e.stopPropagation(); view = { name: 'result', caseId: el.dataset.showrun }; render();
    });
    const saveSettings = () => store.set(K_SETTINGS, settings);
    body.querySelectorAll('[data-grp]').forEach((el) => el.onclick = async (e) => {
      if (e.target.closest('input')) return;
      const k = el.dataset.grp;
      settings.collapsed[k] = !settings.collapsed[k]; await saveSettings(); render();
    });
    body.querySelectorAll('[data-delgrp]').forEach((b) => b.onclick = async (e) => {
      e.stopPropagation();
      const k = b.dataset.delgrp;
      const n = cases.filter((c) => inPath(c, k)).length;
      if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = `Bấm lần nữa để xoá ${n} case`; b.classList.add('r'); return; }
      cases = cases.filter((c) => !inPath(c, k));
      for (const key of Object.keys(settings.collapsed)) if (key === k || key.startsWith(k + ' - ')) delete settings.collapsed[key];
      await saveCases(); await saveSettings(); render(); toast(`Đã xoá thư mục (${n} case).`);
    });
    body.querySelectorAll('[data-rungrp]').forEach((b) => b.onclick = (e) => {
      e.stopPropagation();
      runMany(filteredCases().filter((c) => inPath(c, b.dataset.rungrp)));
    });
    body.querySelectorAll('[data-expgrp]').forEach((b) => b.onclick = (e) => {
      e.stopPropagation();
      const k = b.dataset.expgrp;
      downloadJson(cases.filter((c) => inPath(c, k)).map((c) => ({ ...c, group: normGroup(c.group) })), `ussd-testcases-${fileSlug(k === NONE ? 'chua-phan-nhom' : k)}.json`);
    });
    body.querySelectorAll('[data-rngrp]').forEach((b) => b.onclick = (e) => {
      e.stopPropagation(); renaming = b.dataset.rngrp; render();
      const inp = $('#rnInput'); if (inp) { inp.focus(); inp.select(); }
    });
    const rn = $('#rnInput');
    if (rn) {
      const finish = async (save) => {
        if (renaming === null) return;
        const oldPath = rn.dataset.rnpath;
        const parent = oldPath.includes(' - ') ? oldPath.slice(0, oldPath.lastIndexOf(' - ')) : '';
        const newName = normGroup(rn.value);
        renaming = null;
        if (save && newName && newName !== lastSeg(oldPath)) {
          const newPath = parent ? `${parent} - ${newName}` : newName;
          for (const c of cases) {
            if (!inPath(c, oldPath)) continue;
            c.group = newPath + pathOf(c).slice(oldPath.length);
          }
          const col = {};
          for (const [key, v] of Object.entries(settings.collapsed)) {
            col[key === oldPath || key.startsWith(oldPath + ' - ') ? newPath + key.slice(oldPath.length) : key] = v;
          }
          settings.collapsed = col;
          await saveCases(); await saveSettings(); toast('Đã đổi tên thư mục.');
        }
        render();
      };
      rn.onclick = (e) => e.stopPropagation();
      rn.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
      };
      rn.onblur = () => finish(true);
    }
    const ea = $('#expandAll'); if (ea) ea.onclick = async () => { settings.collapsed = {}; await saveSettings(); render(); };
    const ca = $('#collapseAll'); if (ca) ca.onclick = async () => {
      settings.collapsed = {}; for (const k of allPaths(buildTree(cases))) settings.collapsed[k] = true; await saveSettings(); render();
    };
    const morePop = $('#morePop');
    $('#more').onclick = () => { morePop.hidden = !morePop.hidden; };
    morePop.addEventListener('click', () => { morePop.hidden = true; }); // chọn một mục thì đóng menu
    $('#vars').onclick = () => { view = { name: 'vars' }; render(); };
    $('#help').onclick = () => { view = { name: 'help' }; render(); };
    $('#sample').onclick = () => { view = { name: 'sample' }; render(); };
    $('#exp').onclick = () => {
      downloadJson(cases.map((c) => ({ ...c, group: normGroup(c.group) })), `ussd-testcases-${new Date().toISOString().slice(0, 10)}.json`);
    };
    $('#imp').onclick = () => $('#file').click();
    $('#file').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        const arr = (Array.isArray(data) ? data : [data]).filter((c) => c && Array.isArray(c.steps));
        for (const c of arr) cases.push({ jira: '', msisdn: '', ...c, group: normGroup(c.group), id: uid() });
        await saveCases(); render(); toast(`Đã import ${arr.length} case.`);
      } catch (err) { errorMsg('File không hợp lệ: ' + err.message); }
    };
    const s = $('#search');
    s.oninput = () => {
      search = s.value; const pos = s.selectionStart; render();
      const s2 = $('#search'); s2.focus(); s2.setSelectionRange(pos, pos);
    };
    $('#cont').onchange = async (e) => { settings.continueOnFail = e.target.checked; await store.set(K_SETTINGS, settings); };
    body.querySelectorAll('[data-stop]').forEach((a) => a.addEventListener('click', (e) => e.stopPropagation()));
    body.querySelectorAll('[data-open]').forEach((el) => el.onclick = () => { view = { name: 'edit', id: el.dataset.open }; render(); });
    body.querySelectorAll('[data-run]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); runMany(cases.filter((c) => c.id === b.dataset.run)); });
    body.querySelectorAll('[data-dup]').forEach((b) => b.onclick = async (e) => {
      e.stopPropagation();
      const c = cases.find((x) => x.id === b.dataset.dup);
      cases.push({ ...JSON.parse(JSON.stringify(c)), id: uid(), name: c.name + ' (copy)' }); await saveCases(); render();
    });
    body.querySelectorAll('[data-del]').forEach((b) => b.onclick = async (e) => {
      e.stopPropagation();
      if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = 'Bấm lần nữa để xoá'; b.classList.add('r'); return; }
      cases = cases.filter((c) => c.id !== b.dataset.del); await saveCases(); render();
    });
  }

  function renderEdit(body) {
    const tc = cases.find((c) => c.id === view.id);
    if (!tc) { view = { name: 'list' }; return render(); }
    const groupNames = allPaths(buildTree(cases.filter((c) => normGroup(c.group)))).sort();
    setSub(`<div class="row">${BACK_BTN}<span class="ttl" title="${esc(tc.name)}">Sửa case: ${esc(tc.name)}</span>
      <span class="sp"></span><span class="saved" id="saved" style="margin-left:0"></span>
      <button class="b p" id="runThis" ${running ? 'disabled' : ''} title="Ctrl+Enter">Run</button>${HELP_BTN}</div>`);
    setFoot(`<button class="b" id="add">+ Thêm bước</button><span class="muted">${tc.steps.length} bước</span>
      <span class="kbd" style="margin-left:auto">Tự lưu · Esc: quay lại · Ctrl+Enter: chạy</span>`);
    body.innerHTML = `
      <label>Tên case</label><input class="f" id="name" value="${esc(tc.name)}">
      <div class="row" style="margin-top:4px">
        <div style="flex:1;min-width:150px"><label>Nhóm</label><input class="f" id="group" list="groups" value="${esc(tc.group || '')}" placeholder="vd Blackswan - FAQ (dấu - để tạo thư mục con)">
          <datalist id="groups">${groupNames.map((g) => `<option value="${esc(g)}">`).join('')}</datalist></div>
        <div style="flex:1;min-width:120px"><label>Mã Jira</label><input class="f" id="jira" value="${esc(tc.jira)}" placeholder="CORE-7339"></div>
      </div>
      <label>Ghi chú</label>
      <textarea class="f note-in" id="note" rows="2" placeholder="vd Test xem màn FAQ có xử lý ngoại lệ khi bấm ngoài menu không">${esc(tc.note || '')}</textarea>
      <label>Các bước</label>
      <div class="muted" style="margin-bottom:6px">Phần thay đổi dùng <code>{số}</code> <code>{chữ}</code> <code>{bất kỳ}</code>. Dùng biến trong ô phím gửi: <code>#PIN</code> (khai báo ở tab Cấu hình).</div>
      <div id="steps">${tc.steps.map((s, i) => `
        <div class="step" data-i="${i}">
          <div class="sh">
            <b>${i + 1}.</b>
            <input class="f" data-k="input" value="${esc(s.input)}" placeholder="Phím gửi">
            <select class="f" data-k="mode" style="width:140px">${MODES.map(([v, t]) => `<option value="${v}" ${s.mode === v ? 'selected' : ''}>${t}</option>`).join('')}</select>
            <button class="b" data-up="${i}">Lên</button>
            <button class="b" data-rm="${i}">Xoá</button>
          </div>
          <textarea class="f" data-k="expect" placeholder="Màn hình mong đợi">${esc(s.expect)}</textarea>
        </div>`).join('')}</div>`;
    const collect = () => {
      tc.name = $('#name').value.trim() || 'Case';
      tc.group = normGroup($('#group').value);
      tc.jira = $('#jira').value.trim();
      tc.note = $('#note').value.trim();
      tc.steps = [...body.querySelectorAll('.step')].map((el) => ({
        input: el.querySelector('[data-k="input"]').value.trim(),
        mode: el.querySelector('[data-k="mode"]').value,
        expect: el.querySelector('[data-k="expect"]').value,
      }));
    };
    const clean = () => { tc.steps = tc.steps.filter((s) => s.input); };
    $('#add').onclick = () => {
      collect(); tc.steps.push({ input: '', expect: '', mode: 'contains' }); saveCases(); render();
      const inputs = body.querySelectorAll('[data-k="input"]'); if (inputs.length) inputs[inputs.length - 1].focus();
    };
    body.querySelectorAll('[data-rm]').forEach((b) => b.onclick = () => { collect(); tc.steps.splice(+b.dataset.rm, 1); saveCases(); render(); });
    body.querySelectorAll('[data-up]').forEach((b) => b.onclick = () => {
      collect(); const i = +b.dataset.up; if (i > 0) [tc.steps[i - 1], tc.steps[i]] = [tc.steps[i], tc.steps[i - 1]]; saveCases(); render();
    });
    let t = null;
    const autosave = () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        collect(); await saveCases();
        const tt = subEl.querySelector('.ttl'); if (tt) { tt.textContent = `Sửa case: ${tc.name}`; tt.title = tc.name; }
        const sv = $('#saved'); if (sv) { sv.textContent = 'Đã lưu'; setTimeout(() => { if ($('#saved')) $('#saved').textContent = ''; }, 1200); }
      }, 400);
    };
    body.oninput = autosave;
    body.onchange = autosave;
    leaveEdit = async () => { clearTimeout(t); collect(); clean(); await saveCases(); };
    runEdit = async () => { await leaveEdit(); runMany([tc], { openResult: true }); };
    $('#runThis').onclick = runEdit;
  }

  function actualHtml(r) {
    if (r.actual === null) return '(không có phản hồi)';
    const useDiff = !r.ok && r.mode !== 'not_contains' && r.mode !== 'any' && (r.mode === 'equals' || r.mode === 'regex' || hasPH(r.expect));
    if (!useDiff) return esc(r.actual);
    return diffLines(r.expect, r.actual, r.mode).map((l) => `<span class="${l.bad ? 'bad' : ''}">${esc(l.text) || '&nbsp;'}</span>`).join('');
  }

  function renderResult(body) {
    const runsShown = view.caseId ? (lastRunById[view.caseId] ? [lastRunById[view.caseId]] : []) : lastRuns;
    view.running = running && !view.caseId;
    return renderRuns(body, runsShown);
  }

  function renderRuns(body, lastRuns) {
    const total = lastRuns.length;
    const passed = lastRuns.filter((r) => r.passed).length;
    const failed = lastRuns.filter((r) => r.done && !r.passed && !r.stopped).length;
    const stopped = lastRuns.filter((r) => r.stopped).length;
    // Tổng kết PASS/FAIL và Dừng / Chạy lại nằm ở thanh trên, luôn thấy khi cuộn qua nhiều case
    setSub(`<div class="row">${BACK_BTN}<span class="ttl">Kết quả</span>
        ${view.running ? '<span class="chip run">Đang chạy…</span>' : ''}
        <span class="chip pass">${passed} PASS</span>
        <span class="chip fail">${failed} FAIL</span>
        ${stopped ? `<span class="chip stop">${stopped} đã dừng</span>` : ''}
        <span class="muted">/ ${total} case</span>
        <span class="sp"></span>
        ${view.running ? '<button class="b r" id="stop">Dừng</button>' : (total ? '<button class="b g" id="rerun">Chạy lại</button>' : '')}${HELP_BTN}</div>`);
    body.innerHTML = `
      ${total ? '' : '<div class="muted">Chưa có kết quả chạy trong phiên này.</div>'}
      ${lastRuns.map((run, ri) => `
        <div class="case ${run.stopped ? 'stopped' : (run.passed ? 'pass' : (run.done ? 'fail' : 'running'))}">
          <div class="t">${esc(run.caseName)} ${jiraTag(run.jira)} ${run.stopped ? '<span class="st stop">Đã dừng</span>' : ''}</div>
          ${(() => { const tc = cases.find((c) => c.id === run.caseId); return tc && tc.note ? `<div class="cnote">${esc(tc.note)}</div>` : ''; })()}
          <div class="muted">TransId: ${esc(run.transId || '-')}</div>
          ${run.error ? `<div class="err" style="margin-top:6px">${esc(run.error)}</div>` : ''}
          ${run.results.map((r, si) => `
            <div class="res ${r.ok ? (r.warn ? 'warn' : '') : 'bad'}">
              <div class="rh" data-toggle="${ri}:${si}">
                <b>Bước ${r.index}: gửi "${esc(r.input)}"</b><span class="muted">${r.ms} ms${r.actual !== null ? ` · ${r.actual.length} ký tự` : ''}</span>
                <span class="chev">${r.open ? 'Thu gọn' : 'Xem chi tiết'}</span>
              </div>
              ${r.note ? `<div class="note">${esc(r.note)}${unresolvedVar(r.note) ? `<button class="b sm findvar" data-findvar="${esc(unresolvedVar(r.note))}" data-stop>Tìm trong kịch bản</button>` : ''}</div>` : ''}
              ${r.warn ? `<div class="note w">${esc(r.warn)}</div>` : ''}
              ${r.open ? `<div class="rd">
                ${r.ok || r.mode === 'any' ? '' : `<div class="muted">Mong đợi (${esc(modeName(r.mode))}):</div><pre>${esc(r.expect)}</pre>`}
                <div class="muted">Thực tế:</div><pre>${actualHtml(r)}</pre>
              </div>` : ''}
            </div>`).join('')}
          ${!run.done && waitTicker && runInfo && runInfo.currentId === run.caseId ? `<div class="res"><div class="rh"><b>Bước ${run.results.length + 1}</b><span class="muted" data-wait>${waitLabel()}</span></div></div>` : ''}
          ${run.done && !run.passed && !run.stopped && run.results.length ? `<div class="row" style="margin:8px 0 0"><button class="b p" data-bug="${ri}">Copy bug</button></div>` : ''}
        </div>`).join('')}`;
    body.querySelectorAll('[data-stop]').forEach((a) => a.addEventListener('click', (e) => e.stopPropagation()));
    body.querySelectorAll('[data-toggle]').forEach((el) => el.onclick = () => {
      const [ri, si] = el.dataset.toggle.split(':').map(Number);
      const r = lastRuns[ri].results[si]; r.open = !r.open; render();
    });
    body.querySelectorAll('[data-findvar]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); openSearch(b.dataset.findvar); });
    body.querySelectorAll('[data-bug]').forEach((b) => b.onclick = async () => {
      const txt = bugText(lastRuns[+b.dataset.bug]);
      if (await copyText(txt)) { b.textContent = 'Đã copy'; toast('Đã copy nội dung bug, dán vào Jira là xong.'); }
      else showText('Không copy tự động được. Bấm Ctrl+C để copy:', txt);
    });
    const stop = $('#stop'); if (stop) stop.onclick = () => { stopRun(); stop.disabled = true; stop.textContent = 'Đang dừng…'; };
    const rerun = $('#rerun'); if (rerun) rerun.onclick = () => runMany(lastRuns.map((r) => cases.find((c) => c.id === r.caseId)).filter(Boolean), { openResult: true });
  }

  function renderVars(body) {
    const rows = envVars().map((v) => ({ ...v }));
    // Mặc định luôn có MSISDN và PIN
    if (!rows.some((v) => v.name === 'MSISDN')) rows.unshift({ name: 'MSISDN', value: '', secret: false });
    if (!rows.some((v) => v.name === 'PIN')) rows.splice(1, 0, { name: 'PIN', value: '', secret: true });
    const FIXED = ['MSISDN', 'PIN'];
    const lim = limits();
    setSub(`<div class="row">${BACK_BTN}<span class="ttl">Cấu hình · ${esc(HOST)}</span><span class="sp"></span>${HELP_BTN}</div>`);
    const draw = () => {
      setFoot(`<button class="b" id="addVar">+ Thêm biến</button><span class="sp" style="margin-left:auto"></span>
        <span class="muted">Chưa lưu thì thay đổi không có tác dụng</span><button class="b p" id="saveVar">Lưu</button>`);
      body.innerHTML = `
        <div class="muted" style="margin-bottom:8px">Cấu hình cho môi trường <b>${esc(HOST)}</b>, áp dụng cho mọi test case.
          <b>MSISDN</b> được tự điền vào Emulator trước mỗi case. Các biến khác dùng trong bước bằng <code>#TÊN</code>, vd <code>#PIN</code>.</div>
        <div class="row" style="gap:12px">
          <div style="flex:1;min-width:160px"><label>Ngưỡng phản hồi chậm (giây)</label><input class="f" id="limSlow" type="number" min="1" step="0.5" value="${esc(lim.slowSec)}"></div>
          <div style="flex:1;min-width:160px"><label>Số ký tự tối đa mỗi màn hình</label><input class="f" id="limChars" type="number" min="20" step="1" value="${esc(lim.maxChars)}"></div>
        </div>
        <div class="row" style="gap:12px">
          <div style="flex:1;min-width:160px"><label>Độ trễ khi nhập (ms)</label><input class="f" id="limKey" type="number" min="0" step="50" value="${esc(lim.keyDelay)}" placeholder="${KEY_DELAY_MS}"></div>
          <div style="flex:1;min-width:160px"><label>Thời gian chờ màn hình tối đa (giây)</label><input class="f" id="limWait" type="number" min="5" max="600" step="5" value="${esc(lim.waitSec)}" placeholder="${WAIT_SEC}"></div>
        </div>
        <div class="muted" style="margin-bottom:6px"><b>Độ trễ khi nhập</b>: thời gian chờ giữa mỗi phím được gõ và trước khi bấm Send. Để trống = mặc định ${KEY_DELAY_MS} ms. Tăng lên (vd 300) để nhìn rõ từng phím.<br>
          <b>Thời gian chờ màn hình</b>: quá thời gian này mà chưa có màn hình trả về thì bước bị báo lỗi. Đặt lớn hơn timeout API lâu nhất của kịch bản (vd API timeout 60s thì đặt 90s). Để trống = mặc định ${WAIT_SEC}s.</div>
        <label>Biến</label>
        <table class="v">
          <tr class="muted"><td>Tên</td><td>Giá trị</td><td>Ẩn</td><td></td></tr>
          ${rows.map((v, i) => {
            const fixed = FIXED.includes(v.name);
            return `<tr>
              <td style="width:30%"><input class="f" data-n="${i}" value="${esc(v.name)}" placeholder="TÊN_BIẾN" ${fixed ? 'readonly style="background:#f6f8fa"' : ''}></td>
              <td><input class="f" data-v="${i}" type="${v.secret ? 'password' : 'text'}" value="${esc(v.value)}" placeholder="${v.name === 'MSISDN' ? 'vd 630630633 (trống = giữ số trên Emulator)' : ''}"></td>
              <td style="width:40px;text-align:center"><input type="checkbox" data-s="${i}" ${v.secret ? 'checked' : ''}></td>
              <td style="width:50px">${fixed ? '' : `<button class="b" data-x="${i}">Xoá</button>`}</td></tr>`;
          }).join('')}
        </table>
        <div class="muted" style="margin-top:8px">Tên biến gồm chữ in hoa, số, dấu gạch dưới. Biến "Ẩn" (vd PIN) hiện dạng ***; khi Record, PIN gõ tay tự đổi thành #PIN.</div>`;
      // Đọc giá trị đang nhập trên màn hình vào rows (chỉ các dòng đang hiển thị)
      const sync = () => {
        lim.slowSec = Math.max(1, parseFloat($('#limSlow').value) || 5);
        lim.maxChars = Math.max(20, parseInt($('#limChars').value, 10) || 182);
        const kd = parseInt($('#limKey').value, 10); lim.keyDelay = Number.isFinite(kd) && kd >= 0 ? kd : KEY_DELAY_MS;
        const ws = parseInt($('#limWait').value, 10); lim.waitSec = Number.isFinite(ws) && ws > 0 ? Math.min(600, Math.max(5, ws)) : WAIT_SEC;
        syncRows();
      };
      const syncRows = () => rows.forEach((v, i) => {
        const n = body.querySelector(`[data-n="${i}"]`);
        if (!n) return;
        v.name = n.value.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '');
        v.value = body.querySelector(`[data-v="${i}"]`).value;
        v.secret = body.querySelector(`[data-s="${i}"]`).checked;
      });
      body.querySelectorAll('[data-s]').forEach((c) => c.onchange = () => { sync(); draw(); });
      body.querySelectorAll('[data-x]').forEach((b) => b.onclick = () => { sync(); rows.splice(+b.dataset.x, 1); draw(); });
      $('#addVar').onclick = () => {
        sync(); rows.push({ name: '', value: '', secret: false }); draw();
        const last = body.querySelector(`[data-n="${rows.length - 1}"]`); if (last) last.focus();
      };
      $('#saveVar').onclick = async () => {
        sync();
        allVars[HOST] = rows.filter((v) => /^[A-Z][A-Z0-9_]*$/.test(v.name));
        await store.set(K_VARS, allVars);
        settings.limits[HOST] = { slowSec: lim.slowSec, maxChars: lim.maxChars, keyDelay: lim.keyDelay, waitSec: lim.waitSec };
        await store.set(K_SETTINGS, settings);
        view = { name: 'list' }; render(); toast(`Đã lưu cấu hình cho ${HOST}.`);
      };
    };
    draw();
  }

  // Chú thích theo từng màn: nút ? trên thanh trên hiện phần của màn đang mở; màn Chú thích gộp tất cả
  const HELP = {
    list: ['Danh sách test case', [
      'Mở khung <b>Emulator</b> trên CMS trước khi dùng.',
      '<b>Record</b>: bấm tay trên Emulator, mỗi lần Send được ghi lại. Xong bấm <b>Dừng & lưu</b>.',
      '<b>Thư mục</b>: ô Nhóm dùng dấu <code>-</code> để phân cấp, vd <code>Blackswan - FAQ</code> là thư mục FAQ nằm trong Blackswan. Mỗi thư mục có Run, Đổi tên, Export, Xoá (áp dụng cho cả thư mục con).',
      'Bấm vào một case để xem và sửa. Bấm <b>Run</b> để chạy, <b>Chạy tất cả</b> để chạy các case đang hiển thị.',
      'Mã Jira bấm được để mở ticket. Nhãn PASS/FAIL là kết quả lần chạy gần nhất, bấm để xem chi tiết.',
      'Menu <b>⋯</b>: <b>Cấu hình</b> biến theo môi trường, <b>Export / Import</b> để sao lưu và chia sẻ bộ test case, <b>Mẫu test case</b> để copy bộ mẫu hoặc prompt cho AI thiết kế test.',
      'Kéo thanh tiêu đề để di chuyển panel, kéo góc dưới bên phải để đổi kích thước. <b>Đặt lại</b> để về mặc định. Mở lại panel (kể cả sau F5) sẽ về đúng tab và màn đang dùng dở.',
    ]],
    edit: ['Sửa case', [
      'Kiểu so: <b>chứa</b>, <b>khớp chính xác</b>, <b>không chứa</b>, <b>regex</b>, <b>không kiểm</b>.',
      'Phần thay đổi trong màn hình: <code>{số}</code> (số, vd 65,200), <code>{chữ}</code> (một từ, không được trống), <code>{bất kỳ}</code> (gì cũng được).',
      'Dùng biến trong ô phím gửi: <code>#PIN</code>, <code>#TÊN</code> (khai báo ở <b>Cấu hình</b>).',
      'Tự lưu khi gõ. Phím tắt: <b>Esc</b> quay lại danh sách, <b>Ctrl+Enter</b> chạy case đang sửa.',
    ]],
    result: ['Kết quả chạy', [
      'Xanh là đúng, đỏ là sai, vàng là phản hồi chậm (ngưỡng đặt ở Cấu hình). Dòng khác mong đợi được tô đỏ. Bấm vào một bước để xem chi tiết.',
      'Luật chung luôn bật: báo sai nếu màn hình chỉ có "Success", báo bảo trì/timeout, còn biến chưa thay giá trị (vd <code>#MENU_NAME</code>), dấu nháy bị nhân đôi, lỗi font, menu có lựa chọn trùng nhau, số sai định dạng (vd <code>11,,951</code>), hoặc màn hình vượt giới hạn ký tự (dài quá ngưỡng hoặc bị cắt thành "...").',
      'Lỗi biến chưa thay giá trị có nút <b>Tìm trong kịch bản</b> để xem biến đó nằm ở node nào.',
      '<b>Copy bug</b>: copy nội dung theo format Jira, dán thẳng lên Jira.',
    ]],
    vars: ['Cấu hình', [
      'Mỗi môi trường một bảng biến dùng chung cho mọi case. <b>MSISDN</b> tự điền vào Emulator trước mỗi case; <b>PIN</b> và biến khác dùng trong bước bằng <code>#PIN</code>, <code>#TÊN</code>.',
      'Biến <b>Ẩn</b> (vd PIN) hiện dạng ***; khi Record, PIN gõ tay tự đổi thành <code>#PIN</code>.',
      '<b>Thời gian chờ màn hình tối đa</b> (mặc định ' + WAIT_SEC + 's): đặt lớn hơn timeout API lâu nhất của kịch bản, nhất là khi test nhánh <code>TIMEOUT</code>. Đang chờ thì thanh chạy hiện <i>đang chờ màn hình 35s / 90s</i>.',
      'Bấm <b>Lưu</b> ở thanh dưới để áp dụng.',
    ]],
    sample: ['Mẫu test case', [
      '<b>Copy prompt cho AI</b>: gồm định dạng bắt buộc, các nhóm tình huống phải phủ và bộ mẫu. Dán vào ChatGPT / Claude, thay <code>[MÔ TẢ LUỒNG Ở ĐÂY]</code> bằng mô tả kịch bản (mã USSD, màn hình, quy tắc nghiệp vụ).',
      'AI trả về mảng JSON: lưu thành file <code>.json</code> rồi <b>⋯ → Import</b>. Kiểm tra lại nội dung màn hình trước khi chạy.',
      '<b>Copy JSON mẫu</b> / <b>Tải file .json</b> để sửa tay; <b>Import mẫu</b> thêm bộ mẫu vào thư mục <b>Mẫu</b> để xem từng kiểu so hoạt động thế nào.',
      'Bộ mẫu nằm trong file <code>sample.js</code> của extension: sửa ở đó nếu muốn đổi mẫu cho cả nhóm.',
    ]],
    search: ['Tìm', [
      'Gõ tên biến: các node trong kịch bản đang mở có dùng biến đó được chiếu sáng, phần còn lại làm mờ. Nhãn <b>Gán</b> (<code>#VAR:</code>, <code>ctx.put</code>), <b>Dùng</b> (<code>#VAR</code>), <b>Rẽ</b> (<code>?VAR</code>).',
      'Tích <b>Chứa chuỗi</b> (hoặc <b>Alt+C</b> trong ô tìm) để tìm chữ bất kỳ, không phân biệt hoa thường, trong nội dung node và nhãn cạnh.',
      'Bấm một dòng hoặc <b>Enter</b> / <b>Shift+Enter</b> để nhảy tới. Ô tìm trống thì hiện các lần tìm gần đây.',
      'Mở nhanh bằng <b>Ctrl+Shift+F</b>. Chỉ đọc, không sửa graph. Tắt tô bằng <b>Esc</b> hoặc ✕.',
    ]],
    compare: ['So sánh', [
      'Bấm <b>Chụp</b> ở ô Nguồn và ô Đích (mỗi lần chụp lấy kịch bản đang mở), rồi <b>Đối chiếu</b>. Nguồn là bản mới (vd staging), Đích là bản cần cập nhật (vd sandbox). Hai ô dùng chung mọi tab và môi trường.',
      'Kết quả cho biết Đích cần sửa gì để giống Nguồn: dòng − là nội dung của Đích, dòng + là nội dung của Nguồn; node cần thêm, cần xoá; cạnh đổi nhãn / đổi đích.',
      'Mở bản Đích hoặc Nguồn thì thay đổi được tô lên graph: cam là sửa, xanh là cần thêm, đỏ là cần xoá; node chỉ có ở bản kia vẽ nét đứt. Nhảy qua từng thay đổi bằng Trước / Sau.',
      '<b>Copy báo cáo</b> để dán vào Jira / checklist deploy.',
    ]],
    lint: ['Soát lỗi', [
      'Đọc kịch bản đang mở và liệt kê chỗ có thể sai: <b>Lỗi</b> (đỏ) là chắc chắn sai, <b>Cảnh báo</b> (cam) nên xem lại, <b>Gợi ý</b> (xanh) có thể vẫn đúng ý đồ.',
      'Luật: node cụt (không phải End mà không có cạnh ra) · không đi tới được từ Begin · thiếu nhánh <code>default</code> · hai cạnh cùng nhãn · nhãn chồng nhau (vd <code>"1"</code> và <code>"[1-3]"</code>) · regex sai · End vẫn có cạnh ra · cạnh trỏ tới node không tồn tại · <code>default_next_state</code> lệch với cạnh default · màn hình quá giới hạn ký tự · menu ghi lựa chọn mà node nhập không có nhánh riêng.',
      'Quy ước cho node gọi API: <code>@HTTP_MENU</code> phải có nhánh <code>BACK</code> (bấm # ở trang 0) và <code>"ERROR"</code> (danh sách rỗng); <code>@MENU</code> phải có nhánh <code>"NOK"</code> (chọn ngoài khoảng / không load được danh sách); <code>@HTTP</code> phải có nhánh <code>"TIMEOUT"</code>.',
      'Nhãn có dấu nháy được hiểu là regex khớp nguyên giá trị (<code>"[0#]"</code>, <code>"\\d{4}"</code>); nhãn không nháy là <code>default</code>, <code>BACK</code>, <code>true</code>, <code>false</code>. Node Begin có nội dung (vd <code>overdraft_bundle_sw</code>) là điểm nhảy sang luồng khác nên không cần cạnh ra.',
      'Danh sách gom theo nhóm (Node gọi API, Nhánh default, Luồng đi, Nhãn cạnh, Màn hình và menu); bấm tên nhóm để thu gọn / mở, hoặc <b>Thu gọn hết / Mở hết</b>. Nhóm nặng nhất đứng đầu.',
      'Các vị trí có vấn đề được tô lên graph; bấm vào bất kỳ chỗ nào trên một dòng hoặc <b>Trước / Sau</b> (đi lần lượt từ trên xuống) để nhảy tới. Đang tô mà sửa graph thì danh sách tự cập nhật. Chỉ đọc, không sửa kịch bản.',
      '<b>Copy báo cáo</b> để dán vào Jira / review.',
    ]],
  };
  const helpList = (key) => `<ol>${HELP[key][1].map((x) => `<li>${x}</li>`).join('')}</ol>`;
  function renderHelp(body) {
    setSub(`<div class="row">${BACK_BTN}<span class="ttl">Chú thích</span></div>`);
    body.innerHTML = `<div class="help">${Object.keys(HELP).map((k) => `<div class="hsec">${HELP[k][0]}</div><div class="helpbox">${helpList(k)}</div>`).join('')}</div>`;
  }


  // ---------- Mẫu test case (cho mọi người copy, và cho AI thiết kế test) ----------
  // Dữ liệu mẫu và prompt nằm ở sample.js để dễ sửa
  const SAMPLE = window.__ussdDTSample || { cases: [], prompt: '' };
  const sampleJson = () => JSON.stringify(SAMPLE.cases, null, 2);
  const samplePrompt = () => SAMPLE.prompt + sampleJson();
  function renderSample(body) {
    const n = SAMPLE.cases.length;
    setSub(`<div class="row">${BACK_BTN}<span class="ttl">Mẫu test case</span><span class="sp"></span>${HELP_BTN}</div>
      <div class="row">
        <button class="b p" id="smpPrompt" title="Prompt hướng dẫn định dạng + các nhóm tình huống cần phủ + bộ mẫu. Dán vào ChatGPT / Claude rồi điền mô tả luồng.">Copy prompt cho AI</button>
        <button class="b" id="smpCopy">Copy JSON mẫu</button>
        <button class="b" id="smpDl">Tải file .json</button>
        <button class="b" id="smpImp" title="Thêm ${n} case mẫu vào danh sách (thư mục Mẫu)">Import mẫu vào danh sách</button>
      </div>`);
    const groups = [...new Set(SAMPLE.cases.map((c) => c.group))];
    body.innerHTML = n ? `
      <div class="muted" style="margin-bottom:8px">Bộ ${n} case mẫu dùng đủ mọi tính năng của định dạng test case. Nội dung màn hình chỉ là minh hoạ.</div>
      <ul class="help" style="padding-left:18px;margin:0 0 10px;line-height:1.6">
        <li><b>Copy prompt cho AI</b>: dán vào ChatGPT / Claude, thay dòng <code>[MÔ TẢ LUỒNG Ở ĐÂY]</code> bằng mô tả kịch bản. AI trả về mảng JSON, lưu thành file rồi <b>⋯ → Import</b>.</li>
        <li><b>Copy JSON mẫu</b> / <b>Tải file .json</b>: lấy bộ mẫu để sửa tay theo kịch bản thật.</li>
        <li>Mẫu dùng biến <code>#PIN</code>, <code>#RECEIVER</code>: khai báo ở <b>⋯ → Cấu hình</b> trước khi chạy.</li>
      </ul>
      <div class="vsec">Mẫu phủ những gì</div>
      <table class="v" style="font-size:12px;margin-bottom:6px">
        <tr><td style="width:120px;vertical-align:top"><b>Kiểu so</b></td><td><code>equals</code> khớp chính xác · <code>contains</code> chứa · <code>not_contains</code> không chứa · <code>regex</code> · <code>any</code> không kiểm</td></tr>
        <tr><td style="vertical-align:top"><b>Placeholder</b></td><td><code>{số}</code> <code>{chữ}</code> <code>{bất kỳ}</code>, cả trong regex</td></tr>
        <tr><td style="vertical-align:top"><b>Biến</b></td><td><code>#PIN</code>, <code>#RECEIVER</code> trong ô phím gửi</td></tr>
        <tr><td style="vertical-align:top"><b>Thư mục</b></td><td>${groups.map((g) => `<code>${esc(g)}</code>`).join(' ')} (dấu <code> - </code> tạo thư mục con)</td></tr>
        <tr><td style="vertical-align:top"><b>Tình huống</b></td><td>Happy path · điều hướng (ngoài menu, quay lại) · dữ liệu sai · giá trị biên · sai PIN · số dư không đủ · hiển thị số liệu thay đổi</td></tr>
      </table>
      <div class="vsec">JSON mẫu <span class="muted" style="font-weight:400">(bấm vào ô để chọn hết)</span></div>
      <textarea class="f" id="smpText" readonly spellcheck="false" style="height:320px;font-size:11px">${esc(sampleJson())}</textarea>`
      : '<div class="err">Không đọc được bộ mẫu (thiếu file sample.js). Giải nén đủ cả thư mục extension rồi reload.</div>';
    const ta = $('#smpText'); if (ta) ta.onfocus = () => ta.select();
    const copyBtn = (id, getText, label) => {
      const b = $(id);
      b.onclick = async () => {
        const txt = getText();
        if (await copyText(txt)) { b.textContent = 'Đã copy'; toast(label); setTimeout(() => { if (b.isConnected) b.textContent = b.dataset.label; }, 1500); }
        else showText('Không copy tự động được. Bấm Ctrl+C để copy:', txt);
      };
      b.dataset.label = b.textContent;
      b.disabled = !n;
    };
    copyBtn('#smpPrompt', samplePrompt, 'Đã copy prompt. Dán vào AI rồi điền mô tả luồng ở dòng [MÔ TẢ LUỒNG Ở ĐÂY].');
    copyBtn('#smpCopy', sampleJson, 'Đã copy JSON mẫu.');
    $('#smpDl').disabled = !n;
    $('#smpDl').onclick = () => downloadJson(SAMPLE.cases, 'ussd-testcase-mau.json');
    $('#smpImp').disabled = !n;
    $('#smpImp').onclick = async (e) => {
      const b = e.currentTarget;
      if (b.dataset.confirm !== '1') { b.dataset.confirm = '1'; b.textContent = `Bấm lần nữa để thêm ${n} case`; return; }
      for (const c of SAMPLE.cases) cases.push({ ...JSON.parse(JSON.stringify(c)), group: normGroup(c.group), id: uid() });
      await saveCases(); view = { name: 'list' }; render(); toast(`Đã thêm ${n} case mẫu vào thư mục Mẫu.`);
    };
  }

  // ---------- Tìm biến trong kịch bản (phần đọc graph nằm ở graph.js, chạy trong trang) ----------
  const vs = {
    text: '',          // chữ đang gõ trong ô tìm
    active: false,     // đang có highlight trên graph
    available: null,   // trang hiện tại có graph không (null = chưa hỏi)
    nodes: 0, result: null, error: '',
  };
  let vsTimer = null;
  // Soát lỗi kịch bản (luật nằm ở graph.js, chạy trong trang)
  const lint = { result: null, shown: false, cur: -1, located: true, busy: false, unavailable: false, tries: 0 };
  const unresolvedVar = (note) => { const m = /biến chưa được thay giá trị "#([A-Za-z0-9_]+\$?)"/.exec(note || ''); return m ? m[1] : ''; };
  const vsSend = (op, extra = {}) => window.postMessage({ __ussdDT: 'cmd', op, ...extra }, '*');
  const panelRect = () => {
    if ($('#panel').hidden) return null;
    const r = $('#panel').getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  };
  function vsSearch(q) {
    vs.text = q;
    const t = String(q || '').trim();
    if (!t) { vsSend('off'); vs.active = false; vs.result = null; vsSend('status'); updateChips(); render(); return; }
    vsSend('search', { q: t, contains: !!settings.vsContains, dim: settings.vsDim !== false, avoid: panelRect() });
  }
  function vsOff() {
    vsSend('off');
    vs.active = false; vs.result = null; vs.text = '';
    updateChips();
    if (view.name === 'search') { vsSend('status'); render(); }
  }
  function openSearch(q) {
    $('#panel').hidden = false;
    view = { name: 'search' };
    if (typeof q === 'string') vs.text = q;
    render();
    vsSend('status');
    if (typeof q === 'string' && q) vsSearch(q);
    setTimeout(() => { const i = $('#sq'); if (i) { i.focus(); i.select(); } }, 0);
    updateChips();
  }
  // Chip "Đang tìm" / "Đang tô so sánh": biết vì sao graph đang mờ, tắt bằng một cú bấm
  function updateChips() {
    const searchOn = vs.active && vs.result;
    const diffOn = !searchOn && typeof cmp !== 'undefined' && cmp.shown;
    const lintOn = !searchOn && !diffOn && lint.shown;
    const label = searchOn ? `Đang tìm: ${vs.result.q}` : (diffOn ? 'Đang tô kết quả so sánh' : (lintOn ? 'Đang tô kết quả soát lỗi' : ''));
    const homeView = searchOn ? 'search' : (diffOn ? 'compare' : 'lint');
    const anyOn = searchOn || diffOn || lintOn;
    $('#schip').hidden = !(anyOn && $('#panel').hidden);
    $('#schipOpen').textContent = label;
    $('#hchip').hidden = !(anyOn && view.name !== homeView);
    $('#hchipQ').textContent = label;
    $('#hchipQ').title = label;
  }
  const chipOpen = () => (vs.active ? openSearch() : cmp.shown ? openCompare() : openLint());
  const chipOff = () => {
    if (vs.active) vsOff();
    else if (cmp.shown) cmpHide();
    else { lintHide(); if (view.name === 'lint') render(); }
  };
  $('#schipOpen').onclick = chipOpen;
  $('#schipOff').onclick = chipOff;
  $('#hchipQ').onclick = chipOpen;
  $('#hchip').style.cursor = 'pointer';
  $('#hchipOff').onclick = (e) => { e.stopPropagation(); chipOff(); };

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.__ussdDT !== 'res') return;
    const m = ev.data;
    if (m.type === 'status') {
      vs.available = m.available; vs.nodes = m.nodes;
      if (!m.available) { vs.active = false; vs.result = null; }
    } else if (m.type === 'result') {
      vs.active = true; vs.result = m; vs.error = ''; vs.available = true;
    } else if (m.type === 'off') {
      vs.active = false; vs.result = null;
      if (m.reason === 'nav') { vs.available = null; if (view.name === 'search') vsSend('status'); }
    } else if (m.type === 'error') {
      vs.error = m.message;
    } else if (m.type === 'snapshot') {
      cmpOnSnapshot(m); return;
    } else if (m.type === 'diffShown') {
      cmp.shown = m.count > 0 && m.error !== 'nodiagram'; cmp.cur = m.cur; cmp.located = m.located;
      if (m.count > 0) vs.active = false; // graph chỉ bật một chế độ tô
      updateChips(); if (view.name === 'compare') render(); return;
    } else if (m.type === 'diffOff') {
      cmp.shown = false; updateChips(); if (view.name === 'compare') render(); return;
    } else if (m.type === 'lint') {
      lintOnResult(m); return;
    } else if (m.type === 'lintOff') {
      lint.shown = false;
      // Rời kịch bản: kết quả cũ không còn đúng; đang ở tab Soát lỗi thì soát kịch bản mới khi nó tải xong
      if (m.reason === 'nav') { lint.result = null; if (view.name === 'lint') { lint.tries = 0; setTimeout(() => { if (view.name === 'lint' && !lint.result) lintRun(true); }, 1500); } }
      updateChips(); if (view.name === 'lint') render(); return;
    }
    if (m.type === 'result') { cmp.shown = false; } // tìm biến thay chỗ lớp tô so sánh
    updateChips();
    if (view.name === 'search') render();
  });

  const vsPlaceholder = () => (settings.vsContains
    ? 'Chuỗi bất kỳ trong node / nhãn cạnh, vd success, getBalance, E102'
    : 'Tên biến, vd #PIN. Tìm chữ bất kỳ: tích Chứa chuỗi');
  const ROLE_NAME = { set: 'Gán', use: 'Dùng', route: 'Rẽ', contains: 'Chứa' };
  function markSnip(sn, q, contains) {
    const t = esc(sn);
    const name = String(q).trim().replace(/^[#?]/, '').replace(/\$$/, '');
    const needle = contains ? String(q).trim() : name;
    if (!needle) return t;
    const en = esc(needle).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return t.replace(new RegExp(en, contains ? 'gi' : 'g'), (x) => `<mark>${x}</mark>`);
  }

  // Lần tìm gần đây (tối đa 5), hiện khi ô tìm trống. Chỉ lưu khi đã dừng gõ và có kết quả, để không lưu chữ gõ dở
  let vsRecentTimer = null;
  function vsRemember(q, contains) {
    q = String(q || '').trim();
    if (!q) return;
    const list = (settings.vsRecent || []).filter((x) => !(x.q === q && !!x.contains === !!contains));
    list.unshift({ q, contains: !!contains });
    settings.vsRecent = list.slice(0, 5);
    store.set(K_SETTINGS, settings);
  }
  function vsSetContains(on) {
    settings.vsContains = !!on;
    const cb = $('#vsContains'); if (cb) cb.checked = !!on;
    const i = $('#sq'); if (i) i.placeholder = vsPlaceholder();
    store.set(K_SETTINGS, settings);
    if (vs.text.trim()) vsSearch(vs.text);
  }

  function renderSearch(body) {
    const r = vs.result;
    const q = vs.text;
    let main = '';
    let nav = '';
    const hitName = (h) => (h.edge ? `Cạnh ${h.key}` : `ID ${h.key}`);
    if (vs.available === false) {
      main = `<div class="muted">Không thấy kịch bản trên trang này. Mở một kịch bản (Config USSD → Edit) rồi bấm <b>Thử lại</b>.</div>
        <div class="row" style="margin-top:8px"><button class="b" id="vsRetry">Thử lại</button></div>`;
    } else if (vs.available === null && !r) {
      main = '<div class="muted">Đang đọc kịch bản…</div>';
    } else if (!String(q).trim()) {
      const rc = settings.vsRecent || [];
      main = `${rc.length ? `<div class="vsec" style="margin-top:0">Tìm gần đây</div>
          <div class="recent">${rc.map((x, i) => `<button data-vsrecent="${i}" title="${x.contains ? 'Chứa chuỗi' : 'Tên biến'}">${esc(x.q)}${x.contains ? '<span class="rk">chuỗi</span>' : ''}</button>`).join('')}</div>` : ''}
        <div class="muted" style="margin-top:${rc.length ? 12 : 0}px">Gõ tên biến để xem nó được <b>gán</b> / <b>dùng</b> / <b>rẽ</b> ở node nào. Muốn tìm chữ bất kỳ (tên API, mã lỗi, câu trên màn hình) thì tích <b>Chứa chuỗi</b> (Alt+C): tìm cả trong nội dung node lẫn nhãn cạnh, không phân biệt hoa thường.</div>`;
    } else if (r) {
      const c = r.counts;
      const noSet = !r.contains && r.hits.length && !c.set;
      const nNode = r.hits.filter((h) => !h.edge).length, nEdge = r.hits.length - nNode;
      const sumTxt = r.contains
        ? `${nNode} node${nEdge ? ` · ${nEdge} cạnh` : ''} · ${c.contains} chỗ chứa`
        : `${r.hits.length} node · ${c.set} gán · ${c.use} dùng · ${c.route} rẽ`;
      const rows = [];
      r.hits.forEach((h, k) => h.roles.forEach((ro) => rows.push({ k, key: h.key, edge: !!h.edge, role: ro.role, snip: ro.snip })));
      const secOf = (title, list, empty) => `<div class="vsec">${title} (${list.length})</div>
          ${list.length ? list.map((x) => `<div class="vrow ${x.k === r.cur ? 'cur' : ''}" data-vsgo="${x.k}" title="Bấm để nhảy tới ${x.edge ? 'cạnh' : 'node'} ${esc(x.key)}">
              <span class="vid">${esc(hitName(x))}</span><span class="vsn">${markSnip(x.snip, r.q, r.contains)}</span></div>`).join('')
            : `<div class="muted" style="padding:2px 8px">${empty}</div>`}`;
      const sec = (role) => secOf(ROLE_NAME[role], rows.filter((x) => x.role === role), role === 'set' ? 'Không có node nào gán biến này' : 'Không có');
      const secContains = () => secOf('Trong nội dung node', rows.filter((x) => !x.edge), 'Không có') +
        (nEdge ? secOf('Trong nhãn cạnh', rows.filter((x) => x.edge), 'Không có') : '');
      // Tổng kết + Trước / Sau nằm ở thanh trên, luôn thấy khi cuộn danh sách kết quả
      if (r.hits.length) {
        nav = `<div class="vnav"><span class="vsum ${noSet ? 'warn' : ''}" style="margin:0;padding:3px 8px">${esc(sumTxt)}</span><span class="sp"></span>
          <button class="b sm" id="vsPrev" title="Shift+Enter">‹ Trước</button><span class="muted">${r.cur + 1}/${r.hits.length} · ${esc(hitName(r.hits[r.cur]))}</span><button class="b sm" id="vsNext" title="Enter">Sau ›</button></div>`;
      }
      main = r.hits.length ? `
        ${noSet ? '<div class="note w" style="margin:0 0 6px">Không node nào gán biến này trong kịch bản đang mở. Có thể nó đến từ Load field của API, từ kịch bản khác, hoặc chưa được gán (lỗi).</div>' : ''}
        ${r.covered ? '<div class="note w" style="margin:0 0 6px">Node này nằm sát mép kịch bản nên đang bị panel che. Kéo panel sang bên hoặc bấm – để thu nhỏ.</div>' : ''}
        ${r.contains ? secContains() : sec('set') + sec('use') + sec('route')}`
        : `<div class="vsum warn" style="margin-top:0">${r.contains ? 'Không có node hay nhãn cạnh nào chứa chuỗi' : 'Không có node nào dùng biến'} "${esc(r.q)}"</div>
           ${!r.contains && r.suggestions && r.suggestions.length ? `<div class="vsec">Có phải bạn tìm</div>
             ${r.suggestions.map((x) => `<div class="vrow" data-vsq="${esc(x.name)}"><span class="vid">#${esc(x.name)}</span><span class="muted">node ${esc(x.nodes.join(', '))}</span></div>`).join('')}` : ''}
           ${r.contains ? '' : '<div class="muted" style="margin-top:6px">Tìm theo tên API, mã lỗi hoặc câu chữ trên màn hình thì tích <b>Chứa chuỗi</b> (Alt+C).</div>'}`;
      // Có kết quả và đã dừng gõ một lúc thì lưu vào "Tìm gần đây"
      clearTimeout(vsRecentTimer);
      if (r.hits.length) vsRecentTimer = setTimeout(() => { if (vs.result && vs.result.q === r.q && vs.text.trim() === r.q) vsRemember(r.q, r.contains); }, 1500);
    } else {
      main = '<div class="muted">Đang tìm…</div>';
    }
    // Ô tìm và hai ô tích ở thanh trên, chỉ dựng một lần để không làm mất chữ đang gõ
    if (subEl.dataset.v !== 'search' || !$('#sq')) {
      setSub(`
        <div class="row">
          <input class="f" id="sq" placeholder="${esc(vsPlaceholder())}" value="${esc(q)}" style="flex:1" autocomplete="off" spellcheck="false">
          <button class="b" id="vsClear" title="Tắt tìm (Esc)" aria-label="Tắt tìm">✕</button>${HELP_BTN}
        </div>
        <div class="row" style="gap:14px">
          <label class="inline" title="Alt+C"><input type="checkbox" id="vsContains" ${settings.vsContains ? 'checked' : ''}> Chứa chuỗi</label>
          <label class="inline"><input type="checkbox" id="vsDim" ${settings.vsDim !== false ? 'checked' : ''}> Làm mờ node khác</label>
          <span class="kbd" style="margin-left:auto">Enter / Shift+Enter: sau / trước · Esc: tắt</span>
        </div>
        <div id="vsNav"></div>`);
      const input = $('#sq');
      input.oninput = () => { vs.text = input.value; clearTimeout(vsTimer); vsTimer = setTimeout(() => vsSearch(input.value), 180); };
      input.onkeydown = (e) => {
        if (e.altKey && (e.code === 'KeyC' || e.key === 'c' || e.key === 'C')) { e.preventDefault(); vsSetContains(!settings.vsContains); return; }
        if (e.key !== 'Enter') return;
        e.preventDefault();
        clearTimeout(vsTimer);
        const cur = vs.result;
        if (!cur || cur.q !== input.value.trim()) { vsSearch(input.value); return; }
        if (cur.hits.length) { vsRemember(cur.q, cur.contains); vsSend('go', { k: cur.cur + (e.shiftKey ? -1 : 1), avoid: panelRect() }); }
      };
      $('#vsClear').onclick = () => vsOff();
      $('#vsContains').onchange = (e) => vsSetContains(e.target.checked);
      $('#vsDim').onchange = async (e) => { settings.vsDim = e.target.checked; await store.set(K_SETTINGS, settings); if (vs.text.trim()) vsSearch(vs.text); };
    } else if ($('#sq').value !== q && shadow.activeElement !== $('#sq')) {
      $('#sq').value = q; // đổi từ bên ngoài (bấm gợi ý, mở từ kết quả test)
    }
    $('#vsNav').innerHTML = nav;
    $('#vsNav').hidden = !nav;
    body.innerHTML = `${vs.error ? `<div class="err">${esc(vs.error)}</div>` : ''}${main}`;
    const rt = $('#vsRetry'); if (rt) rt.onclick = () => { vs.available = null; render(); vsSend('status'); };
    const pv = $('#vsPrev'); if (pv) pv.onclick = () => vsSend('go', { k: r.cur - 1, avoid: panelRect() });
    const nx = $('#vsNext'); if (nx) nx.onclick = () => vsSend('go', { k: r.cur + 1, avoid: panelRect() });
    body.querySelectorAll('[data-vsgo]').forEach((el) => el.onclick = () => { vsRemember(r.q, r.contains); vsSend('go', { k: +el.dataset.vsgo, avoid: panelRect() }); });
    body.querySelectorAll('[data-vsq]').forEach((el) => el.onclick = () => { vs.text = el.dataset.vsq; $('#sq').value = vs.text; vsSearch(vs.text); });
    body.querySelectorAll('[data-vsrecent]').forEach((el) => el.onclick = () => {
      const x = (settings.vsRecent || [])[+el.dataset.vsrecent];
      if (!x) return;
      vs.text = x.q; $('#sq').value = x.q;
      if (!!settings.vsContains !== !!x.contains) vsSetContains(x.contains); else vsSearch(x.q);
      $('#sq').focus();
    });
  }

  // ---------- So sánh kịch bản ----------
  // Hai ô Nguồn / Đích, bấm thì chụp kịch bản đang mở. Hai ô được lưu (dùng chung mọi môi trường) nên
  // chụp ở staging rồi sang UAT chụp tiếp vẫn được. Đủ hai ô thì bấm Đối chiếu.
  const cmp = { src: null, dst: null, result: null, shown: false, cur: 0, located: true, confirmName: false, pending: '', error: '', open: {} };
  const saveCompare = () => store.set(K_COMPARE, { src: cmp.src, dst: cmp.dst });
  const sidOf = (path) => (String(path || '').match(/config-ussd\/(\d+)/) || [])[1] || '';
  const isCurrentPage = (snap) => snap && snap.host === location.host && snap.sid && snap.sid === sidOf(location.pathname);
  const fmtTime = (t) => new Date(t).toLocaleString('vi-VN', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
  const firstLine = (t) => String(t || '').split('\n').map((x) => x.trim()).find(Boolean) || '';

  // Hai ô dùng chung mọi tab: luôn đọc lại từ bộ nhớ trước khi hiển thị hay ghi,
  // để tab mở từ trước không cầm bản cũ rồi ghi đè ô vừa chụp ở tab khác
  const snapId = (x) => (x ? `${x.host}|${x.sid}|${x.at}` : '');
  async function cmpSync() {
    const saved = (await store.get(K_COMPARE, {})) || {};
    const src = saved.src || null, dst = saved.dst || null;
    const changed = snapId(src) !== snapId(cmp.src) || snapId(dst) !== snapId(cmp.dst);
    cmp.src = src; cmp.dst = dst;
    if (changed) cmpReset();
    return changed;
  }
  async function openCompare() {
    $('#panel').hidden = false;
    view = { name: 'compare' };
    await cmpSync();
    render(); updateChips();
  }
  // Tab khác vừa chụp / xoá / đổi chỗ → cập nhật ngay
  const onCompareStored = async () => { if (await cmpSync() && view.name === 'compare') render(); };
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch[K_COMPARE]) onCompareStored(); }); } catch (e) { /* không có chrome.storage */ }
  window.addEventListener('storage', (e) => { if (e.key === K_COMPARE) onCompareStored(); });
  function cmpSnap(slot) {
    cmp.pending = slot; cmp.error = '';
    render();
    vsSend('snapshot', { slot });
  }
  async function cmpOnSnapshot(m) {
    cmp.pending = '';
    if (!m.snap) { cmp.error = m.error || 'Không chụp được kịch bản.'; render(); return; }
    await cmpSync();
    cmp[m.slot] = m.snap;
    cmpReset();
    await saveCompare();
    render();
  }
  function cmpReset() {
    cmp.result = null; cmp.confirmName = false; cmp.open = {};
    if (cmp.shown) cmpHide();
  }
  function cmpHide() { vsSend('diffOff'); cmp.shown = false; updateChips(); }

  // So từng dòng (LCS), đủ nhanh cho nội dung một node
  function lineDiff(a, b) {
    const A = a.split('\n'), B = b.split('\n');
    const n = A.length, m = B.length;
    const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const out = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { out.push([' ', A[i]]); i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) out.push(['-', A[i++]]);
      else out.push(['+', B[j++]]);
    }
    while (i < n) out.push(['-', A[i++]]);
    while (j < m) out.push(['+', B[j++]]);
    return out;
  }
  const LABEL_KEYS = ['text', 'label', 'condition', 'value', 'name'];
  function edgeLabel(l) {
    for (const k of LABEL_KEYS) if (l[k] !== undefined && l[k] !== null) return String(l[k]);
    const rest = Object.fromEntries(Object.entries(l).filter(([k]) => !['from', 'to', 'key'].includes(k)));
    return Object.keys(rest).length ? JSON.stringify(rest) : '';
  }
  function similarity(a, b) {
    const sa = new Set(a.split('\n').map((x) => x.trim()).filter(Boolean));
    const sb = new Set(b.split('\n').map((x) => x.trim()).filter(Boolean));
    if (!sa.size || !sb.size) return 0;
    let inter = 0; for (const x of sa) if (sb.has(x)) inter++;
    return inter / (sa.size + sb.size - inter);
  }

  function diffSnapshots(A, B, opt) {
    const norm = (t) => {
      let x = String(t == null ? '' : t);
      if (opt.ignoreWs) x = x.replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').replace(/\n+$/, '');
      return x;
    };
    const IGNORE = new Set(['stroke', 'figure', 'content', 'key', 'id', ...(opt.ignorePos ? ['loc', 'size'] : [])]);
    const keyOf = (n) => String(n.key);
    const mapA = new Map(A.nodes.map((n) => [keyOf(n), n]));
    const mapB = new Map(B.nodes.map((n) => [keyOf(n), n]));
    const byKey = (a, b) => (Number(a.key) - Number(b.key)) || String(a.key).localeCompare(String(b.key));
    const changed = [], added = [], removed = [];
    for (const [k, nb] of mapB) {
      const na = mapA.get(k);
      if (!na) { added.push({ key: nb.key, text: String(nb.content || ''), loc: nb.loc, size: nb.size }); continue; }
      const ca = norm(na.content), cb = norm(nb.content);
      const fields = [];
      for (const f of new Set([...Object.keys(na), ...Object.keys(nb)])) {
        if (IGNORE.has(f)) continue;
        const va = JSON.stringify(na[f]), vb = JSON.stringify(nb[f]);
        if (va !== vb) fields.push({ f, a: na[f], b: nb[f] });
      }
      if (ca !== cb || fields.length) changed.push({ key: nb.key, text: String(nb.content || ''), lines: ca !== cb ? lineDiff(ca, cb) : null, fields });
    }
    for (const [k, na] of mapA) if (!mapB.has(k)) removed.push({ key: na.key, text: String(na.content || ''), loc: na.loc, size: na.size });
    // Node "xoá" và "thêm" gần giống nhau: có thể là cùng một node nhưng khác ID (chưa đồng bộ)
    for (const r of removed) {
      let best = null, bestS = 0;
      for (const a of added) { const sc = similarity(norm(r.text), norm(a.text)); if (sc > bestS) { bestS = sc; best = a; } }
      if (best && bestS >= 0.5) { r.maybe = best.key; best.maybe = r.key; }
    }
    // Cạnh: nhóm theo cặp from→to
    const group = (links) => {
      const g = new Map();
      for (const l of links) { const k = `${l.from}>${l.to}`; if (!g.has(k)) g.set(k, []); g.get(k).push(norm(edgeLabel(l))); }
      return g;
    };
    const gA = group(A.links), gB = group(B.links);
    let edges = [];
    const pairOf = (k) => { const i = k.indexOf('>'); return [k.slice(0, i), k.slice(i + 1)]; };
    for (const k of new Set([...gA.keys(), ...gB.keys()])) {
      const [from, to] = pairOf(k);
      const la = [...(gA.get(k) || [])], lb = [...(gB.get(k) || [])];
      // bỏ các nhãn trùng nhau ở hai bên
      for (let i = la.length - 1; i >= 0; i--) { const j = lb.indexOf(la[i]); if (j >= 0) { la.splice(i, 1); lb.splice(j, 1); } }
      while (la.length && lb.length) edges.push({ kind: 'label', from, to, a: la.shift(), b: lb.shift() });
      la.forEach((x) => edges.push({ kind: 'removed', from, to, a: x }));
      lb.forEach((x) => edges.push({ kind: 'added', from, to, b: x }));
    }
    // cạnh xoá + cạnh thêm cùng điểm đầu, cùng nhãn → đổi đích
    const rem = edges.filter((e) => e.kind === 'removed');
    for (const r of rem) {
      const ad = edges.find((e) => e.kind === 'added' && e.from === r.from && e.b === r.a && !e.used);
      if (ad) { ad.used = true; r.used = true; edges.push({ kind: 'target', from: r.from, to: ad.to, toOld: r.to, b: ad.b }); }
    }
    edges = edges.filter((e) => !e.used).sort((x, y) => (Number(x.from) - Number(y.from)) || (Number(x.to) - Number(y.to)));
    changed.sort(byKey); added.sort(byKey); removed.sort(byKey);
    return { changed, added, removed, edges, same: !changed.length && !added.length && !removed.length && !edges.length };
  }

  // Các mục để tô lên graph đang mở (bản Đích hoặc bản Nguồn).
  // Node có trên graph đang mở → viền màu; node chỉ có ở bản kia → "bóng ma" nét đứt ở vị trí của nó bên bản kia.
  // added = có ở Nguồn, thiếu ở Đích (cần thêm); removed = có ở Đích, không có ở Nguồn (cần xoá)
  function overlayItems(r, side) {
    const items = [];
    const idx = {};
    const push = (id, it) => { idx[id] = items.length; items.push(it); };
    const ghost = (x, kind) => ({ kind, key: x.key, ghost: true, loc: x.loc, size: x.size, text: x.text });
    r.changed.forEach((x) => push('c' + x.key, { kind: 'changed', key: x.key }));
    r.added.forEach((x) => push('a' + x.key, side === 'src' ? { kind: 'added', key: x.key } : ghost(x, 'added')));
    r.removed.forEach((x) => push('r' + x.key, side === 'dst' ? { kind: 'removed', key: x.key } : ghost(x, 'removed')));
    r.edges.forEach((e, i) => {
      if (e.kind === 'label') push('e' + i, { kind: 'edge', from: e.from, to: e.to });
      else if (e.kind === 'target') push('e' + i, { kind: 'edge', from: e.from, to: side === 'dst' ? e.toOld : e.to });
      else if (e.kind === 'added' && side === 'src') push('e' + i, { kind: 'edge', from: e.from, to: e.to });
      else if (e.kind === 'removed' && side === 'dst') push('e' + i, { kind: 'edge', from: e.from, to: e.to });
    });
    return { items, idx };
  }
  // Graph đang mở là bản nào. Cùng kịch bản, cùng môi trường (so trước/sau khi sửa) thì cả hai đều khớp:
  // graph hiện tại gần với lần chụp sau cùng nhất
  const openSide = () => {
    const d = isCurrentPage(cmp.dst), s2 = isCurrentPage(cmp.src);
    if (d && s2) return cmp.src.at >= cmp.dst.at ? 'src' : 'dst';
    return d ? 'dst' : s2 ? 'src' : '';
  };

  function cmpRun() {
    if (!cmp.src || !cmp.dst) return;
    if (cmp.src.name !== cmp.dst.name && !cmp.confirmName) { cmp.confirmName = 'ask'; render(); return; }
    // So theo chiều Đích → Nguồn: kết quả là những gì Đích cần sửa để giống Nguồn
    // (dòng − là nội dung đang có ở Đích, dòng + là nội dung của Nguồn)
    cmp.result = diffSnapshots(cmp.dst, cmp.src, { ignorePos: settings.cmpIgnorePos !== false, ignoreWs: settings.cmpIgnoreWs !== false });
    cmp.open = {};
    const side = openSide();
    const ov = overlayItems(cmp.result, side);
    cmp.ov = ov; cmp.cur = 0; cmp.side = side;
    if (side && !cmp.result.same && ov.items.length) vsSend('diffShow', { items: ov.items, dim: true, avoid: panelRect() });
    else if (cmp.shown) cmpHide();
    render();
  }

  function edgeText(e) {
    const q = (x) => `"${x}"`;
    if (e.kind === 'label') return `Cạnh ${e.from} → ${e.to}: nhãn ${q(e.a)} (Đích) → ${q(e.b)} (Nguồn)`;
    if (e.kind === 'added') return `Cạnh ${e.from} → ${e.to}: cần thêm${e.b ? ` (nhãn ${q(e.b)})` : ''}`;
    if (e.kind === 'removed') return `Cạnh ${e.from} → ${e.to}: cần xoá${e.a ? ` (nhãn ${q(e.a)})` : ''}`;
    return `Cạnh ${e.from} (nhãn ${q(e.b)}): Đích trỏ tới ${e.toOld}, Nguồn trỏ tới ${e.to}`;
  }

  function cmpReport() {
    const r = cmp.result, A = cmp.src, B = cmp.dst;
    const line = (s) => `${s.host} · ${fmtTime(s.at)} · ${s.nodes.length} node, ${s.links.length} cạnh`;
    const out = [`So sánh kịch bản: ${A.name}${A.name !== B.name ? ` (Đích: ${B.name})` : ''}`, `Nguồn: ${line(A)}`, `Đích: ${line(B)}`];
    if (r.same) { out.push('Kết quả: Đích đã giống Nguồn' + (settings.cmpIgnorePos !== false ? ' (bỏ qua vị trí)' : '')); return out.join('\n'); }
    out.push(`Đích cần cập nhật theo Nguồn: ${r.changed.length} node sửa, ${r.added.length} node thêm, ${r.removed.length} node xoá, ${r.edges.length} thay đổi cạnh`);
    if (r.changed.length) out.push(`- Sửa node: ${r.changed.map((x) => x.key).join(', ')}`);
    if (r.added.length) out.push(`- Thêm node (có ở Nguồn, thiếu ở Đích): ${r.added.map((x) => x.key + (x.maybe != null ? ` (giống node ${x.maybe} ở Đích, có thể khác ID)` : '')).join(', ')}`);
    if (r.removed.length) out.push(`- Xoá node (có ở Đích, không có ở Nguồn): ${r.removed.map((x) => x.key).join(', ')}`);
    r.edges.forEach((e) => out.push(`- ${edgeText(e)}`));
    return out.join('\n');
  }

  function renderCompare(body) {
    const slotHtml = (slot, title) => {
      const s = cmp[slot];
      const busy = cmp.pending === slot;
      const here = s && isCurrentPage(s);
      return `<div class="slot ${s ? 'filled' : ''}">
        <span class="sl">${title}</span>
        ${s ? `<span class="sn">${esc(s.name)}</span>
          <span class="sm2">${esc(s.host)} · ${esc(fmtTime(s.at))}${here ? ' · đang mở' : ''}</span>
          <span class="sm2">${s.nodes.length} node · ${s.links.length} cạnh</span>` : '<span class="muted">Chưa chụp</span>'}
        <div class="sb">
          <button class="b sm ${s ? '' : 'p'}" data-snap="${slot}" ${busy ? 'disabled' : ''}>${busy ? 'Đang chụp…' : (s ? 'Chụp lại' : 'Chụp kịch bản đang mở')}</button>
          ${s ? `<button class="b sm" data-clear="${slot}">Xoá</button>` : ''}
        </div>
      </div>`;
    };
    const r = cmp.result;
    let res = '';
    let bar = ''; // thanh Trước / Sau / Copy báo cáo ở thanh trên
    if (cmp.confirmName === 'ask') {
      res = `<div class="dsum">Hai bản có tên khác nhau: Nguồn là "${esc(cmp.src.name)}", Đích là "${esc(cmp.dst.name)}". Vẫn đối chiếu?
        <div class="row" style="margin:6px 0 0"><button class="b sm p" id="cmpYes">Vẫn đối chiếu</button><button class="b sm" id="cmpNo">Huỷ</button></div></div>`;
    } else if (r) {
      const curItem = cmp.shown && cmp.ov ? cmp.cur : -1;
      const ovIdx = (id) => (cmp.ov && id in cmp.ov.idx ? cmp.ov.idx[id] : -1);
      const head = (id, kind, label, key, text) => {
        const k = ovIdx(id);
        return `<div class="drow ${k >= 0 && k === curItem ? 'cur' : ''}"><div class="dh" data-dtoggle="${id}" ${k >= 0 ? `data-dgo="${k}"` : ''}>
          <span class="dk ${kind}">${label}</span><span class="vid">${key !== '' ? 'ID ' + esc(key) : ''}</span><span class="dt">${esc(text)}</span>
          <span class="kbd">${cmp.open[id] ? 'Thu gọn' : 'Chi tiết'}</span></div>`;
      };
      const ld = (lines) => `<div class="ld">${lines.map(([t, l]) => `<div class="${t === '+' ? 'a' : t === '-' ? 'r' : 'c'}">${t === ' ' ? '&nbsp;' : t} ${esc(l) || '&nbsp;'}</div>`).join('')}</div>`;
      const fieldsHtml = (fs) => fs.length ? `<div class="muted" style="margin:6px 0 2px">Thuộc tính khác (Đích → Nguồn):</div>${fs.map((x) => `<div class="muted"><code>${esc(x.f)}</code>: ${esc(x.a === undefined ? '(không có)' : JSON.stringify(x.a))} → ${esc(x.b === undefined ? '(không có)' : JSON.stringify(x.b))}</div>`).join('')}` : '';
      const sec = (title, list) => list.length ? `<div class="vsec">${title} (${list.length})</div>${list.join('')}` : '';
      const changed = r.changed.map((x) => head('c' + x.key, 'changed', 'Sửa', x.key, firstLine(x.text)) +
        (cmp.open['c' + x.key] ? `<div class="dd">${x.lines ? ld(x.lines) : ''}${fieldsHtml(x.fields)}</div>` : '') + '</div>');
      const added = r.added.map((x) => head('a' + x.key, 'added', 'Thêm', x.key, firstLine(x.text)) +
        (cmp.open['a' + x.key] ? `<div class="dd">${ld(x.text.split('\n').map((l) => ['+', l]))}</div>` : '') +
        (x.maybe != null ? `<div class="dd maybe">Nội dung giống node ${esc(x.maybe)} ở Đích: có thể là cùng một node nhưng khác ID (chưa đồng bộ).</div>` : '') + '</div>');
      const removed = r.removed.map((x) => head('r' + x.key, 'removed', 'Xoá', x.key, firstLine(x.text)) +
        (cmp.open['r' + x.key] ? `<div class="dd">${ld(x.text.split('\n').map((l) => ['-', l]))}</div>` : '') +
        (x.maybe != null ? `<div class="dd maybe">Nội dung giống node ${esc(x.maybe)} ở Nguồn: có thể là cùng một node nhưng khác ID (chưa đồng bộ).</div>` : '') + '</div>');
      const edges = r.edges.map((e, i) => head('e' + i, 'edge', 'Cạnh', '', edgeText(e)) +
        (cmp.open['e' + i] ? `<div class="dd">${e.kind === 'label' ? ld([['-', e.a], ['+', e.b]]) : `<div class="muted">${esc(edgeText(e))}</div>`}</div>` : '') + '</div>');
      const here = !!cmp.side;
      const total = cmp.ov ? cmp.ov.items.length : 0;
      bar = `<div class="row">
             ${!r.same && here && total ? (cmp.shown
               ? `<button class="b sm" id="dPrev">‹ Trước</button><span class="muted">Thay đổi ${cmp.cur + 1}/${total}</span><button class="b sm" id="dNext">Sau ›</button><button class="b sm" id="dHide">Tắt tô</button>`
               : '<button class="b sm" id="dShow">Tô lên graph</button>') : `<span class="muted">${r.same ? 'Không có thay đổi' : `${r.changed.length + r.added.length + r.removed.length + r.edges.length} thay đổi`}</span>`}
             <button class="b sm" id="cmpCopy" style="margin-left:auto">Copy báo cáo</button>
           </div>`;
      res = r.same
        ? `<div class="dsum same">Đích đã giống Nguồn${settings.cmpIgnorePos !== false ? ' (bỏ qua vị trí)' : ''}.</div>`
        : `<div class="dsum">Đích cần cập nhật: ${r.changed.length} node sửa · ${r.added.length} thêm · ${r.removed.length} xoá · ${r.edges.length} thay đổi cạnh</div>
           <div class="muted" style="margin:-2px 0 6px">Dòng <b style="color:#991b1b">−</b> là nội dung đang có ở Đích, dòng <b style="color:#166534">+</b> là nội dung của Nguồn cần đưa sang Đích.${here ? ` Graph đang mở là bản <b>${cmp.side === 'dst' ? 'Đích' : 'Nguồn'}</b>; node chỉ có ở bản kia được vẽ nét đứt.` : ''}</div>
           ${!here ? `<div class="muted" style="margin-bottom:6px">Mở bản Đích (${esc(cmp.dst.host)}) hoặc bản Nguồn (${esc(cmp.src.host)}) của kịch bản này để xem thay đổi được tô trên graph.</div>` : ''}
           ${cmp.shown && cmp.located === false ? '<div class="note w">Không tìm thấy vị trí của thay đổi này trên graph.</div>' : ''}
           ${sec('Cần sửa', changed)}${sec('Cần thêm vào Đích', added)}${sec('Cần xoá khỏi Đích', removed)}${sec('Cạnh', edges)}`;
    }
    setSub(`<div class="row"><span class="ttl">So sánh kịch bản</span><span class="sp"></span>
        <button class="b ${cmp.src && cmp.dst ? 'p' : ''}" id="cmpRun" ${cmp.src && cmp.dst ? '' : 'disabled'} title="${cmp.src && cmp.dst ? '' : 'Chụp đủ Nguồn và Đích trước'}">Đối chiếu</button>${HELP_BTN}</div>${bar}`);
    body.innerHTML = `
      <div class="muted" style="margin-bottom:8px"><b>Nguồn</b> là bản mới, chuẩn để làm theo (vd staging). <b>Đích</b> là bản cần cập nhật (vd sandbox, UAT). Bấm <b>Chụp</b> để lưu kịch bản đang mở vào từng ô; hai ô dùng chung mọi tab và môi trường.</div>
      <div class="slots">${slotHtml('src', 'NGUỒN')}<button class="b sm swap" id="cmpSwap" title="Đổi chỗ Nguồn và Đích" ${cmp.src || cmp.dst ? '' : 'disabled'}>⇄</button>${slotHtml('dst', 'ĐÍCH')}</div>
      <div class="row" style="gap:14px;margin-top:8px">
        <label class="inline"><input type="checkbox" id="cmpPos" ${settings.cmpIgnorePos !== false ? 'checked' : ''}> Bỏ qua thay đổi vị trí</label>
        <label class="inline"><input type="checkbox" id="cmpWs" ${settings.cmpIgnoreWs !== false ? 'checked' : ''}> Bỏ qua khoảng trắng thừa</label>
      </div>
      ${cmp.error ? `<div class="err">${esc(cmp.error)}</div>` : ''}
      ${res}`;

    body.querySelectorAll('[data-snap]').forEach((b) => b.onclick = () => cmpSnap(b.dataset.snap));
    body.querySelectorAll('[data-clear]').forEach((b) => b.onclick = async () => { await cmpSync(); cmp[b.dataset.clear] = null; cmpReset(); await saveCompare(); render(); });
    $('#cmpSwap').onclick = async () => { await cmpSync(); [cmp.src, cmp.dst] = [cmp.dst, cmp.src]; cmpReset(); await saveCompare(); render(); };
    $('#cmpPos').onchange = async (e) => { settings.cmpIgnorePos = e.target.checked; await store.set(K_SETTINGS, settings); if (cmp.result) cmpRun(); };
    $('#cmpWs').onchange = async (e) => { settings.cmpIgnoreWs = e.target.checked; await store.set(K_SETTINGS, settings); if (cmp.result) cmpRun(); };
    $('#cmpRun').onclick = async () => { if (await cmpSync()) { render(); toast('Ô Nguồn/Đích vừa được cập nhật từ tab khác, kiểm tra lại rồi bấm Đối chiếu.'); return; } cmpRun(); };
    const y = $('#cmpYes'); if (y) y.onclick = () => { cmp.confirmName = true; cmpRun(); };
    const n = $('#cmpNo'); if (n) n.onclick = () => { cmp.confirmName = false; render(); };
    const cp = $('#cmpCopy'); if (cp) cp.onclick = async () => {
      const txt = cmpReport();
      if (await copyText(txt)) { cp.textContent = 'Đã copy'; toast('Đã copy báo cáo so sánh.'); } else showText('Không copy tự động được. Bấm Ctrl+C để copy:', txt);
    };
    const sh = $('#dShow'); if (sh) sh.onclick = () => vsSend('diffShow', { items: cmp.ov.items, dim: true, avoid: panelRect() });
    const hd = $('#dHide'); if (hd) hd.onclick = () => { cmpHide(); render(); };
    const pv = $('#dPrev'); if (pv) pv.onclick = () => vsSend('diffGo', { k: cmp.cur - 1, avoid: panelRect() });
    const nx = $('#dNext'); if (nx) nx.onclick = () => vsSend('diffGo', { k: cmp.cur + 1, avoid: panelRect() });
    body.querySelectorAll('[data-dtoggle]').forEach((el) => el.onclick = () => {
      const id = el.dataset.dtoggle;
      cmp.open[id] = !cmp.open[id];
      if (el.dataset.dgo !== undefined && cmp.shown) vsSend('diffGo', { k: +el.dataset.dgo, avoid: panelRect() });
      render();
    });
  }

  // ---------- Soát lỗi kịch bản ----------
  const LINT_LEVEL = { error: 'Lỗi', warn: 'Cảnh báo', info: 'Gợi ý' };
  function lintRun(show, k) {
    lint.busy = true;
    lint.goFirst = !!show && k === undefined; // soát xong thì nhảy tới dòng đầu của danh sách
    lint.scrolledTo = null;
    vsSend('lint', { show: !!show, k, info: settings.lintInfo !== false, maxChars: limits().maxChars, avoid: panelRect() });
  }
  function lintHide() { vsSend('lintOff'); lint.shown = false; updateChips(); }
  function openLint() {
    $('#panel').hidden = false;
    view = { name: 'lint' };
    // Đang tô thì danh sách đã tự cập nhật theo graph: không soát lại để graph không bị nhảy
    if (!lint.shown) { lint.tries = 0; lintRun(true); }
    render(); updateChips();
  }
  function lintOnResult(m) {
    lint.busy = false;
    if (!m.available) {
      lint.result = null; lint.shown = false; lint.unavailable = true;
      // Graph của CMS có thể chưa tải xong (vd vừa F5): thử lại vài lần
      if (view.name === 'lint' && lint.tries < 10) { lint.tries++; setTimeout(() => { if (view.name === 'lint' && !lint.result) lintRun(true); }, 1500); }
    } else {
      lint.unavailable = false; lint.result = m; lint.shown = m.shown; lint.cur = m.cur;
      if (m.located !== undefined) lint.located = m.located !== false;
      if (m.shown) { vs.active = false; vs.result = null; cmp.shown = false; } // graph chỉ bật một chế độ tô
    }
    updateChips();
    if (view.name === 'lint') render();
  }
  // Gom lỗi theo loại để danh sách gọn: mỗi nhóm là một dropdown
  const LINT_GROUPS = [
    ['api', 'Node gọi API (HTTP / HTTP_MENU / MENU)', ['timeout', 'menuback', 'menuerror', 'menunok']],
    ['default', 'Nhánh default', ['nodefault', 'dns']],
    ['flow', 'Luồng đi (node cụt, không tới được…)', ['dangling', 'unreach', 'deadend', 'endout']],
    ['label', 'Nhãn cạnh (trùng, chồng nhau, regex…)', ['dup', 'regex', 'label', 'overlap']],
    ['screen', 'Màn hình và menu', ['long', 'menu']],
  ];
  const LINT_RANK = { error: 0, warn: 1, info: 2 };
  function lintGroups(list) {
    const known = new Set(LINT_GROUPS.flatMap((g) => g[2]));
    const gs = LINT_GROUPS.map(([id, name, rules]) => ({ id, name, rows: list.filter((i) => rules.includes(i.rule)) }));
    gs.push({ id: 'other', name: 'Khác', rows: list.filter((i) => !known.has(i.rule)) });
    return gs.filter((g) => g.rows.length).map((g) => {
      g.rows.sort((a, b) => LINT_RANK[a.level] - LINT_RANK[b.level] || (+a.key || 0) - (+b.key || 0));
      g.counts = { error: 0, warn: 0, info: 0 }; g.rows.forEach((i) => g.counts[i.level]++);
      g.worst = g.rows[0].level;
      return g;
    }).sort((a, b) => LINT_RANK[a.worst] - LINT_RANK[b.worst]);
  }
  const lintWhere = (i) => (i.edge ? `Cạnh ${i.from} → ${i.to}` : `ID ${i.key}`);
  const lintVisible = (r) => r.issues.filter((i) => settings.lintInfo !== false || i.level !== 'info');
  function lintReport() {
    const r = lint.result;
    const sid = (location.pathname.match(/config-ussd\/(\d+)/) || [])[1];
    const list = lintVisible(r);
    const out = [`Soát lỗi kịch bản: ${r.name || 'Kịch bản'} (${location.host}${sid ? ', ID ' + sid : ''})`,
      `${r.counts.error} lỗi · ${r.counts.warn} cảnh báo · ${r.counts.info} gợi ý · ${r.nodes} node, ${r.links} cạnh`];
    if (!list.length) out.push('Không thấy lỗi nào.');
    lintGroups(list).forEach((g) => {
      out.push('', `## ${g.name} (${g.rows.length})`);
      g.rows.forEach((i) => out.push(`- [${LINT_LEVEL[i.level]}] ${lintWhere(i)}: ${i.title}. ${i.detail}`));
    });
    return out.join('\n');
  }
  function renderLint(body) {
    const r = lint.result;
    const list = r ? lintVisible(r) : [];
    const hiddenInfo = r && settings.lintInfo === false ? r.counts.info : 0;
    // Trước / Sau đi theo thứ tự dòng trên danh sách (theo nhóm), mỗi vị trí trên graph một lần
    const order = [...new Set(lintGroups(list).flatMap((g) => g.rows.map((i) => i.item)).filter((k) => k >= 0))];
    if (lint.goFirst && r && !lint.busy) {
      lint.goFirst = false;
      if (lint.shown && order.length && order[0] !== lint.cur) vsSend('lintGo', { k: order[0], avoid: panelRect() });
    }
    const pos = order.indexOf(lint.cur);
    const step = (d) => order.length && vsSend('lintGo', { k: order[((pos < 0 ? (d > 0 ? -1 : 0) : pos) + d + order.length) % order.length], avoid: panelRect() });
    let bar = '';
    if (r) {
      const nav = lint.shown && r.items
        ? `<button class="b sm" id="lPrev">‹ Trước</button><span class="muted">Vị trí ${pos + 1}/${order.length}</span><button class="b sm" id="lNext">Sau ›</button>` : '';
      bar = `<div class="row">${list.length ? (lint.shown ? nav + '<button class="b sm" id="lHide">Tắt tô</button>' : '<button class="b sm" id="lShow">Tô lên graph</button>') : ''}
        <button class="b sm" id="lCopy" style="margin-left:auto">Copy báo cáo</button></div>`;
    }
    setSub(`<div class="row"><span class="ttl">Soát lỗi kịch bản</span><span class="sp"></span>
      <button class="b p" id="lRun" ${lint.busy ? 'disabled' : ''} title="Soát lại kịch bản đang mở">${lint.busy ? 'Đang soát…' : 'Soát lại'}</button>${HELP_BTN}</div>${bar}`);
    if (!r) {
      body.innerHTML = lint.unavailable
        ? '<div class="muted">Không thấy kịch bản trên trang này. Mở một kịch bản (Config USSD → Edit) rồi bấm <b>Soát lại</b>.</div>'
        : '<div class="muted">Đang soát…</div>';
    } else {
      const groups = lintGroups(list);
      // Vừa đi Trước/Sau tới một lỗi nằm trong nhóm đang thu gọn thì mở nhóm đó ra
      const curGroup = lint.shown ? groups.find((g) => g.rows.some((i) => i.item >= 0 && i.item === lint.cur)) : null;
      if (curGroup && lint.lastCur !== lint.cur && (settings.lintClosed || {})[curGroup.id]) {
        settings.lintClosed = { ...settings.lintClosed }; delete settings.lintClosed[curGroup.id];
        store.set(K_SETTINGS, settings);
      }
      lint.lastCur = lint.shown ? lint.cur : null;
      const closed = settings.lintClosed || {};
      const isOpen = (g) => !closed[g.id];
      const row = (i) => `<div class="drow ${i.item >= 0 ? 'lgo' : ''} ${lint.shown && i.item >= 0 && i.item === lint.cur ? 'cur' : ''}" ${i.item >= 0 ? `data-lgo="${i.item}"` : ''}>
          <div class="dh"><span class="dk lv-${i.level}">${LINT_LEVEL[i.level]}</span><span class="vid">${esc(i.edge ? i.from + ' → ' + i.to : 'ID ' + i.key)}</span><span class="lt">${esc(i.title)}</span></div>
          ${i.detail ? `<div class="ldet">${esc(i.detail)}</div>` : ''}</div>`;
      const grp = (g) => `<div class="lgrp" data-lgrp="${g.id}" title="Bấm để ${isOpen(g) ? 'thu gọn' : 'mở'} nhóm">
          <span class="lbar lv-${g.worst}"></span><span class="caret ${isOpen(g) ? 'open' : ''}">▸</span><span class="gn">${esc(g.name)}</span>
          <span class="gc">${['error', 'warn', 'info'].filter((lv) => g.counts[lv]).map((lv) => `<span class="dk lv-${lv}">${g.counts[lv]} ${LINT_LEVEL[lv].toLowerCase()}</span>`).join('')}</span></div>
        ${isOpen(g) ? `<div class="lgbody">${g.rows.map(row).join('')}</div>` : ''}`;
      const allOpen = groups.every((g) => !closed[g.id]);
      lint.groupIds = groups.map((g) => g.id);
      lint.allOpen = allOpen;
      body.innerHTML = `
        ${list.length
          ? `<div class="dsum">${r.name ? esc(r.name) + ': ' : ''}${r.counts.error} lỗi · ${r.counts.warn} cảnh báo · ${settings.lintInfo === false ? `${r.counts.info} gợi ý (đang ẩn)` : `${r.counts.info} gợi ý`}</div>`
          : `<div class="dsum same">${r.name ? esc(r.name) + ': ' : ''}không thấy lỗi nào trong ${r.nodes} node, ${r.links} cạnh${hiddenInfo ? ` (đang ẩn ${hiddenInfo} gợi ý)` : ''}.</div>`}
        <div class="row" style="gap:14px">
          <label class="inline"><input type="checkbox" id="lInfo" ${settings.lintInfo !== false ? 'checked' : ''}> Hiện gợi ý</label>
          <span class="muted" style="flex:1">${lint.shown ? 'Đang tô: sửa graph xong danh sách tự cập nhật.' : 'Bấm một dòng để tô và nhảy tới.'}</span>
          ${groups.length > 1 ? `<button class="b sm" id="lFold">${allOpen ? 'Thu gọn hết' : 'Mở hết'}</button>` : ''}
        </div>
        ${lint.shown && lint.located === false ? '<div class="note w">Không tìm thấy vị trí này trên graph.</div>' : ''}
        ${groups.map(grp).join('')}`;
    }
    $('#lRun').onclick = () => { lint.tries = 0; lintRun(true); render(); };
    const sh = $('#lShow'); if (sh) sh.onclick = () => lintRun(true);
    const hd = $('#lHide'); if (hd) hd.onclick = () => { lintHide(); render(); };
    const pv = $('#lPrev'); if (pv) pv.onclick = () => step(-1);
    const nx = $('#lNext'); if (nx) nx.onclick = () => step(1);
    const cp = $('#lCopy'); if (cp) cp.onclick = async () => {
      const txt = lintReport();
      if (await copyText(txt)) { cp.textContent = 'Đã copy'; toast('Đã copy báo cáo soát lỗi.'); } else showText('Không copy tự động được. Bấm Ctrl+C để copy:', txt);
    };
    const li = $('#lInfo'); if (li) li.onchange = async (e) => {
      settings.lintInfo = e.target.checked; await store.set(K_SETTINGS, settings);
      lintRun(false); render();
    };
    body.querySelectorAll('[data-lgo]').forEach((el) => el.onclick = () => {
      if (getSelection && String(getSelection()).trim()) return; // đang bôi đen để copy chữ thì không nhảy
      const k = +el.dataset.lgo;
      if (k < 0) return;
      if (lint.shown) vsSend('lintGo', { k, avoid: panelRect() }); else lintRun(true, k);
    });
    body.querySelectorAll('[data-lgrp]').forEach((el) => el.onclick = async () => {
      const id = el.dataset.lgrp, c = settings.lintClosed = { ...(settings.lintClosed || {}) };
      const open = !!el.querySelector('.caret.open');
      if (open) c[id] = true; else delete c[id];
      await store.set(K_SETTINGS, settings); render();
    });
    const fo = $('#lFold'); if (fo) fo.onclick = async () => {
      settings.lintClosed = {};
      if (lint.allOpen) lint.groupIds.forEach((id) => { settings.lintClosed[id] = true; });
      await store.set(K_SETTINGS, settings); render();
    };
    // Dòng đang tô nằm ngoài khung nhìn (do bấm Trước/Sau) thì cuộn tới
    // (render() đặt lại scrollTop sau khi vẽ nên cuộn ở lượt sau; chỉ cuộn khung danh sách, không cuộn trang CMS)
    const cur = lint.shown && body.querySelector('.drow.cur');
    if (cur && lint.scrolledTo !== lint.cur) {
      lint.scrolledTo = lint.cur;
      setTimeout(() => {
        if (!cur.isConnected) return;
        const b = body.getBoundingClientRect(), c = cur.getBoundingClientRect();
        if (c.top < b.top) body.scrollTop += c.top - b.top - 8;
        else if (c.bottom > b.bottom) body.scrollTop += Math.min(c.bottom - b.bottom + 8, c.top - b.top - 8);
      }, 0);
    }
  }

  function setFab(state) {
    const f = $('#fab');
    f.classList.remove('pass', 'fail', 'running');
    if (state) f.classList.add(state);
  }

  function stopRun() { abortRun = true; cancelAllWaits(); }

  // openResult: mở màn kết quả (khi chạy từ trang sửa / Chạy lại); mặc định ở lại danh sách
  async function runMany(list, opts = {}) {
    if (!list.length || running) return;
    running = true; abortRun = false; runbarDismissed = false;
    runInfo = { total: list.length, doneCount: 0, currentId: list[0].id };
    lastRuns = list.map((tc) => ({ caseId: tc.id, caseName: tc.name, jira: tc.jira, results: [], done: false, passed: false, transId: '' }));
    if (opts.openResult) view = { name: 'result' };
    setFab('running'); render();
    for (let i = 0; i < list.length; i++) {
      runInfo.currentId = list[i].id;
      if (abortRun) { lastRuns[i] = { ...lastRuns[i], done: true, stopped: true }; continue; }
      render();
      try {
        const run = await runCase(list[i], (results) => { lastRuns[i].results = results.slice(); if (view.name === 'result') render(); });
        lastRuns[i] = { ...run, done: true };
      } catch (e) {
        lastRuns[i] = abortRun
          ? { ...lastRuns[i], done: true, passed: false, stopped: true }
          : { ...lastRuns[i], done: true, passed: false, error: e.message };
      }
      const tc = cases.find((c) => c.id === list[i].id);
      if (tc && !lastRuns[i].stopped) { tc.last = { passed: lastRuns[i].passed, at: Date.now() }; lastRunById[tc.id] = lastRuns[i]; }
      runInfo.doneCount = i + 1;
      render();
    }
    await saveCases();
    running = false; runInfo = null;
    const anyFail = lastRuns.some((r) => r.done && !r.passed && !r.stopped);
    setFab(anyFail ? 'fail' : (lastRuns.every((r) => r.passed) ? 'pass' : ''));
    render();
  }

  // ---------- Phím tắt ----------
  let leaveEdit = null;
  let runEdit = null;
  let runbarDismissed = false;
  window.addEventListener('keydown', async (e) => {
    // Chỉ xử lý khi đang thao tác trong panel, hoặc không có ô nào của trang CMS đang được gõ
    const inPanel = e.composedPath().includes(host);
    const pageTyping = !inPanel && document.activeElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || document.activeElement.isContentEditable);
    if (pageTyping) return;
    if (e.key === 'Escape' && (e.composedPath()[0] || {}).id === 'rnInput') return; // ô đổi tên thư mục tự xử lý Esc
    // Ctrl+Shift+F: mở thẳng màn Tìm biến
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'F' || e.key === 'f' || e.code === 'KeyF')) {
      e.preventDefault(); e.stopPropagation(); openSearch(); return;
    }
    // Esc tắt tìm trước tiên: khi đang ở panel, hoặc đang đứng trên graph / trang (không ở hộp thoại của CMS)
    if (e.key === 'Escape' && (vs.active || cmp.shown || lint.shown) && !shadow.querySelector('.modal')) {
      const ae = document.activeElement;
      const onGraph = !ae || ae === document.body || ae.tagName === 'CANVAS';
      if (inPanel || onGraph) { e.preventDefault(); chipOff(); if (view.name === 'compare') render(); return; }
    }
    if ($('#panel').hidden) return;
    if (e.key === 'Escape') {
      if (shadow.querySelector('.modal')) { shadow.querySelector('.modal').remove(); return; }
      const pop = shadow.querySelector('.menu .pop:not([hidden])');
      if (pop) { pop.hidden = true; return; }
      if ((recording && tabOf(view) === 'tc') || view.name === 'list') return;
      await goList(); updateChips();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && view.name === 'edit' && runEdit && !running) {
      e.preventDefault(); runEdit();
    }
  }, true); // capture: GoJS chặn phím trên canvas, nghe ở pha capture để vẫn nhận được Esc

  // ---------- Kéo di chuyển & đổi kích thước panel ----------
  const panelEl = $('#panel');
  const DEFAULT_POS = () => ({ width: 600, height: Math.round(window.innerHeight * 0.82), left: 16, top: Math.max(8, window.innerHeight - Math.round(window.innerHeight * 0.82) - 64) });
  function applyPos(p) {
    const w = Math.min(Math.max(380, p.width), window.innerWidth - 8);
    const h = Math.min(Math.max(300, p.height), window.innerHeight - 8);
    const left = Math.min(Math.max(0, p.left), window.innerWidth - 120);
    const top = Math.min(Math.max(0, p.top), window.innerHeight - 40);
    Object.assign(panelEl.style, { width: w + 'px', height: h + 'px', left: left + 'px', top: top + 'px' });
  }
  const currentPos = () => {
    const r = panelEl.getBoundingClientRect();
    return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  };
  let posTimer = null;
  const savePos = () => { clearTimeout(posTimer); posTimer = setTimeout(() => { settings.panel = currentPos(); store.set(K_SETTINGS, settings); }, 300); };
  $('.hd').addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    e.preventDefault();
    const start = currentPos();
    const sx = e.clientX; const sy = e.clientY;
    const move = (ev) => applyPos({ ...start, left: start.left + ev.clientX - sx, top: start.top + ev.clientY - sy });
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); savePos(); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  new ResizeObserver(() => { if (!panelEl.hidden) savePos(); }).observe(panelEl);
  window.addEventListener('resize', () => applyPos(currentPos()));
  $('#resetPos').onclick = () => { applyPos(DEFAULT_POS()); savePos(); };

  (async () => {
    cases = await store.get(K_CASES, []);
    allVars = await store.get(K_VARS, {});
    settings = { ...settings, ...(await store.get(K_SETTINGS, {})) };
    const saved = await store.get(K_COMPARE, {});
    cmp.src = (saved && saved.src) || null; cmp.dst = (saved && saved.dst) || null;
    applyPos(settings.panel || DEFAULT_POS());
    restoreView();
    render();
  })();
})();
