// Renders the pictures in assets/ and the demo in docs/media/ from the sources in this folder.
//   node dev/media/render.mjs [path to ffmpeg]
// The demo needs the frames that capture.mjs left in the cache; without them only the pictures are
// rendered. CACHE_DIR comes from dev/env.sh.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openBrowser } from "../browser/browser.mjs";
import { env } from "../client.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("../..", import.meta.url));
process.env.FONTCONFIG_FILE = `${here}fonts.conf`;
const [ffmpeg = "ffmpeg"] = process.argv.slice(2);
const { browser, profile } = await openBrowser();
const page = await (await profile({ viewport: { width: 1200, height: 750 }, deviceScaleFactor: 2 })).newPage();

async function picture(source, target) {
  await page.goto(pathToFileURL(source).href);
  await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())));
  await page.screenshot({ path: target });
}

const icon = await (await profile({ viewport: { width: 256, height: 256 } })).newPage();
await icon.goto(pathToFileURL(`${here}icon.svg`).href);
await icon.screenshot({ path: `${root}assets/icon.png`, omitBackground: true });
for (const name of ["hero", "phone", "renewed"]) {
  await picture(`${here}${name}.html`, `${root}assets/${name}.png`);
}

const cache = `${env("CACHE_DIR")}/media`;
if (existsSync(`${cache}/frames/frames.json`)) {
  const frames = JSON.parse(readFileSync(`${cache}/frames/frames.json`, "utf8"));
  const built = `${cache}/built`;
  rmSync(built, { recursive: true, force: true });
  mkdirSync(built, { recursive: true });
  const steps = ["Sign in", "Scan or paste the link", "Signed out by itself"];
  const url = (path) => pathToFileURL(path).href;
  const list = [];
  for (const { file, seconds, step, caption, click, badge } of frames) {
    const chips = steps
      .map((text, at) => `<li class="step${at + 1 === step ? " on" : ""}"><b>${at + 1}</b>${text}</li>`)
      .join('<li class="arrow">→</li>');
    // The window is as large as the browser was, so a click lands where the pointer was.
    const ring = click ? `<i style="left:${click.x}px;top:${click.y}px"></i>` : "";
    writeFileSync(
      `${built}/frame.html`,
      `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="${url(`${here}frame.css`)}">
<style>
  header { top: 22px; } ol { position: absolute; left: 80px; top: 72px; margin: 0; }
  aside { right: 80px; top: 30px; font-size: 20px; font-weight: 500; }
  figure { left: 80px; top: 148px; width: 1042px; height: 562px; background: #fff; }
  figure img { width: 1040px; height: 560px; }
  i { position: absolute; width: 46px; height: 46px; margin: -23px; border-radius: 50%;
    border: 3px solid #7c3aed; background: #7c3aed33; box-shadow: 0 0 0 5px #7c3aed22; }
  footer { left: 0; right: 0; bottom: 8px; text-align: center; font-size: 18px; color: #c6bde6; }
  footer b { display: inline-block; padding: 4px 14px; border-radius: 999px; background: #bb9bff; color: #150f2b; font-weight: 700; }
</style>
<header><img src="${url(`${root}assets/icon.png`)}" alt=""><span>OIDC Login for Paseo</span></header>
<aside>${caption}</aside>
<ol>${chips}</ol>
<figure class="window"><img src="${url(`${cache}/frames/${file}`)}" alt="">${ring}</figure>
${badge ? `<footer><b>${badge}</b></footer>` : ""}`,
    );
    await picture(`${built}/frame.html`, `${built}/${file}`);
    list.push(`file '${file}'`, `duration ${seconds}`);
  }
  // The demuxer ignores the last duration unless the file is named once more.
  list.push(`file '${frames.at(-1).file}'`);
  writeFileSync(`${built}/list.txt`, `${list.join("\n")}\n`);
  const media = `${root}docs/media`;
  mkdirSync(media, { recursive: true });
  const run = (...args) =>
    execFileSync(ffmpeg, ["-loglevel", "error", "-y", "-f", "concat", "-safe", "0", "-i", `${built}/list.txt`, ...args], { stdio: "inherit" });
  run("-vf", "fps=25,scale=1600:1000:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-crf", "23", "-movflags", "+faststart", `${media}/demo.mp4`);
  run("-vf", "fps=10,scale=960:600:flags=lanczos,split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle", "-loop", "0", `${media}/demo.gif`);
  for (const file of ["demo.mp4", "demo.gif"]) {
    const { size } = statSync(`${media}/${file}`);
    console.log(`${file}: ${(size / 1e6).toFixed(2)} MB`);
    if (size >= 6e6) throw new Error(`${file} exceeds 6 MB`);
  }
  rmSync(built, { recursive: true, force: true });
}
await browser.close();
