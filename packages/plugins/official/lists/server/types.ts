import type { ListCustomFieldDefinition, ListCustomFieldType, ListReminder } from '@assistant/shared';

export type { ListCustomFieldDefinition, ListCustomFieldType };

export interface ListDefinition {
  id: string; // Slug identifier (lowercase alphanumeric with hyphens)
  name: string; // Display name
  description?: string;
  reminder?: ListReminder;
  tags: string[];
  favorite?: boolean;
  /**
   * Default tags applied to new items in this list.
   * These are merged with item-specific tags on creation.
   */
  defaultTags?: string[];
  /**
   * Optional custom field configuration for items in this list.
   */
  customFields?: ListCustomFieldDefinition[];
  /**
   * Optional saved AQL queries for this list.
   */
  savedQueries?: ListSavedQuery[];
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

export interface ListItem {
  id: string; // UUID
  listId: string; // Foreign key to ListDefinition.id
  title: string;
  url?: string;
  notes?: string;
  reminder?: ListReminder;
  tags: string[];
  addedAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
  touchedAt?: string; // ISO 8601 timestamp for manual review/touch
  /**
   * Optional custom field values keyed by custom field key.
   */
  customFields?: Record<string, unknown>;
  position: number; // Zero-based position within the list
  completed?: boolean; // Whether the item is marked as completed
  completedAt?: string; // ISO 8601 timestamp when completed
}

export interface FocusEntry {
  itemId: string; // Foreign key to ListItem.id
  position: number; // Zero-based position within the focus view
  addedAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

export interface FocusListItem extends ListItem {
  sourceListId: string;
  sourceListName: string;
  focusEntryId: string;
}

export interface PinnedListItem extends ListItem {
  sourceListId: string;
  sourceListName: string;
}

export interface ListsData {
  lists: ListDefinition[];
  items: ListItem[];
  focusEntries?: FocusEntry[];
}

export interface ListSavedQuery {
  id: string; // UUID
  name: string;
  query: string;
  isDefault?: boolean;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
}

export type ListReminderEntry =
  | { type: 'list'; reminder: ListReminder; list: ListDefinition }
  | { type: 'list_item'; reminder: ListReminder; item: ListItem };
