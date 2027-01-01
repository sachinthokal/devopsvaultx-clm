-- Clean up orphaned UNACTIVATED installation rows when the same device_id
-- already has an ACTIVE licensed installation under a custom app_id.

DELETE FROM client_installations
WHERE (license_id IS NULL OR UPPER(COALESCE(status, 'UNACTIVATED')) = 'UNACTIVATED')
  AND EXISTS (
    SELECT 1
    FROM client_installations AS active
    WHERE active.device_id = client_installations.device_id
      AND active.id != client_installations.id
      AND UPPER(COALESCE(active.status, '')) = 'ACTIVE'
  );
