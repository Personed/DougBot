ALTER TABLE `dashboard_widgets` ADD `block_source` text;--> statement-breakpoint
ALTER TABLE `dashboard_widgets` ADD `block_request_id` text;--> statement-breakpoint
ALTER TABLE `dashboard_widgets` ADD `block_request_digest` text;--> statement-breakpoint
CREATE UNIQUE INDEX `dashboard_widgets_block_request` ON `dashboard_widgets` (`org_id`,`created_by_user_id`,`block_request_id`);