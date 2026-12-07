# Chat dictation: Windows speech recognition, dictation only. Prints
# READY once listening, then one TRANSCRIPT:<base64 utf-8> line per phrase.
Add-Type -AssemblyName System.Speech
$source = @'
using System;
using System.Speech.Recognition;
using System.Text;
public static class IntelliLinkDictate {
  public static void Run() {
    RecognizerInfo selected = null;
    foreach (RecognizerInfo info in SpeechRecognitionEngine.InstalledRecognizers()) {
      if (info.Culture.Name == "en-US") { selected = info; break; }
      if (selected == null) selected = info;
    }
    if (selected == null) throw new Exception("No Windows speech recognizer is installed.");
    var engine = new SpeechRecognitionEngine(selected);
    engine.LoadGrammar(new DictationGrammar());
    engine.SetInputToDefaultAudioDevice();
    engine.SpeechRecognized += delegate(object sender, SpeechRecognizedEventArgs e) {
      if (e.Result.Confidence < 0.30 || String.IsNullOrWhiteSpace(e.Result.Text)) return;
      Console.WriteLine("TRANSCRIPT:" + Convert.ToBase64String(Encoding.UTF8.GetBytes(e.Result.Text))); Console.Out.Flush();
    };
    engine.RecognizeAsync(RecognizeMode.Multiple);
    Console.WriteLine("READY"); Console.Out.Flush();
    while (true) System.Threading.Thread.Sleep(500);
  }
}
'@
Add-Type -TypeDefinition $source -ReferencedAssemblies ([System.Speech.Recognition.SpeechRecognitionEngine].Assembly.Location)
[IntelliLinkDictate]::Run()
