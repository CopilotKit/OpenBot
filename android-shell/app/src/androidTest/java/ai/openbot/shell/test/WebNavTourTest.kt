package ai.openbot.shell.test

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A paced tour of the web-navigation build against mock stack A, for the video workflow's recording:
 * sign-in, Home, the drawer, Conversations, a conversation, typing, the drawer, Bots, a Bot,
 * Settings, sign out.
 */
@RunWith(AndroidJUnit4::class)
class WebNavTourTest : WebNavTest() {
    private fun pause(ms: Long = 1_000) = sleep(ms)

    /**
     * Clicks the page's own control named `text` (aria-label, or the smallest element whose text starts with
     * it) in the page: on the recording's busy emulator, a tap at a place read a moment earlier missed
     * menus that were still sliding in.
     */
    private fun clickInPage(text: String, timeoutMs: Long = 8_000): Boolean {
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

    private fun drawer(moment: String): Boolean {
        clickInPage("Show sidebar")
        return check(waitForState("overlay=1", 6_000), "$moment: the drawer did not open: ${debugState()}")
    }

    @Test
    fun testWebNavTour() {
        mark("start")
        try {
            tour()
        } finally {
            mark("end")
        }
    }

    private fun tour() {
        step("launch")
        launch(MOCK_A, "tour")
        check(waitFor("sign_in_button", 20_000) != null, "tour: no Sign in button")
        pause(800)
        step("sign in")
        if (!check(signInThroughCustomTab("tour", shots = false, paceMs = 700), "tour: signing in did not reach the web app")) return
        check(waitPageText(homeText, 30_000), "tour: no Home")
        pause(1_200)
        screenshot("1-home")

        step("drawer, Conversations, a conversation")
        if (!drawer("tour")) return
        pause(1_400)
        screenshot("2-drawer-chats")
        clickInPage("Quarterly forecast")
        waitForState("path=/channel", 15_000)
        pause(1_400)
        screenshot("4-conversation")

        step("typing")
        waitComposerRect(10_000)?.let { tapComposer(it) }
        if (!waitKeyboard(true, 4_000)) composerRect()?.let { tapComposer(it) }
        if (waitKeyboard(true, 4_000)) {
            pause(400)
            shell("input text Thanks%sthat%shelps")
            pause(1_200)
            screenshot("5-keyboard-up")
            device.pressBack()
            waitKeyboard(false, 4_000)
        }
        pause(600)

        step("drawer, Bots, a Bot")
        if (!drawer("tour-bots")) return
        pause(600)
        clickInPage("Bots")
        pause(1_500)
        screenshot("3-drawer-bots")
        clickInPage("Research Bot")
        waitForState("overlay=0", 8_000)
        pause(1_600)

        step("Settings")
        if (drawer("tour-settings")) {
            pause(600)
            clickInPage("Sam Rivera")
            pause(1_000)
            clickInPage("Settings")
            waitForState("path=/settings", 10_000)
            pause(1_600)
            screenshot("6-settings")
        }

        step("sign out")
        // Back through the real history to a page with the sidebar, then its account menu.
        device.pressBack()
        pause(1_200)
        if (drawer("tour-sign-out")) {
            pause(600)
            clickInPage("Sam Rivera")
            pause(1_000)
            check(clickInPage("Sign out"), "tour: no Sign out")
            check(waitFor("sign_in_button", 15_000) != null, "tour: Sign out did not return to the native first screen")
        }
        pause(1_500)
        endStep()
    }
}
