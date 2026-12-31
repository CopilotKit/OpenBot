/*!
What of skills a move to OpenBot Cloud leaves, read of the OpenBot on this computer before anything
is sent (`move_waiting::SkillsLeft`), Regular's or native's alike.

BOT ADMIN, AS ITS SERVER DECIDES IT. The server offers Bot Admin in an organization its setting
`OPENBOT_TEST_ORGANIZATIONS` names: organization ids, comma-separated, each trimmed, blanks dropped;
unset or blank names none, and `system` is never one. An export runs in this computer's organization
(`move_to_cloud::THIS_COMPUTERS_ORGANIZATION`), so Bot Admin is on in it only when that setting names
it (`bot_admin_on`). With Bot Admin on, an export carries every moved skill's files; with it off, only
the files of a Bot's own skills (`skills.bot_id`). Those of every other skill but the ones OpenBot
ships (`origin` `catalogue`) stay (`files_stay`).
*/

use crate::move_waiting::SkillsLeft;

/// The server setting that names the organizations Bot Admin is offered in.
pub const BOT_ADMIN_ORGANIZATIONS: &str = "OPENBOT_TEST_ORGANIZATIONS";

/// Whether a server whose `OPENBOT_TEST_ORGANIZATIONS` is `setting` offers Bot Admin in
/// `organization`.
pub fn bot_admin_on(setting: Option<&str>, organization: &str) -> bool {
    organization != "system"
        && setting
            .unwrap_or_default()
            .split(',')
            .map(str::trim)
            .any(|named| !named.is_empty() && named == organization)
}

/// Whether the database has the column `skills.bot_id`: one from before it has no Bot's own skills.
const SKILLS_HAVE_BOTS: &str = "select count(*) from information_schema.columns \
     where table_schema = 'public' and table_name = 'skills' and column_name = 'bot_id'";

/// Whether any skill that belongs to no Bot and isn't one OpenBot ships keeps a file besides its
/// SKILL.md, on a database with `skills.bot_id`.
const SKILL_FILES_OUTSIDE_BOTS: &str = "select exists (select 1 from skill_files f \
     join skills s on s.id = f.skill_id where s.bot_id is null and s.origin <> 'catalogue' \
     and f.path <> 'SKILL.md')";

/// The same, on a database from before `skills.bot_id`, where no skill belongs to a Bot.
const SKILL_FILES_OF_ANY_SKILL: &str = "select exists (select 1 from skill_files f \
     join skills s on s.id = f.skill_id where s.origin <> 'catalogue' and f.path <> 'SKILL.md')";

/// Whether the database `ask` answers (read only, one value as text) keeps files of skills that
/// belong to no Bot. A database without skill files keeps none.
pub fn files_outside_bots(
    ask: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<bool, String> {
    if ask("select to_regclass('public.skill_files') is not null")?.trim() != "t" {
        return Ok(false);
    }
    let query = if ask(SKILLS_HAVE_BOTS)?.trim() == "0" {
        SKILL_FILES_OF_ANY_SKILL
    } else {
        SKILL_FILES_OUTSIDE_BOTS
    };
    match ask(query)?.trim() {
        "t" => Ok(true),
        "f" => Ok(false),
        other => Err(format!("an answer that isn't t or f: {other:?}")),
    }
}

/**
What of skills the move leaves: `source_removed` as its removal decides it; files that stay where
Bot Admin is off in `organization`, by the server's `setting` (`bot_admin_on`), and the database
keeps any (`files_outside_bots`). A setting that couldn't be read, or a database that couldn't be
asked, is the error: the move ends there, before anything is held or sent.
*/
pub fn skills_left(
    source_removed: bool,
    setting: Result<Option<String>, String>,
    organization: &str,
    ask: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<SkillsLeft, String> {
    let setting =
        setting.map_err(|detail| format!("whether Bot Admin is on couldn't be read: {detail}"))?;
    let files_stay = !bot_admin_on(setting.as_deref(), organization)
        && files_outside_bots(ask)
            .map_err(|detail| format!("whether skill files stay couldn't be read: {detail}"))?;
    Ok(SkillsLeft {
        source_removed,
        files_stay,
    })
}

#[cfg(test)]
pub(crate) mod tests;
