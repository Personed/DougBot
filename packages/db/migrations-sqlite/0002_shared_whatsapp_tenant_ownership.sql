-- Shared WhatsApp numbers (docs/adr/doug-0172-shared-doug-whatsapp.md) deliberately let another workspace
-- use one account. These replacements keep the tenant guards, with the account's explicit share as the one exception.

-- deploy-safe: the replacement trigger only loosens tenant checks for an explicit WhatsApp account share
DROP TRIGGER IF EXISTS `whatsapp_messages_account_same_org_insert`;--> statement-breakpoint
CREATE TRIGGER `whatsapp_messages_account_same_org_insert` BEFORE INSERT ON `whatsapp_messages`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts`
  WHERE `whatsapp_accounts`.`id` = NEW.`account_id`
    AND (
      `whatsapp_accounts`.`org_id` = NEW.`org_id`
      OR EXISTS (
        SELECT 1 FROM `whatsapp_account_shares`
        WHERE `whatsapp_account_shares`.`account_id` = NEW.`account_id`
          AND `whatsapp_account_shares`.`org_id` = NEW.`org_id`
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message account must belong to the same organization');
END;--> statement-breakpoint

-- deploy-safe: the replacement trigger only loosens tenant checks for an explicit WhatsApp account share
DROP TRIGGER IF EXISTS `whatsapp_messages_account_same_org_update`;--> statement-breakpoint
CREATE TRIGGER `whatsapp_messages_account_same_org_update` BEFORE UPDATE ON `whatsapp_messages`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts`
  WHERE `whatsapp_accounts`.`id` = NEW.`account_id`
    AND (
      `whatsapp_accounts`.`org_id` = NEW.`org_id`
      OR EXISTS (
        SELECT 1 FROM `whatsapp_account_shares`
        WHERE `whatsapp_account_shares`.`account_id` = NEW.`account_id`
          AND `whatsapp_account_shares`.`org_id` = NEW.`org_id`
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message account must belong to the same organization');
END;--> statement-breakpoint

-- deploy-safe: the replacement trigger only loosens tenant checks for an explicit WhatsApp account share
DROP TRIGGER IF EXISTS `whatsapp_messages_agent_same_org_insert`;--> statement-breakpoint
CREATE TRIGGER `whatsapp_messages_agent_same_org_insert` BEFORE INSERT ON `whatsapp_messages`
WHEN NEW.`sent_by_agent_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `agents`
  WHERE `agents`.`id` = NEW.`sent_by_agent_id`
    AND (
      `agents`.`org_id` = NEW.`org_id`
      OR EXISTS (
        SELECT 1 FROM `whatsapp_account_shares`
        WHERE `whatsapp_account_shares`.`account_id` = NEW.`account_id`
          AND `whatsapp_account_shares`.`org_id` = `agents`.`org_id`
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message agent must belong to the same organization');
END;--> statement-breakpoint

-- deploy-safe: the replacement trigger only loosens tenant checks for an explicit WhatsApp account share
DROP TRIGGER IF EXISTS `whatsapp_messages_agent_same_org_update`;--> statement-breakpoint
CREATE TRIGGER `whatsapp_messages_agent_same_org_update` BEFORE UPDATE ON `whatsapp_messages`
WHEN NEW.`sent_by_agent_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `agents`
  WHERE `agents`.`id` = NEW.`sent_by_agent_id`
    AND (
      `agents`.`org_id` = NEW.`org_id`
      OR EXISTS (
        SELECT 1 FROM `whatsapp_account_shares`
        WHERE `whatsapp_account_shares`.`account_id` = NEW.`account_id`
          AND `whatsapp_account_shares`.`org_id` = `agents`.`org_id`
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp message agent must belong to the same organization');
END;--> statement-breakpoint

-- deploy-safe: the replacement trigger only loosens tenant checks for an explicit WhatsApp account share
DROP TRIGGER IF EXISTS `whatsapp_quick_replies_account_same_org_insert`;--> statement-breakpoint
CREATE TRIGGER `whatsapp_quick_replies_account_same_org_insert` BEFORE INSERT ON `whatsapp_quick_replies`
WHEN NEW.`account_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts`
  WHERE `whatsapp_accounts`.`id` = NEW.`account_id`
    AND (
      `whatsapp_accounts`.`org_id` = NEW.`org_id`
      OR EXISTS (
        SELECT 1 FROM `whatsapp_account_shares`
        WHERE `whatsapp_account_shares`.`account_id` = NEW.`account_id`
          AND `whatsapp_account_shares`.`org_id` = NEW.`org_id`
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp quick reply account must belong to the same organization');
END;--> statement-breakpoint

-- deploy-safe: the replacement trigger only loosens tenant checks for an explicit WhatsApp account share
DROP TRIGGER IF EXISTS `whatsapp_quick_replies_account_same_org_update`;--> statement-breakpoint
CREATE TRIGGER `whatsapp_quick_replies_account_same_org_update` BEFORE UPDATE ON `whatsapp_quick_replies`
WHEN NEW.`account_id` IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts`
  WHERE `whatsapp_accounts`.`id` = NEW.`account_id`
    AND (
      `whatsapp_accounts`.`org_id` = NEW.`org_id`
      OR EXISTS (
        SELECT 1 FROM `whatsapp_account_shares`
        WHERE `whatsapp_account_shares`.`account_id` = NEW.`account_id`
          AND `whatsapp_account_shares`.`org_id` = NEW.`org_id`
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp quick reply account must belong to the same organization');
END;--> statement-breakpoint

-- deploy-safe: the replacement trigger only loosens tenant checks for an explicit WhatsApp account share
DROP TRIGGER IF EXISTS `whatsapp_group_configs_account_same_org_insert`;--> statement-breakpoint
CREATE TRIGGER `whatsapp_group_configs_account_same_org_insert` BEFORE INSERT ON `whatsapp_group_configs`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts`
  WHERE `whatsapp_accounts`.`id` = NEW.`account_id`
    AND (
      `whatsapp_accounts`.`org_id` = NEW.`org_id`
      OR EXISTS (
        SELECT 1 FROM `whatsapp_account_shares`
        WHERE `whatsapp_account_shares`.`account_id` = NEW.`account_id`
          AND `whatsapp_account_shares`.`org_id` = NEW.`org_id`
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group account must belong to the same organization');
END;--> statement-breakpoint

-- deploy-safe: the replacement trigger only loosens tenant checks for an explicit WhatsApp account share
DROP TRIGGER IF EXISTS `whatsapp_group_configs_account_same_org_update`;--> statement-breakpoint
CREATE TRIGGER `whatsapp_group_configs_account_same_org_update` BEFORE UPDATE ON `whatsapp_group_configs`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_accounts`
  WHERE `whatsapp_accounts`.`id` = NEW.`account_id`
    AND (
      `whatsapp_accounts`.`org_id` = NEW.`org_id`
      OR EXISTS (
        SELECT 1 FROM `whatsapp_account_shares`
        WHERE `whatsapp_account_shares`.`account_id` = NEW.`account_id`
          AND `whatsapp_account_shares`.`org_id` = NEW.`org_id`
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group account must belong to the same organization');
END;--> statement-breakpoint

-- deploy-safe: the replacement trigger only loosens tenant checks for an explicit WhatsApp account share
DROP TRIGGER IF EXISTS `whatsapp_group_configs_chat_same_account_insert`;--> statement-breakpoint
CREATE TRIGGER `whatsapp_group_configs_chat_same_account_insert` BEFORE INSERT ON `whatsapp_group_configs`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_chats`
  WHERE `whatsapp_chats`.`id` = NEW.`chat_id`
    AND `whatsapp_chats`.`account_id` = NEW.`account_id`
    AND (
      `whatsapp_chats`.`org_id` = NEW.`org_id`
      OR EXISTS (
        SELECT 1 FROM `whatsapp_account_shares`
        WHERE `whatsapp_account_shares`.`account_id` = NEW.`account_id`
          AND `whatsapp_account_shares`.`org_id` = NEW.`org_id`
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group chat must belong to the same account and organization');
END;--> statement-breakpoint

-- deploy-safe: the replacement trigger only loosens tenant checks for an explicit WhatsApp account share
DROP TRIGGER IF EXISTS `whatsapp_group_configs_chat_same_account_update`;--> statement-breakpoint
CREATE TRIGGER `whatsapp_group_configs_chat_same_account_update` BEFORE UPDATE ON `whatsapp_group_configs`
WHEN NOT EXISTS (
  SELECT 1 FROM `whatsapp_chats`
  WHERE `whatsapp_chats`.`id` = NEW.`chat_id`
    AND `whatsapp_chats`.`account_id` = NEW.`account_id`
    AND (
      `whatsapp_chats`.`org_id` = NEW.`org_id`
      OR EXISTS (
        SELECT 1 FROM `whatsapp_account_shares`
        WHERE `whatsapp_account_shares`.`account_id` = NEW.`account_id`
          AND `whatsapp_account_shares`.`org_id` = NEW.`org_id`
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'whatsapp group chat must belong to the same account and organization');
END;
