PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_child` (
	`id` text PRIMARY KEY,
	`label` text NOT NULL,
	`parentId` text NOT NULL,
	CONSTRAINT `fk_child_parentId_parent_id_fk` FOREIGN KEY (`parentId`) REFERENCES `parent`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
INSERT INTO `__new_child`(`id`, `label`, `parentId`) SELECT `id`, `label`, `parentId` FROM `child`;--> statement-breakpoint
DROP TABLE `child`;--> statement-breakpoint
ALTER TABLE `__new_child` RENAME TO `child`;--> statement-breakpoint
PRAGMA foreign_keys=ON;