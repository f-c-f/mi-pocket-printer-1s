// Build locally with Node and esbuild. There are no runtime dependencies.
const { readFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const { buildSync } = require(process.env.ESBUILD_PATH || "esbuild");
const read = (file) => readFileSync(path.join(__dirname, file), "utf8");
const lab = process.argv[2] === "--lab";
const js = buildSync({
  entryPoints: [path.join(__dirname, lab ? "lab.js" : "studio.js")],
  bundle: true,
  platform: "browser",
  format: "iife",
  target: "chrome117",
  write: false,
  minify: true,
  legalComments: "none",
}).outputFiles[0].text;
const icon = "data:image/svg+xml;base64," + Buffer.from(read("mark.svg")).toString("base64");
let html = read(lab ? "lab.html" : "template.html")
  .replaceAll("__ICON__", icon)
  .replace("__STYLES__", () => read(lab ? "lab.css" : "studio.css"))
  .replace("__APP__", () => js.replace(/<\/script/gi, "<\\/script"));
html = html.replace(
  "</html>",
  () => "\n<!--\n" + read("NOTICE.txt").replaceAll("--", "- -") + "\n-->\n</html>",
);
if (html.match(/__(ICON|STYLES|APP)__|<script [^>]*src=/)) throw Error("incomplete build");
const windows = process.argv[2] === "--windows";
const target = lab
  ? path.join(__dirname, "../docs/lab/index.html")
  : (!windows && process.argv[2]) || path.join(__dirname, "Mi1S-Direct-v6.html");
writeFileSync(target, html);
console.log("Wrote", target, Buffer.byteLength(html));
if (windows) {
  const csc = path.join(process.env.SystemRoot, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe");
  require("node:child_process").execFileSync(
    csc,
    [
      "/nologo",
      "/target:winexe",
      "/optimize+",
      "/platform:anycpu",
      "/codepage:65001",
      "/r:System.Windows.Forms.dll",
      "/resource:" + path.basename(target) + ",page.html",
      "/out:自动识别.exe",
      "AutoConnect.cs",
    ],
    { cwd: __dirname, stdio: "inherit" },
  );
}
