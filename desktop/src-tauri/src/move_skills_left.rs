/*!
What of skills a move to OpenBot Cloud leaves, read of the OpenBot on this computer before anything
is sent (`move_waiting::SkillsLeft`), Regular's or native's alike.

BOT ADMIN, AS ITS SERVER DECIDES IT. The server offers Bot Admin in an organization its setting
`OPENBOT_TEST_ORGANIZATIONS` names: organization ids, comma-separated, each trimmed, blanks dropped;
unset or blank names none, and `system` is never one. An export runs in this computer's organization
(`move_to_cloud::THIS_COMPUTERS_ORGANIZATION`), so Bot Admin is on in it only when that setting names
it (`bot_admin_on`). With Bot Admin on, an export carries every moved skill's files; with it off, only
the files of a Bot's own skills (`skills.bot_id`). Those of every other skill but the ones OpenBot
ships (`origin` `catalogue`) stay (`files_stay`). A move into native from Regular carries those itself
(`own_skill_files`).
*/

use serde_json::{json, Map, Value};

use crate::move_waiting::SkillsLeft;
use crate::scv1_tables::{literal, plain_person};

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

/// The table skill files are in.
pub const SKILL_FILES: &str = "skill_files";

/// On a record of `own_skill_files`, beside its row: the skill's name, for the person to read. Taken
/// off before the record goes in the bundle (`scv1_tables::WithRegularRows`).
pub const SKILL_NAMED: &str = "skillNamed";

/**
The files of the skills of `person` that belong to no Bot, SKILL.md included, as the bundle's `row`
records with `SKILL_NAMED`, for a move into native: Regular's export leaves them out where Bot Admin
is off, and says nothing of it. Their skills are those an export takes: the person's own, and those
with no owner that OpenBot doesn't ship. Those of a Bot they deleted too, which no export takes: they
are named, not carried (`files_stay_of`). A database without skill files has none; one that can't be
asked, or a row that can't be read, is the error, and nothing moves.
*/
pub fn own_skill_files(
    person: &str,
    ask: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<Vec<Value>, String> {
    if !plain_person(person) {
        return Err("the export names its person oddly".to_owned());
    }
    match ask("select to_regclass('public.skill_files') is not null")?.trim() {
        "t" => {}
        "f" => return Ok(Vec::new()),
        other => return Err(format!("an answer that isn't t or f: {other:?}")),
    }
    // Asked of the row as JSON, `bot_id` is null too on a database from before that column.
    let answer = ask(&format!(
        "select json_build_object('skillId', f.skill_id, 'path', f.path, 'bytes', \
         translate(encode(f.bytes, 'base64'), E'\\n', ''), 'sizeBytes', f.size_bytes, 'createdAt', \
         f.created_at, '{SKILL_NAMED}', coalesce(to_jsonb(s)->>'title', s.id))::text from \
         skill_files f join skills s on s.id = f.skill_id where \
         (to_jsonb(s)->>'bot_id' is null or exists (select 1 from agent_profiles p \
         where p.agent_id = to_jsonb(s)->>'bot_id' and p.deleted_at is not null)) and \
         s.origin <> 'catalogue' and (s.owner_user_id = {} or s.owner_user_id is null) \
         order by f.skill_id, f.path",
        literal(person)
    ))?;
    answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(|line| {
            let odd = || "its database answered a skill file oddly".to_owned();
            let mut row: Map<String, Value> = serde_json::from_str(line).map_err(|_| odd())?;
            let named = row.remove(SKILL_NAMED).ok_or_else(odd)?;
            for (name, as_kind) in [("bytes", "$bytes"), ("createdAt", "$date")] {
                let text = row
                    .get_mut(name)
                    .filter(|it| it.is_string())
                    .ok_or_else(odd)?;
                *text = json!({ as_kind: text.take() });
            }
            Ok(json!({ "t": "row", "table": SKILL_FILES, "row": row, SKILL_NAMED: named }))
        })
        .collect()
}

/// The line for the person to confirm when the export doesn't have the skill `named` itself, so its
/// files can't go: a Retry would come to the same, so it never ends the move.
pub fn files_stay_of(named: &str) -> String {
    format!("Files of your Skill \"{named}\"")
}

/// Said when the files can't be read: the move ends there, and the earlier OpenBot stays.
pub const FILES_NOT_READ: &str = "OpenBot couldn't read the files of your Skills. Nothing was \
     deleted. Select Retry to try again.";

/// `FILES_NOT_READ`, when that is what ended the move.
pub fn files_refusal(error: &str) -> Option<&'static str> {
    error.contains(FILES_NOT_READ).then_some(FILES_NOT_READ)
}

#[cfg(test)]
pub(crate) mod tests;
