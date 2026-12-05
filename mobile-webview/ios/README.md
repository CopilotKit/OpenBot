# OpenBot Web for iOS

This standalone app opens https://my.open.bot in one WKWebView. The website supplies the menu, screens, account flow and conversation navigation. WebKit handles back and forward swipes.

With Xcode and XcodeGen installed, run the following from this directory:

```sh
xcodegen generate
open OpenBotWeb.xcodeproj
```

Select an iPhone simulator and run the **OpenBotWeb** scheme. For a physical device, select your development team in Signing & Capabilities. The app installs as **OpenBot Web** alongside the tabbed prototype.

To use a local website on the simulator, set the `OPENBOT_WEB_URL` build setting to its address, such as `http://localhost:3010`. The simulator can reach a server running on the Mac at that address.
