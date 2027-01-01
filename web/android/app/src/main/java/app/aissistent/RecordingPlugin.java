package app.aissistent;

import android.Manifest;
import android.os.Build;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** Lets the page keep recording while the app is not on the screen. */
@CapacitorPlugin(name = "Recording", permissions = @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }))
public class RecordingPlugin extends Plugin {

    @PluginMethod
    public void show(PluginCall call) {
        boolean asks = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU;
        PermissionState now = asks ? getPermissionState("notifications") : PermissionState.GRANTED;
        if (now == PermissionState.PROMPT) requestPermissionForAlias("notifications", call, "asked");
        else begin(call);
    }

    /** After a refusal the recording goes on just the same, only without the notification. */
    @PermissionCallback
    private void asked(PluginCall call) {
        begin(call);
    }

    private void begin(PluginCall call) {
        try {
            RecordingService.show(getContext(), call.getString("channel", ""), call.getString("title", ""), call.getString("text", ""));
            call.resolve();
        } catch (RuntimeException e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void hide(PluginCall call) {
        RecordingService.hide(getContext());
        call.resolve();
    }

    /** Without the page nothing records any more. */
    @Override
    protected void handleOnDestroy() {
        RecordingService.hide(getContext());
    }
}
