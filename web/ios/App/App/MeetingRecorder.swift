import AVFoundation
import UIKit
import UniformTypeIdentifiers

/// Records a meeting and sends the sound to the server, without the web page: iOS stops the page a few seconds after the app leaves
/// the screen, but not an app that records. Does the same as web/src/recorder.ts does elsewhere: a piece every five seconds, and a
/// new part after eight to ten minutes, because models cannot listen to hours at once.
///
/// Everything happens on `work`.
final class MeetingRecorder: NSObject, AVAssetWriterDelegate {
    struct Meeting {
        let id: String
        let title: String
        /// Where the sound goes, and the token to get in.
        let address: URL
        let token: String
    }
    enum Note: String { case none = "", offline, silent }

    private final class Part {
        var number = 0
        var sound = Data()
        var sent = 0
        var closed = false
    }

    static let work = DispatchQueue(label: "app.aissistent.recording")
    private static let part = 8.0 * 60, longestPart = 10.0 * 60
    // Enough for speech, and small enough to send over a slow connection.
    private static let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true)!

    let meeting: Meeting
    /// Tells how loud it is and what is wrong, while the app is on the screen.
    var onState: ((_ level: Double, _ note: Note) -> Void)?
    /// The server refused the recording, for example because it was deleted. It is over then.
    var onRefused: ((String) -> Void)?

    private(set) var paused = false
    private(set) var saving = false
    private var over = false
    private var frames: Int64 = 0
    var seconds: Double { Double(frames) / Self.format.sampleRate }

    private var engine: AVAudioEngine?
    private var writer: AVAssetWriter?
    private var input: AVAssetWriterInput?
    private var partFrames: Int64 = 0
    /// The part that a writer makes. The last pieces of one come after the next has begun.
    private var making: [ObjectIdentifier: Part] = [:]
    private var parts: [Part] = []
    private var count = 0

    private var sum = 0.0, summed = 0
    private var loudness: [Double] = []
    private var silent = false, offline = false

    private var sending = false
    private var pause = 1.0
    private var whenSent: (() -> Void)?
    private var observers: [NSObjectProtocol] = []

    init(_ meeting: Meeting) {
        self.meeting = meeting
        super.init()
        let watch = { (name: Notification.Name, action: @escaping (MeetingRecorder, Notification) -> Void) in
            self.observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self] notification in
                Self.work.async { if let self, !self.over { action(self, notification) } }
            })
        }
        // A phone call takes the microphone for a while.
        watch(AVAudioSession.interruptionNotification) { me, notification in
            let kind = (notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt).flatMap(AVAudioSession.InterruptionType.init)
            if kind == .began { me.close(); me.tell(silent: true) } else { me.goOn() }
        }
        // Another microphone, such as a headset, or a restart of the sound system.
        watch(.AVAudioEngineConfigurationChange) { me, _ in me.close(); me.goOn() }
        watch(AVAudioSession.mediaServicesWereResetNotification) { me, _ in me.close(); me.goOn() }
        watch(UIApplication.didBecomeActiveNotification) { me, _ in me.goOn() }
    }

    // MARK: What the page asks

    func start() throws {
        try open()
    }

    func hold() {
        paused = true
        close()
        // Gives what is there already to the server, because a pause can last.
        endPart()
    }

    func resume() throws {
        paused = false
        try open()
    }

    /// Calls back when the server has everything.
    func finish(_ done: @escaping () -> Void) {
        saving = true
        close()
        endPart()
        quiet()
        whenSent = done
        upload()
    }

    /// Nothing more is recorded or sent.
    func stop() {
        guard !over else { return }
        over = true
        close()
        quiet()
        writer?.cancelWriting()
        writer = nil
        making = [:]
        parts = []
        observers.forEach(NotificationCenter.default.removeObserver)
    }

    // MARK: The microphone

    private func goOn() {
        guard !paused, !saving, engine == nil else { return }
        // When another app still has the microphone, coming back to this app tries again.
        do { try open(); tell(silent: false) } catch { tell(silent: true) }
    }

    private func open() throws {
        guard engine == nil else { return }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker])
        try session.setActive(true)
        let engine = AVAudioEngine()
        let from = engine.inputNode.outputFormat(forBus: 0)
        guard from.sampleRate > 0, from.channelCount > 0, let converter = AVAudioConverter(from: from, to: Self.format) else {
            throw NSError(domain: "Recording", code: 1, userInfo: [NSLocalizedDescriptionKey: "There is no microphone."])
        }
        engine.inputNode.installTap(onBus: 0, bufferSize: 4096, format: from) { [weak self] buffer, _ in
            Self.work.async { self?.take(buffer, converter) }
        }
        engine.prepare()
        do { try engine.start() } catch { engine.inputNode.removeTap(onBus: 0); throw error }
        self.engine = engine
    }

    private func close() {
        guard let engine else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        self.engine = nil
    }

    /// Gives the sound of the phone back to other apps.
    private func quiet() {
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func take(_ buffer: AVAudioPCMBuffer, _ converter: AVAudioConverter) {
        guard !over, !paused, !saving else { return }
        let room = AVAudioFrameCount(Double(buffer.frameLength) * Self.format.sampleRate / buffer.format.sampleRate) + 64
        guard let sound = AVAudioPCMBuffer(pcmFormat: Self.format, frameCapacity: room) else { return }
        var given = false
        converter.convert(to: sound, error: nil) { _, status in
            status.pointee = given ? .noDataNow : .haveData
            defer { given = true }
            return given ? nil : buffer
        }
        guard sound.frameLength > 0, let samples = sound.int16ChannelData?[0] else { return }
        measure(samples, Int(sound.frameLength))
        if writer == nil { beginPart() }
        guard let input, input.isReadyForMoreMediaData, let ready = sample(sound, at: partFrames), input.append(ready) else {
            // A writer that failed is replaced, and what it made so far is kept.
            if writer?.status == .failed { endPart() }
            return
        }
        partFrames += Int64(sound.frameLength)
        frames += Int64(sound.frameLength)
    }

    /// Four times a second.
    private func measure(_ samples: UnsafePointer<Int16>, _ length: Int) {
        for i in 0..<length { let x = Double(samples[i]) / 32768; sum += x * x }
        summed += length
        guard summed >= Int(Self.format.sampleRate / 4) else { return }
        let now = (sum / Double(summed)).squareRoot()
        sum = 0
        summed = 0
        loudness = loudness.suffix(120) + [now]
        onState?(min(1, now * 8), note)
        cut()
    }

    // MARK: Parts

    private func beginPart() {
        let writer = AVAssetWriter(contentType: .mpeg4Movie)
        writer.outputFileTypeProfile = .mpeg4AppleHLS
        writer.preferredOutputSegmentInterval = CMTime(seconds: 5, preferredTimescale: 1)
        writer.initialSegmentStartTime = .zero
        writer.delegate = self
        let input = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: Self.format.sampleRate, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 48_000,
        ])
        input.expectsMediaDataInRealTime = true
        writer.add(input)
        guard writer.startWriting() else { return }
        writer.startSession(atSourceTime: .zero)
        making[ObjectIdentifier(writer)] = Part()
        self.writer = writer
        self.input = input
        partFrames = 0
    }

    private func endPart() {
        guard let writer else { return }
        let part = making[ObjectIdentifier(writer)]
        let closed = {
            Self.work.async {
                part?.closed = true
                self.making[ObjectIdentifier(writer)] = nil
                self.upload()
            }
        }
        self.writer = nil
        guard writer.status == .writing else { return closed() }
        input?.markAsFinished()
        writer.finishWriting(completionHandler: closed)
        input = nil
    }

    /// Goes on in a new part when this one is long enough, if possible while nobody talks.
    private func cut() {
        let age = Double(partFrames) / Self.format.sampleRate
        guard age >= Self.part else { return }
        let usual = loudness.sorted()[loudness.count / 5] * 1.5
        let isQuiet = loudness.count > 8 && loudness.suffix(3).max()! < max(0.01, usual)
        if isQuiet || age >= Self.longestPart { endPart() }
    }

    func assetWriter(_ writer: AVAssetWriter, didOutputSegmentData data: Data, segmentType: AVAssetSegmentType, segmentReport: AVAssetSegmentReport?) {
        let id = ObjectIdentifier(writer)
        Self.work.async {
            guard !self.over, let part = self.making[id] else { return }
            if part.number == 0 {
                self.count += 1
                part.number = self.count
                self.parts.append(part)
            }
            part.sound.append(data)
            self.upload()
        }
    }

    private func sample(_ sound: AVAudioPCMBuffer, at frame: Int64) -> CMSampleBuffer? {
        let scale = CMTimeScale(sound.format.sampleRate)
        var timing = CMSampleTimingInfo(
            duration: CMTime(value: 1, timescale: scale), presentationTimeStamp: CMTime(value: frame, timescale: scale), decodeTimeStamp: .invalid
        )
        var made: CMSampleBuffer?
        guard CMSampleBufferCreate(
            allocator: nil, dataBuffer: nil, dataReady: false, makeDataReadyCallback: nil, refcon: nil,
            formatDescription: sound.format.formatDescription, sampleCount: CMItemCount(sound.frameLength),
            sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &made
        ) == noErr, let made, CMSampleBufferSetDataBufferFromAudioBufferList(
            made, blockBufferAllocator: nil, blockBufferMemoryAllocator: nil, flags: 0, bufferList: sound.audioBufferList
        ) == noErr else { return nil }
        return made
    }

    // MARK: Sending

    private var note: Note { silent ? .silent : offline ? .offline : .none }
    private func tell(silent: Bool? = nil, offline: Bool? = nil) {
        self.silent = silent ?? self.silent
        self.offline = offline ?? self.offline
        onState?(0, note)
    }

    /// Sends what is new, in order. The server says how much it has, so nothing is there twice and nothing is left out.
    private func upload() {
        guard !over, !sending else { return }
        parts.removeAll { $0.closed && $0.sent >= $0.sound.count }
        guard let part = parts.first(where: { $0.sent < $0.sound.count }) else {
            if saving, parts.isEmpty, making.isEmpty { whenSent?(); whenSent = nil }
            return
        }
        sending = true
        let from = part.sent, line = "sound-\(UUID().uuidString)"
        var url = URLComponents(url: meeting.address, resolvingAgainstBaseURL: false)!
        url.queryItems = [.init(name: "part", value: "\(part.number)"), .init(name: "from", value: "\(from)"), .init(name: "type", value: "mp4")]
        var request = URLRequest(url: url.url!, timeoutInterval: 60)
        request.httpMethod = "POST"
        request.setValue("Bearer \(meeting.token)", forHTTPHeaderField: "Authorization")
        request.setValue("multipart/form-data; boundary=\(line)", forHTTPHeaderField: "Content-Type")
        var body = Data("--\(line)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"sound\"\r\nContent-Type: application/octet-stream\r\n\r\n".utf8)
        body.append(part.sound.subdata(in: from..<min(from + 4_000_000, part.sound.count)))
        body.append(Data("\r\n--\(line)--\r\n".utf8))
        request.httpBody = body
        URLSession.shared.dataTask(with: request) { data, response, _ in
            Self.work.async { self.sent(part, data, (response as? HTTPURLResponse)?.statusCode ?? 0) }
        }.resume()
    }

    private func sent(_ part: Part, _ data: Data?, _ status: Int) {
        sending = false
        guard !over else { return }
        let answer = data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        if status == 200, let size = answer?["size"] as? Int {
            part.sent = min(size, part.sound.count)
            pause = 1
            if offline { tell(offline: false) }
            return upload()
        }
        if (400..<500).contains(status), status != 429 {
            let refused = onRefused
            stop()
            refused?(answer?["error"] as? String ?? "Error \(status)")
            return
        }
        tell(offline: true)
        sending = true
        Self.work.asyncAfter(deadline: .now() + pause) { self.sending = false; self.upload() }
        pause = min(pause * 2, 15)
    }
}
