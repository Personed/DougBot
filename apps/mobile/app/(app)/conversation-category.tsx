import type { ConversationKey } from "@talos/client/lib/lab-list";
import { useLocalSearchParams } from "expo-router";
import { CategoryEditScreen } from "@/features/chats/CategoryEditScreen";

/**
 * A person's own category of conversations (Conversas' chips): `?id=` edits one, none makes one, `?key=` a conversation
 * already in it (`a:`, `p:` or `c:` and its id, from a row's "Nova categoria").
 */
export default function ConversationCategoryRoute() {
  const { id, key } = useLocalSearchParams<{ id?: string; key?: string }>();
  const withKey = key && /^[apc]:[\w-]{1,64}$/.test(key) ? (key as ConversationKey) : undefined;
  return <CategoryEditScreen {...(id ? { folderId: id } : {})} {...(withKey ? { withKey } : {})} />;
}
