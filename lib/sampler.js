// sampler.js — data acquisition for win11-monitor.
// Only GLib/Gio are used (no St), so it also runs under plain `gjs` for tests.
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;

function readText(path) {
    try {
        const [ok, data] = GLib.file_get_contents(path);
        if (!ok) return null;
        if (typeof data === 'string') return data;
        try { return new TextDecoder('utf-8').decode(data); } catch (e) {}
        try { return imports.byteArray.toString(data); } catch (e) {}
        return null;
    } catch (e) { return null; }
}

function firstLine(path) {
    const t = readText(path);
    if (!t) return null;
    const i = t.indexOf('\n');
    return i < 0 ? t : t.slice(0, i);
}

// ------------------------------------------------------------------- GPU
// One resident `nvidia-smi dmon` process provides power, gpu temp, sm util and
// framebuffer usage for every card, refreshed by the driver itself (~0% CPU).
// Column layout is read from dmon's own header, never hard-coded.

var GpuWatcher = class GpuWatcher {
    constructor() {
        this.gpus = [];          // [{idx,name,util,vramUsed,vramTotal,temp,power}]
        this._proc = null;
        this._stream = null;
        this._cols = null;
        this._alive = false;
        this._intro = {};         // idx -> {name, total}
        this._restartId = 0;
    }

    start() {
        if (this._alive || !GLib.find_program_in_path('nvidia-smi')) return;
        this._alive = true;
        this._sweepOrphans();
        this._queryIntro();
        this._spawnStream();
    }

    // A shell crash or `cinnamon --replace` can leave our dmon stream parented to init
    // (its 'destroy' handler never ran). Reap those before starting a fresh one, so
    // streams do not accumulate across sessions.
    _sweepOrphans() {
        let dir;
        try { dir = Gio.File.new_for_path('/proc'); } catch (e) { return; }
        let e;
        try { e = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null); }
        catch (err) { return; }
        let info;
        while ((info = e.next_file(null)) !== null) {
            const name = info.get_name();
            if (!/^[0-9]+$/.test(name)) continue;
            const cmd = readText('/proc/' + name + '/cmdline');
            if (!cmd || cmd.indexOf('nvidia-smi') < 0 || cmd.indexOf('dmon') < 0) continue;
            const stat = readText('/proc/' + name + '/stat');
            if (!stat) continue;
            const cut = stat.lastIndexOf(')');
            if (cut < 0) continue;
            const ppid = parseInt(stat.slice(cut + 1).trim().split(/\s+/)[1], 10);
            if (ppid === 1) {                       // orphaned: nobody will stop it
                try { GLib.spawn_command_line_async('kill -TERM ' + name); } catch (err) {}
            }
        }
    }

    stop() {
        this._alive = false;
        if (this._restartId) { GLib.source_remove(this._restartId); this._restartId = 0; }
        this._closeStream();
    }

    _closeStream() {
        if (this._stream) { try { this._stream.close(null); } catch (e) {} this._stream = null; }
        if (this._proc) {
            try { this._proc.force_exit(); } catch (e) {}
            this._proc = null;
        }
    }

    // static per-card facts (name, VRAM total) + fan, refreshed rarely
    _queryIntro() {
        const self = this;
        const argv = ['nvidia-smi',
                      '--query-gpu=index,name,memory.total,fan.speed',
                      '--format=csv,noheader,nounits'];
        let proc;
        try {
            proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE |
                                            Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) { return; }
        proc.communicate_utf8_async(null, null, (p, res) => {
            let out = null;
            try { out = p.communicate_utf8_finish(res)[1]; } catch (e) { return; }
            if (!out) return;
            out.trim().split('\n').forEach(line => {
                const f = line.split(',').map(s => s.trim());
                if (f.length < 4) return;
                const idx = parseInt(f[0], 10);
                if (isNaN(idx)) return;
                this._intro[idx] = {
                    name: f[1],
                    vramTotal: parseFloat(f[2]) || 0,      // MiB
                    fan: parseFloat(f[3])
                };
                const g = this._find(idx);
                if (g) {
                    g.name = f[1];
                    if (!g.vramTotal) g.vramTotal = this._intro[idx].vramTotal;
                }
            });
        });
    }

    _find(idx) {
        for (let i = 0; i < this.gpus.length; i++)
            if (this.gpus[i].idx === idx) return this.gpus[i];
        return null;
    }

    _spawnStream() {
        const self = this;
        const argv = ['nvidia-smi', 'dmon', '-s', 'pucvmet', '-d', '1'];
        try {
            this._proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE |
                                                  Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) { this._alive = false; return; }
        this._stream = new Gio.DataInputStream({ base_stream: this._proc.get_stdout_pipe() });
        this._cols = null;
        this._readNext();
    }

    _readNext() {
        if (!this._alive || !this._stream) return;
        this._stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (src, res) => {
            let line = null;
            try {
                const r = src.read_line_finish_utf8(res);
                line = r ? r[0] : null;
            } catch (e) { line = null; }
            if (line === null) {                    // driver reset / process gone
                this._closeStream();
                if (this._alive) {
                    this._restartId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 5, () => {
                        this._restartId = 0;
                        if (this._alive) this._spawnStream();
                        return false;
                    });
                }
                return;
            }
            this._parse(line);
            this._readNext();
        });
    }

    _parse(line) {
        const t = line.trim();
        if (!t) return;
        if (t[0] === '#') {
            const names = t.replace(/^#\s*/, '').split(/\s+/);
            if (names.indexOf('pwr') >= 0 && names.indexOf('sm') >= 0)
                this._cols = names;
            return;
        }
        if (!this._cols) return;
        const f = t.split(/\s+/);
        const gi = this._cols.indexOf('gpu');
        const idx = parseInt(f[gi >= 0 ? gi : 0], 10);
        if (isNaN(idx)) return;
        const num = key => {
            const i = this._cols.indexOf(key);
            if (i < 0) return null;
            const v = parseFloat(f[i]);
            return isNaN(v) ? null : v;
        };
        const g = this._find(idx);
        const info = this._intro[idx] || {};
        const rec = g || { idx: idx, name: info.name || ('GPU ' + idx),
                           vramTotal: info.vramTotal || 0 };
        const sm = num('sm'), fb = num('fb'), pwr = num('pwr'), gt = num('gtemp');
        if (sm !== null) rec.util = sm;
        if (fb !== null) rec.vramUsed = fb;                       // MiB
        if (pwr !== null) rec.power = pwr;
        if (gt !== null) rec.temp = gt;
        if (info.vramTotal) rec.vramTotal = info.vramTotal;
        if (!g) this.gpus.push(rec);
        this.gpus.sort((a, b) => a.idx - b.idx);
    }
};

// ---------------------------------------------------------------- Sampler

var Sampler = class Sampler {
    constructor() {
        this._prevTotal = 0;
        this._prevBusy = 0;
        this._prevCores = [];       // [{total,busy}]
        this._hwmonTemp = null;     // resolved once
    }

    // /proc/stat aggregate + per core
    readCpu() {
        const txt = firstLine('/proc/stat');
        if (!txt) return null;
        const out = { pct: null, cores: [] };

        const parseRow = (parts) => {
            // parts: cpuN user nice system idle iowait irq softirq steal ...
            const v = parts.slice(1, 9).map(x => parseInt(x, 10) || 0);
            const idle = v[3] + v[4];
            const busy = v[0] + v[1] + v[2] + v[5] + v[6] + v[7];
            return { total: idle + busy, busy: busy };
        };

        const all = readText('/proc/stat');
        if (!all) return out;
        const lines = all.split('\n');
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (!l || l.slice(0, 3) !== 'cpu') break;
            const parts = l.trim().split(/\s+/);
            if (parts[0] === 'cpu') {
                const cur = parseRow(parts);
                const dT = cur.total - this._prevTotal;
                const dB = cur.busy - this._prevBusy;
                out.pct = (dT > 0) ? Math.max(0, Math.min(100, 100 * dB / dT)) : 0;
                this._prevTotal = cur.total;
                this._prevBusy = cur.busy;
            } else {
                const n = parseInt(parts[0].slice(3), 10);
                const cur = parseRow(parts);
                const prev = this._prevCores[n] || { total: cur.total, busy: cur.busy };
                const dT = cur.total - prev.total;
                const dB = cur.busy - prev.busy;
                out.cores[n] = (dT > 0) ? Math.max(0, Math.min(100, 100 * dB / dT)) : 0;
                this._prevCores[n] = cur;
            }
        }
        return out;
    }

    readMhz() {
        const txt = readText('/proc/cpuinfo');
        if (!txt) return 0;
        let sum = 0, n = 0;
        const re = /^cpu MHz\s*:\s*([\d.]+)/gm;
        let m;
        while ((m = re.exec(txt)) !== null) { sum += parseFloat(m[1]); n++; }
        return n ? sum / n : 0;
    }

    // CPU package temperature from hwmon, resolved once by name
    readCpuTemp() {
        if (this._hwmonTemp === false) return null;
        if (this._hwmonTemp) {
            const v = parseFloat(firstLine(this._hwmonTemp) || 'NaN');
            return isNaN(v) ? null : v / 1000;
        }
        for (let i = 0; i < 16; i++) {
            const base = '/sys/class/hwmon/hwmon' + i;
            const name = (firstLine(base + '/name') || '').trim();
            if (name === 'k10temp' || name === 'coretemp' || name === 'zenpower') {
                for (let t = 1; t <= 4; t++) {
                    const p = base + '/temp' + t + '_input';
                    const v = parseFloat(firstLine(p) || 'NaN');
                    if (!isNaN(v) && v > 1000 && v < 130000) {
                        this._hwmonTemp = p;
                        return v / 1000;
                    }
                }
            }
        }
        this._hwmonTemp = false;
        return null;
    }

    readMem() {
        const txt = readText('/proc/meminfo');
        if (!txt) return null;
        const kv = {};
        txt.split('\n').forEach(l => {
            const m = /^([A-Za-z_()0-9]+):\s+(\d+)/.exec(l);
            if (m) kv[m[1]] = parseInt(m[2], 10);
        });
        const total = kv['MemTotal'] || 0, avail = kv['MemAvailable'] || 0;
        const used = Math.max(0, total - avail);
        const st = kv['SwapTotal'] || 0, sf = kv['SwapFree'] || 0;
        return {
            totalGB: total / 1048576,
            usedGB: used / 1048576,
            availableGB: avail / 1048576,
            pct: total ? 100 * used / total : 0,
            swapTotalGB: st / 1048576,
            swapUsedGB: (st - sf) / 1048576,
            swapPct: st ? 100 * (st - sf) / st : 0
        };
    }

    readLoad() {
        const l = (firstLine('/proc/loadavg') || '').trim().split(/\s+/);
        return [parseFloat(l[0]) || 0, parseFloat(l[1]) || 0, parseFloat(l[2]) || 0];
    }

    readUptime() {
        return parseFloat((firstLine('/proc/uptime') || '0').split(' ')[0]) || 0;
    }

    // top processes by CPU, async; cb([{name,pcpu,rssMb}])
    readProcs(limit, cb) {
        const argv = ['ps', '-eo', 'pcpu=,rss=,comm=', '--sort=-pcpu', '--no-headers'];
        let proc;
        try {
            proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE |
                                            Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) { cb([]); return; }
        proc.communicate_utf8_async(null, null, (p, res) => {
            let out = null;
            try { out = p.communicate_utf8_finish(res)[1]; } catch (e) { out = null; }
            if (!out) { cb([]); return; }
            const rows = [];
            out.split('\n').forEach(line => {
                const t = line.trim();
                if (!t) return;
                const m = t.split(/\s+/);
                if (m.length < 3) return;
                const pcpu = parseFloat(m[0]), rss = parseFloat(m[1]);
                const name = m.slice(2).join(' ');
                if (isNaN(pcpu) || isNaN(rss)) return;
                if (name === 'ps') return;      // ps reports itself at ~100%
                rows.push({ name: name, pcpu: pcpu, rssMb: rss / 1024 });
            });
            rows.sort((a, b) => b.pcpu - a.pcpu);
            cb(rows.slice(0, limit || 5));
        });
    }

    readHostname() { return (firstLine('/proc/sys/kernel/hostname') || '').trim(); }
};