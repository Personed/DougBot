CREATE TABLE IF NOT EXISTS `storyboard_previews` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`source_id` text NOT NULL,
	`client_request_id` text NOT NULL,
	`digest` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`version` integer NOT NULL,
	`rev` integer NOT NULL,
	`part` text NOT NULL,
	`format` text NOT NULL,
	`composition` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`attempt` text,
	`lease_until` integer,
	`staged` text,
	`artifact_id` text,
	`error` text,
	`created_at` integer DEFAULT (pg_now()) NOT NULL,
	`updated_at` integer DEFAULT (pg_now()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `storyboard_previews_org_id_status_idx` ON `storyboard_previews` (`org_id`,`status`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `storyboard_previews_status_lease_until_idx` ON `storyboard_previews` (`status`,`lease_until`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `storyboard_previews_updated_at_idx` ON `storyboard_previews` (`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `storyboard_previews_org_id_user_id_client_request_id_unique` ON `storyboard_previews` (`org_id`,`user_id`,`client_request_id`);
--> statement-breakpoint
-- The standalone storyboard migration had a later timestamp than the diagram migration.
CREATE TABLE IF NOT EXISTS `diagram_flow_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`version` integer NOT NULL,
	`revision` integer NOT NULL,
	`name` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`graph_hash` text NOT NULL,
	`graph` text NOT NULL,
	`stock_artifact_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`requested_by` text NOT NULL,
	`approval_id` text NOT NULL,
	`routine_id` text,
	`created_at` integer DEFAULT (pg_now()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`routine_id`) REFERENCES `routines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `diagram_flow_proposals_approval_id_unique` ON `diagram_flow_proposals` (`approval_id`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `diagram_flow_proposals_routine_id_unique` ON `diagram_flow_proposals` (`routine_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `diagram_flow_proposals_org_id_artifact_id_name_idx` ON `diagram_flow_proposals` (`org_id`,`artifact_id`,`name`);