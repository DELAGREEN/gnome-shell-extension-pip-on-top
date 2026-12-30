import {readFileSync} from 'node:fs';

const SRC = process.env.EXT_JS ||
  new URL('../extension.js', import.meta.url).pathname;
let code = readFileSync(SRC, 'utf8')
  .replace(/^import .*$/gm, '')
  .replace('export default class PipOnTop extends Extension', 'class PipOnTop extends Extension');

// --- stubs ---
const meta = {TabList: {NORMAL: 1, NORMAL_ALL: 2}};
const _ = s => s;
const Extension = class { getSettings() { return curSettings; } };
let curSettings;
let ext; // current instance under test

const files = {};
const timers = []; // {ms, cb, id}
let timerId = 0;
const GLib = {
  PRIORITY_DEFAULT: 0,
  PRIORITY_DEFAULT_IDLE: 200,
  SOURCE_REMOVE: false,
  SOURCE_CONTINUE: true,
  build_filenamev: arr => arr.join('/'),
  get_user_cache_dir: () => '/fakecache',
  file_get_contents: path => files[path]
    ? [true, new TextEncoder().encode(files[path])]
    : [false, null],
  file_set_contents: (path, data) => { files[path] = data; return true; },
  timeout_add: (prio, ms, cb) => { timers.push({ms, cb, id: ++timerId}); return timerId; },
  idle_add: (prio, cb) => { idles.push(cb); return ++timerId; },
};
function runTimers() {
  let guard = 0;
  while (timers.length && guard++ < 50) {
    const t = timers.shift();
    t.cb();
  }
  return guard;
}
const idles = [];
function runIdles() {
  let guard = 0;
  while (idles.length && guard++ < 50)
    idles.shift()();
  return guard;
}

const displays = [];
let displaySignalId = 0;
let focusWindow = null;
const displayObj = {
  connect: (sig, cb) => { displays.push({sig, cb}); return ++displaySignalId; },
  disconnect: id => { const i = displays.findIndex(d => d.id === id); if (i >= 0) displays.splice(i, 1); },
  get_n_monitors: () => 1,
  get_monitor_geometry: i => ({x: 0, y: 0, width: 1920, height: 1080}),
  get_primary_monitor: () => 0,
  get_tab_list: () => allWindows,
  get_focus_window: () => focusWindow,
  get_current_time_roundtrip: () => 12345,
};
const wsObj = {
  get_work_area_for_monitor: i => ({x: 0, y: 32, width: 1920, height: 1048}),
  connect: () => ++timerId,
  disconnect: () => {},
};
const globalObj = {
  display: displayObj,
  workspace_manager: {get_active_workspace: () => wsObj},
  window_manager: {connect_after: () => ++timerId, disconnect: () => {}},
  get_window_actors: () => [],
};
const allWindows = [];

function actorStub() {
  return {
    handlers: {},
    connect(sig, cb) { this.handlers[sig] = cb; return 1; },
    disconnect() {},
    emit(sig) { const cb = this.handlers[sig]; if (cb) cb(); },
  };
}

function win(o) {
  return {
    title: o.title || '', _cls: o.cls === undefined ? null : o.cls, _pid: o.pid || 0,
    _tr: o.tr || null, above: false, on_all_workspaces: false, calls: [],
    rect: o.rect || {x: 0, y: 0, width: 480, height: 270},
    actor: actorStub(),
    get_wm_class() { return this._cls; },
    get_pid() { return this._pid; },
    get_transient_for() { return this._tr; },
    maximized: !!o.maximized, fullscreen: !!o.fullscreen,
    is_maximized() { return this.maximized; },
    is_fullscreen() { return this.fullscreen; },
    get_frame_rect() { return {...this.rect}; },
    move_resize_frame(userOp, x, y, w, h) {
      this.calls.push(['move_resize_frame', x, y, w, h]);
      this.rect = {x, y, width: w, height: h};
      return true;
    },
    get_compositor_private() { return this.actor; },
    activate(t) { this.activated = t; this.calls.push('activate'); },
    located_on_workspace(ws) { return this._activeWs !== false; },
    make_above() { this.above = true; this.calls.push('make_above'); },
    unmake_above() { this.above = false; this.calls.push('unmake_above'); },
    stick() { this.on_all_workspaces = true; this.calls.push('stick'); },
    unstick() { this.on_all_workspaces = false; this.calls.push('unstick'); },
    connect() { return 1; },
    connect_after() { return 1; },
    disconnect() {},
  };
}

const PipOnTop = new Function('global', 'Meta', 'Extension', 'GLib', '_',
  code + '; return PipOnTop;')(globalObj, meta, Extension, GLib, _);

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
const clearFiles = () => { for (const k of Object.keys(files)) delete files[k]; };
const lastGrab = () => displays.filter(d => d.sig === 'grab-op-end').pop();

// 1. enable + grab-op-end saves PiP geometry
{
  clearFiles(); timers.length = 0; allWindows.length = 0;
  const main = win({title: 'Видео — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Видео', cls: '', pid: 100, rect: {x: 300, y: 200, width: 640, height: 360}});
  allWindows.push(main, pip);
  const e = mkExt(true);
  e.enable();
  check('0. enable without file loads null geometry', e._pipGeometry === null);
  pip.rect = {x: 500, y: 400, width: 800, height: 450};
  lastGrab().cb(displayObj, pip, 0);
  check('1. grab-op-end saves PiP geometry',
    files['/fakecache/pip-on-top-geometry.json'] === JSON.stringify({x: 500, y: 400, width: 800, height: 450}),
    JSON.stringify(files));
}

// 2. next enable loads saved geometry
{
  const e2 = mkExt(true);
  e2.enable();
  check('2. enable loads saved geometry',
    JSON.stringify(e2._pipGeometry) === JSON.stringify({x: 500, y: 400, width: 800, height: 450}),
    JSON.stringify(e2._pipGeometry));
}

// 3. new PiP restores geometry on first frame
{
  timers.length = 0; allWindows.length = 0;
  files['/fakecache/pip-on-top-geometry.json'] = JSON.stringify({x: 500, y: 400, width: 800, height: 450});
  const main = win({title: 'x — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video', cls: '', pid: 100, rect: {x: 760, y: 405, width: 480, height: 270}});
  allWindows.push(main, pip);
  const e = mkExt(true);
  e._pipGeometry = {x: 500, y: 400, width: 800, height: 450};
  e._checkTitle(pip);
  check('3a. restore scheduled two fallback timers', timers.length === 2, 'timers=' + timers.length);
  pip.actor.emit('first-frame');
  const mv = pip.calls.filter(Array.isArray);
  check('3b. first-frame applies saved geometry',
    mv.length === 1 && mv[0][1] === 500 && mv[0][2] === 400 && mv[0][3] === 800 && mv[0][4] === 450,
    JSON.stringify(pip.calls));
  runTimers();
  const mv2 = pip.calls.filter(Array.isArray);
  check('3c. timers: 150ms re-applies same rect, 450ms sees match and stops',
    mv2.length === 2 && mv2[1][1] === 500 && mv2[1][2] === 400 && mv2[1][3] === 800 && mv2[1][4] === 450,
    JSON.stringify(mv2));
}

// 4. clamp into monitor work area
{
  const e = mkExt(false);
  e._pipGeometry = {x: -500, y: 5000, width: 5000, height: 300};
  const r = e._clampGeometry(e._pipGeometry);
  check('4. geometry clamped into work area',
    r.x === 0 && r.y === 780 && r.width === 1920 && r.height === 300, JSON.stringify(r));
}

// 5. no saved geometry -> nothing to restore
{
  clearFiles(); timers.length = 0; allWindows.length = 0;
  const main = win({title: 'x — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video', cls: '', pid: 100});
  allWindows.push(main, pip);
  const e = mkExt(false);
  e.enable();
  e._checkTitle(pip);
  check('5. no saved geometry -> nothing to restore',
    pip.calls.filter(Array.isArray).length === 0 && timers.length === 0,
    JSON.stringify({timers: timers.length, calls: pip.calls}));
}

// 6. restore only once (later title change does not re-restore)
{
  timers.length = 0; allWindows.length = 0;
  const main = win({title: 'x — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video 1', cls: '', pid: 100});
  allWindows.push(main, pip);
  const e = mkExt(false);
  e._pipGeometry = {x: 100, y: 100, width: 480, height: 270};
  e._checkTitle(pip);
  runTimers();
  pip.actor.emit('first-frame');
  const before = pip.calls.filter(Array.isArray).length;
  pip.title = 'Video 2';
  e._checkTitle(pip);
  check('6. later title change does not re-restore',
    timers.length === 0 && pip.calls.filter(Array.isArray).length === before,
    JSON.stringify({timers: timers.length, before, after: pip.calls.filter(Array.isArray).length}));
}

// 7. closing PiP saves geometry
{
  clearFiles(); timers.length = 0; allWindows.length = 0;
  const main = win({title: 'x — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video', cls: '', pid: 100, rect: {x: 700, y: 300, width: 600, height: 340}});
  allWindows.push(main, pip);
  const e = mkExt(false);
  e.enable();
  e._onWindowRemoved(null, pip);
  check('7. closing PiP saves geometry',
    files['/fakecache/pip-on-top-geometry.json'] === JSON.stringify({x: 700, y: 300, width: 600, height: 340})
    && !pip._isPipAble, JSON.stringify(files));
}

// 8. grab of a non-PiP window is ignored
{
  clearFiles(); timers.length = 0; allWindows.length = 0;
  const main = win({title: 'x — Яндекс Браузер', cls: 'yandex-browser', pid: 100, rect: {x: 10, y: 10, width: 1200, height: 800}});
  allWindows.push(main);
  const e = mkExt(false);
  e.enable();
  lastGrab().cb(displayObj, main, 0);
  check('8. grab of non-PiP window not saved',
    !files['/fakecache/pip-on-top-geometry.json'] && e._pipGeometry === null, JSON.stringify(files));
}

// 9. title-matched (Firefox-like) PiP also restores geometry
{
  timers.length = 0; allWindows.length = 0;
  const ff = win({title: 'Picture-in-Picture', cls: 'firefox', pid: 300});
  allWindows.push(ff);
  const e = mkExt(false);
  e._pipGeometry = {x: 50, y: 60, width: 500, height: 280};
  e._checkTitle(ff);
  ff.actor.emit('first-frame');
  check('9. title-matched PiP restores geometry too (aspect-fitted 500x281)',
    ff.calls.some(c => Array.isArray(c) && c[1] === 50 && c[2] === 60 && c[3] === 500 && c[4] === 281),
    JSON.stringify(ff.calls));
}

// 10. maximized PiP geometry is not saved
{
  clearFiles(); timers.length = 0; allWindows.length = 0;
  const main = win({title: 'x — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video', cls: '', pid: 100, rect: {x: 0, y: 32, width: 1920, height: 1048}});
  allWindows.push(main, pip);
  const e = mkExt(false);
  e.enable();
  pip.maximized = true;
  lastGrab().cb(displayObj, pip, 0);
  e._onWindowRemoved(null, pip);
  check('10. maximized PiP geometry is not saved',
    !files['/fakecache/pip-on-top-geometry.json'] && e._pipGeometry === null,
    JSON.stringify({files, g: e._pipGeometry}));
}

// 11. fullscreen PiP geometry is not saved
{
  clearFiles(); timers.length = 0; allWindows.length = 0;
  const main = win({title: 'x — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video', cls: '', pid: 100, rect: {x: 0, y: 0, width: 1920, height: 1080}, fullscreen: true});
  allWindows.push(main, pip);
  const e = mkExt(false);
  e.enable();
  e._saveGeometry(pip);
  check('11. fullscreen PiP geometry is not saved',
    !files['/fakecache/pip-on-top-geometry.json'] && e._pipGeometry === null, JSON.stringify(files));
}

// 12. already-poisoned file (fills whole work area) is ignored on restore
{
  clearFiles(); timers.length = 0; allWindows.length = 0;
  files['/fakecache/pip-on-top-geometry.json'] = JSON.stringify({x: 0, y: 32, width: 1920, height: 1048});
  const main = win({title: 'x — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video', cls: '', pid: 100});
  allWindows.push(main, pip);
  const e = mkExt(false);
  e._pipGeometry = {x: 0, y: 32, width: 1920, height: 1048};
  e._checkTitle(pip);
  const t = timers.length;
  pip.actor.emit('first-frame');
  runTimers();
  check('12. work-area-filling saved geometry ignored on restore',
    pip.calls.filter(Array.isArray).length === 0 && t === 0,
    JSON.stringify({calls: pip.calls, timersScheduled: t}));
  check('12b. _clampGeometry returns null for work area rect',
    e._clampGeometry({x: 0, y: 32, width: 1920, height: 1048}) === null);
}

// 13. restore fits saved (barred) geometry to the video aspect of the new window
{
  timers.length = 0; allWindows.length = 0;
  const main = win({title: 'x — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  // 4:3 video -> Chromium opens PiP as 480x360
  const pip = win({title: 'Video 4x3', cls: '', pid: 100, rect: {x: 700, y: 300, width: 480, height: 360}});
  allWindows.push(main, pip);
  const e = mkExt(true);
  e._pipGeometry = {x: 1546, y: 165, width: 374, height: 222};
  e._checkTitle(pip);
  pip.actor.emit('first-frame');
  const mv = pip.calls.filter(Array.isArray);
  check('13. restore fits 374x222 to 4:3 aspect -> 374x281',
    mv.length === 1 && mv[0][1] === 1546 && mv[0][2] === 165 && mv[0][3] === 374 && mv[0][4] === 281,
    JSON.stringify(pip.calls));
}

// 14. grab-resize snaps to video aspect (height changed more -> base on height)
{
  clearFiles(); timers.length = 0; allWindows.length = 0;
  const pip = win({title: 'Video', cls: '', pid: 100, rect: {x: 100, y: 100, width: 480, height: 270}});
  pip._isPipAble = true;
  pip._pipAspect = 480 / 270;
  const e = mkExt(false);
  e._geometryFile = '/fakecache/pip-on-top-geometry.json';
  e._onGrabOpBegin(displayObj, pip, 0);
  pip.rect = {x: 100, y: 100, width: 700, height: 500};
  e._onGrabOpEnd(displayObj, pip, 0);
  const mv = pip.calls.filter(Array.isArray);
  check('14. resize snap uses height -> 889x500',
    mv.length === 1 && mv[0][1] === 100 && mv[0][2] === 100 && mv[0][3] === 889 && mv[0][4] === 500,
    JSON.stringify(pip.calls));
  check('14b. snapped geometry stored',
    files['/fakecache/pip-on-top-geometry.json'] === JSON.stringify({x: 100, y: 100, width: 889, height: 500}),
    JSON.stringify(files));
}

// 15. grab-move does not change size, only saves new position
{
  clearFiles(); timers.length = 0; allWindows.length = 0;
  const pip = win({title: 'Video', cls: '', pid: 100, rect: {x: 100, y: 100, width: 480, height: 270}});
  pip._isPipAble = true;
  pip._pipAspect = 480 / 270;
  const e = mkExt(false);
  e._geometryFile = '/fakecache/pip-on-top-geometry.json';
  e._onGrabOpBegin(displayObj, pip, 0);
  pip.rect = {x: 700, y: 500, width: 480, height: 270};
  e._onGrabOpEnd(displayObj, pip, 0);
  check('15. move saves new position, no resize call',
    pip.calls.filter(Array.isArray).length === 0
    && files['/fakecache/pip-on-top-geometry.json'] === JSON.stringify({x: 700, y: 500, width: 480, height: 270}),
    JSON.stringify({calls: pip.calls, files}));
}

// 16. saved geometry is aspect-fitted from the current width
{
  clearFiles(); allWindows.length = 0;
  const pip = win({title: 'Video', cls: '', pid: 100, rect: {x: 10, y: 20, width: 500, height: 400}});
  pip._isPipAble = true;
  pip._pipAspect = 16 / 9;
  const e = mkExt(false);
  e._geometryFile = '/fakecache/pip-on-top-geometry.json';
  e._saveGeometry(pip);
  check('16. save fits 500x400 -> 500x281',
    files['/fakecache/pip-on-top-geometry.json'] === JSON.stringify({x: 10, y: 20, width: 500, height: 281}),
    JSON.stringify(files));
}

// 17. aspect capture rules
{
  const e = mkExt(false);
  const tiny = win({title: 't', cls: '', pid: 1, rect: {x: 0, y: 0, width: 50, height: 50}});
  e._captureAspect(tiny);
  check('17a. tiny rect ignored', tiny._pipAspect === undefined);
  const w43 = win({title: 't', cls: '', pid: 1, rect: {x: 0, y: 0, width: 480, height: 360}});
  e._captureAspect(w43);
  check('17b. 4:3 aspect captured', Math.abs(w43._pipAspect - 4 / 3) < 1e-9);
  w43.rect = {x: 0, y: 0, width: 800, height: 600};
  e._captureAspect(w43);
  check('17c. existing aspect not overwritten', Math.abs(w43._pipAspect - 4 / 3) < 1e-9);
  const absurd = win({title: 't', cls: '', pid: 1, rect: {x: 0, y: 0, width: 1000, height: 100}});
  e._captureAspect(absurd);
  check('17d. absurd aspect (10:1) ignored', absurd._pipAspect === undefined);
}

// 18. PiP window getting focus returns focus to the browser window
{
  clearFiles(); timers.length = 0; idles.length = 0; allWindows.length = 0; focusWindow = null;
  const main = win({title: 'YouTube — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video', cls: '', pid: 100});
  allWindows.push(main, pip);
  const e = mkExt(true);
  e.enable();
  const focusCb = displays.filter(d => d.sig === 'focus-window').pop().cb;
  focusWindow = main;
  focusCb(displayObj, main, 1);
  focusWindow = pip;
  focusCb(displayObj, pip, 2);
  runIdles();
  check('18. PiP focus -> browser window activated',
    main.activated === 12345 && !pip.calls.includes('activate'),
    JSON.stringify({main: main.calls, pip: pip.calls}));
}

// 19. ordinary window focus only remembered, no activation
{
  clearFiles(); timers.length = 0; idles.length = 0; allWindows.length = 0; focusWindow = null;
  const main = win({title: 'YouTube — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  allWindows.push(main);
  const e = mkExt(true);
  e.enable();
  const focusCb = displays.filter(d => d.sig === 'focus-window').pop().cb;
  focusWindow = main;
  focusCb(displayObj, main, 1);
  runIdles();
  check('19. ordinary focus: no activation, remembered',
    main.activated === undefined && e._lastBrowserWindowByPid.get(100) === main,
    JSON.stringify(main.calls));
}

// 20. fallback: no remembered window -> sibling with wm_class of same pid
{
  clearFiles(); timers.length = 0; idles.length = 0; allWindows.length = 0; focusWindow = null;
  const main = win({title: 'YouTube — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video', cls: '', pid: 100});
  allWindows.push(main, pip);
  const e = mkExt(true);
  e.enable();
  const focusCb = displays.filter(d => d.sig === 'focus-window').pop().cb;
  focusWindow = pip;
  focusCb(displayObj, pip, 2);
  runIdles();
  check('20. fallback finds browser window by pid+wm_class',
    main.activated === 12345, JSON.stringify(main.calls));
}

// 21. remembered window is gone -> no activation
{
  clearFiles(); timers.length = 0; idles.length = 0; allWindows.length = 0; focusWindow = null;
  const main = win({title: 'YouTube — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video', cls: '', pid: 100});
  allWindows.push(main, pip);
  const e = mkExt(true);
  e.enable();
  const focusCb = displays.filter(d => d.sig === 'focus-window').pop().cb;
  focusWindow = main;
  focusCb(displayObj, main, 1);
  main.actor = null;
  allWindows.length = 0;
  allWindows.push(pip);
  focusWindow = pip;
  focusCb(displayObj, pip, 2);
  runIdles();
  check('21. dead remembered window -> no activation',
    main.activated === undefined, JSON.stringify(main.calls));
}

// 22. focus moved away before idle -> no activation
{
  clearFiles(); timers.length = 0; idles.length = 0; allWindows.length = 0; focusWindow = null;
  const main = win({title: 'YouTube — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  const pip = win({title: 'Video', cls: '', pid: 100});
  allWindows.push(main, pip);
  const e = mkExt(true);
  e.enable();
  const focusCb = displays.filter(d => d.sig === 'focus-window').pop().cb;
  focusWindow = main;
  focusCb(displayObj, main, 1);
  focusWindow = pip;
  focusCb(displayObj, pip, 2);
  focusWindow = main;
  runIdles();
  check('22. focus changed before idle -> no activation',
    main.activated === undefined, JSON.stringify(main.calls));
}

// 23. browser window on another workspace -> no activation (no yanking)
{
  clearFiles(); timers.length = 0; idles.length = 0; allWindows.length = 0; focusWindow = null;
  const main = win({title: 'x — Яндекс Браузер', cls: 'yandex-browser', pid: 100});
  main._activeWs = false;
  const pip = win({title: 'Video', cls: '', pid: 100});
  allWindows.push(main, pip);
  const e = mkExt(true);
  e.enable();
  const focusCb = displays.filter(d => d.sig === 'focus-window').pop().cb;
  focusWindow = pip;
  focusCb(displayObj, pip, 2);
  runIdles();
  check('23. browser on another workspace -> no activation',
    main.activated === undefined, JSON.stringify(main.calls));
}

console.log(failed === 0 ? 'ALL TESTS PASSED' : `${failed} TEST(S) FAILED`);
process.exit(failed ? 1 : 0);
