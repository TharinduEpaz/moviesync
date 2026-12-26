# Install MovieSync on macOS

## Requirements

- An Apple Silicon Mac (M1 or newer) for the `arm64` installer.
- macOS 13 Ventura or newer.
- The MovieSync installer shared by the developer.

## Installation

1. Quit MovieSync if it is already running.
2. Open `MovieSync-0.2.0-arm64.dmg`.
3. Drag **MovieSync** into **Applications**. If prompted, replace the existing copy.
4. Eject the MovieSync disk image in Finder.
5. Open MovieSync from **Applications**.

## If macOS blocks the app

This private build uses ad hoc signing and is not Apple-notarized. macOS may block a downloaded copy.

First, try opening MovieSync, then check **System Settings → Privacy & Security**. If a MovieSync blocked message appears, click **Open Anyway** and confirm.

If **Open Anyway** is unavailable, or launching reports `-10810` or `operation not permitted`, open **Terminal** and run these commands separately:

```sh
xattr -dr com.apple.quarantine /Applications/MovieSync.app
```

```sh
open /Applications/MovieSync.app
```

Only use the quarantine command for the trusted MovieSync build shared by the developer. It removes the quarantine attribute from MovieSync and its bundled files; it does not disable system-wide security settings. No output from the first command means it succeeded. A newly downloaded replacement may need this step again.

If the app still will not open, run:

```sh
codesign --verify --deep --strict /Applications/MovieSync.app
```

No output means the signature check passed. Share any error output with the developer. If verification fails, reinstall from a fresh trusted installer.

## Start a movie night

On first launch, choose a room and enter its password or use an invite code. MovieSync remembers the last room on this Mac and checks it when you reopen the app. macOS may ask for Keychain access. Click **Disconnect** to remove the saved room and password.

1. Click **Add movies** to open `~/Movies/moviesync`.
2. Put your movie in that folder. Your partner needs the same movie file on their Mac.
3. Select the movie in MovieSync and click **Watch together** on both Macs.
4. Wait for **You’re both here**, then use the movie player's controls. Macs open a dedicated VLC window. Choose **Subtitle → Sub Track** in VLC to select embedded subtitles.
5. Click **Stop movie** to close VLC, or **Leave and keep playing** to watch locally. Your room stays saved.

If MovieSync shows **Sync lost**, keep watching in VLC or select **Rejoin room**. Rejoining can change your position to match your partner. Quitting MovieSync while the movie is playing also leaves VLC open.

## Build an installer from source

From the project folder on your development Mac, with dependencies installed and your private `client.config.json` configured, run:

```sh
npm run dist:mac
```

The Apple Silicon DMG and ZIP are created in `dist/`. The installer can include the server address. Room credentials are stored locally after you connect.
