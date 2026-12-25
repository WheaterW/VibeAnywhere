using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal sealed class Profile {
    public string Destination { get; private set; }
    public int SshPort { get; private set; }
    public int ServicePort { get; private set; }
    public string Key { get { return Destination + " · " + (SshPort == 0 ? "SSH" : SshPort.ToString()) + " / " + ServicePort; } }
    public Profile(string destination, int sshPort, int servicePort) {
        if (!Regex.IsMatch(destination, @"\A(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.:-]*\z")
            || destination.Length > 300 || sshPort < 0 || sshPort > 65535 || servicePort < 1 || servicePort > 65535)
            throw new ArgumentException("请填写 SSH 别名或 user@host，并检查端口。");
        Destination = destination;
        SshPort = sshPort;
        ServicePort = servicePort;
    }
}

internal sealed class Login {
    public sealed class Ticket {
        public string name { get; set; }
        public string value { get; set; }
        public int maxAge { get; set; }
    }
    public int port { get; set; }
    public int protocol { get; set; }
    public string version { get; set; }
    public string proof { get; set; }
    public bool authenticated { get; set; }
    public Ticket cookie { get; set; }

    public static Login Parse(string json, int port) {
        var data = new JavaScriptSerializer().Deserialize<Login>(json);
        if (data == null || data.port != port || data.protocol != 1 || String.IsNullOrEmpty(data.version)
            || !Regex.IsMatch(data.proof ?? "", @"\A[0-9a-f]{64}\z") || data.cookie == null
            || data.cookie.name != "vibe_anywhere_auth" || data.cookie.maxAge < 1 || data.cookie.maxAge > 28800
            || !Regex.IsMatch(data.cookie.value ?? "", @"\A[0-9]{1,12}\.[0-9a-f]{64}\z"))
            throw new InvalidDataException("请核对工作台端口、协议及远端服务版本。");
        return data;
    }
    public string service { get; set; }
    public async Task Verify(string origin, string nonce, CancellationToken token) {
        using (var client = new HttpClient(new HttpClientHandler {
            AllowAutoRedirect = false, UseProxy = false, UseCookies = false
        })) {
            client.Timeout = TimeSpan.FromSeconds(5);
            client.MaxResponseContentBufferSize = 8192;
            for (int step = 0; step < 2; step++) {
                // Send the credential only after the unauthenticated challenge matches.
                if (step == 1) client.DefaultRequestHeaders.Add("Cookie", cookie.name + "=" + cookie.value);
                using (var response = await client.GetAsync(origin + "/api/status?challenge=" + nonce, token)) {
                    if (response.StatusCode != HttpStatusCode.OK) throw new InvalidDataException("工作台拒绝了状态检查。");
                    var actual = new JavaScriptSerializer().Deserialize<Login>(await response.Content.ReadAsStringAsync());
                    if (actual == null || actual.service != "vibe-anywhere" || actual.protocol != protocol
                        || actual.version != version || actual.proof != proof || (step == 1 && !actual.authenticated))
                        throw new InvalidDataException("工作台身份或登录验证失败，连接已停止。");
                }
            }
        }
    }
}

internal sealed class Tunnel : IDisposable {
    readonly string executable;
    internal Tunnel(string path = null) {
        executable = path ?? Path.Combine(Environment.SystemDirectory, @"OpenSSH\ssh.exe");
    }
    readonly Process process = new Process();
    readonly CancellationTokenSource stop = new CancellationTokenSource();
    public bool Alive { get { return !stop.IsCancellationRequested && process.Id > 0 && !process.HasExited; } }
    bool started;
    public static int FreePort() {
        var socket = new TcpListener(IPAddress.Loopback, 0);
        socket.ExclusiveAddressUse = true;
        socket.Start();
        try { return ((IPEndPoint)socket.LocalEndpoint).Port; }
        finally { socket.Stop(); }
    }
    internal static string Arguments(Profile p, int local, string nonce) {
        return "-T -S none -o ControlMaster=no -o BatchMode=yes -o StrictHostKeyChecking=yes " +
            "-o ExitOnForwardFailure=yes -o ConnectTimeout=8 -o ServerAliveInterval=10 -o ServerAliveCountMax=2 " +
            "-o ForkAfterAuthentication=no -o RemoteCommand=none -o PermitLocalCommand=no " +
            "-o ForwardAgent=no -o ForwardX11=no -o Tunnel=no " +
            (p.SshPort == 0 ? "" : "-p " + p.SshPort + " ") +
            "-L 127.0.0.1:" + local + ":127.0.0.1:" + p.ServicePort + " -- " + p.Destination +
            " \"\\\"$HOME/.vibe-anywhere/current/.venv/bin/python\\\" -I " +
            "\\\"$HOME/.vibe-anywhere/bin/bootstrap.py\\\" session " + nonce + " && /bin/cat >/dev/null\"";
    }
    static string Challenge() {
        var bytes = new byte[32];
        using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
        return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
    }
    string nonce,origin;
    Login session;
    internal Task Probe() {
        return session.Verify(origin,nonce,stop.Token);
    }
    internal async Task<Login> Renew(Profile profile) {
        string next=Challenge();
        string command="\"$HOME/.vibe-anywhere/current/.venv/bin/python\" -I \"$HOME/.vibe-anywhere/bin/bootstrap.py\" session "+next;
        var data=await Remote.Run(profile,command,new byte[0],stop.Token,18,executable);
        var refreshed=Login.Parse(data,profile.ServicePort);
        await refreshed.Verify(origin,next,stop.Token);
        stop.Token.ThrowIfCancellationRequested();
        nonce=next;session=refreshed;
        return refreshed;
    }
    public async Task<Login> Open(Profile p, int port) {
        nonce=Challenge();
        origin="http://127.0.0.1:"+port;
        process.StartInfo = new ProcessStartInfo(executable, Arguments(p,port,nonce)) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true, StandardErrorEncoding = Encoding.UTF8
        };
        var token = stop.Token;
        stop.CancelAfter(25000);
        process.Start();
        started = true;
        using (token.Register(Kill)) {
            var errors = process.StandardError.ReadToEndAsync();
            const string marker = "VIBE-ANYWHERE ";
            string line;
            while ((line = await process.StandardOutput.ReadLineAsync()) != null) {
                if (!line.StartsWith(marker, StringComparison.Ordinal)) continue;
                if (line.Length > 8192) throw new InvalidDataException("远端响应过长。");
                Login login;
                try { login = Login.Parse(line.Substring(marker.Length), p.ServicePort); }
                catch (InvalidDataException) { throw; }
                catch (Exception) { throw new InvalidDataException("无法识别远端登录响应。"); }
                await login.Verify(origin, nonce, token);
                session=login;
                stop.CancelAfter(Timeout.Infinite);
                token.ThrowIfCancellationRequested();
                if (!Alive) throw new IOException("SSH 已断开。");
                return login;
            }
            string detail = (await errors).Trim();
            token.ThrowIfCancellationRequested();
            if (detail.Contains("Host key verification failed") || detail.Contains("HOST IDENTIFICATION HAS CHANGED"))
                throw new InvalidDataException("主机密钥未知或已变更。请通过可信渠道核对指纹后，在 OpenSSH 中确认。");
            if (detail.Contains("Permission denied")) throw new InvalidDataException("SSH 登录失败，请检查用户名、密钥和 ssh-agent。");
            if (detail.Contains("cannot listen") || detail.Contains("forwarding") || detail.Contains("Address already in use"))
                throw new InvalidDataException("本地端口被占用或转发失败，请关闭此标签后重新连接。");
            throw new IOException(detail.Length == 0 ? "SSH 已结束，请确认远端工作台已安装。" : detail.Substring(0,Math.Min(600,detail.Length)));
        }
    }
    void Kill() {
        try { if (started && !process.HasExited) process.Kill(); }
        catch (InvalidOperationException) {}
        catch (System.ComponentModel.Win32Exception) {}
    }
    public void Dispose() {
        if (stop.IsCancellationRequested && !started) return;
        stop.Cancel();
        Kill();
        if (started) process.WaitForExit(1200);
        process.Dispose();
        started = false;
    }
}
