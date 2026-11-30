import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserWindow, app, ipcMain, shell } from 'electron';
import type { ProbeReport, AdapterFacts, ChromiumGpuDevice } from '../shared/probe';
import { judgeProbe } from '../shared/probe';
import { APP_ORIGIN, registerAppScheme, serveRenderer } from './protocol';

// Cold-start breakdown (Section 12 budget < 3 s): every mark is ms since the process started.
const marks: [string, number][] = [];
const mark = (name: string): void => {
  marks.push([name, Math.round(process.uptime() * 1000)]);
};
mark('main-start');

// Hybrid laptops (Intel UHD + RTX 4080 Laptop): ask Chromium for the high-performance GPU.
app.commandLine.appendSwitch('force_high_performance_gpu');

const args = process.argv.slice(1);
const flag = (name: string): string | undefined => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  return hit === undefined ? undefined : (hit.split('=')[1] ?? '');
};
const PROBE = flag('probe') !== undefined;
const PROBE_OUT = flag('probe-out');
const [winW, winH] = (flag('window-size') ?? '1440x900').split('x').map(Number);
const WORKSPACE = flag('workspace');
const CAPTURE = flag('capture'); // --capture=<file.png>: screenshot the window after --capture-delay ms, then quit (R7)
const CAPTURE_DELAY = Number(flag('capture-delay') ?? 2500);
// --scale=1 renders at exactly 1 device pixel per CSS pixel, so a 1920x1080 window fits a
// 2560x1600 @ 150 % laptop screen and --capture PNGs come out at the requested size (R7).
const SCALE = flag('scale');
if (SCALE) app.commandLine.appendSwitch('force-device-scale-factor', SCALE);

registerAppScheme();

function rendererUrl(query: Record<string, string>): string {
  const q = new URLSearchParams(query).toString();
  const dev = process.env['ELECTRON_RENDERER_URL'];
  return dev ? `${dev}?${q}` : `${APP_ORIGIN}/index.html?${q}`;
}

function createWindow(): BrowserWindow {
  const mac = process.platform === 'darwin';
  const win = new BrowserWindow({
    width: winW || 1440,
    height: winH || 900,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: '#0E0F11',
    title: 'PULSE',
    icon: join(__dirname, '../../build/icon.png'),
    titleBarStyle: 'hidden',
    ...(mac
      ? { trafficLightPosition: { x: 14, y: 13 } }
      : { titleBarOverlay: { color: '#0E0F11', symbolColor: '#8C8F94', height: 40 } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.once('ready-to-show', () => {
    // Cold-start budget: < 3 s (CLAUDE.md Section 12).
    mark('ready-to-show');
    process.stdout.write(`PULSE_READY ${Math.round(process.uptime() * 1000)} ms\n`);
    process.stdout.write(`PULSE_TIMING ${marks.map(([n, t]) => `${n}=${t}`).join(' ')}\n`);
    if (!PROBE) win.show();
    if (CAPTURE) {
      setTimeout(() => {
        void win.webContents.capturePage().then((img) => {
          writeFileSync(CAPTURE, img.toPNG());
          const { width, height } = img.getSize();
          process.stdout.write(`PULSE_CAPTURE ${width}x${height} ${CAPTURE}\n`);
          app.exit(0);
        });
      }, CAPTURE_DELAY);
    }
  });
  // External links open in the user's browser; the app never navigates away from itself.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  const query: Record<string, string> = { platform: process.platform };
  if (PROBE) query['probe'] = '1';
  if (WORKSPACE) query['workspace'] = WORKSPACE;
  win.webContents.once('did-finish-load', () => mark('did-finish-load'));
  mark('load-url');
  void win.loadURL(rendererUrl(query));
  return win;
}

async function chromiumGpus(): Promise<ChromiumGpuDevice[]> {
  try {
    const info = (await app.getGPUInfo('complete')) as { gpuDevice?: ChromiumGpuDevice[] };
    return (info.gpuDevice ?? []).map((g) => ({
      vendorId: g.vendorId,
      deviceId: g.deviceId,
      active: Boolean(g.active),
      ...(g.driverVendor ? { driverVendor: g.driverVendor } : {}),
      ...(g.driverVersion ? { driverVersion: g.driverVersion } : {}),
      ...(g.deviceString ? { deviceString: g.deviceString } : {}),
    }));
  } catch {
    return [];
  }
}

/** Name of the GPU Chromium is actually using (WebGPU hides it from the page). */
ipcMain.handle('pulse:gpu-name', async () => {
  const active = (await chromiumGpus()).find((g) => g.active);
  return active?.deviceString ?? '';
});

ipcMain.handle('pulse:versions', () => ({
  app: app.getVersion(),
  electron: process.versions.electron,
  chrome: process.versions.chrome,
}));

ipcMain.handle('pulse:probe-result', async (_e, adapter: AdapterFacts) => {
  if (!PROBE) return;
  const report: ProbeReport = {
    when: new Date().toISOString(),
    app: {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      platform: process.platform,
      arch: process.arch,
    },
    adapter,
    verdict: judgeProbe(adapter),
    chromiumGpus: await chromiumGpus(),
  };
  const json = JSON.stringify(report, null, 2);
  const out = PROBE_OUT || join(app.getPath('userData'), 'probe.json');
  writeFileSync(out, json);
  process.stdout.write(`${json}\nPULSE_PROBE ${report.verdict.ok ? 'PASS' : 'FAIL'} - ${out}\n`);
  app.exit(report.verdict.ok ? 0 : 2);
});

app
  .whenReady()
  .then(() => {
    mark('when-ready');
    serveRenderer(join(__dirname, '../renderer'));
    createWindow();
    mark('window-created');
    if (PROBE)
      setTimeout(() => {
        process.stdout.write('PULSE_PROBE FAIL - timed out after 30 s\n');
        app.exit(3);
      }, 30_000);
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  })
  .catch((e: unknown) => {
    console.error(e);
    app.exit(1);
  });

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
