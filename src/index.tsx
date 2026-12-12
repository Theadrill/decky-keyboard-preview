import { definePlugin } from "@decky/api";
import { PanelSection, PanelSectionRow, ToggleField } from "@decky/ui";
import { useState } from "react";
import { FaKeyboard } from "react-icons/fa";

// ---------------------------------------------------------------------------
// Keyboard Preview
//
// Shows a slim bar attached to the Steam on-screen keyboard that mirrors the
// text being typed *on the virtual keyboard*, so the user is not typing
// blind when the keyboard covers the text field (typical in Game Mode).
//
// Design decisions (validated empirically on SteamOS):
//  - Only the virtual-keyboard path is mirrored. Physical-keyboard input is
//    forwarded to the component through OnForwardKeyEvent; those dispatches
//    are filtered out (wrapped method + stack-inspection safety net), so the
//    preview never shows physical typing — the user can already see the
//    field when using a physical keyboard with the OSK closed.
//  - Text is captured from the VirtualKeyboardManager's OnTextEntered signal,
//    i.e. after shift/caps/dead-key composition, so the preview shows the
//    final committed characters.
//  - The bar samples the keyboard panel's computed CSS variables every tick
//    (--background-color, --foreground-color, --key-*, font), so it follows
//    Steam keyboard skins and Decky/CSS-Loader themes indirectly.
//  - The bar is pointer-events:none and lives outside the keyboard layout,
//    so it never steals touches nor triggers the panel's ResizeObserver.
// ---------------------------------------------------------------------------

const PREF_KEY = "decky-keyboard-preview:enabled";
const GUARD_KEY = "__kpvInstalled";

function readPref(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) !== "off";
  } catch {
    return true;
  }
}

function popGrapheme(s: string): string {
  try {
    const Seg = (Intl as any).Segmenter;
    const seg = new Seg(undefined, { granularity: "grapheme" });
    const parts = Array.from(seg.segment(s)) as Array<{ segment: string }>;
    parts.pop();
    return parts.map((x) => x.segment).join("");
  } catch {
    return s.slice(0, -1);
  }
}

class PreviewController {
  private buf = "";
  private bar: HTMLDivElement | null = null;
  private panel: HTMLElement | null = null;
  private hooked = false;
  private handles: Array<{ Unregister?: () => void }> = [];
  private timer: number | undefined = undefined;
  private suppress = 0;
  private compInstance: any = null;
  private origForward: any = null;
  private stackFilterHits = 0;
  private installedByMe = false;

  private mode = "waiting...";

  private onResize = () => this.positionBar();

  install(): boolean {
    const w = window as any;
    if (w[GUARD_KEY]) return false; // another preview (e.g. CDP watcher) is active in this page
    w[GUARD_KEY] = true;
    this.installedByMe = true;
    this.timer = window.setInterval(() => this.ensureBar(), 350);
    window.addEventListener("resize", this.onResize);
    this.ensureBar();
    return true;
  }

  uninstall(): void {
    if (!this.installedByMe) return;
    this.installedByMe = false;
    if (this.timer !== undefined) window.clearInterval(this.timer);
    window.removeEventListener("resize", this.onResize);
    this.handles.forEach((h) => {
      try {
        h?.Unregister?.();
      } catch {}
    });
    this.handles = [];
    try {
      if (this.compInstance && this.origForward) {
        this.compInstance.OnForwardKeyEvent = this.origForward;
        delete this.compInstance.__kpvWrapped;
      }
    } catch {}
    this.compInstance = null;
    this.origForward = null;
    if (this.bar) this.bar.remove();
    this.bar = null;
    this.panel = null;
    this.hooked = false;
    this.buf = "";
    delete (window as any)[GUARD_KEY];
  }

  private apply(e: unknown): void {
    if (typeof e !== "string" || !e) return;
    // Path filter (primary): synchronous flag set by the wrapped
    // OnForwardKeyEvent while a physical-keyboard dispatch is in flight.
    if (this.suppress > 0) return;
    // Path filter (safety net): stack inspection, in case the wrapper was bypassed.
    try {
      const st = new Error().stack || "";
      if (st.indexOf("OnForwardKeyEvent") >= 0) {
        this.stackFilterHits++;
        return;
      }
    } catch {}
    if (e === "Backspace") this.buf = popGrapheme(this.buf);
    else if (e === "Enter") this.buf += "\n";
    else if (e === "Tab") this.buf += "\t";
    else if (e.indexOf("Arrow") === 0) {
      /* caret movement: preview keeps appending at the end */
    } else if (e.indexOf("VK") !== 0 && e.indexOf("SwitchKeys") !== 0) this.buf += e;
    if (this.buf.length > 2000) this.buf = this.buf.slice(-2000);
    this.render();
  }

  private render(): void {
    if (!this.bar) return;
    let txt = this.buf.replace(/\n/g, "\u23CE");
    if (txt.length > 140) txt = "\u2026" + txt.slice(-139);
    const el = this.bar.querySelector(".kpv-text");
    if (el) el.textContent = txt;
    const md = this.bar.querySelector(".kpv-mode");
    if (md) md.textContent = this.mode;
  }

  private findPanel(): HTMLElement | null {
    const k = document.querySelector("[data-key]");
    if (!k) return null;
    let el: HTMLElement | null = k as HTMLElement;
    while (el && el.getAttribute?.("role") !== "grid") el = el.parentElement;
    return el || (k as HTMLElement);
  }

  private findHookTargets(panel: HTMLElement): { mgr: any; inst: any } {
    const out: { mgr: any; inst: any } = { mgr: null, inst: null };
    try {
      const fk = Object.keys(panel as any).filter((k) => k.indexOf("__reactFiber$") === 0)[0];
      if (!fk) return out;
      let f: any = (panel as any)[fk];
      let hops = 0;
      while (f && hops++ < 80) {
        const sn = f.stateNode;
        if (sn) {
          const props = sn.props || {};
          if (!out.mgr && props.VirtualKeyboardManager) out.mgr = props.VirtualKeyboardManager;
          if (
            !out.inst &&
            typeof sn.OnForwardKeyEvent === "function" &&
            typeof sn.TypeKeyInternal === "function"
          )
            out.inst = sn;
        }
        if (!out.mgr) {
          const mp = f.memoizedProps || {};
          if (mp.VirtualKeyboardManager) out.mgr = mp.VirtualKeyboardManager;
        }
        if (out.mgr && out.inst) break;
        f = f.return;
      }
    } catch {}
    return out;
  }

  private reg(sigObj: any, fn: (e: any) => void): boolean {
    try {
      const h = sigObj.Register(fn);
      if (h) this.handles.push(h);
      return true;
    } catch {
      return false;
    }
  }

  private domFallback = (ev: Event) => {
    let t: any = ev.target;
    while (t && !(t.getAttribute && t.getAttribute("data-key"))) t = t.parentElement;
    if (!t) return;
    this.apply(t.getAttribute("data-key"));
  };

  private hook(): void {
    if (this.hooked || !this.panel) return;
    const t = this.findHookTargets(this.panel);
    let hookedMgr = false;
    if (t.mgr?.OnTextEntered) {
      hookedMgr = this.reg(t.mgr.OnTextEntered, (e: any) => this.apply(e));
      if (hookedMgr && t.mgr.OnActiveElementChanged)
        this.reg(t.mgr.OnActiveElementChanged, () => {
          this.buf = "";
          this.render();
        });
    }
    if (hookedMgr) {
      // Path filter: wrap the component's OnForwardKeyEvent so dispatches
      // originating from the physical-keyboard forward path are suppressed
      // synchronously while they are in flight.
      if (t.inst && !t.inst.__kpvWrapped) {
        const orig = t.inst.OnForwardKeyEvent;
        t.inst.__kpvWrapped = true;
        this.compInstance = t.inst;
        this.origForward = orig;
        const self = this;
        t.inst.OnForwardKeyEvent = function (this: any) {
          self.suppress++;
          try {
            return orig.apply(this, arguments as any);
          } finally {
            self.suppress--;
          }
        };
      }
      this.hooked = true;
      this.mode = "manager";
    }
    if (!this.hooked) {
      this.panel.addEventListener("touchend", this.domFallback, true);
      this.panel.addEventListener("click", this.domFallback, true);
      this.hooked = true;
      this.mode = "dom fallback";
    }
    this.render();
  }

  private syncTheme(): string {
    // Sample the keyboard panel's computed theme values so the bar follows
    // Steam keyboard skins and Decky/CSS-Loader themes indirectly.
    if (!this.bar || !this.panel) return "rgba(255,255,255,.18)";
    const cs = getComputedStyle(this.panel);
    const cv = (n: string, f: string) => {
      try {
        const x = cs.getPropertyValue(n).trim();
        return x || f;
      } catch {
        return f;
      }
    };
    this.bar.style.background = cv("--background-color", "rgba(8,10,14,.90)");
    this.bar.style.color = cv("--foreground-color", "#fff");
    this.bar.style.fontFamily = cs.fontFamily;
    this.bar.style.fontSize = cs.fontSize;
    const caret = this.bar.querySelector(".kpv-caret") as HTMLElement | null;
    if (caret) caret.style.background = cv("--key-color", "#fff");
    return cv("--key-background-color", "rgba(255,255,255,.18)");
  }

  private positionBar(): void {
    if (!this.bar || !this.panel) return;
    const r = this.panel.getBoundingClientRect();
    if (!r.width) {
      this.bar.style.visibility = "hidden";
      return;
    }
    this.bar.style.visibility = "visible";
    this.syncTheme();
    const br = this.bar.getBoundingClientRect();
    const bh = br.height || this.bar.offsetHeight || 30;
    const above = r.top > window.innerHeight / 2;
    this.bar.style.left = r.left + "px";
    this.bar.style.width = r.width + "px";
    // 1.5px overlap into the panel padding kills the subpixel seam (DPR 1.5)
    // without touching any key row.
    this.bar.style.top = (above ? r.top - bh + 1.5 : r.bottom - 1.5) + "px";
    this.bar.style.borderRadius = above ? "8px 8px 0 0" : "0 0 8px 8px";
    this.bar.style.borderTop = "none";
    this.bar.style.borderBottom = "none";
  }

  private ensureBar(): void {
    const p = this.findPanel();
    if (!p) {
      if (this.bar) {
        this.bar.remove();
        this.bar = null;
      }
      this.panel = null;
      this.hooked = false;
      this.buf = "";
      return;
    }
    if (this.panel !== p) {
      this.panel = p;
      this.hooked = false;
      this.buf = "";
      if (this.bar) {
        this.bar.remove();
        this.bar = null;
      }
    }
    if (!this.bar) {
      const d = document.createElement("div");
      d.id = "kbd-preview";
      d.innerHTML =
        '<span style="opacity:.55;margin-right:8px">\u270E</span>' +
        '<span class="kpv-text" style="white-space:nowrap"></span>' +
        '<span class="kpv-caret" style="display:inline-block;width:2px;height:1em;background:#fff;vertical-align:-2px;margin-left:1px"></span>' +
        '<span class="kpv-mode" style="position:absolute;right:8px;top:3px;font-size:9px;opacity:.45"></span>';
      d.style.cssText =
        "position:fixed;z-index:2147483647;pointer-events:none;line-height:1.5;padding:5px 10px 6px;overflow:hidden;box-sizing:border-box;backdrop-filter:blur(6px);background:rgba(8,10,14,.90);color:#fff;font-family:inherit";
      document.body.appendChild(d);
      this.bar = d;
      const st = document.createElement("style");
      st.textContent =
        "@keyframes kpvblink{0%,49%{opacity:1}50%,100%{opacity:0}}#kbd-preview .kpv-caret{animation:kpvblink 1s steps(1) infinite}";
      document.head.appendChild(st);
      if (window.ResizeObserver) {
        try {
          new ResizeObserver(() => this.positionBar()).observe(p);
        } catch {}
      }
    }
    if (!this.hooked) this.hook();
    this.positionBar();
    this.render();
  }
}

const preview = new PreviewController();

function Content() {
  const [enabled, setEnabled] = useState<boolean>(() => readPref());

  const onToggle = (v: boolean) => {
    setEnabled(v);
    try {
      localStorage.setItem(PREF_KEY, v ? "on" : "off");
    } catch {}
    if (v) preview.install();
    else preview.uninstall();
  };

  return (
    <PanelSection title="Keyboard Preview">
      <PanelSectionRow>
        <ToggleField
          label="Enable preview bar"
          description="Mirrors text typed on the Steam on-screen keyboard in a slim bar attached to the keyboard. Physical keyboards are ignored by design."
          checked={enabled}
          onChange={onToggle}
        />
      </PanelSectionRow>
    </PanelSection>
  );
}

export default definePlugin(() => {
  if (readPref()) preview.install();

  return {
    // The name shown in various decky menus
    name: "Keyboard Preview",
    // The element displayed at the top of your plugin's menu
    titleView: <>Keyboard Preview</>,
    // The content of your plugin's menu
    content: <Content />,
    // The icon displayed in the plugin list
    icon: <FaKeyboard />,
    // The function triggered when your plugin unloads
    onDismount() {
      preview.uninstall();
    },
  };
});
