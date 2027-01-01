-- Keep only the most recently seen installation row per physical device_id
DELETE FROM client_installations
WHERE id NOT IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY device_id ORDER BY last_seen_at DESC, id DESC) AS rn
    FROM client_installations
  )
  WHERE rn = 1
);
