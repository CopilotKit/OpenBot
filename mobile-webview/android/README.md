# OpenBot Web for Android

This standalone app opens https://my.open.bot in one Android WebView. The website supplies the menu, screens, account flow and conversation navigation. Android Back follows web history and exits the activity at the first page.

Install Android SDK 36 and a JDK supported by Gradle 9.6. From this directory, with an emulator running or a device connected, run:

```sh
./gradlew :app:installDebug
adb shell am start -n ai.openbot.ataicodex.webview/ai.openbot.webview.WebActivity
```

For a local website, forward its port and set the launch URL when building:

```sh
adb reverse tcp:3010 tcp:3010
./gradlew :app:installDebug -PopenBotWebUrl=http://localhost:3010
```

The debug build allows HTTP for loopback addresses. The app installs as **OpenBot Web** alongside the tabbed prototype.
