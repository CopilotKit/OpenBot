-- PostHog/HogQL examples for the thin OpenBot event producer; no database setup.
-- Replace the dates with verified rollout/reporting coverage before publishing.
-- Deduplicate stable properties.event_id in PostHog. distinct_id is transport
-- identity, not a person. Use known (deployment_id,user_id) scope for user metrics.
-- Unknown identity remains visible in A; no internal/external classification exists.
-- Production: environment='production', plus events sent before environment was
-- decided by the build (all 'unknown') whose openbot_version is not 'unknown'.
-- Events with no openbot_version at all predate it and are left out.

-- A. Received event copies, stable-ID duplicates, identity and freshness coverage.
SELECT event, properties.environment AS environment,
       properties.deployment_id AS deployment_id,
       count() AS received_copies,
       count(DISTINCT properties.event_id) AS producer_events,
       countIf(properties.event_id IS NULL OR properties.user_id IS NULL
               OR properties.deployment_id IS NULL
               OR properties.deployment_id='unknown') AS unknown_scope_copies,
       max(timestamp) AS newest_received_utc
FROM events
WHERE event LIKE 'oss.runtime.openbot.%' AND properties.app_id='openbot'
  AND timestamp >= toDateTime('2026-11-03 00:00:00', 'UTC')
  AND timestamp < toDateTime('2026-11-04 00:00:00', 'UTC')
GROUP BY event,environment,deployment_id;

-- B. Accepted attempts and observed terminal outcomes. Missing is not failure.
WITH records AS (
 SELECT properties.event_id AS event_id,any(event) AS name,
        any(properties.deployment_id) AS deployment_id,
        any(properties.user_id) AS user_id,any(properties.thread_id) AS thread_id,
        any(properties.run_id) AS run_id,any(properties.trigger) AS trigger,
        any(properties.outcome) AS outcome,
        min(toDateTime(properties.occurred_at)) AS observed_utc
 FROM events
 WHERE event IN ('oss.runtime.openbot.run_accepted','oss.runtime.openbot.run_terminal')
   AND (properties.environment='production'
        OR (properties.environment='unknown'
            AND coalesce(properties.openbot_version,'unknown')!='unknown'))
   AND properties.event_id IS NOT NULL
   AND timestamp >= toDateTime('2026-11-03 00:00:00', 'UTC')
 GROUP BY event_id
)
SELECT a.trigger,t.outcome,count() AS accepted_attempts,
       countIf(t.run_id IS NULL) AS missing_terminal,
       countIf(t.run_id IS NULL AND a.observed_utc < now()-INTERVAL 30 MINUTE) AS missing_after_window
FROM records a LEFT JOIN records t
 ON a.deployment_id=t.deployment_id AND a.user_id=t.user_id
 AND a.thread_id=t.thread_id AND a.run_id=t.run_id
 AND t.name='oss.runtime.openbot.run_terminal'
WHERE a.name='oss.runtime.openbot.run_accepted'
GROUP BY a.trigger,t.outcome;
-- Failed-run rate uses observed error/(success+error+cancelled+timeout).
-- Report unknown and missing separately. Child outcomes do not determine roots.

-- C. First observed ordinary human root success, computed from received events.
-- Use the entire verified collection period, not a rolling activity window.
WITH successes AS (
 SELECT properties.event_id AS event_id,
        any(properties.deployment_id) AS deployment_id,
        any(properties.user_id) AS user_id,
        min(toDateTime(properties.occurred_at)) AS observed_utc
 FROM events
 WHERE event='oss.runtime.openbot.run_terminal'
   AND properties.trigger='human' AND properties.purpose='ordinary'
   AND properties.is_root=true AND properties.outcome='success'
   AND (properties.environment='production'
        OR (properties.environment='unknown'
            AND coalesce(properties.openbot_version,'unknown')!='unknown'))
   AND properties.event_id IS NOT NULL
   AND properties.deployment_id IS NOT NULL AND properties.deployment_id!='unknown'
   AND properties.user_id IS NOT NULL
   AND timestamp >= toDateTime('2026-11-03 00:00:00', 'UTC')
 GROUP BY event_id
)
SELECT deployment_id,user_id,min(observed_utc) AS first_observed_success_utc
FROM successes GROUP BY deployment_id,user_id;
-- This is not historical/global first use. Desktop setup is a separate funnel.
-- Human return requires another ordinary human root; automation-only activity
-- and consuming a routine result are separate from initiating new work.

-- D. Capability stages/outcomes after producer-ID deduplication.
WITH capability AS (
 SELECT properties.event_id AS event_id,
        any(properties.capability) AS capability,any(properties.stage) AS stage,
        any(properties.outcome) AS outcome,any(properties.source_event) AS source_event
 FROM events
 WHERE event='oss.runtime.openbot.capability'
   AND (properties.environment='production'
        OR (properties.environment='unknown'
            AND coalesce(properties.openbot_version,'unknown')!='unknown'))
   AND properties.event_id IS NOT NULL
   AND timestamp >= toDateTime('2026-11-03 00:00:00', 'UTC')
   AND timestamp < toDateTime('2026-11-04 00:00:00', 'UTC')
 GROUP BY event_id
)
SELECT capability,stage,outcome,source_event,count() AS observed_operations
FROM capability GROUP BY capability,stage,outcome,source_event;
-- Setup, successful use, failures and interventions remain separate operations.

-- E. Join observed views/copies to terminal result_message_ids even when the
-- browser does not know run_id. LEFT JOIN retains unmatched consumption.
-- JSONExtractArrayRaw/arrayJoin follows PostHog's documented array-property form.
WITH terminals AS (
 SELECT properties.event_id AS event_id,
        any(properties.deployment_id) AS deployment_id,
        any(properties.user_id) AS user_id,any(properties.thread_id) AS thread_id,
        any(properties.run_id) AS run_id,any(properties.outcome) AS outcome,
        any(properties.result_message_ids) AS result_message_ids
 FROM events
 WHERE event='oss.runtime.openbot.run_terminal'
   AND (properties.environment='production'
        OR (properties.environment='unknown'
            AND coalesce(properties.openbot_version,'unknown')!='unknown'))
   AND properties.event_id IS NOT NULL
   AND timestamp >= toDateTime('2026-11-03 00:00:00', 'UTC')
 GROUP BY event_id
), result_messages AS (
 SELECT deployment_id,user_id,thread_id,run_id,outcome,
        JSONExtractString(arrayJoin(JSONExtractArrayRaw(result_message_ids ?? '[]'))) AS message_id
 FROM terminals
), consumption AS (
 SELECT properties.event_id AS event_id,any(event) AS action,
        any(properties.deployment_id) AS deployment_id,
        any(properties.user_id) AS user_id,any(properties.thread_id) AS thread_id,
        any(properties.message_id) AS message_id,
        any(properties.consumption_surface) AS surface,
        min(toDateTime(properties.occurred_at)) AS observed_utc
 FROM events
 WHERE event IN ('oss.runtime.openbot.result_viewed','oss.runtime.openbot.result_copied')
   AND (properties.environment='production'
        OR (properties.environment='unknown'
            AND coalesce(properties.openbot_version,'unknown')!='unknown'))
   AND properties.event_id IS NOT NULL
   AND timestamp >= toDateTime('2026-11-03 00:00:00', 'UTC')
 GROUP BY event_id
)
SELECT c.event_id,c.deployment_id,c.user_id,c.thread_id,c.message_id,
       c.action,c.surface,c.observed_utc,t.run_id,t.outcome,
       t.run_id IS NULL AS missing_execution_join
FROM consumption c LEFT JOIN result_messages t
 ON c.deployment_id=t.deployment_id AND c.user_id=t.user_id
 AND c.thread_id=t.thread_id AND c.message_id=t.message_id;
-- No matching execution is unknown coverage, not evidence of success/failure.
-- No view/copy is unobserved consumption, not dissatisfaction. Notification
-- open and usefulness have no event here; do not infer them from delivery.

-- F. Nudges (the ask to star OpenBot on GitHub, and any later one): people shown,
-- following and dismissing, per nudge, place and the win that made it due. Each
-- event_id is one person, nudge, action and place, so counts are people. Clicked
-- is following the nudge (for the star nudge, opening the repository), not a
-- GitHub star; GitHub's own count is the outcome. 'settings' has no shown event.
SELECT properties.nudge_id AS nudge,
       properties.nudge_place AS place,
       properties.nudge_moment AS moment,
       count(DISTINCT if(event='oss.runtime.openbot.nudge_shown',
                         properties.event_id, NULL)) AS people_shown,
       count(DISTINCT if(event='oss.runtime.openbot.nudge_clicked',
                         properties.event_id, NULL)) AS people_clicked,
       count(DISTINCT if(event='oss.runtime.openbot.nudge_dismissed',
                         properties.event_id, NULL)) AS people_dismissed
FROM events
WHERE event IN ('oss.runtime.openbot.nudge_shown',
                'oss.runtime.openbot.nudge_clicked',
                'oss.runtime.openbot.nudge_dismissed')
  AND properties.app_id='openbot'
  AND (properties.environment='production'
       OR (properties.environment='unknown'
           AND coalesce(properties.openbot_version,'unknown')!='unknown'))
  AND properties.event_id IS NOT NULL
GROUP BY nudge, place, moment;

-- G. OpenBot for Business in the web app, OpenBot Desktop's main window included:
-- opening it and booking a call in its calendar, per place and surface. An
-- event_id is one person, organization, action, place, surface and UTC day on
-- one deployment: opening again, or booking again, from the same place, in the
-- same organization and on the same surface that day sends the same id again.
-- So distinct event_id counts person-days (one per organization a person used
-- that day), added up over every organization and day in each place and
-- surface; distinct deployment_id + user_id counts people, on known deployments
-- only (an unknown deployment scope can't tell people apart); the same person on
-- another deployment has another user_id pseudonym. Booked is Calendly's own message from the
-- calendar and says where a call was booked: count the bookings themselves from
-- Calendly's record, which carries the same place as utm_content. OpenBot
-- Cloud's sign-in screen sends neither. Desktop's setup window counts its own
-- booker (oss.desktop.business_opened and business_booked), which this leaves
-- out; its events name the place `place`, so a funnel across both reads it as
-- coalesce(properties.business_place, properties.place).
SELECT properties.business_place AS place,
       properties.business_surface AS surface,
       count(DISTINCT if(event='oss.runtime.openbot.business_opened',
                         properties.event_id, NULL)) AS opened_person_days,
       count(DISTINCT if(event='oss.runtime.openbot.business_booked',
                         properties.event_id, NULL)) AS booked_person_days,
       count(DISTINCT if(event='oss.runtime.openbot.business_opened'
                         AND properties.deployment_id!='unknown',
                         concat(properties.deployment_id, ':',
                                properties.user_id), NULL)) AS people_opened,
       count(DISTINCT if(event='oss.runtime.openbot.business_booked'
                         AND properties.deployment_id!='unknown',
                         concat(properties.deployment_id, ':',
                                properties.user_id), NULL)) AS people_booked
FROM events
WHERE event IN ('oss.runtime.openbot.business_opened',
                'oss.runtime.openbot.business_booked')
  AND properties.app_id='openbot'
  AND (properties.environment='production'
       OR (properties.environment='unknown'
           AND coalesce(properties.openbot_version,'unknown')!='unknown'))
  AND properties.event_id IS NOT NULL
GROUP BY place, surface;
