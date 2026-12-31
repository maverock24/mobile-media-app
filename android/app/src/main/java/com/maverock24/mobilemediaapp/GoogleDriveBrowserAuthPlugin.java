package com.maverock24.mobilemediaapp;

import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * OAuth 2.0 Authorization Code + PKCE loopback sign-in for Android devices
 * without Google Play services.
 *
 * The system browser is the only surface allowed for Google sign-in; this
 * plugin binds a single-use listener on 127.0.0.1, opens the Accounts consent
 * URL with ACTION_VIEW and hands the returned authorization code back to JS.
 * The PKCE verifier never reaches Java: JS sends only the challenge and state.
 */
@CapacitorPlugin(name = "GoogleDriveBrowserAuth")
public class GoogleDriveBrowserAuthPlugin extends Plugin {
	private static final String AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
	private static final String LOOPBACK_HOST = "127.0.0.1";
	private static final long CALLBACK_TIMEOUT_MILLIS = 300_000L;
	private static final int SOCKET_READ_TIMEOUT_MILLIS = 10_000;
	private static final String COMPLETION_PAGE = "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Media Hub</title></head><body><p>You can return to Media Hub.</p></body></html>";
	private static final String ERROR_PAGE = "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>Media Hub</title></head><body><p>Google Drive sign-in did not complete. You can return to Media Hub.</p></body></html>";

	private final AtomicBoolean authorizationInFlight = new AtomicBoolean(false);
	private volatile ServerSocket callbackSocket;
	private volatile PluginCall pendingCall;

	@PluginMethod
	public void authorize(PluginCall call) {
		if (!authorizationInFlight.compareAndSet(false, true)) {
			call.reject("Google Drive browser authorization is already in progress.");
			return;
		}

		String clientId = call.getString("clientId", "").trim();
		String codeChallenge = call.getString("codeChallenge", "").trim();
		String state = call.getString("state", "").trim();
		String scope = joinScopes(call.getArray("scopes"));
		if (clientId.isEmpty() || scope.isEmpty() || codeChallenge.isEmpty() || state.isEmpty()) {
			authorizationInFlight.set(false);
			call.reject("Google Drive browser authorization requires clientId, scopes, codeChallenge and state.");
			return;
		}

		ServerSocket serverSocket;
		try {
			serverSocket = new ServerSocket(0, 1, InetAddress.getByName(LOOPBACK_HOST));
		} catch (IOException exception) {
			authorizationInFlight.set(false);
			call.reject("Unable to start the Google Drive browser sign-in listener.", exception);
			return;
		}

		String redirectUri = "http://" + LOOPBACK_HOST + ":" + serverSocket.getLocalPort();
		callbackSocket = serverSocket;
		pendingCall = call;

		Uri authorizationUri = Uri.parse(AUTHORIZATION_ENDPOINT).buildUpon()
			.appendQueryParameter("client_id", clientId)
			.appendQueryParameter("redirect_uri", redirectUri)
			.appendQueryParameter("response_type", "code")
			.appendQueryParameter("scope", scope)
			.appendQueryParameter("code_challenge", codeChallenge)
			.appendQueryParameter("code_challenge_method", "S256")
			.appendQueryParameter("state", state)
			.appendQueryParameter("access_type", "offline")
			.appendQueryParameter("prompt", "consent")
			.build();

		Intent intent = new Intent(Intent.ACTION_VIEW, authorizationUri);
		intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
		try {
			getContext().startActivity(intent);
		} catch (RuntimeException exception) {
			closeCallbackSocket(serverSocket);
			releaseState(serverSocket, call);
			call.reject("Unable to open the system browser for Google Drive sign-in.", exception);
			return;
		}

		Thread listener = new Thread(
			() -> waitForCallback(serverSocket, redirectUri, state, call),
			"GoogleDriveBrowserAuth"
		);
		listener.setDaemon(true);
		listener.start();
	}

	@Override
	protected void handleOnDestroy() {
		ServerSocket serverSocket = callbackSocket;
		callbackSocket = null;
		PluginCall call = pendingCall;
		pendingCall = null;
		if (call != null) {
			reject(call, "Google Drive browser sign-in was cancelled because the bridge was destroyed.");
		}
		if (serverSocket != null) {
			try {
				serverSocket.close();
			} catch (IOException ignored) {}
		}
		super.handleOnDestroy();
	}

	private void waitForCallback(
		ServerSocket serverSocket,
		String redirectUri,
		String expectedState,
		PluginCall call
	) {
		try {
			serverSocket.setSoTimeout((int) CALLBACK_TIMEOUT_MILLIS);
			try (Socket socket = serverSocket.accept()) {
				socket.setSoTimeout(SOCKET_READ_TIMEOUT_MILLIS);
				Uri requestUri = Uri.parse(extractRequestTarget(readRequestLine(socket)));
				String returnedState = requestUri.getQueryParameter("state");
				String returnedCode = requestUri.getQueryParameter("code");
				String returnedError = requestUri.getQueryParameter("error");

				if (returnedState == null || !expectedState.equals(returnedState)) {
					writeCompletionPage(socket, "400 Bad Request", ERROR_PAGE);
					reject(call, "Google Drive authorization returned an unexpected state.");
					return;
				}

				if (returnedError != null && !returnedError.isEmpty()) {
					writeCompletionPage(socket, "200 OK", ERROR_PAGE);
					String description = requestUri.getQueryParameter("error_description");
					String message = description != null && !description.isEmpty()
						? "Google Drive authorization failed: " + returnedError + " (" + description + ")"
						: "Google Drive authorization failed: " + returnedError;
					reject(call, message);
					return;
				}

				if (returnedCode == null || returnedCode.isEmpty()) {
					writeCompletionPage(socket, "400 Bad Request", ERROR_PAGE);
					reject(call, "Google Drive authorization did not return an authorization code.");
					return;
				}

				writeCompletionPage(socket, "200 OK", COMPLETION_PAGE);
				JSObject response = new JSObject();
				response.put("code", returnedCode);
				response.put("redirectUri", redirectUri);
				resolve(call, response);
			}
		} catch (SocketTimeoutException exception) {
			reject(call, "Google Drive browser sign-in timed out.");
		} catch (IOException exception) {
			if (callbackSocket != null) {
				reject(call, "Google Drive browser sign-in listener failed.", exception);
			}
		} finally {
			closeCallbackSocket(serverSocket);
			releaseState(serverSocket, call);
		}
	}

	private String readRequestLine(Socket socket) throws IOException {
		BufferedReader reader = new BufferedReader(
			new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8)
		);
		String requestLine = reader.readLine();
		return requestLine == null ? "" : requestLine;
	}

	private String extractRequestTarget(String requestLine) {
		String[] parts = requestLine.split(" ");
		if (parts.length < 2) {
			return requestLine;
		}
		return parts[1];
	}

	private void writeCompletionPage(Socket socket, String status, String body) throws IOException {
		byte[] bodyBytes = body.getBytes(StandardCharsets.UTF_8);
		String headers = "HTTP/1.1 " + status + "\r\n"
			+ "Content-Type: text/html; charset=utf-8\r\n"
			+ "Content-Length: " + bodyBytes.length + "\r\n"
			+ "Cache-Control: no-store\r\n"
			+ "Connection: close\r\n\r\n";
		OutputStream output = socket.getOutputStream();
		output.write(headers.getBytes(StandardCharsets.US_ASCII));
		output.write(bodyBytes);
		output.flush();
	}

	private String joinScopes(JSONArray rawScopes) {
		if (rawScopes == null) {
			return "";
		}

		StringBuilder builder = new StringBuilder();
		for (int index = 0; index < rawScopes.length(); index += 1) {
			String value = rawScopes.optString(index, "").trim();
			if (value.isEmpty()) {
				continue;
			}
			if (builder.length() > 0) {
				builder.append(' ');
			}
			builder.append(value);
		}
		return builder.toString();
	}

	private void closeCallbackSocket(ServerSocket serverSocket) {
		if (callbackSocket == serverSocket) {
			callbackSocket = null;
		}
		if (serverSocket != null) {
			try {
				serverSocket.close();
			} catch (IOException ignored) {}
		}
	}

	private void releaseState(ServerSocket serverSocket, PluginCall call) {
		if (callbackSocket == serverSocket) {
			callbackSocket = null;
		}
		if (pendingCall == call) {
			pendingCall = null;
		}
		authorizationInFlight.set(false);
	}

	private void resolve(PluginCall call, JSObject response) {
		if (!call.isReleased()) {
			call.resolve(response);
		}
	}

	private void reject(PluginCall call, String message) {
		if (!call.isReleased()) {
			call.reject(message);
		}
	}

	private void reject(PluginCall call, String message, Exception exception) {
		if (!call.isReleased()) {
			call.reject(message, exception);
		}
	}
}
