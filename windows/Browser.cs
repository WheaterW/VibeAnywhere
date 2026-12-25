using System;
using System.IO; using System.Threading.Tasks; using Microsoft.Web.WebView2.Core; using Microsoft.Web.WebView2.WinForms;
internal sealed partial class Workspace {
    internal static bool Allowed(string uri, string origin) {
        Uri url;
        return Uri.TryCreate(uri,UriKind.Absolute,out url) && url.UserInfo == "" &&
            url.GetLeftPart(UriPartial.Authority) == origin;
    }
    internal static async Task Init(WebView2 view, string origin, Func<bool> online) {
        view.CreationProperties = new CoreWebView2CreationProperties {
            UserDataFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"VibeAnywhere","Browser"),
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
