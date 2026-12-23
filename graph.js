// USSD DevToolkit – tìm biến trong kịch bản (chạy trong chính trang CMS, world MAIN).
// CHỈ ĐỌC graph GoJS: không sửa model, không chọn node. Highlight là một lớp phủ riêng đặt trên canvas.
// Giao tiếp với panel qua window.postMessage:
//   panel → trang: { __ussdDT: 'cmd', op: 'search' | 'go' | 'off' | 'status', ... }
//   trang → panel: { __ussdDT: 'res', type: 'result' | 'status' | 'off', ... }
(() => {
  if (window.__ussdDTGraph) return;
  window.__ussdDTGraph = true;

  const S = { d: null, href: '', q: '', contains: false, dim: true, hits: [], cur: 0, box: null, raf: 0 };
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
        let i = c.indexOf(raw);
        while (i >= 0) { roles.push({ role: 'contains', i }); i = c.indexOf(raw, i + 1); }
      } else {
        let m;
        while ((m = re.exec(c))) roles.push({ role: roleOf(c, m.index, m[1], name, m[2]), i: m.index });
        while ((m = re2.exec(c))) roles.push({ role: 'set', i: m.index });
      }
      if (roles.length) out.push({ node: n, key: n.data.key, roles: roles.sort((a, b) => a.i - b.i).map((r) => ({ role: r.role, snip: snip(c, r.i) })) });
    });
    // Sắp theo ID cho dễ đọc
    out.sort((a, b) => (Number(a.key) - Number(b.key)) || String(a.key).localeCompare(String(b.key)));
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

  function orphans() {
    const rows = [];
    for (const [name, v] of allVars()) {
      if (!v.set.size) rows.push({ name, nodes: [...v.use].sort((a, b) => a - b) });
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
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
      const b = h.node.actualBounds;
      if (!b || !b.isReal()) return;
      const p = d.transformDocToView(new window.go.Point(b.x, b.y));
      const pad = 4;
      const x = p.x - pad, y = p.y - pad;
      const ww = b.width * d.scale + pad * 2, hh = b.height * d.scale + pad * 2;
      holes += `M${x} ${y}h${ww}v${hh}h${-ww}Z`;
      const cur = k === S.cur;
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

  // ---------- Lắng nghe (chỉ nghe, không ghi) ----------
  const onViewport = () => schedule();
  const onModel = (e) => {
    if (!e.isTransactionFinished || !S.q) return;
    refresh();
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
      hits: S.hits.map((h) => ({ key: h.key, roles: h.roles })),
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
    detach();
    if (S.box) S.box.remove();
    S.box = null; S.q = ''; S.hits = []; S.cur = 0;
    if (was || reason) post({ type: 'off', reason: reason || '' });
  }

  // Cuộn tới node, căn vào phần graph không bị panel che
  function goTo(k, avoid) {
    const d = S.d;
    if (!d || !S.hits.length) return;
    S.cur = ((k % S.hits.length) + S.hits.length) % S.hits.length;
    const b = S.hits[S.cur].node.actualBounds;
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
    schedule();
    post(summary());
    // GoJS không cho cuộn quá mép kịch bản (và áp vị trí trễ một nhịp), nên đo lại sau đó:
    // node sát mép vẫn có thể nằm dưới panel → báo để panel nhắc
    if (avoid) {
      const want = S.cur;
      setTimeout(() => {
        if (!S.d || !S.hits[want] || S.cur !== want) return;
        const bb = S.hits[want].node.actualBounds;
        const rr = S.d.div.getBoundingClientRect();
        const p = S.d.transformDocToView(new window.go.Point(bb.x, bb.y));
        const nx = rr.left + p.x, ny = rr.top + p.y, nw = bb.width * S.d.scale, nh = bb.height * S.d.scale;
        const covered = nx < avoid.right && nx + nw > avoid.left && ny < avoid.bottom && ny + nh > avoid.top;
        if (covered) post({ ...summary(), covered: true });
      }, 60);
    }
  }

  // Tự tắt khi rời kịch bản / mở kịch bản khác
  setInterval(() => {
    if (!S.q || !S.d) return;
    if (location.href !== S.href || !document.contains(S.d.div)) { off('nav'); S.d = null; }
  }, 800);

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.__ussdDT !== 'cmd') return;
    const m = ev.data;
    try {
      if (m.op === 'status') {
        const d = findDiagram();
        if (d !== S.d && S.q) off('nav');
        S.d = d;
        post({ type: 'status', available: !!d, nodes: d ? d.model.nodeDataArray.length : 0, orphans: d ? orphans() : [] });
        if (d && S.q) post(summary());
      } else if (m.op === 'search') {
        const q = String(m.q || '').trim();
        if (!q) { off(); return; }
        const d = findDiagram();
        if (!d) { off(); post({ type: 'status', available: false, nodes: 0, orphans: [] }); return; }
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
      }
    } catch (e) {
      post({ type: 'error', message: String(e && e.message || e) });
    }
  });
})();
