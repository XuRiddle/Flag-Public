CREATE TABLE notification_image_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  max_image_mib SMALLINT NOT NULL DEFAULT 3,
  max_total_mib SMALLINT NOT NULL DEFAULT 8,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  CHECK (max_image_mib >= 1 AND max_total_mib BETWEEN max_image_mib AND 11)
);

INSERT INTO notification_image_settings DEFAULT VALUES;

ALTER TABLE notification_images
  DROP CONSTRAINT notification_images_content_check,
  ADD CONSTRAINT notification_images_content_check CHECK (octet_length(content) BETWEEN 1 AND 11534336);
