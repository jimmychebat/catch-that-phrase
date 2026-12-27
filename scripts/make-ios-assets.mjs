/* Renders the Fumble Mumble mark into the source images @capacitor/assets
   needs: assets/icon-only.png (1024, solid navy), assets/splash.png and
   assets/splash-dark.png (2732x2732, mark + wordmark on navy).
   Run: node scripts/make-ios-assets.mjs   (then: npx @capacitor/assets generate --ios) */
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "fs";
import { resolve } from "path";

const bungee = resolve("node_modules/@fontsource/bungee/files/bungee-latin-400-normal.woff2");

const MARK = (size, withWordmark) => `<!DOCTYPE html><html><head>
<style>
  @font-face { font-family:'Bungee'; src: url('file://${bungee}') format('woff2'); }
  * { margin:0; padding:0; }
  body { width:${size}px; height:${size}px; background:#0A2540;
    display:flex; flex-direction:column; align-items:center; justify-content:center; gap:${size * 0.04}px; }
  .wm { font-family:'Bungee', cursive; text-align:center; line-height:1.1;
    font-size:${size * 0.055}px; letter-spacing:2px; }
  .wm .l1 { color:#F3FAFF; display:block; } .wm .l2 { color:#22D3EE; display:block; }
</style>
</head><body>
<svg width="${Math.round(size * (withWordmark ? 0.34 : 0.72))}" height="${Math.round(size * (withWordmark ? 0.34 : 0.72))}" viewBox="0 0 132 132" xmlns="http://www.w3.org/2000/svg">
  <circle cx="66" cy="68" r="50" stroke="#22D3EE" stroke-width="11" fill="none" />
  <circle cx="66" cy="68" r="50" stroke="#A3E635" stroke-width="11" fill="none"
    stroke-linecap="round" stroke-dasharray="110 204" transform="rotate(-90 66 68)" />
  <circle cx="66" cy="18" r="7" fill="#F3FAFF" />
  <rect x="56" y="1" width="20" height="8" rx="4" fill="#22D3EE" />
  <path d="M48 41 L56 41 Q60 41 59.7 45 L58.2 70 Q58 75 52 75 Q46 75 45.8 70 L44.3 45 Q44 41 48 41 Z" fill="#A3E635" />
  <rect x="45.5" y="82" width="13" height="13" rx="4.5" fill="#A3E635" />
  <path d="M65 41 L84 41 Q89 41 89 46 Q89 51 84 51 L65 52 Z" fill="#22D3EE" />
  <path d="M65 60 L77 60 Q82 60 82 64.5 Q82 69 77 69 L65 70 Z" fill="#22D3EE" />
</svg>
${withWordmark ? `<div class="wm"><span class="l1">FUMBLE</span><span class="l2">MUMBLE</span></div>` : ""}
</body></html>`;

mkdirSync("assets", { recursive: true });
const browser = await chromium.launch();
const shots = [
  ["assets/icon-only.png", 1024, false],
  ["assets/splash.png", 2732, true],
  ["assets/splash-dark.png", 2732, true],
];
for (const [path, size, wm] of shots) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  writeFileSync("/tmp/asset-render.html", MARK(size, wm));
  await page.goto("file:///tmp/asset-render.html");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path });
  await page.close();
  console.log("wrote", path);
}
await browser.close();
