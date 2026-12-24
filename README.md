<p align="center">
  <img src="docs/assets/header.png" alt="win11-monitor — CPU, memory and dual-GPU graphs for the Cinnamon panel" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-6FD3DA" alt="License: GPL-3.0"></a>
  <img src="https://img.shields.io/badge/Cinnamon-6.0%20%E2%80%93%206.6-A78BFA" alt="Cinnamon 6.0 - 6.6">
  <img src="https://img.shields.io/badge/dependencies-none-F5A624" alt="No dependencies">
  <img src="https://img.shields.io/badge/drawn%20with-Cairo-4FA3FF" alt="Drawn with Cairo">
</p>

A Cinnamon panel applet that puts small live graphs for **CPU, memory and every GPU** into your
panel, in the style of Windows 11 taskbar monitors such as *Pulsar* — minus the closed source and
the single-GPU limit. Hover a tile for a detail card with per-core load, memory/swap, every GPU's
utilisation, VRAM, temperature and power, plus the top processes.

One applet, ~1,300 lines of GJS. No Python helpers, no daemons, no `nvidia-smi` process spawned
every second. Everything is drawn with Cairo into `St.DrawingArea` actors, so it stays crisp at
any scale — including 2× HiDPI panels.

![The four tiles](screenshots/tiles.png)

## Features

- **Four tiles, one glance** — CPU %, memory %, and one graph per GPU. Each has its own accent
  colour and a soft gradient fill: no axis, no legend, no chrome.
- **All your GPUs at once** — the applet keeps a single `nvidia-smi dmon` stream open and reads
  utilisation, VRAM, temperature and power for **every** card. Most panel monitors show only GPU 0.
- **Hover detail card** — CPU clock and package temperature, per-core bars, memory used/total and
  swap, then a block per GPU with utilisation + VRAM bars, temp and wattage, and the top processes
  by CPU. Middle-click pins it so it stays put while you read it.
- **Click to dig deeper** — left-click a CPU/MEM tile to open your system monitor, a GPU tile to
  open `nvtop`. Both commands are configurable; if the configured one is not installed (Linux Mint
  27 dropped `gnome-system-monitor`) the applet falls back to whichever monitor you do have, and
  tells you when there is none instead of silently doing nothing.
- **Configurable type** — separate font sizes for the tile title and the percentage value.
- **Nothing to install** — `/proc` plus one `nvidia-smi` stream. No build step, no library, no
  theme patching.

<p align="center">
  <img src="screenshots/popup.png" alt="Hover popup with per-core bars, both GPUs and top processes" width="520">
</p>

## Install

```bash
git clone https://github.com/dailybarid/cinnamon-win11-monitor.git
cd cinnamon-win11-monitor
./install.sh            # installs into ~/.local/share/cinnamon/applets/
./install.sh --enable   # ...and adds it to the bottom panel
```

Then right-click the panel → **Applets**, find **System Monitor (Windows 11 style)** and add it.
`Ctrl+Alt+Esc` restarts Cinnamon if the panel does not refresh.

Requirements: Cinnamon 6.0–6.6, and `nvidia-smi` on `PATH` for the GPU tiles. Without an NVIDIA
card you still get the CPU and memory tiles; switch the GPU tiles off in settings.

## Settings

Right-click the applet → **Configure**.

| Section | What you can change |
| --- | --- |
| Tiles | which tiles to show, show/hide label + value, tile width, **title font size**, **value font size** |
| Sampling | refresh interval (500–5000 ms), history length per graph (20–300 s) |
| Hover popup | on/off, number of processes listed (0–10) |
| Click actions | command opened by a left-click on CPU/MEM, and on a GPU tile |
| Colors | one accent per tile (defaults: `#70D4D9`, `#A68CFA`, `#F5A624`, `#4FA3FF`) |

<p align="center">
  <img src="screenshots/settings.png" alt="Settings dialog" width="600">
</p>

## How it works

| Data | Source | Cost |
| --- | --- | --- |
| CPU load, per-core load | `/proc/stat` deltas | one file read per tick |
| CPU clock | `/proc/cpuinfo` | one file read per tick |
| CPU package temp | `/sys/class/hwmon/*` (`k10temp`) | one file read |
| Memory, swap | `/proc/meminfo` | one file read |
| GPU util / VRAM / temp / power | one resident `nvidia-smi dmon -s pucvmet -d 1` | ~0.9% of one core |
| GPU names, VRAM total, fan | one `nvidia-smi --query-gpu` at start-up | once |
| Top processes | `ps -eo …` | only while the popup is open |

Three decisions worth knowing:

**One long-lived `nvidia-smi` stream, not one call per second.** Forking `nvidia-smi` on every tick
measured ~3% of a core on this 16-thread machine, forever. `dmon` prints a row per second and costs
about 0.9%, and it covers every GPU in the same stream. Its column layout is read from dmon's own
header rather than hard-coded, so a driver that reorders columns cannot silently corrupt the
graphs. If a shell crash orphans the stream, the applet reaps any `dmon` left parented to init
before starting a new one.

**Design at 40 px, scale at draw time.** All geometry is written in design pixels for a 40 px panel
and multiplied by `panel_height / 40`, so the same code produces correct tiles on a 1× panel and on
a 2× HiDPI one — where Cinnamon reports a 40 px panel that is really 80 px. Sizes in the settings
dialog stay in 40 px-panel units on purpose.

**Hover is polled, not event-driven.** `enter`/`leave` events on the tiles proved unreliable: a
`leave` can arrive right after an `enter` and cancel a pending show, which makes the card never
appear. A 150 ms watchdog reads the pointer position instead, and that same pass decides the
highlighted tile, whether to show, and whether to hide. One shell-wide card is shared between
applet instances, so dragging the applet cannot leave stale cards on screen.

## Performance

- Idle cost measured here: one `nvidia-smi dmon` at ~0.9% of one core, `/proc` reads and one Cairo
  repaint per second, no measurable extra CPU from the applet itself.
- Nothing is spawned while the popup is closed; history is a ring buffer per tile, so memory is flat.

## Compatibility

Tested on Linux Mint 22.3 / Cinnamon 6.6.9, X11, 2× HiDPI, 16 threads, 2× RTX 3060. Cinnamon 6.x is
the target; Wayland support depends on Cinnamon's XWayland panel and is untested. The applet is laid
out for a horizontal panel (bottom or top), so it reports `panel-orientation-support: false`.

## Development

```bash
# re-render the logotype, README banner and social card from the SVG sources
python3 docs/assets/build_assets.py
```

`lib/render.js` is pure Cairo with no St imports, so it can be driven from a plain `gjs` script
without a running shell — that is how the tiles and the popup were designed before they ever
appeared in a panel. Setting `global._win11Debug = true` (from Looking Glass, or via
`gdbus … org.Cinnamon.Eval`) turns on a 120-entry event ring at `global._win11Log` recording every
show/hide/sweep decision.

## Uninstall

```bash
gsettings set org.cinnamon enabled-applets \
  "$(gsettings get org.cinnamon enabled-applets | sed "s/, *'[^']*win11-monitor@mikl:[0-9]*'//")"
rm -rf ~/.local/share/cinnamon/applets/win11-monitor@mikl
```

Removing the applet from the panel first is cleaner; the leftover
`~/.config/cinnamon/spices/win11-monitor@mikl/` settings directory can then be deleted.

## License

GPL-3.0 — see [LICENSE](LICENSE).

Built by [Khaled Mimoune](https://www.eljazeir.com) · more projects on
[GitHub](https://github.com/dailybarid).
