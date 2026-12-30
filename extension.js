/*
 * GNOME Shell Extension: PiP on top
 * Developer: Rafostar
 */

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

export default class PipOnTop extends Extension
{
  enable()
  {
    this._lastWorkspace = null;
    this._windowAddedId = 0;
    this._windowRemovedId = 0;

    this.settings = this.getSettings();
    this._settingsChangedId = this.settings.connect(
      'changed', this._onSettingsChanged.bind(this));

    /* PiP window position/size memory (Wayland clients cannot place themselves) */
    this._geometryFile = GLib.build_filenamev(
      [GLib.get_user_cache_dir(), 'pip-on-top-geometry.json']);
    this._pipGeometry = this._loadGeometry();
    this._grabOpEndId = global.display.connect(
      'grab-op-end', this._onGrabOpEnd.bind(this));
    this._grabOpBeginId = global.display.connect(
      'grab-op-begin', this._onGrabOpBegin.bind(this));

    /* Give keyboard focus back to the page when the PiP window receives it */
    this._lastBrowserWindowByPid = new Map();
    this._focusWindowId = global.display.connect(
      'focus-window', this._onFocusWindowChanged.bind(this));

    this._switchWorkspaceId = global.window_manager.connect_after(
      'switch-workspace', this._onSwitchWorkspace.bind(this));
    this._onSwitchWorkspace();
  }

  disable()
  {
    this.settings.disconnect(this._settingsChangedId);
    this.settings = null;

    global.window_manager.disconnect(this._switchWorkspaceId);

    if (this._grabOpEndId) {
      global.display.disconnect(this._grabOpEndId);
      this._grabOpEndId = 0;
    }

    if (this._grabOpBeginId) {
      global.display.disconnect(this._grabOpBeginId);
      this._grabOpBeginId = 0;
    }

    if (this._focusWindowId) {
      global.display.disconnect(this._focusWindowId);
      this._focusWindowId = 0;
    }
    this._lastBrowserWindowByPid = null;

    if (this._lastWorkspace) {
      this._lastWorkspace.disconnect(this._windowAddedId);
      this._lastWorkspace.disconnect(this._windowRemovedId);
    }

    this._lastWorkspace = null;
    this._settingsChangedId = 0;
    this._switchWorkspaceId = 0;
    this._windowAddedId = 0;
    this._windowRemovedId = 0;
    this._pipGeometry = null;

    let actors = global.get_window_actors();
    if (actors) {
      for (let actor of actors) {
        let window = actor.meta_window;
        if (!window) continue;

        if (window._isPipAble) {
          this._saveGeometry(window);
          if (window.above)
            window.unmake_above();
          if (window.on_all_workspaces)
            window.unstick();
        }

        this._onWindowRemoved(null, window);
      }
    }
  }

  _onSettingsChanged(settings, key)
  {
    switch (key) {
      case 'stick':
        /* Updates already present windows */
        this._onSwitchWorkspace();
        break;
      default:
        break;
    }
  }

  _onSwitchWorkspace()
  {
    let workspace = global.workspace_manager.get_active_workspace();
    let wsWindows = global.display.get_tab_list(Meta.TabList.NORMAL, workspace);

    if (this._lastWorkspace) {
      this._lastWorkspace.disconnect(this._windowAddedId);
      this._lastWorkspace.disconnect(this._windowRemovedId);
    }

    this._lastWorkspace = workspace;
    this._windowAddedId = this._lastWorkspace.connect(
      'window-added', this._onWindowAdded.bind(this));
    this._windowRemovedId = this._lastWorkspace.connect(
      'window-removed', this._onWindowRemoved.bind(this));

    /* Update state on already present windows */
    if (wsWindows) {
      for (let window of wsWindows)
        this._onWindowAdded(workspace, window);
    }
  }

  _onWindowAdded(workspace, window)
  {
    if (!window._notifyPipTitleId) {
      window._notifyPipTitleId = window.connect_after(
        'notify::title', this._checkTitle.bind(this));
    }
    this._checkTitle(window);
  }

  _onWindowRemoved(workspace, window)
  {
    if (window._isPipAble)
      this._saveGeometry(window);

    if (this._lastBrowserWindowByPid) {
      for (const [pid, w] of this._lastBrowserWindowByPid) {
        if (w === window)
          this._lastBrowserWindowByPid.delete(pid);
      }
    }

    if (window._notifyPipTitleId) {
      window.disconnect(window._notifyPipTitleId);
      window._notifyPipTitleId = null;
    }
    if (window._isPipAble) {
      window._isPipAble = null;
      window._pipAspect = null;
      window._pipGeomBeforeGrab = null;
    }
  }

  _checkTitle(window)
  {
    if (!window.title)
      return;

    /* Check both translated and untranslated string for
     * users that prefer running applications in English */
    let isPipWin = (window.title == 'Picture-in-Picture'
      || window.title == _('Picture-in-Picture')
      || window.title == 'Picture in picture'
      || window.title == 'Picture-in-picture'
      || window.title.endsWith(' - PiP')
      /* Telegram support */
      || window.title == 'TelegramDesktop'
      /* Yandex.Browser support YouTube */
      || window.title.endsWith(' - YouTube')
      /* Chromium-based browsers (Yandex, Chrome, Chromium, Brave, Edge, ...) */
      || this._isChromiumPip(window));

    if (isPipWin || window._isPipAble) {
      let isNewPip = isPipWin && !window._isPipAble;
      let un = (isPipWin) ? '' : 'un';

      window._isPipAble = true;
      window[`${un}make_above`]();

      /* Change stick if enabled or unstick PipAble windows */
      un = (isPipWin && this.settings.get_boolean('stick')) ? '' : 'un';
      window[`${un}stick`]();

      if (isNewPip) {
        this._captureAspect(window);
        this._restoreGeometry(window);
      }
    }
  }

  _onGrabOpBegin(display, window, op)
  {
    if (!window || !window._isPipAble)
      return;
    try {
      const r = window.get_frame_rect();
      window._pipGeomBeforeGrab = {x: r.x, y: r.y, width: r.width, height: r.height};
    } catch (e) {
      /* ignore */
    }
  }

  _onGrabOpEnd(display, window, op)
  {
    if (!window || !window._isPipAble)
      return;

    const prev = window._pipGeomBeforeGrab;
    window._pipGeomBeforeGrab = null;

    let rect = null;
    try {
      rect = window.get_frame_rect();
    } catch (e) {
      return;
    }

    /* Resize ended: snap the window size to the video frame aspect ratio */
    if (prev && rect && (rect.width !== prev.width || rect.height !== prev.height))
      this._snapToAspect(window, prev);
    else
      this._saveGeometry(window);
  }

  _onFocusWindowChanged(display, window, timestamp)
  {
    if (!window)
      return;

    if (window._isPipAble) {
      /* Clicking controls inside the PiP window leaves keyboard focus on it,
       * so media shortcuts (arrow keys, space, etc.) never reach the page.
       * Give the focus back to the browser window of the same process. */
      const target = this._findBrowserWindow(window);
      if (!target)
        return;

      /* Do not yank the user to another workspace */
      try {
        const workspace = global.workspace_manager.get_active_workspace();
        if (target.located_on_workspace && !target.located_on_workspace(workspace))
          return;
      } catch (e) {
        /* ignore */
      }

      const time = global.display.get_current_time_roundtrip();
      GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
        try {
          if (window._isPipAble && global.display.get_focus_window() === window)
            target.activate(time);
        } catch (e) {
          /* one of the windows is gone */
        }
        return GLib.SOURCE_REMOVE;
      });
      return;
    }

    let pid = 0;
    try {
      pid = window.get_pid ? window.get_pid() : 0;
    } catch (e) {}
    if (pid > 0 && this._lastBrowserWindowByPid)
      this._lastBrowserWindowByPid.set(pid, window);
  }

  _findBrowserWindow(pipWindow)
  {
    let pid = 0;
    try {
      pid = pipWindow.get_pid ? pipWindow.get_pid() : 0;
    } catch (e) {}

    let candidate = null;
    if (pid > 0 && this._lastBrowserWindowByPid)
      candidate = this._lastBrowserWindowByPid.get(pid) || null;

    if (candidate) {
      try {
        if (candidate.get_compositor_private && !candidate.get_compositor_private())
          candidate = null;
      } catch (e) {
        candidate = null;
      }
    }
    if (candidate)
      return candidate;

    /* Fallback: any regular window of the same process */
    try {
      const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
      for (const other of windows) {
        if (other === pipWindow || other._isPipAble)
          continue;
        try {
          if (other.get_pid && other.get_pid() === pid
              && other.get_wm_class && other.get_wm_class())
            return other;
        } catch (e) {}
      }
    } catch (e) {}
    return null;
  }

  _loadGeometry()
  {
    try {
      const [ok, bytes] = GLib.file_get_contents(this._geometryFile);
      if (!ok)
        return null;
      const geom = JSON.parse(new TextDecoder('utf-8').decode(bytes));
      if (geom && Number.isFinite(geom.x) && Number.isFinite(geom.y)
          && Number.isFinite(geom.width) && Number.isFinite(geom.height))
        return geom;
    } catch (e) {
      /* ignore corrupted/missing file */
    }
    return null;
  }

  _saveGeometry(window)
  {
    try {
      /* Do not remember maximized/fullscreen/tiled geometry: restoring it would
       * make the next PiP cover the whole screen and be hard to resize */
      if (this._isWindowMaximized(window) || this._isWindowFullscreen(window))
        return;

      const rect = window.get_frame_rect();
      if (!rect || rect.width < 50 || rect.height < 50)
        return;

      this._storeGeometry(rect, window._pipAspect);
    } catch (e) {
      /* ignore */
    }
  }

  _storeGeometry(rect, aspect)
  {
    if (!rect || rect.width < 50 || rect.height < 50)
      return;

    const width = Math.round(rect.width);
    let height = Math.round(rect.height);

    /* Keep stored geometry matching the video frame aspect ratio (no bars) */
    if (aspect && Number.isFinite(aspect) && aspect > 0) {
      height = Math.round(width / aspect);
      if (height < 1)
        return;
    }

    this._pipGeometry = {x: Math.round(rect.x), y: Math.round(rect.y), width, height};
    GLib.file_set_contents(this._geometryFile, JSON.stringify(this._pipGeometry));
  }

  /* Chromium sizes the PiP window by the video frame aspect ratio
   * (480x270 for 16:9, 480x360 for 4:3, ...). Remember it per window so that
   * resized/restored PiP windows match the video without letterbox bars. */
  _captureAspect(window)
  {
    if (window._pipAspect)
      return;
    try {
      const rect = window.get_frame_rect();
      if (!rect || rect.width < 100 || rect.height < 100)
        return;
      const aspect = rect.width / rect.height;
      if (Number.isFinite(aspect) && aspect >= 0.2 && aspect <= 5)
        window._pipAspect = aspect;
    } catch (e) {
      /* ignore */
    }
  }

  /* Snap window size to the video aspect ratio after an interactive resize */
  _snapToAspect(window, prev)
  {
    const aspect = window._pipAspect;
    if (!aspect)
      return;

    let rect;
    try {
      rect = window.get_frame_rect();
    } catch (e) {
      return;
    }
    if (!rect || rect.width < 1 || rect.height < 1)
      return;

    let width, height;
    const dW = Math.abs(rect.width - prev.width);
    const dH = Math.abs(rect.height - prev.height);
    if (dH > dW) {
      height = Math.round(rect.height);
      width = Math.round(height * aspect);
    } else {
      width = Math.round(rect.width);
      height = Math.round(width / aspect);
    }
    if (width < 1 || height < 1)
      return;

    const target = this._clampGeometry({x: rect.x, y: rect.y, width, height}, null);
    if (!target)
      return;

    try {
      if (target.x !== rect.x || target.y !== rect.y
          || target.width !== rect.width || target.height !== rect.height) {
        window.move_resize_frame(false, target.x, target.y, target.width, target.height);
      }
    } catch (e) {
      /* window is gone */
    }

    this._storeGeometry(target, aspect);
  }

  _isWindowMaximized(window)
  {
    if (typeof window.is_maximized === 'function')
      return window.is_maximized();
    if (typeof window.get_maximized === 'function')
      return window.get_maximized() !== 0;
    return false;
  }

  _isWindowFullscreen(window)
  {
    if (typeof window.is_fullscreen === 'function')
      return window.is_fullscreen();
    if (typeof window.fullscreen === 'boolean')
      return window.fullscreen;
    return false;
  }

  /* Keep restored geometry on a monitor that still exists and inside its work area */
  _clampGeometry(geom, aspect)
  {
    let {x, y, width, height} = geom;
    const display = global.display;
    const nMonitors = display.get_n_monitors ? display.get_n_monitors() : 0;

    /* Find the monitor that contained the saved window center */
    let monitor = -1;
    const cx = x + width / 2;
    const cy = y + height / 2;
    for (let i = 0; i < nMonitors; i++) {
      const m = display.get_monitor_geometry(i);
      if (cx >= m.x && cx < m.x + m.width && cy >= m.y && cy < m.y + m.height) {
        monitor = i;
        break;
      }
    }
    if (monitor < 0)
      monitor = (display.get_primary_monitor && display.get_primary_monitor()) || 0;
    if (monitor < 0)
      monitor = 0;

    let area = null;
    try {
      const ws = global.workspace_manager.get_active_workspace();
      if (ws.get_work_area_for_monitor)
        area = ws.get_work_area_for_monitor(monitor);
      else if (ws.get_workarea)
        area = ws.get_workarea();
    } catch (e) {
      /* fallback to monitor geometry below */
    }
    if (!area || !Number.isFinite(area.width) || !Number.isFinite(area.height)) {
      area = null;
      if (nMonitors > 0)
        area = display.get_monitor_geometry(monitor);
    }

    if (area && Number.isFinite(area.width) && Number.isFinite(area.height)) {
      /* Saved geometry filling the whole work area means the PiP window was
       * maximized/tiled when saved. Restoring it would cover everything and
       * be almost impossible to resize, so ignore such geometry. */
      if (width >= area.width && height >= area.height)
        return null;

      width = Math.min(width, area.width);
      height = Math.min(height, area.height);

      /* Fit into the video frame aspect ratio to avoid letterbox bars */
      if (aspect && Number.isFinite(aspect) && aspect > 0) {
        height = Math.round(width / aspect);
        if (height > area.height) {
          height = area.height;
          width = Math.round(height * aspect);
        }
        if (width > area.width) {
          width = area.width;
          height = Math.round(width / aspect);
        }
      }

      x = Math.min(Math.max(x, area.x), area.x + area.width - width);
      y = Math.min(Math.max(y, area.y), area.y + area.height - height);
    }

    return {x, y, width, height};
  }

  _restoreGeometry(window)
  {
    if (!this._pipGeometry)
      return;

    const targetRect = () => {
      this._captureAspect(window);
      return this._clampGeometry(this._pipGeometry, window._pipAspect);
    };

    if (!targetRect())
      return;

    const apply = () => {
      if (!window._isPipAble)
        return;
      const rect = targetRect();
      if (!rect)
        return;
      try {
        window.move_resize_frame(false, rect.x, rect.y, rect.width, rect.height);
      } catch (e) {
        /* window is gone */
      }
    };

    const actor = window.get_compositor_private ? window.get_compositor_private() : null;
    if (actor) {
      const id = actor.connect('first-frame', () => {
        try {
          actor.disconnect(id);
        } catch (e) {}
        apply();
      });
    }

    /* Fallback in case first-frame was already emitted or never comes */
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
      apply();
      return GLib.SOURCE_REMOVE;
    });

    /* Clients may still adjust their size after mapping (e.g. Chromium) */
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 450, () => {
      if (!window._isPipAble)
        return GLib.SOURCE_REMOVE;
      try {
        const rect = targetRect();
        if (!rect)
          return GLib.SOURCE_REMOVE;
        const cur = window.get_frame_rect();
        if (cur.x !== rect.x || cur.y !== rect.y
            || cur.width !== rect.width || cur.height !== rect.height)
          apply();
      } catch (e) {}
      return GLib.SOURCE_REMOVE;
    });
  }

  /* Chromium-based browsers (Yandex, Chrome, Chromium, Brave, Edge, ...) create
   * the Picture-in-Picture window as a regular toplevel with an empty
   * app_id / WM_CLASS (mutter sets wm_class to "") and a title equal to the page
   * title, so it cannot be recognized by title. Detect it as a class-less
   * window whose process also owns a regular browser window (non-empty
   * wm_class). Works both on Wayland and X11/XWayland. */
  _isChromiumPip(window)
  {
    if (window.get_wm_class())
      return false;

    const pid = window.get_pid();
    if (!pid || pid <= 0)
      return false;

    if (window.get_transient_for())
      return false;

    const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
    return windows.some(other =>
      other !== window
      && other.get_pid() === pid
      && other.get_wm_class()
      && !other.get_transient_for());
  }
}
