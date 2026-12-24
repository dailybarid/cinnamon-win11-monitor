// win11-monitor@mikl — Pulsar-style CPU / MEM / GPU graphs in the Cinnamon panel.
// Drawing lives in lib/render.js, data acquisition in lib/sampler.js.
const Applet = imports.ui.applet;
const Settings = imports.ui.settings;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Util = imports.misc.util;
const Main = imports.ui.main;

const UUID = 'win11-monitor@mikl';
const AppletMeta = (imports.ui.appletManager.appletMeta || {})[UUID] || {};
imports.searchPath.unshift((AppletMeta.path || metadataPath(UUID)) + '/lib');
function metadataPath(uuid) {
    return GLib.get_home_dir() + '/.local/share/cinnamon/applets/' + uuid;
}
const Render = imports.render;
const SamplerLib = imports.sampler;

const POPUP_W = 372;            // design px (scale 1, 40px panel)
const DESIGN_PANEL_H = 40;
const HOVER_DELAY = 120;
const PROCS_REFRESH = 3000;
const WATCHDOG_MS = 150;
const POPUP_TAG = '_win11MonitorPopup';

// One popup card for the whole shell. Cinnamon destroys and recreates applets when they
// are dragged between panel positions without always emitting 'destroy', so per-instance
// cards leak and stay on screen. A single shared card, plus a sweep of leftovers, makes
// duplicates impossible.
// Set `global._win11Debug = true` from Looking Glass to collect the event ring below.
function mlog(msg) {
    if (!global._win11Debug) return;
    if (!global._win11Log) global._win11Log = [];
    global._win11Log.push(GLib.get_monotonic_time() + ' ' + msg);
    if (global._win11Log.length > 120) global._win11Log.shift();
}

function popupState() {
    if (!global._win11MonitorPopupState)
        global._win11MonitorPopupState = { area: null, owner: null, pinned: false };
    return global._win11MonitorPopupState;
}

function parseColor(str, fallback) {
    if (!str) return fallback;
    let m = /^#?([0-9a-fA-F]{6})$/.exec(String(str).trim());
    if (m) {
        const v = parseInt(m[1], 16);
        return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
    }
    m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(String(str));
    if (m) return [parseFloat(m[1]) / 255, parseFloat(m[2]) / 255, parseFloat(m[3]) / 255];
    return fallback;
}

var MonitorApplet = class MonitorApplet extends Applet.Applet {
    constructor(metadata, orientation, panel_height, instance_id) {
        super(orientation, panel_height, instance_id);

        // ---- settings ------------------------------------------------------
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instance_id);
        const bind = (key, cb) => {
            try { this.settings.bind(key, key, cb || null); } catch (e) {}
        };
        bind('interval', () => this._restartTimer());
        bind('tile_width', () => this._rebuild());
        bind('show_labels', () => this._rebuild());
        bind('label_size', () => this._rebuild());
        bind('value_size', () => this._rebuild());
        bind('show_cpu', () => this._rebuild());
        bind('show_mem', () => this._rebuild());
        bind('show_gpu', () => this._rebuild());
        bind('show_popup', () => { if (!this.show_popup) this._hidePopup(); });
        this.settings.bind('cpu_color', 'cpu_color', () => this._rebuild());
        this.settings.bind('mem_color', 'mem_color', () => this._rebuild());
        this.settings.bind('gpu0_color', 'gpu0_color', () => this._rebuild());
        this.settings.bind('gpu1_color', 'gpu1_color', () => this._rebuild());
        this.settings.bind('popup_procs', 'popup_procs', null);
        this.settings.bind('click_command', 'click_command', null);
        this.settings.bind('gpu_click_command', 'gpu_click_command', null);
        this.settings.bind('history_seconds', 'history_seconds', () => { this._hist = {}; });

        this.setAllowedLayout(Applet.AllowedLayout.HORIZONTAL);

        // ---- state ---------------------------------------------------------
        this._sampler = new SamplerLib.Sampler();
        this._gpuWatcher = new SamplerLib.GpuWatcher();
        this._gpuWatcher.start();

        this._hist = {};                 // key -> [0..1]
        this._data = { cpuPct: 0, cores: [], mem: null, gpus: [] };
        this._procs = [];
        this._procsAt = 0;
        this._tiles = [];                // [{key, area}]
        this._hoverKey = null;
        this._suppressHover = false;
        this._popup = null;
        this._popupTimer = 0;
        this._destroyed = false;
        this._hostname = this._sampler.readHostname();

        this._box = new St.BoxLayout({ vertical: false, style_class: 'win11-monitor-box' });
        this.actor.add_child(this._box);
        this.actor.set_track_hover(true);

        // drop whatever a previous (possibly silently destroyed) instance left behind
        global._win11MonitorPopupState = { area: null, owner: null, pinned: false };
        this._sweepStrayPopups(null);

        this._rebuild();
        this._tick();
        this._restartTimer();
        this._startWatchdog();
        global._win11Monitor = this;      // debug handle for Live-Eval inspection

        this.actor.connect('destroy', () => this._onDestroy());
    }

    // ------------------------------------------------------------- widgets
    // The shell may run at 2x (Xft.dpi 192): panel height is then 80 physical px,
    // so every design metric is multiplied by panel_height / 40.
    _scale() {
        const ph = this._panelHeight || (this.getPanelHeight && this.getPanelHeight()) || DESIGN_PANEL_H;
        return Math.max(1, Math.round((ph / DESIGN_PANEL_H) * 4) / 4);
    }

    _desiredTiles() {
        const keys = [];
        if (this.show_cpu !== false) keys.push('cpu');
        if (this.show_mem !== false) keys.push('mem');
        if (this.show_gpu !== false) {
            const n = Math.max(1, this._gpuWatcher.gpus.length);
            for (let i = 0; i < Math.min(n, 4); i++) keys.push('gpu' + i);
        }
        return keys;
    }

    _rebuild() {
        if (this._destroyed) return;
        const keys = this._desiredTiles();
        const cur = this._tiles.map(t => t.key).join(',');
        if (cur === keys.join(',')) {
            this._tiles.forEach(t => t.area.queue_repaint());
            return;
        }
        this._tiles.forEach(t => { try { t.area.destroy(); } catch (e) {} });
        this._box.destroy_all_children();
        this._tiles = [];

        const k = this._scale();
        const th = Math.round(32 * k);
        const tw = Math.max(Math.round(44 * k), Math.round((this.tile_width || 76) * k));
        keys.forEach(key => {
            const area = new St.DrawingArea({ width: tw, height: th });
            area.set_reactive(true);
            // the box may stretch children on the cross axis; keep our design height centred
            try { area.set_y_align(Clutter.ActorAlign.CENTER); } catch (e) {}
            try { area.y_expand = false; } catch (e) {}
            area.connect('repaint', (a) => {
                const cr = a.get_context();
                const hh = Math.min(a.height, th);
                try {
                    Render.clearSurface(cr, a.width, a.height);
                    this._paintTile(cr, key, tw, hh, k);
                } finally { cr.$dispose(); }
            });
            area.connect('button-press-event', (a, ev) => {
                const st = popupState();
                if (ev.get_button() === 1) {          // left-click opens the system monitor
                    this._launchMonitor(key);
                    return Clutter.EVENT_STOP;
                }
                if (ev.get_button() === 2) {          // middle-click pins / unpins the card
                    const openPinned = st.area && st.area.visible && st.pinned;
                    if (openPinned) {
                        st.pinned = false;
                        this._suppressHover = true;        // until the pointer leaves the applet
                        this._hidePopup('click-unpin');
                    } else {
                        this._hidePopup('click-pin');
                        this._showPopup(true);
                    }
                    return Clutter.EVENT_STOP;
                }
                return Clutter.EVENT_PROPAGATE;
            });
            this._box.add_child(area);
            this._tiles.push({ key: key, area: area });
        });
    }

    _tileSpec(key) {
        const hist = this._hist[key] || [];
        const col = (s, fb) => parseColor(s, fb);
        const fonts = { labelSize: this.label_size || 9, valueSize: this.value_size || 10 };
        if (key === 'cpu') {
            return { label: 'CPU', value: Math.round(this._data.cpuPct) + '%', samples: hist,
                     color: col(this.cpu_color, [0.44, 0.83, 0.85]),
                     labelSize: fonts.labelSize, valueSize: fonts.valueSize };
        }
        if (key === 'mem') {
            const m = this._data.mem;
            return { label: 'MEM', value: m ? Math.round(m.pct) + '%' : '–', samples: hist,
                     color: col(this.mem_color, [0.65, 0.55, 0.98]),
                     labelSize: fonts.labelSize, valueSize: fonts.valueSize };
        }
        const i = parseInt(key.slice(3), 10) || 0;
        const g = this._data.gpus[i];
        return { label: 'GPU ' + i, value: g ? Math.round(g.util || 0) + '%' : '–', samples: hist,
                 color: col(i === 0 ? this.gpu0_color : this.gpu1_color,
                            i === 0 ? [0.96, 0.65, 0.14] : [0.31, 0.64, 1.0]),
                 labelSize: fonts.labelSize, valueSize: fonts.valueSize };
    }

    // Distributions move these around: Mint 27 stopped shipping gnome-system-monitor
    // entirely. Never launch a command whose binary is missing -- fall back to one that
    // is installed, and say so instead of failing silently.
    _resolveLaunch(preferred, fallbacks) {
        const tried = [];
        const cands = [];
        if (preferred && preferred.trim()) cands.push(preferred.trim());
        cands.push(...fallbacks);
        for (let i = 0; i < cands.length; i++) {
            const cmd = cands[i];
            const bin = cmd.split(/\s+/)[0];
            tried.push(bin);
            if (GLib.find_program_in_path(bin)) return { cmd: cmd, tried: tried };
        }
        return { cmd: null, tried: tried };
    }

    _launchMonitor(key) {
        const isGpu = key.indexOf('gpu') === 0;
        const preferred = isGpu ? (this.gpu_click_command || 'nvtop')
                                : (this.click_command || 'gnome-system-monitor');
        const gui = ['gnome-system-monitor', 'missioncenter', 'plasma-systemmonitor',
                     'mate-system-monitor', 'ksysguard', 'gnome-usage'];
        const fallbacks = isGpu ? ['x-terminal-emulator -e nvtop'].concat(gui) : gui;
        // a terminal fallback beats nothing when no GUI monitor is installed
        if (GLib.find_program_in_path('x-terminal-emulator')) {
            if (GLib.find_program_in_path('btop')) fallbacks.push('x-terminal-emulator -e btop');
            else if (GLib.find_program_in_path('htop')) fallbacks.push('x-terminal-emulator -e htop');
        }
        const r = this._resolveLaunch(preferred, fallbacks);
        if (!r.cmd) {
            mlog('launch failed for ' + key + ', nothing found among: ' + r.tried.join(', '));
            try {
                Main.notify('System monitor not found',
                            'None of these are installed: ' + r.tried.join(', ') +
                            '. Install one (sudo apt install gnome-system-monitor) or set ' +
                            '"Click actions" in this applet\'s settings.');
            } catch (e) {}
            return;
        }
        if (r.tried[0] !== r.cmd.split(/\s+/)[0])
            mlog('fallback for ' + key + ': ' + r.cmd + ' (configured: ' + preferred + ')');
        else mlog('launch ' + key + ' -> ' + r.cmd);
        try { Util.spawnCommandLine(r.cmd); }
        catch (e) { mlog('launch failed: ' + e); }
    }

    _paintTile(cr, key, w, h, k) {
        const spec = this._tileSpec(key);
        spec.hover = (this._hoverKey === key);
        spec.showLabel = (this.show_labels !== false);
        spec.font = 'Sans';
        spec.scale = k || this._scale();
        Render.drawTile(cr, w, h, spec);
    }

    // ------------------------------------------------------------ sampling
    _tick() {
        if (this._destroyed) return;

        const cpu = this._sampler.readCpu();
        if (cpu && cpu.pct !== null) {
            this._data.cpuPct = cpu.pct;
            this._data.cores = cpu.cores;
            this._data.cpuMhz = this._sampler.readMhz();
            this._data.cpuTemp = this._sampler.readCpuTemp();
        }
        this._data.mem = this._sampler.readMem();
        this._data.load = this._sampler.readLoad();
        this._data.uptime = this._sampler.readUptime();
        this._data.hostname = this._hostname;
        this._data.gpus = this._gpuWatcher.gpus.map(g => ({
            idx: g.idx,
            name: g.name,
            util: g.util || 0,
            vramUsed: (g.vramUsed || 0) / 1024,
            vramTotal: (g.vramTotal || 0) / 1024,
            temp: g.temp,
            power: g.power
        }));

        const maxLen = Math.max(8, Math.round((this.history_seconds || 60) * 1000 /
                                             Math.max(200, this.interval || 1000)));
        const push = (key, v) => {
            if (v === undefined || v === null || isNaN(v)) return;
            if (!this._hist[key]) this._hist[key] = [];
            this._hist[key].push(v);
            while (this._hist[key].length > maxLen) this._hist[key].shift();
        };
        push('cpu', this._data.cpuPct / 100);
        if (this._data.mem) push('mem', this._data.mem.pct / 100);
        this._data.gpus.forEach((g, i) => push('gpu' + i, (g.util || 0) / 100));

        if (this._tiles.map(t => t.key).join(',') !== this._desiredTiles().join(','))
            this._rebuild();
        this._tiles.forEach(t => t.area.queue_repaint());

        if (this._popup && this._popup.visible && popupState().owner === this) this._paintPopup();
    }

    _restartTimer() {
        if (this._timerId) { GLib.source_remove(this._timerId); this._timerId = 0; }
        const iv = Math.max(200, this.interval || 1000);
        this._timerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, iv, () => {
            this._tick();
            return true;
        });
    }

    // ------------------------------------------------------------ watchdog
    // Leave-events are not reliable when the applet is moved/reloaded, so the card is
    // reconciled against the real pointer position several times a second.
    _startWatchdog() {
        if (this._wdId) { GLib.source_remove(this._wdId); this._wdId = 0; }
        this._wdId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WATCHDOG_MS, () => {
            this._hoverWatchdog();
            return true;
        });
    }

    _pointerOverActor() {
        let px = 0, py = 0;
        try { const p = global.get_pointer(); px = p[0]; py = p[1]; } catch (e) { return true; }
        const [ax, ay] = this.actor.get_transformed_position();
        const aw = this.actor.width, ah = this.actor.height;
        const pad = Math.round(10 * this._scale());
        return px >= ax - pad && px <= ax + aw + pad &&
               py >= ay - pad && py <= ay + ah + pad;
    }

    _tileUnderPointer() {
        let px = 0;
        try { px = global.get_pointer()[0]; } catch (e) { return null; }
        for (let i = 0; i < this._tiles.length; i++) {
            const t = this._tiles[i];
            const ax = t.area.get_transformed_position()[0];
            if (px >= ax && px <= ax + t.area.width) return t.key;
        }
        return null;
    }

    // All hover behaviour comes from the cursor position polled here. enter/leave
    // events on the tiles proved unreliable (a leave can arrive right after an enter
    // and cancel the pending show), so nothing depends on them.
    _hoverWatchdog() {
        if (this._destroyed) return;
        this._sweepStrayPopups(null);

        const st = popupState();
        const over = this._pointerOverActor();
        const key = over ? this._tileUnderPointer() : null;
        if (key !== this._hoverKey) {
            this._hoverKey = key;
            this._tiles.forEach(t => t.area.queue_repaint());
        }

        if (!over) {
            this._suppressHover = false;
            if (st.area && st.area.visible && st.owner === this && !st.pinned)
                this._hidePopup('watchdog');
            return;
        }
        if (this.show_popup === false || this._suppressHover) return;
        if (!st.area || !st.area.visible) this._scheduleShow();
    }

    // `keep` defaults to the live card: sweeping must never delete our own popup
    _sweepStrayPopups(keep) {
        const st = popupState();
        const protect = keep || st.area || null;
        let kids = [];
        try { kids = global.stage.get_children(); } catch (e) { return; }
        for (let i = kids.length - 1; i >= 0; i--) {
            const a = kids[i];
            if (a && a[POPUP_TAG] && a !== protect) {
                mlog('sweep destroy tagged actor');
                if (a === st.area) { st.area = null; st.owner = null; st.pinned = false; }
                try { a.destroy(); } catch (e) {}
            }
        }
    }

    // -------------------------------------------------------------- popup
    _scheduleShow() {
        if (this.show_popup === false || this._popupTimer) return;
        this._popupTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOVER_DELAY, () => {
            this._popupTimer = 0;
            if (!this._destroyed && this._pointerOverActor()) this._showPopup(false);
            return false;
        });
    }

    _popupWidth() { return Math.round(POPUP_W * this._scale()); }

    _ensurePopup() {
        const st = popupState();
        // a card left by a dead instance (or one we destroyed) is not usable
        if (st.area && (!st.owner || st.owner._destroyed || st.owner !== this)) {
            try { st.area.destroy(); } catch (e) {}
            st.area = null;
            st.owner = null;
        }
        if (!st.area) {
            const area = new St.DrawingArea({ width: this._popupWidth(), height: 200 });
            area[POPUP_TAG] = true;
            area.set_reactive(false);
            area.connect('repaint', () => {
                const s = popupState();
                const owner = s.owner;
                if (!owner || !s.area) return;
                const cr = s.area.get_context();
                try { owner._drawPopup(cr, s.area.width, s.area.height); }
                finally { cr.$dispose(); }
            });
            global.stage.add_child(area);
            area.hide();
            st.area = area;
        }
        st.owner = this;
        this._popup = st.area;
        this._sweepStrayPopups(st.area);
        return st.area;
    }

    _drawPopup(cr, w, h) {
        Render.drawPopup(cr, w, h, this._data, {
            scale: this._scale(),
            cpuColor: parseColor(this.cpu_color, [0.44, 0.83, 0.85]),
            memColor: parseColor(this.mem_color, [0.65, 0.55, 0.98]),
            gpuColors: {
                0: parseColor(this.gpu0_color, [0.96, 0.65, 0.14]),
                1: parseColor(this.gpu1_color, [0.31, 0.64, 1.0])
            },
            showGpu: this.show_gpu !== false,
            showProcs: (this.popup_procs || 0) > 0,
            interval: this.interval
        });
    }

    _showPopup(pin) {
        const st = popupState();
        // hovering must never clear a pin (only an explicit click does), or a pinned card
        // would silently unpin the moment the pointer touched a tile again
        if (pin) st.pinned = true;
        const p = this._ensurePopup();
        this._refreshProcs();
        const h = Render.popupHeight(this._data, {
            scale: this._scale(),
            showGpu: this.show_gpu !== false,
            showProcs: (this.popup_procs || 0) > 0,
            reservedProcs: this.popup_procs || 0
        });
        const pw = this._popupWidth();
        if (p.height !== h) { p.height = h; }
        if (p.width !== pw) { p.width = pw; }
        p.queue_repaint();
        p.show();
        mlog('show pin=' + st.pinned + ' size=' + p.width + 'x' + p.height);
        this._placePopup();
        this._popupVisibleAt = GLib.get_monotonic_time();
    }

    // keep the card glued above the panel even when its height changes
    _placePopup() {
        const p = this._popup;
        if (!p) return;
        const anchor = this._tiles.length ? this._tiles[this._tiles.length - 1].area : this.actor;
        let [ax, ay] = anchor.get_transformed_position();
        const [aw] = anchor.get_transformed_size();
        const stageW = global.stage.width || global.screen_width;
        const pw = this._popupWidth();
        let x = Math.round(ax + aw - pw);
        x = Math.max(8, Math.min(x, stageW - pw - 8));
        // anchor to the top of the panel itself, not the tile (tiles sit inset in it)
        const panelTop = Math.round(this.actor.get_transformed_position()[1]) || Math.round(ay);
        let y = Math.round(panelTop - p.height - 8);
        if (y < 8) y = 8;
        p.set_position(x, y);
    }

    _hidePopup(reason) {
        if (this._popupTimer) { GLib.source_remove(this._popupTimer); this._popupTimer = 0; }
        const st = popupState();
        if (st.owner && st.owner !== this) return;
        if (this._popup && this._popup.visible) { this._popup.hide(); mlog('hide (' + (reason || 'leave') + ')'); }
    }

    _paintPopup() {
        if (!this._popup) return;
        const h = Render.popupHeight(this._data, {
            scale: this._scale(),
            showGpu: this.show_gpu !== false,
            showProcs: (this.popup_procs || 0) > 0,
            reservedProcs: this.popup_procs || 0
        });
        let resized = false;
        if (this._popup.height !== h) { this._popup.height = h; resized = true; }
        const pw = this._popupWidth();
        if (this._popup.width !== pw) { this._popup.width = pw; resized = true; }
        if (resized) this._placePopup();
        this._popup.queue_repaint();
    }

    _refreshProcs() {
        const n = this.popup_procs || 0;
        if (n <= 0) { this._data.procs = []; return; }
        const now = GLib.get_monotonic_time();
        if (this._procsAt && (now - this._procsAt) < PROCS_REFRESH * 1000) return;
        this._procsAt = now;
        this._sampler.readProcs(n, procs => {
            if (this._destroyed) return;
            this._data.procs = procs;
            if (this._popup && this._popup.visible && popupState().owner === this)
                this._popup.queue_repaint();
        });
    }

    // -------------------------------------------------------------- teardown
    _onDestroy() {
        this._destroyed = true;
        if (this._timerId) { GLib.source_remove(this._timerId); this._timerId = 0; }
        if (this._popupTimer) { GLib.source_remove(this._popupTimer); this._popupTimer = 0; }
        if (this._wdId) { GLib.source_remove(this._wdId); this._wdId = 0; }
        try { this._gpuWatcher.stop(); } catch (e) {}

        const st = popupState();
        if (st.owner === this) {
            st.owner = null;
            st.pinned = false;
            if (st.area) { try { st.area.destroy(); } catch (e) {} st.area = null; }
        }
        this._popup = null;
        this._sweepStrayPopups(null);

        if (this.settings) { try { this.settings.finalize(); } catch (e) {} }
        if (global._win11Monitor === this) global._win11Monitor = null;
    }
};

function main(metadata, orientation, panel_height, instance_id) {
    return new MonitorApplet(metadata, orientation, panel_height, instance_id);
}
