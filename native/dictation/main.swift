// Diktat-Helfer für Leitstand: nimmt das Mikrofon auf und erkennt Sprache mit der macOS-Spracherkennung
// (SFSpeechRecognizer, wenn möglich auf dem Gerät, ohne Schlüssel und ohne Konto).
//
// Protokoll: eine JSON-Zeile pro Ereignis auf stdout (NDJSON)
//   {"type":"ready"}                         Aufnahme läuft
//   {"type":"partial","text":"…","task":0}   Zwischenstand der laufenden Erkennungsaufgabe
//   {"type":"segment","text":"…","task":0}   Aufgabe abgeschlossen (z. B. nach Stille); es geht mit task+1 weiter
//   {"type":"level","value":0.42}           Eingangspegel 0…1 (etwa 25 je Sekunde)
//   {"type":"final","text":"…","task":n}     Endergebnis der letzten Aufgabe, danach Ende
// Eine Aufnahme läuft durch, bis gestoppt wird: Endet eine Erkennungsaufgabe von selbst (Stille, Zeitgrenze, Fehler),
// startet sofort eine neue am selben Tonstrom – Mikrofon und Pegel laufen ununterbrochen weiter. Den ganzen Text setzt
// Alraune aus den Aufgaben zusammen (src/main/dictation/transcript.ts).
//   {"type":"error","code":"…","message":"…"} Fehler, danach Ende
// Beenden: SIGTERM, SIGINT, Zeile "stop" oder EOF auf stdin. Der Helfer schickt dann noch "final".
// `--probe` gibt nur den Stand der Berechtigungen aus, ohne Dialog und ohne Aufnahme.
// `--locale <BCP-47>` sets the recognition language (Alraune passes the app language, e.g. en-US or de-DE);
// without it the system language is used.
import AVFoundation
import Foundation
import Speech

let out = FileHandle.standardOutput
let emitLock = NSLock()

func emit(_ obj: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []) else { return }
  emitLock.lock()
  out.write(data)
  out.write("\n".data(using: .utf8)!)
  emitLock.unlock()
}

func fail(_ code: String, _ message: String) -> Never {
  emit(["type": "error", "code": code, "message": message])
  exit(2)
}

func micStatusName(_ s: AVAuthorizationStatus) -> String {
  switch s {
  case .authorized: return "authorized"
  case .denied: return "denied"
  case .restricted: return "restricted"
  case .notDetermined: return "not_determined"
  @unknown default: return "unknown"
  }
}

func speechStatusName(_ s: SFSpeechRecognizerAuthorizationStatus) -> String {
  switch s {
  case .authorized: return "authorized"
  case .denied: return "denied"
  case .restricted: return "restricted"
  case .notDetermined: return "not_determined"
  @unknown default: return "unknown"
  }
}

func requestedLocale() -> String? {
  let args = CommandLine.arguments
  guard let i = args.firstIndex(of: "--locale"), i + 1 < args.count else { return nil }
  let tag = args[i + 1].trimmingCharacters(in: .whitespaces)
  return tag.isEmpty ? nil : tag
}

func makeRecognizer() -> SFSpeechRecognizer? {
  if let tag = requestedLocale(), let r = SFSpeechRecognizer(locale: Locale(identifier: tag)) { return r }
  return SFSpeechRecognizer()
}

if CommandLine.arguments.contains("--probe") {
  let r = makeRecognizer()
  emit([
    "type": "probe",
    "mic": micStatusName(AVCaptureDevice.authorizationStatus(for: .audio)),
    "speech": speechStatusName(SFSpeechRecognizer.authorizationStatus()),
    "locale": r?.locale.identifier ?? NSNull(),
    "available": r?.isAvailable ?? false,
    "onDevice": r?.supportsOnDeviceRecognition ?? false,
  ])
  exit(0)
}

// ---- Berechtigungen (fragt selbst an; der Dialog gehört der App, die den Helfer gestartet hat) ----

func ensureMicrophone() {
  switch AVCaptureDevice.authorizationStatus(for: .audio) {
  case .authorized: return
  case .notDetermined:
    let sem = DispatchSemaphore(value: 0)
    var granted = false
    AVCaptureDevice.requestAccess(for: .audio) { ok in
      granted = ok
      sem.signal()
    }
    sem.wait()
    if !granted { fail("mic_denied", "Microphone access was not allowed.") }
  case .denied: fail("mic_denied", "Microphone access is denied.")
  case .restricted: fail("mic_denied", "Microphone access is blocked by a policy.")
  @unknown default: fail("mic_denied", "Microphone access unknown.")
  }
}

func ensureSpeech() {
  var status = SFSpeechRecognizer.authorizationStatus()
  if status == .notDetermined {
    let sem = DispatchSemaphore(value: 0)
    SFSpeechRecognizer.requestAuthorization { s in
      status = s
      sem.signal()
    }
    sem.wait()
  }
  switch status {
  case .authorized: return
  case .restricted: fail("speech_denied", "Speech recognition is blocked by a policy.")
  default: fail("speech_denied", "Speech recognition was not allowed.")
  }
}

ensureMicrophone()
ensureSpeech()

guard let recognizer = makeRecognizer() else { fail("unavailable", "There is no speech recognition for this language.") }
guard recognizer.isAvailable else { fail("unavailable", "Speech recognition is not available right now.") }

// Nur lokal: Ohne Modell auf dem Gerät würde der Ton an Apple gehen – dann lieber abbrechen und erklären
guard recognizer.supportsOnDeviceRecognition else {
  fail("unavailable", "On-device recognition is not installed for this language. System Settings → Keyboard → Dictation: add the language, then try again.")
}

func makeRequest() -> SFSpeechAudioBufferRecognitionRequest {
  let r = SFSpeechAudioBufferRecognitionRequest()
  r.shouldReportPartialResults = true
  r.requiresOnDeviceRecognition = true
  if #available(macOS 13.0, *) { r.addsPunctuation = true }
  return r
}

// Die laufende Anfrage; der Ton-Abgriff hängt jeden Puffer an die gerade aktuelle (Wechsel unter Sperre)
let requestLock = NSLock()
var request = makeRequest()
func currentRequest() -> SFSpeechAudioBufferRecognitionRequest {
  requestLock.lock()
  defer { requestLock.unlock() }
  return request
}

let engine = AVAudioEngine()
let input = engine.inputNode
let format = input.outputFormat(forBus: 0)
if format.channelCount == 0 || format.sampleRate == 0 { fail("no_input", "No microphone found.") }
// Pegel: RMS des Puffers in dB, -55…-10 dB auf 0…1 abgebildet; höchstens alle 40 ms ein Wert
var lastLevelAt = DispatchTime.now().uptimeNanoseconds
func level(of buffer: AVAudioPCMBuffer) -> Double? {
  guard let ch = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return nil }
  let n = Int(buffer.frameLength)
  var sum: Float = 0
  for i in 0..<n { sum += ch[i] * ch[i] }
  let rms = sqrt(sum / Float(n))
  let db = 20 * log10(max(rms, 1e-7))
  return Double(min(1, max(0, (db + 55) / 45)))
}
input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
  currentRequest().append(buffer)
  let now = DispatchTime.now().uptimeNanoseconds
  if now - lastLevelAt >= 40_000_000, let v = level(of: buffer) {
    lastLevelAt = now
    emit(["type": "level", "value": (v * 100).rounded() / 100])
  }
}
engine.prepare()
do {
  try engine.start()
} catch {
  fail("audio_failed", "Recording could not be started: \(error.localizedDescription)")
}

// ---- Zustand: alles auf der Hauptwarteschlange ----
var lastText = ""
var taskNo = 0
var stopping = false
var finished = false
var task: SFSpeechRecognitionTask?
// Gegen eine Schleife aus sofort scheiternden Aufgaben (z. B. Erkennung weg): nur Aufgaben zählen, die ohne Text
// schneller als 1,5 s enden. Stille endet langsamer und zählt nie – Pausen beliebiger Länge beenden nichts.
var emptyRestarts = 0
var taskStartedAt = DispatchTime.now().uptimeNanoseconds

func finish(_ text: String) {
  if finished { return }
  finished = true
  emit(["type": "final", "text": text, "task": taskNo])
  exit(0)
}

func stopAudio() {
  if engine.isRunning { engine.stop() }
  input.removeTap(onBus: 0)
}

func requestStop() {
  if stopping || finished { return }
  stopping = true
  stopAudio()
  currentRequest().endAudio()
  // Kommt das Endergebnis nicht rechtzeitig, gilt der letzte Zwischenstand
  DispatchQueue.main.asyncAfter(deadline: .now() + 3) { finish(lastText) }
}

/** Die laufende Aufgabe ist von selbst zu Ende: Stand festhalten und sofort mit einer neuen weitermachen. */
func nextTask() {
  emit(["type": "segment", "text": lastText, "task": taskNo])
  let quick = DispatchTime.now().uptimeNanoseconds - taskStartedAt < 1_500_000_000
  emptyRestarts = lastText.isEmpty && quick ? emptyRestarts + 1 : 0
  if emptyRestarts > 20 {
    stopAudio()
    emit(["type": "error", "code": "recognition_failed", "message": "Speech recognition keeps stopping."])
    exit(3)
  }
  let old = task
  requestLock.lock()
  let oldRequest = request
  request = makeRequest()
  requestLock.unlock()
  oldRequest.endAudio()
  old?.cancel()
  taskNo += 1
  lastText = ""
  startTask()
}

func startTask() {
  let mine = taskNo
  taskStartedAt = DispatchTime.now().uptimeNanoseconds
  task = recognizer.recognitionTask(with: currentRequest()) { result, error in
    DispatchQueue.main.async {
      // Spätes Ergebnis einer abgelösten Aufgabe: zählt nicht mehr
      if finished || mine != taskNo { return }
      if let result = result {
        lastText = result.bestTranscription.formattedString
        if result.isFinal {
          if stopping { finish(lastText) } else { nextTask() }
          return
        }
        emit(["type": "partial", "text": lastText, "task": mine])
      }
      if let error = error {
        // Nach einem Stopp ist ein Abbruch-Fehler normal: dann zählt, was bisher erkannt wurde
        if stopping {
          finish(lastText)
          return
        }
        // Stille („nichts erkannt“), Zeitgrenze o. ä.: weiter mit einer neuen Aufgabe, der Text bleibt
        let ns = error as NSError
        if taskNo == 0 && lastText.isEmpty && emptyRestarts == 0 && ns.domain != "kAFAssistantErrorDomain" {
          stopAudio()
          emit(["type": "error", "code": "recognition_failed", "message": "Speech recognition failed: \(ns.localizedDescription) (\(ns.domain) \(ns.code))"])
          exit(3)
        }
        nextTask()
      }
    }
  }
}
startTask()

signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
let sigTerm = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
sigTerm.setEventHandler { requestStop() }
sigTerm.resume()
let sigInt = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
sigInt.setEventHandler { requestStop() }
sigInt.resume()

// stdin: Zeile "stop" oder EOF beendet die Aufnahme
Thread.detachNewThread {
  while let line = readLine(strippingNewline: true) {
    if line.trimmingCharacters(in: .whitespaces) == "stop" { break }
  }
  DispatchQueue.main.async { requestStop() }
}

emit(["type": "ready", "locale": recognizer.locale.identifier, "onDevice": request.requiresOnDeviceRecognition])
dispatchMain()
