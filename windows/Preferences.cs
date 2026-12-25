using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal class Preferences {
    public static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength=33554432 };
    internal static readonly string Folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"VibeAnywhere");
    static string FileName { get { return Path.Combine(Folder,"desktop.json"); } }
    public string Language {get;set;}
    int zoomPercent=100;
    public int ZoomPercent {
        get {return zoomPercent;}
        set {zoomPercent=value>=70 && value<=150 && value%10==0 ? value : 100;}
    }
    public string Display {get;set;}
    public string Last {get;set;}
    public string[] Recent {get;set;}
    public bool Restore {get;set;}
    public bool Updates {get;set;}
    public Dictionary<string,Entry> Hosts {get;set;}
    public class Entry {
        public string Host {get;set;}
        public int Port {get;set;}
        public int Service {get;set;}
        public string Path {get;set;}
        public bool Pinned {get;set;}
        public string Pins {get;set;}
        public Profile Profile() { return new Profile(Host,Port,Service); }
    }
    public Preferences() { Language="system"; Hosts=new Dictionary<string,Entry>(); Restore=true; }
    internal bool Testing;
    internal static Preferences Load(bool test) {
        if (!test && File.Exists(FileName)) try {
            var p=Json.Deserialize<Preferences>(File.ReadAllText(FileName));
            if (p!=null && p.Hosts!=null) return p;
        } catch (Exception) {}
        return new Preferences { Testing=test };
    }
    internal Entry Remember(Profile p) {
        if (!Hosts.ContainsKey(p.Key)) Hosts[p.Key]=new Entry { Host=p.Destination,Port=p.SshPort,Service=p.ServicePort };
        return Hosts[p.Key];
    }
    internal void Save() {
        if (Testing) return;
        try {
            Directory.CreateDirectory(Folder);
            var tmp=FileName+"."+Guid.NewGuid().ToString("N");
            File.WriteAllText(tmp,Json.Serialize(this));
            if (File.Exists(FileName)) File.Replace(tmp,FileName,null); else File.Move(tmp,FileName);
        } catch(IOException) {} catch(UnauthorizedAccessException) {}
    }
    internal bool English { get { return Language=="en" || (Language=="system" && !System.Globalization.CultureInfo.CurrentUICulture.Name.StartsWith("zh")); } }
    internal string L(string zh,string en) { return English?en:zh; }
    internal void Touch(string key) {
        Recent=new[]{key}.Concat(Recent??new string[0]).Distinct().Take(12).ToArray();
    }
    internal IEnumerable<Entry> History() {
        return new[]{Last}.Concat(Recent??new string[0]).Concat(Hosts.Keys).Where(k=>k!=null && Hosts.ContainsKey(k)).Distinct().Select(k=>Hosts[k]);
    }
    internal IEnumerable<string> Aliases() {
        var names=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(var h in Hosts.Values) names.Add(h.Host);
        var root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),".ssh");
        ReadConfig(root,Path.Combine(root,"config"),names,new HashSet<string>(StringComparer.OrdinalIgnoreCase));
        var system=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),"ssh");
        ReadConfig(system,Path.Combine(system,"ssh_config"),names,new HashSet<string>(StringComparer.OrdinalIgnoreCase));
        return History().Select(h=>h.Host).Concat(names.OrderBy(s=>s)).Distinct(StringComparer.OrdinalIgnoreCase);
    }
    internal static void ReadConfig(string root,string file,HashSet<string> names,HashSet<string> seen) {
        if (seen.Count>100 || !seen.Add(file) || !File.Exists(file)) return;
        try {
            foreach(var line in File.ReadLines(file)) {
                var m=Regex.Match(line,@"^\s*(Host|Include)[\s=]+(.+)",RegexOptions.IgnoreCase);
                if (!m.Success) continue;
                foreach(Match token in Regex.Matches(m.Groups[2].Value, @"""([^""]*)""|'([^']*)'|[^#\s]+|#.*$")) {
                    if(token.Value.StartsWith("#"))break;
                    string item=token.Value.Trim('"','\'');
                    if (m.Groups[1].Value.ToLowerInvariant()=="host") {
                        if(Regex.IsMatch(item,@"^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$")) names.Add(item);
                    } else {
                        var expanded=Regex.Replace(item,@"\$\{(\w+)\}",x=>Environment.GetEnvironmentVariable(x.Groups[1].Value)??x.Value);
                        if(expanded.StartsWith("~/"))expanded=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),expanded.Substring(2));
                        var path=Path.Combine(root,expanded);
                        var directory=Path.GetFullPath(Path.GetDirectoryName(path));
                        if(directory.StartsWith(@"\\") || !Directory.Exists(directory)) continue;
                        foreach(var match in Directory.GetFiles(directory,Path.GetFileName(path))) ReadConfig(root,match,names,seen);
                    }
                }
            }
        } catch(Exception) {}
    }
}
