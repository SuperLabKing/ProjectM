import { App, Notice, Platform, PluginSettingTab, Setting, debounce, setIcon } from 'obsidian'
import type { SettingDefinitionItem, SettingDefinitionPage } from 'obsidian'
import type PMPlugin from './main'
import {
  type PMSettings,
  type TimeStatus,
  type AgendaNoticeEdge,
  AGENDA_GLASS_PARAMS,
  AGENDA_SOURCE_FILTERS,
  DEFAULT_PALETTE_COLOR,
  DEFAULT_SETTINGS,
  priorityIconSetLabels,
  makeId,
  flattenTasks,
  setDateFormat,
  t,
  tn
} from '@dotpm/core'
import { saveShortcutLabel } from './utils'
import {
  isSnoozeDuration,
  delayOptions,
  delayDefaults,
  type DelayKind,
  snoozeDurationLabel
} from './components/snoozeDuration'
import { MAX_INTERVAL_REMINDER_LEAD } from './components/timedReminderSchedule'
import { renderCustomFieldFields, renderCustomFieldOptions, safeAsync } from '@dotpm/ui'
import {
  countTaskNotesPaletteChanges,
  getTaskNotesApi,
  importTaskNotesPalettes,
  isTaskNotesInstalled
} from './integrations/tasknotes'
import { renderPaletteFields, renderStatusDoneToggle } from './ui/PaletteListEditor'
import { renderPersonPicker } from './ui/PersonPicker'
import { generateToken } from './api/LocalApiServer'
import { AgendaWindowPicker, listAgendaWindows } from './ui/agendaWindowCapture'
import { glassValue, type GlassField } from './ui/agendaGlass'
import { renderProjectMasterUpdate } from './ui/ProjectMasterUpdate'
import { workHistoryKinds } from './views/gantt/workHistory'
import { resolveTimeStatusColors, timeStatuses, timeStatusColorParts, timeStatusSizeRange, timeStatusBorderRange, timeStatusTextStrokeRange, timeStatusSymbolStrokeRange, legacyTextStroke, legacySymbolStroke } from './ui/timeStatusPalette'
import { renderTimeStatusColorPreview } from './ui/TimeStatusColorPreview'

export type { PMSettings }
export { DEFAULT_SETTINGS }

import { editingDefinitions } from './editing/enhancements.cjs'

export class PMSettingTab extends PluginSettingTab {
  plugin: PMPlugin
  /** A folder name is typed one character at a time; each sweep costs the whole vault. */
  private readonly rebuildIndex: () => void

  constructor(app: App, plugin: PMPlugin) {
    super(app, plugin)
    this.plugin = plugin
    this.icon = 'chart-gantt'
    this.rebuildIndex = debounce(() => this.plugin.index.build(), 500)
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        type: 'group',
        heading: t('settings.layout.sections'),
        items: [
          this.projectNavigationPage(),
          this.taskWorkflowPage(),
          this.viewSettingsPage(),
          this.agendaSettingsPage(),
          this.dataSettingsPage()
        ]
      },
      {
        type: 'group',
        heading: t('settings.layout.maintenance'),
        items: [
          {
            name: t('settings.update.name'),
            render: (setting: Setting) => renderProjectMasterUpdate(setting, this.plugin)
          },
          {
            name: t('settings.showReleaseNotes.name'),
            desc: t('settings.showReleaseNotes.desc'),
            aliases: ['changelog', "what's new", 'update'],
            control: { type: 'toggle', key: 'showReleaseNotes' }
          }
        ]
      }
    ]
  }

  private projectNavigationPage(): SettingDefinitionPage {
    return {
      type: 'page',
      name: t('settings.layout.navigation.name'),
      desc: t('settings.layout.navigation.desc'),
      items: [
        {
          name: t('settings.projectSurface.name'),
          desc: t('settings.projectSurface.desc'),
          aliases: ['click', 'project list', 'overview'],
          control: {
            type: 'dropdown',
            key: 'projectSurface',
            options: { overview: t('settings.projectSurface.overview'), tasks: t('settings.projectSurface.tasks') }
          }
        },
        {
          name: t('settings.projectTab.name'),
          desc: t('settings.projectTab.desc'),
          control: {
            type: 'dropdown',
            key: 'projectTab',
            options: { new: t('project.openInNewTab'), current: t('project.openInCurrentTab') }
          }
        },
        {
          name: t('settings.defaultView.name'),
          desc: t('settings.defaultView.desc'),
          aliases: ['default view'],
          control: {
            type: 'dropdown',
            key: 'defaultView',
            options: {
              table: t('views.table'),
              gantt: t('views.gantt'),
              timeline: t('views.timeline'),
              kanban: t('views.kanban')
            }
          }
        }
      ]
    }
  }

  private taskWorkflowPage(): SettingDefinitionPage {
    const editing = this.plugin.editingEnhancements
    return {
      type: 'page',
      name: t('settings.layout.tasks.name'),
      desc: t('settings.layout.tasks.desc'),
      items: [
        {
          type: 'group',
          heading: t('settings.layout.editing'),
          items: [
            {
              name: t('settings.taskEditorSurface.name'),
              desc: t('settings.taskEditorSurface.desc'),
              control: {
                type: 'dropdown',
                key: 'taskEditorSurface',
                options: {
                  modal: t('settings.taskEditorSurface.modal'),
                  panel: t('settings.taskEditorSurface.panel'),
                  floating: t('settings.taskEditorSurface.floating'),
                  'native-split': t('settings.taskEditorSurface.nativeSplit'),
                  tab: t('settings.taskEditorSurface.tab')
                }
              }
            },
            {
              name: t('settings.saveShortcut.name'),
              desc: t('settings.saveShortcut.desc'),
              aliases: ['hotkey', 'keyboard'],
              control: {
                type: 'dropdown',
                key: 'editorSaveModifier',
                options: { Shift: saveShortcutLabel('Shift'), Mod: saveShortcutLabel('Mod') }
              }
            }
          ]
        },
        ...(editing ? [{
          type: 'group' as const,
          heading: t('settings.editingEnhancements.heading'),
          items: editingDefinitions(editing)
        }] : []),
        {
          type: 'group',
          heading: t('settings.taskFields.heading'),
          items: [this.statusesPage(), this.prioritiesPage(), this.customFieldsPage(), this.teamMembersPage()]
        },
        {
          type: 'group',
          heading: t('settings.layout.lifecycle'),
          items: [
            {
              name: t('settings.autoSchedule.name'),
              desc: t('settings.autoSchedule.desc'),
              aliases: ['dependencies'],
              control: { type: 'toggle', key: 'autoSchedule' }
            },
            {
              name: t('settings.pullForward.name'),
              desc: t('settings.pullForward.desc'),
              aliases: ['dependencies'],
              control: {
                type: 'toggle',
                key: 'pullForwardOnEarlyFinish',
                disabled: () => !this.plugin.settings.autoSchedule
              }
            },
            {
              name: t('settings.autoArchiveDays.name'),
              desc: t('settings.autoArchiveDays.desc'),
              aliases: ['archive', 'cleanup', 'done'],
              control: {
                type: 'slider',
                key: 'autoArchiveDays',
                min: 0,
                max: 90,
                step: 1
              }
            }
          ]
        }
      ]
    }
  }

  private viewSettingsPage(): SettingDefinitionPage {
    return {
      type: 'page',
      name: t('settings.layout.views.name'),
      desc: t('settings.layout.views.desc'),
      items: [
        {
          type: 'group',
          heading: t('settings.style.heading'),
          items: [
            this.timeStatusColorsPage(),
            {
              name: t('settings.showTagColors.name'),
              desc: t('settings.showTagColors.desc'),
              aliases: ['appearance'],
              control: { type: 'toggle', key: 'showTagColors' }
            },
            {
              name: t('settings.dateFormat.name'),
              desc: t('settings.dateFormat.desc'),
              aliases: ['appearance', 'date', 'moment'],
              control: { type: 'text', key: 'dateFormat', placeholder: 'YYYY-MM-DD' }
            },
            {
              name: t('settings.priorityIcons.name'),
              desc: t('settings.priorityIcons.desc'),
              aliases: ['appearance', 'chevrons', 'signal'],
              control: {
                type: 'dropdown',
                key: 'priorityIcons',
                options: priorityIconSetLabels()
              }
            }
          ]
        },
        {
          type: 'group',
          heading: t('settings.table.heading'),
          items: [
            {
              name: t('settings.showSubtreeConnections.name'),
              desc: t('settings.showSubtreeConnections.desc'),
              aliases: ['tree', 'indent', 'subtask'],
              control: { type: 'toggle', key: 'showSubtreeConnections' }
            },
            {
              name: t('settings.lineBorders.name'),
              desc: t('settings.lineBorders.desc'),
              aliases: ['grid', 'lines'],
              control: {
                type: 'dropdown',
                key: 'lineBorders',
                options: {
                  none: t('settings.lineBorders.none'),
                  horizontal: t('settings.lineBorders.horizontal'),
                  vertical: t('settings.lineBorders.vertical'),
                  both: t('settings.lineBorders.both')
                }
              }
            }
          ]
        },
        {
          type: 'group',
          heading: t('settings.gantt.heading'),
          items: [
            {
              name: t('settings.projectTimelineLayout.name'),
              desc: t('settings.projectTimelineLayout.desc'),
              control: {
                type: 'dropdown',
                key: 'projectTimelineLayout',
                options: {
                  drilldown: t('settings.projectTimelineLayout.drilldown'),
                  nested: t('settings.projectTimelineLayout.nested')
                }
              }
            },
            {
              name: t('settings.ganttGranularity.name'),
              desc: t('settings.ganttGranularity.desc'),
              aliases: ['timeline', 'zoom'],
              control: {
                type: 'dropdown',
                key: 'ganttGranularity',
                options: {
                  day: t('granularity.day'),
                  week: t('granularity.week'),
                  month: t('granularity.month'),
                  quarter: t('granularity.quarter'),
                  year: t('granularity.year')
                }
              }
            },
            {
              name: t('settings.ganttWeekLabel.name'),
              desc: t('settings.ganttWeekLabel.desc'),
              aliases: ['timeline'],
              control: {
                type: 'dropdown',
                key: 'ganttWeekLabel',
                options: {
                  weekNumber: t('settings.ganttWeekLabel.weekNumber'),
                  dateRange: t('settings.ganttWeekLabel.dateRange'),
                  both: t('settings.ganttWeekLabel.both')
                }
              }
            }
          ]
        }
      ]
    }
  }

  private agendaSettingsPage(): SettingDefinitionPage {
    return {
      type: 'page',
      name: t('settings.layout.agenda.name'),
      desc: t('settings.layout.agenda.desc'),
      items: [
        {
          type: 'group',
          heading: t('settings.layout.agendaPanel'),
          items: [
            {
              name: t('agenda.sourceFilter'),
              desc: t('settings.agendaSourceFilter.desc'),
              render: (setting: Setting) => {
                setting.addDropdown((dropdown) => {
                  for (const filter of AGENDA_SOURCE_FILTERS)
                    dropdown.addOption(filter, t(`agenda.sourceFilter.${filter}`))
                  dropdown.selectEl.setAttribute('aria-label', t('agenda.sourceFilter'))
                  dropdown.setValue(this.plugin.settings.agendaSourceFilter).onChange(
                    safeAsync(async (value) => {
                      const filter = AGENDA_SOURCE_FILTERS.find((option) => option === value)
                      if (filter) await this.plugin.setAgendaSourceFilter(filter)
                    })
                  )
                })
              }
            }
          ]
        },
        {
          type: 'group',
          heading: t('settings.layout.reminderRules'),
          items: [
            {
              name: t('settings.notificationsEnabled.name'),
              desc: t('settings.notificationsEnabled.desc'),
              aliases: ['notifications', 'banner'],
              control: { type: 'toggle', key: 'notificationsEnabled' }
            },
            {
              name: t('settings.notificationLeadDays.name'),
              desc: t('settings.notificationLeadDays.desc'),
              aliases: ['notifications', 'reminders', 'lead time'],
              control: {
                type: 'slider',
                key: 'notificationLeadDays',
                min: 1,
                max: 14,
                step: 1,
                disabled: () => !this.plugin.settings.notificationsEnabled
              }
            },
            {
              name: t('settings.notificationStartLeadMinutes.name'),
              desc: t('settings.notificationIntervalLead.desc'),
              control: {
                type: 'slider',
                key: 'notificationStartLeadMinutes',
                min: 0,
                max: MAX_INTERVAL_REMINDER_LEAD,
                step: 1,
                disabled: () => !this.plugin.settings.notificationsEnabled
              }
            },
            {
              name: t('settings.notificationEndLeadMinutes.name'),
              desc: t('settings.notificationIntervalLead.desc'),
              control: {
                type: 'slider',
                key: 'notificationEndLeadMinutes',
                min: 0,
                max: MAX_INTERVAL_REMINDER_LEAD,
                step: 1,
                disabled: () => !this.plugin.settings.notificationsEnabled
              }
            },
            {
              name: t('settings.notificationCatchUp.name'),
              desc: t('settings.notificationCatchUp.desc'),
              render: (setting: Setting) => {
                const { settings } = this.plugin
                const input = setting.controlEl.createEl('input', {
                  type: 'number',
                  value: settings.notificationCatchUpMinutes?.toString() ?? '',
                  attr: {
                    min: '1',
                    step: '1',
                    placeholder: t('settings.notificationCatchUp.unlimited'),
                    'aria-label': t('settings.notificationCatchUp.name')
                  }
                })
                input.addEventListener('change', () => {
                  if (!input.reportValidity()) return
                  settings.notificationCatchUpMinutes = input.value === '' ? null : input.valueAsNumber
                  this.persist()
                })
              }
            },
            ...(['snooze', 'postpone', 'extend'] as const).map(kind => ({
              name: t(`settings.delay.${kind}`),
              desc: kind === 'snooze' ? t('settings.delay.help') : '',
              aliases: ['notifications', kind],
              render: (setting: Setting) => this.renderDelaySetting(setting, kind)
            }))
          ]
        },
        {
          type: 'group',
          heading: t('settings.layout.reminderAppearance'),
          items: [
            {
              name: t('settings.agendaNoticeStyle.name'),
              desc: t('settings.agendaNoticeStyle.desc'),
              aliases: ['notifications', 'glass', 'appearance'],
              render: (setting: Setting) => this.renderReminderStyle(setting)
            },
            {
              name: t('settings.agendaNoticeEdge.name'),
              desc: t('settings.agendaNoticeEdge.desc'),
              aliases: ['notifications', 'slide', 'animation'],
              render: (setting: Setting) => this.renderReminderEdge(setting)
            },
            {
              type: 'page',
              name: t('settings.layout.advancedReminder.name'),
              desc: t('settings.layout.advancedReminder.desc'),
              items: [
                {
                  type: 'group',
                  heading: t('settings.layout.glassParameters'),
                  items: (['agendaGlassBlur', 'agendaGlassRefraction', 'agendaGlassDispersion', 'agendaGlassShade'] as const).map(
                    (key) => ({
                      name: t(`settings.${key}.name`),
                      desc: t(`settings.${key}.desc`),
                      render: (setting: Setting) => this.renderGlassNumber(setting, key)
                    })
                  )
                },
                {
                  type: 'group',
                  heading: t('settings.layout.desktopBackdrop'),
                  visible: () => Platform.isWin,
                  items: [
                    {
                      name: t('settings.agendaWindowRefraction.name'),
                      desc: t('settings.agendaWindowRefraction.desc'),
                      render: (setting: Setting) => this.renderWindowRefraction(setting)
                    }
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  }

  private dataSettingsPage(): SettingDefinitionPage {
    return {
      type: 'page',
      name: t('settings.layout.data.name'),
      desc: t('settings.layout.data.desc'),
      items: [
        {
          type: 'group',
          heading: t('settings.layout.storage'),
          items: [
            {
              name: t('settings.projectsFolder.name'),
              desc: t('settings.projectsFolder.desc'),
              aliases: ['projects folder', 'location'],
              control: {
                type: 'folder',
                key: 'projectsFolder',
                defaultValue: 'Projects',
                placeholder: t('settings.projectsFolder.placeholder')
              }
            },
            this.excludedFoldersPage()
          ]
        },
        this.localApiGroup(),
        {
          type: 'group',
          heading: t('settings.integrations.heading'),
          visible: () => isTaskNotesInstalled(this.app),
          items: [this.taskNotesPage()]
        }
      ]
    }
  }

  private renderDelaySetting(setting: Setting, kind: DelayKind): void {
    const settings = this.plugin.settings
    const root = setting.controlEl
    setting.settingEl.addClass('pm-delay-setting')
    const render = () => {
      root.empty()
      const { minutes, choices } = delayOptions(settings, kind)
      const save = (value: number, list: number[]) => {
        settings[`${kind}Minutes`] = value
        settings.reminderChoices = { ...settings.reminderChoices, [kind]: list }
        this.persist()
        render()
      }
      let dragged: number | undefined
      for (const n of choices) {
        const chip = root.createSpan('pm-delay-chip')
        chip.draggable = true
        chip.ondragstart = e => {
          dragged = n
          e.dataTransfer?.setData('text/plain', String(n))
        }
        chip.ondragend = () => { dragged = undefined }
        chip.ondragover = e => { if (dragged !== undefined) e.preventDefault() }
        chip.ondrop = e => {
          if (dragged === undefined || dragged === n) return
          e.preventDefault()
          const list = choices.filter(v => v !== dragged)
          list.splice(choices.indexOf(n), 0, dragged)
          save(minutes, list)
        }
        const label = snoozeDurationLabel(n)
        const choose = chip.createEl('button', { text: label, attr: {
          'aria-pressed': String(n === minutes), title: t('settings.delay.default')
        } })
        choose.onclick = () => save(n, choices)
        if (choices.length > 1) {
          const remove = chip.createEl('button', { attr: { 'aria-label': t('common.remove') + ' ' + label } })
          setIcon(remove, 'x')
          remove.onclick = () => {
            const list = choices.filter(v => v !== n)
            save(minutes === n ? list[0]! : minutes, list)
          }
        }
      }
      const input = root.createEl('input', { type: 'number', attr: {
        min: '1', max: '1440', step: '1', placeholder: '+', 'aria-label': t('settings.delay.add')
      } })
      const units = root.createEl('select', { cls: 'dropdown', attr: { 'aria-label': t('settings.delay.add') } })
      for (const [key, scale] of [['minutes', 1], ['hours', 60], ['days', 1440]] as const)
        units.createEl('option', { text: t(`settings.delay.${key}`), value: String(scale) })
      units.onchange = () => { input.max = String(1440 / Number(units.value)) }
      const add = root.createEl('button', { attr: { 'aria-label': t('settings.delay.add') } })
      setIcon(add, 'plus')
      add.onclick = () => {
        const n = input.valueAsNumber * Number(units.value)
        if (!input.reportValidity() || !isSnoozeDuration(n)) { input.focus(); return }
        save(minutes, [...new Set([...choices, n])])
      }
      input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add.click() } }
      const reset = root.createEl('button', { attr: { 'aria-label': t('settings.delay.reset') } })
      setIcon(reset, 'rotate-ccw')
      const preview = root.createEl('button', { attr: { 'aria-label': t('settings.agendaNoticeStyle.preview') } })
      setIcon(preview, 'eye')
      preview.onclick = () => this.plugin.timedReminders.previewNotice(root.ownerDocument, kind === 'extend')
      reset.onclick = () => save(delayDefaults[kind].minutes, [...delayDefaults[kind].choices])
    }
    render()
  }

  private renderReminderStyle(setting: Setting): void {
    const { settings, timedReminders } = this.plugin
    setting.addDropdown((dropdown) => {
      dropdown
        .addOption('plain', t('settings.agendaNoticeStyle.plain'))
        .addOption('frosted', t('settings.agendaNoticeStyle.frosted'))
        .addOption('liquid', t('settings.agendaNoticeStyle.liquid'))
        .setValue(settings.agendaNoticeStyle)
      dropdown.selectEl.setAttribute('aria-label', t('settings.agendaNoticeStyle.name'))
      dropdown.onChange((value) => {
        if (value !== 'plain' && value !== 'frosted' && value !== 'liquid') return
        settings.agendaNoticeStyle = value
        timedReminders.refreshNoticeStyle()
        this.persist()
      })
    })
    setting.addButton((button) =>
      button
        .setButtonText(t('settings.agendaNoticeStyle.preview'))
        .onClick(() => timedReminders.previewNotice(setting.controlEl.ownerDocument))
    )
  }

  private renderWindowRefraction(setting: Setting): void {
    const { settings, timedReminders } = this.plugin
    const describe = () => {
      const source = timedReminders.windowSource
      setting.setDesc(
        source
          ? t('settings.agendaWindowRefraction.selected', { window: source.title })
          : t('settings.agendaWindowRefraction.desc')
      )
    }
    setting.addButton((choose) => {
      choose.setButtonText(t('settings.agendaWindowRefraction.choose')).setDisabled(!settings.agendaWindowRefraction)
      choose.onClick(async () => {
        try {
          const sources = await listAgendaWindows(this.plugin)
          if (!settings.agendaWindowRefraction) return
          if (!sources.length) throw new Error('No eligible windows')
          new AgendaWindowPicker(this.plugin, sources, (source) => {
            if (!settings.agendaWindowRefraction) return
            timedReminders.setWindowSource(source)
            describe()
          }).open()
        } catch {
          new Notice(t('settings.agendaWindowRefraction.unavailable'))
        }
      })
      setting.addToggle((toggle) =>
        toggle.setValue(settings.agendaWindowRefraction).onChange((enabled) => {
          settings.agendaWindowRefraction = enabled
          if (!enabled) timedReminders.setWindowSource()
          choose.setDisabled(!enabled)
          describe()
          this.persist()
        })
      )
    })
    describe()
  }

  private renderReminderEdge(setting: Setting): void {
    const { settings, timedReminders } = this.plugin
    const edges: readonly AgendaNoticeEdge[] = ['side', 'left', 'right', 'top', 'bottom', 'nearest']
    setting.addDropdown((dropdown) => {
      for (const edge of edges) dropdown.addOption(edge, t(`settings.agendaNoticeEdge.${edge}`))
      dropdown.setValue(settings.agendaNoticeEdge)
      dropdown.selectEl.setAttribute('aria-label', t('settings.agendaNoticeEdge.name'))
      dropdown.onChange((value) => {
        const edge = edges.find((option) => option === value)
        if (!edge) return
        settings.agendaNoticeEdge = edge
        this.persist()
      })
    })
    setting.addButton((button) =>
      button.setButtonText(t('settings.agendaNoticeStyle.preview')).onClick(() => timedReminders.previewDesktopNotice())
    )
  }

  private renderGlassNumber(setting: Setting, key: GlassField): void {
    const { settings, timedReminders } = this.plugin
    const input = setting.controlEl.createEl('input', {
      attr: {
        type: 'number',
        min: '0',
        max: String(AGENDA_GLASS_PARAMS[key].max),
        step: '1',
        'aria-label': t(`settings.${key}.name`)
      }
    })
    input.value = String(glassValue(key, settings[key]))
    input.addEventListener('change', () => {
      const value = glassValue(key, input.valueAsNumber)
      input.value = String(value)
      settings[key] = value
      timedReminders.refreshNoticeStyle()
      this.persist()
    })
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    await super.setControlValue(key, value)
    // Today's pass ran against the old window, so it has to run again to reflect the new one.
    if (key === 'autoArchiveDays') {
      this.plugin.settings.lastAutoArchiveDate = ''
      await this.plugin.autoArchiver.check()
    }
    if (key.startsWith('localApi')) await this.plugin.syncLocalApi()
    if (key === 'dateFormat') setDateFormat(this.plugin.settings.dateFormat)
    this.plugin.refreshViews()
    this.refreshDomState()
  }

  private async regenerateLocalApiToken(): Promise<void> {
    this.plugin.settings.localApiToken = generateToken()
    await this.plugin.saveSettings()
    this.update()
  }

  private localApiGroup(): SettingDefinitionItem {
    const enabled = (): boolean => this.plugin.settings.localApiEnabled
    return {
      type: 'group',
      heading: t('settings.localApi.heading'),
      visible: () => Platform.isDesktopApp,
      items: [
        {
          name: t('settings.localApiEnabled.name'),
          desc: t('settings.localApiEnabled.desc', { port: String(this.plugin.settings.localApiPort) }),
          aliases: ['api', 'mcp', 'server', 'agent', 'local'],
          control: { type: 'toggle', key: 'localApiEnabled' }
        },
        {
          name: t('settings.localApiPort.name'),
          desc: t('settings.localApiPort.desc'),
          aliases: ['api', 'mcp'],
          control: {
            type: 'number',
            key: 'localApiPort',
            min: 1024,
            max: 65535,
            step: 1,
            validate: (value) =>
              Number.isInteger(value) && value >= 1024 && value <= 65535
                ? undefined
                : t('settings.localApiPort.invalid'),
            disabled: () => !enabled()
          }
        },
        {
          name: t('settings.localApiToken.name'),
          desc: t('settings.localApiToken.desc'),
          aliases: ['api', 'mcp', 'secret'],
          control: {
            type: 'text',
            key: 'localApiToken',
            validate: (value) => (value.trim().length >= 16 ? undefined : t('settings.localApiToken.invalid')),
            disabled: () => !enabled()
          }
        },
        {
          name: t('settings.regenerateToken.name'),
          desc: t('settings.regenerateToken.desc'),
          aliases: ['api', 'mcp', 'secret'],
          action: () => {
            void this.regenerateLocalApiToken()
          },
          disabled: () => !enabled()
        }
      ]
    }
  }

  private statusesPage(): SettingDefinitionPage {
    const statuses = this.plugin.settings.statuses
    return {
      type: 'page',
      name: t('settings.statuses.name'),
      desc: t('settings.statuses.desc'),
      displayValue: () => tn('settings.statusCount', this.plugin.settings.statuses.length),
      items: [
        {
          type: 'list',
          heading: t('settings.statuses.name'),
          emptyState: t('settings.statuses.empty'),
          items: statuses.map((status) => ({
            name: status.label,
            render: (setting: Setting) => {
              setting.setClass('pm-palette-row')
              renderPaletteFields(setting.controlEl, status, () => this.persist())
              renderStatusDoneToggle(setting.controlEl, status, () => this.persist())
            }
          })),
          onReorder: (from, to) => this.reorder(statuses, from, to),
          onDelete: (index) => this.deleteEntry('status', index),
          addItem: {
            name: t('settings.statuses.add'),
            action: () => {
              statuses.push({
                id: 'status-' + makeId().slice(0, 6),
                label: t('settings.statuses.newLabel'),
                color: DEFAULT_PALETTE_COLOR,
                icon: '',
                complete: false
              })
              this.persist()
              this.update()
            }
          }
        }
      ]
    }
  }

  private customFieldsPage(): SettingDefinitionPage {
    const fields = this.plugin.settings.customFields
    return {
      type: 'page',
      name: t('settings.customFields.name'),
      desc: t('settings.customFields.desc'),
      displayValue: () => tn('settings.fieldCount', this.plugin.settings.customFields.length),
      items: [
        {
          type: 'list',
          heading: t('settings.customFields.name'),
          emptyState: t('settings.customFields.empty'),
          items: fields.map((field) => ({
            name: field.name,
            render: (setting: Setting) => {
              setting.setClass('pm-palette-row')
              setting.setClass('pm-cf-settings-row')
              renderCustomFieldFields(
                setting.controlEl,
                field,
                () => this.persist(),
                () => this.update()
              )
              renderCustomFieldOptions(setting.controlEl, field, () => this.persist())
            }
          })),
          onReorder: (from, to) => this.reorder(fields, from, to),
          onDelete: (index) => {
            fields.splice(index, 1)
            this.persist()
            this.update()
          },
          addItem: {
            name: t('settings.customFields.add'),
            action: () => {
              fields.push({ id: makeId(), name: t('settings.customFields.newLabel'), type: 'text' })
              this.persist()
              this.update()
            }
          }
        }
      ]
    }
  }

  private prioritiesPage(): SettingDefinitionPage {
    const priorities = this.plugin.settings.priorities
    return {
      type: 'page',
      name: t('settings.priorities.name'),
      desc: t('settings.priorities.desc'),
      displayValue: () => tn('settings.priorityCount', this.plugin.settings.priorities.length),
      items: [
        {
          type: 'list',
          heading: t('settings.priorities.name'),
          emptyState: t('settings.priorities.empty'),
          items: priorities.map((priority) => ({
            name: priority.label,
            render: (setting: Setting) => {
              setting.setClass('pm-palette-row')
              renderPaletteFields(setting.controlEl, priority, () => this.persist())
            }
          })),
          onReorder: (from, to) => this.reorder(priorities, from, to),
          onDelete: (index) => this.deleteEntry('priority', index),
          addItem: {
            name: t('settings.priorities.add'),
            action: () => {
              priorities.push({
                id: 'priority-' + makeId().slice(0, 6),
                label: t('settings.priorities.newLabel'),
                color: DEFAULT_PALETTE_COLOR,
                icon: ''
              })
              this.persist()
              this.update()
            }
          }
        }
      ]
    }
  }

  private taskNotesPage(): SettingDefinitionPage {
    const connected = (): boolean => getTaskNotesApi(this.app) !== null
    return {
      type: 'page',
      name: t('settings.taskNotes.name'),
      desc: t('settings.taskNotes.desc'),
      displayValue: () => this.taskNotesStatus(),
      status: () => (connected() ? null : 'warning'),
      items: [
        {
          type: 'list',
          extraButtons: [
            (button) =>
              button
                .setIcon('refresh-cw')
                .setTooltip(t('settings.taskNotes.import'))
                .setDisabled(!connected())
                .onClick(() => this.importFromTaskNotes())
          ],
          items: [
            {
              name: t('settings.taskNotes.palettes.name'),
              desc: t('settings.taskNotes.palettes.desc'),
              render: (setting: Setting) => {
                setting.controlEl.createDiv({ cls: 'setting-item-value', text: this.taskNotesStatus() })
              }
            }
          ]
        }
      ]
    }
  }

  /** Whether an import would change anything right now. */
  private taskNotesStatus(): string {
    const api = getTaskNotesApi(this.app)
    if (!api) return t('settings.taskNotes.updateRequired')
    const { added, updated } = countTaskNotesPaletteChanges(api, this.plugin.settings)
    const total = added + updated
    return total === 0 ? t('settings.taskNotes.upToDate') : tn('settings.changeCount', total)
  }

  private timeStatusColorsPage(): SettingDefinitionPage {
    const nameOf = (kind: TimeStatus) =>
      t(kind === 'plan' ? 'projectTimeline.plan' : kind === 'start' ? 'settings.timeStatusColors.start' : workHistoryKinds[kind].label)
    return {
      type: 'page',
      name: t('settings.timeStatusColors.name'),
      desc: t('settings.timeStatusColors.desc'),
      items: [{
        name: t('settings.timeStatusColors.preview'),
        render: (setting) => {
          setting.settingEl.addClass('pm-time-style-setting')
          const { controlEl } = setting
          const tabs = controlEl.createDiv({ cls: 'pm-time-style-tabs', attr: {
            role: 'group', 'aria-label': t('settings.timeStatusColors.name')
          } })
          const buttons = timeStatuses.map((kind) => {
            const button = tabs.createEl('button', { attr: { type: 'button', 'aria-pressed': 'false' } })
            const dot = button.createSpan({ cls: 'pm-time-style-dot', attr: { 'aria-hidden': 'true' } })
            button.createSpan({ text: nameOf(kind) })
            button.addEventListener('click', () => select(kind))
            return { kind, button, dot }
          })
          controlEl.createDiv({ cls: 'pm-time-style-preview-label', text: t('settings.timeStatusColors.preview') })
          const preview = renderTimeStatusColorPreview(controlEl, this.plugin.settings.timeStatusColors)
          const fields = controlEl.createDiv('pm-time-color-options')
          const showPreview: typeof preview = (kind, colors) => {
            preview(kind, colors)
            for (const entry of buttons) {
              entry.dot.style.backgroundColor = resolveTimeStatusColors(colors, entry.kind).background
            }
          }
          const select = (kind: TimeStatus) => {
            for (const entry of buttons) entry.button.setAttribute('aria-pressed', String(entry.kind === kind))
            showPreview(kind, this.plugin.settings.timeStatusColors)
            fields.empty()
            this.renderTimeStatusFields(fields, kind, nameOf(kind), showPreview)
          }
          select('completion')
        }
      }]
    }
  }

  private renderTimeStatusFields(
    group: HTMLElement,
    kind: TimeStatus,
    name: string,
    showPreview: ReturnType<typeof renderTimeStatusColorPreview>
  ): void {
    const { settings } = this.plugin
    const backgroundRow = group.createDiv('pm-time-color-option')
    const fields = timeStatusColorParts.map((part) => {
      const label = t(`settings.timeStatusColors.${part}`)
      const isTint = part === 'capsuleBackground' || part === 'pickerBackground'
      const field = part === 'background' || isTint ? backgroundRow : group.createDiv('pm-time-color-option')
      if (!isTint) field.createSpan({ cls: 'pm-time-style-label', text: label })
      const controls = field.createDiv('pm-time-color-option-controls')
      if (isTint) {
        controls.addClass('pm-time-tint-control')
        controls.createSpan({ text: label })
      }
      const input = controls.createEl('input', {
        type: 'color',
        attr: { 'aria-label': `${name} · ${label}`, 'data-pm-time-status-color': kind, 'data-color-part': part }
      })
      const resetLabel = t('settings.timeStatusColors.reset', { field: label })
      const reset = controls.createEl('button', {
        cls: 'clickable-icon pm-time-color-reset',
        attr: { type: 'button', 'aria-label': resetLabel, title: resetLabel }
      })
      setIcon(reset, 'rotate-ccw')
      const showSaved = () => showPreview(kind, settings.timeStatusColors)
      input.addEventListener('focus', showSaved)
      input.addEventListener('blur', showSaved)
      input.addEventListener('input', () => {
        const palette = settings.timeStatusColors
        showPreview(kind, { ...palette, [kind]: { ...palette[kind], [part]: input.value } })
      })
      input.addEventListener('change', () => {
        void this.plugin.setTimeStatusStyle(part, kind, input.value)
        sync()
        showSaved()
      })
      reset.addEventListener('click', () => {
        void this.plugin.setTimeStatusStyle(part, kind, null)
        sync()
        showSaved()
        input.focus()
      })
      if (part === 'text' || part === 'symbol' || part === 'border') {
        const isBorder = part === 'border'
        const isText = part === 'text'
        const previewNumber = (key: 'textSize' | 'symbolSize' | 'textStrokeWidth' | 'symbolStrokeWidth' | 'borderWidth', value: number | undefined) => {
          const palette = settings.timeStatusColors
          showPreview(kind, { ...palette, [kind]: { ...palette[kind], [key]: value } })
        }
        if (!isBorder) {
          const sizeKey = isText ? 'textSize' : 'symbolSize'
          const { min, max } = timeStatusSizeRange
          const sizeLabel = t('settings.timeStatusColors.size')
          const sizing = field.createEl('label', { cls: 'pm-time-style-control' })
          sizing.createSpan({ text: sizeLabel })
          const size = sizing.createEl('input', {
            type: 'number',
            attr: { min: String(min), max: String(max), step: '1', 'aria-label': `${name} · ${label} · ${sizeLabel}` }
          })
          size.placeholder = '100'
          const readSize = () => size.value === '' ? null : size.valueAsNumber
          const syncSize = () => { size.value = String(settings.timeStatusColors[kind]?.[sizeKey] ?? '') }
          syncSize()
          size.addEventListener('focus', showSaved)
          size.addEventListener('input', () => {
            if (size.validity.valid) previewNumber(sizeKey, readSize() ?? undefined)
          })
          size.addEventListener('change', () => {
            if (size.validity.valid) void this.plugin.setTimeStatusStyle(sizeKey, kind, readSize())
            syncSize()
            showSaved()
          })
        }

        const key = isBorder ? 'borderWidth' : isText ? 'textStrokeWidth' : 'symbolStrokeWidth'
        const range = isBorder ? timeStatusBorderRange : isText ? timeStatusTextStrokeRange : timeStatusSymbolStrokeRange
        const legacyValue = () => {
          const appearance = settings.timeStatusColors[kind]
          if (isBorder) return undefined
          if (isText) return appearance?.textWeight === undefined ? undefined : legacyTextStroke(appearance.textWeight)
          if (appearance?.symbolWidth === undefined) return undefined
          return legacySymbolStroke(kind, appearance.symbolWidth, appearance.symbolSize)
        }
        const defaultPosition = () => {
          const appearance = settings.timeStatusColors[kind]
          if (isBorder) return appearance?.border ? 1 : 0
          if (isText) return 0
          return legacySymbolStroke(kind, undefined, appearance?.symbolSize)
        }
        const fieldLabel = t(isBorder ? 'settings.timeStatusColors.width' : isText ? 'settings.timeStatusColors.stroke' : 'settings.timeStatusColors.symbolWidth')
        const defaultLabel = t('settings.timeStatusColors.default')
        const wrapper = field.createDiv('pm-time-style-slider')
        wrapper.createSpan({ text: fieldLabel })
        const slider = wrapper.createEl('input', {
          type: 'range',
          attr: {
            min: String(range.min),
            max: String(range.max),
            step: String(range.step),
            'aria-label': `${name} · ${label} · ${fieldLabel}`
          }
        })
        const valueLabel = wrapper.createSpan({ cls: 'pm-time-style-slider-value', attr: { 'aria-hidden': 'true' } })
        const restoreLabel = t('settings.timeStatusColors.resetValue', { field: fieldLabel })
        const restore = wrapper.createEl('button', {
          cls: 'clickable-icon pm-time-style-slider-reset',
          attr: { type: 'button', 'aria-label': restoreLabel, title: restoreLabel }
        })
        setIcon(restore, 'rotate-ccw')
        const showValue = (value: number | undefined) => {
          const display = value === undefined
            ? defaultLabel
            : isBorder ? String(value) : `${Number(value.toFixed(2))} px`
          valueLabel.textContent = display
          slider.setAttribute('aria-valuetext', display)
        }
        const syncSlider = () => {
          const value = settings.timeStatusColors[kind]?.[key] ?? legacyValue()
          slider.value = String(value ?? defaultPosition())
          showValue(value)
          restore.hidden = value === undefined
        }
        syncSlider()
        slider.addEventListener('input', () => {
          showValue(slider.valueAsNumber)
          previewNumber(key, slider.valueAsNumber)
        })
        slider.addEventListener('change', () => {
          void this.plugin.setTimeStatusStyle(key, kind, slider.valueAsNumber)
          syncSlider()
          showSaved()
        })
        restore.addEventListener('click', () => {
          void this.plugin.setTimeStatusStyle(key, kind, null)
          syncSlider()
          showSaved()
          slider.focus()
        })
        if (isBorder) {
          wrapper.addClass('pm-time-border-width')
          input.addEventListener('change', syncSlider)
          reset.addEventListener('click', syncSlider)
        }
      }
      return { part, input, reset }
    })
    const sync = () => {
      const colors = resolveTimeStatusColors(settings.timeStatusColors, kind)
      const themeText = group.ownerDocument.body.classList.contains('theme-dark') ? '#ebebeb' : '#222222'
      for (const { part, input, reset } of fields) {
        const isTint = part === 'capsuleBackground' || part === 'pickerBackground'
        input.value = colors[part] ?? (isTint ? colors.background : themeText)
        reset.hidden = !settings.timeStatusColors[kind]?.[part]
        if (isTint) input.title = reset.hidden
          ? t('settings.timeStatusColors.inheritedBackground', { field: t(`settings.timeStatusColors.${part}`) })
          : ''
      }
    }
    sync()
  }

  private excludedFoldersPage(): SettingDefinitionPage {
    const folders = this.plugin.settings.excludedFolders
    return {
      type: 'page',
      name: t('settings.excludedFolders.name'),
      desc: t('settings.excludedFolders.desc'),
      displayValue: () => tn('settings.folderCount', this.plugin.settings.excludedFolders.length),
      items: [
        {
          type: 'list',
          heading: t('settings.excludedFolders.name'),
          emptyState: t('settings.excludedFolders.empty'),
          items: folders.map((folder, index) => ({
            name: folder || t('settings.excludedFolders.unnamed'),
            render: (setting: Setting) => {
              setting.setClass('pm-palette-row')
              setting.addText((text) =>
                text
                  .setPlaceholder(t('settings.excludedFolders.placeholder'))
                  .setValue(folder)
                  .onChange((value) => {
                    this.plugin.settings.excludedFolders[index] = value
                    this.persist()
                    this.rebuildIndex()
                  })
              )
            }
          })),
          onDelete: (index) => {
            folders.splice(index, 1)
            this.persist()
            this.plugin.index.build()
            this.update()
          },
          addItem: {
            name: t('settings.excludedFolders.add'),
            action: () => {
              folders.push('')
              this.persist()
              this.update()
            }
          }
        }
      ]
    }
  }

  private teamMembersPage(): SettingDefinitionPage {
    const members = this.plugin.settings.globalTeamMembers
    return {
      type: 'page',
      name: t('settings.teamMembers.name'),
      desc: t('settings.teamMembers.desc'),
      displayValue: () => tn('settings.personCount', this.plugin.settings.globalTeamMembers.length),
      items: [
        {
          name: t('settings.peopleFolder.name'),
          desc: t('settings.peopleFolder.desc'),
          aliases: ['people', 'person notes'],
          control: {
            type: 'folder',
            key: 'peopleFolder',
            defaultValue: 'People',
            placeholder: t('settings.peopleFolder.placeholder')
          }
        },
        {
          name: t('settings.teamMembersList.name'),
          desc: t('settings.teamMembersList.desc'),
          render: (setting: Setting) => {
            renderPersonPicker({
              container: setting.controlEl,
              plugin: this.plugin,
              sourcePath: '',
              addLabel: t('people.addMember'),
              selected: () => this.plugin.settings.globalTeamMembers,
              add: (value) => {
                members.push(value)
                this.persist()
              },
              remove: (value) => {
                const index = members.indexOf(value)
                if (index >= 0) members.splice(index, 1)
                this.persist()
              }
            })
          }
        }
      ]
    }
  }

  private persist(): void {
    void this.plugin.saveSettings()
    this.plugin.refreshViews()
  }

  private reorder<T>(items: T[], from: number, to: number): void {
    const [moved] = items.splice(from, 1)
    items.splice(to, 0, moved)
    this.persist()
    this.update()
  }

  private deleteEntry(field: 'status' | 'priority', index: number): void {
    const entries = field === 'status' ? this.plugin.settings.statuses : this.plugin.settings.priorities
    if (entries.length <= 1) {
      new Notice(t(field === 'status' ? 'settings.atLeastOneStatus' : 'settings.atLeastOnePriority'))
      return
    }
    const [removed] = entries.splice(index, 1)
    this.persist()
    this.update()
    void this.remapOrphanTasks(field, removed.id, removed.label)
  }

  private importFromTaskNotes(): void {
    const api = getTaskNotesApi(this.app)
    if (!api) {
      new Notice(t('settings.taskNotes.required'))
      return
    }
    const { added, updated } = importTaskNotesPalettes(api, this.plugin.settings)
    this.persist()
    this.update()
    new Notice(
      added || updated ? t('settings.taskNotes.imported', { added, updated }) : t('settings.taskNotes.alreadyMatch')
    )
  }

  private async remapOrphanTasks(field: 'status' | 'priority', deletedId: string, deletedLabel: string): Promise<void> {
    const configs = field === 'status' ? this.plugin.settings.statuses : this.plugin.settings.priorities
    if (configs.length === 0) return
    const fallback = configs[0]
    // Only projects the index says still use the deleted value are worth loading.
    const affected = this.plugin.index
      .projectRefs(true)
      .filter((ref) => this.plugin.index.taskRefs(ref.path).some((task) => task[field] === deletedId))
      .map((ref) => ref.path)
    const projects = await this.plugin.store.loadProjects(affected)
    let remapped = 0
    for (const project of projects) {
      // A project defining this status or priority itself is unaffected by a global delete.
      const own = field === 'status' ? project.config?.statuses : project.config?.priorities
      if (own?.some((entry) => entry.id === deletedId)) continue
      const ids = flattenTasks(project.tasks)
        .filter(({ task }) => task[field] === deletedId)
        .map(({ task }) => task.id)
      if (ids.length) {
        await this.plugin.store.updateTasks(project, ids, { [field]: fallback.id })
        remapped += ids.length
      }
    }
    if (remapped > 0) {
      new Notice(tn('settings.remappedTasks', remapped, { from: deletedLabel, to: fallback.label }))
    }
  }
}
