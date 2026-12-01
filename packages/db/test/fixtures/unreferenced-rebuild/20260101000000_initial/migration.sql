CREATE TABLE `child` (
	`id` text PRIMARY KEY,
	`label` text,
	`parentId` text NOT NULL,
	CONSTRAINT `fk_child_parentId_parent_id_fk` FOREIGN KEY (`parentId`) REFERENCES `parent`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `parent` (
	`id` text PRIMARY KEY,
	`name` text
);
