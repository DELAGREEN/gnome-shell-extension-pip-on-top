import {readFileSync} from 'node:fs';
const SRC = process.env.EXT_JS ||
  new URL('../extension.js', import.meta.url).pathname;
let code = readFileSync(SRC, 'utf8')
  .replace(/^import .*$/gm, '')
  .replace('export default class PipOnTop extends Extension', 'class PipOnTop extends Extension');

const Meta = {TabList: {NORMAL: 1, NORMAL_ALL: 2}};
const _ = s => s;
let curSettings;
const Extension = class { getSettings() { return curSettings; } };

function win(o) {
  return {
    title: o.title || '', _cls: o.cls === undefined ? null : o.cls, _pid: o.pid || 0,
    _tr: o.tr || null, above: false, on_all_workspaces: false, calls: [],
    get_wm_class() { return this._cls; },
    get_pid() { return this._pid; },
    get_transient_for() { return this._tr; },
    make_above() { this.above = true; this.calls.push('make_above'); },
    unmake_above() { this.above = false; this.calls.push('unmake_above'); },
    stick() { this.on_all_workspaces = true; this.calls.push('stick'); },
    unstick() { this.on_all_workspaces = false; this.calls.push('unstick'); },
    connect() { return 1; },
    disconnect() {},
  };
}

const all = [];
const globalObj = {
  display: {get_tab_list: () => all},
  get_window_actors: () => [],
  window_manager: {connect_after: () => 1, disconnect() {}},
};

const PipOnTop = new Function('global', 'Meta', 'Extension', '_',
  code + '; return PipOnTop;')(globalObj, Meta, Extension, _);

function mkExt(stick) {
  curSettings = {_stick: stick, connect: () => 1, disconnect() {},
    get_boolean(k) { return k === 'stick' && this._stick; }};
  const e = new PipOnTop();
  e.settings = curSettings;
  return e;
}

let failed = 0;
const check = (name, cond, extra = '') => {
  if (cond) console.log('PASS', name);
  else { failed++; console.log('FAIL', name, extra); }
};

// 1. Yandex main window ignored
{
  all.length = 0;
  const main = win({title: 'Видео — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  all.push(main);
  mkExt(true)._checkTitle(main);
  check('1. main browser window ignored', main.calls.length === 0 && !main.above, JSON.stringify(main.calls));
}

// 2. Chromium PiP (empty wm_class + same pid sibling), stick=true
{
  all.length = 0;
  const main = win({title: 'Видео — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Видео — Example Site', cls: '', pid: 100});
  all.push(main, pip);
  mkExt(true)._checkTitle(pip);
  check('2. Chromium PiP above + sticky', pip.above && pip.on_all_workspaces, JSON.stringify(pip.calls));
}

// 3. PiP title changes later: stays above
{
  all.length = 0;
  const main = win({title: 'Видео — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Видео 1 — Example Site', cls: '', pid: 100});
  all.push(main, pip);
  const e = mkExt(false);
  e._checkTitle(pip);
  pip.title = 'Видео 2 — Example Site';
  e._checkTitle(pip);
  check('3. title change keeps PiP above', pip.above && !pip.calls.includes('unmake_above'), JSON.stringify(pip.calls));
}

// 4. Foreign class-less window without sibling ignored
{
  all.length = 0;
  const w = win({title: 'Some window', cls: '', pid: 200});
  all.push(w);
  mkExt(true)._checkTitle(w);
  check('4. class-less foreign window ignored', w.calls.length === 0 && !w.above, JSON.stringify(w.calls));
}

// 5. Transient dialog ignored
{
  all.length = 0;
  const main = win({title: 'Видео — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const dlg = win({title: 'Печать', cls: '', pid: 100, tr: main});
  all.push(main, dlg);
  mkExt(true)._checkTitle(dlg);
  check('5. transient dialog ignored', dlg.calls.length === 0 && !dlg.above, JSON.stringify(dlg.calls));
}

// 6. Firefox PiP by title
{
  all.length = 0;
  const w = win({title: 'Picture-in-Picture', cls: 'firefox', pid: 300});
  all.push(w);
  mkExt(false)._checkTitle(w);
  check('6. Firefox PiP by title works', w.above && !w.on_all_workspaces, JSON.stringify(w.calls));
}

// 7. "- YouTube" title match
{
  all.length = 0;
  const main = win({title: 'Видео - YouTube — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Видео - YouTube', cls: 'yandex-browser', pid: 100});
  all.push(main, pip);
  mkExt(false)._checkTitle(pip);
  check('7. "- YouTube" title match works', pip.above, JSON.stringify(pip.calls));
}

// 8. Old unmake behavior preserved
{
  all.length = 0;
  const w = win({title: 'Picture-in-Picture', cls: 'firefox', pid: 300});
  all.push(w);
  const e = mkExt(false);
  e._checkTitle(w);
  w.title = 'Ordinary page';
  e._checkTitle(w);
  check('8. old unmake behavior preserved', !w.above && w.calls.includes('unmake_above'), JSON.stringify(w.calls));
}

// 9. XWayland PiP (null wm_class)
{
  all.length = 0;
  const main = win({title: 'Page — Яндекс Браузер', cls: 'Yandex-browser', pid: 101});
  const pip = win({title: 'Page', cls: null, pid: 101});
  all.push(main, pip);
  mkExt(false)._checkTitle(pip);
  check('9. XWayland PiP (null wm_class) detected', pip.above, JSON.stringify(pip.calls));
}

console.log(failed === 0 ? 'ALL TESTS PASSED' : `${failed} TEST(S) FAILED`);
process.exit(failed ? 1 : 0);
