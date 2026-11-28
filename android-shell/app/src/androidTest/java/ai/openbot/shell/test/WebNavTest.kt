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

    /** Opens the drawer with a real tap on the web app's toggle. */
    protected fun openDrawer(moment: String): Boolean {
        if (!check(tapWeb("Show sidebar"), "$moment: no 'Show sidebar' toggle")) return false
        return check(waitForState("overlay=1", 5_000), "$moment: the drawer did not open (the app saw no overlay): ${debugState()}")
    }

    /** The web app's account menu: the avatar at the foot of the drawer's rail, named after the person. */
    protected fun openAccountMenu(moment: String): Boolean {
        if (!drawer(moment)) return false
        sleep(600)
        return check(clickInPage("Sam Rivera"), "$moment: no account button in the drawer")
    }

    /**
     * Clicks the page's own control named `text` (aria-label, or the smallest element whose text starts with
     * it) in the page: on the recording's busy emulator, a tap at a place read a moment earlier missed
     * menus that were still sliding in.
     */
    protected fun clickInPage(text: String, timeoutMs: Long = 8_000): Boolean {
        val deadline = System.currentTimeMillis() + timeoutMs
        do {
            val done = pageString(
                "(function(t){var best=null;var all=document.querySelectorAll('a,button,[role=button],[role=menuitem],[role=link],[role=tab],span,div');" +
                    "for(var i=0;i<all.length;i++){var e=all[i];var s=(e.innerText||'').trim();var al=e.getAttribute('aria-label');" +
                    "if(al===t||s===t||(al&&al.indexOf(t)===0)||s.indexOf(t)===0){var r=e.getBoundingClientRect();if(r.width>0&&r.height>0&&(!best||r.width*r.height<best.a))best={a:r.width*r.height,e:e};}}" +
                    "if(!best)return 'no';var c=best.e.closest('a,button,[role=button],[role=menuitem],[role=link],[role=tab]')||best.e;c.click();return 'yes';})(" +
                    org.json.JSONObject.quote(text) + ")",
            )
            if (done == "yes") return true
            sleep(400)
        } while (System.currentTimeMillis() < deadline)
        note("tour: no '$text' to click")
        return false
    }

    protected fun drawer(moment: String): Boolean {
        clickInPage("Show sidebar")
        return check(waitForState("overlay=1", 6_000), "$moment: the drawer did not open: ${debugState()}")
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
        sleep(600)
        if (!check(clickInPage("Sign out"), "no Sign out in the account menu")) return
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

    /**
     * Is the drawer's damaged title (a grey block over "Conversations", "Bots" missing) the page or
     * the emulator's drawing? The DOM's own headings and boxes, then the same settled screen drawn on
     * a software canvas and with a software layer (test only), against the GPU screenshot.
     */
    @Test
    fun testDrawerTitleRendering() {
        if (!launchSignedIn("drawer-render")) return
        check(waitPageText(homeText, 30_000), "no Home")
        sleep(800)
        for (panel in listOf("Conversations", "Bots")) {
            if (!drawer("render-$panel")) return
            if (panel == "Bots") clickInPage("Bots")
            sleep(2_500)
            screenshot("$panel-1-gpu")
            val dom = pageString(
                "(function(t){var d=document.querySelector('[role=dialog][data-open]');if(!d)return 'no drawer';" +
                    "var hits=Array.prototype.filter.call(d.querySelectorAll('h1,h2,h3,[role=heading]'),function(e){return (e.innerText||'').trim()===t;});" +
                    "return JSON.stringify({headings: hits.length, boxes: hits.map(function(e){var r=e.getBoundingClientRect();var c=getComputedStyle(e);" +
                    "return {top:Math.round(r.top),left:Math.round(r.left),w:Math.round(r.width),h:Math.round(r.height),opacity:c.opacity,visibility:c.visibility,color:c.color};})," +
                    "backdrop: Array.prototype.filter.call(d.querySelectorAll('*'),function(e){var c=getComputedStyle(e);return c.backdropFilter&&c.backdropFilter!=='none';}).length," +
                    "drawerBackdrop: getComputedStyle(d).backdropFilter, overlayBackdrop: (function(){var o=document.querySelector('[data-slot=sheet-overlay]');return o?getComputedStyle(o).backdropFilter:null;})()});})(" +
                    org.json.JSONObject.quote(panel) + ")",
            )
            note("drawer $panel: DOM $dom")
            check(dom.contains("\"headings\":1"), "$panel: the drawer does not have exactly 1 '$panel' heading: $dom")
            val web = find("openbot_webview")
            var view: android.webkit.WebView? = null
            instrumentation.runOnMainSync {
                val activity = androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry.getInstance()
                    .getActivitiesInStage(androidx.test.runner.lifecycle.Stage.RESUMED).firstOrNull()
                fun walk(v: android.view.View) {
                    if (view != null) return
                    if (v is android.webkit.WebView) view = v
                    if (v is android.view.ViewGroup) for (k in 0 until v.childCount) walk(v.getChildAt(k))
                }
                activity?.window?.decorView?.let { walk(it) }
            }
            val wv = view
            if (web != null && wv != null) {
                val file = java.io.File(instrumentation.targetContext.getExternalFilesDir(null), "drawer-$panel-software-canvas.png")
                instrumentation.runOnMainSync {
                    val bitmap = android.graphics.Bitmap.createBitmap(wv.width, wv.height, android.graphics.Bitmap.Config.ARGB_8888)
                    wv.draw(android.graphics.Canvas(bitmap))
                    java.io.FileOutputStream(file).use { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
                }
                shell("cp ${file.absolutePath} $SHOTS/${testName}--$panel-2-software-canvas.png")
                instrumentation.runOnMainSync { wv.setLayerType(android.view.View.LAYER_TYPE_SOFTWARE, null) }
                sleep(2_500)
                screenshot("$panel-3-software-layer")
                instrumentation.runOnMainSync { wv.setLayerType(android.view.View.LAYER_TYPE_NONE, null) }
                sleep(1_000)
            }
            device.pressBack()
            waitForState("overlay=0", 5_000)
            sleep(800)
        }
    }
}
