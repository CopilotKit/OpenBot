/*!
What the earlier OpenBot's local Platform holds that a move doesn't carry, asked of its own database,
read only: how many Skills were learned or made there since 0.18 (`Skills`), how much of its Skills
goes with it (`Deleted`), the Skills learned before 0.18 that are in use (`Learned`), and any table
the move doesn't know (`Found::unknown`).

It goes by the tables, never by a version's name. The move's export asks Platform for the Skills it
learned the way it did before 0.18; those are in other tables, and don't count here. Counted in the
database because the project's key can't: its list leaves out the Skills founded on a Recording, and
says nothing of it.

What can't be read is Err, never none.
*/
use std::collections::{BTreeMap, BTreeSet};

use crate::move_waiting::{LeftOut, LeftOutKind, SkillsLeftOut};
use crate::scv1_learning::SHARED_CONTAINER;
use crate::scv1_tables::{literal, DATABASES_QUERY};

/// Asks one of the databases of Platform's server (its name, then the question), read only, for its
/// answer, a row a line.
pub type Ask<'a> = &'a mut dyn FnMut(&str, &str) -> Result<String, String>;

/// The tables of Platform's own schema (`cpki`), over 0.16.0-rc.5 to 1.1.0.
const TABLES: &str = include_str!("platform_tables.txt");

/// The schemas whose tables hold only how work is run: Learning's queue, and which changes to the
/// database ran.
const RUNS_WORK: &[&str] = &["learning_queue", "graphile_migrate"];

/// Every table of a database that has Platform's schema, `schema.table=true` when it holds a row;
/// nothing for any other database.
pub const TABLES_QUERY: &str =
    "select n.nspname || '.' || t.relname || '=' || (xpath('/row/c/text()', query_to_xml(format(\
     'select exists(select from %I.%I) as c', n.nspname, t.relname), false, true, '')))[1]::text \
     from pg_catalog.pg_class t join pg_catalog.pg_namespace n on n.oid = t.relnamespace where \
     to_regnamespace('cpki') is not null and t.relkind in ('r', 'p', 'f') and not \
     t.relispartition and n.nspname <> 'information_schema' and n.nspname !~ '^pg_' order by 1";

/// The Skills and what was made of them, but for `project_workflows`, which names each.
const OF_SKILLS: &[&str] = &[
    "project_skill_documents",
    "project_recordings",
    "skill_doc_batches",
    "skill_doc_checkpoints",
];

/// Said on the list of what stays.
const SUGGESTED: &str = "Skills your Bots suggested in Platform, not accepted";
const RECORDINGS: &str = "Recordings in Platform";
const EVALS: &str = "Tests of your Bots in Platform";
const CHANNELS: &str = "Channels and their setup in Platform";
const CONVERSATIONS: &str = "Conversations in Platform that aren't from OpenBot";
const NOTES: &str = "Notes on Recordings in Platform";
const SPACES: &str = "Learning spaces made in Platform";
const OTHER: &str = "Other data in Platform";
/// Said when a memory stays (`memory_stays`). No number, and nothing of what it says.
pub const MEMORIES: &str = "Memories in Platform";

/// The tables a row in any of which is `CHANNELS`.
const OF_CHANNELS: &[&str] = &[
    "channels",
    "channel_adapter_configs",
    "channel_adapter_credentials",
];

/// The tables a row in any of which is `OTHER`.
const OF_OTHER: &str =
    "agent_access agent_assignments agent_grants agent_packages agent_share_members \
     agent_tasks agents channel_conversation_threads channel_files channel_inbound_deliveries \
     channel_inbound_events channel_kv channel_provider_conversations \
     channel_provider_installations channel_provider_messages connections conversation_agents \
     conversation_members conversation_messages conversation_threads conversations \
     delivery_bindings directory_group_members directory_groups directory_identities \
     directory_identity_providers directory_people directory_removals directory_scim_tokens \
     directory_scim_users end_user_agent_consents end_user_agent_preferences \
     end_user_consent_defaults end_user_declined_defaults end_user_notification_routes \
     end_user_preferences file_contents files learning_agent_assignment_sets \
     learning_agent_assignments learning_personal_space_open_skills learning_personal_spaces \
     learning_project_release_destinations learning_release_destinations \
     learning_thread_assignments memory_sources policy_action_boundaries \
     policy_approval_preferences policy_approval_rules policy_capability_rules \
     policy_connection_approvals policy_network_rules policy_settings push_devices \
     schedule_check_in_people schedule_check_in_pings schedule_check_in_runs \
     schedule_check_in_settings schedule_check_in_suggestions schedule_responsibilities \
     schedule_responsibility_events schedule_responsibility_runs \
     schedule_responsibility_source_bindings schedule_responsibility_triggers \
     schedule_routine_runs schedule_routines skill_tools skills tool_servers \
     ui_component_functions ui_component_sources ui_component_withholdings ui_components \
     vault_project_settings vault_secrets voice_sessions workflow_discovery_dismissals \
     workflow_insight_tool_reviews workflow_occurrence_reviews";

/// The project OpenBot's setup makes, by its slug: one live project of an organization has it.
const OPENBOTS_PROJECT: &str =
    "(select p.id from cpki.projects p where p.slug = 'local-app' and p.deleted_at is null)";

/// How many Skills Platform shows: those accepted, the ones from a Recording among them, and those
/// only suggested. Merged, withdrawn and dismissed ones aren't counted.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Skills {
    pub accepted: u64,
    pub suggested: u64,
}

/// An edit to a Skill in Redis (`platform_writers::edits`): the Skill (`organization:project:id`)
/// and the edit's own id.
#[derive(Clone, PartialEq, Eq)]
pub struct Edit {
    pub skill: String,
    pub id: String,
}

/// How much of its Skills no move carries, and the removal deletes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Deleted {
    /// Suggestions nobody decided on.
    pub waiting: u64,
    /// Suggestions someone rejected or dismissed.
    pub rejected: u64,
    /// Versions of learned Skills since replaced, and the last of each one removed.
    pub old_versions: u64,
}

/// A Skill learned before 0.18 and in use, by the container it is in. Its name and its container's
/// can say who someone is: never logged.
#[derive(Clone)]
struct Learned {
    container: String,
    name: String,
}

/// What someone made in Platform themselves, as far as its own database can tell.
#[derive(Clone, Default)]
struct Made {
    /// A note on a Recording.
    notes: bool,
    /// A Learning space with an id OpenBot doesn't give, or in another project.
    spaces: bool,
    /// Settings of Learning other than the ones set for a project by default.
    settings: bool,
    /// A conversation in another project.
    elsewhere: bool,
    /// Each conversation imported into OpenBot's project, by the ids it has.
    imported: Vec<Vec<String>>,
}

/// A memory Platform holds, never what it says.
#[derive(Clone)]
pub struct Memory {
    id: String,
    /// Whose it is. None: a whole project's.
    whose: Option<String>,
}

/// OpenBot's own row for a memory Platform holds (`OWN_MEMORIES_QUERY`), never what it says.
#[derive(Clone, serde::Deserialize)]
pub struct OwnMemory {
    id: String,
    in_platform: String,
    whose: String,
    /// The person deleted it.
    deleted: bool,
}

/// OpenBot's own database asked for each `OwnMemory`, all in one answer: one cut short isn't JSON.
/// Not every version has the column.
pub const OWN_MEMORIES_QUERY: &str =
    "select coalesce(json_agg(json_build_object('id', m.id, 'in_platform', to_jsonb(m) ->> \
     'intelligence_memory_id', 'whose', m.owner_user_id, 'deleted', m.deleted_at is not null)), \
     '[]')::text from personal_memories m where to_jsonb(m) ->> 'intelligence_memory_id' is not null";

/// The answer to `OWN_MEMORIES_QUERY`.
pub fn own_memories(answer: &str) -> Result<Vec<OwnMemory>, String> {
    serde_json::from_str(answer.trim())
        .map_err(|_| "OpenBot's own list of memories can't be read".to_owned())
}

/**
Whether any memory in Platform (`there`) stays behind when `person` moves with the memories whose
ids are `went`. Told by id alone: one came along when it is the person's own and either OpenBot's
row for it (`own`) went, or the export wrote it as a row of its own (`intelligence-<id>`). One the
person deleted in OpenBot doesn't stay. A project's memory and one of anybody else always do.
*/
pub fn memory_stays(
    there: &[Memory],
    own: &[OwnMemory],
    went: &std::collections::HashSet<String>,
    person: &str,
) -> bool {
    !there.iter().all(|memory| {
        memory.whose.as_deref() == Some(person)
            && (went.contains(&format!("intelligence-{}", memory.id))
                || own.iter().any(|row| {
                    row.in_platform == memory.id
                        && row.whose == person
                        && (row.deleted || went.contains(&row.id))
                }))
    })
}

/// Platform's database as it was asked.
#[derive(Clone)]
pub struct Found {
    database: String,
    /// Each table of its own schema, with whether it holds a row.
    tables: BTreeMap<String, bool>,
    /// Each table with rows that the move doesn't know.
    pub unknown: Vec<String>,
    pub skills: Skills,
    /// None: it can't be counted.
    deleted: Option<Deleted>,
    /// None: it can't be read.
    learned: Option<Vec<Learned>>,
    /// None: it can't be read.
    made: Option<Made>,
}

/// Numbers only, for the log.
impl std::fmt::Debug for Found {
    fn fmt(&self, to: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            to,
            "{} tables, {} unknown with rows, {} Skills accepted, {} suggested",
            self.tables.len(),
            self.unknown.len(),
            self.skills.accepted,
            self.skills.suggested
        )
    }
}

impl Found {
    fn has(&self, table: &str) -> bool {
        self.tables.contains_key(table)
    }

    fn holds(&self, table: &str) -> bool {
        self.tables.get(table) == Some(&true)
    }

    /// Whether nothing of a person's is left out here without them being told: no table the move
    /// doesn't know holds a row, and no accepted Skill stays. What else stays is named (`stays`).
    pub fn nothing_untold(&self) -> bool {
        self.unknown.is_empty() && self.skills.accepted == 0
    }

    /// What stays in the earlier OpenBot and goes with it, a line each, for the person to confirm.
    pub fn stays(&self) -> Vec<String> {
        let mut stays = Vec::new();
        if self.skills.suggested > 0 {
            stays.push(format!("{SUGGESTED}: {}", self.skills.suggested));
        }
        if self.recordings() {
            stays.push(RECORDINGS.to_owned());
        }
        if self.bot_tests() {
            stays.push(EVALS.to_owned());
        }
        stays
    }

    /// Whether it has Recordings.
    pub fn recordings(&self) -> bool {
        self.holds("trajectories") || self.holds("project_recordings")
    }

    /// The memories Platform still shows, without those that say nothing, all in one answer: one cut
    /// short isn't JSON. None without a row of them. What can't be read is Err, never none.
    pub fn memories(&self, ask: Ask) -> Result<Vec<Memory>, String> {
        if !self.holds("memories") {
            return Ok(Vec::new());
        }
        let answer = ask(
            &self.database,
            "select coalesce(json_agg(json_build_array(m.id::text, m.scope, m.user_id)), \
             '[]')::text from cpki.memories m where m.invalidated_at is null and m.content ~ \
             '[^[:space:]]'",
        )?;
        let all: Vec<(String, String, Option<String>)> = serde_json::from_str(answer.trim())
            .map_err(|_| "the memories in it can't be read".to_owned())?;
        Ok(all
            .into_iter()
            .map(|(id, scope, whose)| Memory {
                id,
                whose: whose.filter(|_| scope == "user"),
            })
            .collect())
    }

    /// Whether it has tests of Bots.
    pub fn bot_tests(&self) -> bool {
        self.holds("project_eval_cases")
    }

    /**
    What someone made in Platform themselves and no move carries, a line each, for the person to
    confirm. `openbots`: the ids of the conversations OpenBot knows, asked only when there are
    imported ones; one it doesn't know isn't from OpenBot. None: not known, as when either can't be
    read.
    */
    pub fn made_there(
        &self,
        openbots: impl FnOnce() -> Result<BTreeSet<String>, String>,
    ) -> Option<Vec<String>> {
        let made = self.made.as_ref()?;
        let conversations = made.elsewhere
            || !made.imported.is_empty() && {
                let known = openbots()
                    .map_err(|detail| {
                        log::warn!("[move] OpenBot's conversations can't be read: {detail}")
                    })
                    .ok()?;
                made.imported
                    .iter()
                    .any(|ids| !ids.iter().any(|id| known.contains(id)))
            };
        let other = made.settings || OF_OTHER.split(' ').any(|table| self.holds(table));
        Some(
            [
                (CHANNELS, OF_CHANNELS.iter().any(|table| self.holds(table))),
                (CONVERSATIONS, conversations),
                (NOTES, made.notes),
                (SPACES, made.spaces),
                (OTHER, other),
            ]
            .into_iter()
            .filter(|(_, some)| *some)
            .map(|(what, _)| what.to_owned())
            .collect(),
        )
    }

    /// How much of its Skills the move leaves out, by kind, none of it shown yet. None: not known.
    pub fn left_out(&self) -> Option<Vec<LeftOut>> {
        let deleted = self.deleted?;
        Some(
            [
                (LeftOutKind::SkillsWaiting, deleted.waiting),
                (LeftOutKind::SkillsRejected, deleted.rejected),
                (LeftOutKind::SkillVersions, deleted.old_versions),
            ]
            .map(|(kind, count)| LeftOut {
                kind,
                count,
                shown: None,
            })
            .into(),
        )
    }

    /// `left_out`, a line for each kind there is any of, for the person to confirm.
    pub fn left_out_lines(&self) -> Vec<String> {
        let deleted = self.deleted.unwrap_or_default();
        [
            ("Skill suggestions waiting for your review", deleted.waiting),
            ("Rejected skill suggestions", deleted.rejected),
            (
                "Old versions of learned skills, including skills that were removed",
                deleted.old_versions,
            ),
        ]
        .into_iter()
        .filter(|(_, count)| *count > 0)
        .map(|(what, count)| format!("{what}: {count}"))
        .collect()
    }

    /**
    The Skills in use, of every project, that aren't among those the move `read` (each by its
    container and name; one read accounts for one in use): by name those everyone shares or in a
    space of `person`, and the number of those in someone else's (`spaces`: each container and
    whose it is; None when that can't be read). None: not known, as when a Skill's container is
    nobody's.
    */
    pub fn skills_not_read(
        &self,
        read: &[(String, String)],
        spaces: Option<&[(String, String)]>,
        person: &str,
    ) -> Option<SkillsLeftOut> {
        let mut read: Vec<(&str, &str)> = read.iter().map(|(at, name)| (&**at, &**name)).collect();
        let mut left = SkillsLeftOut::default();
        for skill in self.learned.as_ref()? {
            let this = (&*skill.container, &*skill.name);
            if let Some(came) = read.iter().position(|one| *one == this) {
                read.swap_remove(came);
                continue;
            }
            if skill.container == SHARED_CONTAINER {
                left.own.push(skill.name.clone());
                continue;
            }
            let whose: Vec<&str> = spaces?
                .iter()
                .filter(|(container, _)| *container == skill.container)
                .map(|(_, whose)| &**whose)
                .collect();
            if whose.is_empty() {
                return None;
            }
            if whose.iter().all(|one| *one == person) {
                left.own.push(skill.name.clone());
            } else {
                left.others += 1;
            }
        }
        left.own.sort();
        Some(left)
    }
}

fn lines(answer: &str) -> impl Iterator<Item = &str> {
    answer
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
}

/// Platform's database asked for all of `Found`. Err when any of it can't be read, or when not
/// exactly one database of its server is Platform's.
pub fn found(ask: Ask) -> Result<Found, String> {
    let databases = ask("postgres", DATABASES_QUERY)?;
    let mut its = Vec::new();
    for database in lines(&databases) {
        let mut tables = Vec::new();
        for line in lines(&ask(database, TABLES_QUERY)?) {
            tables.push(
                line.rsplit_once('=')
                    .and_then(|(name, rows)| {
                        let (schema, table) = name.split_once('.')?;
                        Some((
                            schema.to_owned(),
                            table.to_owned(),
                            rows.parse::<bool>().ok()?,
                        ))
                    })
                    .ok_or_else(|| format!("{database} listed a table that can't be read"))?,
            );
        }
        if !tables.is_empty() {
            its.push((database.to_owned(), tables));
        }
    }
    let count = its.len();
    let (Some((database, all)), 1) = (its.pop(), count) else {
        return Err(format!("its server has {count} databases of Platform's"));
    };
    let known: BTreeSet<&str> = lines(TABLES).collect();
    let unknown = all
        .iter()
        .filter(|(schema, table, rows)| {
            *rows
                && !RUNS_WORK.contains(&schema.as_str())
                && !(schema == "cpki" && known.contains(table.as_str()))
        })
        .map(|(schema, table, _)| format!("{schema}.{table}"))
        .collect();
    let mut found = Found {
        database,
        tables: all
            .into_iter()
            .filter(|(schema, ..)| schema == "cpki")
            .map(|(_, table, rows)| (table, rows))
            .collect(),
        unknown,
        skills: Skills::default(),
        deleted: None,
        learned: None,
        made: None,
    };
    found.skills = skills(&found, ask)?;
    // Neither ends a move: what can't be read here is not known, and keeps the earlier OpenBot.
    let unread = |what: &str, detail: String| {
        log::warn!("[move] {what} of the earlier OpenBot can't be read: {detail}");
    };
    found.deleted = deleted(&found, ask)
        .map_err(|detail| unread("the number of old Skills", detail))
        .ok();
    found.learned = learned(&found, ask)
        .map_err(|detail| unread("the learned Skills", detail))
        .ok();
    found.made = made(&found, ask)
        .map_err(|detail| unread("what was made in the Platform", detail))
        .ok();
    Ok(found)
}

/// Whether Skills put in by hand are kept (from 0.17): in both of their tables, or in neither.
fn put_in_by_hand(found: &Found) -> Result<bool, String> {
    match (found.has("skill_artifacts"), found.has("skill_bindings")) {
        (true, true) => Ok(true),
        (false, false) => Ok(false),
        _ => Err("one of the tables of Skills put in by hand is missing".to_owned()),
    }
}

/// `Deleted`, of the Skills learned before 0.18 and the suggestions since. A table that isn't there
/// holds none. Err for a state it doesn't know, never left out. An approved suggestion is a Skill.
fn deleted(found: &Found, ask: Ask) -> Result<Deleted, String> {
    let mut questions = Vec::new();
    if found.has("learning_skill_candidates") {
        questions.push(
            "select 'suggestion.' || status || '=' || count(*) from \
             cpki.learning_skill_candidates group by status",
        );
    }
    if found.has("learning_skills") {
        questions.push(
            "select 'skill.' || status || '=' || count(*) from cpki.learning_skills group by status",
        );
    }
    if put_in_by_hand(found)? {
        questions.push(
            "select 'skill.unbound=' || count(*) from cpki.skill_artifacts a where not exists \
             (select from cpki.skill_bindings b where b.artifact_id = a.artifact_id)",
        );
    }
    if found.has("workflow_discovery_dismissals") && found.has("project_workflows") {
        questions.push(
            "select 'suggestion.dismissed=' || count(*) from cpki.readable_project_workflows w \
             where w.acceptance = 'suggested' and exists (select from \
             cpki.workflow_discovery_dismissals d where (d.organization_id, d.project_id, \
             d.workflow_id) = (w.organization_id, w.project_id, w.id))",
        );
    }
    let mut deleted = Deleted {
        waiting: found.skills.suggested,
        ..Deleted::default()
    };
    if questions.is_empty() {
        return Ok(deleted);
    }
    for line in lines(&ask(&found.database, &questions.join(" union all "))?) {
        let (state, count) = line
            .rsplit_once('=')
            .and_then(|(state, count)| Some((state, count.parse::<u64>().ok()?)))
            .ok_or("a number of Skills can't be read")?;
        match state {
            "suggestion.pending_review" => deleted.waiting += count,
            "suggestion.rejected" | "suggestion.dismissed" => deleted.rejected += count,
            "skill.retired" | "skill.unbound" => deleted.old_versions += count,
            "suggestion.approved" | "skill.published" => {}
            _ => return Err("a Skill or a suggestion is in a state not known".to_owned()),
        }
    }
    Ok(deleted)
}

/// Every Skill learned before 0.18 and in use, whoever's it is, those put in by hand among them. A
/// table that isn't there holds none.
fn learned(found: &Found, ask: Ask) -> Result<Vec<Learned>, String> {
    let mut questions = Vec::new();
    if found.has("learning_skills") {
        questions.push(
            "select s.organization_id::text || ':' || s.project_id as project, \
             s.learning_container_id::text as container, s.name::text as name from \
             cpki.learning_skills s where s.status = 'published'",
        );
    }
    if put_in_by_hand(found)? {
        questions.push(
            "select b.organization_id::text || ':' || b.project_id as project, \
             b.learning_container_id::text as container, a.name::text as name from \
             cpki.skill_bindings b join cpki.skill_artifacts a on a.artifact_id = b.artifact_id",
        );
    }
    if questions.is_empty() {
        return Ok(Vec::new());
    }
    let answer = ask(
        &found.database,
        &format!(
            "select json_build_array(l.project, l.container, l.name)::text from ({}) l",
            questions.join(" union ")
        ),
    )?;
    lines(&answer)
        .map(|line| {
            // The project only keeps two of the same name in two projects apart in the answer.
            let (_, container, name): (String, String, Option<String>) = serde_json::from_str(line)
                .map_err(|_| "a learned Skill can't be read".to_owned())?;
            Ok(Learned {
                container,
                name: name.unwrap_or_default(),
            })
        })
        .collect()
}

/// `Made`. A table without a row is not asked.
fn made(found: &Found, ask: Ask) -> Result<Made, String> {
    let mut questions = Vec::new();
    if found.holds("trajectory_guidance") {
        questions.push(
            "select json_build_array('notes')::text where exists (select from \
             cpki.trajectory_guidance g where g.guidance is not null)"
                .to_owned(),
        );
    }
    if found.holds("learning_project_settings") {
        questions.push(
            "select json_build_array('settings')::text where exists (select from \
             cpki.learning_project_settings s where s.updated_by is distinct from \
             'policy:native-desktop-default')"
                .to_owned(),
        );
    }
    if found.holds("learning_containers") {
        questions.push(format!(
            "select json_build_array('spaces')::text where exists (select from \
             cpki.learning_containers c where c.project_id not in {OPENBOTS_PROJECT} or not (c.id = \
             '{SHARED_CONTAINER}' or c.id ~ '^user-[0-9a-f]{{32}}$'))"
        ));
    }
    if found.holds("threads") {
        // Not every version has each of these columns.
        questions.push(format!(
            "select json_build_array('elsewhere')::text where exists (select from cpki.threads t \
             where t.deleted_at is null and t.project_id not in {OPENBOTS_PROJECT})"
        ));
        questions.push(format!(
            "select json_build_array('imported', t.id, to_jsonb(t) ->> 'thread_id')::text from \
             cpki.threads t where t.deleted_at is null and to_jsonb(t) ->> 'import_metadata' is \
             not null and t.project_id in {OPENBOTS_PROJECT}"
        ));
    }
    let mut made = Made::default();
    if questions.is_empty() {
        return Ok(made);
    }
    for line in lines(&ask(&found.database, &questions.join(" union all "))?) {
        let unread = || "what was made in it can't be read".to_owned();
        let mut parts = serde_json::from_str::<Vec<Option<String>>>(line)
            .map_err(|_| unread())?
            .into_iter()
            .flatten();
        match parts.next().as_deref() {
            Some("notes") => made.notes = true,
            Some("settings") => made.settings = true,
            Some("spaces") => made.spaces = true,
            Some("elsewhere") => made.elsewhere = true,
            Some("imported") => made.imported.push(parts.collect()),
            _ => return Err(unread()),
        }
    }
    Ok(made)
}

/// The Skills as Platform itself shows them (`readable_project_workflows`, which leaves out what was
/// withdrawn or erased), but for suggestions someone dismissed. A Skill whose state isn't one of the
/// three known is Err, as are rows of Skills with nothing that names them.
fn skills(found: &Found, ask: Ask) -> Result<Skills, String> {
    if !found.holds("project_workflows") {
        return match OF_SKILLS.iter().find(|table| found.holds(table)) {
            Some(table) => Err(format!("{table} holds rows, but no Skill is named")),
            None => Ok(Skills::default()),
        };
    }
    let dismissed = if found.has("workflow_discovery_dismissals") {
        " where not (w.acceptance = 'suggested' and exists (select from \
         cpki.workflow_discovery_dismissals d where (d.organization_id, d.project_id, \
         d.workflow_id) = (w.organization_id, w.project_id, w.id)))"
    } else {
        ""
    };
    let answer = ask(
        &found.database,
        &format!(
            "select coalesce(w.acceptance, '') || '=' || count(*) from \
             cpki.readable_project_workflows w{dismissed} group by w.acceptance"
        ),
    )?;
    let mut skills = Skills::default();
    for line in lines(&answer) {
        let unread = || "a Skill's state can't be read".to_owned();
        let (state, count) = line.split_once('=').ok_or_else(unread)?;
        let count = count.parse().map_err(|_| unread())?;
        match state {
            "accepted" => skills.accepted = count,
            "suggested" => skills.suggested = count,
            "merged" => {}
            _ => return Err(unread()),
        }
    }
    Ok(skills)
}

/// How many of `edits` aren't in the database. One counts as stored only when the row of its own
/// Skill with its own id is there; one with no such id never is.
pub fn unstored(found: &Found, edits: &[Edit], ask: Ask) -> Result<u64, String> {
    let named: Vec<&Edit> = edits
        .iter()
        .filter(|edit| uuid::Uuid::try_parse(&edit.id).is_ok())
        .collect();
    let mut stored = 0;
    if found.has("skill_doc_batches") {
        for some in named.chunks(200) {
            let values = some
                .iter()
                .map(|edit| format!("({}, {}::uuid)", literal(&edit.skill), literal(&edit.id)))
                .collect::<Vec<_>>()
                .join(", ");
            let answer = ask(
                &found.database,
                &format!(
                    "select count(*) from (values {values}) as e(skill, id) where exists (select \
                     from cpki.skill_doc_batches b where b.op_id = e.id and b.organization_id || \
                     ':' || b.project_id || ':' || b.workflow_id = e.skill)"
                ),
            )?;
            stored += answer
                .trim()
                .parse::<u64>()
                .map_err(|_| "how many edits are stored can't be read".to_owned())?;
        }
    }
    (edits.len() as u64)
        .checked_sub(stored)
        .ok_or_else(|| "more edits are stored than there are".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whose the two spaces are.
    fn spaces() -> Vec<(String, String)> {
        [("space-ada", "ada"), ("space-bob", "bob")]
            .map(|(space, whose)| (space.to_owned(), whose.to_owned()))
            .into()
    }

    /// Platform answering `tables`, `counted` and the Skills in use `learned`; None: it can't be read.
    fn platform(
        tables: &str,
        counted: Option<&str>,
        learned: Option<&[(&str, &str, &str)]>,
    ) -> Found {
        found(&mut |database, query| {
            Ok(if query == DATABASES_QUERY {
                "platform_app\n".to_owned()
            } else if query == TABLES_QUERY {
                tables
                    .split(' ')
                    .map(|table| format!("cpki.{table}=true\n"))
                    .collect()
            } else if query.contains("json_build_array") {
                learned
                    .ok_or_else(|| format!("{database}: permission denied"))?
                    .iter()
                    .map(|skill| serde_json::json!(skill).to_string() + "\n")
                    .collect()
            } else {
                counted
                    .ok_or_else(|| format!("{database}: permission denied"))?
                    .to_owned()
            })
        })
        .unwrap()
    }

    const EARLY: &str = "threads learning_skills learning_skill_candidates";

    /**
    Suggestions and old versions go with the earlier OpenBot, each with its number. A number that
    can't be read, or a state the move doesn't know, is not known, never none.
    */
    #[test]
    fn what_goes_of_its_skills_is_counted_or_not_known() {
        let counted = "suggestion.pending_review=2\nsuggestion.rejected=4\nsuggestion.approved=9\n\
                       skill.published=9\nskill.retired=5\n";
        let now = platform(EARLY, Some(counted), Some(&[]));
        let numbers: Vec<_> = now
            .left_out()
            .unwrap()
            .iter()
            .map(|one| one.count)
            .collect();
        println!("{numbers:?}: {:?}", now.left_out_lines());
        assert_eq!(numbers, [2, 4, 5]);
        assert_eq!(now.left_out_lines().len(), 3);
        // A Platform from before Learning has none of it.
        let none = platform("threads", None, None);
        assert!(none.left_out().unwrap().iter().all(|one| one.count == 0));
        assert!(none.left_out_lines().is_empty());
        for counted in [
            None,
            Some("suggestion.parked=1\n"),
            Some("skill.retired=x\n"),
        ] {
            println!("{counted:?}");
            assert!(platform(EARLY, counted, Some(&[])).left_out().is_none());
        }
    }

    /**
    A Skill in use that the move didn't read is left out: by name when everyone shares it or it is
    in the person's own space, as a number when it is in someone else's. Whose it is unknown, or
    Skills that can't be read: not known. Those the move read aren't left out.
    */
    #[test]
    fn a_skill_the_move_didnt_read_is_left_out() {
        let read = [("openbot".to_owned(), "Weekly report".to_owned())];
        let left = |learned: Option<&[(&str, &str, &str)]>, spaces: Option<&[(String, String)]>| {
            platform(EARLY, Some(""), learned).skills_not_read(&read, spaces, "ada")
        };
        let spaces = spaces();
        let own = ("o1:7", "space-ada", "Trip plans");
        let theirs = ("o1:7", "space-bob", "Bob's own");
        let carried = ("o1:7", "openbot", "Weekly report");
        assert!(left(Some(&[carried]), None) == Some(SkillsLeftOut::default()));
        let some = left(Some(&[carried, own, theirs]), Some(&spaces));
        println!("{some:?}");
        assert!(
            !format!("{some:?}").contains("Trip"),
            "no name in what is logged"
        );
        assert!(
            some == Some(SkillsLeftOut {
                own: vec!["Trip plans".to_owned()],
                others: 1
            })
        );
        for (case, learned, spaces) in [
            (
                "nobody's",
                Some(vec![("o1:7", "team", "x")]),
                Some(&*spaces),
            ),
            ("whose can't be read", Some(vec![own]), None),
            ("not read", None, Some(&*spaces)),
        ] {
            assert!(left(learned.as_deref(), spaces).is_none(), "{case}");
        }
    }

    #[test]
    fn every_table_named_to_the_person_is_one_the_move_knows() {
        let known: BTreeSet<&str> = lines(TABLES).collect();
        let named: Vec<&str> = OF_OTHER.split(' ').chain(OF_CHANNELS.to_vec()).collect();
        println!("{} tables", named.len());
        assert!(named.iter().all(|table| known.contains(table)), "{named:?}");
    }

    /**
    What someone made in Platform, asked of real PostgreSQL (`SCV1_PLATFORM_DATABASE_URL`, a scratch
    server; skipped without it), in a database of its own. The rows of a Platform only OpenBot used
    are none of it: its project, its key, its Learning spaces, its conversations and those it
    imported, and what was cleared or deleted. Each thing made there is named, alone.
    */
    #[test]
    fn what_someone_made_in_platform_is_told_from_openbots_own() {
        let Ok(url) = std::env::var("SCV1_PLATFORM_DATABASE_URL") else {
            return;
        };
        const ITS: &str = "openbot_move_made";
        let psql = |database: &str, query: &str| -> Result<String, String> {
            let out = std::process::Command::new("psql")
                .args([&url, "-XqtA", "-v", "ON_ERROR_STOP=1", "-c"])
                .arg(format!("\\connect {database}"))
                .args(["-c", query])
                .output()
                .map_err(|error| error.to_string())?;
            if out.status.success() {
                Ok(String::from_utf8_lossy(&out.stdout).into_owned())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).into_owned())
            }
        };
        psql("postgres", &format!("drop database if exists {ITS}")).unwrap();
        psql("postgres", &format!("create database {ITS}")).unwrap();
        for query in [
            "create schema cpki",
            "create table cpki.projects (id int, slug text, deleted_at timestamptz)",
            "create table cpki.api_keys (project_id int, name text, deleted_at timestamptz)",
            "create table cpki.learning_containers (project_id int, id text, name text)",
            "create table cpki.learning_schedules (local_time text, time_zone text)",
            "create table cpki.learning_project_schedules (project_id int, local_time text)",
            "create table cpki.threads (id text, thread_id text, project_id int, import_metadata \
             jsonb, deleted_at timestamptz)",
            "create table cpki.run_events (thread_id text)",
            "create table cpki.learning_thread_memberships (learning_container_id text)",
            "create table cpki.memories (id text)",
            "create table cpki.trajectory_guidance (guidance text)",
            "create table cpki.learning_project_settings (updated_by text)",
            "create table cpki.channels (id text)",
            "create table cpki.channel_adapter_configs (id text)",
            "create table cpki.channel_adapter_credentials (id text)",
            "create table cpki.files (id text)",
            "create table cpki.shell_contexts (id text)",
            "insert into cpki.projects values (7, 'local-app', null), (6, 'local-app', now())",
            "insert into cpki.api_keys values (7, 'Local evaluation', null)",
            "insert into cpki.learning_schedules values ('02:00', 'Etc/UTC')",
            "insert into cpki.learning_project_schedules values (7, null)",
            "insert into cpki.learning_containers values (7, 'openbot', 'OpenBot'), \
             (7, 'user-0123456789abcdef0123456789abcdef', 'Ada')",
            "insert into cpki.threads values ('t1', null, 7, null, null), \
             ('t2', 'chat-2', 7, '{\"source\": \"langgraph\"}', null), \
             ('t3', null, 7, '{\"source\": \"langgraph\"}', now()), ('t4', null, 8, null, now())",
            "insert into cpki.run_events values ('t1')",
            "insert into cpki.learning_thread_memberships values ('openbot')",
            "insert into cpki.memories values ('m1')",
            "insert into cpki.trajectory_guidance values (null)",
            "insert into cpki.learning_project_settings values ('policy:native-desktop-default')",
            "insert into cpki.shell_contexts values ('s1')",
        ] {
            psql(ITS, query).unwrap();
        }
        let lines_now = || {
            found(&mut |database, query| {
                if query == DATABASES_QUERY {
                    return Ok(format!("{ITS}\n"));
                }
                psql(database, query)
            })
            .unwrap()
            .made_there(|| Ok(BTreeSet::from(["chat-2".to_owned()])))
        };
        let own = lines_now();
        println!("only OpenBot's: {own:?}");
        assert_eq!(own, Some(Vec::new()));
        for (what, row, line) in [
            ("a channel", "channels values ('mine')", CHANNELS),
            (
                "a channel's setup",
                "channel_adapter_configs values ('mine')",
                CHANNELS,
            ),
            (
                "a channel's sign-in",
                "channel_adapter_credentials values ('mine')",
                CHANNELS,
            ),
            (
                "an imported conversation",
                "threads values ('mine', null, 7, '{}', null)",
                CONVERSATIONS,
            ),
            (
                "a conversation in another project",
                "threads values ('mine', null, 8, null, null)",
                CONVERSATIONS,
            ),
            ("a note", "trajectory_guidance values ('more')", NOTES),
            (
                "a space",
                "learning_containers values (7, 'team', 'Team')",
                SPACES,
            ),
            (
                "a space in another project",
                "learning_containers values (8, 'openbot', 'Other')",
                SPACES,
            ),
            ("a file", "files values ('mine')", OTHER),
            (
                "a setting",
                "learning_project_settings values ('person-1')",
                OTHER,
            ),
        ] {
            let table = row.split(' ').next().unwrap();
            psql(ITS, &format!("create table kept as table cpki.{table}")).unwrap();
            psql(ITS, &format!("insert into cpki.{row}")).unwrap();
            let some = lines_now();
            println!("{what}: {some:?}");
            assert_eq!(some, Some(vec![line.to_owned()]), "{what}");
            psql(ITS, &format!("truncate cpki.{table}")).unwrap();
            psql(ITS, &format!("insert into cpki.{table} table kept")).unwrap();
            psql(ITS, "drop table kept").unwrap();
        }
        assert_eq!(lines_now(), Some(Vec::new()));
        psql(ITS, "alter table cpki.threads drop column project_id").unwrap();
        assert_eq!(lines_now(), None, "never none");
        psql("postgres", &format!("drop database {ITS}")).unwrap();
    }

    /**
    The questions on real PostgreSQL (`SCV1_PLATFORM_DATABASE_URL`, a scratch server; skipped
    without it), in a database of its own: accepted Skills counted, one from a Recording among
    them; a dismissed suggestion, a merged and a withdrawn Skill not; an edit stored only under its
    own Skill; and a table that isn't known.
    */
    #[test]
    fn the_database_answers_what_the_move_asks_it() {
        let Ok(url) = std::env::var("SCV1_PLATFORM_DATABASE_URL") else {
            return;
        };
        const ITS: &str = "openbot_move_contents";
        let psql = |database: &str, query: &str| -> Result<String, String> {
            let out = std::process::Command::new("psql")
                .args([&url, "-XqtA", "-v", "ON_ERROR_STOP=1", "-c"])
                .arg(format!("\\connect {database}"))
                .args(["-c", query])
                .output()
                .map_err(|error| error.to_string())?;
            if out.status.success() {
                Ok(String::from_utf8_lossy(&out.stdout).into_owned())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).into_owned())
            }
        };
        psql("postgres", &format!("drop database if exists {ITS}")).unwrap();
        psql("postgres", &format!("create database {ITS}")).unwrap();
        // Only this database, whatever else the scratch server holds.
        let mut ask = |database: &str, query: &str| {
            if query == DATABASES_QUERY {
                let all = psql(database, query)?;
                assert!(lines(&all).any(|name| name == ITS), "{all}");
                return Ok(format!("postgres\n{ITS}\n"));
            }
            psql(database, query)
        };
        for query in [
            "create schema cpki",
            "create table cpki.project_workflows (organization_id text, project_id bigint, id text, \
             name text, acceptance text, source_id text, redacted_at timestamptz)",
            "create view cpki.readable_project_workflows as select * from cpki.project_workflows \
             where redacted_at is null",
            "create table cpki.workflow_discovery_dismissals (organization_id text, project_id \
             bigint, workflow_id text, actor_id text)",
            "create table cpki.skill_doc_batches (organization_id text, project_id bigint, \
             workflow_id text, op_id uuid, actor_id text)",
            "create table cpki.learning_skills (organization_id text, project_id int, \
             learning_container_id text, name text, status text)",
            "insert into cpki.learning_skills values ('o1', 7, 'openbot', 'Read', 'published'), \
             ('o1', 7, 'space-ada', E'Trip \"plans\"\\n = b', 'published'), ('o1', 7, 'space-ada', \
             'Old', 'retired'), ('o1', 8, 'openbot', 'Elsewhere', 'published')",
            "create table cpki.learning_skill_candidates (status text)",
            "insert into cpki.learning_skill_candidates values ('pending_review'), \
             ('pending_review'), ('rejected'), ('approved')",
            "create table cpki.skill_artifacts (artifact_id int, name text)",
            "insert into cpki.skill_artifacts values (1, 'By hand'), (2, 'Taken out')",
            "create table cpki.skill_bindings (organization_id text, project_id int, \
             learning_container_id text, artifact_id int)",
            "insert into cpki.skill_bindings values ('o1', 7, 'space-bob', 1)",
            "insert into cpki.project_workflows values \
             ('o1', 7, 'w1', E'Quarterly = \\n numbers', 'accepted', null, null), \
             ('o1', 7, 'w2', 'From a Recording', 'accepted', 'recording:r1', null), \
             ('o1', 7, 'w3', 'Suggested', 'suggested', null, null), \
             ('o1', 7, 'w4', 'Dismissed', 'suggested', null, null), \
             ('o1', 7, 'w5', 'Merged', 'merged', null, null), \
             ('o1', 7, 'w6', 'Withdrawn', 'accepted', null, now())",
            "insert into cpki.workflow_discovery_dismissals values ('o1', 7, 'w4', 'person-1')",
            "insert into cpki.skill_doc_batches values ('o1', 7, 'w1', \
             '00000000-0000-4000-8000-000000000001', 'person-1')",
        ] {
            psql(ITS, query).unwrap();
        }
        let now = found(&mut ask).unwrap();
        println!("{now:?}: {:?}", now.stays());
        assert_eq!(
            now.skills,
            Skills {
                accepted: 2,
                suggested: 1
            }
        );
        assert!(now.unknown.is_empty() && !now.nothing_untold());
        // Two suggestions from before 0.18 and one since; one rejected and one dismissed; one
        // version replaced, and one Skill put in by hand and taken out.
        assert_eq!(
            now.deleted,
            Some(Deleted {
                waiting: 3,
                rejected: 2,
                old_versions: 2
            })
        );
        let read = [("openbot".to_owned(), "Read".to_owned())];
        let left = now.skills_not_read(&read, Some(&spaces()), "ada");
        assert!(
            left == Some(SkillsLeftOut {
                own: vec!["Elsewhere".to_owned(), "Trip \"plans\"\n = b".to_owned()],
                others: 1
            })
        );
        let edit = |skill: &str, id: &str| Edit {
            skill: skill.to_owned(),
            id: id.to_owned(),
        };
        let edits = [
            edit("o1:7:w1", "00000000-0000-4000-8000-000000000001"),
            edit("o1:7:w2", "00000000-0000-4000-8000-000000000001"),
            edit("o1:7:w1", "it's not an id"),
        ];
        assert_eq!(unstored(&now, &edits, &mut ask), Ok(2));
        psql(
            ITS,
            "create table cpki.something_new (x int); insert into cpki.something_new values (1)",
        )
        .unwrap();
        let more = found(&mut ask).unwrap();
        assert_eq!(more.unknown, ["cpki.something_new"]);
        assert!(!more.nothing_untold());
        psql(ITS, "drop view cpki.readable_project_workflows").unwrap();
        assert!(found(&mut ask).is_err(), "never none");
        psql("postgres", &format!("drop database {ITS}")).unwrap();
    }
}
