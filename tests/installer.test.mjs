// Unit tests for the installer's apply/render logic (extracted from main.py).
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const here = dirname(fileURLToPath(import.meta.url));
const py = readFileSync(join(here, '..', 'main.py'), 'utf8');
const s0 = py.indexOf("INSTALLER_JS = r'''") + "INSTALLER_JS = r'''".length;
const s1 = py.indexOf("'''", s0);
const src = py.slice(s0, s1);

function between(a, b) {
  const i = src.indexOf(a);
  if (i < 0) throw new Error('marker not found: ' + a);
  const j = src.indexOf(b, i);
  if (j < 0) throw new Error('marker not found: ' + b);
  return src.slice(i, j);
}

const graphemesSrc = between('function graphemesOf', 'function apply');
const applySrc = between('function apply', 'function render');
const renderSrc = between('function render', 'function findPanel');

let fakeNow = 1_000_000;
const realNow = Date.now;
Date.now = () => fakeNow;
const tick = (dt = 60) => { fakeNow += dt; };

function makeCtx() {
  const spans = {
    '.kpv-before': { textContent: '' },
    '.kpv-after': { textContent: '' },
    '.kpv-mode': { textContent: '' },
    '.kpv-caret': { style: {} },
    '.kpv-scroller': { style: {}, offsetWidth: 0 },
    '.kpv-icon': { style: {}, offsetWidth: 20 },
  };
  // Fake layout metrics: 10px per char, scroller wraps the full text.
  for (const key of ['.kpv-before', '.kpv-after']) {
    Object.defineProperty(spans[key], 'offsetWidth', {
      get() { return spans[key].textContent.length * 10; },
    });
  }
  Object.defineProperty(spans['.kpv-scroller'], 'offsetWidth', {
    get() { return spans['.kpv-before'].offsetWidth + spans['.kpv-after'].offsetWidth + 3; },
  });
  const bar = { querySelector: (s) => spans[s] || null, style: {}, clientWidth: 220 };
  const S = {
    buf: '', caret: 0, bar, panel: null, hooked: false, mode: 'test',
    handles: [], timer: null, suppress: 0, compInstance: null,
    origForward: null, stackFilterHits: 0, lastE: null, lastTs: 0, viewPx: 0,
  };
  const factory = new Function('S', graphemesSrc + applySrc + renderSrc + '\nreturn { apply, render, graphemesOf, insertAtCaret: typeof insertAtCaret === "function" ? insertAtCaret : null };');
  const fns = factory(S);
  return { S, spans, apply: fns.apply, render: fns.render, insertAtCaret: fns.insertAtCaret };
}

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra); }
}
function type(ctx, str) { for (const ch of str) { tick(); ctx.apply(ch); } }

// 1. basic typing + caret at end
{
  const c = makeCtx();
  type(c, 'maça');
  check('basic buf', c.S.buf === 'maça', 'got ' + c.S.buf);
  check('basic caret', c.S.caret === 4, 'got ' + c.S.caret);
  check('basic render', c.spans['.kpv-before'].textContent === 'maça' && c.spans['.kpv-after'].textContent === '');
}
// 2. user scenario: move back, delete, fix
{
  const c = makeCtx();
  type(c, 'maça');
  tick(); c.apply('ArrowLeft'); tick(); c.apply('ArrowLeft');
  check('caret moved left x2', c.S.caret === 2, 'got ' + c.S.caret);
  tick(); c.apply('Backspace');
  check('backspace mid-text', c.S.buf === 'mça' && c.S.caret === 1, `buf=${c.S.buf} caret=${c.S.caret}`);
  tick(); c.apply('á');
  check('insert fixed char', c.S.buf === 'máça' && c.S.caret === 2, `buf=${c.S.buf} caret=${c.S.caret}`);
  check('render split at caret', c.spans['.kpv-before'].textContent === 'má' && c.spans['.kpv-after'].textContent === 'ça',
    `before=${c.spans['.kpv-before'].textContent} after=${c.spans['.kpv-after'].textContent}`);
}
// 3. insert in middle + render split
{
  const c = makeCtx();
  type(c, 'abcd');
  tick(); c.apply('ArrowLeft'); tick(); c.apply('ArrowLeft'); tick(); c.apply('X');
  check('insert middle', c.S.buf === 'abXcd' && c.S.caret === 3, `buf=${c.S.buf} caret=${c.S.caret}`);
}
// 4. bounds clamping
{
  const c = makeCtx();
  type(c, 'ab');
  for (let i = 0; i < 5; i++) { tick(); c.apply('ArrowLeft'); }
  check('clamp left', c.S.caret === 0, 'got ' + c.S.caret);
  for (let i = 0; i < 9; i++) { tick(); c.apply('ArrowRight'); }
  check('clamp right', c.S.caret === 2, 'got ' + c.S.caret);
}
// 5. multiline up/down
{
  const c = makeCtx();
  type(c, 'ab'); tick(); c.apply('Enter'); type(c, 'cde');
  check('multiline buf', c.S.buf === 'ab\ncde' && c.S.caret === 6, `buf=${JSON.stringify(c.S.buf)} caret=${c.S.caret}`);
  tick(); c.apply('ArrowUp');
  check('up preserves column(clamped)', c.S.caret === 2, 'got ' + c.S.caret);
  tick(); c.apply('ArrowDown');
  check('down preserves column', c.S.caret === 5, 'got ' + c.S.caret);
  tick(); c.apply('ArrowUp'); tick(); c.apply('ArrowUp');
  check('up at first line -> start', c.S.caret === 0, 'got ' + c.S.caret);
}
// 6. dedupe: same char <50ms collapsed, >50ms accepted
{
  const c = makeCtx();
  tick(1000); c.apply('x');
  c.apply('x'); // same fakeNow -> deduped
  check('dedupe <50ms', c.S.buf === 'x', 'got ' + c.S.buf);
  tick(60); c.apply('x');
  check('repeat after 60ms accepted', c.S.buf === 'xx', 'got ' + c.S.buf);
}
// 7. suppress flag (physical path wrapper active)
{
  const c = makeCtx();
  c.S.suppress = 1;
  tick(); c.apply('z');
  check('suppress blocks apply', c.S.buf === '', 'got ' + c.S.buf);
}
// 8. stack filter via OnForwardKeyEvent name
{
  const c = makeCtx();
  function OnForwardKeyEvent() { c.apply('q'); }
  OnForwardKeyEvent();
  check('stack filter blocks forward path', c.S.buf === '', 'got ' + c.S.buf);
}
// 9. long text: single line, horizontal scroll follows the caret
{
  const c = makeCtx();
  const viewOf = () => {
    const m = /translateX\((-?\d+)px\)/.exec(c.spans['.kpv-scroller'].style.transform || '');
    return m ? -parseInt(m[1], 10) : -1;
  };
  const visW = 220 - 20 - 28; // clientWidth - padding - (icon 20 + margin 8)
  c.S.buf = 'a'.repeat(200);
  c.S.caret = 200;
  c.render();
  const b = c.spans['.kpv-before'].textContent, a = c.spans['.kpv-after'].textContent;
  check('long text not sliced', b.length === 200 && a.length === 0, `b=${b.length} a=${a.length}`);
  const caretX = 200 * 10 + 1;
  check('scrolled so caret visible at end', viewOf() > 0 && caretX >= viewOf() && caretX <= viewOf() + visW,
    `view=${viewOf()} caretX=${caretX} visW=${visW}`);
  // Caret back to the left: view scrolls back and caret stays visible.
  c.S.caret = 10;
  c.render();
  const view2 = viewOf();
  const caretX2 = 10 * 10 + 1;
  check('scroll follows caret left', view2 >= 0 && view2 < 200 && caretX2 >= view2 && caretX2 <= view2 + visW,
    `view2=${view2} caretX2=${caretX2}`);
  // Short text: no scrolling.
  const c2 = makeCtx();
  type(c2, 'hello');
  const m0 = /translateX\((-?\d+)px\)/.exec(c2.spans['.kpv-scroller'].style.transform || '');
  check('short text no scroll', !!m0 && parseInt(m0[1], 10) === 0, `transform=${c2.spans['.kpv-scroller'].style.transform}`);
}

// 10. paste insert at caret (bypasses typing dedupe by design)
{
  const c = makeCtx();
  type(c, 'ab');
  tick(); c.apply('ArrowLeft');
  c.insertAtCaret('XYZ');
  check('paste insert mid-text', c.S.buf === 'aXYZb' && c.S.caret === 4, `buf=${c.S.buf} caret=${c.S.caret}`);
  c.insertAtCaret('aa');
  check('paste keeps repeated chars', c.S.buf === 'aXYZaa' + 'b' && c.S.caret === 6, `buf=${c.S.buf} caret=${c.S.caret}`);
}

Date.now = realNow;
console.log(`\nTOTAL pass=${pass} fail=${fail}`);
process.exit(fail ? 1 : 0);
