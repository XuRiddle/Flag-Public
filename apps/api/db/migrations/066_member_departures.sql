CREATE TABLE member_departures (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  semester_id UUID NOT NULL REFERENCES semesters(id),
  departed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  departed_by UUID NOT NULL REFERENCES users(id),
  reactivated_at TIMESTAMPTZ,
  reactivated_by UUID REFERENCES users(id),
  CHECK ((reactivated_at IS NULL) = (reactivated_by IS NULL)),
  CHECK (reactivated_at IS NULL OR reactivated_at >= departed_at)
);

CREATE UNIQUE INDEX member_one_open_departure ON member_departures(user_id) WHERE reactivated_at IS NULL;
CREATE INDEX member_departure_periods ON member_departures(user_id, departed_at);
