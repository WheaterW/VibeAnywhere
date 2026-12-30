const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

test("touch scroll paints fractions between rows and releases the translation at the live edge", () => {
  const layer = {style:{}};
  const active = {viewportY:20, baseY:30};
  const terminal = {buffer:{active},element:{querySelector:()=>layer},
    scrollLines(delta){active.viewportY+=delta;},scrollToBottom(){active.viewportY=active.baseY;}};
  const history = vm.runInNewContext(readFileSync(join(__dirname,"../static/terminal-history.js"),"utf8")
    + "\nTerminalHistory",{terminal});
  history.fingerScroll = true;
  history.move(-3);
  assert.equal(active.viewportY,20);
  assert.equal(layer.style.transform,"translate3d(0,3px,0)");
  history.move(-7);
  assert.equal(active.viewportY,19);
  assert.equal(layer.style.transform,"translate3d(0,-6px,0)");
  history.move(10);
  assert.equal(active.viewportY,20);
  history.move(400);
  assert.equal(active.viewportY,30);
  assert.equal(history.liveRemainder,0);
  assert.equal(layer.style.transform,"");
});

test("scroll across a row boundary stays monotonic until the renderer catches up", () => {
  const layer = {style:{}};
  const active = {viewportY:20, baseY:30};
  let render;
  const terminal = {buffer:{active},element:{querySelector:()=>layer},
    scrollLines(delta){active.viewportY+=delta;},scrollToLine(row){active.viewportY=row;},
    onRender(callback){render=callback;return {dispose(){render=null;}};}};
  const history = vm.runInNewContext(readFileSync(join(__dirname,"../static/terminal-history.js"),"utf8")
    + "\nTerminalHistory",{terminal, $:()=>layer});
  history.fingerScroll = true;
  const y = () => Number.parseFloat(layer.style.transform.split(",")[1]);
  history.move(-5);
  assert.equal(y(),5);
  history.move(-5);
  assert.equal(y(),10);
  history.move(-5);
  assert.equal(y(),15);
  render();
  assert.equal(y(),-1);
  assert.equal(render,null);
  history.archive = terminal;
  history.paint({layout:{rowHeight:16},position:18*16+10,left:4});
  assert.equal(y(),6);
  render();
  assert.equal(y(),-10);
  history.paint({layout:{rowHeight:16},position:17*16+10,left:4});
  history.cancelRowPaint();
  assert.equal(render,null);
});

test("switching scheme recolors live, background and archived terminals together", () => {
  const live = {options: {}}, background = {options: {}}, archive = {options: {}};
  const openSessions = new Map([[1, {terminal: live}], [2, {terminal: background}], [3, {}]]);
  const {setTerminalScheme, TerminalHistory, terminalAppearance} = vm.runInNewContext(
    readFileSync(join(__dirname, "../static/terminal-history.js"), "utf8") +
    "\n({setTerminalScheme, TerminalHistory, terminalAppearance})", {openSessions});
  TerminalHistory.archive = archive;
  for (const [mode, color] of [["dark", "#222427"], ["light", "#20242a"]]) {
    setTerminalScheme(mode);
    assert.equal(terminalAppearance.theme.background, color);
    for (const term of [live, background, archive]) assert.equal(term.options.theme, terminalAppearance.theme);
  }
});
