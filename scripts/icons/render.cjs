/* Electron main script: rasterises an SVG at several sizes. Usage: electron render.cjs <svg> <outDir> <sizes,comma> */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const [svgPath, outDir, sizeList] = process.argv.slice(-3);
const sizes = sizeList.split(',').map(Number);

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  let code = 0;
  try {
    const svg = fs.readFileSync(svgPath, 'utf8');
    const win = new BrowserWindow({ show: false, width: 64, height: 64 });
    await win.loadURL('data:text/html,<html><body></body></html>');
    const dataUrls = await win.webContents.executeJavaScript(`(async () => {
      const src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(${JSON.stringify(svg)})));
      const img = new Image();
      img.src = src;
      await img.decode();
      const out = {};
      for (const s of ${JSON.stringify(sizes)}) {
        const c = document.createElement('canvas');
        c.width = s; c.height = s;
        const ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, s, s);
        out[s] = c.toDataURL('image/png');
      }
      return out;
    })()`);
    fs.mkdirSync(outDir, { recursive: true });
    for (const s of sizes) {
      const b64 = dataUrls[s].split(',')[1];
      fs.writeFileSync(path.join(outDir, `icon-${s}.png`), Buffer.from(b64, 'base64'));
    }
  } catch (e) {
    console.error(e);
    code = 1;
  }
  app.exit(code);
});
