//! The image a Claude plan's model service runs on.
//!
//! Both plans sign in natively, with nothing in a container: a Claude plan in `claude_sign_in`,
//! a ChatGPT plan in `chatgpt_sign_in` (OpenAI's Sign in with ChatGPT plan usage). The browser comes
//! back to a loopback listener of Desktop's own, and nothing is pasted.
//!
//! Neither plan picks the Bot: every Bot runs on OpenBot's own engine, whatever the sign-in. A
//! ChatGPT plan runs nothing of its own, because the server reads its Sign in with ChatGPT record
//! and calls OpenAI's Responses API itself (`OPENBOT_CHATGPT_SIGN_IN_FILE`), which is how OpenAI
//! documents the plan token being used. A Claude plan still runs its model service beside the Bot
//! (`crate::ai_connection::CLAUDE_PLAN_SERVICE`).

/**
The published name of the Claude Agent SDK harness image: what a Claude plan's model service runs.

Named for the sign-in it once ran, which no longer needs it: the Claude plan's sign-in is native
(`claude_sign_in`). Install pulls it only for an installation on a Claude plan
(`preparation::PLAN_IMAGES`), and Start pulls it when the plan's service runs.

A NAME, NOT A REFERENCE. This was `openbot-harness-claude-sdk:test`, which is what a development
tree builds: it resolved locally on the machine it was written on and, on a machine that had never
built anything, sent Podman to `docker.io/library/openbot-harness-claude-sdk`. Resolved through the
release's manifest by `crate::deployment::reference`, like every other image.
*/
pub const SIGN_IN_IMAGE: &str = "agent-claude-sdk";

/**
The Compose service a ChatGPT plan ran its own engine in, in earlier releases: the OpenAI Agents SDK
(`agent-openai-agents`). Retired: the server carries a ChatGPT plan's model calls itself.

Named only so Start removes a container of it an earlier release left running
(`stack::remove_retired_containers`). Nothing starts it.
*/
pub const RETIRED_CHATGPT_PLAN_SERVICE: &str = "agent-chatgpt-plan";

/**
Let a redirect OpenBot's page asks Desktop to catch (`sign_in_redirect`) have port 1455.

Refused while Desktop's own ChatGPT plan sign-in is waiting there: a person is approving it. Its
listener prefers 1455 and takes another port when 1455 is held, so a sign-in elsewhere is no
obstacle.
*/
pub(crate) fn make_way_for_sign_in_redirect() -> Result<(), ()> {
    if crate::chatgpt_sign_in::waiting_on(crate::sign_in_redirect::OPENAI_PORT) {
        Err(())
    } else {
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    /// Port 1455 is one port on the whole machine: the tests that bind it take turns.
    pub(crate) static CALLBACK_PORT: std::sync::Mutex<()> = std::sync::Mutex::new(());

    /// A redirect the page asked Desktop to catch waits while Desktop's own ChatGPT sign-in holds
    /// 1455, and has it once that sign-in ends.
    #[test]
    fn a_page_redirect_waits_for_desktops_own_chatgpt_sign_in_on_1455() {
        let _port = CALLBACK_PORT
            .lock()
            .unwrap_or_else(|held| held.into_inner());
        let _ports = crate::test_support::hold_ports();
        let root = crate::test_support::temp_root("chatgpt-sign-in-holds-1455");
        let endpoints = crate::chatgpt_sign_in::Endpoints {
            authorize: "https://auth.example.test/api/accounts/authorize".into(),
            token: "http://127.0.0.1:9/token".into(),
            jwks: "http://127.0.0.1:9/jwks".into(),
            issuer: "https://auth.example.test".into(),
        };
        let url = crate::chatgpt_sign_in::begin_with(&endpoints, &root).unwrap();
        let on_1455 = url.contains("127.0.0.1%3A1455");
        assert_eq!(super::make_way_for_sign_in_redirect().is_err(), on_1455);
        crate::chatgpt_sign_in::cancel();
        assert!(super::make_way_for_sign_in_redirect().is_ok());
        let _ = std::fs::remove_dir_all(&root);
    }
}
