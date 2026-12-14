import AVFoundation
import Speech

@objc(LatenkhadeVoice)
final class LatenkhadeVoice: CAPPlugin, CAPBridgedPlugin {
    let identifier = "LatenkhadeVoice"
    let jsName = "LatenkhadeVoice"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancel", returnType: CAPPluginReturnPromise)
    ]

    private final class Session {
        let id: String
        let recognizer: SFSpeechRecognizer
        var audioActive = false
        var awaitingForeground = false
        var didStartRecording = false
        var previousAudio: (AVAudioSession.Category, AVAudioSession.Mode, AVAudioSession.CategoryOptions)?
        var request: SFSpeechAudioBufferRecognitionRequest?
        var task: SFSpeechRecognitionTask?
        var engine: AVAudioEngine?
        var deadline: DispatchWorkItem?
        var hadPartial = false

        init(id: String, recognizer: SFSpeechRecognizer) {
            self.id = id
            self.recognizer = recognizer
        }
    }

    private var active: Session?
    private var observers: [NSObjectProtocol] = []

    override func load() {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil,
                                            queue: .main) { [weak self] _ in self?.cancelActive() })
        observers.append(center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil,
                                            queue: .main) { [weak self] _ in
            // Permission sheets may make the app inactive before a microphone session exists.
            if self?.active?.didStartRecording == true { self?.cancelActive() }
        })
        observers.append(center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil,
                                            queue: .main) { [weak self] _ in
            guard let self, let session = self.active, session.awaitingForeground else { return }
            self.record(session)
        })
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil,
                                            queue: .main) { [weak self] event in
            if event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
                self?.cancelActive()
            }
        })
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: nil,
                                            queue: .main) { [weak self] _ in
            guard let self, let session = self.active, session.engine != nil,
                  !AVAudioSession.sharedInstance().isInputAvailable else { return }
            self.finish(session, type: "error", code: "audio-capture")
        })
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        if let session = active {
            session.deadline?.cancel()
            stopRecording(session)
            session.task?.cancel()
        }
    }

    @objc func start(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard let id = call.getString("sessionId"), !id.isEmpty, id.utf8.count <= 80,
                  call.getString("language") == "ar-SA" else {
                call.reject("Unsupported speech request", "language-not-supported")
                return
            }
            guard UIApplication.shared.applicationState == .active, self.active == nil else {
                call.reject("Speech session unavailable", "aborted")
                return
            }
            guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "ar-SA")),
                  recognizer.supportsOnDeviceRecognition else {
                call.reject("On-device Saudi Arabic is unavailable", "language-not-supported")
                return
            }
            guard recognizer.isAvailable else {
                call.reject("On-device speech recognizer is unavailable", "service-not-allowed")
                return
            }

            let session = Session(id: id, recognizer: recognizer)
            self.active = session
            call.resolve()
            SFSpeechRecognizer.requestAuthorization { [weak self, weak session] authorization in
                DispatchQueue.main.async {
                    guard let self, let session, self.active === session else { return }
                    guard authorization == .authorized else {
                        self.finish(session, type: "error", code: "not-allowed")
                        return
                    }
                    self.requestMicrophone(session)
                }
            }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            if let self, let session = self.active, session.id == call.getString("sessionId") {
                self.finish(session, type: "end")
            }
            call.resolve()
        }
    }

    // View and application lifecycle callbacks run on the main thread, as do all session transitions.
    func cancelActive() {
        if let session = active { finish(session, type: "end") }
    }

    private func requestMicrophone(_ session: Session) {
        let reply: (Bool) -> Void = { [weak self, weak session] granted in
            DispatchQueue.main.async {
                guard let self, let session, self.active === session else { return }
                guard granted else {
                    self.finish(session, type: "error", code: "not-allowed")
                    return
                }
                self.record(session)
            }
        }
        if #available(iOS 17.0, *) {
            AVAudioApplication.requestRecordPermission(completionHandler: reply)
        } else {
            AVAudioSession.sharedInstance().requestRecordPermission(reply)
        }
    }

    private func record(_ session: Session) {
        guard UIApplication.shared.applicationState == .active else {
            session.awaitingForeground = true
            schedule(session, delay: 2) { [weak self, weak session] in
                guard let self, let session else { return }
                self.finish(session, type: "end")
            }
            return
        }
        session.awaitingForeground = false
        guard session.recognizer.isAvailable, session.recognizer.supportsOnDeviceRecognition else {
            finish(session, type: "error", code: "service-not-allowed")
            return
        }

        let audio = AVAudioSession.sharedInstance()
        let engine = AVAudioEngine()
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = true
        request.taskHint = .confirmation
        do {
            session.previousAudio = (audio.category, audio.mode, audio.categoryOptions)
            try audio.setCategory(.record, mode: .measurement, options: [])
            try audio.setActive(true)
            session.audioActive = true
            let input = engine.inputNode
            let format = input.outputFormat(forBus: 0)
            guard audio.isInputAvailable, format.sampleRate > 0, format.channelCount > 0 else {
                finish(session, type: "error", code: "audio-capture")
                return
            }
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak request] buffer, _ in
                request?.append(buffer)
            }
            session.engine = engine
            session.request = request
            session.task = session.recognizer.recognitionTask(with: request) { [weak self, weak session] result, error in
                DispatchQueue.main.async {
                    guard let self, let session, self.active === session else { return }
                    if let result {
                        if result.isFinal {
                            let text = String(result.bestTranscription.formattedString.prefix(256))
                                .trimmingCharacters(in: .whitespacesAndNewlines)
                            if text.isEmpty { self.finish(session, type: "error", code: "no-speech") }
                            else { self.finish(session, type: "result", text: text) }
                            return
                        }
                        if !session.hadPartial, !result.bestTranscription.segments.isEmpty {
                            session.hadPartial = true
                            self.emit(session, type: "interim")
                        }
                    }
                    if error != nil {
                        self.finish(session, type: "error", code: "service-not-allowed")
                    }
                }
            }
            engine.prepare()
            try engine.start()
        } catch {
            finish(session, type: "error", code: "audio-capture")
            return
        }

        session.didStartRecording = true
        emit(session, type: "listening")
        schedule(session, delay: 8) { [weak self, weak session] in
            guard let self, let session, self.active === session else { return }
            self.stopRecording(session)
            self.emit(session, type: "processing")
            self.schedule(session, delay: 2) { [weak self, weak session] in
                guard let self, let session, self.active === session else { return }
                self.finish(session, type: "error", code: session.hadPartial ? "service-not-allowed" : "no-speech")
            }
        }
    }

    private func schedule(_ session: Session, delay: TimeInterval, work: @escaping () -> Void) {
        session.deadline?.cancel()
        let timer = DispatchWorkItem(block: work)
        session.deadline = timer
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: timer)
    }

    private func stopRecording(_ session: Session) {
        if let engine = session.engine {
            engine.stop()
            engine.inputNode.removeTap(onBus: 0)
            session.engine = nil
        }
        session.request?.endAudio()
        session.request = nil
        let audio = AVAudioSession.sharedInstance()
        if session.audioActive {
            try? audio.setActive(false, options: .notifyOthersOnDeactivation)
            session.audioActive = false
        }
        if let (category, mode, options) = session.previousAudio {
            try? audio.setCategory(category, mode: mode, options: options)
            session.previousAudio = nil
        }
    }

    private func finish(_ session: Session, type: String, text: String? = nil, code: String? = nil) {
        guard active === session else { return }
        active = nil
        session.deadline?.cancel()
        stopRecording(session)
        session.task?.cancel()
        session.task = nil
        emit(session, type: type, text: text, code: code)
    }

    private func emit(_ session: Session, type: String, text: String? = nil, code: String? = nil) {
        var data = ["sessionId": session.id, "type": type]
        if let text { data["text"] = text }
        if let code { data["code"] = code }
        notifyListeners("voiceRecognition", data: data)
    }
}
