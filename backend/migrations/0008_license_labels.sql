-- Add comma-separated labels column to licenses for custom admin tags
ALTER TABLE licenses ADD COLUMN labels TEXT;
