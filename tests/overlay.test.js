// End-to-end test of the overlay on emulated phones with a synthetic mountain camera feed.
// usage: node tests/overlay.test.js [OUT_DIR] [APP_DIR]
//   APP_DIR defaults to the repo root (pass an old checkout to compare).
// For each scenario it renders the expected scene with tests/reference.py (independent math),
// feeds it to Chromium as the camera, drives sensors/GPS, and checks every drawn label lands on
// the reference position of that peak (within TOL px). Screenshots are written to OUT_DIR.
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const REPO = path.resolve(__dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(REPO, 'test-output'));
const APP = path.resolve(process.argv[3] || REPO);
fs.mkdirSync(OUT, { recursive: true });
const TOL = 3; // px
const BASE = { lat: 36.2386, lon: 137.9689, alt: 590, az: 283, el: 3 }; // 松本城 → 常念岳・穂高方面

const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
const cross = (u, v) => [u[1]*v[2]-u[2]*v[1], u[2]*v[0]-u[0]*v[2], u[0]*v[1]-u[1]*v[0]];
// Device rotation matrix (columns = device x,y,z in East/North/Up) for a camera pose and screen angle
function deviceMatrix(az, el, screenAngle, roll = 0) {
  const a = rad(az), e = rad(el), t = rad(screenAngle), c = Math.cos(t), s = Math.sin(t), r = rad(roll);
  const fwd = [Math.sin(a)*Math.cos(e), Math.cos(a)*Math.cos(e), Math.sin(e)];
  const right0 = [Math.cos(a), -Math.sin(a), 0], up0 = cross(right0, fwd);
  const right = right0.map((v, i) => v*Math.cos(r) - up0[i]*Math.sin(r));
  const up = right0.map((v, i) => v*Math.sin(r) + up0[i]*Math.cos(r));
  const X = right.map((v, i) => v*c + up[i]*s), Y = right.map((v, i) => -v*s + up[i]*c), Z = fwd.map(v => -v);
  return [[X[0], Y[0], Z[0]], [X[1], Y[1], Z[1]], [X[2], Y[2], Z[2]]];
}
function quaternion(m) {
  const tr = m[0][0] + m[1][1] + m[2][2]; let x, y, z, w;
  if (tr > 0) { const S = Math.sqrt(tr + 1) * 2; w = S/4; x = (m[2][1]-m[1][2])/S; y = (m[0][2]-m[2][0])/S; z = (m[1][0]-m[0][1])/S; }
  else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) { const S = Math.sqrt(1+m[0][0]-m[1][1]-m[2][2])*2; w=(m[2][1]-m[1][2])/S; x=S/4; y=(m[0][1]+m[1][0])/S; z=(m[0][2]+m[2][0])/S; }
  else if (m[1][1] > m[2][2]) { const S = Math.sqrt(1+m[1][1]-m[0][0]-m[2][2])*2; w=(m[0][2]-m[2][0])/S; x=(m[0][1]+m[1][0])/S; y=S/4; z=(m[1][2]+m[2][1])/S; }
  else { const S = Math.sqrt(1+m[2][2]-m[0][0]-m[1][1])*2; w=(m[1][0]-m[0][1])/S; x=(m[0][2]+m[2][0])/S; y=(m[1][2]+m[2][1])/S; z=S/4; }
  return { x, y, z, w };
}
// W3C Z-X'-Y'' Euler angles from the matrix (gamma in [-90,90))
function euler(m) {
  const g = Math.atan2(-m[2][0], m[2][2] >= 0 ? m[2][2] : -m[2][2]) * (m[2][2] >= 0 ? 1 : -1);
  const gamma = Math.abs(m[2][2]) < 1e-9 ? -Math.sign(m[2][0]) * Math.PI / 2 : Math.atan(-m[2][0] / m[2][2]);
  const cg = Math.cos(gamma), sg = Math.sin(gamma);
  const cb = Math.abs(cg) > 1e-6 ? m[2][2] / cg : -m[2][0] / sg;
  const beta = Math.atan2(m[2][1], cb);
  const alpha = Math.atan2(-m[0][1] / cb, m[1][1] / cb);
  return { alpha: (deg(alpha) + 360) % 360, beta: deg(beta), gamma: deg(gamma) };
}

const SCENARIOS = [
  { name: 'url-fixed-portrait',  input: 'url',     w: 412, h: 915, dpr: 2.625, angle: 0,  video: [1080, 1920] },
  { name: 'android-portrait',    input: 'android', w: 412, h: 915, dpr: 2.625, angle: 0,  video: [1080, 1920] },
  { name: 'android-landscape',   input: 'android', w: 915, h: 412, dpr: 2.625, angle: 90, video: [1920, 1080] },
  { name: 'iphone-portrait',     input: 'ios',     w: 390, h: 844, dpr: 3,     angle: 0,  video: [1080, 1920] },
  { name: 'iphone-landscape',    input: 'ios',     w: 844, h: 390, dpr: 3,     angle: 90, video: [1920, 1080] },
  // 手持ちらしく、上向き8°・右に6°傾けた状態
  { name: 'android-portrait-tilted', input: 'android', w: 412, h: 915, dpr: 2.625, angle: 0, video: [1080, 1920], el: 8, roll: 6 },
  { name: 'iphone-landscape-tilted', input: 'ios',     w: 844, h: 390, dpr: 3,     angle: 90, video: [1920, 1080], el: -2, roll: -7 },
  // 長野県外（全国データ）
  { name: 'fuji-kawaguchiko-android', input: 'android', w: 412, h: 915, dpr: 2.625, angle: 0, video: [1080, 1920],
    view: { lat: 35.5160, lon: 138.7560, alt: 840, az: 188, el: 8 } },   // 河口湖北岸 → 富士山
  { name: 'daisetsu-asahikawa-iphone', input: 'ios', w: 844, h: 390, dpr: 3, angle: 90, video: [1920, 1080],
    view: { lat: 43.7706, lon: 142.3650, alt: 120, az: 107, el: 2 } },   // 旭川 → 大雪山
  { name: 'aso-kumamoto-android', input: 'android', w: 915, h: 412, dpr: 2.625, angle: 90, video: [1920, 1080],
    view: { lat: 32.8031, lon: 130.7079, alt: 40, az: 76, el: 2 } },     // 熊本市 → 阿蘇
];

function serve(root, port) {
  return http.createServer((q, s) => {
    const u = decodeURIComponent(q.url.split('?')[0]); const f = path.join(root, u === '/' ? 'index.html' : u);
    fs.readFile(f, (e, d) => { if (e) { s.writeHead(404); s.end(); return; }
      s.writeHead(200, { 'Content-Type': f.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8' }); s.end(d); });
  }).listen(port);
}

async function runScenario(sc, port) {
  const [vw, vh] = sc.video;
  const VIEW = { ...BASE, ...(sc.view || {}), roll: sc.roll ?? 0 };
  if (sc.el != null) VIEW.el = sc.el;
  const y4m = path.join(OUT, `scene-${sc.name}.y4m`);
  const ref = JSON.parse(execFileSync('python3', ['-I', path.join(__dirname, 'reference.py'),
    VIEW.lat, VIEW.lon, VIEW.alt, VIEW.az, VIEW.el, sc.w, sc.h, vw, vh, y4m, VIEW.roll].map(String))).peaks;
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    `--use-file-for-fake-video-capture=${y4m}`] });
  const ctx = await browser.newContext({ viewport: { width: sc.w, height: sc.h }, deviceScaleFactor: sc.dpr, isMobile: true, hasTouch: true,
    permissions: ['camera', 'geolocation', 'accelerometer', 'gyroscope', 'magnetometer'],
    geolocation: { latitude: VIEW.lat, longitude: VIEW.lon, accuracy: 5 } });
  const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message));
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: sc.w, height: sc.h, deviceScaleFactor: sc.dpr, mobile: true,
    screenOrientation: { type: sc.angle ? 'landscapePrimary' : 'portraitPrimary', angle: sc.angle } });
  await cdp.send('Emulation.setGeolocationOverride', { latitude: VIEW.lat, longitude: VIEW.lon, accuracy: 5, altitude: VIEW.alt });
  const M = deviceMatrix(VIEW.az, VIEW.el, sc.angle, VIEW.roll);
  if (sc.input === 'android') {
    const q = quaternion(M);
    for (const type of ['absolute-orientation', 'relative-orientation']) {
      await cdp.send('Emulation.setSensorOverrideEnabled', { enabled: true, type });
      await cdp.send('Emulation.setSensorOverrideReadings', { type, reading: { quaternion: q } });
    }
  }
  if (sc.input === 'ios') {
    const e = euler(M);
    // iOS: relative alpha with an arbitrary reference (+137°), true heading in webkitCompassHeading
    await page.addInitScript(([e, az]) => {
      DeviceOrientationEvent.requestPermission = async () => 'granted';
      setInterval(() => { const ev = new Event('deviceorientation');
        Object.assign(ev, { alpha: (e.alpha + 137) % 360, beta: e.beta, gamma: e.gamma, absolute: false, webkitCompassHeading: az });
        dispatchEvent(ev); }, 100);
    }, [e, VIEW.az]);
  }
  const qs = sc.input === 'url' ? `?lat=${VIEW.lat}&lon=${VIEW.lon}&alt=${VIEW.alt}&heading=${VIEW.az}&pitch=${VIEW.el}` : '';
  await page.goto(`http://localhost:${port}/${qs}`);
  await page.tap('#start');
  await page.waitForTimeout(3500);
  const got = await page.evaluate(() => ({ o: window.__overlay, angle: screen.orientation.angle,
    video: [document.getElementById('cam').videoWidth, document.getElementById('cam').videoHeight],
    info: document.getElementById('info').textContent, status: document.getElementById('status').textContent,
    geo: document.getElementById('geo').textContent }));
  await page.screenshot({ path: path.join(OUT, `${sc.name}.png`) });
  await browser.close();
  return { ref, got, errors, VIEW };
}

(async () => {
  const port = 8200 + Math.floor(Math.random() * 500), srv = serve(APP, port);
  let fails = 0; const report = [];
  const check = (ok, msg) => { console.log(`  ${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fails++; return ok; };
  for (const sc of SCENARIOS) {
    console.log(`--- ${sc.name} (${sc.input}, ${sc.w}x${sc.h}, screen ${sc.angle}°)`);
    const { ref, got, errors, VIEW } = await runScenario(sc, port);
    console.log(`  info: ${got.info}`);
    console.log(`  status: ${got.status} | geo: ${got.geo} | video ${got.video.join('x')} | screen.orientation.angle=${got.angle}`);
    const o = got.o;
    if (!check(!!o, 'app exposes overlay state')) { report.push({ sc: sc.name, shown: 0 }); continue; }
    check(got.video[0] === sc.video[0] && got.video[1] === sc.video[1], `camera shows synthetic scene ${sc.video.join('x')}`);
    check(Math.abs(((o.az - VIEW.az + 540) % 360) - 180) < 0.5, `camera heading ${o.az?.toFixed(2)}° ≈ ${VIEW.az}°`);
    check(Math.abs(o.el - VIEW.el) < 0.5, `camera elevation ${o.el?.toFixed(2)}° ≈ ${VIEW.el}°`);
    check(o.shown >= 3, `labels drawn: ${o.shown} (on screen ${o.onScreen}, reference on screen ${ref.length})`);
    check(Math.abs(o.onScreen - ref.length) <= 2, `on-screen count matches reference (${o.onScreen} vs ${ref.length})`);
    let worst = 0; const rows = [];
    for (const l of o.labels) {
      const cands = ref.filter(r => r.name === l.name);
      const best = cands.map(r => ({ r, e: Math.hypot(r.x - l.x, r.y - l.y) })).sort((a, b) => a.e - b.e)[0];
      const err = best ? best.e : Infinity; worst = Math.max(worst, err);
      rows.push(`${l.name} app(${l.x.toFixed(1)},${l.y.toFixed(1)}) ref(${best ? best.r.x.toFixed(1) + ',' + best.r.y.toFixed(1) : '-'}) err ${err.toFixed(2)}px`);
    }
    rows.forEach(r => console.log('    ' + r));
    check(worst <= TOL, `every label within ${TOL}px of reference (worst ${worst.toFixed(2)}px)`);
    check(errors.length === 0, `no page errors ${errors.join(';')}`);
    report.push({ sc: sc.name, shown: o.shown, worst });
  }
  srv.close();
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(report, null, 1));
  console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nALL CHECKS PASSED');
  process.exit(fails ? 1 : 0);
})();
