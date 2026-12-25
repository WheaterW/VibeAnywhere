using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Net;
using System.Net.Sockets;
using System.Net.NetworkInformation;
using System.Threading;
using System.Threading.Tasks;
using System.Drawing;
using System.Windows.Forms;
using System.Diagnostics;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using QRCoder;
using Org.BouncyCastle.Crypto.Modes;
using Org.BouncyCastle.Crypto.Engines;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Security;
using Org.BouncyCastle.Asn1.Sec;

internal static class PhoneDialog {
    static string Tool(string name,string args,bool missing=false) {
        using(var p=Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,@"OpenSSH\"+name+".exe"),args) {
            CreateNoWindow=true,UseShellExecute=false,RedirectStandardOutput=true,RedirectStandardError=true })) {
            var output=p.StandardOutput.ReadToEndAsync();var error=p.StandardError.ReadToEndAsync();
            if(!p.WaitForExit(8000)){p.Kill();throw new TimeoutException();}
            if(p.ExitCode!=0&&!(missing&&p.ExitCode==1))throw new IOException(error.Result);
            return output.Result;
        }
    }
    static object Endpoint(Profile profile,out string jump) {
        string args="-G -T -o BatchMode=yes "+(profile.SshPort==0?"":"-p "+profile.SshPort+" ")+"-- "+profile.Destination;
        var fields=new Dictionary<string,string>();
        foreach(var line in Tool("ssh",args).Split('\n')) {
            int i=line.IndexOf(' ');if(i>0)fields[line.Substring(0,i)]=line.Substring(i+1).Trim();
        }
        fields.TryGetValue("proxyjump",out jump);
        if(fields.ContainsKey("proxycommand"))throw new IOException("ProxyCommand is not supported.");
        string address=fields["hostname"],user=fields["user"];int port=Int32.Parse(fields["port"]);
        if(!Regex.IsMatch(address,@"^[\w:][\w.:-]{0,252}$")||!Regex.IsMatch(user,@"^[\w][\w.-]{0,63}$"))throw new IOException("Invalid SSH endpoint");
        string name=fields.ContainsKey("hostkeyalias")?fields["hostkeyalias"]:port==22?address:"["+address+"]:"+port;
        if(!Regex.IsMatch(name,@"^[\w.:\[\]-]+$"))throw new IOException("Invalid host alias");
        var keys=new Dictionary<string,string>();
        foreach(string field in new[]{"userknownhostsfile","globalknownhostsfile"}) {
            if(!fields.ContainsKey(field))continue;
            foreach(string raw in fields[field].Split(' ')) {
                string path=raw.Replace("~",Environment.GetFolderPath(Environment.SpecialFolder.UserProfile)).Replace("__PROGRAMDATA__",Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData));
                if(path.Contains("\"")||!File.Exists(path))continue;
                foreach(var line in Tool("ssh-keygen","-F \""+name+"\" -f \""+path+"\"",true).Split('\n')) {
                    if(line.StartsWith("@revoked"))throw new IOException("Revoked host key");
                    if(line.StartsWith("#")||line.StartsWith("@"))continue;
                    var a=Regex.Split(line.Trim(),@"\s+");if(a.Length<3)continue;
                    if(keys.ContainsKey(a[1])&&keys[a[1]]!=a[2])throw new IOException("Conflicting host keys");
                    keys[a[1]]=a[2];
                }
            }
        }
        foreach(string kind in new[]{"ssh-ed25519","ecdsa-sha2-nistp256","ecdsa-sha2-nistp384","ecdsa-sha2-nistp521","ssh-rsa"})
            if(keys.ContainsKey(kind))return new{address,user,port,key=kind+" "+keys[kind]};
        throw new IOException("请先在 OpenSSH 中核验并记录主机指纹。 / Verify the host in known_hosts first.");
    }
    static string Config(Profile profile) {
        string via;var target=Endpoint(profile,out via);
        var item=new Dictionary<string,object>{{"label",profile.Destination.Substring(0,Math.Min(profile.Destination.Length,44))},{"sshAlias",profile.Destination},{"target",target}};
        if(!String.IsNullOrEmpty(via)&&via!="none") {
            if(via.Contains(",")||via.Contains("%"))throw new IOException("Only one ProxyJump is supported.");
            var u=new Uri("ssh://"+via);
            string nested;item["jump"]=Endpoint(new Profile((u.UserInfo==""?"":u.UserInfo+"@")+u.Host.Trim('[',']'),Math.Max(0,u.Port),18765),out nested);
            if(nested!=null&&nested!="none")throw new IOException("Nested jump hosts are not supported.");
        }
        return "VIBE-SSH-1:"+Preferences.Json.Serialize(item);
    }
    internal static byte[] Hash(byte[] data){using(var sha=SHA256.Create())return sha.ComputeHash(data);}
    static byte[] Random(int n){var b=new byte[n];using(var rng=RandomNumberGenerator.Create())rng.GetBytes(b);return b;}
    internal static byte[] Gcm(bool encrypt,byte[] secret,byte[] input,byte[] aad) {
        var nonce=encrypt?Random(12):input.Take(12).ToArray();
        var engine=new GcmBlockCipher(new AesEngine());
        engine.Init(encrypt,new AeadParameters(new KeyParameter(secret),128,nonce,aad));
        var b=encrypt?input:input.Skip(12).ToArray();
        var output=new byte[engine.GetOutputSize(b.Length)];
        int n=engine.ProcessBytes(b,0,b.Length,output,0);engine.DoFinal(output,n);
        return encrypt?nonce.Concat(output).ToArray():output;
    }
    const string Kind="ecdsa-sha2-nistp256";
    static ECPublicKeyParameters Key(byte[] blob) {
        var header=Encoding.ASCII.GetBytes("\0\0\0\u0013"+Kind+"\0\0\0\bnistp256\0\0\0A");
        if(blob.Length!=104||!blob.Take(39).SequenceEqual(header)||blob[39]!=4)throw new InvalidDataException("Invalid Android public key");
        var curve=SecNamedCurves.GetByName("secp256r1");
        return new ECPublicKeyParameters(curve.Curve.DecodePoint(blob.Skip(39).ToArray()),new ECDomainParameters(curve));
    }
    internal static byte[] VerifyClaim(byte[] packet,byte[] secret,string invitation) {
        var binding=Hash(Encoding.UTF8.GetBytes(invitation));
        var plain=Gcm(false,secret,packet,binding);
        var blob=plain.Take(104).ToArray();
        var verifier=SignerUtilities.GetSigner("SHA-256withECDSA");
        verifier.Init(false,Key(blob));verifier.BlockUpdate(binding,0,binding.Length);
        if(!verifier.VerifySignature(plain.Skip(104).ToArray()))throw new InvalidDataException("Invalid device signature");
        return blob;
    }
    static async Task<byte[]> Read(NetworkStream stream,int count) {
        var b=new byte[count];int pos=0;
        while(pos<count){int n=await stream.ReadAsync(b,pos,count-pos);if(n==0)throw new EndOfStreamException();pos+=n;}return b;
    }
    static async Task<bool> Approve(Form f,MainWindow owner,Profile profile,string config,byte[] blob,string code,CancellationToken token) {
        Key(blob);
        string fingerprint="SHA256:"+Convert.ToBase64String(Hash(blob)).TrimEnd('=');
        var message=profile.Destination+"\n"+code+"\n"+fingerprint+"\n\n"+owner.L("核对手机上的验证码与指纹。允许该设备读写此账号的文件并执行命令？","Verify the code and fingerprint. Allow this device to edit files and run commands on this account?");
        if(MessageBox.Show(f,message,"Vibe Anywhere",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return false;
        token.ThrowIfCancellationRequested();
        if(await Task.Run(()=>Config(profile))!=config)throw new IOException("SSH configuration changed.");
        string receipt=await Remote.Run(profile,"exec \"$HOME/.vibe-anywhere/current/.venv/bin/python\" \"$HOME/.vibe-anywhere/current/device.py\" add",Encoding.ASCII.GetBytes(Kind+" "+Convert.ToBase64String(blob)+"\n"),token);
        if(Preferences.Json.Deserialize<Dictionary<string,object>>(receipt)["fingerprint"] as string!=fingerprint)throw new IOException("Fingerprint mismatch");
        return true;
    }
    static async Task Listen(Form f,MainWindow owner,Profile profile,string config,string ticket,TcpListener server,byte[] secret,CancellationTokenSource stop) {
        while(!stop.IsCancellationRequested) {
            TcpClient client;
            try {client=await server.AcceptTcpClientAsync();}catch(Exception){return;}
            using(client) {
                byte[] packet,blob;
                using(var limit=CancellationTokenSource.CreateLinkedTokenSource(stop.Token))using(limit.Token.Register(client.Close)) {
                    limit.CancelAfter(5000);
                    try {
                        var stream=client.GetStream();var h=await Read(stream,2);
                        int len=h[0]*256+h[1];if(len<140||len>204)continue;
                        packet=await Read(stream,len);blob=VerifyClaim(packet,secret,ticket);
                    }catch(Exception){continue;}
                }
                server.Stop();stop.CancelAfter(110000);
                byte[] digest=Hash(packet);byte result=2;
                try {
                    result=(byte)(await Approve(f,owner,profile,config,blob,BitConverter.ToString(digest,0,4).Replace("-",""),stop.Token)?1:0);
                }catch(Exception ex){if(!f.IsDisposed)MessageBox.Show(f,ex.Message);}
                try {var reply=Gcm(true,secret,new[]{result},digest);await client.GetStream().WriteAsync(reply,0,reply.Length);}catch(Exception){}
                if(!f.IsDisposed)f.Close();return;
            }
        }
    }
    internal static async Task ShowCode(MainWindow owner,Profile profile) {
        string config=await Task.Run(()=>Config(profile));
        if(owner.IsDisposed)return;
        using(var f=new Form {Text="Android  ·  "+profile.Destination,StartPosition=FormStartPosition.CenterParent,AutoScaleDimensions=new SizeF(96,96),AutoScaleMode=AutoScaleMode.Dpi,ClientSize=new Size(500,550),MinimizeBox=false,MaximizeBox=false})
        using(var stop=new CancellationTokenSource()) {
            f.SuspendLayout();
            f.Load+=delegate {
                var area=Screen.FromControl(owner).WorkingArea;
                f.Size=new Size(Math.Min(MainWindow.Px(510,f.DeviceDpi),area.Width-24),Math.Min(MainWindow.Px(600,f.DeviceDpi),area.Height-24));
            };
            var info=new Label{Dock=DockStyle.Top,Height=54,TextAlign=ContentAlignment.MiddleCenter};
            var image=new PictureBox{Dock=DockStyle.Fill,SizeMode=PictureBoxSizeMode.Zoom};
            var key=new TextBox{Dock=DockStyle.Bottom};
            var submit=new Button{Text=owner.L("手动核验手机公钥","Verify pasted Android key"),Dock=DockStyle.Bottom,Height=36};
            var copy=new Button{Text=owner.L("复制连接配置（不含私钥）","Copy connection profile"),Dock=DockStyle.Bottom,Height=34};
            f.Controls.Add(image);f.Controls.Add(info);f.Controls.Add(key);f.Controls.Add(submit);f.Controls.Add(copy);
            f.AutoScaleDimensions=new SizeF(96,96);
            f.ResumeLayout(true);
            copy.Click+=delegate{try{Clipboard.SetText(config);}catch(Exception ex){MessageBox.Show(f,ex.Message);}};
            submit.Click+=async delegate{
                try {
                    var a=Regex.Split(key.Text.Trim(),@"\s+");if(a.Length!=2||a[0]!=Kind||a[1].Length>160)throw new IOException("Invalid SSH public key");
                    submit.Enabled=false;
                    if(await Approve(f,owner,profile,config,Convert.FromBase64String(a[1]),"",stop.Token))f.Close();
                }catch(Exception ex){if(!f.IsDisposed)MessageBox.Show(f,ex.Message);}finally{if(!f.IsDisposed)submit.Enabled=true;}
            };
            string ticket=config;TcpListener listener=null;byte[] secret=Random(32);
            var ip=NetworkInterface.GetAllNetworkInterfaces().Where(n=>n.OperationalStatus==OperationalStatus.Up && (n.NetworkInterfaceType==NetworkInterfaceType.Ethernet || n.NetworkInterfaceType==NetworkInterfaceType.Wireless80211))
              .SelectMany(n=>n.GetIPProperties().UnicastAddresses).Select(n=>n.Address).FirstOrDefault(a=>Regex.IsMatch(a.ToString(),@"^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)"));
            if(ip!=null)try {
                listener=new TcpListener(ip,0);listener.Start(4);
                ticket="VIBE-SSH-2:"+ip+":"+((IPEndPoint)listener.LocalEndpoint).Port+":"+Convert.ToBase64String(secret)+":"+config;
            }catch(SocketException){listener=null;}
            info.Text=listener==null?owner.L("扫码后在下方粘贴手机公钥","Scan, then paste the public key below"):owner.L("请在同一局域网内扫码 · 两分钟内有效","Scan on the same LAN within two minutes")+"\n"+ip;
            try {
                using(var generator=new QRCodeGenerator())using(var data=generator.CreateQrCode(ticket,QRCodeGenerator.ECCLevel.M))using(var qr=new QRCode(data))using(var bitmap=qr.GetGraphic(6)) {
                    image.Image=bitmap;
                    f.Shown+=async delegate {
                        if(listener==null)return;
                        stop.CancelAfter(120000);
                        stop.Token.Register(()=>{listener.Stop();if(f.IsHandleCreated&&!f.IsDisposed)f.BeginInvoke(new Action(f.Close));});
                        await Listen(f,owner,profile,config,ticket,listener,secret,stop);
                    };
                    f.ShowDialog(owner);
                }
            }finally{stop.Cancel();if(listener!=null)listener.Stop();Array.Clear(secret,0,secret.Length);}
        }
    }
}
