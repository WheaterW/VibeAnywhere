const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const vm = require("./workspace-vm.cjs");
const read = file => readFileSync(join(__dirname,"../static",file+".js"),"utf8");
const app=read("app");
const code=app.slice(app.indexOf("function codexSideState("),app.indexOf("function showTerminalShift("))+
  read("conversation")+"\n"+read("side-chat")+"\n({SideChat,sideFrame,Conversation})";
const samples = {
  codex:["› Ask Codex to do anything","Side from main thread · Ctrl+C to return"],
  claude:["/btw side question","answer","c copy · f fork · esc close"],
  agy:["│ /btw side question","answer","Tab to expand · esc to dismiss","────","> ","────"],
};
function fixture(kind) {
  let lines=[],empty=true;
  const output=[], timers=new Map(), nodes={};
  const element=(tag,cls,text="")=>({value:"",textContent:text,focus(){},classList:{toggle(){}},
    replaceChildren(){this.textContent="";},append(...children){this.textContent+=children.map(n=>n.textContent).join("\n");}});
  const $=id=>nodes[id]??=element();
  const socket={readyState:1},view={mode:"chat",socket},session={kind,attached:true,token:"original"};
  const keys={Escape:"esc",CtrlC:"ctrlC",CtrlD:"ctrlD",Enter:"enter"};
  const buffer={cursorY:1,baseY:0,cursorX:0,getLine(i){return {getCell:()=>null,translateToString:(_,a,b)=>lines[i].slice(a,b)};}};
  const env={activeView:view, state:{current:session}, terminal:{buffer:{active:buffer}},socket,WebSocket:{OPEN:1},
    keys,$,element,Approval:{},setTimeout(fn,delay){timers.set(delay,fn);return delay;},clearTimeout(k){timers.delete(k);},
    inputBytes(s){output.push(s);return true;},emptyNativePrompt:()=>empty,waitingForAgy:()=>false,waitingForCodex:()=>false,
    terminalScreen:()=>lines,terminalInputDivider:/^─{4,}$/,terminalPromptNeedsAttention:()=>false,
    claudeComposer:()=>({text:lines[1]?.slice(2)}),agentMenu:()=>null,readTerminalApproval:()=>null,
    displayMode(mode){view.mode=mode;},setTerminalControl(){},resizeDraft(){},notice(){},updateConnectionControls(){},
  };
  const {SideChat:side,sideFrame,Conversation}=vm.runInNewContext(code,env);
  const renders=[];
  Conversation.formatReply=(node,text)=>{renders.push(text); node.textContent=text;};
  const frame=(rows,blank=true)=>{lines=rows;empty=blank;buffer.cursorX=lines[1]?.length;side.observe(rows);};
  const echo=["────",(kind==="codex"?"› ":"> ")+"/btw check","────"];
  $("message").value="main draft";
  view.sideDraft="check";
  return {side,sideFrame,renders,env,view,session,frame,output,timers,$,echo};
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

test("Codex exits only with the binding in the current side footer",()=>{
  for(const [hint,key] of [["^c to close","ctrlC"],["^D to return","ctrlD"],["ctrl+d to close","ctrlD"],
      ["Ctrl-C to archive","ctrlC"],["^c to interrupt",""],["^c to close · ^d to return",""],["",""]]) {
    const {side,frame,output}=fixture("codex");
    frame(["› check","• Examples: Ctrl+D to return","Worked for 40s • 4:19 PM","› Ask a follow-up question",
      "← for agents · Side 1/1 from main thread · ^/ to cycle ·",hint+"    ⚠ 1 warning · f2 to view"]);
    side.leave();
    side.leave();
    assert.deepEqual(output,key?[key]:[],hint);
  }
  const {side,frame,output,env}=fixture("codex");
  frame(samples.codex);
  env.terminalScreen=()=>["Side from main thread · ^c to close","› main","model"];
  side.leave();
  assert.deepEqual(output,[]);
});

test("all providers send only the reply to the Markdown renderer and skip identical paints",()=>{
  for (const kind of Object.keys(samples)) {
    const {side,frame,renders,$}=fixture(kind);
    const reply="### Status\n\n**ready**";
    const lines=kind==="codex"?["› **question**","• ### Status","","  **ready**","","Worked for 40s • 4:19 PM",...samples.codex]:
      ["/btw **question**","### Status","","**ready**","esc to dismiss"];
    frame(lines);
    side.render();
    assert.equal($("side-prompt").textContent,"**question**");
    assert.deepEqual(renders,[reply]);
  }
});

test("Codex side chat retains a table and the previous formatted turn across follow-ups",()=>{
  const {frame,side,$,renders}=fixture("codex");
  frame(["› first","• status","","   Name    Count","  ━━━━━━  ━━━━━━━","   OK          3",...samples.codex]);
  const answer="status\n\n| Name | Count |\n| --- | --- |\n| OK | 3 |";
  assert.equal($("side-answer").textContent,answer);
  $("side-question").value="more";
  side.send();
  frame(["────","› more",samples.codex[1]],false);
  frame(["› more","• **done**",...samples.codex]);
  assert.equal($("side-history").textContent,"first\n"+answer);
  assert.deepEqual(renders,[answer,answer,"**done**"]);
});

test("AGY and Claude restore terminal tables inside a side panel",()=>{
  for(const kind of ["agy","claude"]) {
    const {frame,renders}=fixture(kind);
    frame(["┃ /btw check","┃ ┌───┬───┐","┃ │ a │ b │","┃ ├───┼───┤","┃ │ 1 │ 2 │","┃ └───┴───┘","┃ Esc to close"]);
    assert.deepEqual(renders,["| a | b |\n| --- | --- |\n| 1 | 2 |"]);
  }
});

test("Codex preserves the start of a long side reply when the bullet scrolls away",()=>{
  const {frame,$}=fixture("codex");
  const overlap="This paragraph remains visible across both terminal frames.";
  frame(["› first","• ### Intro","", "  "+overlap, "◦ Working (2s • esc to interrupt)",...samples.codex]);
  frame(["  "+overlap, "", "  **Conclusion**", "Worked for 4s • 4:19 PM",...samples.codex]);
  assert.equal($("side-prompt").textContent,"first");
  assert.equal($("side-answer").textContent,"### Intro\n\n"+overlap+"\n\n**Conclusion**");
});

test("Codex rechecks the side exit key after a redraw",()=>{
  const {frame,env,side,output}=fixture("codex");
  frame(samples.codex);
  env.terminalScreen=()=>["› Ask a follow-up question","Side 1/1 from main thread · ^d to close"];
  side.leave();
  assert.deepEqual(output,[]);
});

const sideId="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const footer=["Worked for 1m 19s • 2:56 PM","› Ask a follow-up question",
  sideId+" · GPT","← for agents · Side 1/1 from main thread · ^c to close"];

test("short overlapping Codex lists do not replace the beginning with the last bullet",()=>{
  const {frame,$}=fixture("codex");
  frame(["› 进度","• ### 一","  进度正常",...samples.codex]);
  frame(["  进度正常","  • 第一点","  • 第二点",...samples.codex]);
  frame(["  • 第二点","  • 最后一点","  到这里结束",...footer]);
  assert.equal($("side-answer").textContent,"### 一\n进度正常\n• 第一点\n• 第二点\n• 最后一点\n到这里结束");
});

test("only scroll back to the current question, never into the previous reply",()=>{
  const {frame,env,$,side}=fixture("codex");
  const visible=["  ### 三","  • 列表","  最后一段",...footer];
  const before=["› old","• main","› /btw check","• ### 一","  ### 二"];
  const b=env.terminal.buffer.active;
  side.create("waiting").question="check";
  b.baseY=before.length;
  b.getLine=i=>({getCell:()=>null,translateToString:()=>before.concat(visible)[i]});
  frame(visible);
  assert.equal($("side-answer").textContent,"### 一\n### 二\n### 三\n• 列表\n最后一段");
});

test("a clipped reply recovers only the matching side thread and ignores late responses",async()=>{
  for(const mode of ["correct","different","switch","follow","main","missing","wrong question"]) {
    const {frame,env,session,$,side,timers,view}=fixture("codex");
    const last="这是用来区分测试数据的最后一行，当前侧聊回复已经到达结尾的标记";
    const visible=["  ### 三","  • 前项","  • 后项","  "+last,...footer];
    session.id=mode==="main"?sideId:"main";
    side.create("waiting").question="check";
    let count=0;
    env.api=async(url,{params})=>{
      assert.equal(url,"/api/history");
      assert.equal(params.id,sideId);
      assert.equal(params.token,undefined);
      assert.equal(params.tail,1);
      count++;
      if(mode==="missing") throw Error("no log");
      return {id:sideId,messages:[{role:"assistant",text:"earlier"},
        {role:"user",text:mode==="wrong question"?"other":"check"},
        {role:"assistant",text:"完整回答\n"+(mode==="different"?"其他内容":last)}]};
    };
    frame(visible);
    const pending=timers.get(250)?.();
    if(mode==="switch")side.suspend(view);
    if(mode==="follow"){ $("side-question").value="next";side.send(); }
    await pending;
    if(mode==="correct")frame(visible);
    assert.equal(count,mode==="main"?0:1);
    assert.equal($("side-answer").textContent,mode==="correct"?"完整回答\n"+last:"### 三\n• 前项\n• 后项\n"+last,mode);
  }
});

test("a final redraw with no overlap checks the actual screen ending",async()=>{
  const {frame,env,$,timers}=fixture("codex");
  const last="检测一次性跳过了屏幕中间的很多行之后依旧能拿到这段长文的最后一行";
  const answer="开头\\n中间段落\\n"+last;
  env.api=async()=>({id:sideId,messages:[{role:"user",text:"check"},{role:"assistant",text:answer}]});
  frame(["› check","• 开头",...samples.codex]);
  frame(["  "+last,...footer]);
  await timers.get(250)();
  assert.equal($("side-answer").textContent,answer);
});

test("side scroll buttons and streaming follow only the side pane",()=>{
  const {frame,$,side}=fixture("codex");
  const pane=$("side-content");
  Object.assign(pane,{scrollTop:0,scrollHeight:100,clientHeight:100});
  frame(["› check","• short",...samples.codex]);
  assert.equal($("side-jumps").hidden,true);
  Object.assign(pane,{scrollTop:40,scrollHeight:450});
  frame(["› check","• longer",...samples.codex]);
  assert.equal(pane.scrollTop,40);
  assert.equal($("side-jumps").hidden,false);
  pane.scrollTop=350;side.updateScroll();
  assert.equal($("side-end").disabled,true);
  pane.scrollTop=0;side.updateScroll();
  assert.equal($("side-start").disabled,true);
});

test("Codex side answers skip running commands and their wrapped arguments",()=>{
  const {frame,renders}=fixture("codex");
  const tool=["• Running cd work; python3 job.py", "  14"];
  frame(["› check",...tool,"◦ Working (1s • esc to interrupt)",...samples.codex]);
  assert.ok(!renders.some(text=>text.includes("job.py")));
  frame(["› check",...tool,"• 已核对。",...samples.codex]);
  assert.equal(renders.at(-1),"已核对。");
});

test("Codex compaction preserves the side reply when an old table is repainted", () => {
  const {frame,$}=fixture("codex");
  frame(["› question","• Current reply.",...samples.codex]);
  frame(["   Id      Value","  ━━━━━━  ━━━━━━━","   01      old","",
    "◦ Compacting context (6s • esc to interrupt)","  └ Making room to continue.",...samples.codex]);
  assert.equal($("side-answer").textContent,"Current reply.");
});
