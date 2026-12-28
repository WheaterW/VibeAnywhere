using System.Linq;
using System.Runtime.InteropServices;
using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;

internal static class Tests {
    [DllImport("user32.dll")] static extern IntPtr GetWindowDpiAwarenessContext(IntPtr handle);
    [DllImport("user32.dll")] static extern bool AreDpiAwarenessContextsEqual(IntPtr a,IntPtr b);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr handle);
    static void Assert(bool ok, string name) {
        if (!ok) throw new Exception(name);
        Console.WriteLine("PASS " + name);
    }
    // Child mode replaces ssh.exe only inside this test binary. No user SSH configuration is used.
    static void Fixture(string[] args) {
        if(args.Last()=="fixture upload") {
            using(var memory=new MemoryStream()) {
                Console.OpenStandardInput().CopyTo(memory);
                if(!memory.ToArray().SequenceEqual(Remote.Frame()))throw new IOException("Invalid bootstrap framing, received "+memory.Length+" bytes, prefix "+BitConverter.ToString(memory.ToArray().Take(12).ToArray()));
            }
            Console.WriteLine("VIBE-ANYWHERE ok");return;
        }
        string host = args[args.Length-2];
        if(!args.Contains("-L")) {
            if(!Regex.IsMatch(args.Last(),@"session [a-f0-9]{64}$"))throw new Exception("invalid renewal command");
            Console.WriteLine("VIBE-ANYWHERE {\"protocol\":1,\"version\":\"test\",\"proof\":\""+new string('a',64)+"\",\"port\":18765,\"cookie\":{\"name\":\"vibe_anywhere_auth\",\"value\":\"1234567890."+new string('c',64)+"\",\"maxAge\":28800}}");
            return;
        }
        var forward = args[Array.IndexOf(args,"-L")+1].Split(':');
        var command = Regex.Match(args[args.Length-1],@"^""\$HOME/\.vibe-anywhere/current/\.venv/bin/python"" -I ""\$HOME/\.vibe-anywhere/bin/bootstrap.py"" session ([0-9a-f]{64}) && /bin/cat >/dev/null$");
        if (!command.Success) throw new Exception("Incorrect command quoting");
        var listener = new TcpListener(IPAddress.Loopback,Int32.Parse(forward[1]));
        listener.Start();
        string proof = new string('a',64);
        string value = "1234567890." + new string(host == "demo-a" ? 'b' : 'c',64);
        string common = "\"protocol\":1,\"version\":\"test\",\"proof\":\""+proof+"\"";
        Console.WriteLine("VIBE-ANYWHERE {"+common+",\"port\":18765,\"cookie\":{\"name\":\"vibe_anywhere_auth\",\"value\":\""+value+"\",\"maxAge\":28800}}");
        while (true) using (var client = listener.AcceptTcpClient()) using (var stream = client.GetStream()) {
            var reader = new StreamReader(stream);
            string line = reader.ReadLine(), header;
            if (line == null) continue;
            if (line.StartsWith("GET /drop ")) return;
            bool auth = false;
            while (!String.IsNullOrEmpty(header = reader.ReadLine()))
                if (header.ToLowerInvariant().StartsWith("cookie:") && header.Contains(value)) auth = true;
            if(auth && line.StartsWith("GET /api/file-download?")) {
                var html=Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=test.html\r\nContent-Length: 7\r\n\r\nfixture");
                stream.Write(html,0,html.Length);continue;
            }
            bool status = Regex.IsMatch(line,@"GET /api/status\?challenge=[a-f0-9]{64} ");
            string body = status ? "{\"service\":\"vibe-anywhere\","+common+",\"authenticated\":"+(auth?"true":"false")+"}" :
                "<title>"+(auth?host:"unauthorized")+"</title><input id='draft'><script>window.pid="+Process.GetCurrentProcess().Id+";window.workspaceReconnected=()=>{document.title='restored';return Promise.resolve(true)}</script>";
            if (host == "bad") body = body.Replace(proof,new string('f',64));
            var bytes = Encoding.ASCII.GetBytes("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: "+body.Length+"\r\nContent-Type: "+(status?"application/json":"text/html")+"\r\n\r\n"+body);
            stream.Write(bytes,0,bytes.Length);
        }
    }
    static async Task Until(Func<bool> check, string name) {
        for (int i=0;i<200;i++) {
            if (check()) { Assert(true,name); return; }
            await Task.Delay(100);
        }
        throw new Exception("Timeout: "+name);
    }
    static FileStream LockBrowserFolder(string folder) {
        var profile=Directory.CreateDirectory(Path.Combine(folder,"EBWebView"));
        return File.Open(Path.Combine(profile.FullName,"lockfile"),FileMode.CreateNew,FileAccess.ReadWrite,FileShare.None);
    }
    static async Task TestBrowserRecovery(MainWindow window) {
        var folder=Path.Combine(Path.GetTempPath(),"va-test-"+Guid.NewGuid().ToString("N"));
        var page=new Workspace(new Profile("busy",0,18765),Application.ExecutablePath) {BrowserFolder=folder};
        window.Tabs.TabPages.Add(page);
        window.Tabs.SelectedTab=page;
        // A file in place of the data directory makes the preflight fail on
        // every Windows runner without changing permissions or user profiles.
        using(var other=new Workspace(new Profile("other",0,18765),null,1))
        using(new FileStream(folder,FileMode.CreateNew,FileAccess.Write,FileShare.None,4096,FileOptions.DeleteOnClose)) {
            var review=new Remote.StartupReview(new[]{page,other});
            var pending=review.Checked(other,null);
            page.Connect(true,review);
            Assert(!page.Busy && !page.Online && page.State.Contains("WebView2") && page.Browser.CreationProperties==null,
                "invalid browser folder reported before SSH and controller startup");
            Assert(pending.IsCompleted,"browser preflight failure does not block startup review");
        }
        using(LockBrowserFolder(folder)) {
            using(LockBrowserFolder(folder+"-recovery")) {
                var first=page.Browser;
                page.Connect();
                await Until(()=>!page.Busy && page.State.Contains("0x800700AA"),"bounded WebView2 retries when both data folders are locked");
                Assert(first.IsDisposed && page.Browser.CreationProperties==null && page.Controls.OfType<WebView2>().Count()==1,
                    "failed controller replaced with one fresh WebView2");
            }
            var retry=page.Controls.OfType<Button>().Single(b=>b.Visible);
            retry.PerformClick();
            await Until(()=>page.Online && page.Browser.CoreWebView2.DocumentTitle=="busy","manual reconnect opens authenticated page despite primary folder lock");
            Assert(page.Browser.CreationProperties.UserDataFolder==folder+"-recovery" &&
                page.Browser.CoreWebView2.Profile.IsInPrivateModeEnabled && !retry.Visible,"fallback uses private profile and clears retry UI");
            window.CloseTab();

            var closing=new Workspace(new Profile("closing",0,18765),null,1) {BrowserFolder=folder};
            window.Tabs.TabPages.Add(closing);
            window.Tabs.SelectedTab=closing;
            var original=closing.Browser;
            closing.Connect();
            await Until(()=>original.IsDisposed && closing.Busy,"WebView2 retry pending");
            window.CloseTab();
            await Until(()=>closing.IsDisposed && !closing.Busy && !closing.Online,"closing tab cancels pending browser retry");
        }
    }
    static void TestPhone() {
        const string invitation="VIBE-SSH-2:192.0.2.1:12345:fixture";
        var secret=new byte[32];
        new Org.BouncyCastle.Security.SecureRandom().NextBytes(secret);
        byte[] hash=PhoneDialog.Hash(Encoding.UTF8.GetBytes(invitation));
        var generator=new Org.BouncyCastle.Crypto.Generators.ECKeyPairGenerator();
        generator.Init(new Org.BouncyCastle.Crypto.Parameters.ECKeyGenerationParameters(Org.BouncyCastle.Asn1.Sec.SecObjectIdentifiers.SecP256r1,new Org.BouncyCastle.Security.SecureRandom()));
        var pair=generator.GenerateKeyPair();
        var pub=((Org.BouncyCastle.Crypto.Parameters.ECPublicKeyParameters)pair.Public).Q.GetEncoded(false);
        var blob=Encoding.ASCII.GetBytes("\0\0\0\u0013ecdsa-sha2-nistp256\0\0\0\bnistp256\0\0\0A").Concat(pub).ToArray();
        var signer=Org.BouncyCastle.Security.SignerUtilities.GetSigner("SHA-256withECDSA");
        signer.Init(true,pair.Private);signer.BlockUpdate(hash,0,hash.Length);
        var packet=PhoneDialog.Gcm(true,secret,blob.Concat(signer.GenerateSignature()).ToArray(),hash);
        Assert(PhoneDialog.VerifyClaim(packet,secret,invitation).SequenceEqual(blob),"mobile enrollment claim");
        using(var qr=new QRCoder.QRCodeGenerator())
        using(var data=qr.CreateQrCode(invitation,QRCoder.QRCodeGenerator.ECCLevel.M))
        using(var code=new QRCoder.QRCode(data))
        using(var bmp=code.GetGraphic(4))Assert(bmp.Width>100,"QR rendering");
    }
    static void TestAbout(MainWindow window,DialogResult answer) {
        bool fits=false;
        using(var brand=System.Drawing.Image.FromFile(Path.Combine(Application.StartupPath,"static","va.png")))
        using(var tick=new Timer{Interval=100}) {
            tick.Tick+=delegate {
                var f=Application.OpenForms.Cast<Form>().FirstOrDefault(v=>v.Name=="aboutDialog");
                if(f==null)return;
                tick.Stop();
                var version=f.Controls.Find("version",true).Single();
                var rows=version.Parent.Controls.Cast<Control>().ToArray();
                var buttons=rows.OfType<FlowLayoutPanel>().SelectMany(row=>row.Controls.OfType<Button>()).ToArray();
                fits=version.Text.Contains(ClientUpdates.Version) && buttons.Length==2 &&
                    rows.All(row=>row.Parent.ClientRectangle.Contains(row.Bounds) &&
                        Math.Abs(row.Left+row.Right-row.Parent.ClientSize.Width)<=2) &&
                    buttons.Cast<Control>().Concat(rows.OfType<Label>()).All(c=>{
                        var text=TextRenderer.MeasureText(c.Text,c.Font);
                        return c.Width>=text.Width && c.Height>=text.Height && c.Parent.ClientRectangle.Contains(c.Bounds);
                    });
                buttons.Single(b=>b.DialogResult==answer).PerformClick();
            };
            tick.Start();
            bool update=Dialogs.About(window,brand);
            Assert(fits && update==(answer==DialogResult.Yes),"centered About dialog, complete text and button result / "+window.Pref.Language);
        }
    }
    static void TestReview(MainWindow window,Workspace first,Workspace second,DialogResult answer) {
        var batch=new Remote.StartupReview(new[]{first,second});
        var a=batch.Checked(first,"0.2.0-beta.23");
        Assert(!a.IsCompleted,"startup waits for other probes");
        bool listed=false,fit=false;
        using(var tick=new Timer{Interval=100}) {
            tick.Tick+=delegate {
                var f=Application.OpenForms.Cast<Form>().FirstOrDefault(v=>v.Name=="upgradeDialog");
                if(f==null)return;
                tick.Stop();
                var list=f.Controls["versions"].Text;
                listed=list.Contains(first.Text) && list.Contains(second.Text);
                var buttons=f.Controls.OfType<Button>().ToArray();
                fit=buttons.Length==3 && buttons.All(b=>b.Right<=f.ClientSize.Width && b.Bottom<=f.ClientSize.Height &&
                    TextRenderer.MeasureText(b.Text,b.Font).Width<=b.Width);
                if(answer==DialogResult.Cancel)f.Close();
                else buttons.Single(b=>b.DialogResult==answer).PerformClick();
            };
            tick.Start();
            var other=batch.Checked(second,"0.2.0-beta.22");
            Assert(listed && fit && a.Result==answer && other.Result==answer,"one startup dialog for two hosts / "+answer);
        }
    }
    static Button CloseButton(MainWindow window,Workspace page) {
        return window.Controls.Find("closeHost",true).OfType<Button>().Single(b=>b.Tag==page && b.Visible);
    }
    static void TestUpdates() {
        Assert(FileVersionInfo.GetVersionInfo(Application.ExecutablePath).ProductVersion==ClientUpdates.Version,"Windows package and client use the same release version");
        Assert(Workspace.LocalAsset("0.2.0-beta.24","/") && Workspace.LocalAsset("0.2.0-beta.24","/static/side-chat.js") &&
            !Workspace.LocalAsset("0.2.0-beta.26","/static/app.js") &&
            !Workspace.LocalAsset("0.2.0-beta.27","/") && !Workspace.LocalAsset("0.2.0-beta.26","/api/sessions"),"local assets limited to compatible workspaces");
        var latest=ClientUpdates.Latest(new[]{
            new ClientUpdates.Release{tag_name="v0.2.0-beta.9"},new ClientUpdates.Release{tag_name="v0.2.0-beta.25"},
            new ClientUpdates.Release{tag_name="v1.0.0",draft=true},new ClientUpdates.Release{tag_name="v0.2.0-beta.3"}},"0.2.0-beta.2");
        Assert(latest.tag_name=="v0.2.0-beta.25","release order ignores drafts");
        var channel=new[]{new ClientUpdates.Release{tag_name="v0.2.2-beta.1"},
            new ClientUpdates.Release{tag_name="v0.2.1"},new ClientUpdates.Release{tag_name="v0.2.3",prerelease=true}};
        Assert(ClientUpdates.Latest(channel,"0.2.0").tag_name=="v0.2.1","stable skips both kinds of preview");
        Assert(ClientUpdates.Latest(channel,"0.2.0-beta.4").tag_name=="v0.2.3","beta can see previews");
        var previews=new[]{new ClientUpdates.Release{tag_name="v0.3.0-rc.10"},
            new ClientUpdates.Release{tag_name="v0.3.0-beta.999"},new ClientUpdates.Release{tag_name="v0.4.0-rc.01"}};
        Assert(ClientUpdates.Latest(previews,"0.3.0-rc.2").tag_name=="v0.3.0-rc.10","RC follows beta");
        Assert(ClientUpdates.Latest(previews,"0.2.0")==null,"stable skips RC");
        Assert(Remote.CanUpgrade("0.3.0-rc.2","0.3.0-rc.10") && Remote.CanUpgrade("0.3.0-rc.10","0.3.0"),"RC ordering");
        var key=new Org.BouncyCastle.Crypto.Parameters.Ed25519PrivateKeyParameters(new Org.BouncyCastle.Security.SecureRandom());
        var signer=new Org.BouncyCastle.Crypto.Signers.Ed25519Signer();
        string digest;
        var file=Encoding.ASCII.GetBytes("fixture");
        using(var sha=System.Security.Cryptography.SHA256.Create())digest=BitConverter.ToString(sha.ComputeHash(file)).Replace("-","").ToLowerInvariant();
        var bytes=Encoding.UTF8.GetBytes(Preferences.Json.Serialize(new{schema=1,repository="WheaterW/VibeAnywhere",version="0.2.0-beta.25",windows=new{build=ClientUpdates.Build+1,size=file.Length,sha256=digest}}));
        signer.Init(true,key);signer.BlockUpdate(bytes,0,bytes.Length);
        var envelope=Preferences.Json.Serialize(new{payload=Convert.ToBase64String(bytes),signature=Convert.ToBase64String(signer.GenerateSignature())});
        var pkg=ClientUpdates.Verify(envelope,"0.2.0-beta.25",key.GeneratePublicKey().GetEncoded());
        pkg.Verify(file);Assert(true,"signed Windows manifest and package");
        file[0]^=1;
        try {pkg.Verify(file);throw new Exception("accepted altered archive");}catch(InvalidDataException){Assert(true,"reject altered archive");}
        var other=new Org.BouncyCastle.Crypto.Parameters.Ed25519PrivateKeyParameters(new Org.BouncyCastle.Security.SecureRandom());
        try {ClientUpdates.Verify(envelope,"0.2.0-beta.25",other.GeneratePublicKey().GetEncoded());throw new Exception("accepted wrong signer");}
        catch(InvalidDataException){Assert(true,"reject unexpected update signer");}
    }
    static void TestHosts() {
        var root=Path.Combine(Application.StartupPath,"alias-test");
        Directory.CreateDirectory(Path.Combine(root,"sub dir"));
        File.WriteAllText(Path.Combine(root,"sub dir","a.conf"),"Host extra\nInclude config\n");
        File.WriteAllText(Path.Combine(root,"config"),"Host a b *.example # ignore\nInclude \"sub dir/*.conf\"\n");
        var aliases=new System.Collections.Generic.HashSet<string>();
        Preferences.ReadConfig(root,Path.Combine(root,"config"),aliases,new System.Collections.Generic.HashSet<string>());
        Assert(aliases.SetEquals(new[]{"a","b","extra"}),"quoted SSH Include, wildcard, cycle and comments");
        var pref=new Preferences();
        var a=new Profile("first",0,18765);var b=new Profile("second",0,18765);
        pref.Remember(a);pref.Remember(b);pref.Touch(b.Key);
        Assert(pref.History().First().Host==b.Destination,"recent host order");
        Assert(Workspace.HtmlPath("/tmp/demo.HTML") && !Workspace.HtmlPath("/tmp/demo.html.exe") && !Workspace.HtmlPath("file:///a.html"),"large HTML path restriction");
    }
    static async Task TestZoom(MainWindow window,Workspace page) {
        var bar=window.Controls.OfType<ToolStrip>().Single();
        int initial=bar.Height;
        var key=new KeyEventArgs(Keys.Control|Keys.Shift|Keys.Oemplus);
        typeof(Control).GetMethod("OnKeyDown",System.Reflection.BindingFlags.NonPublic|System.Reflection.BindingFlags.Instance)
            .Invoke(page.Browser,new object[]{key});
        await Until(()=>window.Pref.ZoomPercent==110,"WebView Ctrl++ routed to host");
        Assert(key.Handled && key.SuppressKeyPress && bar.Height>initial &&
            window.AllPages.All(w=>Math.Abs(w.Browser.ZoomFactor-1.1)<.001),"one step zooms toolbar and all tabs");
        Assert(Preferences.Json.Deserialize<Preferences>(Preferences.Json.Serialize(window.Pref)).ZoomPercent==110 &&
            Preferences.Json.Deserialize<Preferences>("{}").ZoomPercent==100 &&
            Preferences.Json.Deserialize<Preferences>("{\"ZoomPercent\":-50}").ZoomPercent==100,"saved zoom, legacy and invalid preferences");
        Assert(!window.Shortcut(Keys.Oemplus) && !window.Shortcut(Keys.Control|Keys.Alt|Keys.OemMinus),"plain and AltGr input pass through");
        window.Shortcut(Keys.Control|Keys.Subtract);
        window.Shortcut(Keys.Control|Keys.OemMinus);
        await Until(()=>window.Pref.ZoomPercent==90,"keyboard zoom 90");
        Assert(window.Pref.ZoomPercent==90 && bar.Height<initial,"keyboard and keypad zoom out");
        window.Shortcut(Keys.Control|Keys.NumPad0);
        await Until(()=>window.Pref.ZoomPercent==100,"keyboard zoom 100");
        Assert(window.Pref.ZoomPercent==100 && bar.Height==initial,"reset restores original DPI layout");
        window.Shortcut(Keys.Control|Keys.Add);
        window.Shortcut(Keys.Control|Keys.Oemplus);
        await Until(()=>window.Pref.ZoomPercent==120,"keyboard zoom 120");
        Assert(window.Pref.ZoomPercent==120,"keypad plus and Ctrl+=");
        window.Shortcut(Keys.Control|Keys.D0);
        await Until(()=>window.Pref.ZoomPercent==100,"keyboard reset");
        var web=page.Browser.CoreWebView2;
        await web.ExecuteScriptAsync("window.oldZoom=window.workspacePreviewZoom; window.workspacePreviewZoom=n=>{window.zoomValue=n;return true;}");
        window.Shortcut(Keys.Control|Keys.Add);
        await web.ExecuteScriptAsync("window.workspacePreviewZoom=window.oldZoom");
        Assert(await web.ExecuteScriptAsync("window.zoomValue")=="1" && window.Pref.ZoomPercent==100,"preview zoom leaves workspace at 100%");
    }
    static async Task TestHDLayout(Workspace page) {
        var window=page.Owner;
        var normal=window.Size;
        var web=page.Browser.CoreWebView2;
        string saved=await web.ExecuteScriptAsync("JSON.stringify(workspaceLayout)");
        // Simulate a 720p display with a 48 logical pixel taskbar at 100% and 125%.
        foreach(int dpi in new[]{96,120}) {
            var work=new System.Drawing.Rectangle(0,0,1280,720-MainWindow.Px(48,dpi));
            var size=MainWindow.InitialSize(work,dpi);
            window.Size=new System.Drawing.Size(size.Width*window.DeviceDpi/dpi,size.Height*window.DeviceDpi/dpi);
            await Task.Delay(350);
            var fits=await web.ExecuteScriptAsync(@"(()=>{
                const pane=$('chat-pane').getBoundingClientRect();
                const send=$('send-message').getBoundingClientRect();
                return pane.height>=180 && pane.width>=500 && send.width>0 && send.bottom<=innerHeight+1 &&
                    send.right<=innerWidth+1 && $('footer-actions').scrollWidth<=$('footer-actions').clientWidth+1;
            })()");
            Assert(fits=="true","720p conversation, footer and send fit at DPI "+dpi);
        }
        window.Shortcut(Keys.Control|Keys.Oemplus);
        await Task.Delay(350);
        Assert(await web.ExecuteScriptAsync(@"(()=>{
            const project=$('project-toggle'), info=$('session-info-toggle');
            if(project.getAttribute('aria-expanded')!=='false' || info.getAttribute('aria-expanded')!=='false')return false;
            project.click(); info.click();
            const shown=$('sidebar').offsetWidth>0 && $('terminal-heading').offsetHeight>0;
            project.click(); info.click();
            return shown;
        })()")=="true","compact panels can be reopened");
        for(int i=0;i<5;i++)window.Shortcut(Keys.Control|Keys.Add);
        await Task.Delay(600);
        Assert(window.Pref.ZoomPercent==150 && await web.ExecuteScriptAsync(@"(()=>{
            const pane=$('chat-pane').getBoundingClientRect();
            return pane.height>=50 && $('show-list').offsetWidth>0 &&
                $('send-message').getBoundingClientRect().bottom<=innerHeight+1;
        })()")=="true","upper zoom limit retains conversation and session list access at 720p");
        window.Shortcut(Keys.Control|Keys.D0);
        window.Size=normal;
        await Task.Delay(350);
        Assert(await web.ExecuteScriptAsync("JSON.stringify(workspaceLayout)")==saved,"compact view preserves shared layout");
    }
    static async Task TestSessionActions(Workspace page) {
        // Use only the offline demo and record requests without sending terminal input.
        Assert(page.Demo,"session action fixture is offline");
        var web=page.Browser.CoreWebView2;
        string ready=await web.ExecuteScriptAsync(@"(()=>{
            const current=state.current;
            if (!current || current.kind==='shell') return false;
            window.exitCommands=[];
            sendSlash=command=>exitCommands.push(command);
            emptyNativePrompt=()=>true;
            current.attached=true;
            socket=activeView.socket={readyState:WebSocket.OPEN,close(){},send(){}};
            updateConnectionControls();
            return ['disconnect-session','close-terminal'].every(id=>!$(id))
              && !$('exit-session').hidden && !$('reconnect').hidden
              && !!document.querySelector('.session-tab.active .session-tab-close');
        })()");
        Assert(ready=="true","Windows keeps tab close, reconnect and exit without duplicate header actions");
        await TestHDLayout(page);
        string dialog=await web.ExecuteScriptAsync(@"(()=>{
            $('exit-session').click();
            const d=$('exit-confirm');
            return d.open && d.textContent.includes(state.current.title) && d.textContent.includes('/exit')
              && document.activeElement===d.querySelector('.secondary') && !exitCommands.length;
        })()");
        Assert(dialog=="true","exit confirmation identifies current session and defaults to cancel");
        await web.ExecuteScriptAsync("$('exit-confirm').querySelector('.secondary').click()");
        await Task.Delay(150);
        Assert(await web.ExecuteScriptAsync("!$('exit-confirm') && !exitCommands.length && state.current.attached")=="true","cancel leaves session attached");
        await web.ExecuteScriptAsync(@"$('exit-session').click(); socket=activeView.socket={readyState:WebSocket.OPEN,close(){}};
            $('exit-confirm').querySelector('.danger').click()");
        await Task.Delay(150);
        Assert(await web.ExecuteScriptAsync("!exitCommands.length")=="true","stale confirmation cannot exit a reconnected session");
        await web.ExecuteScriptAsync("$('exit-session').click();$('exit-confirm').querySelector('.danger').click()");
        await Task.Delay(150);
        Assert(await web.ExecuteScriptAsync("exitCommands.join(',')")=="\"exit\"","explicit confirmation requests exit exactly once");
        Assert(await web.ExecuteScriptAsync(@"(()=>{
            const current=state.current;
            const card=sessionCard(current);
            const disconnect=card.querySelector('.session-actions .secondary');
            if (disconnect.textContent.trim()!==uiText('断开')) return false;
            disconnect.click();
            return !current.attached && openSessions.has(current) && exitCommands.length===1;
        })()")=="true","session card disconnect keeps the tab without sending exit");
        Assert(await web.ExecuteScriptAsync(@"(()=>{
            const current=state.current;
            document.querySelector('.session-tab.active .session-tab-close').click();
            return !openSessions.has(current) && exitCommands.length===1;
        })()")=="true","tab close removes view without sending exit");
    }
    static async Task Run(MainWindow window) {
        var context=GetWindowDpiAwarenessContext(window.Handle);
        Assert(AreDpiAwarenessContextsEqual(context,new IntPtr(-4)),"native window PerMonitorV2");
        var nativeDpi=GetDpiForWindow(window.Handle);
        Assert(nativeDpi==window.DeviceDpi,"WinForms and HWND DPI agree: "+nativeDpi);
        TestPhone();
        TestUpdates();TestHosts();
        Assert(!Workspace.Allowed("http://127.0.0.1:8081/","http://127.0.0.1:8080"),"reject other ports");
        try { new Profile("-oProxyCommand=oops",0,18765); throw new Exception("invalid destination"); }
        catch (ArgumentException) { Assert(true,"reject SSH options"); }
        foreach(int dpi in new[]{96,120,144,192}) {
            foreach(var work in new[]{new System.Drawing.Rectangle(0,0,1280,672),new System.Drawing.Rectangle(0,0,1366,728),new System.Drawing.Rectangle(0,0,1920,1040),new System.Drawing.Rectangle(0,0,2560,1392),new System.Drawing.Rectangle(0,0,3840,2080)}) {
                var size=MainWindow.InitialSize(work,dpi);
                Assert(size.Width<=work.Width && size.Height<=work.Height && size.Width<=MainWindow.Px(1140,dpi),"DPI "+dpi+" / "+work.Width);
            }
        }
        Assert(Remote.Frame().Length>1000000,"verified Linux bootstrap frame");
        Assert(Remote.CanUpgrade("0.2.0-beta.23") && Remote.CanUpgrade("0.2.0-beta.24") && Remote.CanUpgrade("0.2.0-beta.25") &&
            !Remote.CanUpgrade(Remote.Release) && Remote.CanUpgrade("0.2.0-beta.27") && !Remote.CanUpgrade("0.2.1-beta.8","0.2.1-beta.7"),"optional upgrades never downgrade a current or newer release");
        Assert(Remote.CanUpgrade("0.1.9") && Remote.CanUpgrade("0.2.0") && !Remote.CanUpgrade("0.2.0-beta.023")
            && Remote.CanUpgrade("0.2.0-beta.100") && !Remote.CanUpgrade("0.2.0-beta.100","0.2.0-beta.26") && !Remote.CanUpgrade("unknown"),"compare release and beta versions numerically");
        var status=new Remote.Status{protocol=1,installed=true,healthy=true,canInstall=true,port=23456,version="0.2.0-beta.24"};
        Assert(Remote.Offer(status,true) && !Remote.Offer(status,false),"prompt on interactive connect only");
        status.version=Remote.Release;
        Assert(!Remote.Offer(status,true),"no repeat upgrade after another desktop updates the account");
        status.version="0.2.0-beta.24";
        status.canInstall=false;
        Assert(!Remote.Offer(status,true),"skip unavailable update");
        status.canInstall=true;status.protocol=2;
        Assert(!Remote.Offer(status,true),"do not replace other protocols");
        Assert(await Remote.Run(new Profile("fixture",0,18765),"fixture upload",Remote.Frame(),System.Threading.CancellationToken.None,20,Application.ExecutablePath)=="ok","binary SSH installer transport");
        window.ShowDemo();
        var wa=window.Pages.First();
        var wb=window.Active;
        await Until(()=>wa.Online && wb.Online,"two offline workspaces");
        await Until(()=>wa.Reported.Count>0 && wb.Reported.Count>0,"two tab reports");
        await Task.Delay(300);
        string state=await wb.Browser.CoreWebView2.ExecuteScriptAsync("JSON.stringify([displayClient,state.current?.title,document.querySelector('#workspace').hidden,document.body.innerText.slice(0,350)])");
        using(var shot=File.Create(Path.Combine(Application.StartupPath,"desktop.png")))await wb.Browser.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png,shot);
        Assert(window.Active==wb && state.Contains("Release checklist") && state.Contains("windows"),"real workspace loads B");
        var ui=wb.Browser.CoreWebView2;
        Assert(!ui.Settings.IsPinchZoomEnabled && !ui.Settings.IsZoomControlEnabled,"workspace zoom owned by desktop");
        await ui.ExecuteScriptAsync("commitDisplaySize('sidebar-width',322);commitDisplaySize('chat-width',683)");
        await Until(()=>window.Pref.Display!=null && window.Pref.Display.Contains("683"),"custom desktop widths saved");
        await Task.Delay(300);
        Assert(await wa.Browser.CoreWebView2.ExecuteScriptAsync("displaySizes['sidebar-width']===322 && displaySizes['chat-width']===683")=="true","custom widths shared across hosts");
        await ui.ExecuteScriptAsync("commitDisplaySize('sidebar-width',null);commitDisplaySize('chat-width',null)");
        window.Shortcut(Keys.F11);
        await Until(()=>wb.FocusMode,"F11 enters focus");
        window.Shortcut(Keys.F11);
        await Until(()=>!wb.FocusMode,"F11 restores desktop controls");
        var foreign=await wb.Browser.CoreWebView2.ExecuteScriptAsync("foreignTabs.map(t=>t.title)");
        Assert(foreign.Contains("Pagination test"),"foreign session from A");
        var ratio=await wb.Browser.CoreWebView2.ExecuteScriptAsync("Math.round(window.devicePixelRatio*96)");
        Assert(ratio==nativeDpi.ToString(),"WebView physical DPI: "+ratio);
        await TestZoom(window,wb);
        foreach(double scale in new[]{1.0,1.25,1.5,2.0}) {
            wb.Browser.ZoomFactor=scale;
            await Task.Delay(350);
            var metrics=await wb.Browser.CoreWebView2.ExecuteScriptAsync("[innerWidth,innerHeight,document.documentElement.scrollWidth,Math.round(document.querySelector('#workspace').getBoundingClientRect().bottom)]");
            var m=Preferences.Json.Deserialize<int[]>(metrics);
            Assert(m[2]<=m[0]+1 && m[3]<=m[1]+1,"WebView zoom "+scale+" "+metrics);
        }
        wb.Browser.ZoomFactor=1;
        await wb.Browser.CoreWebView2.ExecuteScriptAsync("document.getElementById('message').value='draft-after-refresh'");
        wb.Reload();
        await Task.Delay(1500);
        Assert(await wb.Browser.CoreWebView2.ExecuteScriptAsync("document.getElementById('message').value")=="\"draft-after-refresh\"","restore page snapshot");
        await wb.Browser.CoreWebView2.ExecuteScriptAsync("document.getElementById('message').value='crash-safe'");
        await wb.SaveDraft();
        wb.RecoverPage();
        await Task.Delay(1800);
        Assert(await wb.Browser.CoreWebView2.ExecuteScriptAsync("document.getElementById('message').value")=="\"crash-safe\"","reload renderer from background snapshot");
        window.MoveHost(wb,1);
        Assert(window.Pages.First()==wb && window.Active==wb,"reorder active host");
        window.Shortcut(Keys.Control|Keys.OemMinus);
        window.Detach();
        Assert(wb.Owner!=window && window.AllPages.Count()==2,"detach to a shared host window");
        Assert(Math.Abs(wb.Browser.ZoomFactor-.9)<.001 && wb.Owner.Controls.OfType<ToolStrip>().Single().Height==window.Controls.OfType<ToolStrip>().Single().Height,"detached host inherits zoom");
        wb.Owner.Shortcut(Keys.Control|Keys.D0);
        Assert(window.AllPages.All(w=>Math.Abs(w.Browser.ZoomFactor-1)<.001),"zoom reset applies across windows");
        window.Merge();
        Assert(wb.Owner==window && window.Windows.Count()==1 && window.Pages.Count()==2,"merge host windows");
        window.Tabs.SelectedTab=wb;
        Assert(await wb.Browser.CoreWebView2.ExecuteScriptAsync("document.getElementById('message').value")=="\"crash-safe\"","moving live tabs preserves draft");
        await wb.Browser.CoreWebView2.ExecuteScriptAsync("sendTabAction('activate',foreignTabs[0])");
        await Until(()=>window.Active==wa,"activate foreign tab");
        window.Language("en");
        await Task.Delay(250);
        Assert(await wa.Browser.CoreWebView2.ExecuteScriptAsync("uiLanguage.locale")=="\"en\"","switch workspace language");
        TestAbout(window,DialogResult.Yes);
        var bar=window.Controls.OfType<ToolStrip>().Single();
        var normal=window.Size;
        window.Size=window.MinimumSize;
        await Task.Delay(500);
        Assert(wa.State.Contains("Offline") && bar.Items["choose"].Placement==ToolStripItemPlacement.Main,"English narrow toolbar");
        Assert(bar.Items["connect"].Text=="Disconnect host" && bar.Items["connect"].Placement==ToolStripItemPlacement.Main,"English host action fits narrow toolbar");
        TestReview(window,wa,wb,DialogResult.No);
        string fits=await wa.Browser.CoreWebView2.ExecuteScriptAsync("(()=>{const f=document.getElementById('footer-actions');return f.scrollWidth<=f.clientWidth+1 && ['resume-current','fork-current'].every(id=>document.getElementById(id).getBoundingClientRect().right<=innerWidth+1)})()");
        Assert(fits=="true","narrow footer actions fit without horizontal scrolling");
        window.ShowBar(false);
        window.Tabs.SelectedTab=wb;
        Assert(!bar.Visible,"manual toolbar visibility persists between hosts");
        window.ShowBar(true);
        window.Language("zh-CN");
        Assert(wb.State.Contains("离线演示") && bar.Visible,"Chinese connection status");
        TestAbout(window,DialogResult.Cancel);
        TestReview(window,wa,wb,DialogResult.Yes);
        TestReview(window,wa,wb,DialogResult.Cancel);
        var third=new Workspace(new Profile("third",0,18765));
        window.Tabs.TabPages.Add(third);window.Tabs.SelectedTab=third;
        var interrupted=new Remote.StartupReview(new[]{wa,wb,third});
        var cancelled=interrupted.Checked(third,"0.2.0-beta.23");
        CloseButton(window,third).PerformClick();
        interrupted.Failed(wa);await interrupted.Checked(wb,null);
        Assert(cancelled.IsCompleted && cancelled.Result==DialogResult.Cancel && window.Active==wb,"closed and unreachable hosts do not block startup");
        window.Size=normal;
        await Task.Delay(250);
        Assert(bar.Items["connect"].Text=="断开主机","Chinese disconnect explains host scope");
        await TestSessionActions(wb);
        CloseButton(window,wb).PerformClick();
        Assert(wb.IsDisposed && window.Active==wa,"close active host selects adjacent host");
        CloseButton(window,wa).PerformClick();
        Assert(!window.Pages.Any() && window.Active==null,"close last remaining host returns home");
        await TestBrowserRecovery(window);
        string path = Application.ExecutablePath;
        var denied=new Workspace(new Profile("bad",0,18765),path);
        window.Tabs.TabPages.Add(denied);window.Tabs.SelectedTab=denied;denied.Connect();
        await Until(()=>!denied.Busy && denied.Controls.OfType<Label>().Any(c=>c.Visible && c.Text.Contains("验证失败")),"failed verification shows inline error");
        window.CloseTab();
        using (var bad = new Tunnel(path)) {
            try { await bad.Open(new Profile("bad",0,18765),Tunnel.FreePort()); throw new Exception("invalid proof accepted"); }
            catch (InvalidDataException) { Assert(true,"reject incorrect service proof"); }
        }
        var pages = new Workspace[2];
        var views = new WebView2[2];
        for (int i=0;i<2;i++) {
            string host = i==0?"demo-a":"demo-b";
            var page = new Workspace(new Profile(host,0,18765),path);
            pages[i]=page;
            window.Tabs.TabPages.Add(page);
            window.Tabs.SelectedTab=page;
            var view = page.Browser;
            views[i]=view;
            page.Connect();
            await Until(()=>view.CoreWebView2!=null && view.CoreWebView2.DocumentTitle==host, "authenticated WebView2 "+host);
        }
        var a = views[0].CoreWebView2;
        var b = views[1].CoreWebView2;
        var ca = await a.CookieManager.GetCookiesAsync(a.Source);
        var cb = await b.CookieManager.GetCookiesAsync(b.Source);
        Assert(ca.Count==1 && cb.Count==1 && ca[0].IsHttpOnly && ca[0].Value!=cb[0].Value,"isolated HttpOnly cookies");
        var childA = Process.GetProcessById(Int32.Parse(await a.ExecuteScriptAsync("window.pid")));
        var childB = Process.GetProcessById(Int32.Parse(await b.ExecuteScriptAsync("window.pid")));
        pages[1].RouteChanged(false);
        pages[1].RouteChanged(true);
        pages[1].CheckConnection(true,true);
        await Until(()=>b.DocumentTitle=="restored","resume and renew without rebuilding SSH");
        Assert(!childB.HasExited,"renewal keeps original tunnel");
        string downloaded=null;
        pages[1].DownloadHTML(b,"/tmp/large+preview.html",file=>downloaded=file);
        await Until(()=>downloaded!=null,"authenticated HTML download completion");
        Assert(File.ReadAllText(downloaded)=="fixture","downloaded bytes match");
        File.Delete(downloaded);
        await b.ExecuteScriptAsync("window.workspaceOpenFileFromNative=x=>document.title=JSON.parse(x).path");
        pages[1].QueueFile("{\"path\":\"test.md\"}");
        await Until(()=>b.DocumentTitle=="test.md","deliver queued file to connected workspace");
        await Task.Delay(300);
        await b.ExecuteScriptAsync("document.title='dropping';document.querySelector('input').value='unsent'");
        await b.ExecuteScriptAsync("void fetch('/drop').catch(()=>{})");
        await Until(()=>childB.HasExited && b.DocumentTitle=="restored","automatic reconnect after dropped transport");
        Assert(await b.ExecuteScriptAsync("document.querySelector('input').value")=="\"unsent\"","preserve draft");
        Assert(a.DocumentTitle=="demo-a" && !childA.HasExited,"other host remains connected");
        CloseButton(window,pages[0]).PerformClick();
        Assert(childA.WaitForExit(2000),"closing background tab terminates its transport");
        Assert(window.Active==pages[1] && pages[1].Online && await b.ExecuteScriptAsync("document.querySelector('input').value")=="\"unsent\"","closing background tab preserves active connection and draft");
        await b.ExecuteScriptAsync("document.querySelector('input').value='';window.workspaceHasUnsavedInput=()=>false");
        window.ToggleConnection();
        await Until(()=>pages[1].IsDisposed,"disconnect after draft check");
        Assert(window.Active!=null && window.Active.Name==pages[1].Name && !window.Active.Online && pages[1].IsDisposed,"disconnect retains offline host");
        window.ToggleConnection();
        await Until(()=>window.Active.Online,"reconnect retained host");
        window.CloseTab();
    }
    [STAThread]
    static int Main(string[] args) {
        if (args.Length>0) { Fixture(args); return 0; }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        int result=1;
        using (var window=new MainWindow(true) { ShowInTaskbar=false, Opacity=0 }) {
            window.Shown += async delegate {
                try { await Run(window); result=0; }
                catch (Exception ex) {
                    Console.Error.WriteLine(ex);
                    foreach (TabPage p in window.Tabs.TabPages)
                        if (p is Workspace) Console.Error.WriteLine(((Workspace)p).State);
                } finally { window.Close(); }
            };
            Application.Run(window);
        }
        return result;
    }
}
