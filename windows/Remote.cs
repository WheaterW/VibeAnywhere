using System;
using System.IO;
using System.Diagnostics;
using System.Linq;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal static class Remote {
    static Remote() {
        // .NET Framework opens a text writer before exposing the raw SSH pipe.
        // A UTF-8 BOM there corrupts the eight-byte bootstrap length.
        if (Console.InputEncoding.CodePage == 65001 && Console.InputEncoding.GetPreamble().Length != 0) {
            try { Console.InputEncoding = new UTF8Encoding(false); }
            catch (IOException) {
                // A GUI process without a console cannot set the console code page.
                // BOM-free UTF-16LE leaves it untouched. Only BaseStream is used.
                Console.InputEncoding = new UnicodeEncoding(false, false);
            }
        }
    }
    const string Python="for py in \"$HOME/.vibe-anywhere/current/.venv/bin/python\" python3.12 python3 python3.14 python3.13 python3.11 python3.10; do if \"$py\" -I -c 'import sys;sys.exit(not (3,10)<=sys.version_info[:2]<=(3,14))' </dev/null 2>/dev/null; then exec \"$py\" -I ";
    const string End="; fi; done; echo 'Python 3.10 - 3.14 required' >&2; exit 1";
    const string Loader="import sys;s=sys.stdin.buffer;n=int.from_bytes(s.read(8),\"big\");assert 0<n<=1048576;b=s.read(n);assert len(b)==n;sys.argv=[\"bootstrap.py\",\"install\",\"-\",sys.argv[1]];exec(compile(b,\"bootstrap.py\",\"exec\"),{\"__name__\":\"__main__\",\"__file__\":\"bootstrap.py\",\"BOOTSTRAP_SOURCE\":b})";
    internal static byte[] Verified(string name,string hash) {
        var bytes=File.ReadAllBytes(Path.Combine(Application.StartupPath,"remote",name));
        using(var sha=SHA256.Create()) if(BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant()!=hash)throw new InvalidDataException("安装文件校验失败 "+name);
        return bytes;
    }
    internal static byte[] Frame() {
        var bootstrap=Verified("bootstrap.py",Bundle.BootstrapHash);
        var payload=Verified("server.tar.gz",Bundle.ServerHash);
        using(var output=new MemoryStream()) {
            var size=BitConverter.GetBytes(System.Net.IPAddress.HostToNetworkOrder((long)bootstrap.Length));
            output.Write(size,0,8);output.Write(bootstrap,0,bootstrap.Length);output.Write(payload,0,payload.Length);return output.ToArray();
        }
    }
    internal static string Args(Profile p,string command) {
        string args=Tunnel.Arguments(p,1,"");
        return args.Substring(0,args.IndexOf("-L ",StringComparison.Ordinal))+"-o ClearAllForwardings=yes -- "+p.Destination+" \""+command.Replace("\"","\\\"")+"\"";
    }
    internal static async Task<string> Run(Profile p,string command,byte[] input,CancellationToken ct,int seconds=20,string executable=null) {
        using(var timeout=CancellationTokenSource.CreateLinkedTokenSource(ct))
        using(var proc=new Process()) {
            proc.StartInfo=new ProcessStartInfo(executable??Path.Combine(Environment.SystemDirectory,@"OpenSSH\ssh.exe"),Args(p,command)) {
                UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardErrorEncoding=Encoding.UTF8 };
            ct.ThrowIfCancellationRequested();
            proc.Start();timeout.CancelAfter(seconds*1000);
            using(timeout.Token.Register(()=>{try{if(!proc.HasExited)proc.Kill();}catch(Exception){}})) {
                var stdout=proc.StandardOutput.ReadToEndAsync();var stderr=proc.StandardError.ReadToEndAsync();
                try {
                    using(var s=proc.StandardInput.BaseStream) await s.WriteAsync(input,0,input.Length,timeout.Token);
                } catch(IOException) {}
                var output=await stdout;var error=(await stderr).Trim();
                await Task.Run(()=>proc.WaitForExit());
                timeout.Token.ThrowIfCancellationRequested();
                var line=output.Split('\n').LastOrDefault(t=>t.StartsWith("VIBE-ANYWHERE ",StringComparison.Ordinal));
                if(proc.ExitCode!=0 || line==null || line.Length>65536)throw new InvalidDataException(error.Length>0?error.Substring(0,Math.Min(error.Length,900)):"未收到远端工作台响应。");
                return line.Substring("VIBE-ANYWHERE ".Length).TrimEnd('\r');
            }
        }
    }
    internal sealed class Status {
        public int protocol {get;set;}
        public int? port {get;set;}
        public bool healthy {get;set;}
        public bool installed {get;set;}
        public bool canInstall {get;set;}
        public bool canProvidePython {get;set;}
        public string version {get;set;}
        public string[] issues {get;set;}
    }
    internal static async Task<Status> Probe(Profile p,CancellationToken ct) {
        return Preferences.Json.Deserialize<Status>(await Run(p,Python+"- status"+End,Verified("bootstrap.py",Bundle.BootstrapHash),ct));
    }
    internal const string Release=Bundle.Version;
    static bool Numeric(string part) {return part.All(c=>c>='0' && c<='9');}
    internal static bool CanUpgrade(string version,string target=Release) {
        if(version==null || !Regex.IsMatch(version,@"\A[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?:-[a-z0-9]+(?:\.[a-z0-9]+)*)?\z"))return false;
        var a=version.Split('-');var b=target.Split('-');
        var left=a.Length==1?new string[0]:a[1].Split('.');
        var right=b.Length==1?new string[0]:b[1].Split('.');
        if(left.Any(x=>x.Length>1 && x[0]=='0' && Numeric(x)))return false;
        int core=new Version(a[0]).CompareTo(new Version(b[0]));
        if(core!=0)return core<0;
        if(left.Length==0)return false;
        if(right.Length==0)return true;
        for(int i=0;i<Math.Min(left.Length,right.Length);i++) {
            string l=left[i],r=right[i];
            if(l==r)continue;
            if(Numeric(l)!=Numeric(r))return Numeric(l);
            if(Numeric(l) && l.Length!=r.Length)return l.Length<r.Length;
            return String.CompareOrdinal(l,r)<0;
        }
        return left.Length<right.Length;
    }
    internal static bool Healthy(Status s) {
        return s.installed && s.healthy && s.protocol==1 && s.port>0 && s.port<=65535;
    }
    internal static bool Offer(Status s,bool interactive) {
        return interactive && Healthy(s) && s.canInstall && CanUpgrade(s.version);
    }
    // All callbacks run on the UI thread. Closed or unreachable hosts must not block the others.
    internal sealed class StartupReview {
        readonly HashSet<Workspace> pending;
        readonly Dictionary<Workspace,string> offers=new Dictionary<Workspace,string>();
        readonly TaskCompletionSource<DialogResult> decision=new TaskCompletionSource<DialogResult>(TaskCreationOptions.RunContinuationsAsynchronously);
        internal StartupReview(IEnumerable<Workspace> pages) {
            pending=new HashSet<Workspace>(pages);
            foreach(var page in pending)page.Disposed+=Removed;
        }
        void Removed(object sender,EventArgs args) {
            var page=(Workspace)sender;
            offers.Remove(page);
            Checked(page,null);
        }
        internal void Failed(Workspace page) {Checked(page,null);}
        internal Task<DialogResult> Checked(Workspace page,string version) {
            if(pending.Remove(page)) {
                if(version!=null)offers.Add(page,version);
                else page.Disposed-=Removed;
                if(pending.Count==0) {
                    foreach(var w in offers.Keys)w.Disposed-=Removed;
                    var owner=offers.Keys.Select(w=>w.Owner).FirstOrDefault(o=>o!=null && !o.Disposing && !o.IsDisposed);
                    try {
                        decision.SetResult(owner==null?DialogResult.Cancel:Dialogs.Upgrade(owner,
                            offers.Select(pair=>pair.Key.Text+"    "+pair.Value).ToArray()));
                    } catch(Exception ex) {decision.SetException(ex);}
                }
            }
            return decision.Task;
        }
    }
    internal static Task<string> Install(Profile p,CancellationToken ct) {
        return Run(p,Python+"-c '"+Loader+"' "+Bundle.ServerHash+End,Frame(),ct,600);
    }
    static readonly SemaphoreSlim installer=new SemaphoreSlim(1,1);
    internal static async Task<Profile> Prepare(Workspace w,Profile p,CancellationToken ct,bool interactive,StartupReview review) {
        Status s;
        try {s=await Probe(p,ct);}
        catch {if(review!=null)review.Failed(w);throw;}
        ct.ThrowIfCancellationRequested();
        bool required=!Healthy(s),offer=Offer(s,interactive),install=false;
        if(offer)w.Report(w.Owner.L("等待确认更新…","Waiting for update approval…"),false);
        var batch=review==null?null:review.Checked(w,offer?s.version:null);
        if(offer) {
            var choice=batch==null?Dialogs.Upgrade(w.Owner,new[]{w.Text+"    "+s.version}):await batch;
            ct.ThrowIfCancellationRequested();
            if(choice!=DialogResult.Yes && choice!=DialogResult.No)throw new InvalidDataException(w.Owner.L("已取消连接。","Connection cancelled."));
            install=choice==DialogResult.Yes;
        } else if(required) {
            if(!interactive)throw new InvalidDataException(w.Owner.L("工作台需要修复，请手动重新连接。","Workspace needs repair. Reconnect manually."));
            if(s.installed && (s.protocol!=1 || (s.version!=Release && !CanUpgrade(s.version))))
                throw new InvalidDataException(w.Owner.L("请使用与远端版本匹配的客户端检查或修复。","Use a matching client to repair this workspace."));
            if(!s.canInstall && !s.canProvidePython)throw new InvalidDataException(String.Join("\n",s.issues??new[]{"Linux prerequisites missing"}));
            var prompt=p.Destination+"\n"+(s.version??"")+" → "+Release+"\n"+w.Owner.L("将通过 SSH 安装或更新 ~/.vibe-anywhere 下的工作台并启动用户服务。","Install or update ~/.vibe-anywhere over SSH and start the user service.")+
                (s.canProvidePython&&!s.canInstall?"\n"+w.Owner.L("需要下载并安装专用 Python。","Requires a managed Python download."):"");
            if(MessageBox.Show(w.Owner,prompt,"Vibe Anywhere",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)
                throw new InvalidDataException(w.Owner.L("已取消安装。","Installation cancelled."));
            install=true;
        }
        if(install) {
            w.Report(w.Owner.L("等待安装…","Waiting to install…"),false);
            await installer.WaitAsync(ct);
            try {
                ct.ThrowIfCancellationRequested();
                w.Report(w.Owner.L("正在上传并安装工作台…","Installing workspace…"),false);
                Exception failure=null;
                try { await Install(p,ct); }
                catch(Exception ex) { failure=ex; }
                ct.ThrowIfCancellationRequested();
                try { s=await Probe(p,ct); }
                catch(Exception ex) {
                    if(failure==null)throw;
                    throw new IOException(failure.Message+"\n"+ex.Message,failure);
                }
                ct.ThrowIfCancellationRequested();
                if(failure==null && s.version!=Release)
                    throw new IOException(w.Owner.L("未能确认远端工作台已切换到 ","Could not confirm workspace version ")+Release);
                if(failure!=null && s.version!=Release) {
                    if(!Healthy(s))throw failure;
                    MessageBox.Show(w,w.Owner.L("安装未完成，将连接已验证可用的版本。","Installation failed. Connecting to the verified working version.")+
                        "\n"+s.version+"\n\n"+failure.Message,"Vibe Anywhere",MessageBoxButtons.OK,MessageBoxIcon.Warning);
                }
            } finally { installer.Release(); }
        }
        if(!Healthy(s))throw new InvalidDataException("工作台健康检查失败。");
        return new Profile(p.Destination,p.SshPort,p.ServicePort==18765?s.port.Value:p.ServicePort);
    }
}
