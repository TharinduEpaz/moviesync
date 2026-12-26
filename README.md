# MovieSync

MovieSync lets two people watch the same movie on their Macs, Windows PCs, Linux computers, Android phones, iPhones or iPads, with play, pause, and seeking kept in sync. Each person has their own copy of the movie. MovieSync does not stream or upload the video.

To host it yourself, you run a small server, then each viewer installs the MovieSync app and connects it to your server with an invite code. The server passes playback updates between the two viewers. On Mac, movies open in the bundled VLC window. Other platforms play movies inside MovieSync. Viewers only need MovieSync and their movie file.

This guide takes you from a fresh checkout to your first movie night.

## What you need

- **A computer to build the app**, with Node.js 22.9 or newer, npm, and Git installed. Build the Mac app on a Mac (macOS 13 Ventura or newer; separate builds for Apple Silicon and Intel) the Windows app on Windows 10 or 11 (64-bit), and the Linux app on Linux. Or let GitHub build all of them for you, as described in step 4.
- **Somewhere to run the server.** A Linux server with Docker or Node.js 22+ works, as does a hosting service such as Railway. The server does not need macOS.
- **A domain with HTTPS** if people will connect from different computers. Your hosting provider can supply this, or you can use your own domain and a reverse proxy, as described below.
- **The same movie file on both computers.** Different releases can have different timings, even when they are the same film.

You do not need a database, shared movie storage, or a separate video player. The first build needs internet access to download dependencies.

## 1. Get the source code

Clone this repository, or download and extract it. Open Terminal (or PowerShell on Windows) in the project folder. Run the commands in this guide from that folder unless a step says otherwise.

On the computer where you will build the app, install the dependencies:

```sh
npm ci
```

If your server is a separate machine, put a copy of the repository there too.

## 2. Create a private secret

The server and both apps use the same secret to connect. Generate one on a Mac:

```sh
openssl rand -hex 32
```

Or in PowerShell on Windows:

```powershell
-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
```

Save the result somewhere private. You will use it for `ROOM_SECRET` on the server and enter it in the app in step 5.

## 3. Run your server

Choose one of the following options. You only need one server for both viewers.

### Option A: Docker on your own server

On the server, copy the example environment file:

```sh
cp .env.example .env
```

If you already have a `.env` file, edit it instead of replacing it. Set `ROOM_SECRET` to the value you generated and keep `PORT=3000`:

```dotenv
ROOM_SECRET=paste-your-generated-secret-here
PORT=3000
```

The other values in the example file are for local development and can stay as they are.

Build and start the server:

```sh
docker build -t moviesync-relay .
docker run -d --name moviesync-relay --restart unless-stopped \
  --env-file .env \
  -p 127.0.0.1:3000:3000 \
  moviesync-relay
```

This makes the server available on port 3000 to the host machine. The reverse proxy in the next step will provide public access over HTTPS.

Check that it is running:

```sh
curl http://localhost:3000/health
```

You should see `{"ok":true}`. To read the server logs, run `docker logs moviesync-relay`.

### Option B: Node.js on your own server

On a server with Node.js 22 or newer, install only the server dependencies:

```sh
npm ci --omit=dev --ignore-scripts
cp .env.example .env
```

If `.env` already exists, keep it and edit it. Replace `ROOM_SECRET` with your generated secret, keep `PORT=3000`, then start the server:

```sh
npm start
```

Leave it running and check `http://localhost:3000/health` from another terminal on that server. You should see `{"ok":true}`.

For ongoing use, run `npm start` under a service manager such as systemd so it stays running after you disconnect and starts again after a reboot. The service's working directory should be the project folder so it can load `.env`.

### Make your server reachable over HTTPS

For either of the options above, point a domain such as `moviesync.example.com` at your server. Put an HTTPS reverse proxy in front of port 3000. It must forward WebSocket connections at `/ws` as well as normal requests to `/health`.

For example, if you use Caddy installed directly on the same host, a Caddyfile can contain:

```caddyfile
moviesync.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Replace the example domain with your own. For this setup, the domain must resolve to your server and ports 80 and 443 must be reachable. Keep port 3000 private; public traffic should go through the proxy. If your proxy runs in a container, use its Docker network to reach the relay rather than the host's loopback address.

Once HTTPS is working, check the public address:

```sh
curl https://moviesync.example.com/health
```

It should return `{"ok":true}`. Your app's server address will be `wss://moviesync.example.com`. The `wss://` prefix means the playback connection is encrypted. The app requires it for all connections except localhost.

### Option C: Railway

If you prefer a managed host, deploy this repository as a Railway service. The included `railway.json` and `Dockerfile` provide the build, start command, and health check.

Set `ROOM_SECRET` in the service's environment variables to your generated secret, then generate a public domain. Check `https://YOUR-SERVICE.up.railway.app/health` for `{"ok":true}`. Your app's server address will be `wss://YOUR-SERVICE.up.railway.app`.

For every hosting option, run **one server instance**. Rooms live in memory, so multiple replicas will not share playback state. Restarting the server clears playback state. Permanent room settings use a volume as described in [RAILWAY.md](RAILWAY.md).

## Permanent rooms on Railway (CLI managed)

See [RAILWAY.md](RAILWAY.md) for volume inspection, persistent room setup,
room-management commands, and server deployment instructions.

## 4. Build the app

### The easy way: let GitHub build every installer

This repository includes a GitHub Actions workflow (`.github/workflows/build.yml`). On every push and pull request, GitHub tests MovieSync on Windows, macOS and Linux, builds the installers and the Android and iOS apps, and checks that each packaged desktop app opens and connects. You don't need a Mac or a Linux computer.

- **Download a build:** open the **Actions** tab, choose a run of **Build**, and download the installers under **Artifacts**. They are kept for 14 days.
- **Publish a release:** push a version tag, for example `git tag v0.3.0` then `git push origin v0.3.0`. GitHub builds everything and creates a **draft** release with all the installers attached. Check it on the **Releases** page, then click **Publish**.
- **On a fork**, GitHub turns Actions off until you enable them in the fork's **Actions** tab.

### Building on your own computer

The app contains no server address or secret, so one installer works for everyone and you can share it openly.

**Windows** (on Windows 10 or 11):

```powershell
npm run dist:win
```

The installer appears in `dist/` as `MovieSync-Setup-0.2.0-x64.exe`. The setup wizard lets you choose whether to install for just you (no administrator rights needed) or for everyone on the computer, and where to install it. By default it goes in `%LOCALAPPDATA%\Programs\MovieSync`. It adds Start menu and desktop shortcuts. The build is not code-signed, so Windows SmartScreen may say it "protected your PC": click **More info**, then **Run anyway**.

**Mac**

Both Mac builds use bundled VLC as the only player. Every movie opens in VLC’s own window. No extra build flag or separate VLC installation is needed. Use the first command for Apple Silicon and the second for Intel.

```sh
npm run dist:mac
npm run dist:mac:intel
```

Your installer and a ZIP archive appear in `dist/`. For version 0.2.0, the Apple Silicon installer is `MovieSync-0.2.0-arm64.dmg`; the Intel installer ends in `-x64.dmg`. Open the DMG and drag **MovieSync** into **Applications**. These builds use local ad hoc signing and are not Apple-notarized. If macOS blocks the app, follow [INSTALLATION.md](INSTALLATION.md).

**Linux** (64-bit):

```sh
npm run dist:linux
```

This makes `MovieSync-0.2.0-x86_64.AppImage`, which runs on most distributions, and `MovieSync-0.2.0-amd64.deb` for Ubuntu and Debian (`sudo apt install ./MovieSync-0.2.0-amd64.deb`). Movies go in `~/Videos/moviesync`.

Macs, Windows PCs, Linux computers and phones can all watch together.

### Phones and tablets (Android and iOS)

The phone app is in `mobile/`. It uses the same server, invite codes and sync as the desktop app, so a phone can watch with a computer or another phone.

The easiest way to get it is from GitHub Actions (see above): the **MovieSync-android** artifact holds an APK, and **MovieSync-ios** holds an unsigned IPA.

**Android:** copy the APK to the phone and open it. Android asks you to allow installs from that app (for example Files or Chrome) the first time. Without a signing key, GitHub makes a *debug* APK, and each build has a different key. Uninstall the old version before installing a newer one. To get updates that install over each other, create a key once:

```sh
keytool -genkeypair -v -keystore moviesync.keystore -alias moviesync -keyalg RSA -keysize 4096 -validity 10000
```

Then add four repository secrets under **Settings → Secrets and variables → Actions**: `ANDROID_KEYSTORE_BASE64` (the keystore file in base64, for example `base64 -w0 moviesync.keystore`), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`moviesync`) and `ANDROID_KEY_PASSWORD`. Keep the keystore file safe and out of the repository: a lost key means users must uninstall and reinstall.

**iPhone and iPad:** Apple only installs signed apps. Either sign the unsigned IPA with your Apple ID using a sideloading tool such as Sideloadly or AltStore, or build it from Xcode on a Mac (below) with your own team. With a free Apple ID the app works for 7 days before it needs signing again. A paid Apple Developer account removes that limit and allows TestFlight.

To build the phone app yourself, install its packages first:

```sh
cd mobile
npm ci
```

- **Android** (Android Studio, or the Android SDK with JDK 21): `npm run dist:android` makes `android/app/build/outputs/apk/debug/app-debug.apk`. `npm run android` opens the project in Android Studio instead, to run it on a phone or emulator.
- **iOS** (a Mac with Xcode 15 or newer): `npm run ios` opens the project in Xcode. Choose your team under **Signing & Capabilities**, connect your iPhone, and click **Run**.

Phones, Windows and Linux share these player files: `src/player-view.js` and `src/player.css`. Each time you change the screens in `mobile/web/` or the shared code in `src/`, run `npm run sync` in `mobile/` to copy it into both projects.

**What phones play:** the phone's own player opens the movie, so the formats depend on the phone. iPhone and iPad play MP4, MOV and M4V files (H.264 or HEVC). Android plays MP4, and most MKV and WebM files too. Both viewers still need the same release, so if one of you watches on an iPhone, use an MP4 copy on both devices.

<details>
<summary>Builds with a prefilled server address</summary>

If `client.config.json` exists when you run `npm run dist:mac`, only its server address is built into the Mac app. Copy `client.config.example.json` to start one. A fresh installation asks you to select a room and enter its password. Windows builds are generic.
</details>

## 5. Connect the app

The first time MovieSync opens, it asks how to connect.

**If you run the server:** enter the server address (for example `wss://moviesync.example.com`), choose a room from the **Room name** dropdown, and enter its password, then click **Connect**. MovieSync checks them with the server before saving. The desktop app remembers your last successful connection on this device. It verifies that room each time you open the app without occupying a viewer slot. **Watch together** joins the room.

Ending playback keeps the saved room. **Disconnect** removes the saved room and password from this device. Connecting to a different room replaces the previous one. If the server is offline, click **Connect** once it is available again. Leave the password blank to retry the saved room. If the server rejects it, enter the new password.

**To invite your partner:** click **Connection**, then **Copy invite code**, and send the code privately, for example in an encrypted chat. It contains your secret. Your partner pastes it into **Invite code** and clicks **Connect**.

Both viewers must use the same room, and each room holds two people. Room names can contain 1–64 letters, numbers, underscores, or hyphens.

On phones, tap **Connection** at the top of the screen. On a computer, the secret is stored encrypted by the operating system and is never shown again. The phone app remembers only the server address and never stores a room password. To change the connection later, click **Connection**. If you change the server's secret, send a new invite code.

## 6. Start a movie night

1. Open MovieSync and click **Add movies**. This opens your MovieSync movie folder: `~/Movies/moviesync` on a Mac, `Videos\moviesync` on Windows, `~/Videos/moviesync` on Linux.
2. Put your movie in that folder. Your partner should put the same file in their folder.
3. Select the movie and click **Watch together** on both computers.
4. The movie opens paused in VLC on Mac or inside MovieSync on other devices. Wait for **You’re both here**, then play, pause and seek as you like: your partner's copy follows.
5. On Mac, click **Stop movie** to close VLC. On other platforms, use the back arrow or **Leave movie night**.

**Watching alone:** choose a movie and press **Watch alone** to play it right away, on a computer or a phone. This needs no server, invite code or partner, and nothing is shared.

**Mac playback**

MovieSync opens a dedicated VLC window for both solo and shared movies. Choose **Subtitle → Sub Track** for embedded subtitles or **Subtitle → Add Subtitle File** for a separate file. Choose the language under **Audio → Audio Track**. These choices stay local. Use **Stop movie** to close that session’s VLC window.

If the server rejects a connection, MovieSync shows **Sync lost** and leaves VLC playing or paused. **Rejoin room** uses the same VLC window and asks before matching the room’s position. Brief network interruptions still reconnect automatically.

Choose **Leave and keep playing** or quit MovieSync to end synchronization and leave VLC open. After you leave, use VLC’s controls to finish the movie. The local VLC control interface stays active on this Mac until that VLC instance exits. The bundled player exits at the end of the playlist.

**Other platforms**

**Player controls:** move the mouse to show them. Point at the timeline to preview a scene. Keyboard: Space plays and pauses, ← and → skip 10 seconds, ↑ and ↓ change the volume, M mutes, F is full screen, and C turns subtitles on or off. Volume, audio language and subtitles are yours alone and aren't shared.

**Subtitles:** put an `.srt` or `.vtt` file next to the movie with the same name, such as `Movie.srt` or `Movie.en.srt`. Subtitles stored *inside* the movie file aren't shown. On a phone, you pick the subtitle file instead (see below).

**What plays:** most MP4, MKV, MOV and WebM files, with H.264, HEVC, VP9 or AV1 video and AAC, MP3, Opus or FLAC sound. HEVC depends on the computer's graphics hardware. When the Windows or Linux player can show the picture but cannot decode any of the movie’s audio tracks, MovieSync automatically uses LibVLC for sound. This includes many Dolby Digital, Dolby Digital Plus and DTS files. The movie stays in the app, with the original video, subtitles and sync controls. The fallback uses the default audio track. It does not add support for unsupported video codecs or change mobile playback.

Mac and Windows installers include the VLC runtime. For all Mac development playback and for unsupported audio on Windows development builds or Linux AppImage, install VLC 3 for your computer’s architecture (on Mac in Applications, on Windows in Program Files). The Debian package depends on VLC. See [VLC redistribution notes](desktop/third-party/VLC-NOTICES.txt) before distributing builds.

**On a phone:** tap **Choose movie** and pick the file. On an iPhone, choose **Browse** (or **Choose File**) to use the original file: copies from the photo library can be compressed into a different file. Then tap **Watch together** or **Watch alone**. The movie fills the screen; turn the phone on its side for a bigger picture. The screen stays on while you watch. Keep MovieSync open while you watch: phones pause the movie in apps you switch away from. When you come back, MovieSync reconnects and brings you back in sync.

- Tap the movie to show or hide the controls. Double-tap the left or right side to skip 10 seconds, and keep tapping to skip further.
- To use subtitles, tap **Add subtitles** before you start, or the speech bubble while watching, and pick an `.srt` or `.vtt` file.
- The speech bubble also lists the movie's audio languages on iPhone and iPad. Android always plays the movie's main audio track.
- With a keyboard connected, the shortcuts above work too. F does nothing, because the movie already fills the screen.

Movies can be in subfolders of the movie folder. The app remembers your last selection and refreshes the list when you switch back to it. If it warns that the file size or duration differs, check that both of you have the same release.

## If something does not work

| What you see | What to check |
| --- | --- |
| The server exits immediately | Make sure `ROOM_SECRET` is set and has at least 16 characters. For a Node.js server, run it from the folder containing `.env`. |
| The public health check fails | Check the server logs, domain, HTTPS certificate, and proxy settings. Confirm that the local health check works first. |
| "Couldn’t reach the server" when connecting | Check the address starts with `wss://` and the health check works. Make sure the proxy forwards WebSocket upgrades at `/ws`. |
| "The server rejected this secret" | The secret must match the server's `ROOM_SECRET` exactly. Ask for a new invite code. |
| Watch is unavailable | Click **Connection** and connect first, then choose a movie. |
| "MovieSync can’t play this movie’s format" or "sound" | See **What plays** in step 6. Use an MP4 copy (H.264 video, AAC sound), the same one on both devices. |
| Only one viewer joins | Check that both apps use the same server, room, and secret, and that nobody else is already in the room. |
| macOS will not open the app | Follow [INSTALLATION.md](INSTALLATION.md). |
| Windows SmartScreen blocks the installer | Click **More info**, then **Run anyway**. The build isn't code-signed. |
| "This phone can’t play that movie file" | iPhone and iPad play MP4, MOV and M4V. Use an MP4 copy of the same release on both devices. |
| Android won't install a newer APK | Debug builds each have their own key. Uninstall MovieSync first, or set up a signing key as described in step 4. |

## Run from source or work on the app

For a local setup, run the server on your computer using the Node.js instructions above. When the app asks, connect to `ws://localhost:3000` with the same secret as your local `.env`. Alternatively, put those values in `client.config.json` (copy `client.config.example.json`); running from source uses only its server address to prefill setup. Room credentials in older configuration files are ignored.

Open another terminal in the project folder and run:

```sh
npm run desktop
```

A localhost address only works on the machine running the server; use your public `wss://` address for watching across two computers.

### Running from source on Windows

The desktop app also runs from source on Windows 10 and 11.

1. In PowerShell, from the project folder, run `npm ci`.
2. Run `npm run desktop` and connect as described in step 5. **Add movies** opens your `Videos\moviesync` folder in File Explorer, which is where Windows keeps the movie library. Macs use `~/Movies/moviesync`.

The symlink checks in `npm test` are skipped on Windows unless Developer Mode is on, because Windows normally doesn't let regular users create symlinks.

`npm run package:win` builds the Windows app folder (`dist/win-unpacked`) without an installer. To test a packaged build, set `MOVIESYNC_APP_BINARY` to its `MovieSync.exe` (or the Mac app's executable) before running the desktop checks below.

Useful checks when changing the code:

```sh
npm test
npm run check
npm run test:desktop
npm run test:desktop:player
```

The player check requires `ffmpeg`. It creates temporary test movies, checks playback and synchronization with a simulated partner, and removes the movies afterward. It does not open your existing movies. It goes full screen for a moment. Screenshots go into the ignored `artifacts/` folder.

For custom builds, `MOVIESYNC_CLIENT_CONFIG` selects a different configuration file.
