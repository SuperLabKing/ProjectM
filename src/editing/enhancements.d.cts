import type { Plugin, SettingDefinitionRender, Vault } from 'obsidian'

export class EditingEnhancements {
  constructor(host: Plugin, storage: {
    load: () => Record<string, unknown> | undefined
    save: (settings: Record<string, unknown>) => Promise<void>
  })
  start(): Promise<void>
  stop(): void
  usesChecklistProgress(): boolean
  readTaskProgress(description: string, path?: string): number | undefined
}

export function editingDefinitions(plugin: EditingEnhancements): SettingDefinitionRender[]

export function checklistWorkTime(description: string, vault: Vault): { minutes: number; running: boolean }

export function changeReminderChecklistState(
  source: string, lineNumber: number, next: 'start' | 'done' | 'cancel', now: number, vault: Vault
): string
