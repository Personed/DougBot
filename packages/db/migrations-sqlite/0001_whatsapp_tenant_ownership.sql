-- Tenant-ownership guards for WhatsApp relationships whose older foreign keys name only the row id.
-- These triggers keep the existing cascade shape while making cross-tenant references impossible.

CREATE TRIGGER `whatsapp_accounts_agent_same_org_insert` BEFORE INSERT ON `whatsapp_accounts`
WHEN NEW.`agent_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `agents` WHERE `agents`.`id` = NEW.`agent_id` AND `agents`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp account agent must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_accounts_agent_same_org_update` BEFORE UPDATE ON `whatsapp_accounts`
WHEN NEW.`agent_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `agents` WHERE `agents`.`id` = NEW.`agent_id` AND `agents`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp account agent must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_chats_account_same_org_insert` BEFORE INSERT ON `whatsapp_chats`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts` WHERE `whatsapp_accounts`.`id` = NEW.`account_id` AND `whatsapp_accounts`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp chat account must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_chats_account_same_org_update` BEFORE UPDATE ON `whatsapp_chats`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts` WHERE `whatsapp_accounts`.`id` = NEW.`account_id` AND `whatsapp_accounts`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp chat account must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_chats_contact_same_org_insert` BEFORE INSERT ON `whatsapp_chats`
WHEN NEW.`crm_contact_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `crm_contacts` WHERE `crm_contacts`.`id` = NEW.`crm_contact_id` AND `crm_contacts`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp chat contact must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_chats_contact_same_org_update` BEFORE UPDATE ON `whatsapp_chats`
WHEN NEW.`crm_contact_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `crm_contacts` WHERE `crm_contacts`.`id` = NEW.`crm_contact_id` AND `crm_contacts`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp chat contact must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_messages_account_same_org_insert` BEFORE INSERT ON `whatsapp_messages`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts` WHERE `whatsapp_accounts`.`id` = NEW.`account_id` AND `whatsapp_accounts`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message account must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_messages_account_same_org_update` BEFORE UPDATE ON `whatsapp_messages`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts` WHERE `whatsapp_accounts`.`id` = NEW.`account_id` AND `whatsapp_accounts`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message account must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_messages_chat_same_account_insert` BEFORE INSERT ON `whatsapp_messages`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_chats`
  WHERE `whatsapp_chats`.`id` = NEW.`chat_id`
    AND `whatsapp_chats`.`org_id` = NEW.`org_id`
    AND `whatsapp_chats`.`account_id` = NEW.`account_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message chat must belong to the same account and organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_messages_chat_same_account_update` BEFORE UPDATE ON `whatsapp_messages`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_chats`
  WHERE `whatsapp_chats`.`id` = NEW.`chat_id`
    AND `whatsapp_chats`.`org_id` = NEW.`org_id`
    AND `whatsapp_chats`.`account_id` = NEW.`account_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message chat must belong to the same account and organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_messages_agent_same_org_insert` BEFORE INSERT ON `whatsapp_messages`
WHEN NEW.`sent_by_agent_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `agents` WHERE `agents`.`id` = NEW.`sent_by_agent_id` AND `agents`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message agent must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_messages_agent_same_org_update` BEFORE UPDATE ON `whatsapp_messages`
WHEN NEW.`sent_by_agent_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `agents` WHERE `agents`.`id` = NEW.`sent_by_agent_id` AND `agents`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message agent must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_quick_replies_account_same_org_insert` BEFORE INSERT ON `whatsapp_quick_replies`
WHEN NEW.`account_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts` WHERE `whatsapp_accounts`.`id` = NEW.`account_id` AND `whatsapp_accounts`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp quick reply account must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_quick_replies_account_same_org_update` BEFORE UPDATE ON `whatsapp_quick_replies`
WHEN NEW.`account_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts` WHERE `whatsapp_accounts`.`id` = NEW.`account_id` AND `whatsapp_accounts`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp quick reply account must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_group_configs_account_same_org_insert` BEFORE INSERT ON `whatsapp_group_configs`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts` WHERE `whatsapp_accounts`.`id` = NEW.`account_id` AND `whatsapp_accounts`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group account must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_group_configs_account_same_org_update` BEFORE UPDATE ON `whatsapp_group_configs`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts` WHERE `whatsapp_accounts`.`id` = NEW.`account_id` AND `whatsapp_accounts`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group account must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_group_configs_chat_same_account_insert` BEFORE INSERT ON `whatsapp_group_configs`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_chats`
  WHERE `whatsapp_chats`.`id` = NEW.`chat_id`
    AND `whatsapp_chats`.`org_id` = NEW.`org_id`
    AND `whatsapp_chats`.`account_id` = NEW.`account_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group chat must belong to the same account and organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_group_configs_chat_same_account_update` BEFORE UPDATE ON `whatsapp_group_configs`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_chats`
  WHERE `whatsapp_chats`.`id` = NEW.`chat_id`
    AND `whatsapp_chats`.`org_id` = NEW.`org_id`
    AND `whatsapp_chats`.`account_id` = NEW.`account_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group chat must belong to the same account and organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_group_configs_agent_same_org_insert` BEFORE INSERT ON `whatsapp_group_configs`
WHEN NEW.`agent_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `agents` WHERE `agents`.`id` = NEW.`agent_id` AND `agents`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group agent must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_group_configs_agent_same_org_update` BEFORE UPDATE ON `whatsapp_group_configs`
WHEN NEW.`agent_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `agents` WHERE `agents`.`id` = NEW.`agent_id` AND `agents`.`org_id` = NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group agent must belong to the same organization');
END;
--> statement-breakpoint

CREATE TRIGGER `whatsapp_accounts_kanban_board_same_org_insert` BEFORE INSERT ON `whatsapp_accounts`
WHEN NEW.`kanban_board_id` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `kanban_boards` WHERE `kanban_boards`.`id` = NEW.`kanban_board_id` AND `kanban_boards`.`org_id` <> NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp account board must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_accounts_kanban_board_same_org_update` BEFORE UPDATE ON `whatsapp_accounts`
WHEN NEW.`kanban_board_id` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `kanban_boards` WHERE `kanban_boards`.`id` = NEW.`kanban_board_id` AND `kanban_boards`.`org_id` <> NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp account board must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_chats_kanban_card_same_org_insert` BEFORE INSERT ON `whatsapp_chats`
WHEN NEW.`kanban_card_id` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `kanban_cards` WHERE `kanban_cards`.`id` = NEW.`kanban_card_id` AND `kanban_cards`.`org_id` <> NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp chat card must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_chats_kanban_card_same_org_update` BEFORE UPDATE ON `whatsapp_chats`
WHEN NEW.`kanban_card_id` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `kanban_cards` WHERE `kanban_cards`.`id` = NEW.`kanban_card_id` AND `kanban_cards`.`org_id` <> NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp chat card must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_messages_artifact_same_org_insert` BEFORE INSERT ON `whatsapp_messages`
WHEN NEW.`artifact_id` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `artifacts` WHERE `artifacts`.`id` = NEW.`artifact_id` AND `artifacts`.`org_id` <> NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message artifact must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_messages_artifact_same_org_update` BEFORE UPDATE ON `whatsapp_messages`
WHEN NEW.`artifact_id` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `artifacts` WHERE `artifacts`.`id` = NEW.`artifact_id` AND `artifacts`.`org_id` <> NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message artifact must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_group_configs_channel_same_org_insert` BEFORE INSERT ON `whatsapp_group_configs`
WHEN NEW.`linked_channel_id` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `channels` WHERE `channels`.`id` = NEW.`linked_channel_id` AND `channels`.`org_id` <> NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group channel must belong to the same organization');
END;--> statement-breakpoint

CREATE TRIGGER `whatsapp_group_configs_channel_same_org_update` BEFORE UPDATE ON `whatsapp_group_configs`
WHEN NEW.`linked_channel_id` IS NOT NULL AND EXISTS (
  SELECT 1 FROM `channels` WHERE `channels`.`id` = NEW.`linked_channel_id` AND `channels`.`org_id` <> NEW.`org_id`
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group channel must belong to the same organization');
END;
