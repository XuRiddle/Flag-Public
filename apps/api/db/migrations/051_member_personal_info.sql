-- Optional personal measurements belong to the account and survive semester changes.
ALTER TABLE users
  ADD COLUMN gender VARCHAR(10) CHECK (gender IN ('MALE', 'FEMALE', 'OTHER')),
  ADD COLUMN height_cm NUMERIC(4,1) CHECK (height_cm BETWEEN 50 AND 250),
  ADD COLUMN weight_kg NUMERIC(4,1) CHECK (weight_kg BETWEEN 10 AND 300),
  ADD COLUMN clothing_size VARCHAR(30),
  ADD COLUMN trouser_size VARCHAR(30),
  ADD COLUMN shoe_size VARCHAR(30),
  ADD COLUMN head_circumference_cm NUMERIC(3,1) CHECK (head_circumference_cm BETWEEN 30 AND 80);

ALTER TABLE registration_applications
  ADD COLUMN personal_info JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(personal_info) = 'object');
