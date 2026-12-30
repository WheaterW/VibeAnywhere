using System;
using System.IO;
using System.Drawing;
using System.Linq;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed partial class Workspace : TabPage {
    internal readonly Profile Target;
    internal WebView2 Browser {get;private set;}
    internal MainWindow Owner {get{return (MainWindow)FindForm();}}
    internal bool FocusMode,Busy,Online;
    internal string SidebarState;
    internal string State="";
    string pageVersion;
    internal Color StatusColor=Color.DimGray;
    internal bool Demo {get{return sample!=0;}}
    internal readonly List<Dictionary<string,object>> Reported=new List<Dictionary<string,object>>();
    readonly int sample,port=Tunnel.FreePort();
    readonly string sshPath;
    readonly Timer timer=new Timer{Interval=1000};
    readonly System.Threading.CancellationTokenSource lifetime=new System.Threading.CancellationTokenSource();
    readonly Panel progress=new Panel {Dock=DockStyle.Top,AutoScroll=true,Visible=false};
    readonly Button retry=new Button{AutoSize=true,Padding=new Padding(12,6,12,6),Visible=false};
    readonly Label notice=new Label{Visible=false,TextAlign=ContentAlignment.MiddleCenter,UseMnemonic=false,AutoEllipsis=true};
    string Origin {get{return "http://127.0.0.1:"+port;}}
    string version,snapshot;
    bool closed,loaded,configured;
    int failures,rebuilds,reloads;
    DateTime renew,retryAt=DateTime.MaxValue;
    Tunnel tunnel;
    Profile resolved;
    Preferences.Entry saved;
    public Workspace(Profile target,string executable=null,int demo=0) {
        Target=target;sshPath=executable;sample=demo;
        Text=target.Destination+(target.SshPort==0?"":":"+target.SshPort);
        Name=Demo?"offline-"+demo:target.Key;
        BackColor=Color.White;
        ReplaceBrowser();Controls.Add(progress);Controls.Add(retry);retry.BringToFront();
        Controls.Add(notice);notice.BringToFront();
        notice.Click+=delegate{Info();};
        retry.Click+=delegate{failures=0;Connect();};
        Resize+=delegate{PositionNotice();};
        timer.Tick+=delegate{Tick();};
        if(!Demo)WatchNetwork(true);
        timer.Start();
    }
    bool failed;
    void PositionNotice() {
        int margin=MainWindow.Px(20,DeviceDpi);
        int width=Math.Max(1,Math.Min(MainWindow.Px(620,DeviceDpi),Width-2*margin));
        int height=Math.Max(1,Math.Min(Height/2,notice.GetPreferredSize(new Size(width,0)).Height+margin));
        int y=Math.Max(0,(Height-height-(failed?retry.Height+margin:0))/2);
        notice.Bounds=new Rectangle((Width-width)/2,y,width,height);
        retry.Location=new Point((Width-retry.Width)/2,loaded?margin:y+height);
        LayoutTransfers();
    }
    internal void Localize() {
        retry.Text=Owner.L("重新连接","Reconnect");
        if(Online&&!failed)State=Text+"   ·   "+ConnectedText();
        PositionNotice();
    }
    string ConnectedText() {
        return Demo?Owner.L("离线演示 · 只读","Offline · read only"):Owner.L("已连接  ","Connected  ")+version;
    }
    internal void Report(string message,bool error,Color? color=null) {
        if(closed || Owner==null)return;
        failed=error;
        State=Text+"   ·   "+message;
        retry.Text=Owner.L("重新连接","Reconnect");retry.Visible=error;
        notice.Text=message;
        StatusColor=color??(error?Color.Firebrick:Online&&!Demo?Color.SeaGreen:Busy?Color.DarkGoldenrod:Color.DimGray);
        notice.ForeColor=StatusColor;
        notice.Visible=!loaded && (error || !Online);
        PositionNotice();
        if(Owner.Active==this)Owner.UpdateBar();
    }
    internal async void Script(string script) {
        if(!Online||closed||!configured||!Allowed(Browser.Source==null?"":Browser.Source.AbsoluteUri,Origin))return;
        try{await Browser.CoreWebView2.ExecuteScriptAsync(script);}catch(Exception){}
    }
    internal async void Info() {
        var stats=Owner.L("暂无记录","None");
        if(loaded)try{
            var raw=await Browser.CoreWebView2.ExecuteScriptAsync("window.workspaceRecoveryStats?.()");
            var values=Preferences.Json.Deserialize<Dictionary<string,int>>(raw);
            if(values!=null && values["count"]>0)stats=String.Format(Owner.L("{0} 次，最近 {1} ms，最长 {2} ms","{0} times, last {1} ms, max {2} ms"),values["count"],values["lastMs"],values["maxMs"]);
        }catch(Exception){}
        if(closed)return;
        var message=State+"\n\n"+(resolved??Target).Key+"\n"+Origin+"\n"+Owner.L("网络接口  ","Network  ")+NetworkName()+
            "\n"+Owner.L("上次验证  ","Last verified  ")+(verified==DateTime.MinValue?"—":verified.ToLocalTime().ToString("G"))+
            "\n"+Owner.L("隧道重建 / 页面刷新  ","Tunnel rebuilds / page reloads  ")+rebuilds+" / "+reloads+
            "\n"+Owner.L("终端恢复  ","Terminal recovery  ")+stats+"\nDPI  "+DeviceDpi+"  ·  "+Math.Round(DeviceDpi*100.0/96)+"%";
        if(!Demo && Online) {
            if(MessageBox.Show(this,message+"\n\n"+Owner.L("现在检查并恢复连接？","Check and recover now?"),"Vibe Anywhere",MessageBoxButtons.YesNo)==DialogResult.Yes)CheckConnection(true);
        } else MessageBox.Show(this,message,"Vibe Anywhere");
    }
    internal async Task<bool> ConfirmDisconnect() {
        if(!loaded || !configured)return true;
        try {
            var check=Browser.CoreWebView2.ExecuteScriptAsync(@"(()=>{
                if(window.workspaceHasUnsavedInput)return window.workspaceHasUnsavedInput();
                const s=window.workspaceSnapshot?.();
                return s?!!(s.editor||s.draft||s.tabs?.some(t=>t.draft||t.receipt||t.unconfirmed)):null;
            })()");
            if(await Task.WhenAny(check,Task.Delay(2000))==check && await check=="false")return true;
        } catch(Exception) {}
        return !closed && Owner!=null && MessageBox.Show(Owner,Text+"\n"+Owner.L(
            "断开后，未发送的消息和未保存的修改可能丢失。仍要断开吗？",
            "Unsent messages and unsaved edits may be lost. Disconnect anyway?"),
            "Vibe Anywhere",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)==DialogResult.Yes;
    }
    internal async void Reload() {
        if(!Online||Busy||closed)return;
        await ReloadWithSnapshot();
    }
    async Task ReloadWithSnapshot() {
        if(!loaded){reloads++;crashes=0;Browser.CoreWebView2.Navigate(PageUrl());Report(ConnectedText(),false);return;}
        try {
            string result=await Browser.CoreWebView2.ExecuteScriptAsync("window.workspaceRefreshSnapshot?.(2097152)??null");
            if(closed)return;
            if(result=="\"unsaved\"" || result.Length>4194304 || (pageVersion!=version && !result.StartsWith("{"))) {
                MessageBox.Show(this,Owner.L("请先保存编辑内容，再刷新工作台。","Save your edits, then refresh the workspace."));return;
            }
            snapshot=result=="null"?null:result;reloads++;loaded=false;Browser.Reload();
        } catch(Exception ex) {if(!closed)Report(ex.Message,true);}
    }
    void Loaded(object sender,CoreWebView2NavigationCompletedEventArgs e) {
        if(closed||!Online)return;
        if(!e.IsSuccess) {
            if(e.WebErrorStatus!=CoreWebView2WebErrorStatus.OperationCanceled) {loaded=false;Report(e.WebErrorStatus.ToString(),true);}
            return;
        }
        loaded=true;pageVersion=version;background=null;revision++;
        if(snapshot!=null){Script("void window.workspaceRestore?.("+snapshot+")");snapshot=null;}
        else if(Demo)Script("window.workspaceReady.then(()=>{if(!state.current&&state.catalog?.sessions.length)openTerminal(state.catalog.sessions[0],'local',false)})");
        FlushFiles();Owner.Broadcast();
    }
    long tunnelMs = -1;
    string PageUrl() {
        var pref=Owner.Pref;
        string query="/?windows=1&nativeBrand=1&fileDownload=1&filePopout=1&label="+Uri.EscapeDataString(Text)+"&hostKey="+Uri.EscapeDataString(Name)+
            "&uiLang="+pref.Language+"&systemLang="+System.Globalization.CultureInfo.CurrentUICulture.Name;
        if(tunnelMs>=0){query+="&tunnelMs="+tunnelMs;tunnelMs=-1;}
        if(!String.IsNullOrEmpty(saved.Path))query+="&path="+Uri.EscapeDataString(saved.Path);
        var choices=pref.Hosts.Select(h=>new{key=h.Key,label=h.Value.Host}).Take(60);
        query+="&hostChoices="+Uri.EscapeDataString(Json(choices));
        if(pref.Display!=null && pref.Display.Length<4000)query+="&displaySettings="+Uri.EscapeDataString(pref.Display);
        return Origin+query;
    }
    bool inspecting;
    internal bool CanInspectWorkspace {get{return Online&&!Busy&&!Demo&&!inspecting&&sshPath==null;}}
    internal async void InspectWorkspace() {
        if(!CanInspectWorkspace)return;
        var owner=Owner;
        var connection=tunnel;
        inspecting=true;
        owner.UpdateBar();
        try {
            var report=await Remote.Probe(Target,lifetime.Token);
            if(closed||Owner!=owner||owner.Active!=this||connection!=tunnel||Busy||!Online)return;
            if(report==null||!Remote.Healthy(report)||resolved==null||report.port!=resolved.ServicePort)
                throw new IOException(owner.L("无法验证当前连接的工作台，请重新连接后再检查。","Could not verify the connected workspace. Reconnect and try again."));
            string message=owner.L("远端版本    ","Remote version    ")+report.version+"\n"+owner.L("本机内置    ","Bundled version    ")+Remote.Release;
            if(Remote.Offer(report,true))
                message+="\n\n"+owner.L("可从菜单选择「升级远端工作台…」。更新前请先保存修改。","Choose Upgrade remote workspace… from the menu. Save your edits first.");
            MessageBox.Show(owner,message,owner.L("远程工作台","Remote workspace")+" · "+Text);
        } catch(Exception ex) {
            if(!closed&&Owner==owner&&owner.Active==this&&connection==tunnel)
                MessageBox.Show(owner,ex.Message,owner.L("无法查询工作台版本","Could not check the remote workspace version"));
        } finally {
            inspecting=false;
            if(!closed&&Owner!=null)Owner.UpdateBar();
        }
    }
    internal bool CanUpgrade {get{return Online&&!Busy&&!Demo&&Remote.CanUpgrade(version);}}
    public async void Connect(bool interactive=true,Remote.StartupReview review=null) {
        if(closed||Busy)return;
        Busy=true;Online=false;retryAt=DateTime.MaxValue;
        try {
            if(!configured)CheckBrowserFolder(BrowserFolder);
            if(saved==null)saved=Demo||sshPath!=null?new Preferences.Entry():Owner.Pref.Remember(Target);
            Report(loaded?Owner.L("自动重连中","Reconnecting"):Owner.L("连接中","Connecting"),false);
            if(tunnel!=null){tunnel.Dispose();rebuilds++;}
            Login login=null;
            if(!Demo) {
                if(resolved==null||interactive)resolved=sshPath==null?await Remote.Prepare(this,Target,lifetime.Token,interactive,review):Target;
                if(closed)return;
                tunnel=new Tunnel(sshPath);
                var started=System.Diagnostics.Stopwatch.StartNew();
                login=await tunnel.Open(resolved,port);
                tunnelMs=started.ElapsedMilliseconds;
                version=login.version;
            }else version=Remote.Release;
            if(closed)return;
            if(!configured)await ConfigureBrowser();
            if(closed)return;
            if(!Demo) {
                if(!tunnel.Alive)throw new IOException("SSH disconnected");
                AcceptLogin(login);
            }
            Online=true;
            bool reuse=loaded && Allowed(Browser.CoreWebView2.Source,Origin);
            bool changed=reuse && pageVersion!=version;
            if(!reuse)Browser.CoreWebView2.Navigate(PageUrl());
            else if(!changed){Script("void window.workspaceReconnected?.().catch(console.error)");FlushFiles();}
            failures=0;missed=0;waiting=false;
            Report(ConnectedText(),false);
            if(changed)await ReloadWithSnapshot();
        }catch(Exception ex) {
            if(closed)return;
            if(review!=null)review.Failed(this);
            Online=false;
            if(tunnel!=null)tunnel.Dispose();
            resolved=null;
            var msg=ex is OperationCanceledException?Owner.L("连接超时","Timed out"):ex.Message;
            if(loaded && !(ex is InvalidDataException) && failures<5) {
                int delay=2<<failures++;retryAt=DateTime.UtcNow.AddSeconds(delay);msg=delay+"s · "+msg;
            }
            if(retryAt!=DateTime.MaxValue)
                Report(Owner.L("自动重连中","Reconnecting")+" · "+msg,false,Color.DarkGoldenrod);
            else Report((loaded?Owner.L("重连失败","Reconnect failed"):Owner.L("连接失败","Connection failed"))+" · "+msg,true);
        }finally{Busy=false;if(!closed && Owner!=null && Owner.Active==this)Owner.UpdateBar();}
    }
    protected override void Dispose(bool disposing) {
        if(disposing&&!closed) {
            closed=true;Online=false;lifetime.Cancel();timer.Dispose();
            if(!Demo)WatchNetwork(false);
            if(tunnel!=null)tunnel.Dispose();
            foreach(var cancel in transfers.Values.ToArray())cancel();
            foreach(var f in previews.ToArray())f.Close();
        }
        base.Dispose(disposing);
    }
}
