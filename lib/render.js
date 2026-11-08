// render.js — pure Cairo drawing for win11-monitor. No St / Clutter / UI imports,
// so it can be rendered offscreen and inspected from plain `gjs`.
//
// All geometry is written in *design* pixels assuming a 40px panel at scale 1.
// Callers pass `scale` (= panel_height / 40) so the same code is correct at 1x and 2x.
const Cairo = imports.cairo;

// ---------------------------------------------------------------- primitives

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

function roundRect(cr, x, y, w, h, r) {
    if (w <= 0 || h <= 0) return;
    r = clamp(r, 0, Math.min(w, h) / 2);
    cr.newSubPath();
    cr.arc(x + r, y + r, r, Math.PI, 1.5 * Math.PI);
    cr.arc(x + w - r, y + r, r, 1.5 * Math.PI, 2 * Math.PI);
    cr.arc(x + w - r, y + h - r, r, 0, 0.5 * Math.PI);
    cr.arc(x + r, y + h - r, r, 0.5 * Math.PI, Math.PI);
    cr.closePath();
}

function setFont(cr, family, size, bold) {
    try {
        cr.selectFontFace(family || 'Sans',
                          Cairo.FontSlant.NORMAL,
                          bold ? Cairo.FontWeight.BOLD : Cairo.FontWeight.NORMAL);
        cr.setFontSize(size);
        return true;
    } catch (e) { return false; }
}

function textWidth(cr, str) {
    try { return cr.textExtents(str).width; } catch (e) { return str.length * 3.6; }
}

function showTextRight(cr, str, rightX, y) {
    cr.moveTo(rightX - textWidth(cr, str), y);
    cr.showText(str);
}

function clearSurface(cr, w, h) {
    cr.save();
    try {
        cr.setOperator(Cairo.Operator.CLEAR);
        cr.rectangle(0, 0, w, h);          // never paint() — that clears every other tile
        cr.fill();
        cr.setOperator(Cairo.Operator.OVER);
    } catch (e) {
        cr.setOperator(Cairo.Operator.OVER);
        cr.setSourceRGBA(0, 0, 0, 0);
        cr.rectangle(0, 0, w, h);
        cr.fill();
    }
    cr.restore();
}

// ------------------------------------------------------------------ tile

/**
 * o = {
 *   samples: [0..1,...],        // oldest -> newest
 *   color: [r,g,b],
 *   label: 'CPU', value: '12%',
 *   hover: bool, showLabel: bool, font: 'Sans', scale: 1
 * }
 */
function drawTile(cr, w, h, o) {
    const k = o.scale || 1;
    cr.save();
    clearSurface(cr, w, h);
    const col = o.color || [0.44, 0.83, 0.85];

    if (o.hover) {
        cr.setSourceRGBA(1, 1, 1, 0.10);
        roundRect(cr, 0.5 * k, 0.5 * k, w - 1 * k, h - 1 * k, 5 * k);
        cr.fill();
    }

    const padX = 5 * k;
    const ls = Math.max(6, o.labelSize || 8) * k;      // label (title) font, design px
    const vs = Math.max(6, o.valueSize || 8) * k;      // value (%) font, design px
    const labelH = o.showLabel ? Math.max(10 * k, Math.max(ls, vs) + 3 * k) : 0;
    const top = labelH + 2 * k;
    const bottom = h - 2 * k;
    const gh = bottom - top;
    const gw = w - padX * 2;

    if (o.showLabel) {
        setFont(cr, o.font, ls);
        const lw = textWidth(cr, o.label || '');
        let vw = 0;
        if (o.value) { setFont(cr, o.font, vs); vw = textWidth(cr, o.value); }
        const showLabelText = (lw + vw + 8 * k) <= gw;   // never let the two collide
        if (showLabelText) {
            setFont(cr, o.font, ls);
            cr.setSourceRGBA(1, 1, 1, 0.42);
            cr.moveTo(padX, labelH - 1 * k);
            cr.showText(o.label || '');
        }
        if (o.value) {
            setFont(cr, o.font, vs);
            cr.setSourceRGBA(1, 1, 1, 0.85);
            showTextRight(cr, o.value, w - padX, labelH - 1 * k);
        }
    }

    // hairline baseline the graph sits on
    cr.setSourceRGBA(1, 1, 1, 0.07);
    cr.rectangle(padX, bottom - 0.5 * k, gw, 1 * k);
    cr.fill();

    const vals = o.samples || [];
    if (vals.length < 2 || gh < 3 * k) { cr.restore(); return; }

    const stepX = gw / (vals.length - 1);
    const yOf = v => top + gh - clamp(v, 0, 1) * (gh - 1.5 * k);

    // soft gradient fill under the line
    cr.save();
    roundRect(cr, padX, top, gw, gh, 3 * k);
    cr.clip();
    cr.newSubPath();
    cr.moveTo(padX, bottom);
    for (let i = 0; i < vals.length; i++) cr.lineTo(padX + i * stepX, yOf(vals[i]));
    cr.lineTo(padX + gw, bottom);
    cr.closePath();
    try {
        const g = new Cairo.LinearGradient(0, top, 0, bottom);
        g.addColorStopRGBA(0, col[0], col[1], col[2], 0.38);
        g.addColorStopRGBA(0.65, col[0], col[1], col[2], 0.12);
        g.addColorStopRGBA(1, col[0], col[1], col[2], 0.02);
        cr.setSource(g);
    } catch (e) {
        cr.setSourceRGBA(col[0], col[1], col[2], 0.18);
    }
    cr.fill();
    cr.restore();

    // the line itself
    cr.setLineWidth(1.4 * k);
    try { cr.setLineJoin(Cairo.LineJoin.ROUND); cr.setLineCap(Cairo.LineCap.ROUND); } catch (e) {}
    cr.setSourceRGBA(col[0], col[1], col[2], 0.95);
    for (let i = 0; i < vals.length; i++) {
        const x = padX + i * stepX, y = yOf(vals[i]);
        if (i === 0) cr.moveTo(x, y); else cr.lineTo(x, y);
    }
    cr.stroke();

    // head dot
    const n = vals.length;
    const hx = padX + (n - 1) * stepX, hy = yOf(vals[n - 1]);
    cr.setSourceRGBA(col[0], col[1], col[2], 0.95);
    cr.arc(hx, hy, 1.9 * k, 0, 2 * Math.PI);
    cr.fill();
    cr.setSourceRGBA(1, 1, 1, 0.9);
    cr.arc(hx, hy, 0.8 * k, 0, 2 * Math.PI);
    cr.fill();

    cr.restore();
}

// ------------------------------------------------------------------ popup

const D = {                                     // design metrics (scale 1)
    pad: 13,
    barH: 4,
    gapSection: 9,
    labelSize: 8,
    valueSize: 9,
    rowSize: 9,
    rowH: 15,
    coreH: 20,
    corePerRow: 8
};

function popupHeight(s, opts) {
    opts = opts || {};
    const k = opts.scale || 1;
    let h = D.pad;
    h += 13;                                    // title
    h += 6;
    h += 13 + 5 + D.barH;                       // CPU header + bar
    const nCores = (s.cores || []).length;
    const coreRows = nCores ? Math.ceil(nCores / D.corePerRow) : 0;
    h += coreRows ? 6 + coreRows * D.coreH : 0;
    h += D.gapSection;
    h += 13 + 5 + D.barH;                       // MEM header + bar
    h += 4 + D.labelSize;                       // swap line
    h += D.gapSection;
    const nGpu = (s.gpus || []).length;
    if (opts.showGpu !== false && nGpu) h += nGpu * (13 + 5 + D.barH + 5 + D.barH + 7);
    // reserve rows for the configured process count so the card does not resize when the
    // async `ps` reply lands moments after it opens
    const nProcs = opts.showProcs === false ? 0
                 : Math.max((s.procs || []).length, opts.reservedProcs || 0);
    if (nProcs) h += 6 + D.labelSize + 6 + nProcs * D.rowH;
    h += 8 + D.labelSize;                       // footer
    h += D.pad;
    return Math.round(h * k);
}

function sectionLabel(cr, str, x, y, w, rightStr, k) {
    setFont(cr, 'Sans', D.labelSize * k);
    cr.setSourceRGBA(1, 1, 1, 0.42);
    cr.moveTo(x, y);
    cr.showText(String(str).toUpperCase());
    if (rightStr) {
        setFont(cr, 'Sans', D.valueSize * k);
        cr.setSourceRGBA(1, 1, 1, 0.85);
        showTextRight(cr, rightStr, x + w, y);
    }
}

function bar(cr, x, y, w, h, frac, col, alpha) {
    cr.setSourceRGBA(1, 1, 1, 0.10);
    roundRect(cr, x, y, w, h, h / 2);
    cr.fill();
    const fw = clamp(frac, 0, 1) * w;
    if (fw > 0.5) {
        cr.setSourceRGBA(col[0], col[1], col[2], alpha === undefined ? 0.92 : alpha);
        roundRect(cr, x, y, Math.max(fw, h), h, h / 2);
        cr.fill();
    }
}

/**
 * s = {
 *   cpuPct, cpuMhz, cpuTemp, cores: [pct...], load:[1,5,15], uptime, hostname,
 *   mem: {usedGB,totalGB,pct,swapPct,swapUsedGB,swapTotalGB},
 *   gpus: [{idx,name,util,vramUsed,vramTotal,temp,power}],
 *   procs: [{name,pcpu,rssMb}]
 * }
 * opts = {cpuColor, memColor, gpuColors:{0:[..]}, showGpu, showProcs, interval, scale}
 */
function drawPopup(cr, w, h, s, opts) {
    opts = opts || {};
    const k = opts.scale || 1;
    cr.save();
    clearSurface(cr, w, h);

    cr.setSourceRGBA(0.10, 0.11, 0.12, 0.97);
    roundRect(cr, 0.5 * k, 0.5 * k, w - k, h - k, 9 * k);
    cr.fill();
    cr.setSourceRGBA(1, 1, 1, 0.09);
    cr.setLineWidth(1 * k);
    roundRect(cr, 0.5 * k, 0.5 * k, w - k, h - k, 9 * k);
    cr.stroke();

    const x = D.pad * k, cw = w - D.pad * 2 * k;
    let y = (D.pad + 9) * k;

    // ---- title
    setFont(cr, 'Sans', 9 * k);
    cr.setSourceRGBA(1, 1, 1, 0.55);
    cr.moveTo(x, y);
    cr.showText('SYSTEM');
    setFont(cr, 'Sans', 8 * k);
    cr.setSourceRGBA(1, 1, 1, 0.30);
    showTextRight(cr, s.hostname || '', x + cw, y);
    y += 6 * k;

    const cpuCol = opts.cpuColor || [0.44, 0.83, 0.85];
    const memCol = opts.memColor || [0.65, 0.55, 0.98];

    // ---- CPU
    y += 13 * k;
    let right = fmtPct(s.cpuPct);
    if (s.cpuMhz) right += '  ·  ' + (s.cpuMhz / 1000).toFixed(2) + ' GHz';
    if (s.cpuTemp) right += '  ·  ' + Math.round(s.cpuTemp) + ' °C';
    sectionLabel(cr, 'CPU', x, y, cw, right, k);
    y += 5 * k;
    bar(cr, x, y, cw, D.barH * k, (s.cpuPct || 0) / 100, cpuCol);
    y += D.barH * k;

    const cores = s.cores || [];
    if (cores.length) {
        y += 6 * k;
        const perRow = D.corePerRow;
        const gap = 5 * k;
        const cellW = (cw - gap * (perRow - 1)) / perRow;
        const rows = Math.ceil(cores.length / perRow);
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < perRow; c++) {
                const i = r * perRow + c;
                if (i >= cores.length) break;
                const cx = x + c * (cellW + gap);
                const cy = y + r * D.coreH * k;
                setFont(cr, 'Sans', 7 * k);
                cr.setSourceRGBA(1, 1, 1, 0.32);
                cr.moveTo(cx, cy + 7 * k);
                cr.showText(String(i));
                cr.setSourceRGBA(1, 1, 1, 0.55);
                showTextRight(cr, String(Math.round(cores[i])), cx + cellW, cy + 7 * k);
                bar(cr, cx, cy + 10 * k, cellW, 3 * k, clamp(cores[i] / 100, 0, 1), cpuCol, 0.85);
            }
        }
        y += rows * D.coreH * k;
    }

    // ---- MEM
    y += (D.gapSection + 13) * k;
    sectionLabel(cr, 'Memory', x, y, cw,
                 fmtGB(s.mem ? s.mem.usedGB : 0) + ' / ' + fmtGB(s.mem ? s.mem.totalGB : 0) +
                 '  ·  ' + fmtPct(s.mem ? s.mem.pct : 0), k);
    y += 5 * k;
    bar(cr, x, y, cw, D.barH * k, (s.mem ? s.mem.pct : 0) / 100, memCol);
    y += (D.barH + 4 + D.labelSize - 2) * k;
    if (s.mem && s.mem.swapTotalGB > 0.05) {
        setFont(cr, 'Sans', D.labelSize * k);
        cr.setSourceRGBA(1, 1, 1, 0.32);
        cr.moveTo(x, y);
        cr.showText('swap ' + fmtGB(s.mem.swapUsedGB) + ' / ' + fmtGB(s.mem.swapTotalGB));
    }

    // ---- GPUs
    if (opts.showGpu !== false) {
        (s.gpus || []).forEach(g => {
            y += (D.gapSection + 13) * k;
            const col = (opts.gpuColors && opts.gpuColors[g.idx]) || [0.96, 0.65, 0.14];
            let rgt = fmtPct(g.util) + '  ·  ' + fmtGB(g.vramUsed) + ' / ' + fmtGB(g.vramTotal);
            if (g.temp) rgt += '  ·  ' + Math.round(g.temp) + ' °C';
            if (g.power) rgt += '  ·  ' + Math.round(g.power) + ' W';
            setFont(cr, 'Sans', D.labelSize * k);
            cr.setSourceRGBA(1, 1, 1, 0.42);
            cr.moveTo(x, y);
            cr.showText('GPU ' + g.idx);
            setFont(cr, 'Sans', D.valueSize * k);
            cr.setSourceRGBA(1, 1, 1, 0.85);
            showTextRight(cr, rgt, x + cw, y);
            y += 5 * k;
            bar(cr, x, y, cw, D.barH * k, (g.util || 0) / 100, col);
            y += (D.barH + 5) * k;
            bar(cr, x, y, cw, D.barH * k, g.vramTotal ? g.vramUsed / g.vramTotal : 0, col, 0.55);
            y += (D.barH + 7) * k;
        });
    }

    // ---- processes
    const procs = opts.showProcs === false ? [] : (s.procs || []);
    if (procs.length) {
        y += (6 + D.labelSize) * k;
        setFont(cr, 'Sans', D.labelSize * k);
        cr.setSourceRGBA(1, 1, 1, 0.42);
        cr.moveTo(x, y);
        cr.showText('TOP PROCESSES');
        cr.setSourceRGBA(1, 1, 1, 0.28);
        showTextRight(cr, 'CPU', x + cw, y);
        cr.moveTo(x + cw - 62 * k, y);
        cr.showText('MEM');
        y += 6 * k;
        for (let i = 0; i < procs.length; i++) {
            const p = procs[i];
            y += D.rowH * k;
            setFont(cr, 'Sans', D.rowSize * k);
            cr.setSourceRGBA(1, 1, 1, 0.78);
            let name = String(p.name || '');
            while (textWidth(cr, name) > cw - 90 * k && name.length > 3) name = name.slice(0, -2);
            cr.moveTo(x, y);
            cr.showText(name);
            cr.setSourceRGBA(1, 1, 1, 0.42);
            showTextRight(cr, (p.pcpu || 0).toFixed(0) + '%', x + cw, y);
            showTextRight(cr, (p.rssMb >= 1024 ? (p.rssMb / 1024).toFixed(1) + ' G'
                                                  : Math.round(p.rssMb) + ' M'), x + cw - 40 * k, y);
        }
    }

    // ---- footer
    y += (8 + D.labelSize) * k;
    setFont(cr, 'Sans', D.labelSize * k);
    cr.setSourceRGBA(1, 1, 1, 0.30);
    const la = s.load || [0, 0, 0];
    cr.moveTo(x, y);
    cr.showText('load ' + la.map(v => v.toFixed(2)).join('  ') +
                '   up ' + fmtUptime(s.uptime || 0));
    if (opts.interval) {
        cr.setSourceRGBA(1, 1, 1, 0.20);
        showTextRight(cr, (opts.interval / 1000).toFixed(1) + 's', x + cw, y);
    }

    cr.restore();
}

// ------------------------------------------------------------- formatting

function fmtPct(v) { return (v === undefined || v === null) ? '–' : Math.round(v) + '%'; }
function fmtGB(v) {
    if (v === undefined || v === null || isNaN(v)) return '–';
    return v.toFixed(1) + ' G';
}
function fmtUptime(sec) {
    sec = Math.floor(sec);
    const d = Math.floor(sec / 86400);
    const h = Math.floor((sec % 86400) / 3600);
    const m = Math.floor((sec % 3600) / 60);
    if (d) return d + 'd ' + h + 'h';
    if (h) return h + 'h ' + m + 'm';
    return m + 'm';
}
