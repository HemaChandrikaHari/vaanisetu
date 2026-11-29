package com.vaanisetu.app;

import androidx.activity.result.ActivityResult;
import android.Manifest;
import android.app.role.RoleManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

@CapacitorPlugin(
    name = "CallRedirection",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO })
    }
)
public class CallRedirectionPlugin extends Plugin {
    private static final String PREFS = "vaanisetu_call_prefs";
    private static final String KEY_ROUTING_ENABLED = "routing_enabled";
    private static final String KEY_GATEWAY_READY = "gateway_ready";
    private static final String KEY_SOURCE_LANGUAGE = "source_language";
    private static final String KEY_TARGET_LANGUAGE = "target_language";
    private static final String KEY_LAST_INVOCATION = "last_redirection_invocation";
    private static final String KEY_LAST_DECISION = "last_redirection_decision";
    private static final String PROBE_PREFS = "vaanisetu_audio_probe";

    @PluginMethod
    public void getStatus(PluginCall call) {
        JSObject result = new JSObject();
        boolean supported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q;
        boolean roleAvailable = false;
        boolean roleHeld = false;
        if (supported) {
            RoleManager roleManager = (RoleManager) getContext().getSystemService(Context.ROLE_SERVICE);
            roleAvailable = roleManager != null && roleManager.isRoleAvailable(RoleManager.ROLE_CALL_REDIRECTION);
            roleHeld = roleAvailable && roleManager.isRoleHeld(RoleManager.ROLE_CALL_REDIRECTION);
        }
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        result.put("supported", supported);
        result.put("roleAvailable", roleAvailable);
        result.put("roleHeld", roleHeld);
        result.put("routingEnabled", prefs.getBoolean(KEY_ROUTING_ENABLED, false));
        result.put("gatewayReady", prefs.getBoolean(KEY_GATEWAY_READY, false));
        result.put("sourceLanguage", prefs.getString(KEY_SOURCE_LANGUAGE, "te-IN"));
        result.put("targetLanguage", prefs.getString(KEY_TARGET_LANGUAGE, "hi-IN"));
        result.put("lastInvocationAt", prefs.getLong(KEY_LAST_INVOCATION, 0L));
        result.put("lastDecision", prefs.getString(KEY_LAST_DECISION, "not_observed"));
        result.put("note", "Call redirection only observes outgoing calls. It does not provide cellular call audio.");
        call.resolve(result);
    }

    @PluginMethod
    public void requestRole(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("Call redirection requires Android 10 or newer.");
            return;
        }
        RoleManager roleManager = (RoleManager) getContext().getSystemService(Context.ROLE_SERVICE);
        if (roleManager == null || !roleManager.isRoleAvailable(RoleManager.ROLE_CALL_REDIRECTION)) {
            call.reject("This Android device does not offer the call-redirection role.");
            return;
        }
        if (roleManager.isRoleHeld(RoleManager.ROLE_CALL_REDIRECTION)) {
            JSObject result = new JSObject();
            result.put("roleHeld", true);
            call.resolve(result);
            return;
        }
        Intent intent = roleManager.createRequestRoleIntent(RoleManager.ROLE_CALL_REDIRECTION);
        startActivityForResult(call, intent, "onRoleRequestResult");
    }

    @ActivityCallback
    private void onRoleRequestResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        boolean granted = false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            RoleManager roleManager = (RoleManager) getContext().getSystemService(Context.ROLE_SERVICE);
            granted = roleManager != null && roleManager.isRoleHeld(RoleManager.ROLE_CALL_REDIRECTION);
        }
        JSObject response = new JSObject();
        response.put("roleHeld", granted);
        call.resolve(response);
    }

    @PluginMethod
    public void saveLanguageDirection(PluginCall call) {
        String source = call.getString("sourceLanguage", "te-IN");
        String target = call.getString("targetLanguage", "hi-IN");
        if (source == null || target == null || source.equals(target)) {
            call.reject("Choose two different languages.");
            return;
        }
        getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(KEY_SOURCE_LANGUAGE, source).putString(KEY_TARGET_LANGUAGE, target).apply();
        JSObject result = new JSObject();
        result.put("saved", true);
        result.put("sourceLanguage", source);
        result.put("targetLanguage", target);
        call.resolve(result);
    }

    @PluginMethod
    public void setRoutingEnabled(PluginCall call) {
        boolean enabled = call.getBoolean("enabled", false);
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (enabled && !prefs.getBoolean(KEY_GATEWAY_READY, false)) {
            call.reject("VaaniSetu calling is not activated. Your normal calls remain unchanged.");
            return;
        }
        prefs.edit().putBoolean(KEY_ROUTING_ENABLED, enabled).apply();
        JSObject result = new JSObject();
        result.put("routingEnabled", enabled);
        call.resolve(result);
    }

    @PluginMethod
    public void requestMicrophonePermission(PluginCall call) {
        if (getPermissionState("microphone") == com.getcapacitor.PermissionState.GRANTED) {
            JSObject result = new JSObject();
            result.put("granted", true);
            call.resolve(result);
            return;
        }
        requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        if (call == null) return;
        JSObject result = new JSObject();
        boolean granted = getPermissionState("microphone") == com.getcapacitor.PermissionState.GRANTED;
        result.put("granted", granted);
        call.resolve(result);
    }

    @PluginMethod
    public void startAudioProbe(PluginCall call) {
        if (getPermissionState("microphone") != com.getcapacitor.PermissionState.GRANTED) {
            call.reject("Grant microphone permission before starting the local audio test.");
            return;
        }
        try {
            Intent intent = new Intent(getContext(), AudioProbeService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                getContext().startForegroundService(intent);
            } else {
                getContext().startService(intent);
            }
            JSObject result = new JSObject();
            result.put("started", true);
            result.put("localOnly", true);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not start the microphone test: " + error.getMessage());
        }
    }

    @PluginMethod
    public void stopAudioProbe(PluginCall call) {
        getContext().stopService(new Intent(getContext(), AudioProbeService.class));
        JSObject result = new JSObject();
        result.put("stopped", true);
        call.resolve(result);
    }

    @PluginMethod
    public void getAudioProbeStatus(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PROBE_PREFS, Context.MODE_PRIVATE);
        JSObject result = new JSObject();
        result.put("state", prefs.getString("state", "not_started"));
        result.put("rms", prefs.getFloat("rms", 0f));
        result.put("peak", prefs.getFloat("peak", 0f));
        result.put("error", prefs.getString("error", ""));
        result.put("audioMode", prefs.getInt("audioMode", -1));
        result.put("speakerphoneOn", prefs.getBoolean("speakerphoneOn", false));
        result.put("activeRecordingCount", prefs.getInt("activeRecordingCount", 0));
        result.put("clientSilenced", prefs.getBoolean("clientSilenced", false));
        result.put("communicationDevice", prefs.getString("communicationDevice", "unknown"));
        result.put("updatedAt", prefs.getLong("updatedAt", 0L));
        result.put("localOnly", true);
        call.resolve(result);
    }

    @PluginMethod
    public void openPhoneDialer(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_DIAL);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not open the phone dialler: " + error.getMessage());
        }
    }
}
