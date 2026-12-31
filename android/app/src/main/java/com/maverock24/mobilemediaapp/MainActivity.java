package com.maverock24.mobilemediaapp;

import android.media.AudioManager;
import android.os.Bundle;

import androidx.core.splashscreen.SplashScreen;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
	@Override
	public void onCreate(Bundle savedInstanceState) {
		// Must run before super.onCreate(): the splash theme hands the window to
		// `postSplashScreenTheme` here, and Capacitor's bridge creates the WebView in
		// super.onCreate(). Without this the launch theme (and its splash background)
		// stayed on the window for the whole session.
		SplashScreen.installSplashScreen(this);
		registerPlugin(DirectoryReaderPlugin.class);
		registerPlugin(GoogleDriveNativePlugin.class);
		registerPlugin(MediaControlsPlugin.class);
		registerPlugin(ScreenDimPlugin.class);
		registerPlugin(YoutubeAudioPlugin.class);
		registerPlugin(GoogleDriveBrowserAuthPlugin.class);
		super.onCreate(savedInstanceState);
		setVolumeControlStream(AudioManager.STREAM_MUSIC);
	}
}
