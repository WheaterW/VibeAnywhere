using System;
using System.Drawing;
using System.Windows.Forms;
using System.Linq;
internal static class Dialogs {
    static Form Sheet(MainWindow owner,string title,int height) {
        var sheet=new Form {Text=title,Font=owner.Font,AutoScaleDimensions=new SizeF(96,96),AutoScaleMode=AutoScaleMode.Dpi,AutoScroll=true,ClientSize=new Size(480,height),StartPosition=FormStartPosition.CenterParent,FormBorderStyle=FormBorderStyle.FixedDialog,ShowInTaskbar=false,MaximizeBox=false,MinimizeBox=false};
        sheet.SuspendLayout();
        sheet.Load+=delegate {
            var work=Screen.FromControl(owner).WorkingArea;
            sheet.ClientSize=new Size(Math.Min(MainWindow.Px(480,sheet.DeviceDpi),work.Width-40),Math.Min(MainWindow.Px(height,sheet.DeviceDpi),work.Height-MainWindow.Px(70,sheet.DeviceDpi)));
        };
        return sheet;
    }
    static void Label(Form f,string text,int x,int y,int width) {
        f.Controls.Add(new Label { Text=text,Left=x,Top=y,Width=width,Height=25,ForeColor=Color.FromArgb(51,54,63) });
    }
    static Button Button(Form f,string text,int x,int y,DialogResult result) {
        var b=new Button {Text=text,Left=x,Top=y,Width=100,Height=34,DialogResult=result};
        f.Controls.Add(b);
        if(result==DialogResult.OK) f.AcceptButton=b;
        if(result==DialogResult.Cancel) f.CancelButton=b;
        return b;
    }
    internal const string AuthorUrl="https://github.com/WheaterW";
    const string ProjectUrl=AuthorUrl+"/VibeAnywhere";
    internal static void OpenLink(string url) {
        try {
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url){UseShellExecute=true});
        } catch(System.ComponentModel.Win32Exception) {
            MessageBox.Show(url,"Vibe Anywhere");
        }
    }
    static LinkLabel ProjectLink(string text,string url,int y) {
        var link=new LinkLabel {Text=text,UseMnemonic=false,Left=20,Top=y,Width=440,Height=32,
            TextAlign=ContentAlignment.MiddleCenter,LinkBehavior=LinkBehavior.HoverUnderline};
        link.LinkClicked+=delegate{OpenLink(url);};
        return link;
    }
    internal static LinkLabel Credit(int y) {
        var credit=ProjectLink("© 2026 WheaterW & contributors",AuthorUrl,y);
        credit.ForeColor=credit.LinkColor=Color.DimGray;
        credit.LinkArea=new LinkArea(credit.Text.IndexOf("WheaterW",StringComparison.Ordinal),"WheaterW".Length);
        return credit;
    }
    static void PrepareSheet(Form f) {
        // Restore the design DPI after adding controls, before the first layout.
        f.AutoScaleDimensions=new SizeF(96,96);
        f.ResumeLayout(true);
    }
    internal static bool About(MainWindow owner,Image brand) {
        using(var titleFont=new Font(owner.Font.FontFamily,14,FontStyle.Bold))
        using(var f=Sheet(owner,owner.L("关于 Vibe Anywhere","About Vibe Anywhere"),284)) {
            f.Name="aboutDialog";
            f.BackColor=Color.White;
            var content=new TableLayoutPanel {Dock=DockStyle.Fill,ColumnCount=1,RowCount=6,Padding=new Padding(12)};
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
            foreach(int percent in new[]{28,12,11,15,10,24})content.RowStyles.Add(new RowStyle(SizeType.Percent,percent));
            content.Controls.Add(new PictureBox {Image=brand,SizeMode=PictureBoxSizeMode.Zoom,Dock=DockStyle.Fill,Margin=new Padding(8)});
            content.Controls.Add(new Label {Text="Vibe Anywhere",Font=titleFont,ForeColor=Color.FromArgb(32,34,39),AutoSize=true,Anchor=AnchorStyles.None});
            content.Controls.Add(new Label {Name="version",Text=ClientUpdates.Version+"  ·  Build "+ClientUpdates.Build+"  ·  Windows x64",
                ForeColor=Color.DimGray,AutoSize=true,Anchor=AnchorStyles.None});
            var links=new FlowLayoutPanel {AutoSize=true,WrapContents=false,Anchor=AnchorStyles.None};
            foreach(var link in new[]{ProjectLink(owner.L("作者 · WheaterW","Created by WheaterW"),AuthorUrl,0),
                ProjectLink("GitHub",ProjectUrl,0),ProjectLink("Apache-2.0",ProjectUrl+"/blob/master/LICENSE",0)}) {
                link.AutoSize=true;link.Margin=new Padding(9,0,9,0);link.LinkColor=Color.FromArgb(38,84,176);
                links.Controls.Add(link);
            }
            content.Controls.Add(links);
            var credit=Credit(0);
            credit.Dock=DockStyle.Fill;credit.Margin=Padding.Empty;
            content.Controls.Add(credit);
            var actions=new FlowLayoutPanel {AutoSize=true,WrapContents=false,Anchor=AnchorStyles.None};
            var update=new Button {Text=owner.L("检查更新…","Check for updates…"),DialogResult=DialogResult.Yes,Size=new Size(174,34)};
            var close=new Button {Text=owner.L("关闭","Close"),DialogResult=DialogResult.Cancel,Size=new Size(96,34)};
            actions.Controls.AddRange(new Control[]{update,close});
            content.Controls.Add(actions);
            f.Controls.Add(content);
            f.CancelButton=close;f.AcceptButton=close;f.ActiveControl=close;
            PrepareSheet(f);
            return f.ShowDialog(owner)==DialogResult.Yes;
        }
    }
    internal static DialogResult Upgrade(MainWindow owner,string[] hosts) {
        var p=owner.Pref;
        bool many=hosts.Length>1;
        bool wide=hosts.Any(h=>TextRenderer.MeasureText(h,owner.Font).Width>MainWindow.Px(416,owner.DeviceDpi));
        int listHeight=Math.Min(hosts.Length,5)*22+(wide?20:0);
        int row=116+listHeight;
        using(var f=Sheet(owner,p.L("工作台有可用更新","Workspace update available"),row+56)) {
            f.Name="upgradeDialog";
            Label(f,p.L("远端工作台可更新到 ","Update available for ")+Remote.Release,20,15,440);
            f.Controls.Add(new TextBox {Name="versions",Multiline=true,ReadOnly=true,TabStop=false,WordWrap=false,
                ScrollBars=(wide?ScrollBars.Horizontal:ScrollBars.None)|(hosts.Length>5?ScrollBars.Vertical:ScrollBars.None),
                BorderStyle=BorderStyle.None,Left=20,Top=46,Width=440,Height=listHeight+12,Lines=hosts});
            f.Controls.Add(new Label {Left=20,Top=63+listHeight,Width=440,Height=48,Text=many?
                p.L("将逐台更新，每台工作台会短暂重启。单台失败后会继续更新其余主机。","Each workspace will restart briefly in turn. If one fails, updates continue on the remaining hosts."):
                p.L("更新会短暂重启远端工作台，可能中断正在使用的连接。","The remote workspace will restart briefly. Active connections may be interrupted.")});
            var update=Button(f,many?p.L("全部更新并连接","Update all and connect"):p.L("更新并连接","Update and connect"),15,row,DialogResult.Yes);
            update.Width=174;
            var keep=Button(f,p.L("继续使用现有版本","Keep current version"),195,row,DialogResult.No);
            keep.Width=178;
            Button(f,p.L("取消","Cancel"),379,row,DialogResult.Cancel).Width=86;
            f.AcceptButton=keep;f.ActiveControl=keep;
            PrepareSheet(f);
            return f.ShowDialog(owner);
        }
    }
    public static Profile Select(MainWindow owner,bool phone) {
        var p=owner.Pref;
        using(var f=Sheet(owner,phone?p.L("手机扫码","Phone QR"):p.L("选择 SSH 主机","Choose SSH host"),385)) {
            Label(f,p.L("SSH 配置中的主机，或 user@host","SSH alias or user@host"),24,20,435);
            var host=new ComboBox { Left=24,Top=48,Width=430,AutoCompleteMode=AutoCompleteMode.SuggestAppend,AutoCompleteSource=AutoCompleteSource.ListItems };
            host.Items.AddRange(p.Aliases().Cast<object>().ToArray());
            f.Controls.Add(host);
            var list=new ListBox {Left=24,Top=82,Width=430,Height=130,IntegralHeight=false,HorizontalScrollbar=true};
            foreach(var h in p.History()) list.Items.Add(h.Profile().Key);
            foreach(string alias in host.Items)
                if(!p.Hosts.Values.Any(h=>h.Host==alias))list.Items.Add(alias);
            if(list.Items.Count==0) {
                list.Visible=false;
                Label(f,p.L("暂无历史连接，请在上方输入地址。","No recent connections. Enter a host above."),24,115,435);
            }
            f.Controls.Add(list);
            Label(f,p.L("SSH 端口（留空沿用配置）","SSH port (optional)"),24,223,215);
            Label(f,p.L("工作台端口（自动探测）","Service port (auto)"),253,223,210);
            var ssh=new TextBox {Left=24,Top=249,Width=199};
            var service=new TextBox {Left=253,Top=249,Width=201,Enabled=!phone};
            f.Controls.Add(ssh);f.Controls.Add(service);
            bool applying=false;
            host.TextChanged+=delegate{
                if(applying||list.SelectedIndex<0)return;
                list.ClearSelected();ssh.Clear();service.Clear();
            };
            list.SelectedIndexChanged+=delegate{
                if(list.SelectedItem==null)return;
                applying=true;
                string item=(string)list.SelectedItem;
                Preferences.Entry h;
                if(p.Hosts.TryGetValue(item,out h)) {
                    host.Text=h.Host;ssh.Text=h.Port==0?"":h.Port.ToString();service.Text=h.Service==18765?"":h.Service.ToString();
                } else {host.Text=item;ssh.Clear();service.Clear();}
                applying=false;
            };
            Label(f,p.L("首次登录需先在 OpenSSH 中核验指纹并配置密钥。","Verify the host key and configure OpenSSH keys first."),24,291,435);
            Button(f,p.L("取消","Cancel"),245,331,DialogResult.Cancel);
            var ok=Button(f,phone?p.L("生成二维码","QR code"):p.L("连接","Connect"),355,331,DialogResult.OK);
            list.DoubleClick+=delegate{if(list.SelectedIndex>=0)ok.PerformClick();};
            PrepareSheet(f);
            while(f.ShowDialog(owner)==DialogResult.OK) {
                try {return new Profile(host.Text.Trim(),ssh.Text.Trim()==""?0:Int32.Parse(ssh.Text),service.Text.Trim()==""?18765:Int32.Parse(service.Text));}
                catch(Exception ex){MessageBox.Show(owner,ex.Message);}
            }
            return null;
        }
    }
    public static void Settings(MainWindow owner) {
        var p=owner.Pref;
        using(var f=Sheet(owner,p.L("设置","Settings"),247)) {
            Label(f,p.L("界面语言","Language"),24,24,136);
            var lang=new ComboBox {Left=162,Top=20,Width=290,DropDownStyle=ComboBoxStyle.DropDownList};
            lang.Items.AddRange(new object[]{p.L("跟随系统","System"),"简体中文","English"});
            string[] choices={"system","zh-CN","en"};lang.SelectedIndex=Math.Max(0,Array.IndexOf(choices,p.Language));
            f.Controls.Add(lang);
            var restore=new CheckBox{Text=p.L("启动时恢复上次主机及有固定标签的主机","Restore last host and hosts with pinned tabs"),Checked=p.Restore,Left=24,Top=72,Width=435};
            var updates=new CheckBox{Text=p.L("启动时检查 GitHub 上游发布","Check GitHub releases at startup"),Checked=p.Updates,Left=24,Top=109,Width=435};
            f.Controls.Add(restore);f.Controls.Add(updates);
            Button(f,p.L("取消","Cancel"),245,187,DialogResult.Cancel);
            Button(f,p.L("完成","Done"),355,187,DialogResult.OK);
            PrepareSheet(f);
            if(f.ShowDialog(owner)!=DialogResult.OK)return;
            p.Restore=restore.Checked;p.Updates=updates.Checked;owner.Language(choices[lang.SelectedIndex]);p.Save();
        }
    }
}
