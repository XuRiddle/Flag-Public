CREATE TABLE notification_images (
  notification_id UUID NOT NULL REFERENCES team_notifications(id) ON DELETE CASCADE,
  position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 4),
  filename VARCHAR(180) NOT NULL CHECK (length(btrim(filename)) > 0),
  content_type VARCHAR(32) NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/gif')),
  content BYTEA NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 3145728),
  PRIMARY KEY (notification_id, position)
);
