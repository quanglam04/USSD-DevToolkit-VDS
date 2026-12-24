// USSD DevToolkit – đọc graph kịch bản: tìm biến, chụp kịch bản để so sánh (chạy trong chính trang CMS, world MAIN).
// CHỈ ĐỌC graph GoJS: không sửa model, không chọn node. Highlight là một lớp phủ riêng đặt trên canvas.
// Giao tiếp với panel qua window.postMessage:
//   panel → trang: { __ussdDT: 'cmd', op: 'search' | 'go' | 'off' | 'status' | 'snapshot' | 'diffShow' | 'diffGo' | 'diffOff', ... }
//   trang → panel: { __ussdDT: 'res', type: 'result' | 'status' | 'off' | 'snapshot' | 'diffShown' | 'diffOff', ... }
(() => {
  if (window.__ussdDTGraph) return;
  window.__ussdDTGraph = true;

  const S = { d: null, href: '', q: '', contains: false, dim: true, hits: [], cur: 0, box: null, raf: 0 };
  // Chế độ so sánh: D.items = danh sách thay đổi để tô và nhảy tới
  const D = { on: false, items: [], cur: 0, dim: true };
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
      const color = DIFF_COLOR[it.kind];
      if (it.kind === 'edge') {
        let link = null;
        d.links.each((l) => { if (!link && l.data && String(l.data.from) === String(it.from) && String(l.data.to) === String(it.to)) link = l; });
        if (!link || !link.points || link.points.count < 2) return;
        const pts = [];
        link.points.each((pt) => { const v = d.transformDocToView(pt); pts.push(`${v.x},${v.y}`); });
        marks += `<polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="${cur ? 7 : 5}" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/>`;
        const mid = link.midPoint ? d.transformDocToView(link.midPoint) : null;
        if (mid) {
          const label = DIFF_LABEL.edge;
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
      const label = DIFF_LABEL[it.kind];
      const lw = label.length * 7 + 14;
      labels += `<rect x="${x + ww - lw}" y="${y - 20}" width="${lw}" height="18" rx="4" fill="${color}"/>` +
        `<text x="${x + ww - lw / 2}" y="${y - 7}" fill="#fff" font-size="12" font-family="system-ui,sans-serif" text-anchor="middle">${label}</text>`;
    });
    S.box.innerHTML = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">` +
      (D.dim ? `<path fill-rule="evenodd" fill="rgba(255,255,255,.55)" d="M0 0H${W}V${H}H0Z${holes}"/>` : '') +
      marks + labels + '</svg>';
  }

  function diffGo(k, avoid) {
    const d = S.d;
    if (!d || !D.items.length) return;
    D.cur = ((k % D.items.length) + D.items.length) % D.items.length;
    const b = itemBounds(D.items[D.cur]);
    if (b && b.isReal()) centerOn(b, avoid);
    schedule();
    post({ type: 'diffShown', count: D.items.length, cur: D.cur, located: !!b });
  }

  function diffOff(silent) {
    if (!D.on) return;
    D.on = false; D.items = []; D.cur = 0;
    if (!S.q) { detach(); if (S.box) S.box.remove(); S.box = null; } else schedule();
    if (!silent) post({ type: 'diffOff' });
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
    if (location.href !== S.href || !document.contains(S.d.div)) { if (D.on) diffOff(); if (S.q) off('nav'); S.d = null; }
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
        if (d !== S.d) S.d = d;
        const fresh = !D.on;
        D.on = true; D.items = m.items || []; D.cur = 0; D.dim = m.dim !== false; S.href = location.href;
        if (fresh) attach();
        ensureBox();
        if (D.items.length) diffGo(0, m.avoid); else { schedule(); post({ type: 'diffShown', count: 0, cur: 0, located: false }); }
      } else if (m.op === 'diffGo') {
        diffGo(m.k, m.avoid);
      } else if (m.op === 'diffOff') {
        diffOff();
      }
    } catch (e) {
      post({ type: 'error', message: String(e && e.message || e) });
    }
  });
})();
