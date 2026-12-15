ALTER TABLE `machines` ADD `dedicated_agent_id` text;--> statement-breakpoint
DROP INDEX `machines_managed_org`;--> statement-breakpoint
CREATE UNIQUE INDEX `machines_managed_org` ON `machines` (`org_id`) WHERE "machines"."kind" = 'managed' and "machines"."dedicated_agent_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX `machines_dedicated_agent` ON `machines` (`org_id`,`dedicated_agent_id`) WHERE "machines"."dedicated_agent_id" is not null;
