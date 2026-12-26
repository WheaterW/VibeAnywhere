const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");
const read = file => readFileSync(join(__dirname,"../static",file+".js"),"utf8");
const app=read("app");
const code=app.slice(app.indexOf("function codexSideState("),app.indexOf("function showTerminalShift("))+
  read("side-chat")+"\n({SideChat,sideFrame})";
const samples = {
  codex:["› Ask Codex to do anything","Side from main thread · Ctrl+C to return"],
  claude:["/btw side question","answer","c copy · f fork · esc close"],
  agy:["│ /btw side question","answer","Tab to expand · esc to dismiss","────","> ","────"],
};
function fixture(kind) {
  let lines=[],empty=true;
  const output=[], timers=new Map(), nodes={};
  const $=id=>nodes[id]??={value:"",focus(){}};
  const socket={readyState:1},view={mode:"chat",socket},session={kind,attached:true,token:"original"};
  const keys={Escape:"esc",CtrlC:"ctrlC",Enter:"enter"};
  const buffer={cursorY:1,baseY:0,cursorX:0,getLine(i){return {translateToString:(_,a,b)=>lines[i].slice(a,b)};}};
  const env={activeView:view, state:{current:session}, terminal:{buffer:{active:buffer}},socket,WebSocket:{OPEN:1},
    keys,$,Approval:{},setTimeout(fn,delay){timers.set(delay,fn);return delay;},clearTimeout(k){timers.delete(k);},
    inputBytes(s){output.push(s);return true;},emptyNativePrompt:()=>empty,waitingForAgy:()=>false,waitingForCodex:()=>false,
    terminalScreen:()=>lines,terminalInputDivider:/^─{4,}$/,terminalPromptNeedsAttention:()=>false,
    claudeComposer:()=>({text:lines[1]?.slice(2)}),agentMenu:()=>null,readTerminalApproval:()=>null,
    displayMode(mode){view.mode=mode;},setTerminalControl(){},resizeDraft(){},notice(){},updateConnectionControls(){},
  };
  const {SideChat:side,sideFrame}=vm.runInNewContext(code,env);
  const frame=(rows,blank=true)=>{lines=rows;empty=blank;buffer.cursorX=lines[1]?.length;side.observe(rows);};
  const echo=["────",(kind==="codex"?"› ":"> ")+"/btw check","────"];
  $("message").value="main draft";
  view.sideDraft="check";
  return {side,sideFrame,env,view,session,frame,output,timers,$,echo};
}
for (const kind of Object.keys(samples)) {
  test(kind+" opens a side chat without touching the main draft, sends one exit only on a verified frame",()=>{
    const {side,view,frame,output,timers,$,echo}=fixture(kind);
    side.open();
    side.send();
    assert.equal(output.length,1);
    frame([echo[0],echo[1]+" unrelated",echo[2]],false);
    assert.equal(output.length,1);
    frame(echo,false);
    frame(echo,false);
    assert.equal(output.length,2);
    assert.equal(output[1],"enter");
    frame(samples[kind]);
    assert.equal(view.sideChat.phase,"active");
    assert.equal(view.mode,"chat");
    assert.equal($("side-content").hidden,false);
    side.leave();side.leave();
    assert.deepEqual(output.slice(2),[kind==="codex"?"ctrlC":"esc"]);
    frame(["────",kind==="codex"?"› ":"> ","────"]);
    timers.get(220)();
    assert.equal(view.mode,"chat");
    assert.equal(view.sideChat,null);
    assert.equal($("message").value,"main draft");
  });
}
test("side exit never interrupts a main task or an approval",()=>{
  for (const kind of Object.keys(samples)) {
    const {side,frame,output,env}=fixture(kind);
    frame(samples[kind]);
    env.Approval.current={};
    side.leave();
    env.Approval.current=null;
    frame(["Working · esc to interrupt","› "],false);
    side.leave();
    assert.deepEqual(output,[]);
  }
});
test("a suspended or expired command cannot submit a late echo",()=>{
  for (const mode of ["timer","switch","socket"]) {
    const {side,env,view,frame,echo,timers,output}=fixture("agy");
    side.open();
    side.send();
    if (mode==="timer") timers.get(6500)();
    if (mode==="switch") side.suspend(view);
    if (mode==="socket") env.socket=view.socket={readyState:1};
    frame(echo,false);
    assert.deepEqual(output,["/btw check"]);
  }
});
test("Codex follow-ups stay in the side editor and cannot be sent after it closes",()=>{
  const {side,frame,view,output,$}=fixture("codex");
  frame(samples.codex);
  $("side-question").value="follow";
  side.send();
  frame(["────","› follow","────"],false);
  assert.equal(output.length,1);
  frame(["────","› follow",samples.codex[1]],false);
  assert.equal(output.at(-1),"enter");
  assert.equal(view.mode,"chat");
});

test("AGY mirrors only the side block and follows the current navigation hints",()=>{
  const {env,side,view,frame,$,output}=fixture("agy");
  Object.assign(env.keys,{Left:"left",Right:"right",Tab:"tab"});
  frame(["main response","┃ /btw 你好","┃","┃   你好！这是支线问答。","┃ Tab to expand · ←/→ to navigate · Enter/Esc to dismiss","────","> ","────","? for shortcuts"]);
  assert.equal($("side-prompt").textContent,"你好");
  assert.equal($("side-answer").textContent,"你好！这是支线问答。");
  side.navigate("Left"); side.navigate("Tab");
  assert.deepEqual(output,["left","tab"]);
  frame(["┃ /btw 其他","┃ 另一条","┃ Tab to collapse · Enter/Esc to dismiss","────","> ","────"]);
  assert.equal($("side-answer").textContent,"另一条");
  side.navigate("Right");
  side.leave();
  assert.deepEqual(output,["left","tab","esc"]);
  assert.equal(view.mode,"chat");
});

test("AGY model autocomplete cannot activate an earlier side question",()=>{
  const f=fixture("agy");
  f.frame(["┃ /btw earlier","────","> /model","────","> /model Set a model","esc to cancel"]);
  assert.equal(f.view.sideChat,undefined);
});

test("Codex preserves prior side turns while the new reply is redrawn, and clears them on exit",()=>{
  const {side,view,frame,$,timers}=fixture("codex");
  frame(["› first","• reply one",...samples.codex]);
  $("side-question").value="second";
  side.send();
  frame(["────","› second",samples.codex[1]],false);
  frame(["› second","• reply two","• details",...samples.codex]);
  assert.equal($("side-history").textContent,"first\nreply one");
  assert.equal($("side-answer").textContent,"reply two\n• details");
  frame(samples.codex);
  assert.equal($("side-answer").textContent,"reply two\n• details");
  side.leave();
  frame(["› main"]);
  timers.get(220)();
  assert.equal(view.sideChat,null);
  assert.equal($("side-history").textContent,"");
  assert.equal($("side-answer").textContent,"");
});

test("Codex and Claude keep the main response and exit hints out of the side answer",()=>{
  for (const kind of ["codex","claude"]) {
    const {frame,$}=fixture(kind);
    frame(["• earlier answer",...(kind==="codex" ?
      ["› check","• side reply","second line",...samples.codex] :
      ["│ /btw check","│ ⎿  side reply","│ second line","│ c copy · f fork · esc close"])]);
    assert.equal($("side-prompt").textContent,"check");
    assert.equal($("side-answer").textContent,"side reply\nsecond line");
  }
});
