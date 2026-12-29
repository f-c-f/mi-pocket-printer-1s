using System;
using System.IO;
using System.Runtime.InteropServices;
using D=AutoConnect.Device;
internal static class Test{
    static void Validate(bool ok,string msg){if (!ok) throw new Exception(msg);}
    static void Fail(Action a, string text){
        try{a();}catch(InvalidOperationException e){if(e.Message.Contains(text))return;throw;}
        throw new Exception("expected failure "+text);
    }
    public static void Main(string[] args){
        try { Run(args); } catch(Exception e){Console.WriteLine(e.GetType().Name + " " + e.Message); Environment.ExitCode=1;}
    }
    public static void Run(string[] args){
        Validate(Marshal.SizeOf(typeof(D))==560,"device size");
        Validate(Marshal.SizeOf(typeof(AutoConnect.Search))==(IntPtr.Size==8 ? 40 : 32),"search size");
        Validate((int)Marshal.OffsetOf(typeof(D),"Name")==64,"name offset");
        var paired=new D{Paired=1,Name="米家口袋打印机1234",Address=0x020000001234};
        var mismatch=new D{Paired=1,Name="米家口袋照片打印机 1234",Address=0x02000000ABCD};
        var paired1s=new D{Paired=1,Name="Mi Portable Photo Printer 1s",Address=paired.Address};
        var unpaired=new D{Name=paired.Name,Address=paired.Address};
        var foreign=new D{Paired=1,Name="Notebook 1234",Address=0x020000021234};
        Fail(()=>AutoConnect.FindAddress(new D[]{}),"没有找到");
        Fail(()=>AutoConnect.FindAddress(new[]{unpaired,foreign,new D{Paired=1,Name=paired.Name,Address=0}}),"没有找到");
        Fail(()=>AutoConnect.FindAddress(new[]{paired,mismatch}),"多个");
        Validate(AutoConnect.FindAddress(new[]{paired,foreign,paired1s,unpaired,paired})=="020000001234","match");
        Validate(AutoConnect.FindAddress(new[]{mismatch})=="02000000ABCD","name");
        Validate(AutoConnect.FindAddress(new[]{paired1s})=="020000001234","address");
        string target=Path.Combine("dist/test","打印机 #1 & (相片) %");
        Directory.CreateDirectory(target);
        File.Copy(Path.Combine("web",AutoConnect.PageName),Path.Combine(target,AutoConnect.PageName),true);
        var url=AutoConnect.LocalPage(target,AutoConnect.FindAddress(new[]{paired}));
        Validate(new Uri(url).LocalPath==Path.GetFullPath(Path.Combine(target,AutoConnect.PageName)),"path escaping "+url);
        Validate(new Uri(url).Fragment=="#mi1s=020000001234","fragment");
        string dirty=Path.Combine("dist/test","wrong");
        Directory.CreateDirectory(dirty);
        File.WriteAllText(Path.Combine(dirty,AutoConnect.PageName),"<html>other version</html>");
        Fail(()=>AutoConnect.LocalPage(dirty,"020000001234"),"配套");
        Fail(()=>AutoConnect.LocalPage(Path.Combine("dist/test","absent"),"020000001234"),"配套");
        Console.WriteLine("PASS: printer selection, Unicode paths and offline HTML validation.");
    }
}
