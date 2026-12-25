using System;
using System.IO;
using System.Drawing;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed partial class Workspace {
    Form PanelFor(WebView2 view,string title) {
        var f=new Form {Text=title,StartPosition=FormStartPosition.CenterParent,Size=MainWindow.InitialSize(Screen.FromControl(this).WorkingArea,DeviceDpi)};
        view.Dock=DockStyle.Fill;f.Controls.Add(view);previews.Add(f);
        f.FormClosed+=delegate{previews.Remove(f);};
        f.Show(Owner);return f;
    }
    async void Popup(WebView2 source,CoreWebView2NewWindowRequestedEventArgs e,bool nested) {
        e.Handled=true;
        if(!Online||nested||!Trusted(e.Uri,Origin)||!new Uri(e.Uri).Query.Contains("previewWindow=1"))return;
        using(var deferral=e.GetDeferral()) {
            var view=new WebView2();
            var form=PanelFor(view,"Vibe Anywhere · "+Text);
            try {
                var env=source.CoreWebView2.Environment;
                var opts=env.CreateCoreWebView2ControllerOptions();
                opts.ProfileName=source.CoreWebView2.Profile.ProfileName;opts.IsInPrivateModeEnabled=true;
                await view.EnsureCoreWebView2Async(env,opts);
                Protect(view,Origin,()=>Online&&!closed&&(Demo||tunnel.Alive));
                await Bind(view,true);
                if(!closed&&!view.IsDisposed)e.NewWindow=view.CoreWebView2;
            }catch(Exception ex){form.Close();if(!closed)MessageBox.Show(this,ex.Message);}
        }
    }
    async void Preview(string html,bool external) {
        if(html==null || html.Length>33554432 || closed)return;
        if(external) {
            if(MessageBox.Show(this,Owner.L("用默认浏览器打开本地 HTML？脚本将可访问网络。","Open local HTML in your browser? Scripts can access the network."),"Vibe Anywhere",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            try {
                string file=Path.Combine(Path.GetTempPath(),"vibe-"+Guid.NewGuid().ToString("N")+".html");
                File.WriteAllText(file,html,System.Text.Encoding.UTF8);
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(file){UseShellExecute=true});
            }catch(Exception ex){MessageBox.Show(this,ex.Message);}return;
        }
        var view=new WebView2();
        var f=PanelFor(view,"HTML · Offline");
        try {
            const string url="https://preview.invalid";
            await Init(view,url,()=>true,Browser.CreationProperties.UserDataFolder);
            var core=view.CoreWebView2;
            core.Settings.IsWebMessageEnabled=false;
            core.NewWindowRequested+=(s,e)=>e.Handled=true;
            core.DownloadStarting+=(s,e)=>e.Cancel=true;
            core.WebResourceRequested+=(s,e)=>{
                if(e.Request.Uri==url+"/")e.Response=core.Environment.CreateWebResourceResponse(new MemoryStream(System.Text.Encoding.UTF8.GetBytes(html)),200,"OK","Content-Type: text/html; charset=utf-8\r\nContent-Security-Policy: default-src 'none'; img-src data: blob:; script-src 'unsafe-inline' blob:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'");
                else if(!e.Request.Uri.StartsWith("data:")&&!e.Request.Uri.StartsWith("blob:"))e.Response=core.Environment.CreateWebResourceResponse(null,403,"Forbidden","");
            };
            core.Navigate(url+"/");
        }catch(Exception ex){f.Close();if(!closed)MessageBox.Show(this,ex.Message);}
    }
    readonly Dictionary<Panel,Action> transfers=new Dictionary<Panel,Action>();
    readonly Dictionary<string,Action<string>> htmlRequests=new Dictionary<string,Action<string>>();
    internal static bool HtmlPath(string path) {
        return !String.IsNullOrEmpty(path) && path.StartsWith("/") && path.Length<=4096 && !path.Any(Char.IsControl) &&
            (path.EndsWith(".html",StringComparison.OrdinalIgnoreCase) || path.EndsWith(".htm",StringComparison.OrdinalIgnoreCase));
    }
    void RequestHTML(CoreWebView2 web,string path) {
        if(!HtmlPath(path) || Demo || !Online || closed)return;
        if(MessageBox.Show(this,Owner.L("下载并用默认浏览器打开此 HTML？脚本将可访问网络。","Download and open this HTML file? Scripts can access the network.")+"\n"+path,
            "Vibe Anywhere",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        DownloadHTML(web,path,file=>System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(file){UseShellExecute=true}));
    }
    internal async void DownloadHTML(CoreWebView2 web,string path,Action<string> onReady) {
        if(!Online || closed || !HtmlPath(path))return;
        var url=Origin+"/api/file-download?host=local&path="+Uri.EscapeDataString(path)+"&open="+Guid.NewGuid().ToString("N");
        htmlRequests.Add(url,onReady);
        try {
            await web.ExecuteScriptAsync("(()=>{const a=document.createElement('a');a.href="+Json(url)+";a.download='preview.html';a.click()})()");
            await Task.Delay(30000,lifetime.Token);
        }catch(Exception){}
        if(htmlRequests.Remove(url) && !closed)Script("window.workspaceFileDownloadStatus?.("+Json(Owner.L("无法下载 HTML","Could not download HTML"))+",true)");
    }
    void LayoutTransfers() {
        int h=MainWindow.Px(32,DeviceDpi);
        progress.Height=Math.Min(3,transfers.Count)*h;
        foreach(var row in transfers.Keys)row.Height=h;
        progress.Visible=transfers.Count>0;
    }
    static string SizeText(long n) {
        if(n<1024)return n+" B";
        if(n<1048576)return (n/1024.0).ToString("0.0")+" KB";
        return (n/1048576.0).ToString("0.0")+" MB";
    }
    async void Download(CoreWebView2 web,CoreWebView2DownloadStartingEventArgs e) {
        using(var deferral=e.GetDeferral()) {
            await Task.Yield();
            try {StartTransfer(web,e);}
            catch(Exception ex){e.Cancel=true;if(!closed)Report(ex.Message,true);}
        }
    }
    void StartTransfer(CoreWebView2 web,CoreWebView2DownloadStartingEventArgs e) {
        var op=e.DownloadOperation;
        if(closed||!Online||!Allowed(op.Uri,Origin)||new Uri(op.Uri).AbsolutePath!="/api/file-download"){e.Cancel=true;return;}
        Action<string> onReady;
        if(htmlRequests.TryGetValue(op.Uri,out onReady)) {
            htmlRequests.Remove(op.Uri);
            e.ResultFilePath=Path.Combine(Path.GetTempPath(),"vibe-"+Guid.NewGuid().ToString("N")+".html");
            e.Handled=true;
        } else using(var dialog=new SaveFileDialog {FileName=Path.GetFileName(e.ResultFilePath),OverwritePrompt=true}) {
            if(dialog.ShowDialog(this)!=DialogResult.OK){e.Cancel=true;return;}
            e.ResultFilePath=dialog.FileName;e.Handled=true;
        }
        string file=e.ResultFilePath;
        var row=new Panel{Dock=DockStyle.Top,Padding=new Padding(MainWindow.Px(4,DeviceDpi))};
        var meter=new ProgressBar{Dock=DockStyle.Right,Width=MainWindow.Px(120,DeviceDpi),Maximum=1000};
        var text=new Label{Dock=DockStyle.Fill,AutoEllipsis=true,UseMnemonic=false,TextAlign=ContentAlignment.MiddleLeft};
        var cancel=new Button{Dock=DockStyle.Right,Width=MainWindow.Px(30,DeviceDpi),Text="×",FlatStyle=FlatStyle.Flat,AccessibleName=Owner.L("取消下载","Cancel download")};
        cancel.FlatAppearance.BorderSize=0;
        row.Controls.Add(text);row.Controls.Add(meter);row.Controls.Add(cancel);
        progress.Controls.Add(row);progress.BringToFront();
        int retries=0;bool cancelled=false,finished=false,retrying=false;
        var clock=System.Diagnostics.Stopwatch.StartNew();
        var refresh=new Timer{Interval=500};
        Action display=()=>{
            if(closed||finished)return;
            long bytes=op.BytesReceived,total=(long)(op.TotalBytesToReceive??0);
            meter.Style=total>0?ProgressBarStyle.Continuous:ProgressBarStyle.Marquee;
            if(total>0)meter.Value=(int)Math.Min(1000,1000.0*bytes/total);
            text.Text=(retrying?Owner.L("正在重试 ","Retrying ")+retries+"/3   ":SizeText((long)(bytes/Math.Max(.5,clock.Elapsed.TotalSeconds)))+"/s   ")+
                SizeText(bytes)+(total>0?" / "+SizeText(total):"")+"   "+Path.GetFileName(file);
        };
        Action finish=()=>{
            if(finished)return;
            finished=true;refresh.Dispose();transfers.Remove(row);row.Dispose();
            if(closed)return;
            LayoutTransfers();
            bool failed=cancelled || op.State!=CoreWebView2DownloadState.Completed;
            string result=cancelled?Owner.L("已取消下载","Download cancelled"):failed?op.InterruptReason.ToString():Owner.L("下载完成","Download complete");
            Script("window.workspaceFileDownloadStatus?.("+Json(result)+","+(failed?"true":"false")+")");
            if(onReady!=null && !failed && File.Exists(file))try{
                onReady(file);
            } catch(Exception ex){MessageBox.Show(this,ex.Message);}
        };
        Action stop=()=>{
            cancelled=true;
            try{op.Cancel();}catch(Exception){}
            finish();
        };
        transfers.Add(row,stop);cancel.Click+=delegate{stop();};
        refresh.Tick+=delegate{display();};refresh.Start();LayoutTransfers();display();
        op.StateChanged+=async delegate {
            if(closed || finished || retrying)return;
            if(!cancelled && op.State==CoreWebView2DownloadState.Interrupted && op.CanResume && retries<3) {
                retrying=true;retries++;
                await Task.Delay(1800*retries);
                if(closed || finished)return;
                retrying=false;
                try {if(op.CanResume){op.Resume();return;}} catch(Exception){}
            }
            if(op.State!=CoreWebView2DownloadState.InProgress)finish();
        };
    }
}
