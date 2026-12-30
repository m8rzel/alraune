// Dictation helper for Leitstand: records the microphone and recognizes speech with macOS speech recognition
// (SFSpeechRecognizer, on the device if possible, without keys and without an account).
//
// Protocol: one JSON line per event on stdout (NDJSON)
//   {"type":"ready"}                         recording is running
//   {"type":"partial","text":"…","task":0}   intermediate result of the current recognition task
//   {"type":"segment","text":"…","task":0}   task finished (e.g. after silence); continues with task+1
//   {"type":"level","value":0.42}           input level 0…1 (about 25 per second)
//   {"type":"final","text":"…","task":n}     final result of the last task, then end
// A recording runs until it is stopped: if a recognition task ends by itself (silence, time limit, error),
// a new one starts immediately on the same audio stream – microphone and level keep running without interruption. Alraune
// assembles the whole text from the tasks (src/main/dictation/transcript.ts).
//   {"type":"error","code":"…","message":"…"} error, then end
// Stopping: SIGTERM, SIGINT, line "stop" or EOF on stdin. The helper then still sends "final".
// `--probe` only prints the state of the permissions, without a dialog and without recording.
// `--locale <BCP-47>` sets the recognition language (Alraune passes the app language, e.g. en-US or de-DE);
// without it the system language is used.
// `--terms <lines>` names terms the recognition should expect (one per line, e.g. "Backend").
// `--capture` only records and does not recognize (needs only the microphone permission): instead of partial/segment/final
//   {"type":"audio","pcm":"…"}               16 kHz mono, 16-bit little-endian, base64
// come out until it is stopped; the recognition is then done by Alraune's local model (src/main/dictation/worker.ts).
// `--stdin-audio` recognizes audio from stdin instead of the microphone (16 kHz mono, 16-bit little-endian, as raw bytes; EOF ends
//   it). For the desk buddy, which has its own microphone; needs only the permission for speech recognition.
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

func requestedTerms() -> [String] {
  let args = CommandLine.arguments
  guard let i = args.firstIndex(of: "--terms"), i + 1 < args.count else { return [] }
  return args[i + 1].split(separator: "\n").map(String.init)
}
let terms = requestedTerms()
let captureOnly = CommandLine.arguments.contains("--capture")
let stdinAudio = CommandLine.arguments.contains("--stdin-audio")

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

// ---- Permissions (requests them itself; the dialog belongs to the app that started the helper) ----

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

// Level: RMS of the buffer in dB, -55…-10 dB mapped to 0…1; at most one value every 40 ms
func level(of buffer: AVAudioPCMBuffer) -> Double? {
  guard let ch = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return nil }
  let n = Int(buffer.frameLength)
  var sum: Float = 0
  for i in 0..<n { sum += ch[i] * ch[i] }
  let rms = sqrt(sum / Float(n))
  let db = 20 * log10(max(rms, 1e-7))
  return Double(min(1, max(0, (db + 55) / 45)))
}

/** `--capture`: microphone → 16 kHz mono on stdout until stopped. */
func runCapture() -> Never {
  let engine = AVAudioEngine()
  let input = engine.inputNode
  let format = input.outputFormat(forBus: 0)
  if format.channelCount == 0 || format.sampleRate == 0 { fail("no_input", "No microphone found.") }
  guard let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true),
    let converter = AVAudioConverter(from: format, to: target)
  else { fail("audio_failed", "Recording could not be started: format") }
  var lastLevelAt = DispatchTime.now().uptimeNanoseconds
  input.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in
    let room = AVAudioFrameCount(Double(buffer.frameLength) * 16_000 / format.sampleRate) + 64
    if let pcm = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: room) {
      var given = false
      // .noDataNow instead of .endOfStream: the converter keeps its state for the next buffer
      converter.convert(to: pcm, error: nil) { _, status in
        if given {
          status.pointee = .noDataNow
          return nil
        }
        given = true
        status.pointee = .haveData
        return buffer
      }
      if pcm.frameLength > 0, let ch = pcm.int16ChannelData?[0] {
        emit(["type": "audio", "pcm": Data(bytes: ch, count: Int(pcm.frameLength) * 2).base64EncodedString()])
      }
    }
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
  emit(["type": "ready"])
  // SIGTERM ends the process by default, which is right here: every buffer has already been written
  while let line = readLine(strippingNewline: true) {
    if line.trimmingCharacters(in: .whitespaces) == "stop" { break }
  }
  input.removeTap(onBus: 0)
  engine.stop()
  exit(0)
}

if !stdinAudio { ensureMicrophone() }
if captureOnly { runCapture() }
ensureSpeech()

guard let recognizer = makeRecognizer() else { fail("unavailable", "There is no speech recognition for this language.") }
guard recognizer.isAvailable else { fail("unavailable", "Speech recognition is not available right now.") }

// Local only: without a model on the device the audio would go to Apple – then rather abort and explain
guard recognizer.supportsOnDeviceRecognition else {
  fail("unavailable", "On-device recognition is not installed for this language. System Settings → Keyboard → Dictation: add the language, then try again.")
}

func makeRequest() -> SFSpeechAudioBufferRecognitionRequest {
  let r = SFSpeechAudioBufferRecognitionRequest()
  r.shouldReportPartialResults = true
  r.requiresOnDeviceRecognition = true
  if #available(macOS 13.0, *) { r.addsPunctuation = true }
  r.contextualStrings = terms
  return r
}

// The current request; the audio tap appends every buffer to the one that is current right now (switching under a lock)
let requestLock = NSLock()
var request = makeRequest()
func currentRequest() -> SFSpeechAudioBufferRecognitionRequest {
  requestLock.lock()
  defer { requestLock.unlock() }
  return request
}

let engine: AVAudioEngine? = stdinAudio ? nil : AVAudioEngine()
var lastLevelAt = DispatchTime.now().uptimeNanoseconds
if let engine = engine {
  let input = engine.inputNode
  let format = input.outputFormat(forBus: 0)
  if format.channelCount == 0 || format.sampleRate == 0 { fail("no_input", "No microphone found.") }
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
}

/** `--stdin-audio`: raw samples until EOF. */
func readStdinAudio() {
  guard let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false) else { return }
  var rest = Data()
  while true {
    let chunk = FileHandle.standardInput.availableData
    if chunk.isEmpty { return }
    rest.append(chunk)
    let frames = rest.count / 2
    if frames == 0 { continue }
    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)), let out = buffer.floatChannelData?[0] else { return }
    buffer.frameLength = AVAudioFrameCount(frames)
    let bytes = [UInt8](rest.prefix(frames * 2))
    for i in 0..<frames { out[i] = Float(Int16(bitPattern: UInt16(bytes[2 * i]) | UInt16(bytes[2 * i + 1]) << 8)) / 32768 }
    rest = Data(rest.dropFirst(frames * 2))
    currentRequest().append(buffer)
  }
}

// ---- State: everything on the main queue ----
var lastText = ""
var taskNo = 0
var stopping = false
var finished = false
var task: SFSpeechRecognitionTask?
// Against a loop of immediately failing tasks (e.g. recognition gone): only tasks that end without text
// faster than 1.5 s count. Silence ends more slowly and never counts – pauses of any length end nothing.
var emptyRestarts = 0
var taskStartedAt = DispatchTime.now().uptimeNanoseconds

func finish(_ text: String) {
  if finished { return }
  finished = true
  emit(["type": "final", "text": text, "task": taskNo])
  exit(0)
}

func stopAudio() {
  guard let engine = engine else { return }
  if engine.isRunning { engine.stop() }
  engine.inputNode.removeTap(onBus: 0)
}

func requestStop() {
  if stopping || finished { return }
  stopping = true
  stopAudio()
  currentRequest().endAudio()
  // If the final result does not arrive in time, the last intermediate result applies
  DispatchQueue.main.asyncAfter(deadline: .now() + 3) { finish(lastText) }
}

/** The current task has ended by itself: keep its result and continue immediately with a new one. */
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
      // Late result of a replaced task: no longer counts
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
        // After a stop a cancellation error is normal: then what was recognized so far counts
        if stopping {
          finish(lastText)
          return
        }
        // Silence ("nothing recognized"), time limit or similar: continue with a new task, the text stays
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

// stdin: line "stop" or EOF ends the recording
Thread.detachNewThread {
  if stdinAudio {
    readStdinAudio()
  } else {
    while let line = readLine(strippingNewline: true) {
      if line.trimmingCharacters(in: .whitespaces) == "stop" { break }
    }
  }
  DispatchQueue.main.async { requestStop() }
}

emit(["type": "ready", "locale": recognizer.locale.identifier, "onDevice": request.requiresOnDeviceRecognition])
dispatchMain()
