# Forge Mobile Testing Guide

End-to-end manual test runbook for the mobile app on Android emulators (Linux), then physical devices. Pairs with [`../manual_testing.md`](../manual_testing.md) (server REST + WS) — that doc seeds the database and exercises every backend endpoint via `curl`. This doc picks up where that one ends and walks every mobile feature you can validate with a virtual device, then again on real hardware.

> **Goal:** every checkbox in Phase 14–18 of the implementation plan can be ticked from a Linux box with no phone attached. The phone re-run in Phase 11 is then a confirmation pass, not a discovery pass.

---

## Test matrix

| Feature                      | Single emulator | Two emulators | Physical phone | EAS preview APK |
|------------------------------|:---:|:---:|:---:|:---:|
| Onboarding (manual URL)      | ✅ | ✅ | ✅ | ✅ |
| Onboarding (QR scan)         | ⚠️ webcam-only | ⚠️ | ✅ | ✅ |
| Auth (signup/login/refresh)  | ✅ | ✅ | ✅ | ✅ |
| Chat send/edit/delete        | ✅ | ✅ | ✅ | ✅ |
| Live message sync            | — | ✅ | ✅ (with 2nd device) | ✅ |
| Typing indicators            | — | ✅ | ✅ | ✅ |
| Presence (online dots)       | — | ✅ | ✅ | ✅ |
| Files browse + download      | ✅ | ✅ | ✅ | ✅ |
| Files upload (multipart)     | ✅ | ✅ | ✅ | ✅ |
| Files upload (chunked)       | ✅ | ✅ | ✅ | ✅ |
| In-app notifications (WS)    | ✅ | ✅ | ✅ | ✅ |
| Push notifications (Expo)    | ❌ needs EAS build | ❌ | ❌ dev | ✅ |
| Music streaming              | ✅ | — | ✅ | ✅ |
| Lock-screen media controls   | ✅ | — | ✅ | ✅ |
| Background playback          | ✅ | — | ✅ | ✅ |
| Camera (QR scan)             | ⚠️ host webcam | ⚠️ | ✅ | ✅ |
| Haptics                      | ❌ no vibrator | ❌ | ✅ | ✅ |
| Splash + adaptive icon       | ✅ | ✅ | ✅ | ✅ |

Legend: ✅ works · ⚠️ partial · ❌ does not exercise the path · — N/A

---

## Phase 0 — Server + frontend baseline

Before touching the emulator, make sure the backend is healthy. Detailed flows live in `../manual_testing.md`; this is the smoke-test:

```bash
# From repo root
./scripts/setup.sh                   # one-time
./scripts/dev.sh                     # starts forge-server :8080 + Vite :3000
curl -s http://localhost:8080/api/health
# {"status":"ok",...}
```

**Bind to LAN if you intend to use two emulators or a physical phone over WiFi** — edit `server/config/server.conf`:
```
listen_address=0.0.0.0   # was 127.0.0.1
```
Then add the host's LAN IP to the allow-list and restart the server. Single emulator over NAT does **not** require this — `10.0.2.2` reaches `127.0.0.1` on the host transparently.

Seed an invite code so you can sign up from the app — see `../manual_testing.md` Step 1. Save one code (e.g. `TEST-INVITE-001`) for the mobile signup test below.

---

## Phase 1 — Android SDK + emulator setup (Linux, one-time)

Forge mobile is a **prebuilt** Expo app (`mobile/android/` is real Gradle, not Expo Go). You need a working Android SDK + an AVD that supports hardware acceleration.

### 1.1 KVM (hardware acceleration)

```bash
ls -la /dev/kvm                       # device must exist
groups | grep -E 'kvm|libvirt'        # your user must be a member
# If not:
sudo usermod -aG kvm $USER && sudo reboot
```

Without KVM, the emulator falls back to software rendering at ~2 fps. Don't try to test like that.

### 1.2 Install the SDK (cmdline-tools route — no Android Studio needed)

```bash
mkdir -p "$HOME/Android/Sdk/cmdline-tools"
cd /tmp
curl -LO https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
unzip commandlinetools-linux-*.zip
mv cmdline-tools "$HOME/Android/Sdk/cmdline-tools/latest"

# Add to ~/.bashrc (or ~/.zshrc)
export ANDROID_HOME="$HOME/Android/Sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
```

Reload the shell, then accept licenses and install components:

```bash
yes | sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-34" "build-tools;34.0.0" \
           "emulator" "system-images;android-34;google_apis;x86_64"
```

### 1.3 Create + boot an AVD

```bash
echo "no" | avdmanager create avd \
  -n forge_pixel \
  -k "system-images;android-34;google_apis;x86_64" \
  -d "pixel_6"

# Boot in a dedicated terminal (keep it open)
emulator -avd forge_pixel -no-snapshot-save
```

Verify ADB sees it:
```bash
adb devices
# emulator-5554   device
```

### 1.4 (Optional) Second emulator for cross-device tests

```bash
echo "no" | avdmanager create avd -n forge_pixel_2 \
  -k "system-images;android-34;google_apis;x86_64" -d "pixel_6"
emulator -avd forge_pixel_2 -port 5556 -no-snapshot-save &
adb devices
# emulator-5554   device
# emulator-5556   device
```

### 1.5 Sanity check

```bash
adb -s emulator-5554 shell getprop ro.build.version.release   # 14
adb -s emulator-5554 shell ping -c 2 10.0.2.2                 # reaches host
```

---

## Phase 2 — First run of the dev client

```bash
cd mobile
npx expo-doctor               # quick health check; should be clean
npx expo run:android          # picks emulator-5554 by default
```

First build downloads Gradle deps and compiles native modules — **5–10 minutes is normal.** Subsequent runs are seconds. To target the second emulator:
```bash
npx expo run:android --device emulator-5556
```

Once installed, Metro will be running on `:8081` and the app launches automatically.

**If Metro hangs or shows "Unable to load script":**
```bash
adb -s emulator-5554 reverse tcp:8081 tcp:8081
adb -s emulator-5554 shell input keyevent KEYCODE_M     # opens dev menu → Reload
```

---

## Phase 3 — Onboarding + auth (single emulator)

| Step | Action | Expected |
|------|--------|----------|
| 3.1 | Launch app — onboarding screen appears | "Connect to your Forge server" prompt |
| 3.2 | Tap "Enter URL manually" | URL input |
| 3.3 | Type `http://10.0.2.2:8080`, submit | Validates `/api/health` → success → Login screen |
| 3.4 | Tap "Sign up" | Signup form |
| 3.5 | Username `mobuser1`, email `mobuser1@forge.local`, password `MobPass123!`, invite `TEST-INVITE-001` | 200 → 5-tab nav shell loads |
| 3.6 | Force-stop the app (`adb shell am force-stop app.forge.mobile`), relaunch | Skips login (refresh token in SecureStore) |
| 3.7 | More tab → Sign out | Returns to Login screen |
| 3.8 | Login with `mobuser1` / `MobPass123!` | Tab shell again |

**QR scan path on emulator:** the AVD has no real camera. To exercise the QR flow, launch the emulator with `-camera-back webcam0` (host webcam routed in), then point the camera at a QR code rendered on screen. In practice, manual URL entry is the dominant path — chase QR only when something specifically broke.

---

## Phase 4 — Chat (single emulator)

| Step | Action | Expected |
|------|--------|----------|
| 4.1 | Chat tab → channel list loads | Channels populated from server seed (or empty if none) |
| 4.2 | Open a channel | Messages load oldest-on-top, scroll to bottom |
| 4.3 | Send "hello from mobile" | Optimistic bubble appears immediately, settles when server ACK lands |
| 4.4 | Long-press own message → Edit → change text → Save | Message updates inline |
| 4.5 | Long-press → Delete → confirm | Message disappears |
| 4.6 | Long-press → Copy | Clipboard contains the message body (`adb shell am broadcast -a clipper.get`) |
| 4.7 | Type without sending — wait 3s — backspace to empty | Typing event fires once on first keystroke (3s throttle). Verify in server logs |
| 4.8 | Background app (Home button) for >30s, foreground | Reconnect; ConnectionBanner shows yellow then clears |
| 4.9 | Background >30s, foreground while server is down | ConnectionBanner red after 10s |
| 4.10 | Open a channel, tap the message box. Do it twice: Settings → Display → Navigation bar set to **Buttons**, then **Swipe gestures** (E17, D-129) | Both times the box and Send sit just above the keyboard (Samsung keyboard toolbar included), nothing under it. Same check on Assistant and Login |

Server log lines to grep for in `forge-server.log`: `chat:typing`, `chat:message:created`, `presence:`.

---

## Phase 5 — Chat live sync (two emulators)

Run both emulators (Phase 1.4) and `expo run:android --device emulator-5556` for the second. Sign up `mobuser2` with a different invite code. Add both users to the same channel via the web UI on `http://localhost:3000`.

| Step | Action | Expected |
|------|--------|----------|
| 5.1 | mobuser1 sends message | mobuser2's thread updates within ~200ms |
| 5.2 | mobuser1 begins typing | mobuser2 sees "mobuser1 is typing…" within 100ms |
| 5.3 | mobuser1 stops typing for 5s | Indicator disappears on mobuser2 |
| 5.4 | mobuser1 edits a message | mobuser2's bubble re-renders |
| 5.5 | mobuser1 deletes a message | mobuser2's bubble disappears |
| 5.6 | Channel info screen on mobuser2 | mobuser1 has a green dot |
| 5.7 | Force-stop mobuser1's app | Within ~30s, mobuser1's dot greys out on mobuser2 |
| 5.8 | Relaunch mobuser1 | Dot back to green |

Same matrix should also pass with **emulator + browser tab** (open `http://localhost:3000` as mobuser2).

---

## Phase 6 — Files

| Step | Action | Expected |
|------|--------|----------|
| 6.1 | Files tab → root folders + root files load | Two parallel requests (`listRootFolders` + `list?folderId=0`) — verify in server logs |
| 6.2 | Tap a folder → cursor-paginated list | First page loads, scroll triggers next-page fetch |
| 6.3 | Tap a file → File detail | Owner, size, mime, dates |
| 6.4 | Tap "Download / Open" → share sheet | System share sheet appears |
| 6.5 | Tap "Delete" on an owned file → confirm | File disappears, list refetches |
| 6.6 | Empty folder → tap "+" CTA → pick small image (<10 MiB) | Multipart upload runs, progress bar, completes |
| 6.7 | Push a 50 MiB file to emulator first: `adb push ~/big.bin /sdcard/Download/big.bin`, pick it | Chunked upload runs (init → chunks → complete), progress bar |
| 6.8 | Mid-upload, tap Cancel | Upload aborts; partial state cleared |
| 6.9 | Mid-upload, tap Cancel then Retry | Upload resumes from the last completed chunk (verify via `/upload/status/:id`) |
| 6.10 | Mid-upload, kill server (`pkill forge-server`), wait 5s, restart | Upload waits-for-reconnect (banner red), then resumes when server returns |

**Sourcing test files:**
- Small: `adb push <(echo "test") /sdcard/Download/small.txt /sdcard/Download/small.txt`
- Large: `dd if=/dev/urandom of=/tmp/big.bin bs=1M count=50 && adb push /tmp/big.bin /sdcard/Download/`

---

## Phase 7 — Notifications (in-app via WebSocket)

Push (Expo) **does not fire on a dev client without a real Expo project ID and an EAS build** — see Phase 12. Everything else does:

| Step | Action | Expected |
|------|--------|----------|
| 7.1 | mobuser2 mentions mobuser1 in chat | mobuser1's bell tab badge increments |
| 7.2 | More tab → Notifications | Notification rendered, unread |
| 7.3 | Tap notification | Deep-links to that message; marks notification read |
| 7.4 | Send 30+ notifications, scroll | Pagination loads next page; mark-all-read clears badge |
| 7.5 | Force-stop, relaunch | Unread count comes from REST fallback, then WS catches up |

Deep-link sanity (the `state/deeplink.ts` rejecter):
```bash
# Valid
adb shell am start -a android.intent.action.VIEW -d "forge://chat/1" app.forge.mobile
# Invalid — should not navigate
adb shell am start -a android.intent.action.VIEW -d "forge://chat/../etc/passwd" app.forge.mobile
adb shell am start -a android.intent.action.VIEW -d "forge://chat/0" app.forge.mobile
```

---

## Phase 8 — Music

Pre-seed: upload an MP3 via the web UI and add it to a playlist. (Mobile uploads work too if you `adb push` the file first.)

| Step | Action | Expected |
|------|--------|----------|
| 8.1 | Music tab → Playlists list | Playlists rendered |
| 8.2 | Tap "+" → create "Test Playlist" | New playlist appears |
| 8.3 | Open a playlist with tracks → "Play All" | Mini-player slides up; first track plays |
| 8.4 | Tap mini-player → Now Playing | Full-screen player with scrubber |
| 8.5 | Drag scrubber | Seeks (`adb logcat | grep -i trackplayer`) |
| 8.6 | Background app | Audio continues; lock-screen notification with controls |
| 8.7 | Lock screen → tap pause / next / prev | Each delegates to provider; queue advances |
| 8.8 | Foreground → Queue screen | DraggableFlatList; long-press a row → drag to reorder |
| 8.9 | Tap "Shuffle All" | Shuffle on; drag is disabled (visual cue) |
| 8.10 | Force-stop the app while playing | Foreground service tears down (no zombie audio) |

**Stream URL freshness:** start a long track (>15 min). After 15 min the access token has refreshed; verify playback continues without 401. (Lesson from Chunk 56 — `getStreamUrl` awaits `ensureFreshToken`.)

---

## Phase 9 — Maestro E2E (scaffold)

[Maestro](https://maestro.mobile.dev) replays YAML flows on whatever device ADB is talking to.

```bash
curl -fsSL "https://get.maestro.mobile.dev" | bash
export PATH="$PATH:$HOME/.maestro/bin"
maestro --version
```

Stub flow at `mobile/maestro/e2e.yaml` (planned in Chunk 59). Until it exists, use this minimal smoke flow:

```yaml
appId: app.forge.mobile
---
- launchApp
- assertVisible: "Connect to your Forge server"
- tapOn: "Enter URL manually"
- inputText: "http://10.0.2.2:8080"
- tapOn: "Continue"
- assertVisible: "Sign in"
```

Run:
```bash
maestro test mobile/maestro/e2e.yaml
```

The same YAML runs unchanged on a physical device.

---

## Phase 10 — Physical phone

### 10.1 USB

1. Enable Developer Options + USB debugging on the phone.
2. Plug it in; accept the host fingerprint prompt.
3. `adb devices` → phone should be listed alongside (or instead of) the emulator.
4. **Networking:** the phone cannot reach `10.0.2.2`. Two options:
   - **Tethered (USB):** `adb -s <phone-serial> reverse tcp:8080 tcp:8080` — phone now resolves `localhost:8080` to your host.
   - **WiFi LAN:** server bound to `0.0.0.0` (Phase 0); enter `http://<host-LAN-IP>:8080` in the onboarding URL field.
5. `cd mobile && npx expo run:android --device <phone-serial>` — installs the dev client APK and launches.

### 10.2 Repeat the matrix

Re-run Phases 3–8 on the phone. Watch in particular for:
- Real haptics (Phase 8.7 lock-screen taps + message-send buzz from Chunk 58)
- Camera-based QR scan (Phase 3.2 alternative)
- Notification permission prompt (Android 13+)
- Battery usage during 30-min playback session (set `Settings → Battery → App battery usage`)

### 10.3 Two-device live sync

Pair phone + emulator (or two phones). Re-run Phase 5.

### 10.4 Observing a tester from the dev box

When a human drives the phone and Claude only watches (the live tab-by-tab verification sweep), the dev box (`devbox`) observes read-only over `adb` — logcat + periodic screencaps — while the phone points at this box's dev server. The full protocol, evidence conventions, and the web/server channels live in [`../testing.md`](../testing.md) (§Observation harness); this is the mobile-specific recipe.

**Provision `adb` + Tailscale (one-time, on the dev box):**
```bash
sudo apt install -y android-tools-adb          # adb only; no full SDK needed to observe
sudo tailscale up                              # log in; confirm `tailscale status` lists the phone
tailscale serve --bg 8080                      # tailnet HTTPS → localhost:8080 (server binds 127.0.0.1)
```

**Pair over Wireless debugging** (phone: Settings → Developer options → Wireless debugging → *Pair device with pairing code*):
```bash
adb pair <phone-ip>:<pair-port>                # enter the 6-digit code shown on the phone
adb connect <phone-ip>:<port>                  # the "IP address & Port" from the same screen
adb devices                                    # phone should be listed
```

**Observe** with `scripts/observe/mobile-observe.sh`:
```bash
scripts/observe/mobile-observe.sh connect <ip:port>       # or `pair <ip:port>` to pair first
scripts/observe/mobile-observe.sh logcat                  # ReactNativeJS + AndroidRuntime, line-buffered
scripts/observe/mobile-observe.sh shot <label>            # → .design-audit/mNN-<label>.png
scripts/observe/mobile-observe.sh watch --interval 8      # periodic shots + logcat for a session
scripts/observe/mobile-observe.sh dump                    # uiautomator dump → scratchpad (clip/bounds checks)
```
Note: the **release** APK strips `console.log` and has no Metro, so JS-side observation is limited to native logcat; a JS fix must be verified on-device only after an APK rebuild on homebox (`mobile/android && ./gradlew assembleRelease`, then `adb install -r`).

**Accessibility toggles** (large-font / bold-text regressions):
```bash
scripts/observe/mobile-observe.sh a11y-on      # font_weight_adjustment 300 + font_scale 1.3
scripts/observe/mobile-observe.sh a11y-off     # back to 0 / 1.0
scripts/observe/mobile-observe.sh a11y-status
```

**Re-point the phone at this box** (the server URL lives in AsyncStorage `forge.baseUrl`; there is no in-app switch on `main`):
```bash
scripts/observe/mobile-observe.sh reset-app --yes         # pm clear app.forge.mobile — wipes stored URL + login
# → open app → onboarding → enter https://<this-box>.example.ts.net → log in as _seed_admin
```
⚠️ `reset-app` wipes the phone's prod login. After the pass, `reset-app --yes` again and re-onboard to the prod URL `https://forge.example.ts.net`.

---

## Phase 11 — EAS preview APK (Chunk 59 territory)

```bash
cd mobile
npm install -g eas-cli
eas login
eas build --profile preview --platform android      # APK, sideloadable
# or
eas build --profile production --platform android   # AAB, store-bound
```

Sideload:
```bash
adb install ./build-*.apk
```

Re-run **all** the matrix on the release APK — ProGuard/R8 strips reflection-using code paths (Reanimated and other native modules) and a clean install loses dev client conveniences (Metro reload, dev menu). Anything that worked in dev must keep working here.

This is also where Expo push notifications start firing for real:
1. Create an Expo project: `eas project:init`
2. Set `expo.extra.eas.projectId` in `app.json`
3. Set `expo_access_token` in `server/config/server.conf` (server pushes via Expo)
4. Re-run Phase 7 — push should now arrive even when the app is killed

---

## Cross-cutting troubleshooting

| Symptom | Likely cause | Fix |
|--------|--------|-----|
| Onboarding "Cannot reach server" with `http://10.0.2.2:8080` | Server bound to a different interface or down | `curl http://localhost:8080/api/health` from host; check `server/config/server.conf` `listen_address` |
| Onboarding fails from phone over WiFi | Server bound to `127.0.0.1` only | Set `listen_address=0.0.0.0`, restart, verify firewall allows :8080 |
| 401 immediately after login on emulator | Clock skew between host and AVD | `adb shell date` vs `date` — restart emulator with `-no-snapshot-load` |
| `expo run:android` fails on first build with SDK error | Licenses unaccepted | `yes | sdkmanager --licenses` |
| Metro shows "Unable to load script" | ADB reverse not set | `adb reverse tcp:8081 tcp:8081` |
| Audio plays but lock-screen controls absent | `android.foregroundServices` missing, or `setActiveForLockScreen` not called | Confirm `app.json` has `"foregroundServices": ["mediaPlayback"]`; `ExpoAudioPlayerAdapter` calls `setActiveForLockScreen(true, …)` after `play()`. Note: expo-audio exposes seek-only lock-screen controls — no next/prev (in-app skip via the queue is unaffected). |
| Push silent in dev client | Expected — see Phase 11 | Build an EAS preview APK |
| Two-emulator chat: messages delayed minutes | Both AVDs sharing one CPU core | Give each AVD ≥2 vCPU in AVD config; close one if your host can't keep up |
| Chunked upload retries forever after server restart | `signal` plumbing didn't propagate | Check `mobile/src/state/uploadQueue.ts` AbortController is recreated on retry, not reused |
| `adb` finds no devices, emulator running | `adb` server stale | `adb kill-server && adb start-server` |

---

## What this guide does **not** cover

- iOS — no Mac in scope
- Web target — explicitly out of scope per project decision
- Performance profiling under load — see [`../archive/architectural_concerns.md`](../archive/architectural_concerns.md)
- Server-side fuzz / load testing — see `tests/`

For those, file an issue or extend the relevant doc rather than expanding this one.

## Phone app in a browser (no device)

Used for Claude's cloud test passes (2026-12-14 pre-test). It runs the real phone code in
Chromium through react-native-web, with native-only modules stubbed. Good for layout, flows
and logic; it cannot check native modules, push, or the real secure store. Never commit any of
this: do it in a throwaway git worktree.

1. `npm install --legacy-peer-deps -w mobile react-native-web@~0.21 @expo/metro-runtime`
2. In `mobile/metro.config.js`, add a `resolver.resolveRequest` that maps
   `react-native-pdf`, `react-native-blob-util`, `expo-share-intent` and
   `react-native-keyboard-controller` to a stub file **inside `mobile/`** (Metro only resolves
   files it watches).
3. Optional: import a small shim first in `index.ts` that records `Alert.alert` calls, so a
   test script can press dialog buttons.
4. `cd mobile && npx expo export --platform web` (a release export, so `__DEV__` is false and
   HTTPS-only is on, as on a real phone).
5. Serve `dist/` with `python3 -m http.server`, and put the API behind an HTTPS proxy
   (self-signed is fine) that sets `X-Forwarded-Proto`.

Known differences from a phone: the secure store is missing, so a reload logs you out; the
keyboard stub drops its padding.
