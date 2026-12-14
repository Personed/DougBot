CREATE TABLE `payment_orders` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`provider` text DEFAULT 'mercadopago' NOT NULL,
	`provider_payment_id` text,
	`plan_type` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`currency` text DEFAULT 'BRL' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`qr_code_text` text,
	`qr_code_base64` text,
	`created_at` integer DEFAULT (pg_now()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `payment_orders_org_created_idx` ON `payment_orders` (`org_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `payment_orders_provider_payment_unique` ON `payment_orders` (`provider`,`provider_payment_id`);--> statement-breakpoint
CREATE TABLE `subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`plan_type` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`starts_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (pg_now()) NOT NULL,
	`updated_at` integer DEFAULT (pg_now()) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subscriptions_org_unique` ON `subscriptions` (`org_id`);--> statement-breakpoint
CREATE INDEX `subscriptions_status_expires_idx` ON `subscriptions` (`status`,`expires_at`);
