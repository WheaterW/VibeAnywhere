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
    internal readonly WebView2 Browser=new WebView2 { Dock=DockStyle.Fill };
    internal MainWindow Owner {get{return (MainWindow)FindForm();}}
    internal bool FocusMode,Busy,Online;
    internal string State="";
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
        Controls.Add(Browser);Controls.Add(progress);Controls.Add(retry);retry.BringToFront();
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
    internal void Report(string message,bool error) {
        if(closed || Owner==null)return;
        failed=error;
        State=Text+"   ·   "+message;
        retry.Text=Owner.L("重新连接","Reconnect");retry.Visible=error;
        notice.Text=message;
        notice.ForeColor=error?Color.Firebrick:Color.DimGray;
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
    internal async void Reload() {
        if(!Online||Busy||closed)return;
        if(!loaded){reloads++;crashes=0;Browser.CoreWebView2.Navigate(PageUrl());Report(ConnectedText(),false);return;}
        try {
            string result=await Browser.CoreWebView2.ExecuteScriptAsync("window.workspaceRefreshSnapshot?.(2097152)??null");
            if(closed)return;
            if(result=="\"unsaved\"" || result.Length>4194304) {MessageBox.Show(this,Owner.L("请先保存编辑内容。","Save your edits before reloading."));return;}
            snapshot=result=="null"?null:result;reloads++;loaded=false;Browser.Reload();
        } catch(Exception ex) {if(!closed)Report(ex.Message,true);}
    }
    void Loaded(object sender,CoreWebView2NavigationCompletedEventArgs e) {
        if(closed||!Online)return;
        if(!e.IsSuccess) {
            if(e.WebErrorStatus!=CoreWebView2WebErrorStatus.OperationCanceled) {loaded=false;Report(e.WebErrorStatus.ToString(),true);}
            return;
        }
        loaded=true;background=null;revision++;
        if(snapshot!=null){Script("void window.workspaceRestore?.("+snapshot+")");snapshot=null;}
        else if(Demo)Script("window.workspaceReady.then(()=>{if(!state.current&&state.catalog?.sessions.length)openTerminal(state.catalog.sessions[0],'local',false)})");
        FlushFiles();Owner.Broadcast();
    }
    string PageUrl() {
        var pref=Owner.Pref;
        string query="/?windows=1&nativeBrand=1&fileDownload=1&filePopout=1&label="+Uri.EscapeDataString(Text)+"&hostKey="+Uri.EscapeDataString(Name)+
            "&uiLang="+pref.Language+"&systemLang="+System.Globalization.CultureInfo.CurrentUICulture.Name;
        if(!String.IsNullOrEmpty(saved.Path))query+="&path="+Uri.EscapeDataString(saved.Path);
        var choices=pref.Hosts.Select(h=>new{key=h.Key,label=h.Value.Host}).Take(60);
        query+="&hostChoices="+Uri.EscapeDataString(Json(choices));
        if(pref.Display!=null && pref.Display.Length<4000)query+="&displaySettings="+Uri.EscapeDataString(pref.Display);
        return Origin+query;
    }
    internal bool CanUpgrade {get{return Online&&!Busy&&!Demo&&Remote.CanUpgrade(version);}}
    public async void Connect(bool interactive=true,Remote.StartupReview review=null) {
        if(closed||Busy)return;
        Busy=true;Online=false;retryAt=DateTime.MaxValue;
        try {
            if(saved==null)saved=Demo||sshPath!=null?new Preferences.Entry():Owner.Pref.Remember(Target);
            Report(Owner.L("正在检查工作台…","Checking workspace…"),false);
            if(tunnel!=null){tunnel.Dispose();rebuilds++;}
            Login login=null;
            if(!Demo) {
                if(resolved==null||interactive)resolved=sshPath==null?await Remote.Prepare(this,Target,lifetime.Token,interactive,review):Target;
                if(closed)return;
                tunnel=new Tunnel(sshPath);
                login=await tunnel.Open(resolved,port);
                version=login.version;
            }else version="0.2.0-beta.24";
            if(closed)return;
            if(!configured) {
                await Init(Browser,Origin,()=>Online&&!closed&&(Demo||tunnel.Alive));
                if(closed)return;
                await Bind(Browser,false);
                if(closed)return;
                Browser.CoreWebView2.NavigationCompleted+=Loaded;
                Browser.CoreWebView2.ProcessFailed+=(s,e)=>{
                    if(!closed&&e.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessExited)RecoverPage();
                };
                configured=true;
            }
            if(!Demo) {
                if(!tunnel.Alive)throw new IOException("SSH disconnected");
                AcceptLogin(login);
            }
            Online=true;
            if(loaded && Allowed(Browser.CoreWebView2.Source,Origin)){Script("void window.workspaceReconnected?.().catch(console.error)");FlushFiles();}
            else Browser.CoreWebView2.Navigate(PageUrl());
            failures=0;missed=0;waiting=false;
            Report(ConnectedText(),false);
        }catch(Exception ex) {
            if(closed)return;
            Online=false;
            if(tunnel!=null)tunnel.Dispose();
            resolved=null;
            var msg=ex is OperationCanceledException?Owner.L("连接超时","Timed out"):ex.Message;
            if(loaded && !(ex is InvalidDataException) && failures<5) {
                int delay=2<<failures++;retryAt=DateTime.UtcNow.AddSeconds(delay);msg=delay+"s · "+msg;
            }
            Report(msg,true);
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
