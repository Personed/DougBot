<!-- install -->
## Installing

**macOS** (`universal.dmg`, Apple silicon and Intel): open it and drag TALOS to Applications. The app is signed and notarized by Apple, so it opens like any other. It brings its own server ("Run TALOS on this computer"): no Docker or terminal needed.

**Windows** (`x64-setup.exe`, or `arm64-setup.exe` on an ARM computer): the installer isn't signed by Microsoft yet, so the first open asks once. If your browser asks, choose **Keep**. When **Windows protected your PC** shows up, click **More info**, then **Run anyway**.

**Linux**: `sudo apt install ./TALOS_{{version}}_amd64.deb` (`_arm64.deb` on an ARM computer).

After that the app updates by itself. Every step, with pictures: https://talos.app/download.
