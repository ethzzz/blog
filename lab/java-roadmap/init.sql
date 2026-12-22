CREATE DATABASE task_mvc CHARACTER SET utf8mb4;
CREATE DATABASE task_api CHARACTER SET utf8mb4;
CREATE DATABASE workorder CHARACTER SET utf8mb4;
GRANT ALL ON task_mvc.* TO 'demo'@'%';
GRANT ALL ON task_api.* TO 'demo'@'%';
GRANT ALL ON workorder.* TO 'demo'@'%';
