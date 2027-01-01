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

/// The table a Bot's skills are on record in.
pub const GRANTS: &str = "plugin_grants";

/// The kind of a `GRANTS` row that says a Bot has one of OpenBot's own skills switched off. Only a move
/// into native on this computer writes it: no other import knows the kind.
pub const SKILL_OFF: &str = "skill-off";

/// On a record of `shipped_skills` that can't go: the line that says so to the person instead.
pub const STAYS: &str = "stays";

/// On every record of `shipped_skills`, beside its row: the Bot's name (`named`), and whether it is the
/// person's own (`own`) or has no owner. Taken off before the record goes in the bundle.
pub const OF_BOT: &str = "ofBot";

/// The skills OpenBot ships for the personal OpenBot, those this release's Self-Contained has.
const SHIPPED: &str = include_str!("../../../examples/personal/skills.yaml");

fn shipped_here(slug: &str) -> bool {
    SHIPPED
        .lines()
        .filter_map(|line| line.trim().strip_prefix("- slug: "))
        .any(|here| here.trim() == slug)
}

/// One Bot, as `shipped_skills` asks for it.
#[derive(serde::Deserialize)]
struct BotsSkills {
    bot: String,
    named: String,
    own: bool,
    given: bool,
    grants: Vec<ShippedGrant>,
    off: Vec<String>,
}

#[derive(serde::Deserialize)]
struct ShippedGrant {
    slug: String,
    titled: String,
    by: Option<String>,
    #[serde(rename = "as")]
    given_as: Option<String>,
}

/**
Which of OpenBot's own skills each Bot of `person` has, as the bundle's `row` records of `GRANTS`,
for a move into native: Regular's export leaves them out where Bot Admin is off, and the import takes
a moved Bot's skills to be all it had. Exactly those on record. One the person switched off goes as
a row that says so (`SKILL_OFF`), because the Bot it lands on may be set up with it already. A line
for the person instead (`STAYS`) for a skill this OpenBot no longer ships, and for a Bot the server
never gave its skills to (`personal_skills_given:`): nobody decided on its skills, so none is said to
be off. A database that can't be asked, or an answer that can't be read, is the error, and nothing
moves.
*/
pub fn shipped_skills(
    person: &str,
    ask: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<Vec<Value>, String> {
    if !plain_person(person) {
        return Err("the export names its person oddly".to_owned());
    }
    let answer = ask(&format!(
        "select json_build_object('bot', a.id, 'named', a.name, 'own', \
         p.owner_user_id is not null, 'given', exists (select 1 from \
         enterprise_settings e where e.key = 'personal_skills_given:' || a.id), 'grants', \
         coalesce((select json_agg(json_build_object('slug', s.slug, 'titled', s.title, 'by', \
         g.granted_by, 'as', to_jsonb(g)->>'granted_as') order by s.slug) from plugin_grants g \
         join skills s on s.slug = g.ref where g.kind = 'skill' and g.agent_id = a.id and \
         s.origin = 'catalogue'), '[]'::json), 'off', coalesce((select json_agg(s.slug order by \
         s.slug) from skills s where s.origin = 'catalogue' and not exists (select 1 from \
         plugin_grants g where g.kind = 'skill' and g.ref = s.slug and g.agent_id = a.id)), \
         '[]'::json))::text from agents a join agent_profiles p on \
         p.agent_id = a.id where p.deleted_at is null and (p.owner_user_id = {} or \
         p.owner_user_id is null) order by a.id",
        literal(person)
    ))?;
    let mut records = Vec::new();
    for line in answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
    {
        let bot: BotsSkills = serde_json::from_str(line)
            .map_err(|_| "its database answered a Bot's skills oddly".to_owned())?;
        let of_bot = json!({ "named": bot.named, "own": bot.own });
        let stays = |line: String| json!({ "t": "row", "table": GRANTS, "row": { "agentId": bot.bot }, OF_BOT: of_bot, STAYS: line });
        if !bot.given {
            records.push(stays(skills_unknown_of(&bot.named)));
        }
        for grant in &bot.grants {
            records.push(if shipped_here(&grant.slug) {
                json!({ "t": "row", "table": GRANTS, OF_BOT: of_bot, "row": { "kind": "skill", "ref": grant.slug,
                    "agentId": bot.bot, "grantedBy": grant.by, "grantedAs": grant.given_as } })
            } else {
                stays(not_shipped_here(&grant.titled, &bot.named))
            });
        }
        for slug in bot
            .off
            .iter()
            .filter(|slug| bot.given && shipped_here(slug))
        {
            records.push(json!({ "t": "row", "table": GRANTS, OF_BOT: of_bot,
                "row": { "kind": SKILL_OFF, "ref": slug, "agentId": bot.bot } }));
        }
    }
    Ok(records)
}

/// The kind of a `GRANTS` row that says one of `DEFAULT_APPS` is switched off, for every Bot. Only a
/// move into native on this computer writes it, as `SKILL_OFF`.
pub const APP_OFF: &str = "app-off";

/// The apps every OpenBot switches on by itself, once.
const DEFAULT_APPS: [&str; 3] = ["exa", "firecrawl", "parallel"];

/// What `apps_off` asks for.
#[derive(serde::Deserialize)]
struct AppsThere {
    bots: Vec<String>,
    given: Vec<String>,
    there: Vec<String>,
}

/**
The default apps the person switched off, as the bundle's `row` records of `GRANTS`, for a move into
native, which switches each on by itself. Off is one the server wrote down as switched on once
(`personal_default_apps`, in the first organization, whose names are stored as they are) and that isn't
there any more; one it never wrote down says nothing. The row names a Bot, so `OF_BOT` has those it may
name, the person's Assistant first: the first the export carries is taken as the record goes in the
bundle. A database that can't be asked, or a list that can't be read, is the error, and nothing moves.
*/
pub fn apps_off(
    person: &str,
    ask: &mut dyn FnMut(&str) -> Result<String, String>,
) -> Result<Vec<Value>, String> {
    if !plain_person(person) {
        return Err("the export names its person oddly".to_owned());
    }
    let answer = ask(&format!(
        "select json_build_object('bots', coalesce((select json_agg(a.id order by \
         a.id <> 'personal-assistant', p.owner_user_id is null, a.id) from agents a join \
         agent_profiles p on p.agent_id = a.id where p.deleted_at is null and \
         (p.owner_user_id = {} or p.owner_user_id is null)), '[]'::json), 'given', case when \
         exists (select 1 from enterprise_settings where key = 'personal_default_apps') then \
         (select value->'value' from enterprise_settings where key = 'personal_default_apps') \
         else '[]'::jsonb end, 'there', coalesce((select json_agg(id) from mcp_servers), \
         '[]'::json))::text",
        literal(person)
    ))?;
    let apps: AppsThere = serde_json::from_str(answer.trim())
        .map_err(|_| "its database answered the default apps oddly".to_owned())?;
    let has = |list: &[String], app: &str| list.iter().any(|it| it == app);
    Ok(DEFAULT_APPS
        .into_iter()
        .filter(|app| has(&apps.given, app) && !has(&apps.there, app))
        .map(|app| {
            json!({ "t": "row", "table": GRANTS, OF_BOT: apps.bots,
                "row": { "kind": APP_OFF, "ref": app } })
        })
        .collect())
}

/// The line for a Bot whose skills nobody decided on: it comes with those on record and no others.
pub fn skills_unknown_of(bot: &str) -> String {
    format!("Which of OpenBot's Skills \"{bot}\" uses. Check its Skills after the move")
}

/// The line for the Bots with no owner that the export doesn't have, `count` of them.
pub fn unowned_bots_stay(count: usize) -> String {
    format!("Bots without an owner: {count}")
}

/// The line for a skill of OpenBot's that a Bot had and this OpenBot doesn't ship any more.
pub fn not_shipped_here(skill: &str, bot: &str) -> String {
    format!("OpenBot's Skill \"{skill}\" on \"{bot}\", which OpenBot no longer includes")
}

/// Said when the files can't be read: the move ends there, and the earlier OpenBot stays.
pub const FILES_NOT_READ: &str = "OpenBot couldn't read the files of your Skills. Nothing was \
     deleted. Select Retry to try again.";

/// The same, for the skills its Bots have.
pub const GRANTS_NOT_READ: &str = "OpenBot couldn't read which Skills your Bots have. Nothing was \
     deleted. Select Retry to try again.";

/// The same, for the default apps that are switched off.
pub const APPS_NOT_READ: &str = "OpenBot couldn't read which web search apps you switched off. \
     Nothing was deleted. Select Retry to try again.";

/// Which of them ended the move, when one did.
pub fn skills_refusal(error: &str) -> Option<&'static str> {
    [FILES_NOT_READ, GRANTS_NOT_READ, APPS_NOT_READ]
        .into_iter()
        .find(|said| error.contains(said))
}

#[cfg(test)]
pub(crate) mod tests;
