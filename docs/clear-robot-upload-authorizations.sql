DELETE FROM uploads WHERE state <> 'consumed'
  AND member_id IN (SELECT id FROM members WHERE kind = 'bot');
SELECT COUNT(*) AS remaining FROM uploads WHERE state <> 'consumed'
  AND member_id IN (SELECT id FROM members WHERE kind = 'bot');
