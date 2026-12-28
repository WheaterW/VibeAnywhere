using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Drawing;
using System.Collections.Generic;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal sealed partial class Workspace {
    readonly List<Form> previews=new List<Form>();
    readonly Queue<string> files=new Queue<string>();
    internal void QueueFile(string request) {
        if(files.Count>=16)files.Dequeue();
        files.Enqueue(request);FlushFiles();
    }
    void FlushFiles() {
        if(!Online || !loaded || closed)return;
        while(files.Count>0)Script("void window.workspaceOpenFileFromNative?.("+Json(files.Dequeue())+")");
    }
    static string Json(object value) {return Preferences.Json.Serialize(value);}
    static string Field(Dictionary<string,object> data,string key) {return data.ContainsKey(key)?data[key] as string:null;}
    internal static bool Trusted(string uri,string origin) {return Allowed(uri,origin)&&new Uri(uri).AbsolutePath=="/";}
    async Task Bind(WebView2 view,bool popup) {
        var web=view.CoreWebView2;
        web.WebResourceRequested+=(s,e)=>Resource(web,e);
        web.NewWindowRequested+=(s,e)=>Popup(view,e,popup);
        web.DownloadStarting+=(s,e)=>Download(web,e);
        web.WindowCloseRequested+=delegate{if(popup&&!view.IsDisposed)view.FindForm().Close();};
        if(!popup) {
            // Let the host apply one zoom step to both WinForms and all workspaces.
            web.Settings.IsZoomControlEnabled=false;
            view.ZoomFactor=Owner.Pref.ZoomPercent/100.0;
        }
        if(popup)web.Settings.IsZoomControlEnabled=false;
        if(!popup)view.KeyDown+=(s,e)=>{
            if(MainWindow.ZoomStep(e.KeyData).HasValue || e.KeyData==Keys.F11 ||
               (e.Modifiers==Keys.Control && new[]{Keys.T,Keys.W,Keys.R,Keys.Oemcomma}.Contains(e.KeyCode))||
               (e.Modifiers==(Keys.Control|Keys.Shift) && new[]{Keys.OemOpenBrackets,Keys.OemCloseBrackets,Keys.B}.Contains(e.KeyCode))||e.KeyCode==Keys.F5) {
                var key=e.KeyData;e.Handled=true;e.SuppressKeyPress=true;
                BeginInvoke(new Action(()=>{if(!closed)Owner.Shortcut(key);}));
            }
        };
        web.WebMessageReceived+=(s,e)=>{
            if(closed||!Online||!Trusted(e.Source,Origin)||web.Source!=e.Source)return;
            try {
                var msg=Preferences.Json.Deserialize<Dictionary<string,object>>(e.WebMessageAsJson);
                string type=Field(msg,"type");
                if(type=="browserHTMLFile"||type=="interactiveHTML"||type=="browserHTML"||type=="workspaceOpenFile") {
                    // WebView2 must leave its callback before a modal confirmation starts.
                    BeginInvoke(new Action(()=>{
                        if(closed||!Online||view.IsDisposed||!Trusted(web.Source,Origin))return;
                        try {
                            if(type=="browserHTMLFile")RequestHTML(web,Field(msg,"body"));
                            else if(type=="workspaceOpenFile"){if(!popup)Receive(type,msg["body"]);}
                            else Preview(Field(msg,"body"),type=="browserHTML");
                        }catch(Exception ex){if(!closed)Report(ex.Message,true);}
                    }));
                    return;
                }
                if(!popup)Receive(type,msg["body"]);
            }catch(Exception ex){if(Owner.Pref.Testing)Console.Error.WriteLine(ex);}
        };
        var pins=Json(saved.Pins??"[]");
        string script=@"(()=>{
          if(self!==top || location.origin!=="+Json(Origin)+@" || location.pathname!=='/')return;
          window.windowsSavedPins=JSON.parse("+pins+@");
          const handlers={};
          for(const type of ['workspaceTabs','workspaceSidebar','workspaceFocus','workspaceLocation','workspaceDisplaySettings','workspaceOpenFile','workspacePins','interactiveHTML','browserHTML','browserHTMLFile'])
            handlers[type]={postMessage:body=>chrome.webview.postMessage({type,body})};
          window.webkit={messageHandlers:handlers};
        })()";
        await web.AddScriptToExecuteOnDocumentCreatedAsync(script);
    }
    void Receive(string type,object body) {
        var pref=Owner.Pref;
        if(type=="workspaceSidebar") {
            SidebarState=body as string;
            if(Owner.Active==this)Owner.UpdateSidebar();
            return;
        }
        if(type=="workspaceFocus" && body is bool) {
            FocusMode=(bool)body;if(Owner.Active==this)Owner.ApplyBar(!FocusMode);return;
        }
        if(type=="workspaceLocation") {
            var path=Field((Dictionary<string,object>)body,"path");
            if(path!=null&&path.Length<=4096&&(path==""||path.StartsWith("/"))) {saved.Path=path;if(!Demo)pref.Save();}
            return;
        }
        if(type=="workspacePins") {
            string pins=Json(body);
            if(body is System.Collections.IList && pins.Length<262144) {saved.Pins=pins;if(!Demo)pref.Save();}return;
        }
        var raw=body as string;
        if(raw==null||raw.Length>262144)return;
        var data=Preferences.Json.Deserialize<Dictionary<string,object>>(raw);
        string action=Field(data,"action"),host=Field(data,"host"),key=Field(data,"key");
        if(type=="workspaceDisplaySettings") {
            if(action=="language")Owner.Language(Field(data,"choice"));
            if(action=="set" && raw.Length<=65536) {
                if(data.ContainsKey("seedLayout")&&pref.Display!=null&&pref.Display.Contains("\"layout\""))return;
                pref.Display=raw;pref.Save();
                foreach(var w in Owner.AllPages.Where(w=>w!=this))w.Script("window.workspaceApplyDisplaySettings?.("+Json(raw)+")");
            }
            if(action=="request" && pref.Display!=null)Script("window.workspaceApplyDisplaySettings?.("+Json(pref.Display)+")");
            return;
        }
        if(type=="workspaceTabs"&&action=="sync"&&host==Name) {
            Reported.Clear();
            foreach(var tab in ((System.Collections.IEnumerable)data["tabs"]).OfType<Dictionary<string,object>>().Take(80)) {
                tab["host"]=Name;tab["hostLabel"]=Text;tab.Remove("token");Reported.Add(tab);
            }
            saved.Pinned=data.ContainsKey("pinned")&&Object.Equals(data["pinned"],true);
            if(!Demo)pref.Save();
            Owner.Broadcast();return;
        }
        var target=Owner.AllPages.FirstOrDefault(w=>w.Name==host&&w.Demo==Demo);
        if(type=="workspaceOpenFile") {
            var path=Field(data,"path");
            if(String.IsNullOrEmpty(host)||String.IsNullOrEmpty(path)||path.Length>4096||path.Any(Char.IsControl))return;
            if(target!=this) {
                Preferences.Entry savedHost;
                bool known=!Demo && pref.Hosts.TryGetValue(host,out savedHost);
                if(target==null && !known)return;
                bool connect=target==null || !target.Online;
                var question=connect?Owner.L("连接此主机并打开文件？","Connect and open the file?"):Owner.L("在以下主机打开文件？","Open file on this host?");
                if(MessageBox.Show(this,question+"\n"+host+"\n"+path,"Vibe Anywhere",MessageBoxButtons.OKCancel,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.OK || closed)return;
                if(target==null)target=Owner.Open(pref.Hosts[host].Profile());
                else {
                    if(target.IsDisposed)return;
                    target.Owner.Tabs.SelectedTab=target;target.Owner.Activate();
                    if(!target.Online && !target.Busy)target.Connect();
                }
            }
            target.QueueFile(raw);return;
        }
        if(target==null)return;
        if(type!="workspaceTabs"||key==null || !target.Reported.Any(t=>Field(t,"key")==key))return;
        if(action=="activate"){target.Owner.Tabs.SelectedTab=target;target.Owner.Activate();}
        var fn=action=="activate"?"workspaceActivateTab":action=="close"?"workspaceCloseTab":action=="pin"?"workspaceTogglePin":null;
        if(fn!=null)target.Script("window."+fn+"?.("+Json(key)+")");
    }
    internal static bool LocalAsset(string service,string path) {
        // Serve matching UI assets only for versions with a known API.
        if(service!="0.2.0-beta.23" && service!="0.2.0-beta.24")return false;
        // Use a complete local UI with the local index, including newer
        // scripts that are missing from these older Linux bundles.
        return path=="/" || Regex.IsMatch(path,@"\A/static/[A-Za-z0-9_-]+\.(js|css|png)\z");
    }
    void Resource(CoreWebView2 web,CoreWebView2WebResourceRequestedEventArgs e) {
        if(!Online || !Allowed(e.Request.Uri,Origin)||e.Response!=null)return;
        var path=new Uri(e.Request.Uri).AbsolutePath;
        if(!Demo && (e.Request.Method!="GET" || !LocalAsset(version,path)))return;
        try {
            string file=path=="/"?"index.html":path.StartsWith("/static/")?path.Substring(8):null;
            if(file!=null && System.Text.RegularExpressions.Regex.IsMatch(file,@"\A(?:fonts/)?[a-zA-Z0-9_.-]+\.(js|css|html|woff2?|ttf|png)\z")) {
                var bytes=File.ReadAllBytes(Path.Combine(Application.StartupPath,"static",file));
                string mime=file.EndsWith(".png")?"image/png":file.EndsWith(".js")?"application/javascript":file.EndsWith(".css")?"text/css":file.EndsWith(".html")?"text/html; charset=utf-8":"font/woff2";
                string headers="Content-Type: "+mime+"\r\nCache-Control: no-store";
                if(file=="index.html") {
                    headers+="\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer";
                    headers+="\r\nContent-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' "+new Uri(Origin).GetLeftPart(UriPartial.Authority).Replace("http:","ws:")+"; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
                }
                e.Response=web.Environment.CreateWebResourceResponse(new MemoryStream(bytes),200,"OK",headers);return;
            }
            if(Demo) {
                var result=SampleResponse(path);
                var ok=e.Request.Method=="GET"&&result!=null;
                e.Response=web.Environment.CreateWebResourceResponse(new MemoryStream(Encoding.UTF8.GetBytes(ok?Json(result):"Offline demo")),ok?200:403,ok?"OK":"Forbidden","Content-Type: application/json");
            }
        }catch(Exception){e.Response=web.Environment.CreateWebResourceResponse(null,404,"Not Found","");}
    }
    object SampleResponse(string path) {
        var rows=Preferences.Json.Deserialize<Dictionary<string,object>[]>(File.ReadAllText(Path.Combine(Application.StartupPath,"workspaces.json")));
        var entry=rows[sample-1];
        switch(path) {
            case "/api/status":case "/api/hosts":return entry["status"];
            case "/api/catalog":return entry["catalog"];
            case "/api/favorites":case "/api/file-favorites":return new{favorites=new object[0]};
            case "/api/pinned-tabs":return new{tabs=new object[0]};
            case "/api/directories":return new{path="/home/demo/atlas",directories=new object[0],files=new object[0],entries=new object[0]};
            case "/api/history":
                return new{id="00000000-0000-4000-8000-000000000001",offset=0,end=2,total=2,messages=new[]{
                    new{id="m1",role="user",text=sample==1?"帮我检查分页逻辑。":"发布前还需要检查什么？"},
                    new{id="m2",role="assistant",text=sample==1?"建议覆盖三个边界条件。\n\n- 空列表\n- 恰好一整页\n- 最后一页只有一条记录":"### 发布检查清单\n\n- 检查版本号和发布说明\n- 验证安装包校验值\n- 测试断线重连与草稿恢复\n\n这是本地示例会话。"}}};
        }
        return null;
    }
}
