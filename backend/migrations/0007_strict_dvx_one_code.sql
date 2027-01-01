-- Strictly enforce DVX-ONE-CODE-LIC-% license IDs by removing any legacy records
DELETE FROM license_events WHERE lid NOT LIKE 'DVX-ONE-CODE-LIC-%';
DELETE FROM licenses WHERE lid NOT LIKE 'DVX-ONE-CODE-LIC-%';
DELETE FROM client_installations
WHERE license_id IS NOT NULL
  AND license_id NOT LIKE 'DVX-ONE-CODE-LIC-%';
