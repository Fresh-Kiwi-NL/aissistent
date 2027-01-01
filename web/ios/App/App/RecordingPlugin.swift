import AVFoundation
import Capacitor
import UIKit

/// Lets the page (web/src/recorder.ts) use the recorder of the app.
@objc(RecordingPlugin)
class RecordingPlugin: CAPInstancePlugin, CAPBridgedPlugin {
    let identifier = "RecordingPlugin"
    let jsName = "Recording"
    let pluginMethods: [CAPPluginMethod] = ["allow", "start", "pause", "resume", "finish", "stop", "current"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private var recorder: MeetingRecorder?
    /// The page does not run while the app is not on the screen, and would get everything at once when it comes back.
    private var onScreen = true

    override func load() {
        let center = NotificationCenter.default
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in MeetingRecorder.work.async { self?.onScreen = false } }
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { [weak self] _ in MeetingRecorder.work.async { self?.onScreen = true } }
    }

    private func attempt(_ call: CAPPluginCall, _ action: @escaping () throws -> Void) {
        MeetingRecorder.work.async {
            do { try action(); call.resolve() } catch { call.reject(error.localizedDescription) }
        }
    }

    @objc func allow(_ call: CAPPluginCall) {
        AVAudioSession.sharedInstance().requestRecordPermission { $0 ? call.resolve() : call.reject("The microphone is not allowed.") }
    }

    @objc func start(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let address = call.getString("address").flatMap(URL.init), let token = call.getString("token") else {
            return call.reject("Something is missing.")
        }
        let meeting = MeetingRecorder.Meeting(id: id, title: call.getString("title") ?? "", address: address, token: token)
        attempt(call) {
            self.recorder?.stop()
            self.recorder = nil
            let recorder = MeetingRecorder(meeting)
            recorder.onState = { [weak self] level, note in
                if self?.onScreen == true { self?.notifyListeners("state", data: ["level": level, "note": note.rawValue]) }
            }
            recorder.onRefused = { [weak self] reason in
                self?.recorder = nil
                self?.notifyListeners("refused", data: ["reason": reason], retainUntilConsumed: true)
            }
            do { try recorder.start() } catch { recorder.stop(); throw error }
            self.recorder = recorder
        }
    }

    @objc func pause(_ call: CAPPluginCall) { attempt(call) { self.recorder?.hold() } }
    @objc func resume(_ call: CAPPluginCall) { attempt(call) { try self.recorder?.resume() } }
    @objc func stop(_ call: CAPPluginCall) { attempt(call) { self.recorder?.stop(); self.recorder = nil } }

    /// Answers when the server has everything. Someone may leave the app right after this, so iOS is asked for a little more time.
    @objc func finish(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            var task = UIBackgroundTaskIdentifier.invalid
            let end = { DispatchQueue.main.async { UIApplication.shared.endBackgroundTask(task); task = .invalid } }
            task = UIApplication.shared.beginBackgroundTask(withName: "recording", expirationHandler: end)
            MeetingRecorder.work.async {
                guard let recorder = self.recorder else { end(); return call.resolve() }
                recorder.finish { call.resolve(["seconds": recorder.seconds]); end() }
            }
        }
    }

    /// iOS can stop the page while the app records. A page that starts again picks up from here.
    @objc func current(_ call: CAPPluginCall) {
        MeetingRecorder.work.async {
            guard let recorder = self.recorder else { return call.resolve([:]) }
            call.resolve(["id": recorder.meeting.id, "title": recorder.meeting.title, "seconds": recorder.seconds, "paused": recorder.paused, "saving": recorder.saving])
        }
    }
}
