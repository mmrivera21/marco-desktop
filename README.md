# Marco for Windows

The desktop app for **Marco**, Marcos's trading command center. **Display and research only: it never places orders.**

## Install
1. Download **[Marco-Setup.exe](https://github.com/mmrivera21/marco-desktop/releases/latest/download/Marco-Setup.exe)**.
2. Double-click it. The installer isn't code-signed, so Windows SmartScreen shows *"Windows protected your PC"*. Click **More info → Run anyway**.
3. It installs in a few seconds (no admin needed) and opens Marco. You get **Marco** on the desktop and in the Start menu, plus **Marco Charts** in the Start menu.
4. Uninstall from *Settings → Apps → Marco*.

## What it does
- **Command Center** window (full screen, opens on the MAIN big-chart view) and a separate **Charts** window (TradingView) you can drag to another monitor. Window sizes, positions, monitors and full-screen state are remembered.
- Tray icon (by the clock): Open Command Center, Open Charts, Check for updates, Quit. Closing the windows leaves Marco running in the tray so the phone link keeps working. *Quit Marco* stops it.
- Starts and stops Marco's Python engine itself. If Marco is already running on port 8777 (e.g. from *Bucko Clone.bat*), it uses that one and leaves it running when you quit.
- Not added to Windows startup.

## Updates (two independent channels)
| What | How | When |
|---|---|---|
| **The app** (windows, tray, installer) | electron-updater reads `latest.yml` from this repo's GitHub Releases | On launch + every 4 h; downloads in the background, asks *Restart now / Later*, otherwise installs on next quit |
| **Marco's engine** (bucko_clone Python code) | Marco's own existing updater reads `latest.json` from the GitHub Pages feed (Drive fallback) | On start + hourly, as before; swaps files, health-checks, rolls back on failure |

The engine lives in a user-writable folder, so engine updates never need a new app release:
- If an existing Marco install is found (its *Marco Command Center* desktop shortcut), the app uses **that folder** and its Kronos environment.
- Otherwise it unpacks the bundled Marco into `%LOCALAPPDATA%\Marco\engine`.

Python: the app uses the PC's Python if one is installed (same search as *Bucko Clone.bat*, so Kronos keeps working), otherwise the **embeddable Python 3.12 bundled in the app**. The chosen Python is put first on PATH for Marco, so when Marco's updater restarts it via *Bucko Clone.bat* the same Python is used.

## Build (Linux)
```
./scripts/prepare.sh            # latest Marco payload + Windows embeddable Python
npm ci
npx electron-builder --win nsis --x64 --publish never      # needs wine (rcedit)
npx electron-builder --linux AppImage --x64 --publish never
gh release create vX.Y.Z release-out/Marco-Setup.exe release-out/Marco-Setup.exe.blockmap release-out/latest.yml release-out/*.AppImage release-out/latest-linux.yml
```
Bump `version` in package.json for every release; installed apps update to the highest release.

Logs: `%APPDATA%\Marco\logs` (main.log, engine.log). Settings: `%APPDATA%\Marco\settings.json`.
