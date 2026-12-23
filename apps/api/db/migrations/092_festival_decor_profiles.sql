-- Keep the active columns and revision intact. The other festival's eight
-- settings move with them in the same row whenever the selection changes.
CREATE FUNCTION valid_festival_decor_profile(p JSONB) RETURNS BOOLEAN
LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN jsonb_typeof(p) = 'object'
              AND jsonb_typeof(p->'headerEnabled') = 'boolean'
              AND jsonb_typeof(p->'footerEnabled') = 'boolean'
              AND jsonb_typeof(p->'overlayEnabled') = 'boolean'
              AND jsonb_typeof(p->'snowmenEnabled') = 'boolean'
              AND jsonb_typeof(p->'lightsEnabled') = 'boolean'
              AND (p->'trimScale')::text ~ '^[0-9]{1,3}$'
              AND (p->'density')::text ~ '^[0-9]{1,3}$'
              AND (p->'speed')::text ~ '^[0-9]{1,3}$'
         THEN (p->>'trimScale')::integer BETWEEN 70 AND 130
          AND (p->>'density')::integer BETWEEN 10 AND 100
          AND (p->>'speed')::integer BETWEEN 20 AND 200
          AND p - ARRAY['headerEnabled','footerEnabled','overlayEnabled','snowmenEnabled',
                        'lightsEnabled','trimScale','density','speed'] = '{}'::jsonb
         ELSE FALSE END
$$;

ALTER TABLE christmas_decor_settings ADD COLUMN inactive_profile JSONB NOT NULL
  DEFAULT '{"headerEnabled":false,"footerEnabled":false,"overlayEnabled":false,
            "snowmenEnabled":false,"lightsEnabled":true,"trimScale":100,"density":45,"speed":70}'
  CHECK (valid_festival_decor_profile(inactive_profile));

-- The last switch's "before" snapshot can be the only record of the old
-- Christmas settings. Before 091 there was no festival key.
WITH history AS (
  SELECT log.created_at, snapshot.priority,
         COALESCE(snapshot.settings->>'festival', 'christmas') AS festival,
         '{"snowmenEnabled":false}'::jsonb || (snapshot.settings - 'revision' - 'festival') AS profile
  FROM audit_logs log
  CROSS JOIN LATERAL (VALUES (log.details->'after', 1), (log.details->'before', 2))
    AS snapshot(settings, priority)
  WHERE log.action = 'developer.christmas_decor.update'
    AND log.entity_type = 'christmas_decor_settings'
    AND jsonb_typeof(snapshot.settings) = 'object'
), latest AS (
  SELECT DISTINCT ON (festival) festival, profile
  FROM history
  WHERE valid_festival_decor_profile(profile)
  ORDER BY festival, created_at DESC, priority
)
UPDATE christmas_decor_settings AS active
SET inactive_profile = latest.profile
FROM latest
WHERE latest.festival = CASE WHEN active.festival = 'christmas' THEN 'spring-festival' ELSE 'christmas' END;
