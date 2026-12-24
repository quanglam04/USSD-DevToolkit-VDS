// USSD DevToolkit – đọc graph kịch bản: tìm biến, chụp kịch bản để so sánh (chạy trong chính trang CMS, world MAIN).
// CHỈ ĐỌC graph GoJS: không sửa model, không chọn node. Highlight là một lớp phủ riêng đặt trên canvas.
// Giao tiếp với panel qua window.postMessage:
//   panel → trang: { __ussdDT: 'cmd', op: 'search' | 'go' | 'off' | 'status' | 'snapshot' | 'diffShow' | 'diffGo' | 'diffOff' | 'lint' | 'lintGo' | 'lintOff', ... }
//   trang → panel: { __ussdDT: 'res', type: 'result' | 'status' | 'off' | 'snapshot' | 'diffShown' | 'diffOff' | 'lint' | 'lintOff', ... }
(() => {
  if (window.__ussdDTGraph) return;
  window.__ussdDTGraph = true;

  const S = { d: null, href: '', q: '', contains: false, dim: true, hits: [], cur: 0, box: null, raf: 0 };
  // Lớp tô theo danh sách vị trí, dùng chung cho So sánh (owner 'cmp') và Soát lỗi (owner 'lint')
  const D = { on: false, items: [], cur: 0, dim: true, owner: 'cmp' };
  // Soát lỗi: kết quả gần nhất và tuỳ chọn để soát lại khi graph thay đổi
  const LT = { res: null, name: '', opt: { info: true, maxChars: 182 } };
  const post = (msg) => window.postMessage({ __ussdDT: 'res', ...msg }, '*');
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escXml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const NAME_RE = () => /([#?])([A-Za-z_][A-Za-z0-9_]*)(\$?)/g;
  const SPLIT_PUT_RE = () => /ctx\.put\(\s*"#"\s*\+\s*"([A-Za-z_][A-Za-z0-9_]*\$?)"/g;

  // ---------- Tìm diagram GoJS trên trang ----------
  function findDiagram() {
    const go = window.go;
    if (!go || !go.Diagram || !go.Diagram.fromDiv) return null;
    for (const c of document.querySelectorAll('canvas')) {
      try {
        const d = go.Diagram.fromDiv(c.parentElement);
        if (d && d.model && d.model.nodeDataArray) return d;
      } catch (e) { /* bỏ qua */ }
    }
    return null;
  }

  // ---------- Phân loại vai trò ----------
  // Gán: "#VAR:" ở đầu node hoặc ngay sau "^"; ctx.put("#VAR", ...) hoặc ctx.put("#" + "VAR", ...)
  // Rẽ:  "?VAR"
  // Dùng: mọi "#VAR" còn lại
  function roleOf(c, idx, pre, name, dollar) {
    if (pre === '?') return 'route';
    const after = c.charAt(idx + 1 + name.length + dollar.length);
    const before = c.slice(0, idx).replace(/\s+$/, '');
    if (after === ':' && (before === '' || before.endsWith('^'))) return 'set';
    if (/ctx\.put\(\s*"$/.test(c.slice(Math.max(0, idx - 30), idx))) return 'set';
    return 'use';
  }

  function snip(c, i) {
    const s = c.lastIndexOf('\n', i) + 1;
    let e = c.indexOf('\n', i);
    if (e < 0) e = c.length;
    const line = c.slice(s, e);
    // Cắt quanh vị trí khớp để chỗ khớp luôn nằm trong đoạn trích
    const off = i - s;
    const from = Math.max(0, off - 30);
    const text = (from > 0 ? '…' : '') + line.slice(from, from + 90).trim() + (line.length > from + 90 ? '…' : '');
    return text;
  }

  const contentOf = (n) => String((n.data && n.data.content) || '');
  // Nhãn cạnh: CMS không cố định tên trường nên gom các trường chữ thường gặp
  const LABEL_KEYS = ['text', 'label', 'condition', 'value', 'name'];
  const labelOf = (l) => {
    const dt = l.data || {};
    return LABEL_KEYS.filter((k) => ['string', 'number'].includes(typeof dt[k]) && String(dt[k]) !== '').map((k) => String(dt[k])).join('\n');
  };
  // Mọi vị trí của needle trong c, không phân biệt hoa thường
  function indexesOf(c, needle) {
    const out = [];
    const lc = c.toLowerCase(), ln = needle.toLowerCase();
    if (!ln) return out;
    let i = lc.indexOf(ln);
    while (i >= 0) { out.push(i); i = lc.indexOf(ln, i + ln.length); }
    return out;
  }
  const hitBounds = (h) => (h ? (h.node || h.link).actualBounds : null);

  function find(q, contains) {
    const d = S.d;
    const raw = String(q || '').trim();
    const name = raw.replace(/^[#?]/, '').replace(/\$$/, '');
    const out = [];
    if (!d || !raw || (!contains && !name)) return out;
    const re = contains ? null : new RegExp('([#?])' + escRe(name) + '(\\$?)(?![A-Za-z0-9_])', 'g');
    const re2 = contains ? null : new RegExp('ctx\\.put\\(\\s*"#"\\s*\\+\\s*"' + escRe(name) + '\\$?"', 'g');
    d.nodes.each((n) => {
      const c = contentOf(n);
      const roles = [];
      if (contains) {
        for (const i of indexesOf(c, raw)) roles.push({ role: 'contains', i });
      } else {
        let m;
        while ((m = re.exec(c))) roles.push({ role: roleOf(c, m.index, m[1], name, m[2]), i: m.index });
        while ((m = re2.exec(c))) roles.push({ role: 'set', i: m.index });
      }
      if (roles.length) out.push({ node: n, key: n.data.key, roles: roles.sort((a, b) => a.i - b.i).map((r) => ({ role: r.role, snip: snip(c, r.i) })) });
    });
    // Sắp theo ID cho dễ đọc
    const byKey = (a, b) => (Number(a) - Number(b)) || String(a).localeCompare(String(b));
    out.sort((a, b) => byKey(a.key, b.key));
    // Chế độ chứa chuỗi: tìm thêm trong nhãn cạnh, xếp sau các node
    if (contains) {
      const edges = [];
      d.links.each((l) => {
        if (!l.data) return;
        const c = labelOf(l);
        const idx = indexesOf(c, raw);
        if (!idx.length) return;
        edges.push({ link: l, edge: true, from: l.data.from, to: l.data.to, key: `${l.data.from} → ${l.data.to}`,
          roles: idx.map((i) => ({ role: 'contains', snip: snip(c, i) })) });
      });
      edges.sort((a, b) => byKey(a.from, b.from) || byKey(a.to, b.to));
      out.push(...edges);
    }
    return out;
  }

  // Toàn bộ biến trong kịch bản: tên → { set: Set(key), use: Set(key) }
  function allVars() {
    const m = new Map();
    const get = (k) => { if (!m.has(k)) m.set(k, { set: new Set(), use: new Set() }); return m.get(k); };
    if (!S.d) return m;
    S.d.nodes.each((n) => {
      const c = contentOf(n);
      let x;
      const re = NAME_RE();
      while ((x = re.exec(c))) {
        const r = roleOf(c, x.index, x[1], x[2], x[3]);
        (r === 'set' ? get(x[2] + x[3]).set : get(x[2] + x[3]).use).add(n.data.key);
      }
      const re2 = SPLIT_PUT_RE();
      while ((x = re2.exec(c))) get(x[1]).set.add(n.data.key);
    });
    return m;
  }

  // Gợi ý khi không tìm thấy: biến khác hoa thường / gần giống
  function suggestions(q) {
    const name = String(q || '').trim().replace(/^[#?]/, '').replace(/\$$/, '').toLowerCase();
    if (!name) return [];
    const base = (s) => s.replace(/\$$/, '');
    const out = [];
    for (const [k, v] of allVars()) {
      const b = base(k).toLowerCase();
      if (b === name || b.includes(name) || (name.length >= 4 && name.includes(b) && b.length >= 4)) {
        out.push({ name: k, nodes: [...new Set([...v.set, ...v.use])].sort((a, b2) => a - b2) });
      }
    }
    return out.slice(0, 10);
  }

  // ---------- Soát lỗi kịch bản ----------
  // type của node theo Palette của CMS
  const TYPE_NAME = { 0: 'Begin', 1: 'End without VAS', 2: 'Not end without VAS', 3: 'End with VAS', 4: 'Not end with VAS', 5: 'Wait VAS response' };
  const LEVEL_COLOR = { error: '#dc2626', warn: '#d97706', info: '#2563eb' };
  const LEVEL_LABEL = { error: 'Lỗi', warn: 'Cảnh báo', info: 'Gợi ý' };
  const LEVEL_RANK = { error: 0, warn: 1, info: 2 };
  const KEYWORDS = ['default', 'BACK', 'true', 'false'];
  const cmpKey = (a, b) => (Number(a) - Number(b)) || String(a).localeCompare(String(b));

  // Nhãn có dấu nháy là regex khớp nguyên giá trị, viết như chuỗi Java/JSON ("\\d{4}" nghĩa là \d{4});
  // nhãn không nháy là từ khoá default / BACK / true / false
  function parseLabel(t) {
    const s = String(t == null ? '' : t).trim();
    if (s.length >= 2 && s[0] === '"' && s[s.length - 1] === '"') {
      let p;
      try { p = JSON.parse(s); } catch (e) { p = s.slice(1, -1); }
      let re = null, err = '';
      try { re = new RegExp('^(?:' + p + ')$'); } catch (e) { err = String(e.message || e); }
      return { raw: s, quoted: true, pattern: String(p), re, err };
    }
    return { raw: s, quoted: false };
  }
  const isLiteral = (p) => !/[\\^$.*+?()[\]{}|]/.test(p);

  // Lựa chọn của menu: các dòng "1. …", "0) …", "#. …" (cần ít nhất 2 dòng mới coi là menu)
  function menuOptions(text) {
    const opts = [];
    for (const line of String(text).split('\n')) {
      const m = /^\s*(\d{1,2}|[#*])\s*[.)]\s*(?!\d)\S/.exec(line);
      if (m && !opts.includes(m[1])) opts.push(m[1]);
    }
    return opts.length >= 2 ? opts : [];
  }

  // Phần chữ cố định của một màn "#TÊN:nội dung" (bỏ các biến, vì giá trị biến chỉ biết khi chạy)
  function staticText(c) {
    const m = /^\s*#[A-Za-z_][A-Za-z0-9_]*\$?:([\s\S]*)$/.exec(c);
    return m ? m[1].replace(/#[A-Za-z_][A-Za-z0-9_]*\$?/g, '').trim() : '';
  }

  function lint(d, opt) {
    const isNote = (o) => /^(Comment|LinkLabel)$/.test(String(o.category || ''));
    const N = d.model.nodeDataArray.filter((n) => !isNote(n));
    const Ls = (d.model.linkDataArray || []).filter((l) => !isNote(l));
    const by = new Map(N.map((n) => [String(n.key), n]));
    const outs = new Map(), ins = new Map();
    const push = (m, k, l) => { k = String(k); if (!m.has(k)) m.set(k, []); m.get(k).push(l); };
    Ls.forEach((l) => { push(outs, l.from, l); push(ins, l.to, l); });
    const text = (n) => String(n.content == null ? '' : n.content);
    const isBegin = (n) => Number(n.type) === 0;
    const isEnd = (n) => Number(n.type) === 1 || Number(n.type) === 3;
    const isInput = (n) => Number(n.type) === 2 || Number(n.type) === 4;
    const tname = (n) => TYPE_NAME[n.type] || 'type ' + n.type;
    const issues = [];
    const add = (level, rule, at, title, detail) => issues.push({ level, rule, ...at, title, detail: detail || '' });
    const atNode = (n) => ({ key: n.key });
    const atEdge = (l) => ({ key: l.from, from: l.from, to: l.to, edge: true });
    const list = (arr, k = 6) => arr.slice(0, k).join(', ') + (arr.length > k ? `, … (+${arr.length - k})` : '');

    // Cạnh trỏ tới node không còn
    Ls.forEach((l) => {
      const f = by.has(String(l.from)), t = by.has(String(l.to));
      if (f && t) return;
      add('error', 'dangling', { key: f ? l.from : l.to }, `Cạnh ${l.from} → ${l.to} trỏ tới node không tồn tại`,
        `Nhãn ${l.text || '(trống)'}. Node ${f ? l.to : l.from} không có trong kịch bản: xoá cạnh này hoặc nối lại.`);
    });

    // Không đi tới được từ Begin nào
    const seen = new Set();
    const queue = N.filter(isBegin).map((n) => String(n.key));
    queue.forEach((k) => seen.add(k));
    while (queue.length) {
      const k = queue.shift();
      for (const l of outs.get(k) || []) {
        const t = String(l.to);
        if (by.has(t) && !seen.has(t)) { seen.add(t); queue.push(t); }
      }
    }

    for (const n of N) {
      const k = String(n.key);
      const c = text(n);
      const os = (outs.get(k) || []).filter((l) => by.has(String(l.to)));
      const labels = os.map((l) => ({ l, p: parseLabel(l.text) }));
      const kw = (w) => labels.filter((x) => !x.p.quoted && x.p.raw === w);
      const hasDefault = kw('default').length > 0;

      if (!seen.has(k)) add('warn', 'unreach', atNode(n), 'Không đi tới được', 'Không có đường nào từ node Begin đi tới node này: node thừa, hoặc bị đứt cạnh đi vào.');

      if (!os.length) {
        if (!isEnd(n) && !(isBegin(n) && c.trim())) {
          add('error', 'deadend', atNode(n), isBegin(n) ? 'Begin không dẫn tới node nào' : 'Node cụt: không có cạnh đi tiếp',
            isBegin(n) ? 'Node Begin không có nội dung và không có cạnh ra.' : `Node ${tname(n)} không phải node kết thúc; tới đây phiên sẽ bị treo.`);
        }
      } else if (isEnd(n)) {
        add('warn', 'endout', atNode(n), 'Node kết thúc nhưng vẫn có cạnh đi ra', `Node ${tname(n)} kết thúc phiên nên ${os.length} cạnh ra sẽ không bao giờ chạy.`);
      }

      // Nhãn trùng, regex sai, nhãn trống / lạ
      const groups = new Map();
      labels.forEach((x) => { if (!groups.has(x.p.raw)) groups.set(x.p.raw, []); groups.get(x.p.raw).push(x.l); });
      for (const [raw, ls] of groups) {
        if (ls.length > 1) add('error', 'dup', atNode(n), `${ls.length} cạnh cùng nhãn ${raw || '(trống)'}`, `Chỉ một nhánh được chạy. Các cạnh đi tới: ${ls.map((l) => 'ID ' + l.to).join(', ')}.`);
      }
      labels.forEach(({ l, p }) => {
        if (p.quoted && p.err) add('error', 'regex', atEdge(l), `Nhãn ${p.raw} không phải regex hợp lệ`, p.err);
        else if (!p.raw) add('warn', 'label', atEdge(l), 'Cạnh không có nhãn', `Cạnh ${l.from} → ${l.to} để trống nhãn.`);
        else if (!p.quoted && !KEYWORDS.includes(p.raw)) {
          add('info', 'label', atEdge(l), `Nhãn ${p.raw} không có dấu nháy`, `Nhãn không nháy thường chỉ là ${KEYWORDS.join(', ')}. Nếu đây là giá trị khách nhập hoặc mã trả về thì có thể cần viết "${p.raw}".`);
        }
      });

      // Thiếu nhánh default
      const quoted = labels.filter((x) => x.p.quoted && x.p.re);
      const catchAll = quoted.some((x) => ['', 'abc', '1', 'x y'].every((v) => x.p.re.test(v)));
      const bool = kw('true').length && kw('false').length;
      if (os.length && !isBegin(n) && !isEnd(n) && !hasDefault && !bool && !catchAll) {
        const what = isInput(n) ? 'khách nhập giá trị ngoài các nhãn'
          : /^\s*@HTTP/.test(c) ? 'mã trả về khác các nhãn' : 'giá trị không khớp nhãn nào';
        add('warn', 'nodefault', atNode(n), `Không có nhánh default: ${what} thì không có đường đi`,
          `Các nhánh hiện có: ${list(labels.map((x) => x.p.raw || '(trống)'))}.`);
      }

      // Quy ước của nhóm cho node gọi API: mỗi kết quả đặc biệt phải có nhánh riêng, không để rơi vào default
      const cmd = (name) => new RegExp('(^|\\^)\\s*@' + name + '(?![A-Za-z0-9_])').test(c);
      // Nhánh xử lý được giá trị w: nhãn không nháy trùng tên (không phân biệt hoa thường) hoặc regex khớp w
      const handles = (w) => labels.some(({ p }) => (p.quoted ? !!p.re && p.re.test(w) : p.raw.toUpperCase() === w));
      const viaDefault = hasDefault ? ' Hiện giá trị này sẽ đi theo nhánh default.' : '';
      const need = (rule, word, title, why) => {
        if (!handles(word)) add('warn', rule, atNode(n), title, why + viaDefault);
      };
      if (cmd('HTTP_MENU')) {
        need('menuback', 'BACK', 'HTTP_MENU thiếu nhánh BACK', 'Khách bấm # ở trang đầu (trang 0) thì HTTP_MENU trả về BACK: cần một nhánh BACK để quay lại.');
        need('menuerror', 'ERROR', 'HTTP_MENU thiếu nhánh "ERROR"', 'Danh sách trả về rỗng thì HTTP_MENU trả về ERROR: cần một nhánh "ERROR" để xử lý.');
      }
      if (cmd('MENU')) {
        need('menunok', 'NOK', '@MENU thiếu nhánh "NOK"', 'Khách chọn ngoài khoảng (hoặc không load được danh sách) thì @MENU trả về NOK: cần một nhánh "NOK" để xử lý.');
      }
      if (cmd('HTTP')) {
        need('timeout', 'TIMEOUT', 'API thiếu nhánh "TIMEOUT"', 'Gọi API quá thời gian thì cần một nhánh "TIMEOUT" để báo cho khách.');
      }

      // Nhãn chồng nhau: một giá trị khớp hai nhãn khác nhau
      if (quoted.length > 1) {
        const samples = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '#', '*', '00', ...quoted.filter((x) => isLiteral(x.p.pattern)).map((x) => x.p.pattern)];
        const pairs = new Map();
        for (const v of [...new Set(samples)]) {
          const hit = [...new Set(quoted.filter((x) => x.p.re.test(v)).map((x) => x.p.raw))];
          for (let i = 0; i < hit.length; i++) for (let j = i + 1; j < hit.length; j++) {
            const pk = hit[i] + ' ' + hit[j];
            if (!pairs.has(pk)) pairs.set(pk, { a: hit[i], b: hit[j], v });
          }
        }
        for (const { a, b, v } of pairs.values()) add('warn', 'overlap', atNode(n), `Nhãn chồng nhau: ${a} và ${b}`, `Giá trị "${v}" khớp cả hai nhãn nên chỉ một nhánh được chạy.`);
      }

      // default_next_state phải khớp với cạnh default
      if (n.default_next_state !== undefined && n.default_next_state !== null && n.default_next_state !== '') {
        const dns = String(n.default_next_state);
        const defs = kw('default').map((x) => x.l);
        if (dns !== '0' && !defs.length) add('warn', 'dns', atNode(n), `default_next_state trỏ tới ID ${dns} nhưng không có cạnh default`, 'Dữ liệu lưu của node không khớp với graph: nối lại cạnh default rồi Save.');
        else if (dns !== '0' && !defs.some((l) => String(l.to) === dns)) add('warn', 'dns', atNode(n), `Cạnh default đi tới ID ${defs.map((l) => l.to).join(', ')} nhưng default_next_state ghi ID ${dns}`, 'Dữ liệu lưu của node không khớp với graph: nối lại cạnh default rồi Save.');
        else if (dns === '0' && defs.length) add('warn', 'dns', atNode(n), 'Có cạnh default nhưng default_next_state = 0', 'Dữ liệu lưu của node không khớp với graph: nối lại cạnh default rồi Save.');
      }

      // Màn hình dài quá giới hạn ngay cả khi chưa tính giá trị biến
      const st = staticText(c);
      if (st.length > opt.maxChars) add('warn', 'long', atNode(n), `Màn hình dài ${st.length} ký tự, quá giới hạn ${opt.maxChars}`, 'Đã bỏ qua phần biến; khi chạy màn hình còn dài hơn và có thể bị cắt.');

      // Menu ghi lựa chọn nhưng node nhập không có nhánh riêng (và ngược lại)
      if (isInput(n) && os.length) {
        const menus = [];
        const visited = new Set([k]);
        let front = [k];
        for (let depth = 0; depth < 4 && front.length; depth++) {
          const next = [];
          for (const fk of front) for (const l of ins.get(fk) || []) {
            const pk = String(l.from);
            const p = by.get(pk);
            if (!p || visited.has(pk)) continue;
            visited.add(pk);
            const opts = menuOptions(text(p));
            if (opts.length) menus.push({ key: p.key, opts });
            else if (!isInput(p) && !isBegin(p)) next.push(pk);
          }
          front = next;
        }
        const routes = quoted.map((x) => x.p);
        for (const m of menus) {
          const miss = m.opts.filter((o) => !routes.some((p) => p.re.test(o)));
          const extra = routes.filter((p) => /^\d{1,2}$/.test(p.pattern) && !m.opts.includes(p.pattern)).map((p) => p.raw);
          if (!miss.length && !extra.length) continue;
          const parts = [];
          if (miss.length) parts.push(`lựa chọn ${miss.join(', ')} không có nhánh riêng${hasDefault ? ' (sẽ đi theo default)' : ''}`);
          if (extra.length) parts.push(`nhánh ${extra.join(', ')} không có trên menu`);
          add('info', 'menu', atNode(n), `Menu ở ID ${m.key} và các nhánh không khớp`, `Menu có ${m.opts.join(', ')}: ${parts.join('; ')}.`);
        }
      }
    }

    issues.sort((a, b) => LEVEL_RANK[a.level] - LEVEL_RANK[b.level] || cmpKey(a.key, b.key) || a.rule.localeCompare(b.rule));
    // Mỗi vị trí (node / cạnh) một mục để tô và nhảy tới; màu theo mức nặng nhất
    const items = [];
    const idx = new Map();
    issues.forEach((it) => {
      it.item = -1;
      if (it.level === 'info' && !opt.info) return;
      const loc = it.edge ? `e${it.from}>${it.to}` : 'n' + it.key;
      if (!idx.has(loc)) {
        idx.set(loc, items.length);
        items.push(it.edge ? { kind: 'edge', from: it.from, to: it.to, level: it.level, n: 0 } : { kind: 'lint', key: it.key, level: it.level, n: 0 });
      }
      const item = items[idx.get(loc)];
      item.n++;
      it.item = idx.get(loc);
    });
    items.forEach((x) => { x.color = LEVEL_COLOR[x.level]; x.label = LEVEL_LABEL[x.level] + (x.n > 1 ? ' · ' + x.n : ''); });
    const counts = { error: 0, warn: 0, info: 0 };
    issues.forEach((x) => counts[x.level]++);
    return { issues, items, counts, nodes: N.length, links: Ls.length };
  }

  function lintPost(extra) {
    const r = LT.res || { issues: [], counts: { error: 0, warn: 0, info: 0 }, nodes: 0, links: 0 };
    const shown = D.on && D.owner === 'lint';
    post({ type: 'lint', available: true, name: LT.name, issues: r.issues, counts: r.counts, nodes: r.nodes, links: r.links,
      shown, items: shown ? D.items.length : 0, cur: shown ? D.cur : -1, ...extra });
  }

  // Graph vừa được sửa trong lúc đang tô kết quả soát: soát lại để danh sách luôn đúng
  function relint() {
    if (!S.d) return;
    LT.res = lint(S.d, LT.opt);
    D.items = LT.res.items;
    if (D.cur >= D.items.length) D.cur = 0;
    schedule();
    lintPost();
  }

  // ---------- Lớp phủ ----------
  function ensureBox() {
    const d = S.d;
    if (S.box && S.box.parentNode === d.div) return;
    if (S.box) S.box.remove();
    const box = document.createElement('div');
    box.id = 'ussd-dt-overlay';
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, { position: 'absolute', pointerEvents: 'none', zIndex: '5', left: '0px', top: '0px', overflow: 'hidden' });
    d.div.appendChild(box);
    S.box = box;
  }

  function schedule() {
    if (S.raf) return;
    S.raf = requestAnimationFrame(() => { S.raf = 0; draw(); });
  }

  const ROLE_LABEL = { set: 'Gán', use: 'Dùng', route: 'Rẽ', contains: 'Chứa' };

  function draw() {
    const d = S.d;
    if (!d || !S.box) return;
    if (D.on) return drawDiff();
    const div = d.div;
    // Nếu div của diagram chưa được định vị, lớp phủ tuyệt đối sẽ bám theo phần tử cha → bù độ lệch
    const positioned = getComputedStyle(div).position !== 'static';
    const W = div.clientWidth, H = div.clientHeight;
    Object.assign(S.box.style, {
      left: (positioned ? 0 : div.offsetLeft) + 'px', top: (positioned ? 0 : div.offsetTop) + 'px',
      width: W + 'px', height: H + 'px',
    });
    let holes = '', rings = '', labels = '';
    S.hits.forEach((h, k) => {
      const b = hitBounds(h);
      if (!b || !b.isReal()) return;
      const p = d.transformDocToView(new window.go.Point(b.x, b.y));
      const pad = 4;
      const x = p.x - pad, y = p.y - pad;
      const ww = b.width * d.scale + pad * 2, hh = b.height * d.scale + pad * 2;
      holes += `M${x} ${y}h${ww}v${hh}h${-ww}Z`;
      const cur = k === S.cur;
      if (h.edge) {
        // Cạnh: tô đường nối, gắn nhãn ở giữa
        const l = h.link;
        if (!l.points || l.points.count < 2) return;
        const pts = [];
        l.points.each((pt) => { const v = d.transformDocToView(pt); pts.push(`${v.x},${v.y}`); });
        rings += `<polyline points="${pts.join(' ')}" fill="none" stroke="${cur ? '#534AB7' : '#7F77DD'}" stroke-width="${cur ? 7 : 5}" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/>`;
        const mid = l.midPoint ? d.transformDocToView(l.midPoint) : null;
        if (mid) {
          const label = 'Chứa · cạnh';
          const lw = label.length * 7 + 14;
          labels += `<rect x="${mid.x - lw / 2}" y="${mid.y - 24}" width="${lw}" height="18" rx="4" fill="#534AB7"/>` +
            `<text x="${mid.x}" y="${mid.y - 11}" fill="#fff" font-size="12" font-family="system-ui,sans-serif" text-anchor="middle">${label}</text>`;
        }
        return;
      }
      rings += `<rect x="${x}" y="${y}" width="${ww}" height="${hh}" rx="6" fill="none" stroke="${cur ? '#534AB7' : '#7F77DD'}" stroke-width="${cur ? 6 : 4}"/>`;
      const label = [...new Set(h.roles.map((o) => ROLE_LABEL[o.role]))].join(' · ');
      const lw = label.length * 7 + 14;
      labels += `<rect x="${x + ww - lw}" y="${y - 20}" width="${lw}" height="18" rx="4" fill="#534AB7"/>` +
        `<text x="${x + ww - lw / 2}" y="${y - 7}" fill="#fff" font-size="12" font-family="system-ui,sans-serif" text-anchor="middle">${escXml(label)}</text>`;
    });
    S.box.innerHTML = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">` +
      (S.dim ? `<path fill-rule="evenodd" fill="rgba(255,255,255,.62)" d="M0 0H${W}V${H}H0Z${holes}"/>` : '') +
      rings + labels + '</svg>';
  }


  // ---------- So sánh: vẽ thay đổi lên graph ----------
  const DIFF_COLOR = { added: '#16a34a', changed: '#d97706', removed: '#dc2626', edge: '#7c3aed' };
  const DIFF_LABEL = { added: 'Thêm', changed: 'Sửa', removed: 'Xoá', edge: 'Sửa cạnh' };
  const GHOST_FILL = { added: 'rgba(220,252,231,.9)', removed: 'rgba(254,226,226,.9)', changed: 'rgba(254,243,199,.9)' };
  const GHOST_TEXT = { added: '#14532d', removed: '#7f1d1d', changed: '#78350f' };

  function viewRect(b) {
    const d = S.d;
    const p = d.transformDocToView(new window.go.Point(b.x, b.y));
    return { x: p.x, y: p.y, w: b.width * d.scale, h: b.height * d.scale };
  }

  // Vị trí của một mục thay đổi trên graph (node đang có, bóng ma node đã xoá, hoặc cạnh)
  function itemBounds(it) {
    const d = S.d;
    const go = window.go;
    if (it.ghost) {
      const [x, y] = String(it.loc || '0 0').split(/\s+/).map(Number);
      const [w, h] = String(it.size || '160 60').split(/\s+/).map(Number);
      if (![x, y].every(Number.isFinite)) return null;
      // "loc" có thể là góc trên trái hoặc tâm node tuỳ template → suy ra từ một node đang có trên graph
      let fx = 0, fy = 0;
      const n0 = d.nodes.first();
      if (n0 && n0.data && n0.data.loc) {
        const [lx, ly] = String(n0.data.loc).split(/\s+/).map(Number);
        const b0 = n0.actualBounds;
        if (b0.width && b0.height && Number.isFinite(lx)) { fx = (lx - b0.x) / b0.width; fy = (ly - b0.y) / b0.height; }
      }
      const ww = Number.isFinite(w) ? w : 160, hh = Number.isFinite(h) ? h : 60;
      return new go.Rect(x - fx * ww, y - fy * hh, ww, hh);
    }
    if (it.kind === 'edge') {
      let found = null;
      d.links.each((l) => { if (!found && l.data && String(l.data.from) === String(it.from) && String(l.data.to) === String(it.to)) found = l; });
      return found ? found.actualBounds : null;
    }
    const n = d.findNodeForKey(it.key);
    return n ? n.actualBounds : null;
  }

  function drawDiff() {
    const d = S.d;
    const div = d.div;
    const positioned = getComputedStyle(div).position !== 'static';
    const W = div.clientWidth, H = div.clientHeight;
    Object.assign(S.box.style, {
      left: (positioned ? 0 : div.offsetLeft) + 'px', top: (positioned ? 0 : div.offsetTop) + 'px',
      width: W + 'px', height: H + 'px',
    });
    let holes = '', marks = '', labels = '';
    D.items.forEach((it, k) => {
      const cur = k === D.cur;
      const color = it.color || DIFF_COLOR[it.kind];
      if (it.kind === 'edge') {
        let link = null;
        d.links.each((l) => { if (!link && l.data && String(l.data.from) === String(it.from) && String(l.data.to) === String(it.to)) link = l; });
        if (!link || !link.points || link.points.count < 2) return;
        const pts = [];
        link.points.each((pt) => { const v = d.transformDocToView(pt); pts.push(`${v.x},${v.y}`); });
        marks += `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="${cur ? 7 : 5}" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/>`;
        const mid = link.midPoint ? d.transformDocToView(link.midPoint) : null;
        if (mid) {
          const label = it.label || DIFF_LABEL.edge;
          const lw = label.length * 7 + 14;
          labels += `<rect x="${mid.x - lw / 2}" y="${mid.y - 24}" width="${lw}" height="18" rx="4" fill="${color}"/>` +
            `<text x="${mid.x}" y="${mid.y - 11}" fill="#fff" font-size="12" font-family="system-ui,sans-serif" text-anchor="middle">${label}</text>`;
        }
        return;
      }
      const b = itemBounds(it);
      if (!b || !b.isReal()) return;
      const r = viewRect(b);
      const pad = 4, x = r.x - pad, y = r.y - pad, ww = r.w + pad * 2, hh = r.h + pad * 2;
      if (!it.ghost) holes += `M${x} ${y}h${ww}v${hh}h${-ww}Z`;
      if (it.ghost) {
        // Node chỉ có ở bản kia: vẽ "bóng ma" nét đứt ở vị trí của nó
        marks += `<rect x="${x}" y="${y}" width="${ww}" height="${hh}" rx="6" fill="${GHOST_FILL[it.kind] || GHOST_FILL.removed}" stroke="${color}" stroke-width="${cur ? 4 : 3}" stroke-dasharray="8 5"/>` +
          `<foreignObject x="${x + 6}" y="${y + 4}" width="${Math.max(0, ww - 12)}" height="${Math.max(0, hh - 8)}"><div xmlns="http://www.w3.org/1999/xhtml" style="font:${Math.max(9, 12 * S.d.scale)}px system-ui,sans-serif;color:${GHOST_TEXT[it.kind] || GHOST_TEXT.removed};white-space:pre-wrap;overflow:hidden;height:100%;${it.kind === 'removed' ? 'text-decoration:line-through' : ''}">${escXml('ID: ' + it.key + '\n' + (it.text || ''))}</div></foreignObject>`;
      } else {
        marks += `<rect x="${x}" y="${y}" width="${ww}" height="${hh}" rx="6" fill="none" stroke="${color}" stroke-width="${cur ? 6 : 4}"/>`;
      }
      const label = it.label || DIFF_LABEL[it.kind];
      const lw = label.length * 7 + 14;
      labels += `<rect x="${x + ww - lw}" y="${y - 20}" width="${lw}" height="18" rx="4" fill="${color}"/>` +
        `<text x="${x + ww - lw / 2}" y="${y - 7}" fill="#fff" font-size="12" font-family="system-ui,sans-serif" text-anchor="middle">${escXml(label)}</text>`;
    });
    S.box.innerHTML = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">` +
      (D.dim && D.items.length ? `<path fill-rule="evenodd" fill="rgba(255,255,255,.55)" d="M0 0H${W}V${H}H0Z${holes}"/>` : '') +
      marks + labels + '</svg>';
  }

  function diffGo(k, avoid) {
    const d = S.d;
    if (!d || !D.items.length) return;
    D.cur = ((k % D.items.length) + D.items.length) % D.items.length;
    const b = itemBounds(D.items[D.cur]);
    if (b && b.isReal()) centerOn(b, avoid);
    schedule();
    if (D.owner === 'lint') lintPost({ located: !!b });
    else post({ type: 'diffShown', count: D.items.length, cur: D.cur, located: !!b });
  }

  function diffOff(silent, reason) {
    if (!D.on) return;
    const owner = D.owner;
    D.on = false; D.items = []; D.cur = 0;
    if (!S.q) { detach(); if (S.box) S.box.remove(); S.box = null; } else schedule();
    if (!silent) post({ type: owner === 'lint' ? 'lintOff' : 'diffOff', reason: reason || '' });
  }

  // ---------- Chụp kịch bản ----------
  const plain = (v) => {
    if (v === null || ['string', 'number', 'boolean'].includes(typeof v)) return v;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return undefined; }
  };
  const cleanData = (o) => {
    const r = {};
    for (const k of Object.keys(o || {})) {
      if (k.startsWith('__') || k === 'points') continue;
      const v = plain(o[k]);
      if (v !== undefined && typeof v !== 'function') r[k] = v;
    }
    return r;
  };

  // Tên kịch bản: dòng chữ ngay phía trên graph (vd "Send to Any Number Performance (ENG)")
  function guessName(d) {
    const top = d.div.getBoundingClientRect().top;
    let best = '';
    let bestDist = Infinity;
    for (const el of document.querySelectorAll('h1,h2,h3,h4,h5,h6,span,div,p,b,strong,label')) {
      if (el.closest('#ussd-autotest-host') || el.closest('button')) continue;
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
      if (own.length < 4 || own.length > 120) continue;
      if (/^(Save|Refresh|Reload|Check Scenario|Config USSD|List|Edit|Home|Back|Palette|Properties|Objects)$/i.test(own)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || r.bottom > top + 4 || top - r.bottom > 160) continue;
      const dist = top - r.bottom;
      if (dist < bestDist) { bestDist = dist; best = own; }
    }
    return best;
  }

  function snapshot() {
    const d = findDiagram();
    if (!d) return null;
    const sid = (location.pathname.match(/config-ussd\/(\d+)/) || [])[1] || '';
    return {
      name: guessName(d) || (sid ? `Kịch bản ${sid}` : 'Kịch bản'),
      host: location.host, path: location.pathname, sid, at: Date.now(),
      nodes: d.model.nodeDataArray.map(cleanData),
      links: (d.model.linkDataArray || []).map(cleanData),
    };
  }

  // ---------- Lắng nghe (chỉ nghe, không ghi) ----------
  const onViewport = () => schedule();
  const onModel = (e) => {
    if (!e.isTransactionFinished) return;
    if (D.on && D.owner === 'lint') relint();
    if (S.q) refresh();
  };
  const onLayout = () => { if (S.q) refresh(); };

  function attach() {
    const d = S.d;
    d.addDiagramListener('ViewportBoundsChanged', onViewport);
    d.addDiagramListener('DocumentBoundsChanged', onViewport);
    d.addDiagramListener('InitialLayoutCompleted', onLayout);
    d.addModelChangedListener(onModel);
    window.addEventListener('resize', onViewport);
  }

  function detach() {
    const d = S.d;
    if (d) {
      try {
        d.removeDiagramListener('ViewportBoundsChanged', onViewport);
        d.removeDiagramListener('DocumentBoundsChanged', onViewport);
        d.removeDiagramListener('InitialLayoutCompleted', onLayout);
        d.removeModelChangedListener(onModel);
      } catch (e) { /* bỏ qua */ }
    }
    window.removeEventListener('resize', onViewport);
  }

  function summary() {
    const counts = { set: 0, use: 0, route: 0, contains: 0 };
    S.hits.forEach((h) => h.roles.forEach((r) => { counts[r.role]++; }));
    return {
      type: 'result', q: S.q, contains: S.contains, dim: S.dim, cur: S.cur, counts,
      hits: S.hits.map((h) => ({ key: h.key, edge: !!h.edge, roles: h.roles })),
      suggestions: S.hits.length ? [] : suggestions(S.q),
    };
  }

  function refresh() {
    S.hits = find(S.q, S.contains);
    if (S.cur >= S.hits.length) S.cur = 0;
    schedule();
    post(summary());
  }

  function off(reason) {
    const was = !!S.q;
    S.q = ''; S.hits = []; S.cur = 0;
    if (!D.on) { detach(); if (S.box) S.box.remove(); S.box = null; } else schedule();
    if (was || reason) post({ type: 'off', reason: reason || '' });
  }

  // Cuộn tới node, căn vào phần graph không bị panel che
  function goTo(k, avoid) {
    const d = S.d;
    if (!d || !S.hits.length) return;
    S.cur = ((k % S.hits.length) + S.hits.length) % S.hits.length;
    const b = hitBounds(S.hits[S.cur]);
    if (b && b.isReal()) centerOn(b, avoid);
    schedule();
    post(summary());
    reportCovered(() => S.cur, () => hitBounds(S.hits[S.cur]), avoid);
  }

  function centerOn(b, avoid) {
    const d = S.d;
    const r = d.div.getBoundingClientRect();
    const vw = d.div.clientWidth, vh = d.div.clientHeight;
    let tx = vw / 2;
    const ty = vh / 2;
    if (avoid && avoid.right > r.left && avoid.left < r.right && avoid.bottom > r.top && avoid.top < r.bottom) {
      const leftW = Math.max(0, avoid.left - r.left);
      const rightW = Math.max(0, r.left + vw - avoid.right);
      if (Math.max(leftW, rightW) > 160) tx = rightW >= leftW ? (avoid.right - r.left) + rightW / 2 : leftW / 2;
    }
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    d.position = new window.go.Point(cx - tx / d.scale, cy - ty / d.scale);
  }

  // GoJS không cho cuộn quá mép kịch bản (và áp vị trí trễ một nhịp), nên đo lại sau đó:
  // node sát mép vẫn có thể nằm dưới panel → báo để panel nhắc
  function reportCovered(getCur, getBounds, avoid) {
    if (!avoid) return;
    const want = getCur();
    setTimeout(() => {
        if (!S.d || getCur() !== want) return;
        const bb = getBounds();
        if (!bb) return;
        const rr = S.d.div.getBoundingClientRect();
        const p = S.d.transformDocToView(new window.go.Point(bb.x, bb.y));
        const nx = rr.left + p.x, ny = rr.top + p.y, nw = bb.width * S.d.scale, nh = bb.height * S.d.scale;
        const covered = nx < avoid.right && nx + nw > avoid.left && ny < avoid.bottom && ny + nh > avoid.top;
        if (covered) post({ ...summary(), covered: true });
    }, 60);
  }

  // Tự tắt khi rời kịch bản / mở kịch bản khác
  setInterval(() => {
    if ((!S.q && !D.on) || !S.d) return;
    if (location.href !== S.href || !document.contains(S.d.div)) { if (D.on) diffOff(false, 'nav'); if (S.q) off('nav'); S.d = null; }
  }, 800);

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.__ussdDT !== 'cmd') return;
    const m = ev.data;
    try {
      if (m.op === 'status') {
        const d = findDiagram();
        if (d !== S.d && S.q) off('nav');
        S.d = d;
        post({ type: 'status', available: !!d, nodes: d ? d.model.nodeDataArray.length : 0 });
        if (d && S.q) post(summary());
      } else if (m.op === 'search') {
        if (D.on) diffOff();
        const q = String(m.q || '').trim();
        if (!q) { off(); return; }
        const d = findDiagram();
        if (!d) { off(); post({ type: 'status', available: false, nodes: 0 }); return; }
        if (d !== S.d) { off(); S.d = d; }
        const fresh = !S.q;
        const sameQuery = S.q === q && S.contains === !!m.contains;
        S.q = q; S.contains = !!m.contains; S.dim = m.dim !== false; S.href = location.href;
        if (fresh) attach();
        ensureBox();
        S.hits = find(S.q, S.contains);
        if (!sameQuery) S.cur = 0;
        if (S.hits.length && !sameQuery) goTo(0, m.avoid);
        else { schedule(); post(summary()); }
      } else if (m.op === 'go') {
        goTo(m.k, m.avoid);
      } else if (m.op === 'off') {
        off();
      } else if (m.op === 'snapshot') {
        const snap = snapshot();
        post({ type: 'snapshot', slot: m.slot, snap, error: snap ? '' : 'Không thấy kịch bản trên trang này. Mở một kịch bản (Config USSD → Edit) rồi chụp lại.' });
      } else if (m.op === 'diffShow') {
        const d = findDiagram();
        if (!d) { post({ type: 'diffShown', count: 0, cur: 0, located: false, error: 'nodiagram' }); return; }
        if (S.q) off();
        if (D.on && D.owner !== 'cmp') diffOff();
        if (d !== S.d) S.d = d;
        const fresh = !D.on;
        D.on = true; D.owner = 'cmp'; D.items = m.items || []; D.cur = 0; D.dim = m.dim !== false; S.href = location.href;
        if (fresh) attach();
        ensureBox();
        if (D.items.length) diffGo(0, m.avoid); else { schedule(); post({ type: 'diffShown', count: 0, cur: 0, located: false }); }
      } else if (m.op === 'diffGo') {
        diffGo(m.k, m.avoid);
      } else if (m.op === 'diffOff') {
        if (D.owner === 'cmp') diffOff();
      } else if (m.op === 'lint') {
        // Soát lỗi kịch bản đang mở; show: tô các vị trí có lỗi lên graph và nhảy tới vị trí đầu
        const d = findDiagram();
        if (!d) { if (D.on && D.owner === 'lint') diffOff(); post({ type: 'lint', available: false }); return; }
        LT.opt = { info: m.info !== false, maxChars: Number(m.maxChars) || 182 };
        LT.name = guessName(d);
        const showing = D.on && D.owner === 'lint' && d === S.d;
        if (!m.show && !showing) { LT.res = lint(d, LT.opt); lintPost(); return; }
        if (S.q) off();
        if (D.on && D.owner !== 'lint') diffOff();
        if (D.on && d !== S.d) diffOff(true);
        S.d = d;
        LT.res = lint(d, LT.opt);
        const fresh = !D.on;
        D.on = true; D.owner = 'lint'; D.items = LT.res.items; D.dim = true; S.href = location.href;
        if (fresh) attach();
        ensureBox();
        if (m.show && D.items.length) diffGo(Number.isInteger(m.k) && m.k >= 0 ? m.k : 0, m.avoid);
        else { if (D.cur >= D.items.length) D.cur = 0; schedule(); lintPost(); }
      } else if (m.op === 'lintGo') {
        if (D.on && D.owner === 'lint') diffGo(m.k, m.avoid);
      } else if (m.op === 'lintOff') {
        if (D.on && D.owner === 'lint') diffOff();
      }
    } catch (e) {
      post({ type: 'error', message: String(e && e.message || e) });
    }
  });
})();
