using System;
using System.Drawing;
using System.Linq;
using System.Net.NetworkInformation;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

internal sealed partial class Workspace {
    DateTime verified,nextCheck,nextCapture,lastCrash;
    int missed,crashes,revision;
    bool checking,waiting,resume,capturing;
    string background;
    internal Workspace DisconnectedCopy() {return new Workspace(Target,sshPath);}
    internal void MovePreviews() {foreach(var f in previews.ToArray())if(!f.IsDisposed)f.Owner=Owner;}
    static string NetworkName() {
        try {
            return String.Join(", ",NetworkInterface.GetAllNetworkInterfaces()
                .Where(n=>n.NetworkInterfaceType!=NetworkInterfaceType.Loopback && n.OperationalStatus==OperationalStatus.Up)
                .Select(n=>n.Name).Take(4));
        } catch(NetworkInformationException){return "—";}
    }
    void WatchNetwork(bool enable) {
        if(enable) {
            SystemEvents.PowerModeChanged+=Power;
            NetworkChange.NetworkAvailabilityChanged+=Availability;
            NetworkChange.NetworkAddressChanged+=Address;
        } else {
            SystemEvents.PowerModeChanged-=Power;
            NetworkChange.NetworkAvailabilityChanged-=Availability;
            NetworkChange.NetworkAddressChanged-=Address;
        }
    }
    void Power(object sender,PowerModeChangedEventArgs e) {if(e.Mode==PowerModes.Resume)NetworkEvent(true);}
    void Availability(object sender,NetworkAvailabilityEventArgs e) {NetworkEvent(e.IsAvailable);}
    void Address(object sender,EventArgs e) {NetworkEvent(NetworkInterface.GetIsNetworkAvailable());}
    void NetworkEvent(bool available) {
        if(closed || !IsHandleCreated)return;
        try {BeginInvoke(new Action(()=>RouteChanged(available)));}catch(InvalidOperationException){}
    }
    internal void RouteChanged(bool available) {
        if(closed || !configured || Demo || Owner==null)return;
        waiting=!available;
        if(waiting) {Report(Owner.L("自动重连中 · 等待网络恢复","Reconnecting · waiting for network"),false,Color.DarkGoldenrod);return;}
        resume=true;
        nextCheck=DateTime.UtcNow.AddMilliseconds(750);
        if(!Online && !Busy && (failures>0 || retryAt!=DateTime.MaxValue)){failures=0;retryAt=nextCheck;}
    }
    void AcceptLogin(Login login) {
        SetCookie(Browser.CoreWebView2,login.cookie);
        version=login.version;
        verified=DateTime.UtcNow;
        nextCheck=verified.AddSeconds(60);
        renew=verified.AddSeconds(login.cookie.maxAge-Math.Min(120,login.cookie.maxAge/2));
    }
    void Tick() {
        if(Busy||closed||Owner==null)return;
        var now=DateTime.UtcNow;
        if(Online && loaded && now>=nextCapture && Owner.Active==this) {
            nextCapture=now.AddSeconds(15);CaptureDraft();
        }
        if(Demo||waiting||checking)return;
        if(Online && !tunnel.Alive)Connect(false);
        else if(Online && (now>=nextCheck || (now>=renew && missed==0)))CheckConnection(resume);
        else if(now>=retryAt)Connect(false);
    }
    internal async void CheckConnection(bool restore,bool forceRenew=false) {
        if(closed || Busy || Demo || !Online || checking || waiting)return;
        var current=tunnel;
        checking=true;resume=false;
        try {
            if(forceRenew || DateTime.UtcNow>=renew) {
                var login=await current.Renew(resolved);
                if(closed || current!=tunnel || !Online)return;
                AcceptLogin(login);
                if(loaded && pageVersion!=version) { await ReloadWithSnapshot(); return; }
            } else await current.Probe();
            if(closed || current!=tunnel || !Online || waiting)return;
            verified=DateTime.UtcNow;nextCheck=verified.AddSeconds(60);missed=0;
            if(restore && loaded)Script("void window.workspaceReconnected?.().catch(console.error)");
            if(!failed)Report(ConnectedText(),false);
        }catch(Exception) {
            if(closed || current!=tunnel || !Online || waiting)return;
            if(++missed>=2 || !current.Alive)Connect(false);
            else {
                nextCheck=DateTime.UtcNow.AddSeconds(2);resume=true;
                Report(Owner.L("自动重连中","Reconnecting"),false,Color.DarkGoldenrod);
            }
        }finally{checking=false;}
    }
    internal async void CaptureDraft() {await SaveDraft();}
    internal async Task SaveDraft() {
        if(closed || !loaded || !configured || !Online || capturing)return;
        int id=++revision;
        capturing=true;
        try {
            var raw=await Browser.CoreWebView2.ExecuteScriptAsync("window.workspaceSnapshot?.(2097152)??null");
            if(!closed && loaded && id==revision && raw.Length<=4194304 && raw.StartsWith("{"))background=raw;
        } catch(Exception){} finally{capturing=false;}
    }
    internal void RecoverPage() {
        if(closed || !configured)return;
        revision++;loaded=false;
        if(snapshot==null)snapshot=background;
        var now=DateTime.UtcNow;
        if((now-lastCrash).TotalSeconds>60)crashes=0;
        lastCrash=now;
        if(++crashes>2){Report(Owner.L("页面反复退出，请手动刷新。","Page crashed repeatedly. Reload manually."),true);return;}
        if(!Online)return;
        reloads++;
        try{Browser.Reload();}catch(Exception ex){Report(ex.Message,true);}
    }
}
