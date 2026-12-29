# Building, packaging and releasing

## What you get

| System | Installer | Portable (no install) |
|---|---|---|
| Windows 10/11 | `Corridorkey2.0-studio-GUI-<ver>-win-setup.exe` (NSIS, per-user, shows both licences). Optional alternative: `...-win-inno-setup.exe` (Inno Setup, can install Python/Git/FFmpeg for you) | `...-win-portable.exe` (single file), `...-win-x64.zip` |
| macOS | `...-mac-arm64.dmg` (Apple Silicon), `...-mac-x64.dmg` (Intel) | `...-mac-arm64.zip`, `...-mac-x64.zip` |
| Debian / Ubuntu | `...-linux-amd64.deb` (recommends python3, ffmpeg, git) | `...x86_64.AppImage`, `...-linux-x64.tar.gz` |

Local builds: `npm run pack:win`, `npm run pack:mac`, `npm run pack:linux` (each OS builds its own; Windows needs Windows, `.dmg` needs macOS). Output goes to `dist_electron/`.

The app is Electron wrapping the local Node server. On first start the packaged app copies the bundled `engine/` into the user data folder (`%APPDATA%\CorridorKey2Studio` on Windows, `~/.config/CorridorKey2Studio` on Linux) because the Python environment and the 5 GB of weights need a writable place. Renders go to `Documents/CorridorKey Studio Renders`.

## Windows installer: local build

Needs Windows, Node 20+ and [Inno Setup 6.3+](https://jrsoftware.org/isinfo.php) (`winget install JRSoftware.InnoSetup`).

```bat
npm ci
npm run licenses
npm run installer:win
```

This runs `pack:win` (Electron app into `dist_electron\win-unpacked` plus the portable exe), generates `installer\LICENSES_COMBINED.txt` (MIT + Corridor Key licence for the wizard's licence page) and calls `ISCC`. Output: `dist_electron\installer\`.

Silent install for deployment: `Setup.exe /VERYSILENT /SUPPRESSMSGBOXES /TASKS="prereqs"`.

**Never change the `AppId` GUID** in the `.iss` file: Windows uses it to recognise upgrades.

## install.bat

* `install.bat`: source setup. Checks Python 3.10+, Git, FFmpeg and Node 20+, installs missing ones with winget, runs `npm ci`, builds, and creates a desktop shortcut.
* `install.bat /prereq`: only the run-time tools (Python, Git, FFmpeg). The Inno installer calls it when the "Install missing tools" task is ticked.
* `/desktop` also downloads Electron (+100 MB) so `npm run electron` works. `/quiet` skips the final pause.

**Why the old version looked "stuck", and what changed:** it hid all winget output in a log file, so minutes of installing looked like a freeze; `npm ci` silently downloaded the 100 MB Electron binary even though the browser version does not need it; the Python check accepted the Microsoft Store placeholder and Python older than 3.10; and one failed install skipped the remaining checks. Now winget shows its own progress bar, Electron is skipped unless `/desktop` is given, Python must really be 3.10+, and every problem is reported with a fix.

If a step still seems frozen: winget may be showing a Windows permission (UAC) prompt behind the window, or it is waiting on a slow network. Press Ctrl+C to stop, then run `install.bat` again; finished steps are skipped.

## GitHub Actions

| Workflow | Trigger | Does |
|---|---|---|
| `ci.yml` | push to main, pull requests | type-check, 102 tests (real ffmpeg), 14 `install.bat` scenarios, build, a non-blocking Chromium UI smoke test, **copyleft licence guard** |
| `release.yml` | tag `vX.Y.Z` (must equal `package.json` version) or manual run | verify, then builds **every download in the table above** on Windows, macOS and Linux runners, SHA256SUMS, **draft** GitHub release (manual runs only upload artifacts) |
| `dependabot.yml` | weekly | npm and Actions updates |

The workflow sets the package `homepage` to your repository URL automatically (the `.deb` format requires one). Locally, edit the `YOUR-USER` placeholder in `package.json`. The Inno Setup installer is built with `continue-on-error`, so a problem with it can never block a release.

Release steps:

```bash
npm version 2.2.0 --no-git-tag-version   # or edit package.json
git commit -am "Release 2.2.0" && git tag v2.2.0 && git push --follow-tags
```

Then review the draft release on GitHub and publish it.

### Code signing (strongly recommended before public release)

Unsigned Windows installers trigger SmartScreen warnings. Add repository secrets:
* `WIN_CSC_LINK` (base64 of the `.pfx`, or a URL) and `WIN_CSC_KEY_PASSWORD` sign the Electron executables.
* Signing the Inno installer itself needs `SignTool=` in the `.iss` and a signing step; see the Inno Setup help on `SignTool`.
* macOS: set `CSC_LINK`, `CSC_KEY_PASSWORD` plus Apple notarisation variables and remove `CSC_IDENTITY_AUTO_DISCOVERY`.

## What has and has not been tested

Verified in the development sandbox (Linux): type-check, 102 tests, production build, a real `electron-builder` build of the **.deb, AppImage and tar.gz** (package metadata inspected), a launch of the packaged app under a virtual display, and 14 `install.bat` scenarios (tools present/missing, no winget, failed installs, npm/build failures, no GPU, `/prereq`) run through a small batch interpreter (`tests/batch/`).

**Not** verified because there was no Windows or macOS machine: running `install.bat` in real `cmd.exe`, compiling the `.iss`, building the NSIS/portable/zip and `.dmg` targets, and the Windows/macOS jobs of `release.yml`. The batch interpreter checks control flow, not Windows quirks. Run `release.yml` once with "Run workflow" before announcing anything.
