CREATE TABLE `diagram_flow_proposals` (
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
CREATE UNIQUE INDEX `diagram_flow_proposals_approval_id_unique` ON `diagram_flow_proposals` (`approval_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `diagram_flow_proposals_routine_id_unique` ON `diagram_flow_proposals` (`routine_id`);--> statement-breakpoint
CREATE INDEX `diagram_flow_proposals_org_id_artifact_id_name_idx` ON `diagram_flow_proposals` (`org_id`,`artifact_id`,`name`);