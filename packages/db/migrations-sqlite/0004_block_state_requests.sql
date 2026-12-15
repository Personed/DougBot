CREATE TABLE `block_state_requests` (
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`client_request_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`digest` text NOT NULL,
	`result` text,
	`created_at` integer DEFAULT (pg_now()) NOT NULL,
	PRIMARY KEY(`org_id`, `user_id`, `client_request_id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `block_state_requests_created_at_idx` ON `block_state_requests` (`created_at`);