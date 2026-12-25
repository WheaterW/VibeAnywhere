using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using System.Net.Http;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]
[assembly: System.Reflection.AssemblyInformationalVersion(Remote.Release)]
[assembly: System.Reflection.AssemblyProduct("Vibe Anywhere")]

internal sealed class MainWindow : Form {
    internal readonly TabControl Tabs = new TabControl { Dock=DockStyle.Fill,Appearance=TabAppearance.FlatButtons,SizeMode=TabSizeMode.Fixed,ItemSize=new Size(0,1),Multiline=true };
    internal readonly Preferences Pref;
    readonly ToolStrip top = new ToolStrip { GripStyle=ToolStripGripStyle.Hidden,AutoSize=false,Height=42,Padding=new Padding(12,4,10,4),BackColor=Color.FromArgb(246,246,248),Renderer=new ToolStripProfessionalRenderer() };
    readonly FlowLayoutPanel hosts = new FlowLayoutPanel { Dock=DockStyle.Top,Height=36,WrapContents=true,AutoScroll=true,BackColor=Color.FromArgb(232,233,237) };
    readonly ToolStripLabel status=new ToolStripLabel();
    readonly ToolStripDropDownButton menu=new ToolStripDropDownButton("☰");
    readonly TabPage home=new TabPage("Home") { BackColor=Color.FromArgb(248,248,249) };
    LinkLabel homeCredit;
    readonly Button reveal=new Button { Text="⌄",Width=34,Height=24,FlatStyle=FlatStyle.Flat,Visible=false };
    bool exiting,barHidden,sizingBar;
    internal Workspace Active { get {return Tabs.SelectedTab as Workspace;} }
    internal IEnumerable<Workspace> Pages { get {return Tabs.TabPages.OfType<Workspace>();} }
    internal string L(string zh,string en) { return Pref.L(zh,en); }
    internal IEnumerable<MainWindow> Windows {get{return Application.OpenForms.OfType<MainWindow>().Where(f=>!f.exiting && f.Pref==Pref).ToArray();}}
    internal IEnumerable<Workspace> AllPages {get{return Windows.SelectMany(f=>f.Pages);}}
    public MainWindow(bool test=false,Preferences shared=null) {
        Pref=shared??Preferences.Load(test);
        Font=new Font("Microsoft YaHei UI",9.5f);
        Text="Vibe Anywhere";
        Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        StartPosition=FormStartPosition.CenterScreen;
        AutoScaleDimensions=new SizeF(96,96);
        AutoScaleMode=AutoScaleMode.Dpi;
        Controls.Add(Tabs); Controls.Add(hosts); Controls.Add(top); Controls.Add(reveal);
        reveal.BringToFront();
        reveal.Click+=delegate{ShowBar(true);};
        Tabs.TabPages.Add(home);
        Tabs.SelectedIndexChanged+=delegate { UpdateBar(); };
        Tabs.Deselecting+=(s,e)=>{var w=e.TabPage as Workspace;if(w!=null)w.CaptureDraft();};
        Deactivate+=delegate{if(Active!=null)Active.CaptureDraft();};
        Activated+=delegate{RememberActive();};
        Shown+=delegate {
            if(test || shared!=null) return;
            if(Pref.Restore) {
                var last=Pref.Last;
                var restore=new List<Workspace>();
                foreach(var h in Pref.Hosts.ToArray().Where(x=>x.Value.Pinned || x.Key==last).OrderBy(x=>x.Key==last)) {
                    try { restore.Add(AddHost(h.Value.Profile(),0)); } catch(ArgumentException) {}
                }
                var review=new Remote.StartupReview(restore);
                foreach(var page in restore)page.Connect(true,review);
            }
            if(Pref.Updates) CheckUpdate(false);
        };
        FormClosing+=delegate {exiting=true; Pref.Save();Broadcast();};
        FormClosed+=delegate {if(!Pref.Testing && !Windows.Any())Application.ExitThread();};
        Build();
        Load+=delegate { FitDisplay(true); };
        DpiChanged+=(s,e)=>BeginInvoke(new Action(()=>FitDisplay(false)));
        Resize+=delegate { if(top.Items.Count>0){SizeBar(null,null);SizeHosts();} };
    }
    internal static int Px(int value,int dpi) {return (int)Math.Round(value*dpi/96.0);}
    int D(int value) {return Px(value,DeviceDpi);}
    internal static Size InitialSize(Rectangle work,int dpi) {
        return new Size(Math.Min(Px(1140,dpi),(int)(work.Width*.94)),Math.Min(Px(760,dpi),(int)(work.Height*.9)));
    }
    void FitDisplay(bool initial) {
        Rectangle area=Screen.FromControl(this).WorkingArea;
        MinimumSize=new Size(Math.Min(D(540),area.Width),Math.Min(D(400),area.Height));
        if(initial) {
            var size=InitialSize(area,DeviceDpi);
            Bounds=new Rectangle(area.Left+(area.Width-size.Width)/2,area.Top+(area.Height-size.Height)/2,size.Width,size.Height);
        } else if(WindowState==FormWindowState.Normal) {
            Size=new Size(Math.Min(area.Width,Width),Math.Min(area.Height,Height));
            Location=new Point(Math.Max(area.Left,Math.Min(Left,area.Right-Width)),Math.Max(area.Top,Math.Min(Top,area.Bottom-Height)));
        }
        top.Height=D(42); hosts.Height=D(38); reveal.Size=new Size(D(34),D(24));
        LayoutHome();
        Center(null,null);UpdateBar();
    }
    void LayoutHome() {
        var panel=home.Controls[0];
        homeCredit.Height=D(48);
        int i=0;
        foreach(Control c in panel.Controls) {
            c.Size=i==3?new Size(D(182),D(36)):new Size(D(500),D(new[]{64,48,34}[i]));
            c.Margin=i==3?new Padding(D(162),D(12),0,0):new Padding(D(3));
            i++;
        }
    }
    ToolStripButton Command(string text,Action action) {
        var b=new ToolStripButton(text) { Alignment=ToolStripItemAlignment.Right,Padding=new Padding(8,1,8,1),Margin=new Padding(3,2,3,3),BackColor=Color.White };
        b.Click+=delegate {action();}; top.Items.Add(b); return b;
    }
    void Build() {
        top.Items.Clear(); menu.DropDownItems.Clear();
        top.Items.Add(menu);
        top.Items.Add(new ToolStripLabel(">_") {Font=new Font("Consolas",14,FontStyle.Bold),ForeColor=Color.RoyalBlue});
        status.IsLink=true; status.LinkBehavior=LinkBehavior.NeverUnderline; status.LinkColor=Color.DimGray;
        status.AutoSize=false;status.TextAlign=ContentAlignment.MiddleLeft;
        status.Overflow=ToolStripItemOverflow.Never;
        status.Click-=Details;status.Click+=Details;
        top.Items.Add(status);
        Command(L("连接","Connect"),ToggleConnection).Name="connect";
        Command(L("刷新","Refresh"),delegate{if(Active!=null)Active.Reload();}).Name="reload";
        Command(L("SSH 主机…","SSH Hosts…"),Choose).Name="choose";
        Command(L("▦  手机扫码","▦  Phone QR"),Phone).Name="phone";
        Add(L("选择 SSH 主机…","SSH Hosts…"),Choose,"Ctrl+T");
        Add(L("手机扫码…","Phone QR…"),Phone,"");
        Add(L("连接详情…","Connection details…"),delegate{Details(null,null);},"");
        Add(L("重新连接","Reconnect"),delegate{if(Active!=null)Active.Connect();},"");
        Add(L("升级远端工作台…","Upgrade remote workspace…"),delegate{if(Active!=null && Active.CanUpgrade)Active.Connect(true);},"");
        menu.DropDownItems[menu.DropDownItems.Count-1].Name="upgrade";
        Add(L("刷新页面","Reload page"),delegate{if(Active!=null)Active.Reload();},"Ctrl+R");
        Add(L("文件管理","Files"),delegate{if(Active!=null)Active.Script("window.workspaceToggleFiles?.()");},"");
        Add(L("显示设置","Display settings"),delegate{if(Active!=null)Active.Script("window.workspaceOpenDisplaySettings?.()");},"");
        Add(L("隐藏连接栏","Hide connection bar"),delegate{ShowBar(false);},"Ctrl+Shift+B");
        Add(L("移到新窗口","Move tab to new window"),Detach,"");
        Add(L("合并所有窗口","Merge all windows"),Merge,"");
        Add(L("关闭主机标签页","Close host"),CloseTab,"Ctrl+W");
        menu.DropDownItems.Add(new ToolStripSeparator());
        Add(L("设置…","Settings…"),Settings,"Ctrl+,");
        Add(L("检查更新…","Check for updates…"),delegate{CheckUpdate(true);},"");
        Add(L("双主机离线演示","Offline demo"),ShowDemo,"");
        Add(L("关于 Vibe Anywhere","About Vibe Anywhere"),delegate{if(Dialogs.About(this))CheckUpdate(true);},"");
        Add(L("退出","Quit"),delegate{foreach(var f in Windows.ToArray())f.Close();},"");
        while(home.Controls.Count>0)home.Controls[0].Dispose();
        var center=new FlowLayoutPanel { FlowDirection=FlowDirection.TopDown,WrapContents=false,AutoSize=true,AutoSizeMode=AutoSizeMode.GrowAndShrink };
        home.Controls.Add(center);
        homeCredit=Dialogs.Credit(0);
        homeCredit.Dock=DockStyle.Bottom;
        home.Controls.Add(homeCredit);
        Action<string,int,Color> line=(t,size,c)=>center.Controls.Add(new Label { Text=t,ForeColor=c,TextAlign=ContentAlignment.MiddleCenter,Size=new Size(510,size*2+12),Font=new Font(size==26?"Consolas":"Microsoft YaHei UI",size,size>12?FontStyle.Bold:FontStyle.Regular) });
        line(">_",26,Color.RoyalBlue);line("Vibe Anywhere",18,Color.FromArgb(32,34,39));
        line(L("选择 SSH 主机，打开远端会话与文件。","Choose an SSH host to open remote sessions and files."),10,Color.DimGray);
        var pick=new Button { Text=L("选择 SSH 主机…","Choose SSH host…"),Size=new Size(170,35),Margin=new Padding(173,12,0,0),BackColor=Color.FromArgb(30,107,228),ForeColor=Color.White,FlatStyle=FlatStyle.Flat };
        pick.Click+=delegate{Choose();};center.Controls.Add(pick);
        home.Resize-=Center;home.Resize+=Center;
        if(IsHandleCreated)LayoutHome();
        Center(null,null);
        top.Resize-=SizeBar;top.Resize+=SizeBar;SizeBar(null,null);
        UpdateBar();
    }
    void Center(object s,EventArgs e) {
        if(home.Controls.Count==0)return;
        var c=home.Controls[0]; c.Location=new Point((home.Width-c.Width)/2,Math.Max(0,(home.Height-c.Height)/2-D(18)));
    }
    void SizeBar(object s,EventArgs e) {
        if(top.Items.Count<7 || sizingBar)return;
        sizingBar=true;
        top.SuspendLayout();
        try {
            top.Items["phone"].Available=ClientSize.Width>=D(700);
            top.Items["reload"].Available=Active!=null || ClientSize.Width>=D(700);
            int buttons=top.Items.Cast<ToolStripItem>().Where(i=>i!=status && i.Available)
                .Sum(i=>i.GetPreferredSize(Size.Empty).Width+i.Margin.Horizontal);
            int width=Math.Max(1,top.Width-top.Padding.Horizontal-buttons-D(12));
            status.Size=new Size(width,Math.Max(1,top.Height-top.Padding.Vertical-D(4)));
            var full=status.ToolTipText??"";
            var text=full.Replace('\r',' ').Replace('\n',' ');
            if(TextRenderer.MeasureText(text,status.Font).Width>width-D(4)) {
                int low=0,high=text.Length;
                while(low<high) {
                    int mid=(low+high+1)/2;
                    if(TextRenderer.MeasureText(text.Substring(0,mid)+"…",status.Font).Width<=width-D(4))low=mid;
                    else high=mid-1;
                }
                text=text.Substring(0,low)+"…";
            }
            status.Text=text;
        } finally {top.ResumeLayout(true);sizingBar=false;}
    }
    void Add(string label,Action a,string keys) {
        var item=new ToolStripMenuItem(label) { ShortcutKeyDisplayString=keys };
        item.Click+=delegate{a();};menu.DropDownItems.Add(item);
    }
    internal void ShowBar(bool visible) { barHidden=!visible; ApplyBar(visible); }
    internal void ApplyBar(bool visible) {
        visible=visible&&!barHidden;
        top.Visible=visible; reveal.Visible=!visible;hosts.Visible=visible && Pages.Any();
        if(visible)SizeBar(null,null);
    }
    void RememberActive() {
        var page=Active;
        if(exiting || page==null || !page.Online || page.Demo || Pref.Last==page.Name)return;
        if(Form.ActiveForm!=this && Windows.Count()>1)return;
        Pref.Last=page.Name;Pref.Touch(page.Name);Pref.Save();
    }
    internal void UpdateBar() {
        if(exiting || top.Items.Count<7) return;
        var page=Active;
        Text=page==null?"Vibe Anywhere":page.Text+"  —  Vibe Anywhere";
        status.ToolTipText=page==null?L("未连接","Not connected"):page.State;
        top.Items["connect"].Text=page==null||(!page.Online&&!page.Busy)?L("连接","Connect"):page.Busy?L("取消连接","Cancel"):L("断开","Disconnect");
        top.Items["reload"].Enabled=page!=null && page.Online;
        menu.DropDownItems["upgrade"].Enabled=page!=null && page.CanUpgrade;
        RememberActive();
        hosts.SuspendLayout();
        foreach(Control tab in hosts.Controls.Cast<Control>().ToArray())
            if(!Tabs.TabPages.Contains((Workspace)tab.Tag))tab.Dispose();
        foreach(var w in Pages) {
            var tab=hosts.Controls.Cast<Panel>().FirstOrDefault(t=>t.Tag==w);
            if(tab==null) {
                tab=new Panel {Tag=w};
                var select=new Button {Text=w.Text,Dock=DockStyle.Fill,FlatStyle=FlatStyle.Flat,AutoEllipsis=true,UseMnemonic=false};
                var close=new Button {Name="closeHost",Tag=w,Text="×",Dock=DockStyle.Right,FlatStyle=FlatStyle.Flat};
                select.FlatAppearance.BorderSize=close.FlatAppearance.BorderSize=0;
                close.FlatAppearance.MouseOverBackColor=Color.MistyRose;
                select.Click+=delegate{Tabs.SelectedTab=w;};
                select.MouseUp+=(s,e)=>{if(e.Button==MouseButtons.Middle)CloseHost(w);};
                EnableDrag(select,w);
                close.Click+=delegate{CloseHost(w);};
                tab.Controls.Add(select);tab.Controls.Add(close);hosts.Controls.Add(tab);
            }
            tab.BackColor=w==page?Color.White:hosts.BackColor;
            hosts.Controls.SetChildIndex(tab,Tabs.TabPages.IndexOf(w)-1);
            tab.Margin=new Padding(D(2),D(3),D(2),D(3));
            tab.Controls["closeHost"].AccessibleName=L("关闭 ","Close ")+w.Text;
            tab.Controls["closeHost"].Width=D(30);
        }
        hosts.ResumeLayout(true);
        SizeHosts();
        ApplyBar(page==null || !page.FocusMode);
        if(page!=null && hosts.Visible)hosts.ScrollControlIntoView(hosts.Controls.Cast<Control>().First(t=>t.Tag==page));
    }
    void SizeHosts() {
        if(hosts.Controls.Count==0)return;
        int width=Math.Max(D(112),(ClientSize.Width-D(20))/hosts.Controls.Count-D(4));
        hosts.SuspendLayout();
        foreach(Control tab in hosts.Controls) {
            var w=(Workspace)tab.Tag;
            tab.Size=new Size(Math.Min(Math.Min(D(250),width),TextRenderer.MeasureText(w.Text,Font).Width+D(50)),D(32));
        }
        hosts.Height=hosts.GetPreferredSize(new Size(ClientSize.Width,0)).Height>D(39)?D(76):D(38);
        hosts.ResumeLayout(true);
    }
    internal void ToggleConnection() {
        var w=Active;
        if(w==null){Choose();return;}
        if(w.Demo){CloseTab();return;}
        if(!w.Busy && !w.Online){w.Connect();return;}
        // Dispose the old browser, cookie profile, SSH process and any outstanding callbacks together.
        int index=Tabs.TabPages.IndexOf(w);
        var offline=w.DisconnectedCopy();
        Tabs.TabPages.Insert(index,offline);Tabs.SelectedTab=offline;
        Tabs.TabPages.Remove(w);w.Dispose();
        offline.Report(L("已断开，点击连接可重新进入。","Disconnected. Select Connect to return."),false);
        Broadcast();UpdateBar();
    }
    static Workspace dragging;
    void EnableDrag(Button button,Workspace page) {
        Rectangle threshold=Rectangle.Empty;
        button.MouseDown+=(s,e)=>{
            if(e.Button!=MouseButtons.Left)return;
            var size=SystemInformation.DragSize;
            threshold=new Rectangle(e.X-size.Width/2,e.Y-size.Height/2,size.Width,size.Height);
        };
        button.MouseMove+=(s,e)=>{
            if(!button.Capture || e.Button!=MouseButtons.Left || threshold.IsEmpty || threshold.Contains(e.Location))return;
            threshold=Rectangle.Empty;
            button.Capture=false;
            dragging=page;
            try {button.DoDragDrop("VibeAnywhere.HostTab",DragDropEffects.Move);}
            finally {dragging=null;}
        };
        button.AllowDrop=true;
        button.DragEnter+=(s,e)=>{if(dragging!=null && dragging!=page)e.Effect=DragDropEffects.Move;};
        button.DragDrop+=(s,e)=>{
            var from=dragging;
            if(from!=null && from!=page && from.Owner!=null && from.Owner.Pref==Pref)MoveHost(from,Tabs.TabPages.IndexOf(page));
        };
    }
    internal void MoveHost(Workspace w,int index) {
        var source=w.Owner;
        if(source==null || source.Pref!=Pref)return;
        source.Tabs.TabPages.Remove(w);
        if(source.Active==null && source.Pages.Any())source.Tabs.SelectedTab=source.Pages.Last();
        Tabs.TabPages.Insert(Math.Max(1,Math.Min(index,Tabs.TabCount)),w);
        Tabs.SelectedTab=w;
        w.MovePreviews();
        source.UpdateBar();UpdateBar();Broadcast();Activate();
    }
    internal void Detach() {
        var w=Active;if(w==null)return;
        var other=new MainWindow(false,Pref){Opacity=Opacity,ShowInTaskbar=ShowInTaskbar};
        other.Show();
        other.Location=new Point(Left+D(20),Top+D(20));
        other.MoveHost(w,1);
    }
    internal void Merge() {
        var original=Active;
        foreach(var f in Windows.Where(x=>x!=this).ToArray()) {
            foreach(var page in f.Pages.ToArray())MoveHost(page,Tabs.TabCount);
            f.Close();
        }
        if(original!=null)Tabs.SelectedTab=original;
    }
    internal void CloseTab() { CloseHost(Active); }
    void CloseHost(Workspace w) {
        if(w==null || !Tabs.TabPages.Contains(w))return;
        var list=Pages.ToList();
        var next=Active;
        if(next==w)next=list.Skip(list.IndexOf(w)+1).FirstOrDefault()??list.LastOrDefault(other=>other!=w);
        if(next!=null)Tabs.SelectedTab=next;
        Tabs.TabPages.Remove(w);w.Dispose();
        Tabs.SelectedTab=(TabPage)next??home;
        if(!AllPages.Any()){Pref.Last=null;Pref.Save();}
        Broadcast();UpdateBar();
    }
    Workspace AddHost(Profile p,int demo) {
        var page=new Workspace(p,null,demo);
        Tabs.TabPages.Add(page);Tabs.SelectedTab=page;
        return page;
    }
    internal Workspace Open(Profile p,int demo=0) {
        string key=demo==0?p.Key:"offline-"+demo;
        var page=AllPages.FirstOrDefault(w=>w.Name==key);
        if(page==null) {
            page=AddHost(p,demo);page.Connect();
        } else {
            page.Owner.Tabs.SelectedTab=page;page.Owner.Activate();
            if(!page.Online && !page.Busy)page.Connect();
        }
        return page;
    }
    internal void ShowDemo() { Open(new Profile("demo-a",0,18765),1);Open(new Profile("demo-b",0,18765),2); }
    internal void Broadcast() {
        var all=AllPages.ToArray();
        foreach(var w in all) w.Script("window.workspaceForeignTabs?.("+Preferences.Json.Serialize(all.Where(x=>x!=w && x.Demo==w.Demo).SelectMany(x=>x.Reported).ToArray())+")");
    }
    internal void Language(string language) {
        if(!new[]{"system","zh-CN","en"}.Contains(language) || Pref.Language==language)return;
        Pref.Language=language;Pref.Save();foreach(var f in Windows)f.Build();
        foreach(var w in AllPages) {
            w.Localize();
            w.Script("window.workspaceSetLanguage?.("+Preferences.Json.Serialize(language)+")");
        }
        UpdateBar();
    }
    void Details(object sender,EventArgs e) { if(Active!=null)Active.Info();else Choose(); }
    internal void Choose() { var p=Dialogs.Select(this,false);if(p!=null)Open(p); }
    async void Phone() {
        var p=Active!=null&&!Active.Demo?Active.Target:Dialogs.Select(this,true);
        if(p!=null)try {await PhoneDialog.ShowCode(this,p);}catch(Exception ex){if(!IsDisposed)MessageBox.Show(this,ex.Message);}
    }
    void Settings() { Dialogs.Settings(this); }
    bool checkingUpdates;
    async void CheckUpdate(bool manual) {
        if(checkingUpdates)return;
        checkingUpdates=true;
        try {await ClientUpdates.Check(this,manual);}
        catch(Exception ex){if(manual&&!IsDisposed)MessageBox.Show(this,L("更新检查或校验失败。","Update check or verification failed.")+"\n"+ex.Message);}
        finally{checkingUpdates=false;}
    }
    internal bool Shortcut(Keys key) {
        if(key==(Keys.Control|Keys.T))Choose();
        else if(key==(Keys.Control|Keys.W))CloseTab();
        else if(key==(Keys.Control|Keys.R) || key==Keys.F5){if(Active!=null)Active.Reload();}
        else if(key==(Keys.Control|Keys.Oemcomma))Settings();
        else if(key==(Keys.Control|Keys.Shift|Keys.B))ShowBar(!top.Visible);
        else if((key==(Keys.Control|Keys.Shift|Keys.OemOpenBrackets)||key==(Keys.Control|Keys.Shift|Keys.OemCloseBrackets)) && Pages.Any()) {
            var list=Pages.ToList();Tabs.SelectedTab=list[(list.IndexOf(Active)+list.Count+((key&Keys.KeyCode)==Keys.OemOpenBrackets?-1:1))%list.Count];
        } else return false;
        return true;
    }
    protected override bool ProcessCmdKey(ref Message m,Keys key) { return Shortcut(key)||base.ProcessCmdKey(ref m,key); }
    [STAThread] static void Main() {Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);new MainWindow().Show();Application.Run();}
}
