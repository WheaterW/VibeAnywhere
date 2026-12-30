using System;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Crypto.Signers;

// Same repository and release verification key as packaging/update.json.
// Only an explicit signed Windows entry can authorize a Windows download.
internal static class ClientUpdates {
    internal const string Version=Bundle.Version;
    internal const int Build=40;
    const string Repo="WheaterW/VibeAnywhere";
    const string Key="IkzjE8izOGdzO/eWrHIZBJRLMnJORDb1Oezpkq0c9v4=";
    internal class Asset {public string name {get;set;}}
    internal class Release {
        public string tag_name {get;set;}
        public bool draft {get;set;}
        public bool prerelease {get;set;}
        public Asset[] assets {get;set;}
    }
    class Envelope {public string payload {get;set;} public string signature {get;set;}}
    class Manifest {
        public int schema {get;set;}
        public string repository {get;set;}
        public string version {get;set;}
        public Package windows {get;set;}
    }
    internal class Package {
        public int build {get;set;}
        public int size {get;set;}
        public string sha256 {get;set;}
        internal void Verify(byte[] bytes) {
            using(var hash=SHA256.Create())
                if(bytes.Length!=size || BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-","").ToLowerInvariant()!=sha256)
                    throw new InvalidDataException("Windows ZIP checksum mismatch");
        }
    }
    internal static Package Verify(string data,string version,byte[] publicKey) {
        var envelope=Preferences.Json.Deserialize<Envelope>(data);
        var payload=Convert.FromBase64String(envelope.payload);
        var verifier=new Ed25519Signer();
        verifier.Init(false,new Ed25519PublicKeyParameters(publicKey,0));
        verifier.BlockUpdate(payload,0,payload.Length);
        if(!verifier.VerifySignature(Convert.FromBase64String(envelope.signature)))throw new InvalidDataException("Invalid update signature");
        var manifest=Preferences.Json.Deserialize<Manifest>(Encoding.UTF8.GetString(payload));
        var pkg=manifest.windows;
        if(manifest.schema!=1 || manifest.repository!=Repo || manifest.version!=version || pkg==null ||
            pkg.build<=Build || pkg.size<1 || pkg.size>134217728 || !Regex.IsMatch(pkg.sha256??"",@"\A[a-f0-9]{64}\z"))
            throw new InvalidDataException("Invalid Windows update manifest");
        return pkg;
    }
    internal static Release Latest(Release[] items,string installed) {
        Release latest=null;
        foreach(var item in items) {
            if(item.draft || !Regex.IsMatch(item.tag_name??"",@"\Av[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(-(?:beta|rc)\.[1-9][0-9]{0,8})?\z"))continue;
            if(!installed.Contains("-") && (item.prerelease || item.tag_name.Contains("-")))continue;
            if(latest==null || Remote.CanUpgrade(latest.tag_name.Substring(1),item.tag_name.Substring(1)))latest=item;
        }
        return latest;
    }
    static async Task<byte[]> Fetch(string url,int limit) {
        using(var http=new HttpClient(new HttpClientHandler{AllowAutoRedirect=false,UseCookies=false})) {
            http.DefaultRequestHeaders.UserAgent.ParseAdd("VibeAnywhere-Windows/0.3");
            http.MaxResponseContentBufferSize=limit;
            var uri=new Uri(url);
            for(int i=0;i<6;i++) {
                if(uri.Scheme!="https" || uri.Port!=443 || uri.UserInfo!="" ||
                    !new[]{"api.github.com","github.com","release-assets.githubusercontent.com","objects.githubusercontent.com","github-releases.githubusercontent.com"}.Contains(uri.Host))
                    throw new InvalidDataException("Unexpected download origin");
                using(var response=await http.GetAsync(uri)) {
                    if((int)response.StatusCode/100==3 && response.Headers.Location!=null) {
                        uri=new Uri(uri,response.Headers.Location);continue;
                    }
                    response.EnsureSuccessStatusCode();
                    return await response.Content.ReadAsByteArrayAsync();
                }
            }
            throw new InvalidDataException("Too many redirects");
        }
    }
    internal static async Task Check(MainWindow owner,bool manual) {
        var data=await Fetch("https://api.github.com/repos/"+Repo+"/releases?per_page=30",4194304);
        var latest=Latest(Preferences.Json.Deserialize<Release[]>(Encoding.UTF8.GetString(data)),Version);
        if(latest==null)throw new InvalidDataException("No release metadata");
        if(owner.IsDisposed)return;
        var version=latest.tag_name.Substring(1);
        string file="vibe-anywhere-"+version+"-windows-x64.zip";
        var assets=(latest.assets??new Asset[0]).Select(a=>a.name).ToArray();
        if(!Remote.CanUpgrade(Version,version) || !assets.Contains(file) || !assets.Contains("update.json")) {
            if(manual)MessageBox.Show(owner,owner.L("最新发布 ","Latest release ")+latest.tag_name+"\nWindows x64 · "+Version+"\n"+
                owner.L("暂无可验证的 Windows 新版。","No newer verifiable Windows package."),"Vibe Anywhere");
            return;
        }
        string root="https://github.com/"+Repo+"/releases/download/"+latest.tag_name+"/";
        var manifest=await Fetch(root+"update.json",65536);
        var package=Verify(Encoding.UTF8.GetString(manifest),version,Convert.FromBase64String(Key));
        if(owner.IsDisposed || MessageBox.Show(owner,file+"\n"+owner.L("下载并校验 Windows 更新包？","Download and verify this Windows update?"),
            "Vibe Anywhere",MessageBoxButtons.YesNo)!=DialogResult.Yes)return;
        using(var dialog=new SaveFileDialog{FileName=file,Filter="ZIP|*.zip",DefaultExt="zip",OverwritePrompt=true}) {
            if(dialog.ShowDialog(owner)!=DialogResult.OK)return;
            var bytes=await Fetch(root+file,package.size);
            await Task.Run(()=>package.Verify(bytes));
            if(owner.IsDisposed)return;
            var tmp=dialog.FileName+"."+Guid.NewGuid().ToString("N")+".tmp";
            try {
                await Task.Run(()=>File.WriteAllBytes(tmp,bytes));
                if(File.Exists(dialog.FileName))File.Replace(tmp,dialog.FileName,null);
                else File.Move(tmp,dialog.FileName);
            }finally{if(File.Exists(tmp))File.Delete(tmp);}
            if(!owner.IsDisposed)MessageBox.Show(owner,owner.L("更新包已校验。退出后解压到新目录。","Update verified. Quit and extract to a new folder.")+"\n"+dialog.FileName);
        }
    }
}
