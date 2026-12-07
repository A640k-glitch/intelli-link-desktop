param([string]$Voice = 'Microsoft Zira Desktop')
Add-Type -AssemblyName System.Speech
$source = @'
using System;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Media;
using System.Text;
public static class IntelliLinkWake {
  static SpeechRecognitionEngine engine;
  static SpeechSynthesizer speaker;
  static DictationGrammar dictation;
  static DateTime activeUntil = DateTime.MinValue;
  public static void Run(string voice) {
    RecognizerInfo selected = null;
    foreach (RecognizerInfo info in SpeechRecognitionEngine.InstalledRecognizers()) {
      if (info.Culture.Name == "en-US") { selected = info; break; }
    }
    if (selected == null) throw new Exception("English speech recognizer unavailable");
    engine = new SpeechRecognitionEngine(selected);
    var choices = new Choices();
    choices.Add("intelli link");
    choices.Add("hey intelli link");
    var builder = new GrammarBuilder();
    builder.Culture = selected.Culture;
    builder.Append(choices);
    var wake = new Grammar(builder); wake.Name = "wake"; wake.Priority = 100;
    engine.LoadGrammar(wake);
    dictation = new DictationGrammar(); dictation.Name = "dictation"; dictation.Enabled = false;
    engine.LoadGrammar(dictation);
    engine.SetInputToDefaultAudioDevice();
    speaker = new SpeechSynthesizer();
    try { speaker.SelectVoice(voice); } catch (ArgumentException) { }
    engine.SpeechRecognized += delegate(object sender, SpeechRecognizedEventArgs e) {
      if (e.Result.Confidence < 0.50) return;
      if (e.Result.Grammar.Name == "wake") {
        activeUntil = DateTime.UtcNow.AddSeconds(20);
        dictation.Enabled = true;
        Console.WriteLine("WAKE"); Console.Out.Flush();
        new SoundPlayer(@"C:\Windows\Media\Windows Proximity Connection.wav").Play(); speaker.SpeakAsyncCancelAll(); speaker.SpeakAsync("Talk to me");
      } else if (DateTime.UtcNow < activeUntil && e.Result.Grammar.Name == "dictation") {
        activeUntil = DateTime.UtcNow.AddSeconds(20);
        Console.WriteLine("TRANSCRIPT:" + Convert.ToBase64String(Encoding.UTF8.GetBytes(e.Result.Text))); Console.Out.Flush();
      }
    };
    engine.RecognizeCompleted += delegate(object sender, RecognizeCompletedEventArgs e) {
      if (e.Error != null) Console.Error.WriteLine("Recognition stopped: " + e.Error.Message);
      else Console.Error.WriteLine("Recognition stopped unexpectedly.");
      Environment.Exit(1);
    };
    engine.RecognizeAsync(RecognizeMode.Multiple);
    Console.WriteLine("LISTENING");
    Console.Out.Flush();
    bool wasActive = false;
    while (true) {
      bool active = DateTime.UtcNow < activeUntil;
      if (wasActive && !active) { dictation.Enabled = false; Console.WriteLine("IDLE"); Console.Out.Flush(); }
      wasActive = active;
      System.Threading.Thread.Sleep(250);
    }
  }
}
'@
Add-Type -TypeDefinition $source -ReferencedAssemblies ([System.Speech.Recognition.SpeechRecognitionEngine].Assembly.Location)
[IntelliLinkWake]::Run($Voice)
