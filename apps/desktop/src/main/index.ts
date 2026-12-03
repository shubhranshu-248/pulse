import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { BrowserWindow, app, desktopCapturer, ipcMain, screen, session, shell } from 'electron';
import type { ProbeReport, AdapterFacts, ChromiumGpuDevice } from '../shared/probe';
import { judgeProbe } from '../shared/probe';
import { parseList, parseSize, safeName, type HarnessArgs } from '../shared/harness';
import { ALLOWED_PERMISSIONS, parseSeek, type XrayArgs } from '../shared/xray';
import { APP_ORIGIN, registerAppScheme, serveRenderer } from './protocol';
import { allowOutDir, allowSong, registerStudioIpc, setOutDir, useQueue } from './studio';
import type { StudioArgs } from '../shared/studio';

// Cold-start breakdown (Section 12 budget < 3 s): every mark is ms since the process started.
const marks: [string, number][] = [];
const mark = (name: string): void => {
  marks.push([name, Math.round(process.uptime() * 1000)]);
};
mark('main-start');

const args = process.argv.slice(1);
// --gpu=low-power: test the integrated GPU (Card 16 Intel UHD soak) - no Windows settings needed.
const LOW_POWER_GPU = args.includes('--gpu=low-power');
// Hybrid laptops (Intel UHD + RTX 4080 Laptop): ask Chromium for the high-performance GPU.
if (!LOW_POWER_GPU) app.commandLine.appendSwitch('force_high_performance_gpu');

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
// X-RAY (P2, Card 13): --xray-file=<song> loads a song into the Engine workspace on start,
// --xray-seek=<s> starts it later, --mute plays silently, --xray-report=<file.json> writes the
// X-RAY numbers (latency, lock time, live vs offline beats) when the capture is taken or on quit.
const XRAY_FILE = flag('xray-file');
const XRAY_SEEK = parseSeek(flag('xray-seek'));
const XRAY_REPORT = flag('xray-report');
const MUTE = flag('mute') !== undefined;
// --xray-source=system (Card 19): press the "System audio" source button on start, as a user
// gesture, so the real getDisplayMedia -> Windows loopback path runs without a person clicking.
const XRAY_SOURCE = flag('xray-source');
let lastXrayReport: unknown = null;
// Render harness (P3, Card 16): --scene-test=<COLUMNS|DRIFT> or --benchmark[=<scene>], with
// --tier --size=WxH --fps --seconds --from --stills=<s,s> --out=<folder>. Writes PNGs + JSON, quits.
const SCENE_TEST = flag('scene-test');
const SOAK = flag('soak'); // --soak=<SCENE>:<tier|auto>:<seconds>
const BENCHMARK = flag('benchmark');
const HARNESS_OUT = flag('out');
// Studio (P4, Card 19): --studio-render=<song> [--scene --seed --size --fps --codec --supersamples
// --seconds], --sync-test [--size --fps --codec], --encoders (self-test only). Writes into --out.
const STUDIO_RENDER = flag('studio-render');
// P5 (Card 22): --propose=<queue.json> (analysis + 3 proposals + preview stills) and
// --batch=<queue.json> (render the chosen treatments, resumable). Output goes next to queue.json.
const PROPOSE = flag('propose');
const BATCH = flag('batch');
const QUEUE = BATCH || PROPOSE || null;
const STUDIO_MODE: StudioArgs['mode'] | null =
  BATCH !== undefined
    ? 'batch'
    : PROPOSE !== undefined
      ? 'propose'
      : STUDIO_RENDER !== undefined
        ? 'studio-render'
        : flag('sync-test') !== undefined
          ? 'sync-test'
          : flag('encoders') !== undefined
            ? 'encoders'
            : null;
const [sW, sH] = parseSize(flag('size'), [3840, 2160]);
const codecFlag = flag('codec');
const STUDIO: StudioArgs | null = STUDIO_MODE
  ? {
      mode: STUDIO_MODE,
      queue: QUEUE,
      song: STUDIO_RENDER ? STUDIO_RENDER : null,
      scene: (flag('scene') ?? 'DRIFT').toUpperCase(),
      seed: Number(flag('seed') ?? 1),
      width: sW,
      height: sH,
      fps: Number(flag('fps') ?? 60),
      codec: codecFlag === 'hevc' || codecFlag === 'av1' ? codecFlag : 'auto',
      supersamples: Number(flag('supersamples') ?? 8),
      seconds: Number(flag('seconds') ?? (STUDIO_MODE === 'sync-test' ? 10 : 0)),
      from: Number(flag('from') ?? 0),
    }
  : null;
if (STUDIO?.song) allowSong(STUDIO.song);
if (STUDIO && QUEUE) useQueue(QUEUE);
else if (STUDIO) {
  const out = HARNESS_OUT ?? join(process.cwd(), 'pulse-render-out');
  allowOutDir(out);
  setOutDir(out);
}
if (HARNESS_OUT) allowOutDir(HARNESS_OUT);
const [hW, hH] = parseSize(flag('size'), [1920, 1080]);
const HARNESS: HarnessArgs = {
  mode: STUDIO
    ? 'studio'
    : SCENE_TEST !== undefined
      ? 'scene-test'
      : BENCHMARK !== undefined
        ? 'benchmark'
        : SOAK !== undefined
          ? 'soak'
          : null,
  scene: (SCENE_TEST || BENCHMARK || SOAK?.split(':')[0] || 'COLUMNS').toUpperCase(),
  tier: SOAK?.split(':')[1] ?? flag('tier') ?? 'ultra',
  width: hW,
  height: hH,
  fps: Number(flag('fps') ?? 60),
  seconds: Number(SOAK?.split(':')[2] ?? flag('seconds') ?? 30),
  from: Number(flag('from') ?? 6),
  stills: parseList(flag('stills') ?? '10,19.9,20.3,21,30'),
};
const writeXrayReport = (): void => {
  if (XRAY_REPORT && lastXrayReport) writeFileSync(XRAY_REPORT, JSON.stringify(lastXrayReport, null, 2));
};
if (SCALE) app.commandLine.appendSwitch('force-device-scale-factor', SCALE);
// Soak (O4) must render every frame for the whole run: Chromium on Windows stops rAF for windows it
// thinks are covered (native occlusion) or in the background, which silently shortened Card 16 soaks.
if (HARNESS.mode === 'soak') app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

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
      // Songs passed with --xray-file start without a click (captures run unattended).
      autoplayPolicy: 'no-user-gesture-required',
      backgroundThrottling: HARNESS.mode !== 'soak' && HARNESS.mode !== 'studio',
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
          writeXrayReport();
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
  if (HARNESS.mode) query['harness'] = HARNESS.mode;
  if (LOW_POWER_GPU) query['gpu'] = 'low-power';
  const liveScene = flag('live-scene'); // --live-scene=DRIFT: Live starts on that scene (recordings)
  if (liveScene) query['scene'] = liveScene.toUpperCase();
  win.webContents.once('did-finish-load', () => {
    mark('did-finish-load');
    if (XRAY_SOURCE === 'system')
      setTimeout(() => {
        const click = `(() => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.includes('System audio')); if (!b) return 'no button'; b.click(); return 'clicked'; })()`;
        void win.webContents
          .executeJavaScript(click, true)
          .then((r: unknown) => process.stdout.write(`PULSE_XRAY_SOURCE system ${String(r)}\n`));
      }, 3000);
  });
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

ipcMain.handle('pulse:xray-args', (): XrayArgs => {
  const out: XrayArgs = {};
  if (XRAY_FILE) out.file = { name: basename(XRAY_FILE), bytes: readFileSync(XRAY_FILE) };
  if (XRAY_SEEK !== undefined) out.seek = XRAY_SEEK;
  if (MUTE) out.mute = true;
  return out;
});

// ---- Stage mode (P3): projector output window on a chosen display -----------------------------
let outputWin: BrowserWindow | null = null;

ipcMain.handle('pulse:displays', () =>
  screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    label: `Display ${i + 1}${d.label ? ` · ${d.label}` : ''} ${d.size.width}x${d.size.height}`,
    primary: d.id === screen.getPrimaryDisplay().id,
  })),
);

ipcMain.handle('pulse:open-output', (_e, displayId: number) => {
  openOutput(displayId);
  return true;
});

function openOutput(displayId: number): BrowserWindow {
  const d = screen.getAllDisplays().find((x) => x.id === displayId) ?? screen.getPrimaryDisplay();
  outputWin?.close();
  const win = new BrowserWindow({
    x: d.bounds.x,
    y: d.bounds.y,
    width: d.bounds.width,
    height: d.bounds.height,
    fullscreen: true,
    frame: false,
    backgroundColor: '#0E0F11',
    title: 'PULSE output',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('closed', () => {
    if (outputWin === win) outputWin = null;
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('pulse:output-closed');
  });
  void win.loadURL(rendererUrl({ platform: process.platform, output: '1' }));
  outputWin = win;
  return win;
}

/**
 * --output-test (Card 19, stage mode): open the projector output on the primary display through the
 * same path as the Live button, check it is fullscreen over the display, press Esc inside it
 * (a real keyDown input event) and check it closes. Window-only captures go to --out.
 */
async function outputTest(main: BrowserWindow, out: string): Promise<void> {
  const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
  mkdirSync(out, { recursive: true });
  const snap = async (w: BrowserWindow, name: string): Promise<void> =>
    writeFileSync(join(out, name), (await w.webContents.capturePage()).toPNG());
  await wait(4000);
  await snap(main, 'output-test-1-before.png');
  const d = screen.getPrimaryDisplay();
  const w = openOutput(d.id);
  const closed = new Promise<number>((r) => {
    w.once('closed', () => r(Date.now()));
  });
  await new Promise<void>((r) => w.webContents.once('did-finish-load', () => r()));
  await wait(3000);
  const b = w.getBounds();
  const fullscreen = w.isFullScreen();
  const covers =
    b.x === d.bounds.x && b.y === d.bounds.y && b.width === d.bounds.width && b.height === d.bounds.height;
  await snap(w, 'output-test-2-open.png');
  w.focus();
  w.webContents.focus();
  const sent = Date.now();
  w.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
  w.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  const at = await Promise.race([closed, wait(3000).then(() => -1)]);
  const escMs = at < 0 ? -1 : at - sent;
  await wait(1000);
  await snap(main, 'output-test-3-after.png');
  const pass = fullscreen && covers && escMs >= 0;
  const result = {
    pass,
    display: { id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor },
    window: b,
    fullscreen,
    covers,
    escClosed: escMs >= 0,
    escMs,
  };
  writeFileSync(join(out, 'output-test.json'), JSON.stringify(result, null, 1));
  process.stdout.write(
    `PULSE_HARNESS ${pass ? 'PASS' : 'FAIL'} output-test fullscreen=${fullscreen} covers=${covers} ` +
      `window=${b.width}x${b.height}@${b.x},${b.y} display=${d.bounds.width}x${d.bounds.height} ` +
      `esc=${escMs >= 0 ? `closed(${escMs}ms)` : 'not-closed'}\n`,
  );
  app.exit(pass ? 0 : 4);
}

ipcMain.handle('pulse:close-output', () => {
  outputWin?.close();
  outputWin = null;
});

ipcMain.handle('pulse:harness-args', (): HarnessArgs => HARNESS);
ipcMain.handle('pulse:studio-args', (): StudioArgs | null => STUDIO);
registerStudioIpc(() => HARNESS_OUT, flag('ledger'));

ipcMain.handle('pulse:harness-write', (_e, name: string, data: Uint8Array | string) => {
  const safe = safeName(name);
  if (!HARNESS.mode || !HARNESS_OUT || !safe) return false;
  mkdirSync(HARNESS_OUT, { recursive: true });
  writeFileSync(join(HARNESS_OUT, safe), typeof data === 'string' ? data : Buffer.from(data));
  return true;
});

ipcMain.handle('pulse:harness-done', (_e, summary: string, ok: boolean) => {
  if (!HARNESS.mode) return;
  process.stdout.write(`PULSE_HARNESS ${ok ? 'PASS' : 'FAIL'} ${summary}\n`);
  app.exit(ok ? 0 : 4);
});

ipcMain.handle('pulse:xray-report', (_e, report: unknown) => {
  lastXrayReport = {
    when: new Date().toISOString(),
    file: XRAY_FILE ? basename(XRAY_FILE) : null,
    ...(report as object),
  };
});

/** Microphone + system audio only; the app asks for nothing else (P8: offline, local, private). */
function setupCapturePermissions(): void {
  const s = session.defaultSession;
  s.setPermissionRequestHandler((_wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
  s.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  // "System audio" source: Windows loopback of everything playing (the video track is discarded).
  s.setDisplayMediaRequestHandler((_req, cb) => {
    void desktopCapturer
      .getSources({ types: ['screen'] })
      .then((sources) => {
        const screen = sources[0];
        if (screen) cb({ video: screen, audio: 'loopback' });
        else cb({});
      })
      .catch(() => cb({}));
  });
}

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
    setupCapturePermissions();
    const main = createWindow();
    mark('window-created');
    const outputTestOut = flag('output-test');
    if (outputTestOut !== undefined)
      main.once(
        'ready-to-show',
        () => void outputTest(main, outputTestOut || join(process.cwd(), 'pulse-output-test')),
      );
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

app.on('will-quit', writeXrayReport);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
