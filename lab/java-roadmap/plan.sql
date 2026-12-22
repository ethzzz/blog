EXPLAIN SELECT id, done, priority FROM lab_task_sample
WHERE done = 0 ORDER BY priority, id LIMIT 20;
EXPLAIN SELECT id, title, done, priority FROM lab_task_sample
WHERE done = 0 ORDER BY priority, id LIMIT 20;
