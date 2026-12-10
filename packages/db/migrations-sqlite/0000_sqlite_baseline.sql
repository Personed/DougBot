CREATE TABLE `agent_groups` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`color` text DEFAULT 'graphite' NOT NULL,
	`icon` text DEFAULT 'person' NOT NULL,
	`lead_user_id` text,
	`backup_user_id` text,
	`instructions` text DEFAULT '' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`lead_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`backup_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `agent_groups_org_id_position_idx` ON `agent_groups` (`org_id`,`position`);--> statement-breakpoint
CREATE TABLE `agent_twins` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`created_by_user_id` text,
	`base` text DEFAULT '{}' NOT NULL,
	`fingerprint` text,
	`syncing_until` integer,
	`synced_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `agents` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`handle` text NOT NULL,
	`previous_handles` text DEFAULT '{}'::text[] NOT NULL,
	`role` text DEFAULT '' NOT NULL,
	`instructions` text DEFAULT '' NOT NULL,
	`skip_common_instructions` integer DEFAULT false NOT NULL,
	`house_template` text,
	`model` text NOT NULL,
	`task_limit` integer,
	`credential_id` text,
	`backup_models` text,
	`owner_user_id` text,
	`monthly_budget_nano_usd` integer,
	`audience_mode` text DEFAULT 'everyone' NOT NULL,
	`audience_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`audience_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`consultable` integer DEFAULT true NOT NULL,
	`editor_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`editor_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`autonomy_brakes` text DEFAULT '{}' NOT NULL,
	`proactivity` text DEFAULT '{}' NOT NULL,
	`merge_repos` text DEFAULT '[]' NOT NULL,
	`appearance` text,
	`photo` text,
	`setup` text,
	`machine_id` text,
	`mission_command_approval` text,
	`approvals_level` text DEFAULT 'risky' NOT NULL,
	`approvals_level_own` integer DEFAULT false NOT NULL,
	`never_ask_reason` text,
	`busy_message_mode` text,
	`brain` text DEFAULT 'model' NOT NULL,
	`brain_model` text,
	`brain_fallback` integer DEFAULT true NOT NULL,
	`brain_extra_usage` integer DEFAULT true NOT NULL,
	`brain_account_id` text,
	`brain_account_lent_by` text,
	`brain_account_pinned` integer DEFAULT false NOT NULL,
	`cli_session` integer DEFAULT false NOT NULL,
	`cli_access` text DEFAULT 'full' NOT NULL,
	`lab_from` text,
	`lab_optout` integer DEFAULT false NOT NULL,
	`goal` text,
	`brain_effort` text,
	`brain_speed` text DEFAULT 'standard' NOT NULL,
	`media_replies` integer DEFAULT true NOT NULL,
	`media_monthly_credits` integer DEFAULT 5000 NOT NULL,
	`media_ask_above` integer DEFAULT 500,
	`media_image_via` text DEFAULT 'wallet' NOT NULL,
	`voice` text,
	`live_call_notes` text,
	`call_voice` text,
	`house_voice` text,
	`gemini_voice` text,
	`context_tokens` integer,
	`browser_allowed_domains` text,
	`browser_machine_id` text,
	`browser_profile_id` text,
	`operator_hold_at` integer,
	`operator_hold_reason` text,
	`group_id` text,
	`group_position` integer DEFAULT 0 NOT NULL,
	`reports_to_agent_id` text,
	`twin_id` text,
	`twin_off` integer DEFAULT false NOT NULL,
	`builtin` text,
	`plan_for_others` integer DEFAULT false NOT NULL,
	`coordinator` integer DEFAULT false NOT NULL,
	`status_text` text,
	`status_emoji` text,
	`status_busy` integer DEFAULT false NOT NULL,
	`status_run_id` text,
	`status_until` integer,
	`status_source` text,
	`status_kind` text,
	`status_subject` text,
	`status_at` integer,
	`memory_review_epoch` integer DEFAULT 0 NOT NULL,
	`marketplace_source` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`archived_at` integer,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`credential_id`) REFERENCES `provider_credentials`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`group_id`) REFERENCES `agent_groups`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`reports_to_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`twin_id`) REFERENCES `agent_twins`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`machine_id`) REFERENCES `machines`(`org_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`org_id`,`brain_account_id`) REFERENCES `machine_accounts`(`org_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agents_one_coordinator` ON `agents` (`org_id`) WHERE "agents"."coordinator" and "agents"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `agents_one_right_hand` ON `agents` (`org_id`) WHERE "agents"."builtin" = 'right_hand';--> statement-breakpoint
CREATE UNIQUE INDEX `agents_org_id_handle_unique` ON `agents` (`org_id`,`handle`);--> statement-breakpoint
CREATE UNIQUE INDEX `agents_org_id_id_unique` ON `agents` (`org_id`,`id`);--> statement-breakpoint
CREATE TABLE `organization_settings` (
	`org_id` text PRIMARY KEY NOT NULL,
	`default_credential_id` text,
	`default_credential_ids` text DEFAULT '{}' NOT NULL,
	`router_model` text,
	`live_call_notes` text,
	`live_voice_engine` text,
	`live_voice_monthly_credits` integer,
	`house_ai` integer DEFAULT false NOT NULL,
	`house_ai_monthly_credits` integer,
	`wallet_off` text DEFAULT '{}'::text[] NOT NULL,
	`fixed_ip` integer DEFAULT false NOT NULL,
	`fixed_ip_status` text,
	`fixed_ip_proxy` text,
	`fixed_ip_renews_at` integer,
	`phone_engine` text DEFAULT 'gpt-live' NOT NULL,
	`meeting_speech` text,
	`meeting_egress_mode` text DEFAULT 'direct' NOT NULL,
	`meeting_platforms` text DEFAULT '{"google_meet":true,"microsoft_teams":true}' NOT NULL,
	`meeting_display_name` text DEFAULT 'DougBot Notes' NOT NULL,
	`meeting_logo_camera` integer DEFAULT true NOT NULL,
	`summary_model` text,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`team_size` text,
	`default_agent_budget_nano_usd` integer DEFAULT 50000000000 NOT NULL,
	`person_limits` text DEFAULT '{}' NOT NULL,
	`action_check` integer DEFAULT true NOT NULL,
	`auto_models` text DEFAULT '{}' NOT NULL,
	`gifs` integer DEFAULT true NOT NULL,
	`gif_rating` text DEFAULT 'g' NOT NULL,
	`agent_stickers` integer DEFAULT true NOT NULL,
	`agent_media` text DEFAULT 'sometimes' NOT NULL,
	`agent_setup` text,
	`voice_messages` integer DEFAULT true NOT NULL,
	`agents_improve_skills` integer DEFAULT true NOT NULL,
	`mode` text DEFAULT 'team' NOT NULL,
	`agent_co_author` integer DEFAULT true NOT NULL,
	`team_watch` integer DEFAULT true NOT NULL,
	`welcome_people` integer DEFAULT true NOT NULL,
	`hidden_tools` text DEFAULT '{}'::text[] NOT NULL,
	`portal_notice_number` text,
	`portal_notice_number_by` text,
	`doug_team` text,
	`separate_operation` integer DEFAULT false NOT NULL,
	`cli_session_default` integer,
	`lab_path` text,
	`kept_names` text DEFAULT '{}'::text[] NOT NULL,
	`agent_mail_name` text,
	`approvals_level` text DEFAULT 'risky' NOT NULL,
	`instinct_mode` integer DEFAULT true NOT NULL,
	`x_replies_agent_id` text,
	`purchase_limit_cents` integer,
	`common_instructions` text DEFAULT '' NOT NULL,
	`busy_message_mode` text DEFAULT 'steer' NOT NULL,
	`memory_review_interval` integer,
	`skill_learning_mode` text,
	`channel_lead_mode` text DEFAULT 'off' NOT NULL,
	`usage_caps` text DEFAULT '{}' NOT NULL,
	`guardrails` text DEFAULT '{}' NOT NULL,
	`access_review_every_months` integer,
	`data_catalog` text DEFAULT '{}' NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`default_credential_id`) REFERENCES `provider_credentials`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`portal_notice_number`) REFERENCES `whatsapp_accounts`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`portal_notice_number_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `provider_credentials` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`provider` text NOT NULL,
	`label` text NOT NULL,
	`secret_ciphertext` text NOT NULL,
	`wrapped_data_key` text NOT NULL,
	`kek_id` text NOT NULL,
	`workspace_id` text,
	`options` text DEFAULT '{}' NOT NULL,
	`key_hint` text NOT NULL,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`revoked_at` integer,
	`refused_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `provider_credentials_org_id_idx` ON `provider_credentials` (`org_id`);--> statement-breakpoint
CREATE TABLE `right_hand_brains` (
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`brain` text NOT NULL,
	`brain_model` text,
	`brain_account_id` text NOT NULL,
	`brain_account_lent_by` text,
	`brain_effort` text,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `user_id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`brain_account_lent_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`user_id`) REFERENCES `organization_members`(`org_id`,`user_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`brain_account_id`) REFERENCES `machine_accounts`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `right_hand_brains_org_id_brain_account_id_idx` ON `right_hand_brains` (`org_id`,`brain_account_id`);--> statement-breakpoint
CREATE TABLE `right_hand_seats` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`removed_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `right_hand_seats_one_live` ON `right_hand_seats` (`org_id`,`user_id`) WHERE "right_hand_seats"."removed_at" is null;--> statement-breakpoint
CREATE TABLE `access_review_items` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`review_id` text NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`connection_id` text,
	`scope` text NOT NULL,
	`decision` text,
	`decided_by` text,
	`decided_at` integer,
	FOREIGN KEY (`review_id`) REFERENCES `access_reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `access_review_items_review_id_idx` ON `access_review_items` (`review_id`);--> statement-breakpoint
CREATE INDEX `access_review_items_org_id_agent_id_idx` ON `access_review_items` (`org_id`,`agent_id`);--> statement-breakpoint
CREATE TABLE `access_reviews` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`period` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`opened_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`opened_by` text,
	`closed_at` integer,
	`closed_by` text,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `access_reviews_org_id_opened_at_idx` ON `access_reviews` (`org_id`,`opened_at`);--> statement-breakpoint
CREATE TABLE `ai_impact_assessments` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`answers` text NOT NULL,
	`risk_tier` text NOT NULL,
	`review_every_days` integer NOT NULL,
	`reach` text NOT NULL,
	`assessed_by` text NOT NULL,
	`assessed_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_impact_assessments_org_id_agent_id_assessed_at_idx` ON `ai_impact_assessments` (`org_id`,`agent_id`,`assessed_at`);--> statement-breakpoint
CREATE TABLE `ai_incident_audit_links` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`incident_id` text NOT NULL,
	`org_id` text NOT NULL,
	`audit_id` text,
	`operation_id` text,
	FOREIGN KEY (`incident_id`) REFERENCES `ai_incidents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_incident_audit_links_incident_id_idx` ON `ai_incident_audit_links` (`incident_id`);--> statement-breakpoint
CREATE TABLE `ai_incidents` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`title` text NOT NULL,
	`severity` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`cause` text DEFAULT '' NOT NULL,
	`fix` text DEFAULT '' NOT NULL,
	`prevention` text DEFAULT '' NOT NULL,
	`system_key` text,
	`opened_by` text,
	`opened_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`closed_by` text,
	`closed_at` integer,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_incidents_org_id_opened_at_idx` ON `ai_incidents` (`org_id`,`opened_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `ai_incidents_system_key` ON `ai_incidents` (`org_id`,`system_key`) WHERE `system_key` is not null;--> statement-breakpoint
CREATE TABLE `ai_limit_alerts` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`account_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`kind` text NOT NULL,
	`agent_ids` text DEFAULT '[]' NOT NULL,
	`started_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`seen_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`until` integer,
	`notified_at` integer,
	`ended_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ai_limit_alerts_org_id_account_id_idx` ON `ai_limit_alerts` (`org_id`,`account_id`);--> statement-breakpoint
CREATE TABLE `app_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`client_id` text,
	`display_kind` text NOT NULL,
	`display_name` text NOT NULL,
	`display_host` text,
	`brand` text,
	`scopes` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`consented_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	`revoked_by` text,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`client_id`) REFERENCES `oauth_app_clients`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "app_grants_kind" CHECK("app_grants"."kind" in ('oauth', 'token'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `app_grants_oauth_unique` ON `app_grants` (`user_id`,`org_id`,`client_id`) WHERE "app_grants"."kind" = 'oauth';--> statement-breakpoint
CREATE INDEX `app_grants_active_idx` ON `app_grants` (`org_id`,`user_id`) WHERE "app_grants"."revoked_at" is null;--> statement-breakpoint
CREATE TABLE `app_sends` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`grant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`message_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`grant_id`) REFERENCES `app_grants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `app_sends_org_id_user_id_expression_idx` ON `app_sends` (`org_id`,`user_id`,"created_at" desc);--> statement-breakpoint
CREATE INDEX `app_sends_message_id_idx` ON `app_sends` (`message_id`);--> statement-breakpoint
CREATE TABLE `app_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`grant_id` text NOT NULL,
	`kind` text NOT NULL,
	`token_hash` text NOT NULL,
	`family_id` text NOT NULL,
	`parent_id` text,
	`request_id` text,
	`scopes` text,
	`access_seconds` integer,
	`expires_at` integer,
	`used_at` integer,
	`revoked_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`grant_id`) REFERENCES `app_grants`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "app_tokens_kind" CHECK("app_tokens"."kind" in ('access', 'refresh', 'personal'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `app_tokens_token_hash_unique` ON `app_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `app_tokens_grant_id_idx` ON `app_tokens` (`grant_id`);--> statement-breakpoint
CREATE INDEX `app_tokens_family_id_idx` ON `app_tokens` (`family_id`);--> statement-breakpoint
CREATE INDEX `app_tokens_request_id_idx` ON `app_tokens` (`request_id`);--> statement-breakpoint
CREATE TABLE `oauth_app_clients` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`name` text,
	`redirect_uris` text NOT NULL,
	`fetched_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_used_at` integer,
	CONSTRAINT "oauth_app_clients_kind" CHECK("oauth_app_clients"."kind" in ('dcr', 'cimd'))
);
--> statement-breakpoint
CREATE INDEX `oauth_app_clients_kind_last_used_at_idx` ON `oauth_app_clients` (`kind`,`last_used_at`);--> statement-breakpoint
CREATE TABLE `oauth_app_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text,
	`client_id` text NOT NULL,
	`redirect_uri` text NOT NULL,
	`state` text,
	`code_challenge` text NOT NULL,
	`scopes` text NOT NULL,
	`resource` text,
	`user_id` text,
	`decided_at` integer,
	`code_hash` text,
	`code_expires_at` integer,
	`code_used_at` integer,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`client_id`) REFERENCES `oauth_app_clients`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_app_requests_code_hash_unique` ON `oauth_app_requests` (`code_hash`);--> statement-breakpoint
CREATE INDEX `oauth_app_requests_expires_at_idx` ON `oauth_app_requests` (`expires_at`);--> statement-breakpoint
CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `accounts_user_id_idx` ON `accounts` (`user_id`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL,
	`token` text NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	`active_organization_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_token_unique` ON `sessions` (`token`);--> statement-breakpoint
CREATE INDEX `sessions_user_id_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`locale` text,
	`locale_auto` integer DEFAULT true NOT NULL,
	`blocked_at` integer,
	`blocked_reason` text,
	`deletion_due_at` integer,
	`deletion_requested_at` integer,
	`work_area` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_unique` ON `users` (`email`);--> statement-breakpoint
CREATE TABLE `verifications` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verifications_identifier_idx` ON `verifications` (`identifier`);--> statement-breakpoint
CREATE TABLE `browser_handoffs` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`run_id` text,
	`machine_id` text NOT NULL,
	`screen` text DEFAULT 'browser' NOT NULL,
	`kind` text NOT NULL,
	`instructions` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`requested_for_user_id` text,
	`controller_user_id` text,
	`seat_user_id` text,
	`note` text,
	`expires_at` integer NOT NULL,
	`page_read_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`requested_for_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`controller_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`seat_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`machine_id`) REFERENCES `machines`(`org_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `browser_handoffs_org_id_status_idx` ON `browser_handoffs` (`org_id`,`status`);--> statement-breakpoint
CREATE INDEX `browser_handoffs_agent_id_status_idx` ON `browser_handoffs` (`agent_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `browser_handoffs_one_open_screen` ON `browser_handoffs` (`agent_id`,`screen`,coalesce("seat_user_id", '')) WHERE "browser_handoffs"."status" in ('pending', 'active');--> statement-breakpoint
CREATE TABLE `browser_profile_grants` (
	`org_id` text NOT NULL,
	`profile_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`granted_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`profile_id`, `agent_id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`granted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`profile_id`) REFERENCES `browser_profiles`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `browser_profile_grants_agent_id_idx` ON `browser_profile_grants` (`agent_id`);--> statement-breakpoint
CREATE TABLE `browser_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`name` text NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`deleted_at` integer,
	`held_by_run_id` text,
	`held_by_agent_id` text,
	`held_by_user_id` text,
	`held_until` integer,
	`held_since` integer,
	`last_used_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`machine_id`) REFERENCES `machines`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `browser_profiles_name` ON `browser_profiles` (`org_id`,lower("name")) WHERE "browser_profiles"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `browser_profiles_held_by_run_id_idx` ON `browser_profiles` (`held_by_run_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `browser_profiles_org_id_id_unique` ON `browser_profiles` (`org_id`,`id`);--> statement-breakpoint
CREATE TABLE `bug_report_invites` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`label` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`used_at` integer,
	`used_by_user_id` text,
	`revoked_at` integer,
	`last_seen_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`used_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bug_report_invites_token_hash_unique` ON `bug_report_invites` (`token_hash`);--> statement-breakpoint
CREATE INDEX `bug_report_invites_org_id_idx` ON `bug_report_invites` (`org_id`);--> statement-breakpoint
CREATE TABLE `machine_calibrations` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`area` text NOT NULL,
	`mode` text NOT NULL,
	`cause` text,
	`error` text,
	`recommendation` text,
	`recommended_level` text,
	`applied_level` text,
	`applied_limits` text,
	`previous_limits` text,
	`applied_at` integer,
	`requested_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `machine_calibrations_machine` ON `machine_calibrations` (`machine_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `channel_categories` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channel_categories_org_id_id_unique` ON `channel_categories` (`org_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_categories_org_id_name_unique` ON `channel_categories` (`org_id`,`name`);--> statement-breakpoint
CREATE TABLE `channel_members` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`user_id` text,
	`agent_id` text,
	`auto_reply` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`channel_id`) REFERENCES `channels`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "channel_members_one_member" CHECK(("channel_members"."user_id" is null) <> ("channel_members"."agent_id" is null))
);
--> statement-breakpoint
CREATE INDEX `channel_members_user_id_idx` ON `channel_members` (`user_id`);--> statement-breakpoint
CREATE INDEX `channel_members_agent_id_idx` ON `channel_members` (`agent_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_members_channel_id_user_id_unique` ON `channel_members` (`channel_id`,`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_members_channel_id_agent_id_unique` ON `channel_members` (`channel_id`,`agent_id`);--> statement-breakpoint
CREATE TABLE `channel_permission_overrides` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`role_id` text,
	`user_id` text,
	`allow` text DEFAULT '{}'::text[] NOT NULL,
	`deny` text DEFAULT '{}'::text[] NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`,`channel_id`) REFERENCES `channels`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`role_id`) REFERENCES `org_roles`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`user_id`) REFERENCES `organization_members`(`org_id`,`user_id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "channel_permission_overrides_one_target" CHECK(("channel_permission_overrides"."role_id" is null) <> ("channel_permission_overrides"."user_id" is null)),
	CONSTRAINT "channel_permission_overrides_keys" CHECK(not ("channel_permission_overrides"."allow" && "channel_permission_overrides"."deny") and "channel_permission_overrides"."allow" <@ array['post', 'talk_to_agents', 'manage_channels']::text[]
        and "channel_permission_overrides"."deny" <@ array['post', 'talk_to_agents', 'manage_channels']::text[])
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channel_permission_overrides_channel_id_role_id_unique` ON `channel_permission_overrides` (`channel_id`,`role_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channel_permission_overrides_channel_id_user_id_unique` ON `channel_permission_overrides` (`channel_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `channel_reads` (
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`user_id` text NOT NULL,
	`last_read_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`muted` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`channel_id`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`channel_id`) REFERENCES `channels`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `channels` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`display_name` text,
	`icon` text,
	`topic` text DEFAULT '' NOT NULL,
	`visibility` text DEFAULT 'public' NOT NULL,
	`audience_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`kind` text DEFAULT 'channel' NOT NULL,
	`dm_key` text,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`archived_at` integer,
	`deleted_at` integer,
	`category_id` text,
	`position` integer DEFAULT 0 NOT NULL,
	`reply_in_threads` integer DEFAULT false NOT NULL,
	`lead_mode` text DEFAULT 'inherit' NOT NULL,
	`lead_agent_id` text,
	`isolated` integer DEFAULT false NOT NULL,
	`browser_mode` text DEFAULT 'members' NOT NULL,
	`browser_agent_id` text,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`category_id`) REFERENCES `channel_categories`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`lead_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`browser_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `channels_org_id_name_unique` ON `channels` (`org_id`,`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `channels_org_id_id_unique` ON `channels` (`org_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `channels_org_id_dm_key_unique` ON `channels` (`org_id`,`dm_key`);--> statement-breakpoint
CREATE TABLE `message_client_ids` (
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`message_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `user_id`, `client_id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `message_client_ids_created_at_idx` ON `message_client_ids` (`created_at`);--> statement-breakpoint
CREATE TABLE `message_pins` (
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`message_id` text NOT NULL,
	`message_created_at` integer NOT NULL,
	`pinned_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`channel_id`, `message_id`),
	FOREIGN KEY (`pinned_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`channel_id`) REFERENCES `channels`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `message_pins_channel_id_created_at_idx` ON `message_pins` (`channel_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`author_type` text NOT NULL,
	`author_user_id` text,
	`author_agent_id` text,
	`body` text NOT NULL,
	`mentioned_agent_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`mentioned_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`hop` integer DEFAULT 0 NOT NULL,
	`stretch_id` text,
	`agent_run_id` text,
	`meta` text DEFAULT '{}' NOT NULL,
	`origin` text DEFAULT 'unknown' NOT NULL,
	`edited_at` integer,
	`deleted_at` integer,
	PRIMARY KEY(`id`, `created_at`),
	FOREIGN KEY (`author_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`author_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`channel_id`) REFERENCES `channels`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "messages_author" CHECK(("messages"."author_type" = 'person' and "messages"."author_agent_id" is null) or ("messages"."author_type" = 'agent' and "messages"."author_user_id" is null) or ("messages"."author_type" = 'app' and "messages"."author_user_id" is null and "messages"."author_agent_id" is null))
);
--> statement-breakpoint
CREATE INDEX `messages_channel_id_created_at_idx` ON `messages` (`channel_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `messages_thread_id_created_at_idx` ON `messages` (`thread_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `messages_channel_id_thread_id_created_at_idx` ON `messages` (`channel_id`,`thread_id`,`created_at`) WHERE "messages"."thread_id" is not null;--> statement-breakpoint
CREATE INDEX `messages_author_user_id_idx` ON `messages` (`author_user_id`) WHERE "messages"."author_user_id" is not null;--> statement-breakpoint
CREATE INDEX `messages_author_agent_id_idx` ON `messages` (`author_agent_id`) WHERE "messages"."author_agent_id" is not null;--> statement-breakpoint
CREATE INDEX `messages_agent_run_id_idx` ON `messages` (`agent_run_id`) WHERE "messages"."agent_run_id" is not null;--> statement-breakpoint
CREATE TABLE `thread_follows` (
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`root_message_id` text NOT NULL,
	`user_id` text NOT NULL,
	`following` integer NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`root_message_id`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`channel_id`) REFERENCES `channels`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `thread_reads` (
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`root_message_id` text NOT NULL,
	`user_id` text NOT NULL,
	`last_read_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`root_message_id`, `user_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`channel_id`) REFERENCES `channels`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `threads` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`root_message_id` text NOT NULL,
	`title` text,
	`title_auto` integer DEFAULT false NOT NULL,
	`resolved_suggested_at` integer,
	`state` text DEFAULT 'open' NOT NULL,
	`opened_by_reply_at` integer,
	`created_by` text,
	`closed_by` text,
	`closed_at` integer,
	`archived_by` text,
	`archived_at` integer,
	`context_channel_id` text,
	`context_first_message_id` text,
	`context_last_message_id` text,
	`context_first_at` integer,
	`context_last_at` integer,
	`context_excluded_message_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`context_moved` integer DEFAULT false NOT NULL,
	`context_moved_message_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`closed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`archived_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`context_channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`channel_id`) REFERENCES `channels`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `threads_org_id_channel_id_state_idx` ON `threads` (`org_id`,`channel_id`,`state`);--> statement-breakpoint
CREATE UNIQUE INDEX `threads_org_id_root_message_id_unique` ON `threads` (`org_id`,`root_message_id`);--> statement-breakpoint
CREATE TABLE `agent_cli_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`conversation` text NOT NULL,
	`brain` text NOT NULL,
	`session_id` text NOT NULL,
	`replaced_from` text,
	`machine_id` text NOT NULL,
	`account_id` text,
	`state` text DEFAULT 'live' NOT NULL,
	`delivered` text,
	`turns` integer DEFAULT 0 NOT NULL,
	`reviewed_turns` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_turn_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`unloaded_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_cli_sessions_org_id_agent_id_conversation_brain_idx` ON `agent_cli_sessions` (`org_id`,`agent_id`,`conversation`,`brain`);--> statement-breakpoint
CREATE INDEX `agent_cli_sessions_state_last_turn_at_idx` ON `agent_cli_sessions` (`state`,`last_turn_at`);--> statement-breakpoint
CREATE TABLE `agent_work_events` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`run_id` text NOT NULL,
	`seq` integer NOT NULL,
	`type` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_work_events_run_id_seq_idx` ON `agent_work_events` (`run_id`,`seq`);--> statement-breakpoint
CREATE INDEX `agent_work_events_org_id_agent_id_created_at_idx` ON `agent_work_events` (`org_id`,`agent_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `brain_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_root_id` text,
	`provider` text NOT NULL,
	`machine_id` text,
	`account_id` text,
	`pinned_model` text,
	`standing_key` text,
	`last_used_tokens` integer,
	`context_window` integer,
	`compaction_pending` integer DEFAULT false NOT NULL,
	`compaction_stopped_reason` text,
	`ineffective_compactions` integer DEFAULT 0 NOT NULL,
	`failed_compactions` integer DEFAULT 0 NOT NULL,
	`last_compacted_tokens` integer,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `brain_sessions_org_id_agent_id_channel_id_thread_root_id_idx` ON `brain_sessions` (`org_id`,`agent_id`,`channel_id`,`thread_root_id`);--> statement-breakpoint
CREATE TABLE `company_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`whatsapp` text NOT NULL,
	`company` text NOT NULL,
	`team_size` text NOT NULL,
	`interests` text DEFAULT '[]' NOT NULL,
	`message` text DEFAULT '' NOT NULL,
	`locale` text DEFAULT 'en' NOT NULL,
	`source` text DEFAULT 'companies' NOT NULL,
	`consent_at` integer NOT NULL,
	`consent_version` text NOT NULL,
	`confirmed_at` integer,
	`confirm_token_hash` text,
	`confirm_sent_at` integer,
	`confirm_sends` integer DEFAULT 0 NOT NULL,
	`resend_at` integer,
	`resend_token_hash` text,
	`resend_data` text,
	`confirmed_updated_at` integer,
	`delete_token_hash` text,
	`delete_token_at` integer,
	`status` text DEFAULT 'new' NOT NULL,
	`client_code` text,
	`notes` text DEFAULT '' NOT NULL,
	`invited_at` integer,
	`invited_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`invited_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `company_requests_email` ON `company_requests` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `company_requests_client_code` ON `company_requests` (`client_code`) WHERE "company_requests"."client_code" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `company_requests_confirm_token` ON `company_requests` (`confirm_token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `company_requests_delete_token` ON `company_requests` (`delete_token_hash`) WHERE "company_requests"."delete_token_hash" is not null;--> statement-breakpoint
CREATE INDEX `company_requests_status` ON `company_requests` (`status`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `company_requests_created` ON `company_requests` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `company_requests_retention` ON `company_requests` (`status`,`updated_at`);--> statement-breakpoint
CREATE TABLE `composio_relay_accounts` (
	`connected_account_id` text PRIMARY KEY NOT NULL,
	`installation_id` text NOT NULL,
	`toolkit` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`installation_id`) REFERENCES `composio_relay_installations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `composio_relay_accounts_installation_id_idx` ON `composio_relay_accounts` (`installation_id`);--> statement-breakpoint
CREATE TABLE `composio_relay_installations` (
	`id` text PRIMARY KEY NOT NULL,
	`secret_hash` text NOT NULL,
	`webhook_secret` text NOT NULL,
	`public_url` text,
	`version` text,
	`month` text,
	`month_calls` integer DEFAULT 0 NOT NULL,
	`calls` integer DEFAULT 0 NOT NULL,
	`connections` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_seen_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`blocked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `composio_relay_installations_secret_hash_unique` ON `composio_relay_installations` (`secret_hash`);--> statement-breakpoint
CREATE TABLE `composio_relay_triggers` (
	`trigger_id` text PRIMARY KEY NOT NULL,
	`installation_id` text NOT NULL,
	`connected_account_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`installation_id`) REFERENCES `composio_relay_installations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `composio_relay_triggers_installation_id_idx` ON `composio_relay_triggers` (`installation_id`);--> statement-breakpoint
CREATE TABLE `composio_relay_usage_days` (
	`day` text NOT NULL,
	`installation_id` text NOT NULL,
	`toolkit` text NOT NULL,
	`executions` integer DEFAULT 0 NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`connections` integer DEFAULT 0 NOT NULL,
	`events` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `installation_id`, `toolkit`),
	FOREIGN KEY (`installation_id`) REFERENCES `composio_relay_installations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `instance_composio_relay` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`relay_url` text NOT NULL,
	`instance_id` text NOT NULL,
	`secret` text NOT NULL,
	`webhook_secret` text NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	CONSTRAINT "instance_composio_relay_one_row" CHECK("instance_composio_relay"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `connection_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`run_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`message_id` text,
	`requested_for_user_id` text,
	`service` text NOT NULL,
	`label` text NOT NULL,
	`why` text NOT NULL,
	`next_step` text NOT NULL,
	`asked_user_ids` text DEFAULT '[]' NOT NULL,
	`state` text DEFAULT 'waiting' NOT NULL,
	`connection_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`expires_at` integer NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_for_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `connection_requests_org_id_state_idx` ON `connection_requests` (`org_id`,`state`);--> statement-breakpoint
CREATE INDEX `connection_requests_run_id_idx` ON `connection_requests` (`run_id`);--> statement-breakpoint
CREATE TABLE `composio_usage` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`month` text NOT NULL,
	`calls` integer DEFAULT 0 NOT NULL,
	`capped_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `composio_usage_org_month` ON `composio_usage` (`org_id`,`month`);--> statement-breakpoint
CREATE TABLE `composio_usage_days` (
	`day` text NOT NULL,
	`toolkit` text NOT NULL,
	`org_id` text NOT NULL,
	`action` text NOT NULL,
	`executions` integer DEFAULT 0 NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`events` integer DEFAULT 0 NOT NULL,
	`connections` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `toolkit`, `org_id`, `action`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `composio_usage_days_org_id_idx` ON `composio_usage_days` (`org_id`);--> statement-breakpoint
CREATE TABLE `connector_connections` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`connector` text NOT NULL,
	`label` text NOT NULL,
	`server_url` text NOT NULL,
	`auth_type` text NOT NULL,
	`secret_ciphertext` text,
	`wrapped_data_key` text,
	`kek_id` text,
	`token_expires_at` integer,
	`account_label` text,
	`account_id` text,
	`tool_prefix` text NOT NULL,
	`reviewed_at` integer,
	`oauth_client_id` text,
	`resource` text,
	`refreshing_until` integer,
	`icon` text,
	`composio_account_id` text,
	`header_names` text,
	`oauth_scopes` text,
	`status` text DEFAULT 'active' NOT NULL,
	`last_error` text,
	`sign_in_id` text,
	`carried_from_id` text,
	`composio_user_org_id` text,
	`created_by_user_id` text,
	`owner_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sign_in_id`) REFERENCES `connector_sign_ins`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connector_connections_one_active` ON `connector_connections` (`org_id`,`connector`,coalesce("owner_user_id", '')) WHERE "connector_connections"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `connector_connections_tool_prefix` ON `connector_connections` (`org_id`,`tool_prefix`) WHERE "connector_connections"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX `connector_connections_org_id_idx` ON `connector_connections` (`org_id`);--> statement-breakpoint
CREATE INDEX `connector_connections_composio_account_id_idx` ON `connector_connections` (`composio_account_id`);--> statement-breakpoint
CREATE INDEX `connector_connections_sign_in_id_idx` ON `connector_connections` (`sign_in_id`);--> statement-breakpoint
CREATE TABLE `connector_sign_ins` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`user_id` text,
	`refreshing_until` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `connector_tool_pins` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`tool_name` text NOT NULL,
	`fingerprint` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`input_schema` text NOT NULL,
	`pinned_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`pending_fingerprint` text,
	`pending_description` text,
	`pending_schema` text,
	`changed_at` integer,
	FOREIGN KEY (`connection_id`) REFERENCES `connector_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `connector_tool_pins_connection_id_idx` ON `connector_tool_pins` (`connection_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `connector_tool_pins_org_id_connection_id_tool_name_unique` ON `connector_tool_pins` (`org_id`,`connection_id`,`tool_name`);--> statement-breakpoint
CREATE TABLE `connector_usage_days` (
	`day` text NOT NULL,
	`connector` text NOT NULL,
	`via` text NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`tool` text NOT NULL,
	`calls` integer DEFAULT 0 NOT NULL,
	`errors` integer DEFAULT 0 NOT NULL,
	`approvals_asked` integer DEFAULT 0 NOT NULL,
	`approvals_given` integer DEFAULT 0 NOT NULL,
	`cost_nano_usd` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`day`, `connector`, `via`, `org_id`, `agent_id`, `tool`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `connector_usage_days_org_id_idx` ON `connector_usage_days` (`org_id`);--> statement-breakpoint
CREATE TABLE `custom_tools` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`read_only_hint` integer,
	`destructive_hint` integer,
	`suggested_access` text,
	`access` text,
	`label` text DEFAULT '' NOT NULL,
	`first_seen_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`removed_at` integer,
	`suggestion_source` text,
	`suggestion_reason` text,
	`sensitive` integer DEFAULT false NOT NULL,
	`confirmed_at` integer,
	FOREIGN KEY (`connection_id`) REFERENCES `connector_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `custom_tools_org_id_idx` ON `custom_tools` (`org_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `custom_tools_connection_id_name_unique` ON `custom_tools` (`connection_id`,`name`);--> statement-breakpoint
CREATE TABLE `github_app_installations` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`installation_id` integer NOT NULL,
	`account_login` text NOT NULL,
	`account_type` text NOT NULL,
	`repository_selection` text DEFAULT 'selected' NOT NULL,
	`suspended_at` integer,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `github_app_installations_installation_id_unique` ON `github_app_installations` (`installation_id`);--> statement-breakpoint
CREATE INDEX `github_app_installations_org_id_idx` ON `github_app_installations` (`org_id`);--> statement-breakpoint
CREATE TABLE `github_items` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`repo` text NOT NULL,
	`number` integer NOT NULL,
	`agent_id` text NOT NULL,
	`authored` integer DEFAULT false NOT NULL,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`run_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `github_items_org_id_repo_number_unique` ON `github_items` (`org_id`,`repo`,`number`);--> statement-breakpoint
CREATE TABLE `oauth_clients` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`issuer` text NOT NULL,
	`authorization_endpoint` text NOT NULL,
	`token_endpoint` text NOT NULL,
	`client_id` text NOT NULL,
	`secret_ciphertext` text,
	`wrapped_data_key` text,
	`kek_id` text,
	`scope` text,
	`token_auth_method` text,
	`redirect_uri` text,
	`client_name` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_clients_org_issuer_client` ON `oauth_clients` (`org_id`,`issuer`,`redirect_uri`,`client_name`);--> statement-breakpoint
CREATE TABLE `oauth_states` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`connector` text NOT NULL,
	`user_id` text NOT NULL,
	`state_hash` text NOT NULL,
	`verifier_ciphertext` text,
	`wrapped_data_key` text,
	`kek_id` text,
	`server_url` text,
	`return_to` text DEFAULT '/' NOT NULL,
	`oauth_client_id` text,
	`resource` text,
	`label` text,
	`connection_id` text,
	`composio_account_id` text,
	`personal` integer DEFAULT false NOT NULL,
	`oauth_scopes` text,
	`expires_at` integer NOT NULL,
	`used_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauth_states_state_hash_unique` ON `oauth_states` (`state_hash`);--> statement-breakpoint
CREATE INDEX `oauth_states_org_id_idx` ON `oauth_states` (`org_id`);--> statement-breakpoint
CREATE TABLE `telegram_updates` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`update_id` integer,
	`chat_id` text NOT NULL,
	`chat_type` text NOT NULL,
	`chat_title` text,
	`sender_name` text,
	`sender_id` text,
	`message_id` integer,
	`text` text,
	`kind` text NOT NULL,
	`status` text,
	`received_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connection_id`) REFERENCES `connector_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `telegram_updates_connection_id_chat_id_received_at_idx` ON `telegram_updates` (`connection_id`,`chat_id`,`received_at`);--> statement-breakpoint
CREATE INDEX `telegram_updates_received_at_idx` ON `telegram_updates` (`received_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `telegram_updates_connection_id_update_id_unique` ON `telegram_updates` (`connection_id`,`update_id`);--> statement-breakpoint
CREATE TABLE `agent_learning_days` (
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`day` text NOT NULL,
	`jobs` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`agent_id`, `day`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_learning_days_org_id_idx` ON `agent_learning_days` (`org_id`);--> statement-breakpoint
CREATE TABLE `context_items` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`scope_type` text NOT NULL,
	`scope_id` text,
	`agent_id` text,
	`subject_key` text DEFAULT '' NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`content` text NOT NULL,
	`source_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`channel_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`trust` text DEFAULT 'high' NOT NULL,
	`verified` integer DEFAULT true NOT NULL,
	`evidence` text DEFAULT '[]' NOT NULL,
	`confidence` real DEFAULT 0.7 NOT NULL,
	`relevance` real DEFAULT 0.5 NOT NULL,
	`use_count` integer DEFAULT 0 NOT NULL,
	`recurrence` integer DEFAULT 1 NOT NULL,
	`last_used_at` integer,
	`pinned` integer DEFAULT false NOT NULL,
	`related_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`disputed` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`superseded_by` text,
	`version` integer DEFAULT 1 NOT NULL,
	`covers_until` integer,
	`created_by_kind` text DEFAULT 'job' NOT NULL,
	`created_by_id` text,
	`proposed_at` integer,
	`twin_key` text,
	`reach` text,
	`inclusion` text,
	`user_controlled` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `context_items_org_id_kind_status_idx` ON `context_items` (`org_id`,`kind`,`status`);--> statement-breakpoint
CREATE INDEX `context_items_org_id_scope_type_scope_id_idx` ON `context_items` (`org_id`,`scope_type`,`scope_id`);--> statement-breakpoint
CREATE INDEX `context_items_agent_id_status_idx` ON `context_items` (`agent_id`,`status`);--> statement-breakpoint
CREATE INDEX `context_items_org_id_subject_key_idx` ON `context_items` (`org_id`,`subject_key`);--> statement-breakpoint
CREATE TABLE `context_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`target` text NOT NULL,
	`agent_id` text,
	`proposed_by_agent_id` text,
	`base_hash` text NOT NULL,
	`proposed_text` text NOT NULL,
	`diff` text NOT NULL,
	`access` text,
	`settings` text,
	`requested_by_user_id` text,
	`asked_at` integer,
	`rationale` text NOT NULL,
	`skill_path` text,
	`routine` text,
	`item_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`decided_by_user_id` text,
	`decided_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`proposed_by_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`requested_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`decided_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `context_proposals_org_id_status_idx` ON `context_proposals` (`org_id`,`status`);--> statement-breakpoint
CREATE TABLE `context_usage` (
	`org_id` text NOT NULL,
	`run_id` text NOT NULL,
	`item_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`run_id`, `item_id`)
);
--> statement-breakpoint
CREATE INDEX `context_usage_item_id_idx` ON `context_usage` (`item_id`);--> statement-breakpoint
CREATE TABLE `memory_cleanup_proposals` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`status` text NOT NULL,
	`plan` text NOT NULL,
	`snapshot` text,
	`decided_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`applied_at` integer,
	`reverted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `memory_cleanup_proposals_org_agent_idx` ON `memory_cleanup_proposals` (`org_id`,`agent_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `memory_review_state` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`turns_since_review` integer DEFAULT 0 NOT NULL,
	`last_reviewed_message_id` text,
	`last_turn_at` integer,
	`running_since` integer,
	`pending` integer DEFAULT false NOT NULL,
	`pending_reason` text,
	`held_notices` text DEFAULT '[]' NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `memory_review_state_idle_idx` ON `memory_review_state` (`org_id`,`turns_since_review`,`last_turn_at`);--> statement-breakpoint
CREATE INDEX `memory_review_state_agent_running_idx` ON `memory_review_state` (`org_id`,`agent_id`,`running_since`);--> statement-breakpoint
CREATE TABLE `message_reactions` (
	`org_id` text NOT NULL,
	`message_id` text NOT NULL,
	`user_id` text,
	`agent_id` text,
	`reaction` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "message_reactions_one_reactor" CHECK(("message_reactions"."user_id" is null) <> ("message_reactions"."agent_id" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `message_reactions_user` ON `message_reactions` (`message_id`,`user_id`,`reaction`) WHERE "message_reactions"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `message_reactions_agent` ON `message_reactions` (`message_id`,`agent_id`,`reaction`) WHERE "message_reactions"."agent_id" is not null;--> statement-breakpoint
CREATE INDEX `message_reactions_org_id_message_id_idx` ON `message_reactions` (`org_id`,`message_id`);--> statement-breakpoint
CREATE TABLE `outcomes` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text,
	`run_id` text,
	`step_seq` integer,
	`kind` text NOT NULL,
	`polarity` text NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`details` text DEFAULT '{}' NOT NULL,
	`source` text NOT NULL,
	`channel_id` text,
	`thread_root_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `outcomes_org_id_agent_id_created_at_idx` ON `outcomes` (`org_id`,`agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `outcomes_org_id_subject_idx` ON `outcomes` (`org_id`,`subject`);--> statement-breakpoint
CREATE TABLE `search_documents` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`source_id` text NOT NULL,
	`channel_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`body` text NOT NULL,
	`tsv` tsvector GENERATED ALWAYS AS (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, ''))) VIRTUAL,
	`embedding` text,
	`embedding_model` text,
	`source_created_at` integer NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `search_documents_org_id_kind_idx` ON `search_documents` (`org_id`,`kind`);--> statement-breakpoint
CREATE INDEX `search_documents_org_id_kind_source_created_at_idx` ON `search_documents` (`org_id`,`kind`,`source_created_at`);--> statement-breakpoint
CREATE INDEX `search_documents_tsv_idx` ON `search_documents` (`tsv`);--> statement-breakpoint
CREATE INDEX `search_documents_embedding_idx` ON `search_documents` (`embedding`);--> statement-breakpoint
CREATE UNIQUE INDEX `search_documents_kind_source_id_unique` ON `search_documents` (`kind`,`source_id`);--> statement-breakpoint
CREATE TABLE `thread_reflections` (
	`org_id` text NOT NULL,
	`thread_root_id` text PRIMARY KEY NOT NULL,
	`channel_id` text NOT NULL,
	`runs` integer DEFAULT 0 NOT NULL,
	`covered_until` integer,
	`last_at` integer
);
--> statement-breakpoint
CREATE INDEX `thread_reflections_org_id_idx` ON `thread_reflections` (`org_id`);--> statement-breakpoint
CREATE TABLE `conversation_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`started_by` text,
	`started_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`continues_id` text,
	`spans` text DEFAULT '[]' NOT NULL,
	`held_run_ids` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`started_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `conversation_sessions_org_id_channel_id_started_at_idx` ON `conversation_sessions` (`org_id`,`channel_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `session_summaries` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`session_id` text,
	`closed_by` text NOT NULL,
	`from_at` integer,
	`until_at` integer NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`title` text,
	`summary` text,
	`digest` text,
	`distilled` text,
	`item_id` text,
	`items` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_summaries_closed_by_idx` ON `session_summaries` (`closed_by`);--> statement-breakpoint
CREATE INDEX `session_summaries_org_id_channel_id_until_at_idx` ON `session_summaries` (`org_id`,`channel_id`,`until_at`);--> statement-breakpoint
CREATE TABLE `crm_companies` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`domain` text,
	`segment` text,
	`notes` text DEFAULT '' NOT NULL,
	`values` text DEFAULT '{}' NOT NULL,
	`owner_user_id` text,
	`archived_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `crm_companies_org` ON `crm_companies` (`org_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `crm_companies_domain` ON `crm_companies` (`org_id`,`domain`);--> statement-breakpoint
CREATE TABLE `crm_contacts` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`company_id` text,
	`name` text NOT NULL,
	`email` text,
	`phone` text,
	`whatsapp_jid` text,
	`role` text,
	`source` text,
	`tags` text DEFAULT '{}'::text[] NOT NULL,
	`values` text DEFAULT '{}' NOT NULL,
	`owner_user_id` text,
	`archived_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`company_id`) REFERENCES `crm_companies`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `crm_contacts_org` ON `crm_contacts` (`org_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `crm_contacts_company` ON `crm_contacts` (`org_id`,`company_id`);--> statement-breakpoint
CREATE INDEX `crm_contacts_phone` ON `crm_contacts` (`org_id`,`phone`);--> statement-breakpoint
CREATE INDEX `crm_contacts_whatsapp_jid` ON `crm_contacts` (`org_id`,`whatsapp_jid`);--> statement-breakpoint
CREATE TABLE `dashboard_widget_updates` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`widget_id` text NOT NULL,
	`routine_run_id` text,
	`agent_run_id` text,
	`status` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`spec` text,
	`alert` text,
	`failure_code` text,
	`change` text,
	`cost_nano_usd` integer DEFAULT 0 NOT NULL,
	`tokens` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`widget_id`) REFERENCES `dashboard_widgets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `dashboard_widget_updates_widget` ON `dashboard_widget_updates` (`widget_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `dashboard_widgets` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`dashboard_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`title` text NOT NULL,
	`prompt` text DEFAULT '' NOT NULL,
	`format` text DEFAULT 'auto' NOT NULL,
	`kind` text,
	`spec` text,
	`sources` text DEFAULT '{}'::text[] NOT NULL,
	`position` real DEFAULT 0 NOT NULL,
	`w` integer DEFAULT 1 NOT NULL,
	`h` integer DEFAULT 1 NOT NULL,
	`schedule` text DEFAULT 'manual' NOT NULL,
	`alert_enabled` integer DEFAULT false NOT NULL,
	`alert_condition` text DEFAULT '' NOT NULL,
	`alert_user_id` text,
	`routine_id` text,
	`status` text DEFAULT 'building' NOT NULL,
	`failure_code` text,
	`failure_detail` text,
	`source_message_id` text,
	`created_by_user_id` text,
	`created_by_run_id` text,
	`refreshed_at` integer,
	`last_alert_at` integer,
	`title_set_by_user` integer DEFAULT false NOT NULL,
	`draft` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`dashboard_id`) REFERENCES `dashboards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`alert_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`routine_id`) REFERENCES `routines`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `dashboard_widgets_board` ON `dashboard_widgets` (`dashboard_id`,`position`);--> statement-breakpoint
CREATE INDEX `dashboard_widgets_agent` ON `dashboard_widgets` (`org_id`,`agent_id`);--> statement-breakpoint
CREATE INDEX `dashboard_widgets_scheduled` ON `dashboard_widgets` (`org_id`) WHERE "dashboard_widgets"."schedule" <> 'manual';--> statement-breakpoint
CREATE INDEX `dashboard_widgets_routine` ON `dashboard_widgets` (`routine_id`) WHERE "dashboard_widgets"."routine_id" is not null;--> statement-breakpoint
CREATE INDEX `dashboard_widgets_drafts` ON `dashboard_widgets` (`org_id`,`created_by_user_id`) WHERE "dashboard_widgets"."draft" = true;--> statement-breakpoint
CREATE TABLE `dashboards` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`kind` text DEFAULT 'board' NOT NULL,
	`title` text NOT NULL,
	`about` text DEFAULT '' NOT NULL,
	`owner_user_id` text,
	`owner_agent_id` text,
	`created_by_run_id` text,
	`audience` text DEFAULT 'private' NOT NULL,
	`audience_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`edit_policy` text DEFAULT 'owner' NOT NULL,
	`edit_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`position` real DEFAULT 0 NOT NULL,
	`home_tiles` text DEFAULT '[]' NOT NULL,
	`proposal` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`owner_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `dashboards_org_audience` ON `dashboards` (`org_id`,`audience`) WHERE "dashboards"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `dashboards_org_owner` ON `dashboards` (`org_id`,`owner_user_id`) WHERE "dashboards"."deleted_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `dashboards_one_home` ON `dashboards` (`org_id`,`owner_user_id`) WHERE "dashboards"."kind" = 'home' and "dashboards"."deleted_at" is null;--> statement-breakpoint
CREATE TABLE `db_agent_policies` (
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`tables` text DEFAULT '{}'::text[] NOT NULL,
	`hidden_columns` text DEFAULT '{}'::text[] NOT NULL,
	`databases` text DEFAULT '{}'::text[] NOT NULL,
	`daily_query_cap` integer,
	`timeout_seconds` integer DEFAULT 15 NOT NULL,
	`updated_by_user_id` text,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`agent_id`, `connection_id`),
	FOREIGN KEY (`connection_id`) REFERENCES `db_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `db_agent_policies_org_id_idx` ON `db_agent_policies` (`org_id`);--> statement-breakpoint
CREATE TABLE `db_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`label` text NOT NULL,
	`provider` text DEFAULT 'other' NOT NULL,
	`host` text NOT NULL,
	`port` integer DEFAULT 5432 NOT NULL,
	`database` text NOT NULL,
	`whole_server` integer DEFAULT false NOT NULL,
	`database_prefix` text,
	`username` text NOT NULL,
	`sslmode` text DEFAULT 'require' NOT NULL,
	`secret_ciphertext` text NOT NULL,
	`wrapped_data_key` text NOT NULL,
	`kek_id` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`last_error` text,
	`can_write` integer DEFAULT false NOT NULL,
	`off_actions` text DEFAULT '{}'::text[] NOT NULL,
	`suggested_hidden` text DEFAULT '{}'::text[] NOT NULL,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `db_connections_org_id_idx` ON `db_connections` (`org_id`);--> statement-breakpoint
CREATE TABLE `db_queries` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`run_id` text,
	`kind` text NOT NULL,
	`database` text,
	`statement` text NOT NULL,
	`row_count` integer,
	`duration_ms` integer,
	`error` text,
	`ran_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `db_connections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `db_queries_agent_id_connection_id_ran_at_idx` ON `db_queries` (`agent_id`,`connection_id`,`ran_at`);--> statement-breakpoint
CREATE INDEX `db_queries_org_id_idx` ON `db_queries` (`org_id`);--> statement-breakpoint
CREATE TABLE `early_access_invitations` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`email` text NOT NULL,
	`locale` text DEFAULT 'en' NOT NULL,
	`token_hash` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`sent_at` integer NOT NULL,
	`sends` integer DEFAULT 1 NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`used_at` integer,
	`user_id` text,
	`workspace_created_at` integer,
	`workspace_id` text,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`workspace_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `early_access_invitations_email` ON `early_access_invitations` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `early_access_invitations_token` ON `early_access_invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `early_access_invitations_user` ON `early_access_invitations` (`user_id`);--> statement-breakpoint
CREATE INDEX `early_access_invitations_created` ON `early_access_invitations` (`created_at`,`id`);--> statement-breakpoint
CREATE TABLE `signup_settings` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`mode` text DEFAULT 'invite' NOT NULL,
	`changed_at` integer,
	CONSTRAINT "signup_settings_one_row" CHECK("signup_settings"."id" = 1),
	CONSTRAINT "signup_settings_mode" CHECK("signup_settings"."mode" in ('invite', 'open'))
);
--> statement-breakpoint
CREATE TABLE `feedback_files` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`org_id` text,
	`name` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`token_hash` text,
	`sent_at` integer,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `feedback_files_token_hash_unique` ON `feedback_files` (`token_hash`);--> statement-breakpoint
CREATE INDEX `feedback_files_user_id_idx` ON `feedback_files` (`user_id`);--> statement-breakpoint
CREATE TABLE `forum_participants` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`topic_id` text NOT NULL,
	`agent_id` text,
	`user_id` text,
	`position` integer DEFAULT 0 NOT NULL,
	`seat` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`topic_id`) REFERENCES `forum_topics`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `forum_participants_agent` ON `forum_participants` (`topic_id`,`agent_id`) WHERE "forum_participants"."agent_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `forum_participants_user` ON `forum_participants` (`topic_id`,`user_id`) WHERE "forum_participants"."user_id" is not null;--> statement-breakpoint
CREATE INDEX `forum_participants_org_id_idx` ON `forum_participants` (`org_id`);--> statement-breakpoint
CREATE TABLE `forum_topics` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`title` text NOT NULL,
	`goal` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`phase` text DEFAULT 'discussing' NOT NULL,
	`round` integer DEFAULT 0 NOT NULL,
	`turn` integer DEFAULT 0 NOT NULL,
	`max_rounds` integer DEFAULT 3 NOT NULL,
	`deadline` integer,
	`format` text DEFAULT 'decision' NOT NULL,
	`origin_kind` text DEFAULT 'direct' NOT NULL,
	`origin_issue_id` text,
	`origin_routine_id` text,
	`suggested_by_agent_id` text,
	`requested_by_user_id` text,
	`waiting_user_id` text,
	`stall` text,
	`reopened_by_user_id` text,
	`reopened_at` integer,
	`round_speakers` text,
	`created_by_type` text NOT NULL,
	`created_by_id` text NOT NULL,
	`requester_user_id` text,
	`owner_agent_id` text,
	`origin_channel_id` text,
	`origin_message_id` text,
	`current_run_id` text,
	`pending_person` integer DEFAULT false NOT NULL,
	`stop_requested` integer DEFAULT false NOT NULL,
	`synthesis_artifact_id` text,
	`synthesis_version` integer,
	`suggested_issues` text DEFAULT '[]'::jsonb NOT NULL,
	`syntheses` text DEFAULT '[]'::jsonb NOT NULL,
	`created_issues` text DEFAULT '[]'::jsonb NOT NULL,
	`last_activity_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`concluded_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`origin_issue_id`) REFERENCES `issues`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`requested_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`requester_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `forum_topics_org_id_status_last_activity_at_idx` ON `forum_topics` (`org_id`,`status`,`last_activity_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `forum_topics_channel_id_idx` ON `forum_topics` (`channel_id`);--> statement-breakpoint
CREATE INDEX `forum_topics_origin_issue_id_idx` ON `forum_topics` (`origin_issue_id`);--> statement-breakpoint
CREATE TABLE `forum_turns` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`topic_id` text NOT NULL,
	`round` integer NOT NULL,
	`seat_type` text NOT NULL,
	`seat_id` text NOT NULL,
	`kind` text NOT NULL,
	`run_id` text,
	`message_id` text,
	`length` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`topic_id`) REFERENCES `forum_topics`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `forum_turns_topic_id_round_idx` ON `forum_turns` (`topic_id`,`round`);--> statement-breakpoint
CREATE INDEX `forum_turns_org_id_idx` ON `forum_turns` (`org_id`);--> statement-breakpoint
CREATE TABLE `house_ai_uses` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text,
	`model` text NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`cached_input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`credits` integer DEFAULT 0 NOT NULL,
	`charged_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `house_ai_uses_org_id_created_at_idx` ON `house_ai_uses` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `wallet_relay_ai_charges` (
	`id` text PRIMARY KEY NOT NULL,
	`wallet` text NOT NULL,
	`model` text NOT NULL,
	`input_tokens` integer DEFAULT 0 NOT NULL,
	`cached_input_tokens` integer DEFAULT 0 NOT NULL,
	`output_tokens` integer DEFAULT 0 NOT NULL,
	`credits` integer,
	`charged_at` integer,
	`failed_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `wallet_relay_ai_charges_owed_index` ON `wallet_relay_ai_charges` (`created_at`) WHERE "wallet_relay_ai_charges"."charged_at" IS NULL;--> statement-breakpoint
CREATE INDEX `wallet_relay_ai_charges_charged_index` ON `wallet_relay_ai_charges` (`wallet`,`charged_at`);--> statement-breakpoint
CREATE TABLE `instance_house_key` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`secret` text NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	CONSTRAINT "instance_house_key_one_row" CHECK("instance_house_key"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `import_items` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`source_app` text NOT NULL,
	`source_ref` text NOT NULL,
	`kind` text NOT NULL,
	`key` text NOT NULL,
	`target_id` text NOT NULL,
	`hash` text NOT NULL,
	`adopted` integer DEFAULT false NOT NULL,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `import_items_source_item` ON `import_items` (`org_id`,`created_by_user_id`,`source_app`,`source_ref`,`kind`,`key`);--> statement-breakpoint
CREATE TABLE `team_incidents` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`target_agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_root_id` text,
	`run_id` text,
	`routine_id` text,
	`routine_run_id` text,
	`kind` text NOT NULL,
	`error_code` text,
	`detail` text NOT NULL,
	`non_retryable` integer DEFAULT false NOT NULL,
	`status` text DEFAULT 'reported' NOT NULL,
	`woke_right_hand` integer DEFAULT false NOT NULL,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`retried_run_id` text,
	`incident_channel_id` text,
	`incident_thread_id` text,
	`accountable_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`target_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `team_incidents_org_thread_idx` ON `team_incidents` (`org_id`,`channel_id`,`thread_root_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `team_incidents_org_created_idx` ON `team_incidents` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `team_incidents_org_run_idx` ON `team_incidents` (`org_id`,`run_id`);--> statement-breakpoint
CREATE TABLE `instance_secrets` (
	`name` text PRIMARY KEY NOT NULL,
	`ciphertext` text NOT NULL,
	`wrapped_data_key` text NOT NULL,
	`kek_id` text NOT NULL,
	`key_hint` text NOT NULL,
	`updated_by` text,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "instance_secrets_name" CHECK("instance_secrets"."name" in ('typesafe', 'giphy', 'speech', 'github_app', 'audit_signing'))
);
--> statement-breakpoint
CREATE TABLE `integration_app_channels` (
	`org_id` text NOT NULL,
	`app_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`can_post` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`app_id`, `channel_id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`app_id`) REFERENCES `integration_apps`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`channel_id`) REFERENCES `channels`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `integration_app_channels_channel_id_idx` ON `integration_app_channels` (`channel_id`);--> statement-breakpoint
CREATE TABLE `integration_apps` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`color` text DEFAULT 'graphite' NOT NULL,
	`token_hash` text,
	`token_hint` text,
	`token_created_at` integer,
	`webhook_url` text,
	`webhook_secret_ciphertext` text,
	`webhook_wrapped_data_key` text,
	`webhook_kek_id` text,
	`webhook_last_at` integer,
	`webhook_last_error` text,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_used_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "integration_apps_name" CHECK(char_length("integration_apps"."name") between 1 and 64)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `integration_apps_token_hash_unique` ON `integration_apps` (`token_hash`);--> statement-breakpoint
CREATE INDEX `integration_apps_org_id_idx` ON `integration_apps` (`org_id`);--> statement-breakpoint
CREATE TABLE `jev_judgments` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`judge` text NOT NULL,
	`error` text,
	`ms` integer NOT NULL,
	`answers` text DEFAULT '{}' NOT NULL,
	`agent_id` text,
	`run_id` text,
	`subject_id` text,
	`truth` text,
	`truth_at` integer,
	`evidence` text DEFAULT '{}'::text[] NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `jev_judgments_created_at_idx` ON `jev_judgments` (`created_at`);--> statement-breakpoint
CREATE INDEX `jev_judgments_org_id_kind_created_at_idx` ON `jev_judgments` (`org_id`,`kind`,`created_at`);--> statement-breakpoint
CREATE TABLE `jev_thresholds` (
	`kind` text PRIMARY KEY NOT NULL,
	`bar` real NOT NULL,
	`code_bar` real NOT NULL,
	`suggested` real NOT NULL,
	`labeled` integer NOT NULL,
	`tuned_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `instance_jev_trial` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`relay_url` text NOT NULL,
	`token` text NOT NULL,
	`email` text NOT NULL,
	`ends_at` integer NOT NULL,
	`updated_by` text,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "instance_jev_trial_one_row" CHECK("instance_jev_trial"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `jev_relay_trials` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text,
	`email` text NOT NULL,
	`secret_hash` text,
	`origin` text,
	`started_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`ends_at` integer NOT NULL,
	`calls` integer DEFAULT 0 NOT NULL,
	`last_seen_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`blocked_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `jev_relay_trials_user_id_unique` ON `jev_relay_trials` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `jev_relay_trials_email_unique` ON `jev_relay_trials` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `jev_relay_trials_secret_hash_unique` ON `jev_relay_trials` (`secret_hash`);--> statement-breakpoint
CREATE TABLE `kanban_boards` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`kind` text DEFAULT 'board' NOT NULL,
	`labels` text DEFAULT '[]' NOT NULL,
	`fields` text DEFAULT '[]' NOT NULL,
	`views` text DEFAULT '[]' NOT NULL,
	`audience_mode` text DEFAULT 'everyone' NOT NULL,
	`audience_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`audience_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`created_by_type` text NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `kanban_boards_org` ON `kanban_boards` (`org_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `kanban_card_activity` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`board_id` text NOT NULL,
	`card_id` text NOT NULL,
	`actor_type` text NOT NULL,
	`actor_id` text NOT NULL,
	`kind` text NOT NULL,
	`diff` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `kanban_boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`card_id`) REFERENCES `kanban_cards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `kanban_card_activity_card` ON `kanban_card_activity` (`card_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `kanban_card_activity_board` ON `kanban_card_activity` (`org_id`,`board_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `kanban_cards` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`board_id` text NOT NULL,
	`list_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`due` text,
	`labels` text DEFAULT '[]' NOT NULL,
	`members` text DEFAULT '[]' NOT NULL,
	`checklist` text DEFAULT '[]' NOT NULL,
	`comments` text DEFAULT '[]' NOT NULL,
	`done` integer DEFAULT false NOT NULL,
	`values` text DEFAULT '{}' NOT NULL,
	`stage_entered_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`archived_at` integer,
	`contact_id` text,
	`company_id` text,
	`links` text DEFAULT '[]' NOT NULL,
	`created_by_type` text NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `kanban_boards`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`list_id`) REFERENCES `kanban_lists`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`contact_id`) REFERENCES `crm_contacts`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`company_id`) REFERENCES `crm_companies`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `kanban_cards_list` ON `kanban_cards` (`list_id`,`position`);--> statement-breakpoint
CREATE INDEX `kanban_cards_board` ON `kanban_cards` (`board_id`);--> statement-breakpoint
CREATE INDEX `kanban_cards_contact` ON `kanban_cards` (`org_id`,`contact_id`);--> statement-breakpoint
CREATE INDEX `kanban_cards_company` ON `kanban_cards` (`org_id`,`company_id`);--> statement-breakpoint
CREATE INDEX `kanban_cards_board_archived` ON `kanban_cards` (`board_id`,`archived_at`);--> statement-breakpoint
CREATE TABLE `kanban_lists` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`board_id` text NOT NULL,
	`name` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`stage_kind` text,
	`wip_limit` integer,
	`stale_after_hours` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`board_id`) REFERENCES `kanban_boards`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `kanban_lists_board` ON `kanban_lists` (`board_id`,`position`);--> statement-breakpoint
CREATE TABLE `live_assets` (
	`id` text NOT NULL,
	`org_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`storage_config_id` text,
	`blob_key` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`width` integer,
	`height` integer,
	`source` text NOT NULL,
	`origin` text,
	`created_by_type` text,
	`created_by_id` text,
	`run_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`artifact_id`, `id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `live_assets_org_id_idx` ON `live_assets` (`org_id`);--> statement-breakpoint
CREATE TABLE `live_doc_updates` (
	`artifact_id` text NOT NULL,
	`org_id` text NOT NULL,
	`seq` integer NOT NULL,
	`update` text NOT NULL,
	`bytes` integer NOT NULL,
	`actor_type` text NOT NULL,
	`actor_id` text,
	`run_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`artifact_id`, `seq`),
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `live_doc_updates_org_id_idx` ON `live_doc_updates` (`org_id`);--> statement-breakpoint
CREATE TABLE `live_docs` (
	`artifact_id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`state_bytes` integer DEFAULT 0 NOT NULL,
	`head_seq` integer DEFAULT 0 NOT NULL,
	`compacted_seq` integer DEFAULT 0 NOT NULL,
	`preview` text,
	`edited_at` integer,
	`edited_by_type` text,
	`edited_by_id` text,
	`edited_run_id` text,
	`checkpoint_at` integer,
	`checkpoint_seq` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `live_docs_org_id_idx` ON `live_docs` (`org_id`);--> statement-breakpoint
CREATE TABLE `live_voice_keys` (
	`org_id` text PRIMARY KEY NOT NULL,
	`ciphertext` text NOT NULL,
	`wrapped_data_key` text NOT NULL,
	`kek_id` text NOT NULL,
	`key_hint` text NOT NULL,
	`updated_by` text,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `live_voice_rooms` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`host_user_id` text,
	`agent_ids` text DEFAULT '[]' NOT NULL,
	`people` text DEFAULT '[]' NOT NULL,
	`lines` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'live' NOT NULL,
	`mode` text DEFAULT 'live' NOT NULL,
	`topic` text,
	`report_message_id` text,
	`started_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`ended_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `live_voice_rooms_org_id_channel_id_status_idx` ON `live_voice_rooms` (`org_id`,`channel_id`,`status`);--> statement-breakpoint
CREATE TABLE `live_voice_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text,
	`kind` text NOT NULL,
	`agent_id` text,
	`channel_id` text,
	`message_id` text,
	`call_id` text,
	`provider_session_id` text,
	`voice` text NOT NULL,
	`started_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`ended_at` integer,
	`end_reason` text,
	`seconds` integer DEFAULT 0 NOT NULL,
	`cost_nano_usd` integer DEFAULT 0 NOT NULL,
	`engine` text DEFAULT 'gpt-live' NOT NULL,
	`credits` integer DEFAULT 0 NOT NULL,
	`paid_by` text DEFAULT 'own' NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `live_voice_sessions_org_id_started_at_idx` ON `live_voice_sessions` (`org_id`,`started_at`);--> statement-breakpoint
CREATE INDEX `live_voice_sessions_user_id_started_at_idx` ON `live_voice_sessions` (`user_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `local_app_removed_starters` (
	`org_id` text NOT NULL,
	`starter_id` text NOT NULL,
	`removed_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `starter_id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `local_app_states` (
	`org_id` text NOT NULL,
	`app_id` text NOT NULL,
	`user_id` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `app_id`, `user_id`, `key`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`app_id`) REFERENCES `local_apps`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `local_app_versions` (
	`org_id` text NOT NULL,
	`app_id` text NOT NULL,
	`rev` integer NOT NULL,
	`html` text NOT NULL,
	`source_version` integer,
	`uses` text DEFAULT '[]' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `app_id`, `rev`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`app_id`) REFERENCES `local_apps`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `local_apps` (
	`org_id` text NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`icon` text,
	`agent_id` text,
	`channel_id` text,
	`thread_id` text,
	`artifact_id` text,
	`owner_user_id` text,
	`sample` integer DEFAULT false NOT NULL,
	`pinned_rev` integer,
	`manifest` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `local_apps_org_updated_idx` ON `local_apps` (`org_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `local_apps_org_artifact_idx` ON `local_apps` (`org_id`,`artifact_id`);--> statement-breakpoint
CREATE TABLE `account_machine_links` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`source_org_id` text NOT NULL,
	`source_machine_id` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`label` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "account_machine_links_other_org" CHECK("account_machine_links"."org_id" <> "account_machine_links"."source_org_id")
);
--> statement-breakpoint
CREATE INDEX `account_machine_links_owner_idx` ON `account_machine_links` (`owner_user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `account_machine_links_org_machine` ON `account_machine_links` (`org_id`,`source_machine_id`);--> statement-breakpoint
CREATE TABLE `claude_auth_settings` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`method` text DEFAULT 'setup_token' NOT NULL,
	`rollout` text DEFAULT 'selected' NOT NULL,
	`org_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`changed_at` integer,
	CONSTRAINT "claude_auth_settings_one_row" CHECK("claude_auth_settings"."id" = 1),
	CONSTRAINT "claude_auth_settings_method" CHECK("claude_auth_settings"."method" in ('cli_login', 'setup_token')),
	CONSTRAINT "claude_auth_settings_rollout" CHECK("claude_auth_settings"."rollout" in ('selected', 'all')),
	CONSTRAINT "claude_auth_settings_org_ids" CHECK(coalesce(cardinality("claude_auth_settings"."org_ids"), 0) <= 500)
);
--> statement-breakpoint
CREATE TABLE `device_access_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`machine_id` text,
	`phone_id` text,
	`requester_user_id` text NOT NULL,
	`agent_id` text,
	`run_id` text,
	`reason` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`decided_by_user_id` text,
	`decided_at` integer,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requester_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`decided_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `device_access_requests_org_id_requester_user_id_status_idx` ON `device_access_requests` (`org_id`,`requester_user_id`,`status`);--> statement-breakpoint
CREATE INDEX `device_access_requests_org_id_machine_id_idx` ON `device_access_requests` (`org_id`,`machine_id`);--> statement-breakpoint
CREATE TABLE `machine_accounts` (
	`id` text NOT NULL,
	`org_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`kind` text NOT NULL,
	`label` text NOT NULL,
	`email` text,
	`plan` text,
	`status` text DEFAULT 'active' NOT NULL,
	`created_by` text,
	`provider` text,
	`key_hint` text,
	`org_name` text,
	`usage` text,
	`shared` integer DEFAULT false NOT NULL,
	`serves` text DEFAULT 'everyone' NOT NULL,
	`use_order` integer,
	`stand_in_effort` text,
	`auth_method` text,
	`status_unknown` integer DEFAULT false NOT NULL,
	`provider_org_id` text,
	`last_failure_cause` text,
	`last_failure_at` integer,
	`last_success_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_used_at` integer,
	PRIMARY KEY(`org_id`, `id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`machine_id`) REFERENCES `machines`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "machine_accounts_auth_method" CHECK("machine_accounts"."auth_method" in ('cli_login', 'setup_token', 'api_key'))
);
--> statement-breakpoint
CREATE INDEX `machine_accounts_org_id_machine_id_idx` ON `machine_accounts` (`org_id`,`machine_id`);--> statement-breakpoint
CREATE TABLE `machine_connect_links` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`created_by_user_id` text NOT NULL,
	`code_hash` text NOT NULL,
	`kind` text DEFAULT 'server' NOT NULL,
	`device_code_id` text,
	`used_at` integer,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machine_connect_links_code_hash_unique` ON `machine_connect_links` (`code_hash`);--> statement-breakpoint
CREATE INDEX `machine_connect_links_org_id_created_at_idx` ON `machine_connect_links` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `machine_device_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text,
	`device_code_hash` text NOT NULL,
	`user_code` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`os` text DEFAULT 'other' NOT NULL,
	`arch` text DEFAULT '' NOT NULL,
	`hostname` text DEFAULT '' NOT NULL,
	`runner_version` text DEFAULT '' NOT NULL,
	`protocol` integer,
	`workspace` text,
	`exec_allowed` integer,
	`requester_ip` text DEFAULT '' NOT NULL,
	`approx_location` text,
	`confirmed_by_user_id` text,
	`previous_machine_id` text,
	`machine_id` text,
	`link_id` text,
	`last_polled_at` integer,
	`decided_at` integer,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`confirmed_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machine_device_codes_device_code_hash_unique` ON `machine_device_codes` (`device_code_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `machine_device_codes_pending_user_code` ON `machine_device_codes` (`user_code`) WHERE "machine_device_codes"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `machine_device_codes_requester_ip_created_at_idx` ON `machine_device_codes` (`requester_ip`,`created_at`);--> statement-breakpoint
CREATE TABLE `machine_file_pulls` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`storage_config_id` text,
	`blob_key` text NOT NULL,
	`size` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `machine_file_pulls_machine_id_expires_at_idx` ON `machine_file_pulls` (`machine_id`,`expires_at`);--> statement-breakpoint
CREATE INDEX `machine_file_pulls_org_id_idx` ON `machine_file_pulls` (`org_id`);--> statement-breakpoint
CREATE TABLE `machine_mcp_calls` (
	`machine_id` text NOT NULL,
	`call_id` text NOT NULL,
	`org_id` text NOT NULL,
	`result` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`machine_id`, `call_id`),
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `machine_mcp_calls_created_at_idx` ON `machine_mcp_calls` (`created_at`);--> statement-breakpoint
CREATE TABLE `machine_phones` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`machine_id` text,
	`platform` text NOT NULL,
	`serial` text NOT NULL,
	`kind` text DEFAULT 'device' NOT NULL,
	`name` text NOT NULL,
	`model` text DEFAULT '' NOT NULL,
	`os_version` text DEFAULT '' NOT NULL,
	`state` text DEFAULT 'ready' NOT NULL,
	`reason` text,
	`facts` text DEFAULT '{}' NOT NULL,
	`holder` text,
	`owner_user_id` text,
	`follows_host` integer DEFAULT false NOT NULL,
	`audience_mode` text DEFAULT 'owner' NOT NULL,
	`audience_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`audience_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`last_seen_at` integer,
	`state_since` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`stuck_reported_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "machine_phones_platform" CHECK("machine_phones"."platform" in ('android', 'ios')),
	CONSTRAINT "machine_phones_kind" CHECK("machine_phones"."kind" in ('device', 'emulator', 'simulator'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machine_phones_serial` ON `machine_phones` (`org_id`,`platform`,`serial`);--> statement-breakpoint
CREATE INDEX `machine_phones_org_id_machine_id_idx` ON `machine_phones` (`org_id`,`machine_id`);--> statement-breakpoint
CREATE TABLE `machine_provisioning` (
	`org_id` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`step` text,
	`stage` text,
	`reason` text,
	`expected_ready_at` integer,
	`requested_at` integer,
	`email_when_ready` integer DEFAULT false NOT NULL,
	`specs` text,
	`since` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `machine_rpc` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`request` text NOT NULL,
	`reply` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`replied_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `machine_rpc_created_at_idx` ON `machine_rpc` (`created_at`);--> statement-breakpoint
CREATE TABLE `machines` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'connected' NOT NULL,
	`paired_by_user_id` text,
	`token_hash` text,
	`host_key` text,
	`hostname` text DEFAULT '' NOT NULL,
	`os` text DEFAULT 'other' NOT NULL,
	`arch` text DEFAULT '' NOT NULL,
	`runner_version` text DEFAULT '' NOT NULL,
	`protocol` integer DEFAULT 1 NOT NULL,
	`workspace` text DEFAULT '' NOT NULL,
	`exec_allowed` integer DEFAULT true NOT NULL,
	`executors` text DEFAULT '{}' NOT NULL,
	`paused` integer DEFAULT false NOT NULL,
	`paused_until` integer,
	`paused_by_user_id` text,
	`access` text,
	`size` text,
	`load` text,
	`browser_traffic` text,
	`egress` text,
	`network_transition` text,
	`resume_tasks` integer DEFAULT true NOT NULL,
	`previous_agent_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`audience_mode` text DEFAULT 'owner' NOT NULL,
	`audience_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`audience_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`belongs_to_workspace` integer DEFAULT false NOT NULL,
	`spill_own` integer DEFAULT true NOT NULL,
	`spill_others` integer DEFAULT false NOT NULL,
	`egress_share` integer DEFAULT true NOT NULL,
	`egress_share_at` integer,
	`egress_via` text,
	`egress_lent_at` integer,
	`egress_notice_due` integer DEFAULT false NOT NULL,
	`online` integer DEFAULT false NOT NULL,
	`connected_replica` text,
	`last_seen_at` integer,
	`disconnects` text DEFAULT '[]' NOT NULL,
	`standby_at` integer,
	`egress_waiting_at` integer,
	`wanted_at` integer,
	`cli_mcp_disabled` text DEFAULT '{}' NOT NULL,
	`cli_mcp_snapshot` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`paired_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`paused_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `machines_token_hash_unique` ON `machines` (`token_hash`);--> statement-breakpoint
CREATE INDEX `machines_org_id_idx` ON `machines` (`org_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `machines_host_org` ON `machines` (`org_id`) WHERE "machines"."kind" = 'host';--> statement-breakpoint
CREATE UNIQUE INDEX `machines_managed_org` ON `machines` (`org_id`) WHERE "machines"."kind" = 'managed';--> statement-breakpoint
CREATE UNIQUE INDEX `machines_org_id_id_unique` ON `machines` (`org_id`,`id`);--> statement-breakpoint
CREATE TABLE `agent_mail_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`account_id` text NOT NULL,
	`delivery_id` text NOT NULL,
	`folder` text DEFAULT 'inbox' NOT NULL,
	`from_address` text,
	`from_name` text,
	`to` text DEFAULT '[]' NOT NULL,
	`cc` text DEFAULT '[]' NOT NULL,
	`reply_to` text DEFAULT '[]' NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`sent_at` integer NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`snippet` text DEFAULT '' NOT NULL,
	`message_id_header` text,
	`references` text DEFAULT '{}'::text[] NOT NULL,
	`attachments` text DEFAULT '[]' NOT NULL,
	`raw_key` text,
	`size` integer DEFAULT 0 NOT NULL,
	`unread` integer DEFAULT true NOT NULL,
	`flagged` integer DEFAULT false NOT NULL,
	`received_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `mail_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_mail_messages_delivery` ON `agent_mail_messages` (`account_id`,`delivery_id`);--> statement-breakpoint
CREATE INDEX `agent_mail_messages_box` ON `agent_mail_messages` (`account_id`,`folder`,`received_at`);--> statement-breakpoint
CREATE INDEX `agent_mail_messages_org_id_idx` ON `agent_mail_messages` (`org_id`);--> statement-breakpoint
CREATE TABLE `mail_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`provider` text NOT NULL,
	`via` text NOT NULL,
	`address` text DEFAULT '' NOT NULL,
	`label` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`last_error` text,
	`external_account_id` text,
	`connector_connection_id` text,
	`preset` text,
	`imap_host` text,
	`imap_port` integer,
	`smtp_host` text,
	`smtp_port` integer,
	`username` text,
	`secret_ciphertext` text,
	`wrapped_data_key` text,
	`kek_id` text,
	`off_actions` text DEFAULT '{}'::text[] NOT NULL,
	`ask_actions` text DEFAULT '{}'::text[] NOT NULL,
	`sent_folder` text,
	`aliases` text DEFAULT '{}'::text[] NOT NULL,
	`default_from` text,
	`created_by_user_id` text,
	`agent_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connector_connection_id`) REFERENCES `connector_connections`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `mail_accounts_org_id_idx` ON `mail_accounts` (`org_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `mail_accounts_one_active_address` ON `mail_accounts` (`org_id`,`address`) WHERE "mail_accounts"."revoked_at" is null and "mail_accounts"."address" <> '';--> statement-breakpoint
CREATE TABLE `mail_agent_policies` (
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`account_id` text NOT NULL,
	`folders` text DEFAULT '{}'::text[] NOT NULL,
	`senders` text DEFAULT '{}'::text[] NOT NULL,
	`window_days` integer,
	`allowed_recipients` text DEFAULT '{}'::text[] NOT NULL,
	`daily_send_cap` integer DEFAULT 25 NOT NULL,
	`send_without_asking` integer DEFAULT false NOT NULL,
	`from_address` text,
	`updated_by_user_id` text,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`agent_id`, `account_id`),
	FOREIGN KEY (`account_id`) REFERENCES `mail_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mail_agent_policies_org_id_idx` ON `mail_agent_policies` (`org_id`);--> statement-breakpoint
CREATE TABLE `mail_seen` (
	`org_id` text NOT NULL,
	`watch_id` text NOT NULL,
	`message_key` text NOT NULL,
	`seen_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`watch_id`, `message_key`),
	FOREIGN KEY (`watch_id`) REFERENCES `mail_watches`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mail_seen_org_id_idx` ON `mail_seen` (`org_id`);--> statement-breakpoint
CREATE INDEX `mail_seen_seen_at_idx` ON `mail_seen` (`seen_at`);--> statement-breakpoint
CREATE TABLE `mail_sends` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`account_id` text NOT NULL,
	`run_id` text,
	`kind` text NOT NULL,
	`recipients` text NOT NULL,
	`subject` text DEFAULT '' NOT NULL,
	`provider_message_id` text,
	`sent_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `mail_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mail_sends_agent_id_account_id_sent_at_idx` ON `mail_sends` (`agent_id`,`account_id`,`sent_at`);--> statement-breakpoint
CREATE INDEX `mail_sends_org_id_idx` ON `mail_sends` (`org_id`);--> statement-breakpoint
CREATE TABLE `mail_watches` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`routine_id` text NOT NULL,
	`account_id` text NOT NULL,
	`folder` text DEFAULT 'INBOX' NOT NULL,
	`filter` text DEFAULT '{}' NOT NULL,
	`external_trigger_id` text,
	`last_uid` integer,
	`uid_validity` integer,
	`cursor` text,
	`push_expires_at` integer,
	`last_checked_at` integer,
	`status` text DEFAULT 'active' NOT NULL,
	`last_error` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`routine_id`) REFERENCES `routines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `mail_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mail_watches_account_id_idx` ON `mail_watches` (`account_id`);--> statement-breakpoint
CREATE INDEX `mail_watches_org_id_idx` ON `mail_watches` (`org_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `mail_watches_routine_id_unique` ON `mail_watches` (`routine_id`);--> statement-breakpoint
CREATE TABLE `marketplace_installs` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`item_key` text NOT NULL,
	`kind` text NOT NULL,
	`listing_id` text,
	`agent_id` text,
	`skill_id` text,
	`target_agent_ids` text DEFAULT '{}'::text[] NOT NULL,
	`installed_by_user_id` text,
	`version` integer DEFAULT 1 NOT NULL,
	`release_hash` text DEFAULT '' NOT NULL,
	`part_hashes` text,
	`synced_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`listing_id`) REFERENCES `marketplace_listings`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`installed_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `marketplace_installs_org_idx` ON `marketplace_installs` (`org_id`);--> statement-breakpoint
CREATE INDEX `marketplace_installs_item_idx` ON `marketplace_installs` (`org_id`,`item_key`);--> statement-breakpoint
CREATE TABLE `marketplace_listings` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`category` text DEFAULT 'productivity' NOT NULL,
	`tags` text DEFAULT '{}'::text[] NOT NULL,
	`visibility` text DEFAULT 'org' NOT NULL,
	`payload` text NOT NULL,
	`author_name` text DEFAULT '' NOT NULL,
	`source_agent_id` text,
	`source_skill_id` text,
	`created_by_user_id` text,
	`install_count` integer DEFAULT 0 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`release_hash` text DEFAULT '' NOT NULL,
	`feed_key` text,
	`feed_submission` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`source_skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `marketplace_listings_org_kind_slug` ON `marketplace_listings` (`org_id`,`kind`,`slug`);--> statement-breakpoint
CREATE INDEX `marketplace_listings_org_idx` ON `marketplace_listings` (`org_id`);--> statement-breakpoint
CREATE INDEX `marketplace_listings_public_idx` ON `marketplace_listings` (`visibility`,`kind`);--> statement-breakpoint
CREATE TABLE `instance_marketplace_feed` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`revision` text,
	`issued_at` integer,
	`fetched_at` integer,
	`due_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_error` text,
	CONSTRAINT "instance_marketplace_feed_one_row" CHECK("instance_marketplace_feed"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `marketplace_feed_items` (
	`id` text PRIMARY KEY NOT NULL,
	`key_hash` text NOT NULL,
	`kind` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`category` text DEFAULT 'productivity' NOT NULL,
	`tags` text DEFAULT '{}'::text[] NOT NULL,
	`locale` text,
	`author_name` text DEFAULT '' NOT NULL,
	`payload` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`release_hash` text NOT NULL,
	`state` text DEFAULT 'live' NOT NULL,
	`published_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `marketplace_feed_items_key` ON `marketplace_feed_items` (`key_hash`);--> statement-breakpoint
CREATE INDEX `marketplace_feed_items_state_idx` ON `marketplace_feed_items` (`state`);--> statement-breakpoint
CREATE TABLE `marketplace_feed_remote` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`category` text DEFAULT 'productivity' NOT NULL,
	`tags` text DEFAULT '{}'::text[] NOT NULL,
	`locale` text,
	`author_name` text DEFAULT '' NOT NULL,
	`payload` text NOT NULL,
	`version` integer NOT NULL,
	`release_hash` text NOT NULL,
	`published_at` integer NOT NULL,
	`fetched_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `marketplace_feed_submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`key_hash` text NOT NULL,
	`item_id` text,
	`kind` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`category` text DEFAULT 'productivity' NOT NULL,
	`tags` text DEFAULT '{}'::text[] NOT NULL,
	`locale` text,
	`author_name` text DEFAULT '' NOT NULL,
	`payload` text NOT NULL,
	`release_hash` text NOT NULL,
	`from_url` text,
	`state` text DEFAULT 'pending' NOT NULL,
	`note` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`reviewed_at` integer,
	CONSTRAINT "marketplace_feed_submissions_kind" CHECK("marketplace_feed_submissions"."kind" in ('bot', 'skill'))
);
--> statement-breakpoint
CREATE INDEX `marketplace_feed_submissions_state_idx` ON `marketplace_feed_submissions` (`state`,`created_at`);--> statement-breakpoint
CREATE INDEX `marketplace_feed_submissions_key_idx` ON `marketplace_feed_submissions` (`key_hash`);--> statement-breakpoint
CREATE TABLE `mcp_event_subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`routine_id` text NOT NULL,
	`method` text DEFAULT '*' NOT NULL,
	`resource_uri` text,
	`filter` text,
	`poll_tool` text,
	`poll_interval_seconds` integer,
	`poll_cursor` text,
	`poll_due_at` integer,
	`active` integer DEFAULT true NOT NULL,
	`last_event_id` text,
	`lease_owner` text,
	`lease_until` integer,
	`last_connected_at` integer,
	`last_event_at` integer,
	`last_error` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connection_id`) REFERENCES `connector_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`routine_id`) REFERENCES `routines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mcp_event_subscriptions_org_id_routine_id_idx` ON `mcp_event_subscriptions` (`org_id`,`routine_id`);--> statement-breakpoint
CREATE INDEX `mcp_event_subscriptions_connection_id_active_idx` ON `mcp_event_subscriptions` (`connection_id`,`active`);--> statement-breakpoint
CREATE TABLE `mcp_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`grant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`scopes` text DEFAULT '[]' NOT NULL,
	`subscribed_uris` text DEFAULT '[]' NOT NULL,
	`last_event_id` text,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`grant_id`) REFERENCES `app_grants`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mcp_sessions_grant_id_idx` ON `mcp_sessions` (`grant_id`);--> statement-breakpoint
CREATE INDEX `mcp_sessions_expires_at_idx` ON `mcp_sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `media_generations` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`model` text NOT NULL,
	`prompt` text NOT NULL,
	`options` text DEFAULT '{}' NOT NULL,
	`credits` integer NOT NULL,
	`status` text DEFAULT 'running' NOT NULL,
	`error` text,
	`user_id` text,
	`agent_id` text,
	`run_id` text,
	`channel_id` text,
	`thread_id` text,
	`artifact_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `media_generations_org` ON `media_generations` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `media_generations_agent` ON `media_generations` (`agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `media_generations_artifact` ON `media_generations` (`artifact_id`);--> statement-breakpoint
CREATE TABLE `meeting_calendar_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`auto_join_mode` text DEFAULT 'manual' NOT NULL,
	`skip_private` integer DEFAULT true NOT NULL,
	`skip_one_on_one` integer DEFAULT false NOT NULL,
	`lead_minutes` integer DEFAULT 2 NOT NULL,
	`default_channel_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `meeting_calendar_rules_org_id_user_id_idx` ON `meeting_calendar_rules` (`org_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `meeting_scheduled_events` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`owner_user_id` text NOT NULL,
	`provider` text NOT NULL,
	`external_event_id` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`start_at` integer NOT NULL,
	`end_at` integer NOT NULL,
	`platform` text,
	`meeting_url_label` text,
	`url_ciphertext` text,
	`url_wrapped_data_key` text,
	`url_kek_id` text,
	`url_hash` text,
	`attendees` text DEFAULT '[]' NOT NULL,
	`is_private` integer DEFAULT false NOT NULL,
	`auto_join_override` text DEFAULT 'inherit' NOT NULL,
	`linked_session_id` text,
	`briefing_json` text,
	`synced_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `meeting_scheduled_events_org_id_owner_user_id_provider_external_event_id_idx` ON `meeting_scheduled_events` (`org_id`,`owner_user_id`,`provider`,`external_event_id`);--> statement-breakpoint
CREATE INDEX `meeting_scheduled_events_org_id_owner_user_id_start_at_idx` ON `meeting_scheduled_events` (`org_id`,`owner_user_id`,`start_at`);--> statement-breakpoint
CREATE INDEX `meeting_scheduled_events_start_at_idx` ON `meeting_scheduled_events` (`start_at`);--> statement-breakpoint
CREATE TABLE `meeting_segments` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`session_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text DEFAULT 'speech' NOT NULL,
	`speaker_name` text DEFAULT '' NOT NULL,
	`speaker_confidence` text DEFAULT 'medium' NOT NULL,
	`text` text NOT NULL,
	`start_ms` integer DEFAULT 0 NOT NULL,
	`end_ms` integer DEFAULT 0 NOT NULL,
	`stt_provider` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `meeting_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `meeting_segments_session_id_seq_idx` ON `meeting_segments` (`session_id`,`seq`);--> statement-breakpoint
CREATE INDEX `meeting_segments_org_id_session_id_idx` ON `meeting_segments` (`org_id`,`session_id`);--> statement-breakpoint
CREATE TABLE `meeting_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`trigger_message_id` text,
	`card_message_id` text,
	`summary_message_id` text,
	`transcript_artifact_id` text,
	`requested_by_user_id` text,
	`source` text DEFAULT 'tool' NOT NULL,
	`platform` text NOT NULL,
	`url_hash` text NOT NULL,
	`url_ciphertext` text NOT NULL,
	`url_wrapped_data_key` text NOT NULL,
	`url_kek_id` text NOT NULL,
	`url_label` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`display_name` text DEFAULT 'DougBot Notes' NOT NULL,
	`egress_mode` text DEFAULT 'direct' NOT NULL,
	`speech_mode` text DEFAULT 'local_only' NOT NULL,
	`status` text DEFAULT 'requested' NOT NULL,
	`failure_reason` text,
	`session_code` text NOT NULL,
	`transparency_posted_at` integer,
	`last_transparency_at` integer,
	`worker_id` text,
	`worker_url` text,
	`worker_boot_id` text,
	`lease_owner` text,
	`lease_expires_at` integer,
	`last_event_seq` integer DEFAULT 0 NOT NULL,
	`participants` text DEFAULT '[]' NOT NULL,
	`duration_seconds` integer DEFAULT 0 NOT NULL,
	`speech_cost_nano_usd` integer DEFAULT 0 NOT NULL,
	`template_id` text DEFAULT 'executive' NOT NULL,
	`summary_json` text,
	`started_at` integer,
	`ended_at` integer,
	`finalized_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `meeting_sessions_org_id_created_at_idx` ON `meeting_sessions` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `meeting_sessions_org_id_status_idx` ON `meeting_sessions` (`org_id`,`status`);--> statement-breakpoint
CREATE INDEX `meeting_sessions_status_lease_expires_at_idx` ON `meeting_sessions` (`status`,`lease_expires_at`);--> statement-breakpoint
CREATE TABLE `meeting_usage` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`session_id` text NOT NULL,
	`platform` text NOT NULL,
	`duration_seconds` integer DEFAULT 0 NOT NULL,
	`audio_seconds` integer DEFAULT 0 NOT NULL,
	`speech_cost_nano_usd` integer DEFAULT 0 NOT NULL,
	`started_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `meeting_usage_org_id_started_at_idx` ON `meeting_usage` (`org_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `mission_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`mission_id` text NOT NULL,
	`task_id` text,
	`session_id` text,
	`message_id` text,
	`question` text NOT NULL,
	`options` text NOT NULL,
	`recommendation` text,
	`why` text,
	`impact` text,
	`blocking` integer DEFAULT true NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`chosen` text,
	`chosen_by` text,
	`chosen_at` integer,
	`opinions` text DEFAULT '[]' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`mission_id`) REFERENCES `missions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chosen_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `mission_decisions_mission_id_status_idx` ON `mission_decisions` (`mission_id`,`status`);--> statement-breakpoint
CREATE TABLE `mission_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`mission_id` text NOT NULL,
	`task_id` text,
	`message_id` text,
	`auto` integer DEFAULT false NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`artifact_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`paths` text DEFAULT '[]' NOT NULL,
	`checklist` text DEFAULT '[]' NOT NULL,
	`checks` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`note` text,
	`save_to_wiki` integer DEFAULT false NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`mission_id`) REFERENCES `missions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `mission_deliveries_mission_id_status_idx` ON `mission_deliveries` (`mission_id`,`status`);--> statement-breakpoint
CREATE TABLE `mission_events` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`mission_id` text NOT NULL,
	`kind` text NOT NULL,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`mission_id`) REFERENCES `missions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mission_events_mission_id_created_at_idx` ON `mission_events` (`mission_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `mission_files` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`mission_id` text NOT NULL,
	`name` text NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`sha256` text DEFAULT '' NOT NULL,
	`source` text DEFAULT 'server' NOT NULL,
	`last_written_sha` text,
	`written_at` integer,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`mission_id`) REFERENCES `missions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mission_files_mission_id_name_unique` ON `mission_files` (`mission_id`,`name`);--> statement-breakpoint
CREATE TABLE `mission_join_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`mission_id` text NOT NULL,
	`user_id` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`role` text,
	`decided_by` text,
	`decided_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`mission_id`) REFERENCES `missions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mission_join_requests_one_pending` ON `mission_join_requests` (`mission_id`,`user_id`) WHERE "mission_join_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `mission_join_requests_mission_id_status_idx` ON `mission_join_requests` (`mission_id`,`status`);--> statement-breakpoint
CREATE TABLE `mission_participants` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`mission_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`added_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`mission_id`) REFERENCES `missions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`added_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `mission_participants_org_id_user_id_idx` ON `mission_participants` (`org_id`,`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `mission_participants_mission_id_user_id_unique` ON `mission_participants` (`mission_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `mission_plan_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`mission_id` text NOT NULL,
	`version` integer NOT NULL,
	`items` text NOT NULL,
	`source` text DEFAULT 'executor' NOT NULL,
	`task_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`mission_id`) REFERENCES `missions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mission_plan_versions_mission_id_version_unique` ON `mission_plan_versions` (`mission_id`,`version`);--> statement-breakpoint
CREATE TABLE `mission_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`mission_id` text NOT NULL,
	`task_id` text,
	`session_id` text,
	`message_id` text,
	`title` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`pr_url` text,
	`artifact_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`note` text,
	`decided_by` text,
	`decided_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`mission_id`) REFERENCES `missions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `mission_reviews_mission_id_status_idx` ON `mission_reviews` (`mission_id`,`status`);--> statement-breakpoint
CREATE TABLE `missions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`thread_root_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`owner_id` text,
	`machine_id` text,
	`machine_lent_by` text,
	`executor` text DEFAULT 'claude' NOT NULL,
	`title` text NOT NULL,
	`goal` text NOT NULL,
	`findings` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'proposed' NOT NULL,
	`main_session_id` text NOT NULL,
	`repo_dir` text DEFAULT '' NOT NULL,
	`branch` text,
	`base_branch` text,
	`base_sha` text,
	`worktree_path` text,
	`worktree_state` text DEFAULT 'none' NOT NULL,
	`worktree_error` text,
	`worktree_fail_reason` text,
	`resume_tasks` integer DEFAULT true NOT NULL,
	`command_approval` text DEFAULT 'low_risk_auto' NOT NULL,
	`brain` text,
	`brain_model` text,
	`idle_wakeups` integer DEFAULT 0 NOT NULL,
	`plan_version` integer DEFAULT 0 NOT NULL,
	`plan_done` integer DEFAULT 0 NOT NULL,
	`plan_total` integer DEFAULT 0 NOT NULL,
	`plan_waiting` integer DEFAULT 0 NOT NULL,
	`inbox` text DEFAULT '[]' NOT NULL,
	`files_dirty_at` integer,
	`created_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`started_at` integer,
	`paused_at` integer,
	`closed_at` integer,
	`closed_by` text,
	`close_reason` text,
	`wiki_page_id` text,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`machine_lent_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`closed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`channel_id`) REFERENCES `channels`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `missions_org_id_status_idx` ON `missions` (`org_id`,`status`);--> statement-breakpoint
CREATE INDEX `missions_machine_id_idx` ON `missions` (`machine_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `missions_org_id_thread_root_id_unique` ON `missions` (`org_id`,`thread_root_id`);--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`kind` text NOT NULL,
	`waiting` integer DEFAULT false NOT NULL,
	`group_key` text NOT NULL,
	`actors` text DEFAULT '[]' NOT NULL,
	`count` integer DEFAULT 1 NOT NULL,
	`source` text DEFAULT '{}' NOT NULL,
	`latest` text DEFAULT '{}' NOT NULL,
	`read_at` integer,
	`done_at` integer,
	`done_by_user` integer DEFAULT false NOT NULL,
	`snoozed_until` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notifications_inbox` ON `notifications` (`org_id`,`user_id`,`updated_at`) WHERE "notifications"."done_at" is null;--> statement-breakpoint
CREATE INDEX `notifications_done` ON `notifications` (`org_id`,`user_id`,`done_at`) WHERE "notifications"."done_by_user" and "notifications"."done_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_open_group` ON `notifications` (`org_id`,`user_id`,`group_key`) WHERE "notifications"."done_at" is null and "notifications"."read_at" is null;--> statement-breakpoint
CREATE INDEX `notifications_group` ON `notifications` (`org_id`,`group_key`);--> statement-breakpoint
CREATE INDEX `notifications_snoozed` ON `notifications` (`snoozed_until`) WHERE "notifications"."snoozed_until" is not null and "notifications"."done_at" is null;--> statement-breakpoint
CREATE TABLE `operator_events` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`org_id` text,
	`user_id` text,
	`data` text DEFAULT '{}' NOT NULL,
	`xact_id` xid8 DEFAULT (pg_current_xact_id()) NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `operator_events_xactId_id_idx` ON `operator_events` (`xact_id`,`id`);--> statement-breakpoint
CREATE INDEX `operator_events_created_at_idx` ON `operator_events` (`created_at`);--> statement-breakpoint
CREATE TABLE `person_phones` (
	`user_id` text PRIMARY KEY NOT NULL,
	`number` text NOT NULL,
	`verified_at` integer,
	`verify_line_url` text,
	`use_as_caller_id` integer DEFAULT true NOT NULL,
	`verify_number` text,
	`verify_code` text,
	`verify_hook_hash` text,
	`verify_expires_at` integer,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `phone_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`run_id` text,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`trigger_message_id` text,
	`requested_by` text,
	`line_user_id` text,
	`from_number` text,
	`name` text,
	`to` text NOT NULL,
	`brief` text NOT NULL,
	`status` text DEFAULT 'calling' NOT NULL,
	`hook_hash` text NOT NULL,
	`provider_call_id` text,
	`engine` text DEFAULT 'gpt-live' NOT NULL,
	`seconds` integer,
	`credits` integer,
	`lines` text DEFAULT '[]' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`answered_at` integer,
	`taken_over_by` text,
	`taken_over_at` integer,
	`recording_blob_key` text,
	`recording_storage_config_id` text,
	`recording_mime` text,
	`ended_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`taken_over_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `phone_calls_org_id_created_at_idx` ON `phone_calls` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `phone_lines` (
	`user_id` text PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`from_number` text DEFAULT '' NOT NULL,
	`ciphertext` text NOT NULL,
	`wrapped_data_key` text NOT NULL,
	`kek_id` text NOT NULL,
	`token_hint` text NOT NULL,
	`engines` text DEFAULT '["gpt-live"]' NOT NULL,
	`capabilities` text DEFAULT '[]' NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `portal_card_archives` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`card_id` text NOT NULL,
	`client` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`type` text DEFAULT 'image' NOT NULL,
	`item` text,
	`task` text,
	`files` text DEFAULT '[]' NOT NULL,
	`snapshot` text NOT NULL,
	`archived_by` text,
	`archived_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `portal_card_archives_org_card` ON `portal_card_archives` (`org_id`,`card_id`);--> statement-breakpoint
CREATE INDEX `portal_card_archives_org_item` ON `portal_card_archives` (`org_id`,`item`);--> statement-breakpoint
CREATE TABLE `portal_card_file_backups` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`client` text NOT NULL,
	`card_id` text NOT NULL,
	`card_title` text DEFAULT '' NOT NULL,
	`card_type` text DEFAULT 'image' NOT NULL,
	`card_snapshot` text DEFAULT '{}' NOT NULL,
	`artifact_id` text NOT NULL,
	`file_name` text DEFAULT '' NOT NULL,
	`blob_key` text,
	`reason` text NOT NULL,
	`by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`restored_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_card_file_backups_org_card` ON `portal_card_file_backups` (`org_id`,`card_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `portal_card_file_backups_org_client` ON `portal_card_file_backups` (`org_id`,`client`,`created_at`);--> statement-breakpoint
CREATE TABLE `portal_cards` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`client` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`type` text DEFAULT 'image' NOT NULL,
	`state` text DEFAULT 'todo' NOT NULL,
	`caption` text DEFAULT '' NOT NULL,
	`date` text,
	`produce_on` text,
	`editor` text,
	`owner` text,
	`note` text DEFAULT '' NOT NULL,
	`files` text DEFAULT '[]' NOT NULL,
	`list` text,
	`order` integer DEFAULT 0 NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`labels` text DEFAULT '[]' NOT NULL,
	`members` text DEFAULT '[]' NOT NULL,
	`checklist` text DEFAULT '[]' NOT NULL,
	`comments` text DEFAULT '[]' NOT NULL,
	`item` text,
	`task` text,
	`done` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_cards_org_client` ON `portal_cards` (`org_id`,`client`,`order`);--> statement-breakpoint
CREATE TABLE `portal_client_links` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`client_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`client_id`) REFERENCES `portal_clients`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `portal_client_links_token` ON `portal_client_links` (`token_hash`);--> statement-breakpoint
CREATE INDEX `portal_client_links_client` ON `portal_client_links` (`org_id`,`client_id`);--> statement-breakpoint
CREATE TABLE `portal_clients` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`client` text NOT NULL,
	`name` text NOT NULL,
	`contacts` text DEFAULT '[]' NOT NULL,
	`color` text,
	`logo` text,
	`handle` text,
	`locale` text,
	`created_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `portal_clients_org_client` ON `portal_clients` (`org_id`,`client`);--> statement-breakpoint
CREATE TABLE `portal_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`state` text DEFAULT 'done' NOT NULL,
	`client` text NOT NULL,
	`item` text,
	`title` text,
	`missing` text DEFAULT '[]' NOT NULL,
	`error` text,
	`key` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `portal_jobs_key` ON `portal_jobs` (`org_id`,`key`);--> statement-breakpoint
CREATE TABLE `portal_labels` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`color` text DEFAULT 'gray' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_labels_org` ON `portal_labels` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `portal_lists` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`client` text NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'plan' NOT NULL,
	`starts_on` text,
	`ends_on` text,
	`week_backfilled` integer DEFAULT true,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_lists_org_client` ON `portal_lists` (`org_id`,`client`,`position`);--> statement-breakpoint
CREATE TABLE `portal_notices` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`client` text NOT NULL,
	`channel` text NOT NULL,
	`contact_id` text,
	`post_id` text,
	`version` integer,
	`at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_notices_client` ON `portal_notices` (`org_id`,`client`,`at`);--> statement-breakpoint
CREATE INDEX `portal_notices_outcome` ON `portal_notices` (`org_id`,`client`,`channel`,`contact_id`,`at`);--> statement-breakpoint
CREATE TABLE `portal_post_archive` (
	`post_id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`client` text NOT NULL,
	`archived_by` text,
	`reason` text,
	`archived_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`post_id`) REFERENCES `portal_posts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_post_archive_org_client` ON `portal_post_archive` (`org_id`,`client`,`archived_at`);--> statement-breakpoint
CREATE TABLE `portal_post_events` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`post_id` text NOT NULL,
	`client` text NOT NULL,
	`kind` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`by` text,
	`text` text,
	`at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`client_read_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`post_id`) REFERENCES `portal_posts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_post_events_post` ON `portal_post_events` (`post_id`,`at`);--> statement-breakpoint
CREATE INDEX `portal_post_events_client` ON `portal_post_events` (`org_id`,`client`,`at`);--> statement-breakpoint
CREATE TABLE `portal_post_files` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`post_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`role` text DEFAULT 'media' NOT NULL,
	`name` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`blob_key` text NOT NULL,
	`storage_config_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`post_id`) REFERENCES `portal_posts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_post_files_post` ON `portal_post_files` (`post_id`,`version`,`role`,`position`);--> statement-breakpoint
CREATE TABLE `portal_post_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`post_id` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`at_seconds` real,
	`page` integer,
	`x` real,
	`y` real,
	`text` text NOT NULL,
	`files` text DEFAULT '[]' NOT NULL,
	`by` text,
	`kind` text,
	`at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`draft` integer DEFAULT false NOT NULL,
	`voice` text,
	`attachments` text DEFAULT '[]' NOT NULL,
	`links` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`post_id`) REFERENCES `portal_posts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_post_notes_post` ON `portal_post_notes` (`post_id`,`at`);--> statement-breakpoint
CREATE TABLE `portal_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`client` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`type` text DEFAULT 'image' NOT NULL,
	`status` text DEFAULT 'sent' NOT NULL,
	`caption` text DEFAULT '' NOT NULL,
	`editor` text,
	`video` integer DEFAULT false NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`scheduled_for` integer,
	`released` integer DEFAULT false NOT NULL,
	`published_at` integer,
	`post_url` text,
	`card` text,
	`seen_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_posts_client` ON `portal_posts` (`org_id`,`client`,`updated_at`);--> statement-breakpoint
CREATE TABLE `portal_uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer DEFAULT 0 NOT NULL,
	`blob_key` text NOT NULL,
	`storage_config_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `portal_uploads_org` ON `portal_uploads` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `instinct_purchases` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text,
	`run_id` text,
	`item_key` text NOT NULL,
	`item` text NOT NULL,
	`store` text DEFAULT '' NOT NULL,
	`url` text,
	`unit_cents` integer NOT NULL,
	`quantity` integer DEFAULT 1 NOT NULL,
	`currency` text DEFAULT 'BRL' NOT NULL,
	`decided` text NOT NULL,
	`decided_by_user_id` text,
	`used_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `instinct_purchases_org_id_item_key_created_at_idx` ON `instinct_purchases` (`org_id`,`item_key`,`created_at`);--> statement-breakpoint
CREATE INDEX `instinct_purchases_org_id_run_id_idx` ON `instinct_purchases` (`org_id`,`run_id`);--> statement-breakpoint
CREATE TABLE `instance_push` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`vapid_public_key` text,
	`vapid_private_key` text,
	`relay_url` text,
	`relay_instance_id` text,
	`relay_secret` text,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	CONSTRAINT "instance_push_one_row" CHECK("instance_push"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `live_activities` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`run_id` text,
	`agent_id` text,
	`since` integer,
	`present_until` integer,
	`token` text NOT NULL,
	`app_id` text,
	`apns_sandbox` integer DEFAULT false NOT NULL,
	`locale` text NOT NULL,
	`state` text,
	`sent_at` integer,
	`ended_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `live_activities_token_unique` ON `live_activities` (`token`);--> statement-breakpoint
CREATE INDEX `live_activities_run_id_idx` ON `live_activities` (`run_id`);--> statement-breakpoint
CREATE INDEX `live_activities_open_idx` ON `live_activities` (`created_at`) WHERE "live_activities"."ended_at" is null;--> statement-breakpoint
CREATE TABLE `push_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`token` text NOT NULL,
	`platform` text NOT NULL,
	`web_keys` text,
	`session_id` text,
	`app_id` text,
	`apns_sandbox` integer DEFAULT false NOT NULL,
	`locale` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_seen_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `push_devices_token_unique` ON `push_devices` (`token`);--> statement-breakpoint
CREATE INDEX `push_devices_user_id_idx` ON `push_devices` (`user_id`);--> statement-breakpoint
CREATE INDEX `push_devices_session_id_idx` ON `push_devices` (`session_id`);--> statement-breakpoint
CREATE TABLE `push_relay_instances` (
	`id` text PRIMARY KEY NOT NULL,
	`secret_hash` text NOT NULL,
	`sent` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_seen_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`blocked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `push_relay_instances_secret_hash_unique` ON `push_relay_instances` (`secret_hash`);--> statement-breakpoint
CREATE TABLE `agent_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`run_id` text,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`message_id` text,
	`requested_by_user_id` text,
	`kind` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text NOT NULL,
	`target` text DEFAULT '{}' NOT NULL,
	`params` text DEFAULT '{}' NOT NULL,
	`before` text,
	`after` text,
	`state` text DEFAULT '{}' NOT NULL,
	`undoable_until` integer NOT NULL,
	`undone_at` integer,
	`undone_by_user_id` text,
	`redone_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_actions_org_id_message_id_idx` ON `agent_actions` (`org_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `agent_actions_run_id_idx` ON `agent_actions` (`run_id`);--> statement-breakpoint
CREATE INDEX `agent_actions_org_id_target_id_idx` ON `agent_actions` (`org_id`,`target_id`);--> statement-breakpoint
CREATE TABLE `agent_budget_periods` (
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`period_start` text NOT NULL,
	`spent_nano_usd` integer DEFAULT 0 NOT NULL,
	`reserved_nano_usd` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`agent_id`, `period_start`),
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `agent_consultations` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`asker_run_id` text NOT NULL,
	`asker_agent_id` text NOT NULL,
	`target_agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`message_id` text NOT NULL,
	`target_run_id` text,
	`wait_id` text NOT NULL,
	`question` text NOT NULL,
	`chain` text NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`kind` text DEFAULT 'question' NOT NULL,
	`answer` text,
	`answered_at` integer,
	`reported_at` integer,
	`expects_reply` integer DEFAULT true NOT NULL,
	`lane_key` text,
	`synthetic_failure` integer DEFAULT false NOT NULL,
	`handled_by_run_id` text,
	`handled_at` integer,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`asker_run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`asker_agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`target_agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_consultations_asker_run_id_idx` ON `agent_consultations` (`asker_run_id`);--> statement-breakpoint
CREATE INDEX `agent_consultations_expires_at_idx` ON `agent_consultations` (`expires_at`) WHERE "agent_consultations"."status" = 'open';--> statement-breakpoint
CREATE INDEX `agent_consultations_target_run_id_idx` ON `agent_consultations` (`target_run_id`);--> statement-breakpoint
CREATE INDEX `agent_consultations_org_id_asker_agent_id_created_at_idx` ON `agent_consultations` (`org_id`,`asker_agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `agent_consultations_org_id_channel_id_idx` ON `agent_consultations` (`org_id`,`channel_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_consultations_message_id_unique` ON `agent_consultations` (`message_id`);--> statement-breakpoint
CREATE TABLE `agent_questions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`run_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`message_id` text,
	`tool_use_id` text NOT NULL,
	`text` text NOT NULL,
	`choices` text,
	`requested_for_user_id` text,
	`status` text DEFAULT 'open' NOT NULL,
	`answer` text,
	`answered_by_user_id` text,
	`answered_at` integer,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_questions_channel_id_status_idx` ON `agent_questions` (`channel_id`,`status`);--> statement-breakpoint
CREATE INDEX `agent_questions_expires_at_idx` ON `agent_questions` (`expires_at`) WHERE "agent_questions"."status" = 'open';--> statement-breakpoint
CREATE INDEX `agent_questions_org_id_created_at_idx` ON `agent_questions` (`org_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_questions_run_id_tool_use_id_unique` ON `agent_questions` (`run_id`,`tool_use_id`);--> statement-breakpoint
CREATE TABLE `agent_repositories` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`repo` text NOT NULL,
	`position` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_repositories_agent_id_repo_unique` ON `agent_repositories` (`agent_id`,`repo`);--> statement-breakpoint
CREATE TABLE `agent_run_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`run_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`data` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_run_steps_run_id_idx` ON `agent_run_steps` (`run_id`) WHERE "agent_run_steps"."kind" = 'error' and "agent_run_steps"."data"->>'reason' = 'brain_unavailable';--> statement-breakpoint
CREATE INDEX `agent_run_steps_tool_calls_idx` ON `agent_run_steps` (`org_id`,`created_at`) WHERE "agent_run_steps"."kind" = 'tool_call';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_run_steps_run_id_seq_unique` ON `agent_run_steps` (`run_id`,`seq`);--> statement-breakpoint
CREATE TABLE `agent_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_root_id` text NOT NULL,
	`reply_in_thread` integer DEFAULT false NOT NULL,
	`trigger_message_id` text NOT NULL,
	`trigger` text NOT NULL,
	`hop` integer NOT NULL,
	`stretch_id` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`error` text,
	`reply_message_id` text,
	`transcript` text,
	`turns` integer DEFAULT 0 NOT NULL,
	`pending_message_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`after_message_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`issue_id` text,
	`browser_profile_id` text,
	`browser_profile_own` integer,
	`browser_profile_turn_at` integer,
	`heartbeat_at` integer,
	`working_since` integer,
	`waiting_machine_id` text,
	`brain_session_id` text,
	`background` integer DEFAULT false NOT NULL,
	`brain` text,
	`work_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`work_id`) REFERENCES `agent_works`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_runs_work_idx` ON `agent_runs` (`work_id`) WHERE "agent_runs"."work_id" is not null;--> statement-breakpoint
CREATE INDEX `agent_runs_org_id_status_idx` ON `agent_runs` (`org_id`,`status`);--> statement-breakpoint
CREATE INDEX `agent_runs_thread_root_id_idx` ON `agent_runs` (`thread_root_id`);--> statement-breakpoint
CREATE INDEX `agent_runs_org_id_agent_id_created_at_idx` ON `agent_runs` (`org_id`,`agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `agent_runs_created_at_idx` ON `agent_runs` (`created_at`);--> statement-breakpoint
CREATE INDEX `agent_runs_issue_id_created_at_idx` ON `agent_runs` (`issue_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `agent_runs_org_id_stretch_id_idx` ON `agent_runs` (`org_id`,`stretch_id`) WHERE "agent_runs"."stretch_id" is not null;--> statement-breakpoint
CREATE INDEX `agent_runs_waiting_machine_idx` ON `agent_runs` (`waiting_machine_id`) WHERE "agent_runs"."waiting_machine_id" is not null;--> statement-breakpoint
CREATE INDEX `agent_runs_done_finished_idx` ON `agent_runs` (`org_id`,`finished_at`) WHERE "agent_runs"."status" = 'done';--> statement-breakpoint
CREATE UNIQUE INDEX `agent_runs_trigger_message_id_agent_id_unique` ON `agent_runs` (`trigger_message_id`,`agent_id`);--> statement-breakpoint
CREATE TABLE `agent_scopes` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`connection_id` text,
	`scope` text NOT NULL,
	`granted_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_scopes_agent_id_connection_id_scope_unique` ON `agent_scopes` (`agent_id`,coalesce(`connection_id`,''),`scope`);--> statement-breakpoint
CREATE TABLE `agent_works` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`home_thread_id` text,
	`anchor_message_id` text NOT NULL,
	`own_thread` integer NOT NULL,
	`title` text NOT NULL,
	`plan` text DEFAULT '[]' NOT NULL,
	`issue_id` text,
	`status` text NOT NULL,
	`how` text NOT NULL,
	`requested_by_user_id` text,
	`update_seq` integer DEFAULT 0 NOT NULL,
	`last_update_at` integer NOT NULL,
	`last_update_text` text,
	`next_update_at` integer,
	`estimate_at` integer,
	`result_message_id` text,
	`started_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`finished_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_works_anchor_message_id_unique` ON `agent_works` (`anchor_message_id`);--> statement-breakpoint
CREATE INDEX `agent_works_org_id_status_idx` ON `agent_works` (`org_id`,`status`) WHERE "agent_works"."status" in ('queued', 'live');--> statement-breakpoint
CREATE INDEX `agent_works_agent_id_status_idx` ON `agent_works` (`agent_id`,`status`) WHERE "agent_works"."status" in ('queued', 'live');--> statement-breakpoint
CREATE INDEX `agent_works_issue_id_idx` ON `agent_works` (`issue_id`) WHERE "agent_works"."issue_id" is not null;--> statement-breakpoint
CREATE TABLE `approval_covers` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`from_user_id` text NOT NULL,
	`to_user_id` text NOT NULL,
	`mode` text DEFAULT 'while_out' NOT NULL,
	`risky` integer DEFAULT false NOT NULL,
	`ends_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`,`from_user_id`) REFERENCES `organization_members`(`org_id`,`user_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`to_user_id`) REFERENCES `organization_members`(`org_id`,`user_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `approval_covers_org_id_to_user_id_idx` ON `approval_covers` (`org_id`,`to_user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `approval_covers_org_id_from_user_id_unique` ON `approval_covers` (`org_id`,`from_user_id`);--> statement-breakpoint
CREATE TABLE `approval_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`connection_id` text,
	`tool` text NOT NULL,
	`action` text DEFAULT '' NOT NULL,
	`granted_by_user_id` text NOT NULL,
	`message_id` text,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `connector_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `approval_grants_lookup` ON `approval_grants` (`org_id`,`agent_id`,`channel_id`,`expires_at`);--> statement-breakpoint
CREATE TABLE `approval_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`connection_id` text,
	`tool` text NOT NULL,
	`action` text DEFAULT '' NOT NULL,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `connector_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `approval_rules_no_connection` ON `approval_rules` (`agent_id`,`tool`,`action`) WHERE "approval_rules"."connection_id" is null;--> statement-breakpoint
CREATE INDEX `approval_rules_connection_id_idx` ON `approval_rules` (`connection_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `approval_rules_agent_id_connection_id_tool_action_unique` ON `approval_rules` (`agent_id`,`connection_id`,`tool`,`action`);--> statement-breakpoint
CREATE TABLE `approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`run_id` text,
	`mission_id` text,
	`mission_task_id` text,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_root_id` text NOT NULL,
	`message_id` text,
	`tool_use_id` text NOT NULL,
	`tool` text NOT NULL,
	`scope` text NOT NULL,
	`connection_id` text,
	`params` text NOT NULL,
	`action_hash` text NOT NULL,
	`title` text NOT NULL,
	`detail` text DEFAULT '' NOT NULL,
	`why` text DEFAULT '' NOT NULL,
	`origin` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`owner_user_id` text,
	`decided_by_user_id` text,
	`decided_at` integer,
	`reason` text,
	`expires_at` integer NOT NULL,
	`reminded_at` integer,
	`executed_at` integer,
	`result` text,
	`approve_always` text,
	`routine_id` text,
	`run_at` integer,
	`approvers` text,
	`requested_by_user_id` text,
	`high_risk` integer DEFAULT true NOT NULL,
	`decided_for_user_id` text,
	`superseded_by_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `approvals_org_id_status_created_at_idx` ON `approvals` (`org_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `approvals_expires_at_idx` ON `approvals` (`expires_at`) WHERE "approvals"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `approvals_routine_id_run_at_idx` ON `approvals` (`routine_id`,`run_at`) WHERE "approvals"."run_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `approvals_run_id_tool_use_id_unique` ON `approvals` (`run_id`,`tool_use_id`);--> statement-breakpoint
CREATE TABLE `autonomy_signals` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`kind` text NOT NULL,
	`signature` text,
	`title` text DEFAULT '' NOT NULL,
	`channel_id` text,
	`run_id` text,
	`message_id` text,
	`state` text,
	`decided_by_user_id` text,
	`done_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `autonomy_signals_org_id_agent_id_signature_created_at_idx` ON `autonomy_signals` (`org_id`,`agent_id`,`signature`,`created_at`);--> statement-breakpoint
CREATE INDEX `autonomy_signals_org_id_agent_id_kind_created_at_idx` ON `autonomy_signals` (`org_id`,`agent_id`,`kind`,`created_at`);--> statement-breakpoint
CREATE INDEX `autonomy_signals_kind_idx` ON `autonomy_signals` (`kind`) WHERE "autonomy_signals"."done_at" is null;--> statement-breakpoint
CREATE TABLE `budget_reservations` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`period_start` text NOT NULL,
	`amount_nano_usd` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `budget_reservations_agent_id_expires_at_idx` ON `budget_reservations` (`agent_id`,`expires_at`);--> statement-breakpoint
CREATE TABLE `machine_access_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_root_id` text,
	`run_id` text,
	`requested_by_user_id` text,
	`path` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`scope` text,
	`decided_at` integer,
	`woke_at` integer,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `machine_access_requests_machine_id_status_idx` ON `machine_access_requests` (`machine_id`,`status`);--> statement-breakpoint
CREATE INDEX `machine_access_requests_org_id_agent_id_created_at_idx` ON `machine_access_requests` (`org_id`,`agent_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `machine_holds` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`run_id` text,
	`what` text NOT NULL,
	`why` text NOT NULL,
	`pid` integer,
	`browser` integer DEFAULT false NOT NULL,
	`until` integer,
	`ended_at` integer,
	`end_reason` text,
	`ended_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `machine_holds_org_id_agent_id_created_at_idx` ON `machine_holds` (`org_id`,`agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `machine_holds_machine_id_idx` ON `machine_holds` (`machine_id`) WHERE "machine_holds"."ended_at" is null;--> statement-breakpoint
CREATE TABLE `machine_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`scope_id` text,
	`machine_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_root_id` text,
	`run_id` text,
	`requested_by_user_id` text,
	`mission_id` text,
	`title` text NOT NULL,
	`executor` text NOT NULL,
	`command` text DEFAULT '' NOT NULL,
	`prompt` text,
	`session_id` text,
	`branch` text,
	`cwd` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`exit_code` integer,
	`signal` text,
	`seconds` integer,
	`last_line` text,
	`recent_lines` text DEFAULT '[]' NOT NULL,
	`pr_url` text,
	`files` text DEFAULT '[]' NOT NULL,
	`result` text,
	`canceled_by` text,
	`resumed_from_id` text,
	`resumed_task_id` text,
	`resume_count` integer DEFAULT 0 NOT NULL,
	`waiting_for` text,
	`mode` text,
	`start_sha` text,
	`end_sha` text,
	`start_request` text,
	`woke_at` integer,
	`started_at` integer,
	`ended_at` integer,
	`last_event_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`mission_id`) REFERENCES `missions`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `machine_tasks_machine_id_status_idx` ON `machine_tasks` (`machine_id`,`status`);--> statement-breakpoint
CREATE INDEX `machine_tasks_org_id_agent_id_created_at_idx` ON `machine_tasks` (`org_id`,`agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `machine_tasks_org_id_channel_id_thread_root_id_idx` ON `machine_tasks` (`org_id`,`channel_id`,`thread_root_id`);--> statement-breakpoint
CREATE INDEX `machine_tasks_mission_id_idx` ON `machine_tasks` (`mission_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `machine_tasks_live_session` ON `machine_tasks` (`mission_id`,`session_id`) WHERE "machine_tasks"."mission_id" is not null and "machine_tasks"."session_id" is not null and "machine_tasks"."ended_at" is null;--> statement-breakpoint
CREATE TABLE `outbox` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text,
	`kind` text NOT NULL,
	`payload` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 8 NOT NULL,
	`next_attempt_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`locked_until` integer,
	`locked_by` text,
	`last_error` text,
	`last_error_status` integer,
	`dedupe_key` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outbox_dedupe_key_unique` ON `outbox` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `outbox_due_idx` ON `outbox` (`next_attempt_at`) WHERE "outbox"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `outbox_leased_idx` ON `outbox` (`locked_until`) WHERE "outbox"."status" = 'processing';--> statement-breakpoint
CREATE INDEX `outbox_created_idx` ON `outbox` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `outbox_run_jobs_idx` ON `outbox` (`dedupe_key`) WHERE "outbox"."kind" = 'agent_run.execute';--> statement-breakpoint
CREATE TABLE `person_usage_months` (
	`org_id` text NOT NULL,
	`person_id` text NOT NULL,
	`period_start` text NOT NULL,
	`spent_nano_usd` integer DEFAULT 0 NOT NULL,
	`raised_limit_nano_usd` integer,
	`raised_by_user_id` text,
	`requested_at` integer,
	`reached_at` integer,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `person_id`, `period_start`),
	FOREIGN KEY (`org_id`,`person_id`) REFERENCES `organization_members`(`org_id`,`user_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `right_hand_approvals` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`new_agents` integer DEFAULT true NOT NULL,
	`agent_changes` integer DEFAULT true NOT NULL,
	`budget_cap_nano_usd` integer DEFAULT 20000000000 NOT NULL,
	`guidance` text DEFAULT '' NOT NULL,
	`paused_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`,`user_id`) REFERENCES `organization_members`(`org_id`,`user_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `right_hand_approvals_org_id_user_id_unique` ON `right_hand_approvals` (`org_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `right_hand_decisions` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`for_user_id` text NOT NULL,
	`right_hand_id` text NOT NULL,
	`kind` text NOT NULL,
	`message_id` text NOT NULL,
	`proposed_by_agent_id` text,
	`outcome` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`called` integer DEFAULT false NOT NULL,
	`budget_added_nano_usd` integer DEFAULT 0 NOT NULL,
	`target_agent_id` text,
	`undone_at` integer,
	`undone_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `right_hand_decisions_org_id_for_user_id_created_at_idx` ON `right_hand_decisions` (`org_id`,`for_user_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `right_hand_decisions_org_id_message_id_unique` ON `right_hand_decisions` (`org_id`,`message_id`);--> statement-breakpoint
CREATE TABLE `routing_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`message_id` text NOT NULL,
	`strategy` text NOT NULL,
	`candidates` text NOT NULL,
	`needs_agent_score` real,
	`selected_agent_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`reason` text,
	`error` text,
	`usage_record_id` text,
	`outcome` text,
	`outcome_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `routing_decisions_org_id_created_at_idx` ON `routing_decisions` (`org_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `routing_decisions_message_id_unique` ON `routing_decisions` (`message_id`);--> statement-breakpoint
CREATE TABLE `run_tool_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`machine_id` text NOT NULL,
	`run_id` text,
	`task_id` text,
	`token_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `machine_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `run_tool_tokens_token_hash_unique` ON `run_tool_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `run_tool_tokens_run_id_idx` ON `run_tool_tokens` (`run_id`);--> statement-breakpoint
CREATE INDEX `run_tool_tokens_task_id_idx` ON `run_tool_tokens` (`task_id`);--> statement-breakpoint
CREATE TABLE `secret_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`run_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`message_id` text,
	`tool_use_id` text NOT NULL,
	`requested_for_user_id` text NOT NULL,
	`name` text NOT NULL,
	`label` text,
	`purpose` text NOT NULL,
	`target_kind` text NOT NULL,
	`target_path` text,
	`machine_id` text,
	`site` text,
	`username` text,
	`code_digits` integer,
	`public_key` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`delivered_at` integer,
	`delivered_size` integer,
	`removed_at` integer,
	`replaces` integer DEFAULT false NOT NULL,
	`end_reason` text,
	`superseded_by` text,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `secret_requests_agent_id_status_idx` ON `secret_requests` (`agent_id`,`status`);--> statement-breakpoint
CREATE INDEX `secret_requests_expires_at_idx` ON `secret_requests` (`expires_at`) WHERE "secret_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `secret_requests_org_id_created_at_idx` ON `secret_requests` (`org_id`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `secret_requests_run_id_tool_use_id_unique` ON `secret_requests` (`run_id`,`tool_use_id`);--> statement-breakpoint
CREATE TABLE `usage_records` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text,
	`kind` text DEFAULT 'agent' NOT NULL,
	`run_id` text,
	`credential_id` text,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`requested_model` text NOT NULL,
	`input_tokens` integer NOT NULL,
	`output_tokens` integer NOT NULL,
	`cache_read_tokens` integer DEFAULT 0 NOT NULL,
	`cache_write_tokens` integer DEFAULT 0 NOT NULL,
	`cost_nano_usd` integer NOT NULL,
	`partial` integer DEFAULT false NOT NULL,
	`billed_to` text DEFAULT 'org' NOT NULL,
	`machine_id` text,
	`brain_account_id` text,
	`person_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`credential_id`) REFERENCES `provider_credentials`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `usage_records_org_id_agent_id_created_at_idx` ON `usage_records` (`org_id`,`agent_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `usage_records_org_id_created_at_idx` ON `usage_records` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `usage_records_org_id_person_id_created_at_idx` ON `usage_records` (`org_id`,`person_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `usage_records_created_at_idx` ON `usage_records` (`created_at`);--> statement-breakpoint
CREATE TABLE `content_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`message_id` text NOT NULL,
	`author_type` text NOT NULL,
	`author_id` text,
	`reporter_user_id` text NOT NULL,
	`reason` text NOT NULL,
	`note` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reporter_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `content_reports_org_id_reporter_user_id_message_id_idx` ON `content_reports` (`org_id`,`reporter_user_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `content_reports_org_id_created_at_idx` ON `content_reports` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `user_blocks` (
	`org_id` text NOT NULL,
	`blocker_user_id` text NOT NULL,
	`blocked_user_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `blocker_user_id`, `blocked_user_id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blocker_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blocked_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `user_blocks_org_id_blocked_user_id_idx` ON `user_blocks` (`org_id`,`blocked_user_id`);--> statement-breakpoint
CREATE TABLE `org_sandbox_settings` (
	`org_id` text PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`exec_timeout_seconds` integer DEFAULT 60 NOT NULL,
	`require_approval` integer DEFAULT false NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `block_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`act` text NOT NULL,
	`kind` text NOT NULL,
	`payload` text DEFAULT '{}' NOT NULL,
	`for_user_id` text,
	`done_at` integer,
	`done_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`for_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`done_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `block_actions_act` ON `block_actions` (`artifact_id`,`act`);--> statement-breakpoint
CREATE INDEX `block_actions_org` ON `block_actions` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `agent_skills` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`installed_revision` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_skills_org_id_idx` ON `agent_skills` (`org_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_skills_agent_id_skill_id_unique` ON `agent_skills` (`agent_id`,`skill_id`);--> statement-breakpoint
CREATE TABLE `skill_files` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`version` integer NOT NULL,
	`path` text NOT NULL,
	`size` integer NOT NULL,
	`mime` text NOT NULL,
	`status` text NOT NULL,
	`storage_config_id` text,
	`blob_key` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `skill_files_org_id_idx` ON `skill_files` (`org_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `skill_files_skill_id_version_path_unique` ON `skill_files` (`skill_id`,`version`,`path`);--> statement-breakpoint
CREATE TABLE `skill_revisions` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`skill_id` text NOT NULL,
	`revision` integer NOT NULL,
	`description` text NOT NULL,
	`body` text NOT NULL,
	`metadata` text DEFAULT '{}' NOT NULL,
	`created_by_kind` text NOT NULL,
	`created_by_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`skill_id`) REFERENCES `skills`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `skill_revisions_skill_id_revision_idx` ON `skill_revisions` (`skill_id`,`revision`);--> statement-breakpoint
CREATE INDEX `skill_revisions_org_id_idx` ON `skill_revisions` (`org_id`);--> statement-breakpoint
CREATE TABLE `skills` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text NOT NULL,
	`body` text NOT NULL,
	`metadata` text DEFAULT '{}' NOT NULL,
	`source` text NOT NULL,
	`source_url` text,
	`source_via` text,
	`source_by_folder` integer DEFAULT false NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`default_for_new_agents` integer DEFAULT false NOT NULL,
	`created_by_user_id` text,
	`owner_user_id` text,
	`origin` text DEFAULT 'person' NOT NULL,
	`owner_agent_id` text,
	`house_skill` text,
	`locked` integer DEFAULT false NOT NULL,
	`agents_improve` integer,
	`use_count` integer DEFAULT 0 NOT NULL,
	`last_used_at` integer,
	`auto_update` integer DEFAULT false NOT NULL,
	`auto_update_user_id` text,
	`source_hash` text,
	`checked_at` integer,
	`pending_update` text,
	`edited_since_source` integer DEFAULT false NOT NULL,
	`link_base` text,
	`update_error` text,
	`last_update` text,
	`learned_said_at` integer,
	`marketplace_source` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`auto_update_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `skills_team_slug` ON `skills` (`org_id`,`slug`) WHERE "skills"."owner_user_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `skills_personal_slug` ON `skills` (`org_id`,`owner_user_id`,`slug`) WHERE "skills"."owner_user_id" is not null;--> statement-breakpoint
CREATE INDEX `skills_org_id_idx` ON `skills` (`org_id`);--> statement-breakpoint
CREATE TABLE `artifact_uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`run_id` text,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`computer` text NOT NULL,
	`machine_id` text,
	`path` text NOT NULL,
	`title` text,
	`note` text,
	`target_artifact_id` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`max_bytes` integer NOT NULL,
	`artifact_id` text,
	`version` integer,
	`error` text,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`agent_id`) REFERENCES `agents`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `artifact_uploads_org_id_created_at_idx` ON `artifact_uploads` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `artifact_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`version` integer NOT NULL,
	`storage_config_id` text,
	`blob_key` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`file_name` text,
	`width` integer,
	`height` integer,
	`note` text,
	`author_type` text NOT NULL,
	`author_id` text NOT NULL,
	`run_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `artifact_versions_org_id_storage_config_id_idx` ON `artifact_versions` (`org_id`,`storage_config_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `artifact_versions_artifact_id_version_unique` ON `artifact_versions` (`artifact_id`,`version`);--> statement-breakpoint
CREATE TABLE `artifacts` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`channel_id` text,
	`thread_id` text,
	`untrusted` integer DEFAULT false NOT NULL,
	`in_drive` integer DEFAULT true NOT NULL,
	`excerpt` text DEFAULT '' NOT NULL,
	`share` text DEFAULT 'conversation' NOT NULL,
	`share_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`share_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`current_version` integer DEFAULT 1 NOT NULL,
	`conversation_channel_id` text,
	`conversation_root_id` text,
	`created_by_type` text NOT NULL,
	`created_by_id` text NOT NULL,
	`updated_by_type` text NOT NULL,
	`updated_by_id` text NOT NULL,
	`deleted_at` integer,
	`folder_id` text,
	`expires_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`folder_id`) REFERENCES `drive_folders`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `artifacts_org_id_updated_at_idx` ON `artifacts` (`org_id`,`updated_at`);--> statement-breakpoint
CREATE INDEX `artifacts_channel_id_idx` ON `artifacts` (`channel_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `artifacts_conversation_channel_id_idx` ON `artifacts` (`conversation_channel_id`);--> statement-breakpoint
CREATE TABLE `audit_checkpoints` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`seq` integer NOT NULL,
	`hash` text NOT NULL,
	`signed_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`signature` text NOT NULL,
	`key_id` text NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `audit_checkpoints_org_id_seq_idx` ON `audit_checkpoints` (`org_id`,`seq`);--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`actor_type` text NOT NULL,
	`actor_id` text,
	`action` text NOT NULL,
	`target_type` text NOT NULL,
	`target_id` text,
	`details` text DEFAULT '{}' NOT NULL,
	`run_id` text,
	`channel_id` text,
	`on_behalf_of_user_id` text,
	`outcome` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`seq` integer,
	`prev_hash` text,
	`hash` text,
	`operation_id` text,
	`cause` text,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `audit_log_org_id_created_at_idx` ON `audit_log` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `audit_log_org_id_id_idx` ON `audit_log` (`org_id`,`id`);--> statement-breakpoint
CREATE INDEX `audit_log_org_id_actor_type_actor_id_id_idx` ON `audit_log` (`org_id`,`actor_type`,`actor_id`,`id`);--> statement-breakpoint
CREATE UNIQUE INDEX `audit_log_org_seq` ON `audit_log` (`org_id`,`seq`);--> statement-breakpoint
CREATE INDEX `audit_log_operation` ON `audit_log` (`org_id`,`operation_id`);--> statement-breakpoint
CREATE TRIGGER `audit_log_append_only_update` BEFORE UPDATE ON `audit_log`
WHEN coalesce(current_setting('dougbot.audit_purge', true), '') = '' AND NOT (
  old.seq IS NULL AND new.seq IS NOT NULL
  AND new.id IS old.id AND new.org_id IS old.org_id AND new.actor_type IS old.actor_type
  AND new.actor_id IS old.actor_id AND new.action IS old.action AND new.target_type IS old.target_type
  AND new.target_id IS old.target_id AND new.details IS old.details AND new.run_id IS old.run_id
  AND new.channel_id IS old.channel_id AND new.on_behalf_of_user_id IS old.on_behalf_of_user_id
  AND new.outcome IS old.outcome AND new.created_at IS old.created_at
  AND new.operation_id IS old.operation_id AND new.cause IS old.cause)
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only (docs/adr/doug-0152-auditable-ai-governance.md)'); END;--> statement-breakpoint
CREATE TRIGGER `audit_log_append_only_delete` BEFORE DELETE ON `audit_log`
WHEN coalesce(current_setting('dougbot.audit_purge', true), '') = ''
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only (docs/adr/doug-0152-auditable-ai-governance.md)'); END;
--> statement-breakpoint
CREATE TABLE `blobs` (
	`key` text PRIMARY KEY NOT NULL,
	`org_id` text,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`content` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `blobs_org_id_idx` ON `blobs` (`org_id`);--> statement-breakpoint
CREATE TABLE `block_states` (
	`artifact_id` text NOT NULL,
	`version` integer NOT NULL,
	`org_id` text NOT NULL,
	`state` text DEFAULT '{}' NOT NULL,
	`changes` text DEFAULT '{}' NOT NULL,
	`rev` integer DEFAULT 0 NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`artifact_id`, `version`),
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `block_states_org_id_idx` ON `block_states` (`org_id`);--> statement-breakpoint
CREATE TABLE `choice_answers` (
	`artifact_id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`picks` text NOT NULL,
	`message_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `choice_answers_org_id_idx` ON `choice_answers` (`org_id`);--> statement-breakpoint
CREATE TABLE `drive_folders` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`parent_id` text,
	`name` text NOT NULL,
	`created_by_type` text NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`parent_id`) REFERENCES `drive_folders`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `drive_folders_org` ON `drive_folders` (`org_id`,`parent_id`);--> statement-breakpoint
CREATE TABLE `poll_votes` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`artifact_id` text NOT NULL,
	`user_id` text NOT NULL,
	`option` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`artifact_id`) REFERENCES `polls`(`artifact_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `poll_votes_choice` ON `poll_votes` (`artifact_id`,`user_id`,`option`);--> statement-breakpoint
CREATE INDEX `poll_votes_org_id_idx` ON `poll_votes` (`org_id`);--> statement-breakpoint
CREATE TABLE `polls` (
	`artifact_id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`run_id` text NOT NULL,
	`closes_at` integer NOT NULL,
	`closed_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`artifact_id`) REFERENCES `artifacts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `polls_org_id_idx` ON `polls` (`org_id`);--> statement-breakpoint
CREATE TABLE `storage_configs` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`options` text NOT NULL,
	`secret_ciphertext` text,
	`wrapped_data_key` text,
	`kek_id` text,
	`access_key_hint` text DEFAULT '' NOT NULL,
	`secret_hint` text DEFAULT '' NOT NULL,
	`fingerprint` text NOT NULL,
	`status` text NOT NULL,
	`last_error` text,
	`verified_at` integer,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `storage_configs_org_id_status_idx` ON `storage_configs` (`org_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `storage_configs_one_active` ON `storage_configs` (`org_id`) WHERE "storage_configs"."status" = 'active';--> statement-breakpoint
CREATE TABLE `storage_migrations` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`to_storage_config_id` text,
	`status` text DEFAULT 'running' NOT NULL,
	`copied` integer DEFAULT 0 NOT NULL,
	`total` integer DEFAULT 0 NOT NULL,
	`cursor` text,
	`error` text,
	`started_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`started_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `storage_migrations_org_id_created_at_idx` ON `storage_migrations` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `team_action_checks` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`run_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`message_id` text,
	`tool` text NOT NULL,
	`targets` text DEFAULT '{}'::text[] NOT NULL,
	`matches` text DEFAULT '[]' NOT NULL,
	`outcome` text DEFAULT 'held' NOT NULL,
	`reason` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `team_action_checks_run_id_idx` ON `team_action_checks` (`run_id`);--> statement-breakpoint
CREATE INDEX `team_action_checks_org_id_message_id_idx` ON `team_action_checks` (`org_id`,`message_id`);--> statement-breakpoint
CREATE TABLE `team_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`run_id` text,
	`channel_id` text,
	`source` text NOT NULL,
	`tool` text NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`targets` text DEFAULT '{}'::text[] NOT NULL,
	`reason` text,
	`ref` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `team_actions_org_id_created_at_idx` ON `team_actions` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `team_actions_targets_idx` ON `team_actions` (`targets`);--> statement-breakpoint
CREATE INDEX `team_actions_org_id_ref_idx` ON `team_actions` (`org_id`,`ref`);--> statement-breakpoint
CREATE TABLE `instance_server_update` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`checked_at` integer,
	`checked_for` text,
	`latest_commit` text,
	`latest_version` text,
	`latest_date` integer,
	`notes` text,
	`guide_url` text,
	`command` text,
	CONSTRAINT "instance_server_update_one_row" CHECK("instance_server_update"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `instance_telemetry` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`instance_id` text DEFAULT (gen_random_uuid()) NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`started_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`host_load` text,
	`host_samples` text,
	`next_report_at` integer,
	`owner_user_id` text,
	CONSTRAINT "instance_telemetry_one_row" CHECK("instance_telemetry"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `org_roles` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`kind` text DEFAULT 'custom' NOT NULL,
	`name` text NOT NULL,
	`icon` text DEFAULT 'shield' NOT NULL,
	`color` text DEFAULT 'graphite' NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`permissions` text DEFAULT '{}'::text[] NOT NULL,
	`mentionable` integer DEFAULT true NOT NULL,
	`hoist` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `org_roles_everyone` ON `org_roles` (`org_id`) WHERE "org_roles"."kind" = 'everyone';--> statement-breakpoint
CREATE INDEX `org_roles_org_id_position_idx` ON `org_roles` (`org_id`,`position`);--> statement-breakpoint
CREATE UNIQUE INDEX `org_roles_org_id_id_unique` ON `org_roles` (`org_id`,`id`);--> statement-breakpoint
CREATE TABLE `organization_invitations` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text NOT NULL,
	`role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`token_hash` text NOT NULL,
	`invited_by_user_id` text,
	`channel_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`note` text,
	`agent_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`expires_at` integer NOT NULL,
	`accepted_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invited_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_invitations_token_hash_unique` ON `organization_invitations` (`token_hash`);--> statement-breakpoint
CREATE INDEX `organization_invitations_org_id_idx` ON `organization_invitations` (`org_id`);--> statement-breakpoint
CREATE INDEX `organization_invitations_email_idx` ON `organization_invitations` (`email`);--> statement-breakpoint
CREATE TABLE `organization_invite_links` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`token_hash` text NOT NULL,
	`created_by_user_id` text,
	`expires_at` integer NOT NULL,
	`revoked_at` integer,
	`uses` integer DEFAULT 0 NOT NULL,
	`role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`channel_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`agent_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`max_uses` integer,
	`plain` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_invite_links_token_hash_unique` ON `organization_invite_links` (`token_hash`);--> statement-breakpoint
CREATE INDEX `organization_invite_links_org_id_idx` ON `organization_invite_links` (`org_id`);--> statement-breakpoint
CREATE TABLE `organization_join_code_events` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`mailbox` text NOT NULL,
	`kind` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `organization_join_code_events_mailbox_at_idx` ON `organization_join_code_events` (`mailbox`,`at`);--> statement-breakpoint
CREATE INDEX `organization_join_code_events_at_idx` ON `organization_join_code_events` (`at`);--> statement-breakpoint
CREATE TABLE `organization_join_codes` (
	`org_id` text NOT NULL,
	`email` text NOT NULL,
	`code_hash` text,
	`tries` integer DEFAULT 0 NOT NULL,
	`sent_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`verified_hash` text,
	`verified_until` integer,
	PRIMARY KEY(`org_id`, `email`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `organization_join_requests` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`link_id` text,
	`user_id` text,
	`email` text NOT NULL,
	`verified_at` integer,
	`name` text NOT NULL,
	`note` text,
	`locale` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`role` text,
	`role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`reason` text,
	`decided_by_user_id` text,
	`decided_at` integer,
	`invitation_id` text,
	`suggested_by_user_id` text,
	`password_hash` text,
	`claim_hash` text,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`link_id`) REFERENCES `organization_invite_links`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`decided_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`invitation_id`) REFERENCES `organization_invitations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`suggested_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_join_requests_pending` ON `organization_join_requests` (`org_id`,`email`) WHERE "organization_join_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX `organization_join_requests_org_id_email_idx` ON `organization_join_requests` (`org_id`,`email`);--> statement-breakpoint
CREATE TABLE `organization_member_roles` (
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `user_id`, `role_id`),
	FOREIGN KEY (`org_id`,`user_id`) REFERENCES `organization_members`(`org_id`,`user_id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`org_id`,`role_id`) REFERENCES `org_roles`(`org_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `organization_member_roles_org_id_role_id_idx` ON `organization_member_roles` (`org_id`,`role_id`);--> statement-breakpoint
CREATE TABLE `organization_members` (
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text NOT NULL,
	`last_seen_at` integer,
	`handle` text,
	`timezone` text,
	`availability` text DEFAULT 'auto' NOT NULL,
	`status_text` text,
	`status_emoji` text,
	`status_until` integer,
	`notice_prefs` text DEFAULT '{}' NOT NULL,
	`start_page` text DEFAULT 'home' NOT NULL,
	`start_channel_id` text,
	`sidebar_items` text DEFAULT '{}' NOT NULL,
	`issues_view` text DEFAULT '{}' NOT NULL,
	`show_activity` integer DEFAULT false NOT NULL,
	`agent_style` text,
	`chat_prefs` text DEFAULT '{}' NOT NULL,
	`home_dashboard_id` text,
	`team_week` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `user_id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `organization_members_user_id_idx` ON `organization_members` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `organization_members_org_handle` ON `organization_members` (`org_id`,`handle`);--> statement-breakpoint
CREATE TABLE `organizations` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`name` text NOT NULL,
	`context` text DEFAULT '' NOT NULL,
	`logo` text,
	`standing` text DEFAULT 'active' NOT NULL,
	`standing_reason` text,
	`standing_note` text,
	`standing_notice` text DEFAULT 'shown' NOT NULL,
	`standing_changed_at` integer,
	`onboarding_step` text DEFAULT 'done' NOT NULL,
	`onboarded_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)),
	`limit_members` integer,
	`limit_members_max` integer,
	`payer_user_id` text,
	`limit_storage_bytes` integer,
	`limit_upload_bytes_per_day` integer,
	`limit_platform_nano_usd` integer,
	`limit_connector_nano_usd` integer,
	`limits_updated_at` integer,
	`platform_alert_month` text,
	`platform_alert_percent` integer,
	`deletion_due_at` integer,
	`deletion_requested_at` integer,
	`deletion_requested_by` text,
	`deletion_hold_at` integer,
	`deletion_hold_reason` text,
	`reset_requested_at` integer,
	`reset_requested_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`deletion_requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`reset_requested_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `vault_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`owner_user_id` text,
	`label` text NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`secret_ciphertext` text NOT NULL,
	`wrapped_data_key` text NOT NULL,
	`kek_id` text NOT NULL,
	`audience_everyone` integer DEFAULT false NOT NULL,
	`audience_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`audience_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`all_agents` integer DEFAULT false NOT NULL,
	`agent_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`status` text DEFAULT 'ready' NOT NULL,
	`error_code` text,
	`synced_at` integer,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `vault_connections_org_id_idx` ON `vault_connections` (`org_id`);--> statement-breakpoint
CREATE TABLE `vault_items` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`kind` text NOT NULL,
	`connection_id` text,
	`external_ref` text,
	`owner_user_id` text,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`website` text,
	`match` text DEFAULT 'exact' NOT NULL,
	`username` text,
	`key_name` text,
	`key_hint` text,
	`secret_ciphertext` text,
	`wrapped_data_key` text,
	`kek_id` text,
	`secret_version` integer DEFAULT 0 NOT NULL,
	`previous_secrets` text DEFAULT '[]' NOT NULL,
	`access_from_connection` integer DEFAULT false NOT NULL,
	`audience_everyone` integer DEFAULT false NOT NULL,
	`audience_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`audience_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`all_agents` integer DEFAULT false NOT NULL,
	`agent_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`missing` integer DEFAULT false NOT NULL,
	`created_by_user_id` text,
	`created_by_agent_id` text,
	`last_used_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`connection_id`) REFERENCES `vault_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `vault_items_org_id_kind_idx` ON `vault_items` (`org_id`,`kind`);--> statement-breakpoint
CREATE UNIQUE INDEX `vault_items_connection_id_external_ref_idx` ON `vault_items` (`connection_id`,`external_ref`);--> statement-breakpoint
CREATE TABLE `vault_uses` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`item_id` text NOT NULL,
	`action` text NOT NULL,
	`agent_id` text,
	`user_id` text,
	`on_behalf_of_user_id` text,
	`run_id` text,
	`routine_id` text,
	`origin` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `vault_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`on_behalf_of_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`run_id`) REFERENCES `agent_runs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`routine_id`) REFERENCES `routines`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `vault_uses_item_id_created_at_idx` ON `vault_uses` (`item_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `vault_uses_org_id_created_at_idx` ON `vault_uses` (`org_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `portal_client_settings` (
	`org_id` text NOT NULL,
	`client` text NOT NULL,
	`after_approve` text DEFAULT 'portal' NOT NULL,
	`display_name` text,
	`hidden_at` integer,
	`board_mode` text,
	`made_as` text,
	`updated_by` text,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `client`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `review_whatsapp` (
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`account_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`updated_by` text,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `user_id`),
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `video_review_notes` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`review_id` text NOT NULL,
	`version` integer NOT NULL,
	`at_ms` integer,
	`page` integer,
	`end_ms` integer,
	`x` real,
	`y` real,
	`kind` text,
	`body` text NOT NULL,
	`attachments` text DEFAULT '[]' NOT NULL,
	`voice` integer DEFAULT false NOT NULL,
	`author_user_id` text,
	`author_name` text,
	`external_id` text,
	`from_client` integer DEFAULT false NOT NULL,
	`sent_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`review_id`) REFERENCES `video_reviews`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `video_review_notes_review_id_version_idx` ON `video_review_notes` (`review_id`,`version`);--> statement-breakpoint
CREATE UNIQUE INDEX `video_review_notes_review_id_external_id_unique` ON `video_review_notes` (`review_id`,`external_id`);--> statement-breakpoint
CREATE TABLE `video_review_rounds` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`review_id` text NOT NULL,
	`version` integer NOT NULL,
	`for_user_id` text,
	`asked_by_user_id` text,
	`asked_by_name` text DEFAULT '' NOT NULL,
	`from_client` integer DEFAULT false NOT NULL,
	`notes` integer DEFAULT 0 NOT NULL,
	`asked_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`notified` text,
	`seen_at` integer,
	`answered_at` integer,
	`answered_version` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`review_id`) REFERENCES `video_reviews`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `video_review_rounds_review_id_asked_at_idx` ON `video_review_rounds` (`review_id`,`asked_at`);--> statement-breakpoint
CREATE INDEX `video_review_rounds_org_id_for_user_id_idx` ON `video_review_rounds` (`org_id`,`for_user_id`);--> statement-breakpoint
CREATE TABLE `video_review_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`review_id` text NOT NULL,
	`version` integer NOT NULL,
	`artifact_id` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`light_state` text DEFAULT '' NOT NULL,
	`pages` text DEFAULT '[]' NOT NULL,
	`source_artifact_id` text,
	`edited_by` text,
	`post_state` text DEFAULT '' NOT NULL,
	`timeline` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`review_id`) REFERENCES `video_reviews`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `video_review_versions_review_id_version_idx` ON `video_review_versions` (`review_id`,`version`);--> statement-breakpoint
CREATE TABLE `video_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`title` text NOT NULL,
	`medium` text DEFAULT 'video' NOT NULL,
	`client` text DEFAULT '' NOT NULL,
	`brief` text DEFAULT '' NOT NULL,
	`links` text DEFAULT '[]' NOT NULL,
	`status` text DEFAULT 'in_review' NOT NULL,
	`archived_reason` text,
	`portal_client` text,
	`portal_card` text,
	`delivery` text,
	`sender_user_id` text,
	`task_id` text,
	`task_part` integer,
	`post` text DEFAULT '{}' NOT NULL,
	`final` text,
	`portal_versions` text DEFAULT '{}' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`decided_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `video_reviews_org_id_status_updated_at_idx` ON `video_reviews` (`org_id`,`status`,`updated_at`);--> statement-breakpoint
CREATE TABLE `voice_clips` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`thread_id` text,
	`user_id` text,
	`client_id` text NOT NULL,
	`reply_to` text,
	`storage_config_id` text,
	`blob_key` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`duration_ms` integer NOT NULL,
	`peaks` text NOT NULL,
	`language` text,
	`text` text,
	`attachments` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`message_id` text,
	`engine` text,
	`cost_nano_usd` integer DEFAULT 0 NOT NULL,
	`audio_deleted_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `voice_clips_org_id_user_id_client_id_idx` ON `voice_clips` (`org_id`,`user_id`,`client_id`);--> statement-breakpoint
CREATE INDEX `voice_clips_org_id_created_at_idx` ON `voice_clips` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `voice_clips_user_id_created_at_idx` ON `voice_clips` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `voice_clips_created_at_idx` ON `voice_clips` (`created_at`);--> statement-breakpoint
CREATE TABLE `partner_waitlist_entries` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`whatsapp` text NOT NULL,
	`locale` text DEFAULT 'en' NOT NULL,
	`source` text DEFAULT 'partners' NOT NULL,
	`answers` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `partner_waitlist_entries_email` ON `partner_waitlist_entries` (`email`);--> statement-breakpoint
CREATE TABLE `waitlist_entries` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`email` text NOT NULL,
	`locale` text DEFAULT 'en' NOT NULL,
	`source` text DEFAULT 'landing' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`invited_at` integer,
	`confirmed_at` integer,
	`confirm_token_hash` text,
	`confirm_sent_at` integer,
	`confirm_sends` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `waitlist_entries_email` ON `waitlist_entries` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `waitlist_entries_confirm_token` ON `waitlist_entries` (`confirm_token_hash`);--> statement-breakpoint
CREATE TABLE `instance_wallet_relay` (
	`id` integer PRIMARY KEY DEFAULT 1 NOT NULL,
	`relay_url` text NOT NULL,
	`instance_id` text NOT NULL,
	`secret` text NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	CONSTRAINT "instance_wallet_relay_one_row" CHECK("instance_wallet_relay"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `wallet_charges` (
	`id` text PRIMARY KEY NOT NULL,
	`wallet` text NOT NULL,
	`service` text NOT NULL,
	`cost_nano_usd` integer NOT NULL,
	`calls` integer DEFAULT 1 NOT NULL,
	`key` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`batch_id` text,
	`sent_at` integer,
	`credits` integer,
	`failed_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wallet_charges_key_unique` ON `wallet_charges` (`key`);--> statement-breakpoint
CREATE INDEX `wallet_charges_unsent_index` ON `wallet_charges` (`wallet`,`service`) WHERE "wallet_charges"."sent_at" IS NULL;--> statement-breakpoint
CREATE INDEX `wallet_charges_sent_index` ON `wallet_charges` (`wallet`,`sent_at`);--> statement-breakpoint
CREATE TABLE `wallet_relay_holds` (
	`id` text PRIMARY KEY NOT NULL,
	`wallet` text NOT NULL,
	`credits` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`expires_at` integer NOT NULL,
	`taken_at` integer
);
--> statement-breakpoint
CREATE INDEX `wallet_relay_holds_wallet_index` ON `wallet_relay_holds` (`wallet`);--> statement-breakpoint
CREATE TABLE `wallet_relay_installations` (
	`id` text PRIMARY KEY NOT NULL,
	`secret_hash` text NOT NULL,
	`public_url` text,
	`version` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`last_seen_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`blocked_at` integer,
	`used_at` integer,
	`craft_unlocks` integer DEFAULT 0 NOT NULL,
	`craft_unlocked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wallet_relay_installations_secret_hash_unique` ON `wallet_relay_installations` (`secret_hash`);--> statement-breakpoint
CREATE TABLE `wallet_relay_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`installation_id` text NOT NULL,
	`wallet` text NOT NULL,
	`key` text NOT NULL,
	`service` text NOT NULL,
	`provider_session_id` text,
	`max_seconds` integer NOT NULL,
	`started_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`ended_at` integer,
	`seconds` integer DEFAULT 0 NOT NULL,
	`cost_nano_usd` integer DEFAULT 0 NOT NULL,
	`credits` integer,
	`unpaid` integer DEFAULT 0 NOT NULL,
	`charged_at` integer,
	`held_credits` integer DEFAULT 0 NOT NULL,
	`watched_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)),
	`failed_at` integer
);
--> statement-breakpoint
CREATE INDEX `wallet_relay_sessions_open_index` ON `wallet_relay_sessions` (`started_at`) WHERE "wallet_relay_sessions"."charged_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `wallet_relay_sessions_installation_key` ON `wallet_relay_sessions` (`installation_id`,`key`);--> statement-breakpoint
CREATE TABLE `wallet_alerts` (
	`org_id` text PRIMARY KEY NOT NULL,
	`low_at` integer,
	`empty_at` integer,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `whatsapp_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`label` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`jid` text,
	`phone` text,
	`lid` text,
	`push_name` text DEFAULT '' NOT NULL,
	`instance_id` text NOT NULL,
	`token_ciphertext` text NOT NULL,
	`wrapped_data_key` text NOT NULL,
	`kek_id` text NOT NULL,
	`hook_hash` text NOT NULL,
	`qr_image` text,
	`qr_at` integer,
	`people` text DEFAULT '{}'::text[] NOT NULL,
	`agent_id` text,
	`instructions` text DEFAULT '' NOT NULL,
	`agent_on` integer DEFAULT false NOT NULL,
	`agent_mode` text DEFAULT 'auto' NOT NULL,
	`agent_wait_seconds` integer DEFAULT 8 NOT NULL,
	`agent_pace` text DEFAULT 'natural' NOT NULL,
	`agent_messages` integer DEFAULT 3 NOT NULL,
	`agent_quiet_minutes` integer DEFAULT 60 NOT NULL,
	`agent_voice_notes` integer DEFAULT true NOT NULL,
	`agent_voice` text,
	`brain` text,
	`team_doug` integer DEFAULT false NOT NULL,
	`provider` text DEFAULT 'evolution' NOT NULL,
	`auto_reply` text,
	`pix_config` text,
	`kanban_board_id` text,
	`last_error` text,
	`created_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `whatsapp_accounts_hook` ON `whatsapp_accounts` (`hook_hash`);--> statement-breakpoint
CREATE INDEX `whatsapp_accounts_org` ON `whatsapp_accounts` (`org_id`);--> statement-breakpoint
CREATE TABLE `whatsapp_chats` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`account_id` text NOT NULL,
	`jid` text NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`lid` text,
	`group` integer DEFAULT false NOT NULL,
	`last_at` integer,
	`last_text` text DEFAULT '' NOT NULL,
	`last_kind` text DEFAULT 'text' NOT NULL,
	`last_from_me` integer DEFAULT false NOT NULL,
	`unread` integer DEFAULT 0 NOT NULL,
	`agent_off` integer DEFAULT false NOT NULL,
	`person_at` integer,
	`needs_person` integer DEFAULT false NOT NULL,
	`agent_note` text DEFAULT '' NOT NULL,
	`member_user_id` text,
	`portal_client` text,
	`agent_session_until` integer,
	`photo_url` text,
	`photo_at` integer,
	`crm_contact_id` text,
	`tags` text DEFAULT '{}'::text[] NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`checklist` text DEFAULT '[]' NOT NULL,
	`dossier` text,
	`kanban_card_id` text,
	`paused_until` integer,
	`suggestion` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `whatsapp_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`crm_contact_id`) REFERENCES `crm_contacts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `whatsapp_chats_jid` ON `whatsapp_chats` (`account_id`,`jid`);--> statement-breakpoint
CREATE INDEX `whatsapp_chats_recent` ON `whatsapp_chats` (`account_id`,`last_at`);--> statement-breakpoint
CREATE INDEX `whatsapp_chats_crm_contact` ON `whatsapp_chats` (`org_id`,`crm_contact_id`);--> statement-breakpoint
CREATE TABLE `whatsapp_group_configs` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`account_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`autopilot_mode` text DEFAULT 'off' NOT NULL,
	`trigger_mode` text DEFAULT 'mention' NOT NULL,
	`sender_policy` text DEFAULT 'team_only' NOT NULL,
	`allowed_sender_jids` text DEFAULT '[]' NOT NULL,
	`agent_id` text,
	`linked_channel_id` text,
	`instructions` text,
	`quiet_minutes` integer,
	`relayed_until` integer,
	`updated_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `whatsapp_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chat_id`) REFERENCES `whatsapp_chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`updated_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `whatsapp_group_configs_chat` ON `whatsapp_group_configs` (`chat_id`);--> statement-breakpoint
CREATE INDEX `whatsapp_group_configs_org` ON `whatsapp_group_configs` (`org_id`);--> statement-breakpoint
CREATE INDEX `whatsapp_group_configs_channel` ON `whatsapp_group_configs` (`linked_channel_id`);--> statement-breakpoint
CREATE TABLE `whatsapp_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`account_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`wa_id` text NOT NULL,
	`from_me` integer NOT NULL,
	`sender_jid` text NOT NULL,
	`sender_name` text DEFAULT '' NOT NULL,
	`kind` text DEFAULT 'text' NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`reply_to_wa_id` text,
	`media` text,
	`raw` text,
	`status` text NOT NULL,
	`error_text` text,
	`sent_by_user_id` text,
	`sent_by_agent_id` text,
	`seen` text,
	`artifact_id` text,
	`reactions` text,
	`at` integer NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `whatsapp_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chat_id`) REFERENCES `whatsapp_chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sent_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`sent_by_agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `whatsapp_messages_wa` ON `whatsapp_messages` (`account_id`,`wa_id`);--> statement-breakpoint
CREATE INDEX `whatsapp_messages_chat` ON `whatsapp_messages` (`chat_id`,`at`);--> statement-breakpoint
CREATE TABLE `whatsapp_quick_replies` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`account_id` text,
	`shortcut` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`body` text NOT NULL,
	`created_by` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `whatsapp_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `whatsapp_quick_replies_org_account` ON `whatsapp_quick_replies` (`org_id`,`account_id`);--> statement-breakpoint
CREATE TABLE `wiki_folder_audiences` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`folder` text NOT NULL,
	`restricted` integer DEFAULT false NOT NULL,
	`audience_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`audience_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`agents_limited` integer DEFAULT false NOT NULL,
	`audience_agent_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`editors_limited` integer DEFAULT false NOT NULL,
	`editor_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`editor_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`agent_editors_limited` integer DEFAULT false NOT NULL,
	`agent_editor_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`updated_by_id` text NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wiki_folder_audiences_org_id_folder_idx` ON `wiki_folder_audiences` (`org_id`,`folder`);--> statement-breakpoint
CREATE TABLE `wiki_links` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`from_type` text NOT NULL,
	`from_id` text NOT NULL,
	`from_page_id` text,
	`channel_id` text,
	`to_slug` text NOT NULL,
	`to_page_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`from_page_id`) REFERENCES `wiki_pages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_page_id`) REFERENCES `wiki_pages`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wiki_links_from_type_from_id_to_slug_idx` ON `wiki_links` (`from_type`,`from_id`,`to_slug`);--> statement-breakpoint
CREATE INDEX `wiki_links_org_id_to_slug_idx` ON `wiki_links` (`org_id`,`to_slug`);--> statement-breakpoint
CREATE INDEX `wiki_links_to_page_id_idx` ON `wiki_links` (`to_page_id`);--> statement-breakpoint
CREATE INDEX `wiki_links_from_page_id_idx` ON `wiki_links` (`from_page_id`);--> statement-breakpoint
CREATE TABLE `wiki_page_reads` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`page_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`run_id` text,
	`kind` text DEFAULT 'context' NOT NULL,
	`channel_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`page_id`) REFERENCES `wiki_pages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_id`) REFERENCES `agents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `wiki_page_reads_org_id_created_at_idx` ON `wiki_page_reads` (`org_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `wiki_page_reads_page_id_created_at_idx` ON `wiki_page_reads` (`page_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `wiki_page_versions` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`page_id` text NOT NULL,
	`version` integer NOT NULL,
	`title` text NOT NULL,
	`body` text NOT NULL,
	`folder` text DEFAULT '' NOT NULL,
	`tags` text DEFAULT '{}'::text[] NOT NULL,
	`author_type` text NOT NULL,
	`author_id` text NOT NULL,
	`requested_by_user_id` text,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`page_id`) REFERENCES `wiki_pages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requested_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wiki_page_versions_page_id_version_idx` ON `wiki_page_versions` (`page_id`,`version`);--> statement-breakpoint
CREATE INDEX `wiki_page_versions_org_id_idx` ON `wiki_page_versions` (`org_id`);--> statement-breakpoint
CREATE TABLE `wiki_pages` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`slug` text NOT NULL,
	`aliases` text DEFAULT '{}'::text[] NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`folder` text DEFAULT '' NOT NULL,
	`tags` text DEFAULT '{}'::text[] NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`locked` integer DEFAULT false NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`agent_context` integer DEFAULT false NOT NULL,
	`restricted` integer DEFAULT false NOT NULL,
	`audience_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`audience_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`agents_limited` integer DEFAULT false NOT NULL,
	`audience_agent_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`editors_limited` integer DEFAULT false NOT NULL,
	`editor_role_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`editor_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`agent_editors_limited` integer DEFAULT false NOT NULL,
	`agent_editor_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`audience_folder` text,
	`source` text,
	`created_by_type` text NOT NULL,
	`created_by_id` text NOT NULL,
	`updated_by_type` text NOT NULL,
	`updated_by_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `wiki_pages_org_slug` ON `wiki_pages` (`org_id`,`slug`) WHERE "wiki_pages"."deleted_at" is null;--> statement-breakpoint
CREATE INDEX `wiki_pages_org_id_updated_at_idx` ON `wiki_pages` (`org_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `calendar_attendees` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`event_id` text NOT NULL,
	`attendee_type` text NOT NULL,
	`attendee_id` text NOT NULL,
	`status` text DEFAULT 'needs_action' NOT NULL,
	`responded_at` integer,
	FOREIGN KEY (`event_id`) REFERENCES `calendar_events`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `calendar_attendees_org_id_attendee_id_idx` ON `calendar_attendees` (`org_id`,`attendee_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `calendar_attendees_event_id_attendee_type_attendee_id_unique` ON `calendar_attendees` (`event_id`,`attendee_type`,`attendee_id`);--> statement-breakpoint
CREATE TABLE `calendar_events` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`start_at` integer NOT NULL,
	`end_at` integer NOT NULL,
	`all_day` integer DEFAULT false NOT NULL,
	`location` text,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`recurrence` text DEFAULT 'none' NOT NULL,
	`rrule` text,
	`rule` text,
	`exdates` text DEFAULT '[]' NOT NULL,
	`override_of` text,
	`original_start` integer,
	`channel_id` text,
	`issue_id` text,
	`created_by_type` text NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `calendar_events_org_id_start_at_idx` ON `calendar_events` (`org_id`,`start_at`);--> statement-breakpoint
CREATE TABLE `calendar_proposals` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`run_id` text,
	`requester_user_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`message_id` text,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`start_at` integer NOT NULL,
	`end_at` integer NOT NULL,
	`participants` text DEFAULT '[]' NOT NULL,
	`rule` text,
	`note` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`event_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `calendar_proposals_org_id_requester_user_id_status_idx` ON `calendar_proposals` (`org_id`,`requester_user_id`,`status`);--> statement-breakpoint
CREATE TABLE `issue_activity` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`issue_id` text NOT NULL,
	`kind` text NOT NULL,
	`author_type` text NOT NULL,
	`author_id` text NOT NULL,
	`text` text NOT NULL,
	`event` text,
	`data` text DEFAULT '{}' NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `issue_activity_issue_id_created_at_idx` ON `issue_activity` (`issue_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `issue_assignees` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`issue_id` text NOT NULL,
	`assignee_type` text NOT NULL,
	`assignee_id` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`queue_position` real,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`issue_id`) REFERENCES `issues`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `issue_assignees_org_id_assignee_type_assignee_id_idx` ON `issue_assignees` (`org_id`,`assignee_type`,`assignee_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `issue_assignees_issue_id_assignee_type_assignee_id_unique` ON `issue_assignees` (`issue_id`,`assignee_type`,`assignee_id`);--> statement-breakpoint
CREATE TABLE `issue_columns` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`stage` text NOT NULL,
	`name` text,
	`position` real NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `issue_columns_org_id_stage_position_idx` ON `issue_columns` (`org_id`,`stage`,`position`);--> statement-breakpoint
CREATE TABLE `issue_counters` (
	`org_id` text PRIMARY KEY NOT NULL,
	`last` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `issue_projects` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`name` text NOT NULL,
	`color` text DEFAULT 'graphite' NOT NULL,
	`archived_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `issue_projects_org_name` ON `issue_projects` (`org_id`,lower("name"));--> statement-breakpoint
CREATE TABLE `issues` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`number` integer NOT NULL,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'todo' NOT NULL,
	`column_id` text,
	`board_rank` real DEFAULT 0 NOT NULL,
	`priority` text DEFAULT 'normal' NOT NULL,
	`project_id` text,
	`assignee_type` text,
	`assignee_id` text,
	`labels` text DEFAULT '{}'::text[] NOT NULL,
	`due_date` text,
	`criteria` text DEFAULT '[]' NOT NULL,
	`source` text DEFAULT '{"type":"manual"}' NOT NULL,
	`channel_id` text,
	`restricted` integer DEFAULT false NOT NULL,
	`audience_user_ids` text DEFAULT '{}'::text[] NOT NULL,
	`parent_issue_id` text,
	`pull_requests` text DEFAULT '[]' NOT NULL,
	`github_url` text,
	`artifact_ids` text DEFAULT '{}'::uuid[] NOT NULL,
	`blocked` text,
	`conversation_channel_id` text,
	`conversation_root_id` text,
	`thread_channel_id` text,
	`thread_root_id` text,
	`queue_position` real,
	`created_by_type` text NOT NULL,
	`created_by_id` text NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`column_id`) REFERENCES `issue_columns`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`project_id`) REFERENCES `issue_projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`parent_issue_id`) REFERENCES `issues`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`conversation_channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`thread_channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `issues_org_id_status_idx` ON `issues` (`org_id`,`status`);--> statement-breakpoint
CREATE INDEX `issues_org_id_due_date_idx` ON `issues` (`org_id`,`due_date`);--> statement-breakpoint
CREATE INDEX `issues_org_id_project_id_idx` ON `issues` (`org_id`,`project_id`);--> statement-breakpoint
CREATE INDEX `issues_parent_issue_id_idx` ON `issues` (`parent_issue_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `issues_conversation_channel_id_idx` ON `issues` (`conversation_channel_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `issues_thread_root_id_idx` ON `issues` (`thread_root_id`);--> statement-breakpoint
CREATE INDEX `issues_org_id_assignee_type_assignee_id_updated_at_idx` ON `issues` (`org_id`,`assignee_type`,`assignee_id`,`updated_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `issues_org_id_number_unique` ON `issues` (`org_id`,`number`);--> statement-breakpoint
CREATE TABLE `routine_hook_calls` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`routine_id` text NOT NULL,
	`outcome` text NOT NULL,
	`status` integer NOT NULL,
	`bytes` integer DEFAULT 0 NOT NULL,
	`routine_run_id` text,
	`idempotency_key` text,
	`test` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`routine_id`) REFERENCES `routines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `routine_hook_calls_routine_id_created_at_idx` ON `routine_hook_calls` (`routine_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `routine_hook_calls_routine_id_idempotency_key_idx` ON `routine_hook_calls` (`routine_id`,`idempotency_key`);--> statement-breakpoint
CREATE TABLE `routine_hooks` (
	`routine_id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`key_id` text NOT NULL,
	`token_hash` text NOT NULL,
	`secret_ciphertext` text,
	`secret_wrapped_key` text,
	`secret_kek_id` text,
	`source` text,
	`methods` text DEFAULT '{POST}'::text[] NOT NULL,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`routine_id`) REFERENCES `routines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `routine_hooks_token_hash_unique` ON `routine_hooks` (`token_hash`);--> statement-breakpoint
CREATE TABLE `routine_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`routine_id` text NOT NULL,
	`at` integer NOT NULL,
	`trigger` text NOT NULL,
	`agent_run_id` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`code` text,
	`brain` text,
	`event` text,
	`dedupe_key` text,
	`message_id` text,
	`finished_at` integer,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	FOREIGN KEY (`routine_id`) REFERENCES `routines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `routine_runs_routine_id_created_at_idx` ON `routine_runs` (`routine_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `routine_runs_status_org_id_idx` ON `routine_runs` (`status`,`org_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `routine_runs_routine_id_at_unique` ON `routine_runs` (`routine_id`,`at`);--> statement-breakpoint
CREATE UNIQUE INDEX `routine_runs_routine_id_dedupe_key_unique` ON `routine_runs` (`routine_id`,`dedupe_key`);--> statement-breakpoint
CREATE TABLE `routines` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`agent_id` text NOT NULL,
	`name` text NOT NULL,
	`prompt` text NOT NULL,
	`target` text NOT NULL,
	`brain` text,
	`trigger_type` text NOT NULL,
	`phrase` text,
	`cron` text,
	`timezone` text,
	`description` text,
	`event` text,
	`rule` text,
	`active` integer DEFAULT true NOT NULL,
	`access` text DEFAULT 'read' NOT NULL,
	`own_actions` text DEFAULT '[]' NOT NULL,
	`report` text DEFAULT 'when_new' NOT NULL,
	`proactivity` text,
	`paused_reason` text,
	`failures_in_row` integer DEFAULT 0 NOT NULL,
	`cooldown_minutes` integer,
	`once_at` integer,
	`next_run_at` integer,
	`last_run_at` integer,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`deleted_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `routines_org_id_idx` ON `routines` (`org_id`);--> statement-breakpoint
CREATE INDEX `routines_active_next_run_at_idx` ON `routines` (`active`,`next_run_at`);--> statement-breakpoint
CREATE TABLE `webhook_endpoints` (
	`id` text PRIMARY KEY DEFAULT (gen_random_uuid()) NOT NULL,
	`org_id` text NOT NULL,
	`provider` text NOT NULL,
	`secret_ciphertext` text NOT NULL,
	`wrapped_data_key` text NOT NULL,
	`kek_id` text NOT NULL,
	`created_by_user_id` text,
	`created_at` integer DEFAULT (cast((julianday('now') - 2440587.5)*86400000 as integer)) NOT NULL,
	`revoked_at` integer,
	`last_delivery_at` integer,
	`last_refused_at` integer,
	`secret_set_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organizations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `webhook_endpoints_org_id_idx` ON `webhook_endpoints` (`org_id`);