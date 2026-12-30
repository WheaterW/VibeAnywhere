const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");

const css = readFileSync(join(__dirname, "../static/style.css"), "utf8");
function palette(selector) {
  const start = css.indexOf(selector);
  assert.ok(start >= 0, selector);
  const rule = css.slice(start, css.indexOf("}",start));
  return Object.fromEntries([...rule.matchAll(/--([\w-]+):\s*#([\da-f]{6})\b/g)].map(m=>m.slice(1)));
}
function luminance(hex) {
  const [r,g,b] = hex.match(/../g).map(channel=>{
    const c = parseInt(channel,16)/255;
    return c<=.04045 ? c/12.92 : ((c+.055)/1.055)**2.4;
  });
  return .2126*r + .7152*g + .0722*b;
}
const base = palette(":root {");
const dark = palette(':root[data-scheme="dark"]');
const lightShades = ["soft", "white", "gray", "ivory"];
for (const shade of [...lightShades, "graphite", "ash", "warm", "slate"]) {
  test("workspace text contrast across all six accents in "+shade,()=>{
    const light = lightShades.includes(shade);
    const scheme = light ? "light" : "dark";
    const surface = shade === "soft" || shade === "graphite" ? {} :
      palette(":root[data-scheme=" + scheme + "][data-shade=" + shade + "]");
    for (const accent of ["classic","vscode","teal","violet","rose","amber"]) {
      const selector = (light ? "" : 'button)')+'[data-accent="'+accent+'"]';
      const colors = {...base,...(!light && dark),...surface,...palette(selector)};
      function check(text, bg, min=4.5) {
        const a=luminance(colors[text]), b=luminance(colors[bg]);
        const ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
        assert.ok(ratio>=min, accent+" "+text+" on "+bg+" = "+ratio.toFixed(2));
      }
      for (const bg of ["paper","side","canvas","inset","tint"]) {
        check("ink",bg,7);
        check("muted",bg);
        check("strong",bg);
      }
      for (const status of ["success","claude","agy"]) {
        check(status,"side");
        check(status,"tint");
      }
      check("warning","warning-bg");
      check("error","error-bg");
      check("on-accent",light ? "tone" : "action");
      check("on-accent",light ? "strong" : "action-hover");
    }
  });
}
