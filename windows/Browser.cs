using System;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
internal sealed partial class Workspace {
    internal string BrowserFolder=Path.Combine(Preferences.Folder,"Browser");
    const int ResourceBusy=unchecked((int)0x800700AA);

    void CheckBrowserFolder(string folder) {
        // A restricted process can read an existing profile but cannot create
        // WebView2's lock file. Test a new file, never the runtime's own lock.
        try {
            var data=Directory.CreateDirectory(Path.Combine(folder,"EBWebView"));
            var probe=Path.Combine(data.FullName,Path.GetRandomFileName());
            using(new FileStream(probe,FileMode.CreateNew,FileAccess.Write,FileShare.None,4096,FileOptions.DeleteOnClose)) {}
        }catch(UnauthorizedAccessException ex) {
            throw new InvalidOperationException(Owner.L(
                "无法写入本机 WebView2 数据目录。请用文件资源管理器将原始 ZIP 重新解压到个人下载目录，再启动解压后的程序。",
                "Cannot write to local WebView2 data. Extract the original ZIP again in Downloads using File Explorer and launch the extracted app."),ex);
        }catch(IOException ex) {
            throw new IOException(Owner.L("本机 WebView2 数据目录不可用，请检查磁盘空间和目录。",
                "Cannot access local WebView2 data. Check the folder and free disk space.")+" (0x"+ex.HResult.ToString("X8")+")",ex);
        }
    }

    void ReplaceBrowser() {
        // CreationProperties are frozen even when controller creation fails.
        if(Browser!=null)Browser.Dispose();
        Browser=new WebView2 {Dock=DockStyle.Fill};
        Controls.Add(Browser);
        Browser.SendToBack();
    }
    async Task ConfigureBrowser() {
        for(int attempt=0;!closed;attempt++) {
            try {
                // Give an exiting runtime time to release its lock, then use one
                // alternate data folder without touching any existing profiles.
                var folder=attempt<2?BrowserFolder:BrowserFolder+"-recovery";
                if(attempt==2)CheckBrowserFolder(folder);
                await Init(Browser,Origin,()=>Online&&!closed&&(Demo||tunnel.Alive),folder);
                if(closed)return;
                await Bind(Browser,false);
                if(closed)return;
                Browser.CoreWebView2.NavigationCompleted+=Loaded;
                Browser.CoreWebView2.ProcessFailed+=(s,e)=>{
                    if(!closed&&e.ProcessFailedKind==CoreWebView2ProcessFailedKind.RenderProcessExited)RecoverPage();
                };
                configured=true;
                return;
            }catch(Exception ex) {
                if(closed)return;
                ReplaceBrowser();
                if(ex.HResult!=ResourceBusy) {
                    if(ex.HResult==unchecked((int)0x8000FFFF))
                        throw new InvalidOperationException(Owner.L("本机 WebView2 启动异常，请关闭客户端后重试。",
                            "WebView2 failed to start. Close the app and try again.")+" (0x8000FFFF)",ex);
                    throw;
                }
                if(attempt>=2)throw new InvalidOperationException(Owner.L(
                    "本机 WebView2 数据目录仍被占用，请稍后重新连接。","Local WebView2 data folders are busy. Please reconnect shortly.")+" (0x800700AA)",ex);
            }
            Report(Owner.L("正在重试启动 WebView2…","Retrying WebView2 startup…"),false);
            await Task.Delay(attempt==0?250:500,lifetime.Token);
        }
    }
    internal static bool Allowed(string uri, string origin) {
        Uri url;
        return Uri.TryCreate(uri,UriKind.Absolute,out url) && url.UserInfo == "" &&
            url.GetLeftPart(UriPartial.Authority) == origin;
    }
    static async Task Init(WebView2 view, string origin, Func<bool> online, string folder) {
        view.CreationProperties = new CoreWebView2CreationProperties {
            UserDataFolder = folder,
            ProfileName = "va" + Guid.NewGuid().ToString("N"), IsInPrivateModeEnabled = true,
            AdditionalBrowserArguments = "--no-proxy-server"
        };
        await view.EnsureCoreWebView2Async(null);
        Protect(view,origin,online);
    }
    static void Protect(WebView2 view,string origin,Func<bool> online) {
        var web = view.CoreWebView2;
        web.Settings.AreHostObjectsAllowed = false;
        web.Settings.IsPinchZoomEnabled = false;
        web.Settings.IsWebMessageEnabled = true;
        web.Settings.AreDevToolsEnabled = false;
        web.Settings.IsPasswordAutosaveEnabled = false;
        web.Settings.IsGeneralAutofillEnabled = false;

        web.PermissionRequested += (s,e) => e.State = CoreWebView2PermissionState.Deny;
        web.NavigationStarting += (s,e) => {
            if (e.Uri==Dialogs.AuthorUrl) {
                e.Cancel=true;
                if (online() && e.IsUserInitiated && !e.IsRedirected) Dialogs.OpenLink(Dialogs.AuthorUrl);
                return;
            }
            if (!online() || !Allowed(e.Uri,origin) || (new Uri(e.Uri).AbsolutePath != "/" && !new Uri(e.Uri).AbsolutePath.StartsWith("/api/file-download"))) e.Cancel = true;
        };
        web.AddWebResourceRequestedFilter("*",CoreWebView2WebResourceContext.All);
        web.WebResourceRequested += (s,e) => {
            string url = e.Request.Uri;
            if (url.StartsWith("data:") || url.StartsWith("blob:")) return;
            if (!online() || !(Allowed(url,origin) || Allowed(url,origin.Replace("http:","ws:"))))
                e.Response = web.Environment.CreateWebResourceResponse(null,403,"Forbidden","");
        };
    }
    internal static void SetCookie(CoreWebView2 web, Login.Ticket ticket) {
        var jar = web.CookieManager;
        var cookie = jar.CreateCookie(ticket.name,ticket.value,"127.0.0.1","/");
        cookie.IsHttpOnly = true;
        cookie.IsSecure = false;
        cookie.SameSite = CoreWebView2CookieSameSiteKind.Strict;
        cookie.Expires = DateTime.UtcNow.AddSeconds(ticket.maxAge);
        jar.AddOrUpdateCookie(cookie);
    }
}
