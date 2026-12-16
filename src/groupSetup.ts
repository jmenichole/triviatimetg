// Copyright (c) 2026 Jamie Vargas. All rights reserved.

/**
 * Self-configuration: which group the game runs in, and who counts as an admin.
 * Pure logic with injected I/O so it can be unit tested without Telegram.
 */

export const GROUP_SETTING_KEY = 'groupChatId';
export const ADMIN_CACHE_MS = 5 * 60_000;

/** The subset of Store this module needs. */
export interface SettingsStore {
  getSetting(key: string): string | undefined;
  setSetting(key: string, value: string): void;
  deleteSetting(key: string): void;
}

export interface ChatRef {
  id: number;
  type: string;
}

export type BindResult =
  | 'adopted' // this chat just became the game group
  | 'same' // this chat already is the game group
  | 'locked' // another group is already the game group
  | 'not_group' // a private chat or channel: never adopted
  | 'not_owner'; // ADMIN_IDS is set and none of them administers this chat

export function isGroupChat(chat: ChatRef | undefined): chat is ChatRef {
  return !!chat && (chat.type === 'group' || chat.type === 'supergroup');
}

/**
 * Holds the game group. GROUP_CHAT_ID from the env always wins; otherwise the first
 * group the bot sees is adopted and saved in the settings table. After a DB reset the
 * saved value is gone, so the next group update adopts again.
 */
export class GroupBinding {
  constructor(
    private readonly store: SettingsStore,
    private readonly envGroupId: number | null,
  ) {}

  /** The game group, or null while waiting to be added to one. */
  current(): number | null {
    if (this.envGroupId !== null) return this.envGroupId;
    const raw = this.store.getSetting(GROUP_SETTING_KEY);
    if (raw === undefined) return null;
    const n = Number(raw);
    return Number.isInteger(n) && n !== 0 ? n : null;
  }

  fromEnv(): boolean {
    return this.envGroupId !== null;
  }

  /**
   * Decide what to do with an update from `chat`.
   * `ownerCheck` (optional) runs only when the chat would be adopted; return false to refuse it.
   */
  async consider(chat: ChatRef | undefined, ownerCheck?: (chatId: number) => Promise<boolean>): Promise<BindResult> {
    if (!isGroupChat(chat)) return 'not_group';
    const cur = this.current();
    if (cur !== null) return cur === chat.id ? 'same' : 'locked';
    if (ownerCheck && !(await ownerCheck(chat.id))) return 'not_owner';
    // Re-check: another update may have adopted a group while ownerCheck was awaiting.
    const again = this.current();
    if (again !== null) return again === chat.id ? 'same' : 'locked';
    this.store.setSetting(GROUP_SETTING_KEY, String(chat.id));
    return 'adopted';
  }

  /** Forget a DB-adopted group (e.g. the bot was removed from it). The env group is never forgotten. */
  release(chatId: number): boolean {
    if (this.envGroupId !== null) return false;
    if (this.current() !== chatId) return false;
    this.store.deleteSetting(GROUP_SETTING_KEY);
    return true;
  }
}

/** Parses ADMIN_IDS-style input; kept here so config and tests agree. */
export function parseIdList(raw: string | undefined): Set<number> {
  return new Set(
    (raw ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(Number)
      .filter((n) => Number.isInteger(n)),
  );
}

/**
 * Bot admins = ADMIN_IDS (always) plus the game group's Telegram administrators.
 * The group admin list is cached for ADMIN_CACHE_MS and fetched again on a cache miss.
 * When ADMIN_IDS is set the group admins still count: env is "added on top".
 */
export class AdminResolver {
  private cache = new Map<number, { ids: Set<number>; at: number }>();

  constructor(
    private readonly envIds: Set<number>,
    private readonly fetchAdmins: (chatId: number) => Promise<number[]>,
    private readonly now: () => number = Date.now,
    private readonly ttlMs: number = ADMIN_CACHE_MS,
  ) {}

  async groupAdmins(chatId: number): Promise<Set<number>> {
    const hit = this.cache.get(chatId);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.ids;
    try {
      const ids = new Set(await this.fetchAdmins(chatId));
      this.cache.set(chatId, { ids, at: this.now() });
      return ids;
    } catch {
      // Telegram unreachable or the bot is not in the chat: fall back to a stale list if we have one.
      return hit?.ids ?? new Set();
    }
  }

  async isAdmin(userId: number | undefined, groupId: number | null): Promise<boolean> {
    if (userId === undefined) return false;
    if (this.envIds.has(userId)) return true;
    if (groupId === null) return false;
    return (await this.groupAdmins(groupId)).has(userId);
  }

  /** True when one of ADMIN_IDS administers the chat. Used to accept a group only for the owner. */
  async ownerAdministers(chatId: number): Promise<boolean> {
    if (this.envIds.size === 0) return true;
    const admins = await this.groupAdmins(chatId);
    for (const id of this.envIds) if (admins.has(id)) return true;
    return false;
  }

  invalidate(chatId?: number): void {
    if (chatId === undefined) this.cache.clear();
    else this.cache.delete(chatId);
  }
}

export interface BotMemberInfo {
  status: string;
  can_pin_messages?: boolean;
  can_delete_messages?: boolean;
}

export interface SetupStatus {
  groupSet: boolean;
  groupFromEnv: boolean;
  botIsAdmin: boolean | null; // null: unknown (no group, or lookup failed)
  canPin: boolean | null;
}

export function setupStatus(groupId: number | null, fromEnv: boolean, me: BotMemberInfo | null): SetupStatus {
  if (groupId === null) return { groupSet: false, groupFromEnv: false, botIsAdmin: null, canPin: null };
  if (!me) return { groupSet: true, groupFromEnv: fromEnv, botIsAdmin: null, canPin: null };
  const isAdmin = me.status === 'administrator' || me.status === 'creator';
  const canPin = me.status === 'creator' || (isAdmin && me.can_pin_messages === true);
  return { groupSet: true, groupFromEnv: fromEnv, botIsAdmin: isAdmin, canPin };
}

export function setupStatusText(st: SetupStatus): string {
  const yn = (v: boolean | null) => (v === null ? 'unknown' : v ? 'yes' : 'no');
  const lines = [
    '<b>Setup</b>',
    `Group set: ${st.groupSet ? `yes${st.groupFromEnv ? ' (GROUP_CHAT_ID)' : ''}` : 'no, add me to your group'}`,
    `Bot is admin: ${yn(st.botIsAdmin)}`,
    `Can pin: ${yn(st.canPin)}`,
  ];
  if (st.groupSet && st.botIsAdmin === false) lines.push(ADMIN_TIP);
  return lines.join('\n');
}

export const ADMIN_TIP = 'Make me an admin so I can read answers and pin games.';
export const SETUP_DONE_TEXT = '🏟️ Degen Arena is set up here. /help for commands, /rules for how it works.';
export const PRIVATE_TEXT = 'Degen Arena is a private bot for one group, so it cannot run games here. Bye!';
export const LOCKED_TEXT = 'Degen Arena is already locked to another group, so it will not run games here. Sorry!';

/** Rights pre-filled when someone adds the bot to a group as an admin. */
export const DEFAULT_GROUP_ADMIN_RIGHTS = {
  is_anonymous: false,
  can_manage_chat: true,
  can_delete_messages: true,
  can_manage_video_chats: false,
  can_restrict_members: false,
  can_promote_members: false,
  can_change_info: false,
  can_invite_users: false,
  can_post_stories: false,
  can_edit_stories: false,
  can_delete_stories: false,
  can_pin_messages: true,
  can_manage_topics: false,
  can_send_welcome_messages: false,
};
