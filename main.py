import json
import os
import threading
import time
import urllib.request

import decky

# Keyboard Preview — backend CDP injector.
#
# Why backend injection instead of frontend DOM code?
# Decky frontend plugins execute in the shared JS context, while the
# on-screen keyboard panel renders in a per-window document (Gamepad UI /
# overlay). Page-local code in the frontend therefore never sees the
# panel. This is the same reason theming plugins (e.g. CSS Loader) inject
# from the backend through the DevTools protocol: backend code enumerates
# steamwebhelper targets on 127.0.0.1:8080 and evaluates our installer in
# every document — present and future (addScriptToEvaluateOnNewDocument).
#
# Coexistence with other plugins (e.g. CSS Loader themes):
#  - We never reload/navigate any Steam page.
#  - Our script registration is removed again on stop.
#  - The in-page installer is guarded by a unique globalname and removes
#    every trace of itself on uninstall.
#  - The preview bar samples the panel's computed styles every tick, so
#    it follows active themes instead of fighting them.
#
# No privileges beyond the standard plugin backend are required: the
# DevTools endpoint is unauthenticated loopback, no files are written
# outside the plugin settings dir, and no system services are touched.

CDP_HTTP = "http://127.0.0.1:8080/json"

INSTALLER_JS = r'''(() => {
  if (window.__kpvInstalled) return 'already-installed';
  window.__kpvInstalled = true;
  var S = { buf:'', caret:0, bar:null, panel:null, hooked:false, mode:'waiting...', handles:[], timer:null,
            suppress:0, compInstance:null, origForward:null, stackFilterHits:0, lastE:null, lastTs:0, viewPx:0 };
  function popGrapheme(s){
    try{
      var Seg = Intl.Segmenter;
      var parts = Array.from(new Seg(undefined, {granularity:'grapheme'}).segment(s));
      parts.pop();
      return parts.map(function(x){ return x.segment; }).join('');
    }catch(e){ return s.slice(0,-1); }
  }
  function graphemesOf(s){
    try{
      var Seg = Intl.Segmenter;
      var out = [];
      new Seg(undefined, {granularity:'grapheme'}).segment(s).forEach(function(p){ out.push(p.segment); });
      return out;
    }catch(e){ return s.split(''); }
  }
  function insertAtCaret(str){
    if (typeof str !== 'string' || !str) return;
    var G = graphemesOf(S.buf);
    if (S.caret > G.length) S.caret = G.length;
    if (S.caret < 0) S.caret = 0;
    var parts = graphemesOf(str);
    var args = [S.caret, 0].concat(parts);
    G.splice.apply(G, args);
    S.caret += parts.length;
    S.buf = G.join('');
    if (S.buf.length > 2000){
      S.buf = S.buf.slice(-2000);
      var n = graphemesOf(S.buf).length;
      if (S.caret > n) S.caret = n;
    }
    render();
  }
  function apply(e){
    if (typeof e !== 'string' || !e) return;
    if (S.suppress > 0) return;
    try{
      var st = (new Error()).stack || '';
      if (st.indexOf('OnForwardKeyEvent') >= 0){ S.stackFilterHits++; return; }
    }catch(err){}
    // Hybrid-input safeguard: with the OSK open, a physical keystroke can
    // be dispatched twice through OSK-side routes (input simulator + direct
    // key event). The native commit path dedupes downstream (field stays
    // single); mirror that here for identical chars arriving <50ms apart.
    // Legit OSK repeats (touch taps, gamepad repeat) are far slower, and
    // held Backspace is exempt.
    var nowTs = Date.now();
    if (e !== 'Backspace' && e === S.lastE && (nowTs - S.lastTs) < 50) return;
    S.lastE = e; S.lastTs = nowTs;
    var G = graphemesOf(S.buf);
    if (S.caret > G.length) S.caret = G.length;
    if (S.caret < 0) S.caret = 0;
    if (e === 'Backspace'){
      if (S.caret > 0){ G.splice(S.caret - 1, 1); S.caret--; S.buf = G.join(''); }
    } else if (e === 'Enter' || e === 'Tab') {
      G.splice(S.caret, 0, e === 'Enter' ? '\n' : '\t');
      S.caret++; S.buf = G.join('');
    } else if (e === 'ArrowLeft') {
      if (S.caret > 0) S.caret--;
    } else if (e === 'ArrowRight') {
      if (S.caret < G.length) S.caret++;
    } else if (e === 'ArrowUp' || e === 'ArrowDown') {
      var starts = [0];
      for (var i = 0; i < G.length; i++) if (G[i] === '\n') starts.push(i + 1);
      var line = 0;
      for (var j = 0; j < starts.length; j++) if (starts[j] <= S.caret) line = j;
      var col = S.caret - starts[line];
      if (e === 'ArrowUp') {
        if (line === 0) S.caret = 0;
        else {
          var prevLen = (starts[line] - 1) - starts[line - 1];
          S.caret = starts[line - 1] + Math.min(col, prevLen);
        }
      } else {
        if (line >= starts.length - 1) S.caret = G.length;
        else {
          var nextStart = starts[line + 1];
          var nextEnd = (line + 2 < starts.length) ? starts[line + 2] - 1 : G.length;
          S.caret = nextStart + Math.min(col, nextEnd - nextStart);
        }
      }
    } else if (e.indexOf('VK') !== 0 && e.indexOf('SwitchKeys') !== 0) {
      insertAtCaret(e);
      return;
    }
    if (S.buf.length > 2000){
      S.buf = S.buf.slice(-2000);
      var n = graphemesOf(S.buf).length;
      if (S.caret > n) S.caret = n;
    }
    render();
  }
  function render(){
    if (!S.bar) return;
    var G = graphemesOf(S.buf);
    if (S.caret > G.length) S.caret = G.length;
    if (S.caret < 0) S.caret = 0;
    var before = G.slice(0, S.caret).join('').replace(/\n/g, '\u23CE');
    var after = G.slice(S.caret).join('').replace(/\n/g, '\u23CE');
    var bEl = S.bar.querySelector('.kpv-before'); if (bEl) bEl.textContent = before;
    var aEl = S.bar.querySelector('.kpv-after'); if (aEl) aEl.textContent = after;
    var md = S.bar.querySelector('.kpv-mode'); if (md) md.textContent = S.mode;
    // Single-line horizontal scrolling: the whole buffer lives on one
    // nowrap line inside .kpv-scroller; translate it so the caret
    // stays visible, scrolling back when the caret moves left.
    var sc = S.bar.querySelector('.kpv-scroller');
    var icon = S.bar.querySelector('.kpv-icon');
    if (sc && bEl){
      var iconW = icon ? icon.offsetWidth + 8 : 0;
      var visW = Math.max(50, (S.bar.clientWidth || 0) - 20 - iconW);
      var caretX = bEl.offsetWidth + 1;
      var view = S.viewPx || 0;
      if (caretX < view + 48) view = Math.max(0, caretX - 48);
      else if (caretX > view + visW - 48) view = caretX - visW + 48;
      var maxScroll = Math.max(0, (sc.offsetWidth || 0) - visW);
      if (view > maxScroll) view = maxScroll;
      if (view < 0) view = 0;
      S.viewPx = view;
      sc.style.transform = 'translateX(' + (-view) + 'px)';
    }
  }
  function findPanel(){
    var k = document.querySelector('[data-key]');
    if (!k) return null;
    var el = k;
    while (el && !(el.getAttribute && el.getAttribute('role') === 'grid')) el = el.parentElement;
    return el || k;
  }
  function findHookTargets(panel){
    var out = { mgr:null, inst:null };
    try{
      var fk = Object.keys(panel).filter(function(k){ return k.indexOf('__reactFiber$') === 0; })[0];
      if (!fk) return out;
      var f = panel[fk], hops = 0;
      while (f && hops++ < 80){
        var sn = f.stateNode;
        if (sn){
          var props = sn.props || {};
          if (!out.mgr && props.VirtualKeyboardManager) out.mgr = props.VirtualKeyboardManager;
          if (!out.inst && typeof sn.OnForwardKeyEvent === 'function' && typeof sn.TypeKeyInternal === 'function') out.inst = sn;
        }
        if (!out.mgr){
          var mp = f.memoizedProps || {};
          if (mp.VirtualKeyboardManager) out.mgr = mp.VirtualKeyboardManager;
        }
        if (out.mgr && out.inst) break;
        f = f.return;
      }
    }catch(e){}
    return out;
  }
  function reg(sigObj, fn){
    try{ var h = sigObj.Register(fn); if (h) S.handles.push(h); return true; }
    catch(e){ return false; }
  }
  function domFallback(ev){
    var t = ev.target;
    while (t && !(t.getAttribute && t.getAttribute('data-key'))) t = t.parentElement;
    if (!t) return;
    apply(t.getAttribute('data-key'));
  }
  function hook(){
    if (S.hooked || !S.panel) return;
    var t = findHookTargets(S.panel);
    var hookedMgr = false;
    if (t.mgr && t.mgr.OnTextEntered && !t.mgr.__kpvRegistered){
      hookedMgr = reg(t.mgr.OnTextEntered, apply);
      if (hookedMgr){
        t.mgr.__kpvRegistered = true; S.registeredMgr = t.mgr;
        if (t.mgr.OnActiveElementChanged)
          reg(t.mgr.OnActiveElementChanged, function(){ S.buf=''; S.caret=0; render(); });
      }
    } else if (t.mgr && t.mgr.__kpvRegistered) {
      hookedMgr = true; // already feeding a preview; never register twice
    }
    if (hookedMgr){
      // Paste mirroring: SendClientPasteCommand synthesizes Ctrl+V natively
      // and bypasses DispatchKeypress; mirror the clipboard text at the caret.
      try {
        var MCtor = t.mgr.constructor;
        if (MCtor && MCtor.prototype && typeof MCtor.prototype.SendClientPasteCommand === 'function' && !MCtor.__kpvPasteWrapped) {
          MCtor.__kpvPasteWrapped = true;
          S.pasteCtor = MCtor;
          S.origPaste = MCtor.prototype.SendClientPasteCommand;
          var origPaste = S.origPaste;
          MCtor.prototype.SendClientPasteCommand = function () {
            var rr = origPaste.apply(this, arguments);
            try {
              if (navigator.clipboard && navigator.clipboard.readText) {
                navigator.clipboard.readText().then(function (txt) {
                  if (txt) insertAtCaret(txt);
                }).catch(function () { /* permission/focus unavailable: paste unmirrored */ });
              }
            } catch (e2) {}
            return rr;
          };
        }
      } catch (e) {}
      if (t.inst && !t.inst.__kpvWrapped){
        var orig = t.inst.OnForwardKeyEvent;
        t.inst.__kpvWrapped = true;
        S.compInstance = t.inst; S.origForward = orig;
        t.inst.OnForwardKeyEvent = function(){
          S.suppress++;
          try{ return orig.apply(this, arguments); }
          finally{ S.suppress--; }
        };
      }
      S.hooked = true; S.mode = 'manager';
    }
    if (!S.hooked){
      S.panel.addEventListener('touchend', domFallback, true);
      S.panel.addEventListener('click', domFallback, true);
      S.hooked = true; S.mode = 'dom fallback';
    }
    render();
  }
  function syncTheme(){
    if (!S.bar || !S.panel) return;
    var cs = getComputedStyle(S.panel);
    function cv(n, f){ try{ var x = cs.getPropertyValue(n).trim(); return x || f; }catch(e){ return f; } }
    // Prefer the actually-used background (covers themes that paint the
    // panel directly instead of via the variable); fall back to the var
    // when the used background is transparent (e.g. gradient/image themes).
    var usedBg = cs.backgroundColor;
    var bgOpaque = usedBg && usedBg !== 'rgba(0, 0, 0, 0)' && usedBg !== 'transparent';
    S.bar.style.background = bgOpaque ? usedBg : cv('--background-color', 'rgba(8,10,14,.90)');
    S.bar.style.color = cv('--foreground-color', '#fff');
    S.bar.style.fontFamily = cs.fontFamily;
    S.bar.style.fontSize = cs.fontSize;
    var caret = S.bar.querySelector('.kpv-caret');
    if (caret) caret.style.background = cv('--key-color', '#fff');
  }
  function positionBar(){
    if (!S.bar || !S.panel) return;
    var r = S.panel.getBoundingClientRect();
    if (!r.width){ S.bar.style.visibility = 'hidden'; return; }
    S.bar.style.visibility = 'visible';
    syncTheme();
    var br = S.bar.getBoundingClientRect();
    var bh = br.height || S.bar.offsetHeight || 30;
    var above = r.top > window.innerHeight / 2;
    S.bar.style.left = r.left + 'px';
    S.bar.style.width = r.width + 'px';
    S.bar.style.top = (above ? (r.top - bh + 1.5) : (r.bottom - 1.5)) + 'px';
    S.bar.style.borderRadius = above ? '8px 8px 0 0' : '0 0 8px 8px';
    S.bar.style.borderTop = 'none';
    S.bar.style.borderBottom = 'none';
  }
  function ensureBar(){
    var p = findPanel();
    if (!p){
      if (S.bar){ S.bar.remove(); S.bar = null; }
      S.panel = null; S.hooked = false; S.buf = ''; S.caret = 0;
      return;
    }
    if (S.panel !== p){
      S.panel = p; S.hooked = false; S.buf = ''; S.caret = 0;
      if (S.bar){ S.bar.remove(); S.bar = null; }
    }
    if (!S.bar){
      var d = document.createElement('div');
      d.id = 'kbd-preview';
      d.innerHTML = '<span class="kpv-icon" style="opacity:.55;margin-right:8px">\u270E</span><span class="kpv-scroller" style="display:inline-block;white-space:nowrap;will-change:transform"><span class="kpv-before"></span><span class="kpv-caret" style="display:inline-block;width:2px;height:1em;background:#fff;vertical-align:-2px;margin-left:1px"></span><span class="kpv-after"></span></span>';
      d.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;line-height:1.5;padding:5px 10px 6px;overflow:hidden;white-space:nowrap;box-sizing:border-box;backdrop-filter:blur(6px);background:rgba(8,10,14,.90);color:#fff;font-family:inherit';
      document.body.appendChild(d);
      S.bar = d;
      var st = document.createElement('style');
      st.id = 'kbd-preview-style';
      st.textContent = '@keyframes kpvblink{0%,49%{opacity:1}50%,100%{opacity:0}}#kbd-preview .kpv-caret{animation:kpvblink 1s steps(1) infinite}';
      document.head.appendChild(st);
      if (window.ResizeObserver){ try{ new ResizeObserver(function(){ positionBar(); }).observe(p); }catch(e){} }
    }
    if (!S.hooked) hook();
    positionBar();
    render();
  }
  S.timer = setInterval(ensureBar, 350);
  window.addEventListener('resize', positionBar);
  window.__kpvUninstall = function(){
    clearInterval(S.timer);
    window.removeEventListener('resize', positionBar);
    S.handles.forEach(function(h){ try{ if (h && h.Unregister) h.Unregister(); }catch(e){} });
    try{ if (S.registeredMgr) delete S.registeredMgr.__kpvRegistered; }catch(e){}
    try{
      if (S.pasteCtor && S.origPaste){
        S.pasteCtor.prototype.SendClientPasteCommand = S.origPaste;
        delete S.pasteCtor.__kpvPasteWrapped;
      }
    }catch(e){}
    try{
      if (S.compInstance && S.origForward){
        S.compInstance.OnForwardKeyEvent = S.origForward;
        delete S.compInstance.__kpvWrapped;
      }
    }catch(e){}
    if (S.bar) S.bar.remove();
    var stEl = document.getElementById('kbd-preview-style');
    if (stEl) stEl.remove();
    delete window.__kpvInstalled;
    delete window.__kpvUninstall;
  };
  ensureBar();
  return 'installed';
})()'''

UNINSTALL_JS = "window.__kpvUninstall && window.__kpvUninstall()"


class _Injector:
    def __init__(self):
        self._thread = None
        self._stop = threading.Event()
        self._lock = threading.Lock()
        self._conns = {}  # target_id -> {"ws", "sig", "script_id", "next_id"}
        self.enabled = False
        self.last_error = ""
        self._clip_ok = False

    # -- settings persistence (plugin settings dir, per Decky conventions) --
    def _settings_path(self):
        base = getattr(decky, "DECKY_PLUGIN_SETTINGS_DIR", None) or os.path.expanduser(
            "~/.config/decky-keyboard-preview"
        )
        os.makedirs(base, exist_ok=True)
        return os.path.join(base, "settings.json")

    def _load_pref(self):
        try:
            with open(self._settings_path()) as f:
                return json.load(f).get("enabled", True)
        except Exception:
            return True

    def _save_pref(self, value):
        try:
            with open(self._settings_path(), "w") as f:
                json.dump({"enabled": bool(value)}, f)
        except Exception:
            pass

    # -- lifecycle ------------------------------------------------------------
    def start(self):
        with self._lock:
            if self.enabled:
                return
            self.enabled = True
            self._stop.clear()
            self._thread = threading.Thread(
                target=self._loop, name="kbd-preview-injector", daemon=True
            )
            self._thread.start()
        self._save_pref(True)
        decky.logger.info("Keyboard Preview injector started")

    def stop(self, save_pref=True):
        with self._lock:
            if not self.enabled:
                return
            self.enabled = False
            self._stop.set()
        if save_pref:
            self._save_pref(False)
        self._uninstall_all()
        decky.logger.info("Keyboard Preview injector stopped")

    def status(self):
        with self._lock:
            return {
                "enabled": self.enabled,
                "targets": len(self._conns),
                "error": self.last_error,
            }

    # -- CDP plumbing ----------------------------------------------------------
    def _send(self, conn, method, params=None, timeout=10):
        conn["next_id"] += 1
        mid = conn["next_id"]
        conn["ws"].send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(f"{method} timed out")
            raw = conn["ws"].recv(timeout=remaining)
            msg = json.loads(raw)
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})

    def _inject_target(self, t):
        from websockets.sync.client import connect as ws_connect

        ws = ws_connect(t["webSocketDebuggerUrl"], open_timeout=5, close_timeout=0.5)
        conn = {"ws": ws, "sig": t["id"] + "|" + t.get("url", ""), "script_id": None, "next_id": 0}
        try:
            self._send(conn, "Runtime.enable")
            self._send(conn, "Page.enable")
            r = self._send(
                conn, "Page.addScriptToEvaluateOnNewDocument", {"source": INSTALLER_JS}
            )
            conn["script_id"] = r.get("identifier")
            ev = self._send(
                conn,
                "Runtime.evaluate",
                {"expression": INSTALLER_JS, "returnByValue": True},
            )
            if ev.get("exceptionDetails"):
                decky.logger.warning(
                    "Keyboard Preview installer JS error in %s: %s",
                    (t.get("title") or "?")[:40],
                    str(ev["exceptionDetails"])[:200],
                )
        except Exception:
            try:
                ws.close()
            except Exception:
                pass
            raise
        with self._lock:
            self._conns[t["id"]] = conn
            self.last_error = ""
        decky.logger.info(
            "Keyboard Preview: injected into target %s", (t.get("title") or "?")[:40]
        )

    def _uninstall_all(self):
        # Stay well under Decky Loader's 5s stop budget even if CEF is
        # unresponsive during a plugin update or shutdown.
        deadline = time.monotonic() + 2.5
        with self._lock:
            conns = list(self._conns.values())
            self._conns.clear()
        for conn in conns:
            rem = deadline - time.monotonic()
            if rem > 0.05:
                try:
                    if conn.get("script_id"):
                        self._send(
                            conn,
                            "Page.removeScriptToEvaluateOnNewDocument",
                            {"identifier": conn["script_id"]},
                            timeout=min(0.6, rem),
                        )
                except Exception:
                    pass
                rem = deadline - time.monotonic()
                if rem > 0.05:
                    try:
                        self._send(
                            conn,
                            "Runtime.evaluate",
                            {"expression": UNINSTALL_JS, "returnByValue": True},
                            timeout=min(0.6, rem),
                        )
                    except Exception:
                        pass
            try:
                if deadline - time.monotonic() > 0.05:
                    conn["ws"].close()
                elif getattr(conn["ws"], "socket", None) is not None:
                    conn["ws"].socket.close()
            except Exception:
                pass

    def _grant_clipboard_once(self):
        # Best-effort: allow clipboard-read for Steam's own loopback origin
        # so the in-page installer can mirror VKPaste text into the preview.
        # Harmless if unsupported (on this CEF build readText works either way).
        try:
            from websockets.sync.client import connect as ws_connect

            with urllib.request.urlopen(
                "http://127.0.0.1:8080/json/version", timeout=3
            ) as resp:
                version = json.load(resp)
            url = version.get("webSocketDebuggerUrl")
            if not url:
                return False
            ws = ws_connect(url, open_timeout=5, close_timeout=2)
            try:
                ws.send(
                    json.dumps(
                        {
                            "id": 1,
                            "method": "Browser.grantPermissions",
                            "params": {
                                "origin": "https://steamloopback.host",
                                "permissions": ["clipboardReadWrite"],
                            },
                        }
                    )
                )
                msg = json.loads(ws.recv(timeout=10))
                if "error" in msg:
                    decky.logger.warning(
                        "Clipboard permission grant refused: %s", msg["error"]
                    )
                    return False
                else:
                    decky.logger.info(
                        "Clipboard permission granted for Steam loopback origin"
                    )
                    return True
            finally:
                try:
                    ws.close()
                except Exception:
                    pass
        except Exception as e:
            decky.logger.warning("Clipboard permission grant attempt failed: %s", e)
            return False

    def _loop(self):
        while not self._stop.is_set():
            if not self._clip_ok:
                self._clip_ok = bool(self._grant_clipboard_once())
            try:
                with urllib.request.urlopen(CDP_HTTP, timeout=3) as resp:
                    targets = json.load(resp)
                alive = set()
                for t in targets:
                    if self._stop.is_set():
                        break
                    if t.get("type") != "page":
                        continue
                    alive.add(t["id"])
                    sig = t["id"] + "|" + t.get("url", "")
                    with self._lock:
                        cur = self._conns.get(t["id"])
                    if cur and cur["sig"] == sig:
                        continue
                    if cur:
                        try:
                            cur["ws"].close()
                        except Exception:
                            pass
                        with self._lock:
                            self._conns.pop(t["id"], None)
                    try:
                        self._inject_target(t)
                    except Exception as e:
                        self.last_error = str(e)
                        decky.logger.warning(
                            "Keyboard Preview inject failed for %s: %s",
                            (t.get("title") or "?")[:40],
                            e,
                        )
                with self._lock:
                    dead = [i for i in self._conns if i not in alive]
                    dead_conns = [self._conns.pop(i) for i in dead]
                for c in dead_conns:
                    try:
                        c["ws"].close()
                    except Exception:
                        pass
            except Exception as e:
                self.last_error = str(e)
            self._stop.wait(2.0)


_injector = _Injector()


class Plugin:
    async def _main(self):
        if _injector._load_pref():
            _injector.start()
        decky.logger.info("Keyboard Preview backend ready (CDP injector).")

    async def _unload(self):
        # Do not persist "disabled" here: loader restarts (updates,
        # reboots) must not flip the user's saved preference off.
        _injector.stop(save_pref=False)

    async def _uninstall(self):
        _injector.stop(save_pref=False)

    async def get_status(self):
        return _injector.status()

    async def set_enabled(self, enabled: bool):
        if enabled:
            _injector.start()
        else:
            _injector.stop()
        return _injector.status()
