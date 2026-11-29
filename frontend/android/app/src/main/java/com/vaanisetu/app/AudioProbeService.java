package com.vaanisetu.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioRecordingConfiguration;
import android.media.MediaRecorder;
import android.media.AudioFormat;
import android.os.Build;
import android.os.IBinder;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

public final class AudioProbeService extends Service {
    private static final String CHANNEL_ID = "vaanisetu_audio_probe";
    private static final int NOTIFICATION_ID = 7401;
    private static final String PREFS = "vaanisetu_audio_probe";
    private final AtomicBoolean running = new AtomicBoolean(false);
    private AudioRecord recorder;
    private Thread worker;

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_btn_speak_now)
                .setContentTitle("VaaniSetu microphone test")
                .setContentText("Local audio diagnostics are active. No audio is uploaded or saved.")
                .setOngoing(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .build();
        startForeground(NOTIFICATION_ID, notification);
        startCapture();
    }

    private void startCapture() {
        if (running.get()) return;
        int sampleRate = 16000;
        int minBuffer = AudioRecord.getMinBufferSize(
                sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (minBuffer <= 0) {
            saveError("AudioRecord buffer unavailable: " + minBuffer);
            stopSelf();
            return;
        }
        try {
            recorder = new AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    Math.max(minBuffer, sampleRate));
            if (recorder.getState() != AudioRecord.STATE_INITIALIZED) {
                saveError("Android could not initialise microphone capture.");
                stopSelf();
                return;
            }
            recorder.startRecording();
            if (recorder.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                saveError("Android did not start microphone capture.");
                stopSelf();
                return;
            }
            running.set(true);
            saveStatus(0, 0, "recording", null);
            worker = new Thread(this::captureLoop, "VaaniSetuAudioProbe");
            worker.start();
        } catch (SecurityException error) {
            saveError("Microphone permission is missing: " + error.getMessage());
            stopSelf();
        } catch (Exception error) {
            saveError("Microphone start failed: " + error.getClass().getSimpleName() + ": " + error.getMessage());
            stopSelf();
        }
    }

    private void captureLoop() {
        short[] samples = new short[3200];
        long lastSave = 0;
        while (running.get() && recorder != null) {
            int count;
            try {
                count = recorder.read(samples, 0, samples.length);
            } catch (Exception error) {
                saveError("Microphone read failed: " + error.getClass().getSimpleName());
                break;
            }
            if (count > 0) {
                double sum = 0;
                int peak = 0;
                for (int i = 0; i < count; i++) {
                    int value = samples[i];
                    sum += (double) value * value;
                    peak = Math.max(peak, Math.abs(value));
                }
                double rms = Math.sqrt(sum / count) / 32768.0;
                long now = System.currentTimeMillis();
                if (now - lastSave >= 500) {
                    saveStatus(rms, peak / 32768.0, "recording", null);
                    lastSave = now;
                }
            } else if (count < 0) {
                saveError("Android AudioRecord read error: " + count);
                break;
            }
            updateRoutingStatus();
        }
        running.set(false);
    }

    private void updateRoutingStatus() {
        AudioManager audio = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (audio == null) return;
        android.content.SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        android.content.SharedPreferences.Editor edit = prefs.edit()
                .putInt("audioMode", audio.getMode())
                .putBoolean("speakerphoneOn", audio.isSpeakerphoneOn())
                .putLong("updatedAt", System.currentTimeMillis());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            List<AudioRecordingConfiguration> configs = audio.getActiveRecordingConfigurations();
            edit.putInt("activeRecordingCount", configs.size());
            boolean silenced = false;
            for (AudioRecordingConfiguration config : configs) {
                silenced = silenced || config.isClientSilenced();
            }
            edit.putBoolean("clientSilenced", silenced);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            android.media.AudioDeviceInfo device = audio.getCommunicationDevice();
            edit.putString("communicationDevice",
                    device == null ? "none" : device.getProductName().toString());
        }
        edit.apply();
    }

    private void saveStatus(double rms, double peak, String state, String error) {
        android.content.SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        prefs.edit()
                .putFloat("rms", (float) rms)
                .putFloat("peak", (float) peak)
                .putString("state", state)
                .putString("error", error == null ? "" : error)
                .putLong("updatedAt", System.currentTimeMillis())
                .apply();
        updateRoutingStatus();
    }

    private void saveError(String message) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                .putString("state", "error")
                .putString("error", message)
                .putLong("updatedAt", System.currentTimeMillis())
                .apply();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "VaaniSetu microphone test", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Shows when local call-audio diagnostics are running.");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.createNotificationChannel(channel);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        running.set(false);
        if (recorder != null) {
            try { recorder.stop(); } catch (Exception ignored) {}
            recorder.release();
            recorder = null;
        }
        if (worker != null) {
            worker.interrupt();
            worker = null;
        }
        android.content.SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        if (!"error".equals(prefs.getString("state", ""))) {
            prefs.edit().putString("state", "stopped")
                    .putLong("updatedAt", System.currentTimeMillis()).apply();
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) { return null; }
}
