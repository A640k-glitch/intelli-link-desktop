Add-Type -AssemblyName System.Windows.Forms

$source = @'
using System;
using System.Windows.Forms;
using Microsoft.Win32;

public static class IntelliLinkPowerEvents {
  public static void Run() {
    SystemEvents.PowerModeChanged += delegate(object sender, PowerModeChangedEventArgs args) {
      if (args.Mode == PowerModes.Suspend) {
        Console.WriteLine("SUSPEND");
        Console.Out.Flush();
      } else if (args.Mode == PowerModes.Resume) {
        Console.WriteLine("RESUME");
        Console.Out.Flush();
      }
    };
    Console.WriteLine("READY");
    Console.Out.Flush();
    Application.Run();
  }
}
'@

Add-Type -TypeDefinition $source -ReferencedAssemblies ([System.Windows.Forms.Application].Assembly.Location)
[IntelliLinkPowerEvents]::Run()
