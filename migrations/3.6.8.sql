-- Add an optional `tags` column to `work_task`.
-- The tags are stored as a comma-separated list (TypeORM `simple-array`)
-- and are used to filter the task list of an assigned work in the UI.
ALTER TABLE work_task
ADD COLUMN `tags` text CHARACTER
SET
	utf8mb4 COLLATE utf8mb4_bin NULL;

-- Browser push (Web Push) subscriptions, one row per browser/device.
CREATE TABLE
	push_subscription (
		`id` varchar(255) NOT NULL,
		`created_at` timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
		`updated_at` timestamp(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
		`endpoint` varchar(512) NOT NULL,
		`p256dh` varchar(255) NOT NULL,
		`auth` varchar(255) NOT NULL,
		`user_agent` varchar(255) DEFAULT NULL,
		`userId` varchar(255) DEFAULT NULL,
		PRIMARY KEY (`id`),
		UNIQUE KEY `uq_push_subscription_endpoint` (`endpoint`),
		KEY `fk_push_subscription_user` (`userId`),
		CONSTRAINT `fk_push_subscription_user` FOREIGN KEY (`userId`) REFERENCES `user` (`id`) ON UPDATE CASCADE ON DELETE CASCADE
	) ENGINE = InnoDB DEFAULT CHARSET = utf8mb3;

-- Flag whether a course material may be shown in the mobile app
-- (materials that talk about payments must be hidden there).
ALTER TABLE course_material
ADD COLUMN `is_mobile_visible` tinyint NOT NULL DEFAULT 1;

-- Remove duplicate task comments of assigned works (one comment per task),
-- keeping the one with the highest score, then the most recently updated one.
-- On prod run the READ COMMITTED variant first to avoid locking the table.
DROP TEMPORARY TABLE IF EXISTS tmp_awc_dupes;

CREATE TEMPORARY TABLE tmp_awc_dupes (
	`id` varchar(255) NOT NULL PRIMARY KEY,
	`assignedWorkId` varchar(255) NOT NULL,
	KEY (`assignedWorkId`)
);

INSERT INTO tmp_awc_dupes (`id`, `assignedWorkId`)
SELECT `id`, `assignedWorkId`
FROM (
	SELECT `id`, `assignedWorkId`,
		ROW_NUMBER() OVER (
			PARTITION BY `assignedWorkId`, `taskId`
			ORDER BY `score` DESC, `updated_at` DESC, `id` DESC
		) AS rn
	FROM assigned_work_comment
	WHERE `assignedWorkId` IS NOT NULL AND `taskId` IS NOT NULL
) ranked
WHERE rn > 1;

DELETE c FROM assigned_work_comment c
JOIN tmp_awc_dupes d ON d.`id` = c.`id`;

UPDATE assigned_work aw
JOIN (
	SELECT c.`assignedWorkId`, SUM(c.`score`) AS total
	FROM assigned_work_comment c
	JOIN (SELECT DISTINCT `assignedWorkId` FROM tmp_awc_dupes) a ON a.`assignedWorkId` = c.`assignedWorkId`
	GROUP BY c.`assignedWorkId`
) s ON s.`assignedWorkId` = aw.`id`
SET aw.`score` = s.total;

DROP TEMPORARY TABLE tmp_awc_dupes;

-- One comment per task of an assigned work
ALTER TABLE assigned_work_comment
ADD UNIQUE INDEX `UQ_awc_work_task` (`assignedWorkId`, `taskId`),
ALGORITHM = INPLACE, LOCK = NONE;
