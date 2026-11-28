package ai.openbot.shell.test

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The web-navigation build (BuildConfig.NAVIGATION "web"): no tab bar; the web app keeps its own
 * sidebar drawer and real history. Against this branch's web build over mock stack A.
 */
@RunWith(AndroidJUnit4::class)
open class WebNavTest : ShellTestBase() {
    @Before
    fun onlyTheWebNavigationBuild() {
        assumeTrue("this build has the tab bar (BuildConfig.NAVIGATION tabs)", webNavigation)
    }

    protected val homeText = "Start a conversation"

    protected fun openDrawer(moment: String): Boolean {
        if (!check(tapWeb("Show sidebar"), "$moment: no 'Show sidebar' toggle")) return false
        return check(waitForState("overlay=1", 5_000), "$moment: the drawer did not open (the app saw no overlay): ${debugState()}")
    }

    /** The web app's account button: "Account" in the phone app, else the person's name at the strip's foot. */
    protected fun openAccountMenu(moment: String): Boolean {
        if (tapWeb("Account", 3_000)) return true
        if (!openDrawer(moment)) return false
        sleep(600)
        return check(tapWeb("Sam Rivera", 5_000), "$moment: no account button in the drawer")
    }

    @Test
    fun testSignInToTheWebAppsOwnNavigation() {
        launch(MOCK_A, "web-nav")
        check(waitFor("sign_in_button", 20_000) != null, "no native first screen")
        screenshot("1-first-screen")
        if (!check(signInThroughCustomTab("web-nav", shots = false), "signing in did not reach the web app")) return
        check(waitPageText(homeText, 30_000), "no Home")
        sleep(1_000)
        check(!exists("bottom_nav"), "the native tab bar shows in the web-navigation build")
        checkEquals("web", pageString("document.documentElement.getAttribute('data-native-shell-navigation')"), "the page's navigation mode")
        checkEquals("android", pageString("document.documentElement.getAttribute('data-native-shell')"), "the page's shell mark")
        check(pageString("JSON.stringify(window.__OPENBOT_NATIVE_SHELL__)").contains("\"navigation\":\"web\""), "the marker does not say navigation web")
        check(webRect("Show sidebar") != null, "the web app's sidebar toggle is not on Home")
        screenshot("2-home")
    }

    // The drawer, a conversation from it, the keyboard there, system Back through real history.
    @Test
    fun testDrawerConversationAndBack() {
        if (!launchSignedIn("drawer")) return
        check(waitPageText(homeText, 30_000), "no Home")
        sleep(1_000)
        if (!openDrawer("drawer")) return
        sleep(800)
        screenshot("1-drawer")
        // Back with the drawer open closes the drawer and stays on the page.
        device.pressBack()
        check(waitForState("overlay=0", 5_000), "Back did not close the drawer: ${debugState()}")
        check(device.currentPackageName == pkg, "Back with the drawer open left the app")
        check(pageText().contains(homeText), "Back with the drawer open left Home")
        if (!openDrawer("drawer-2")) return
        sleep(600)
        check(tapWeb("Quarterly forecast"), "no 'Quarterly forecast' in the drawer")
        check(waitForState("path=/channel", 15_000), "the conversation did not open: ${debugState()}")
        check(waitForState("overlay=0", 5_000), "the drawer stayed open over the conversation")
        sleep(1_000)
        check(!keyboardShown(), "opening a conversation raised the keyboard")
        screenshot("2-conversation")
        // The keyboard: the message box and Send above it, the web view ends at its top.
        waitComposerRect(10_000)?.let { tapComposer(it) }
        if (check(waitKeyboard(true, 8_000), "no keyboard for the message box")) {
            sleep(1_000)
            val web = bounds(find("openbot_webview"))
            val box = composerRect()
            val send = webRect("Send message")
            note("keyboard up: web view $web, box $box, send $send")
            if (web != null) {
                check(box != null && box.bottom <= web.bottom + 1, "the message box is behind the keyboard ($box, web view $web)")
                check(send == null || send.bottom <= web.bottom + 1, "Send is behind the keyboard ($send, web view $web)")
            }
            screenshot("3-keyboard-up")
            device.pressBack()
            check(waitKeyboard(false, 5_000), "Back did not close the keyboard first")
            check(waitForState("path=/channel", 2_000), "the first Back navigated instead of closing the keyboard")
        }
        device.pressBack()
        check(waitPageText(homeText, 10_000), "system Back did not return to Home through the history: ${debugState()}")
        check(device.currentPackageName == pkg, "system Back left the app")
        screenshot("4-back-to-home")
    }

    @Test
    fun testBackAtTheFirstPageLeaves() {
        if (!launchSignedIn("first-page")) return
        check(waitPageText(homeText, 30_000), "no Home")
        sleep(1_500)
        device.pressBack()
        sleep(2_000)
        check(device.currentPackageName != pkg, "Back at the first page stayed in the app: ${debugState()}")
    }

    @Test
    fun testSignOutAndRelaunch() {
        if (!launchSignedIn("sign-out")) return
        check(waitPageText(homeText, 30_000), "no Home")
        sleep(800)
        if (!openAccountMenu("sign-out")) return
        sleep(800)
        screenshot("1-account-menu")
        if (!check(tapWeb("Sign out"), "no Sign out in the account menu")) return
        check(waitFor("sign_in_button", 20_000) != null, "Sign out did not return to the native first screen: ${debugState()}")
        screenshot("2-first-screen")
        if (!check(signInThroughCustomTab("again", shots = false), "signing in again did not reach the web app")) return
        check(waitPageText(homeText, 30_000), "no Home after signing in again")
    }

    @Test
    fun testSignOutAndRelaunch_2_relaunch() {
        launch(MOCK_A, "relaunch", reset = false)
        check(waitForTab(Tab.HOME, 25_000) != null, "the relaunch did not stay signed in: ${debugState()}")
        check(waitPageText(homeText, 25_000), "no Home after the relaunch")
        check(!exists("bottom_nav"), "the native tab bar shows after the relaunch")
        screenshot("relaunched")
    }

    // The lock screen, for real: this build's OpenBot does not answer.
    @Test
    fun testLockScreen() {
        launch("http://127.0.0.1:8799", "lock")
        waitFor("sign_in_button", 20_000)?.click()
        check(waitFor("offline_lock", 30_000) != null, "no lock screen when OpenBot does not answer")
        checkEquals("Try again", find("retry_button")?.text, "Try again")
        screenshot("lock")
    }
}
