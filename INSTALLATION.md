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

1. Click **Add movies** to open `~/Movies/moviesync`.
2. Put your movie in that folder. Your partner needs the same movie file on their Mac.
3. Select the movie in MovieSync and click **Watch together** on both Macs.
4. Wait for **You’re both here**, then use the movie player's controls.
5. Click the arrow at the top left when finished.

## Build an installer from source

From the project folder on your development Mac, with dependencies installed and your private `client.config.json` configured, run:

```sh
npm run dist:mac
```

The Apple Silicon DMG and ZIP are created in `dist/`. Keep these installers private because they contain your movie-night connection credentials.
