USE mart;
CREATE TABLE sales (
 id BIGINT PRIMARY KEY, paid_day DATE NOT NULL, region VARCHAR(16) NOT NULL,
 city VARCHAR(16) NOT NULL, category VARCHAR(16) NOT NULL, channel VARCHAR(16) NOT NULL,
 amount_cents INT NOT NULL, refunded SMALLINT NOT NULL, INDEX ix_day(paid_day)
);
LOAD DATA INFILE '/var/lib/mysql-files/mall.csv' INTO TABLE sales
 CHARACTER SET utf8mb4 FIELDS TERMINATED BY ',' LINES TERMINATED BY '\n' IGNORE 1 LINES;
REVOKE ALL PRIVILEGES ON mart.* FROM 'analyst'@'%';
GRANT SELECT ON mart.sales TO 'analyst'@'%';
