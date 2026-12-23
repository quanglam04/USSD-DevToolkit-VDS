// Chạy trong chính trang CMS (world MAIN).
// Bọc WebSocket để "nghe" các frame STOMP mà Emulator gửi/nhận.
// Không sửa nội dung, chỉ sao chép ra cho panel đọc qua window.postMessage.
(() => {
  if (window.__ussdAutoTestHooked) return;
  window.__ussdAutoTestHooked = true;

  const NativeWS = window.WebSocket;

  function splitChunks(raw) {
    if (typeof raw !== 'string') return [];
    // SockJS: a["..."] (nhận) hoặc ["..."] (gửi)
    if (raw.startsWith('a[')) {
      try { return JSON.parse(raw.slice(1)); } catch (e) { return []; }
    }
    if (raw.startsWith('[')) {
      try { return JSON.parse(raw); } catch (e) { return [raw]; }
    }
    return [raw];
  }

  function parseFrames(raw) {
    const out = [];
    for (const chunk of splitChunks(raw)) {
      for (const f of String(chunk).split('\0')) {
        if (!f.trim()) continue;
        const sep = f.indexOf('\n\n');
        const head = (sep < 0 ? f : f.slice(0, sep)).replace(/^\n+/, '');
        const body = sep < 0 ? '' : f.slice(sep + 2);
        const lines = head.split('\n');
        const command = (lines.shift() || '').trim();
        const headers = {};
        for (const l of lines) {
          const k = l.indexOf(':');
          if (k > 0) headers[l.slice(0, k)] = l.slice(k + 1);
        }
        out.push({ command, headers, body });
      }
    }
    return out;
  }

  function emit(dir, frame) {
    window.postMessage({ __ussdAutoTest: true, dir, frame, t: Date.now() }, '*');
  }

  function WrappedWS(url, protocols) {
    const ws = protocols === undefined ? new NativeWS(url) : new NativeWS(url, protocols);
    ws.addEventListener('message', (ev) => {
      try {
        const d = ev.data;
        window.postMessage({ __ussdAutoTestRaw: true }, '*'); // đếm frame để chẩn đoán
        if (typeof d === 'string') { for (const f of parseFrames(d)) emit('in', f); }
        else if (d instanceof ArrayBuffer) { for (const f of parseFrames(new TextDecoder().decode(d))) emit('in', f); }
        else if (d && typeof d.text === 'function') { d.text().then((t) => { for (const f of parseFrames(t)) emit('in', f); }); }
      } catch (e) { /* bỏ qua */ }
    });
    const nativeSend = ws.send.bind(ws);
    ws.send = (data) => {
      try { for (const f of parseFrames(data)) emit('out', f); } catch (e) { /* bỏ qua */ }
      return nativeSend(data);
    };
    return ws;
  }
  WrappedWS.prototype = NativeWS.prototype;
  WrappedWS.CONNECTING = 0;
  WrappedWS.OPEN = 1;
  WrappedWS.CLOSING = 2;
  WrappedWS.CLOSED = 3;
  window.WebSocket = WrappedWS;
})();
