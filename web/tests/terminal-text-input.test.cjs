const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("node:vm");

const app = readFileSync(join(__dirname, "../static/app.js"), "utf8");
const bind = app.slice(app.indexOf("function bindTerminalTextInput("), app.indexOf("function inputBytes("));

function setup(displayClient) {
  const field = {value:"", style:{}, setSelectionRange() {}};
  const listeners = [];
  const output = [];
  const root = {querySelector: () => null};
  for (const node of [root,field]) node.addEventListener = (type,fn) => listeners.push({type,fn,node});
  let onKey;
  const term = {textarea:field,element:root,input: text => output.push(text),onKey: fn => {onKey=fn;}};
  vm.runInNewContext(bind + "\nbindTerminalTextInput(term)", {displayClient, term, clearTimeout, setTimeout});
  const emit = (type,data,extra={}) => {
    let stopped = false;
    const event = {target: field,data,cancelable:true,inputType:"insertText",...extra,
      stopPropagation(){stopped=true;},stopImmediatePropagation(){stopped=event.immediate=true;},
      preventDefault(){event.defaultPrevented=true;}};
    for (const node of [root,field]) {
      for (const l of listeners) {
        if (l.node===node && l.type===type && !event.immediate) l.fn(event);
      }
      if (stopped) break;
    }
    return stopped;
  };
  return {output, emit, onKey, field};
}

for (const client of ["mac","windows"]) {
  test(client + " commits consecutive compositions before Enter and ignores trailing echoes", () => {
    const {emit,output} = setup(client);
    for (const text of ["中文","测试","测试",""]) {
      assert.ok(emit("keydown",null,{keyCode:229}));
      assert.ok(emit("compositionstart",""));
      emit("compositionupdate","preedit");
      assert.ok(emit("input","preedit",{isComposing:true}));
      emit("compositionend",text);
      if (text) {
        assert.ok(emit("beforeinput",text));
        assert.ok(emit("input",text));
      }
    }
    assert.equal(emit("keydown",null,{keyCode:13}),false);
    assert.deepEqual(output,["中文","测试","测试"]);
  });
  test(client + " keeps fast ASCII input in order without resending handled keys or paste", () => {
    const {emit,output,onKey,field} = setup(client);
    for (const c of "hello") {
      emit("keydown",null,{keyCode:229});
      emit("beforeinput",c);
    }
    emit("keydown",null,{keyCode:65});
    onKey({key:"a",domEvent:{type:"keydown"}});
    emit("beforeinput","a");
    emit("keyup");
    emit("beforeinput","abc",{cancelable:false});
    field.value="abc";
    assert.ok(emit("input","abc"));
    assert.equal(field.value,"");
    emit("input","🙂");
    emit("beforeinput","paste",{inputType:"insertFromPaste"});
    assert.equal(output.join(""),"helloabc🙂");
  });
}

test("phone IME composition stays with xterm", () => {
  const {emit,output} = setup("android");
  assert.equal(emit("keydown",null,{keyCode:229}),false);
  assert.equal(emit("compositionstart",""),false);
  emit("beforeinput","你");
  emit("compositionend","你");
  assert.deepEqual(output,[]);
});
