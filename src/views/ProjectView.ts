import { FloatingTask } from './FloatingTask'
import { experimentSections, headerEnhancerActive, insertExperiment } from '../experimentSections'
import { getFrontMatterInfo, ItemView, MarkdownView, Menu, Notice, Platform, Scope, setIcon, type TFile, WorkspaceLeaf } from 'obsidian'
import type PMPlugin from '#main'
import { addTabPageItems, PROJECT_OVERVIEW_ICON, refreshTabTitle } from '#ui/tab'
import {
  type GanttGranularity,
  type NonWorkingDays,
  type Project,
  type Task,
  type SavedView,
  type ResolvedProjectConfig,
  type SortRule,
  type GroupState,
  type TaskQuery,
  type ViewFields,
  type ViewMode,
  LINKED_ROW_PREFIX,
  flattenTasks,
  shownFields,
  withDefault,
  tidyFields,
  GANTT_GRANULARITIES,
  bestConditionToDrop,
  countActiveFilters,
  filterFieldLabel,
  isQueryActive,
  makeDefaultFilter,
  makeDefaultGroup,
  makeDefaultSort,
  sameValue,
  viewDifferences,
  makeId,
  matchesQuery,
  t,
  tn
} from '@dotpm/core'
import {
  personKeyer,
  ProjectScope,
  type ProjectRef,
  resolveScopePaths,
  scopeKey,
  type ScopeSpec
} from '#store'
import {
  boardCandidates,
  boardColumns,
  boardField,
  ChipButton,
  IconButton,
  clampZoom,
  MAX_ZOOM,
  MIN_ZOOM,
  openNonWorkingDaysPopover,
  Stepper,
  stepZoom,
  EmptyState,
  groupableFields,
  openFieldsPopover,
  openGroupPopover,
  type BoardColumn,
  FilterBar,
  openSavedViewsPopover,
  openSearchPopover,
  openSortPopover,
  renderFieldsPanel,
  renderFilterPanel,
  renderGroupPanel,
  renderGlyph,
  renderSortPanel,
  safeAsync,
  SearchBox,
  showMenuBelow,
  SplitButton,
  ViewHeader,
  type FieldsPopoverProps,
  type FilterSetup,
  type GroupPopoverProps,
  type PlatformMenu,
  type SearchBoxProps,
  type SheetTab,
  type SortPopoverProps,
  type TuneSheetProps,
  type SortField,
  type StepperProps,
  type TuneItem,
  SavedViewSlot,
  summarizeSort,
  syncSortButton,
  type SortSummary
} from '@dotpm/ui'
import type { SubView } from './SubView'
import { TableView } from './table/TableView'
import type { ExportViewState } from '../export/snapshot'
import { GanttView } from './gantt/GanttView'
import { ProjectTimelineView } from './gantt/ProjectTimelineView'
import { WorkHistoryView } from './gantt/WorkHistoryView'
import { KanbanView } from './KanbanView'
import { openTaskModal } from '#ui/ModalFactory'
import { openProjectContextMenu, type ProjectContextMenuOptions } from '#ui/ProjectContextMenu'
import { TaskDetailPanel } from './TaskDetailPanel'
import { TaskEditor } from '#modals/TaskEditor'
import { exportViewAsHtml } from '../export/exportView'
import { collapsedTaskIds, setAllCollapsed } from './collapse'
import { moveProjectRows, projectDropParent } from './projectHierarchy'
import type { TreeDrop } from './TreeRowDrag'

export const PM_PROJECT_VIEW_TYPE = 'pm-project'

interface ProjectViewState {
  scope?: ScopeSpec
  /** How a project view was addressed before scopes; still accepted from saved layouts. */
  filePath?: string
  anchor?: string
  viewMode?: ViewMode
  revealTaskId?: string
  [key: string]: unknown
}

const MODES: readonly ViewMode[] = ['table', 'timeline', 'gantt', 'kanban']
const TASK_DOUBLE_CLICK_WAIT = 250
const PROJECT_TREE_WIDTH = { min: 152, initial: 210, max: 520 }
const PROJECT_TREE_WIDTH_KEY = 'projectmaster-project-tree-width'
const PROJECT_TREE_ROOT_EXPANDED = 'projectmaster-project-tree-root-expanded'

interface ProjectTreePreferences {
  visible?: boolean
  width?: number
  branches?: Record<string, boolean>
}
const MODE_ICONS: Record<ViewMode, string> = { table: 'table', gantt: 'chart-gantt', timeline: 'history', kanban: 'kanban' }
const modeLabel = (mode: ViewMode): string => t(`views.${mode}`)
const granularityLabel = (granularity: GanttGranularity): string => t(`granularity.${granularity}`)

function ends(list: { label: string }[]): [string, string] | undefined {
  return list.length ? [list[0].label, list[list.length - 1].label] : undefined
}

const sortFields = (config?: ResolvedProjectConfig): SortField[] => [
  { id: 'title', label: t('columns.task') },
  { id: 'status', label: t('columns.status'), ends: config && ends(config.statuses) },
  { id: 'priority', label: t('columns.priority'), ends: config && ends(config.priorities) },
  { id: 'assignees', label: t('columns.assignees') },
  { id: 'due', label: t('columns.due') },
  { id: 'progress', label: t('columns.progress') }
]

/** One of a mode's own controls, as the options slot, the Tune list and the More menu draw it. */
interface ViewOption {
  id: 'today' | 'scale' | 'days' | 'collapse' | 'timeline-mode'
  icon: string
  label: string
  /** The current value: the Tune list's faint state, and the chip's text when `chip` is `value`. */
  value?: string
  /** How the options slot draws it: icon and label, the value with a chevron, or the icon alone. */
  chip: 'label' | 'value' | 'icon'
  run: (anchor: HTMLElement) => void
}

function specOf(state: ProjectViewState): ScopeSpec | null {
  if (state.scope?.kind === 'subtree') return { kind: 'project', path: state.scope.path }
  if (state.scope) return state.scope
  if (state.filePath) return { kind: 'project', path: state.filePath }
  return null
}

export class ProjectView extends ItemView {
  plugin: PMPlugin
  projectScope: ProjectScope | null = null
  private spec: ScopeSpec | null = null
  /** The project last shown on its own, which "This project" returns to from a wider scope. */
  private anchorPath: string | null = null
  currentView: ViewMode
  /** The saved filter plus the search text, which lives only as long as this view. */
  query: TaskQuery = { filter: makeDefaultFilter(), text: '' }
  activeSavedViewId: string | null = null
  sort: SortRule[] = makeDefaultSort()
  private tableManualOrder = true
  group: GroupState = makeDefaultGroup()
  fields: ViewFields = {}
  nonWorkingDays: NonWorkingDays = {}
  /** Percent of the scale's day width. Kept per device, not in the view. */
  zoom = 100
  granularity: GanttGranularity
  private subview: SubView | null = null
  private trackedTaskId?: string
  private trackedTaskProjectPath?: string
  private trackingStyle!: HTMLStyleElement
  private pendingTaskClick?: { control: Element; timer: number; activate: () => void }
  private editingGantt = false
  private headerMountEl!: HTMLElement
  private projectTreeEl!: HTMLElement
  private projectTreeContent!: HTMLElement
  private projectTreeResize!: HTMLElement
  private projectTreeToggle!: HTMLElement
  private projectTreeOpen = !Platform.isPhone
  private projectTreeKey: string | undefined
  private taskDetails?: TaskDetailPanel
  private floating?: FloatingTask
  private nativeTaskSplit?: { leaf: WorkspaceLeaf; file: TFile; taskId: string }
  private nativeTaskProperties?: { mount: HTMLElement; view: MarkdownView; file: TFile; editor: TaskEditor }
  private nativeTaskOpen = Promise.resolve()
  private nativeTaskRequest = 0
  private bodyEl!: HTMLElement
  private emptyEl!: HTMLElement
  private header: ViewHeader | null = null
  private filterBar: FilterBar | null = null
  private searchBox: SearchBox | null = null
  private queryBarOpen = false
  private viewSlot: SavedViewSlot | null = null
  private filterButton: ChipButton | null = null
  private sortButton: ChipButton | null = null
  private groupButton: ChipButton | null = null
  private fieldsButton: ChipButton | null = null
  private zoomStepper: Stepper | null = null
  private daysButton: ChipButton | null = null
  private keyScope: Scope
  private pendingRefresh: Promise<void> | null = null
  private initialized = false
  /** Set once the default view mode is applied, so reloads don't undo a mode switch. */
  private defaultViewAppliedFor: string | null = null
  /**
   * The paths the current load covers, claimed before it starts. Loading a project can
   * write to it, and that write comes back as an index change, so comparing against the
   * projects already in hand would reload on top of a load that has not finished.
   */
  private loadedPaths: string[] = []

  constructor(leaf: WorkspaceLeaf, plugin: PMPlugin) {
    super(leaf)
    this.plugin = plugin
    this.currentView = plugin.settings.defaultView
    this.granularity = plugin.settings.ganttGranularity
    this.navigation = true
    this.keyScope = new Scope(this.app.scope)
    this.scope = this.keyScope
    this.keyScope.register(['Mod'], 's', () => {
      if (!this.viewChanges().length) return true
      safeAsync(() => this.updateActiveView())()
      return false
    })
  }

  getViewType(): string {
    return PM_PROJECT_VIEW_TYPE
  }
  getDisplayText(): string {
    return this.projectScope?.label() ?? t('common.project')
  }

  /** The mode, filter, sort and scale a reader of an export starts from. */
  exportState(): ExportViewState {
    return {
      // HTML snapshots retain the existing schedule export for date-based views.
      mode: this.currentView === 'timeline' ? 'gantt' : this.currentView,
      filter: structuredClone(this.query.filter),
      sort: this.currentView === 'table' && this.tableManualOrder ? [] : structuredClone(this.sort),
      group: structuredClone(this.group),
      fields: structuredClone(this.fields),
      ganttGranularity: this.granularity,
      nonWorkingDays: structuredClone(this.nonWorkingDays)
    }
  }
  getIcon(): string {
    return 'chart-gantt'
  }

  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source)
    const scope = this.projectScope
    const primary = scope?.primary
    if (!scope || !primary) return
    if (!scope.isMulti) addTabPageItems(menu, this.plugin, this.leaf, primary.filePath, ['note', 'edit'])
    menu.addItem((item) =>
      item
        .setSection('action')
        .setTitle(t('commands.exportViewHtml'))
        .setIcon('file-output')
        .onClick(
          safeAsync(async () => {
            await exportViewAsHtml(this.plugin, this)
          })
        )
    )
  }

  /** The project a command should act on: the only one, or the group's primary. */
  get project(): Project | null {
    return this.projectScope?.primary ?? null
  }

  async setState(state: ProjectViewState, result: import('obsidian').ViewStateResult): Promise<void> {
    const spec = specOf(state)
    if (typeof state.anchor === 'string') this.anchorPath = state.anchor
    if (spec && (!this.spec || scopeKey(this.spec) !== scopeKey(spec))) {
      if (result && this.spec) result.history = true
      this.editingGantt = false
      this.spec = spec
      const mode = state.viewMode
      await this.loadScope(mode && MODES.includes(mode) ? mode : undefined,
        typeof state.revealTaskId === 'string' ? state.revealTaskId : undefined)
    }
    await super.setState(state, result)
  }

  getState(): ProjectViewState {
    return {
      scope: this.spec ?? undefined,
      filePath: this.projectScope?.primary?.filePath,
      anchor: this.anchorPath ?? undefined,
      viewMode: this.currentView
    }
  }

  onOpen(): Promise<void> {
    // Setup only. setState is the sole loader; this just guarantees the scaffold and
    // listeners exist for hosts that open the view without it.
    this.ensureInitialized()
    return Promise.resolve()
  }

  async onClose(): Promise<void> {
    this.takePendingTaskClick()
    this.nativeTaskRequest++
    if (this.floating) await this.closeOwnedFloat()
    this.dropFloat()
    await this.unmountNativeTaskProperties()
    await this.taskDetails?.close(false)
    this.subview?.destroy?.()
    this.subview = null
    this.header?.destroy()
    this.header = null
    return Promise.resolve()
  }

  // Pane Relief and Hover Editor restore a deferred leaf via setState without ever
  // calling onOpen, so the one-time setup runs from whichever fires first.
  private ensureInitialized(): void {
    if (this.initialized) return
    this.initialized = true

    this.containerEl.addClass('pm-view')
    const root = this.contentEl
    root.empty()
    root.addClass('pm-root')
    this.headerMountEl = root.createDiv('pm-vh-mount')
    const layout = root.createDiv('pm-project-task-layout').createDiv('pm-project-task-split')
    this.projectTreeEl = layout.createEl('nav', {
      cls: 'pm-project-tree',
      attr: { 'aria-label': t('header.projectTree') }
    })
    this.projectTreeEl.hidden = true
    const treeHeading = this.projectTreeEl.createDiv('pm-project-tree-heading')
    const treeToggle = new IconButton(treeHeading)
      .setIcon('panel-left')
      .setTooltip(t('header.projectTree'))
      .onClick(() => {
        this.projectTreeOpen = !this.projectTreeOpen
        this.saveProjectTreePreferences({ visible: this.projectTreeOpen })
        this.syncProjectTree()
      })
    this.projectTreeToggle = treeToggle.el
    this.projectTreeToggle.addClass('pm-project-tree-toggle')
    this.projectTreeToggle.setAttribute('aria-label', t('header.projectTree'))
    this.projectTreeToggle.setAttribute('aria-expanded', 'false')
    treeHeading.createSpan({ cls: 'pm-project-tree-label', text: t('header.projectTree') })
    this.projectTreeContent = this.projectTreeEl.createDiv('pm-project-tree-content')
    this.projectTreeContent.hidden = true
    const treeWindow = this.projectTreeEl.ownerDocument.defaultView
    if (treeWindow) {
      const syncGuidePixel = () =>
        this.projectTreeEl.style.setProperty('--pm-project-tree-device-pixel', `${1 / treeWindow.devicePixelRatio}px`)
      syncGuidePixel()
      this.registerDomEvent(treeWindow, 'resize', syncGuidePixel)
    }
    this.attachProjectTreeResize(layout)
    const content = layout.createDiv('pm-project-task-main')
    this.bodyEl = content.createDiv('pm-content')
    this.bodyEl.id = 'pm-project-tasks-' + crypto.randomUUID()
    this.trackingStyle = root.createEl('style')
    this.registerDomEvent(this.bodyEl, 'click', (event) => this.handleTaskClick(event), { capture: true })
    this.registerDomEvent(this.bodyEl, 'dblclick', (event) => this.handleTaskDoubleClick(event), { capture: true })
    this.emptyEl = content.createDiv('pm-filter-empty pm-hidden')
    this.taskDetails = new TaskDetailPanel(layout, this.plugin, this.keyScope)
    this.registerEvent(this.app.workspace.on('quit', tasks => {
      if (this.floating) tasks.add(() => this.closeOwnedFloat())
    }))
    this.registerEvent(this.app.workspace.on('layout-change', () => {
      const properties = this.nativeTaskProperties
      if (!properties) return
      if (properties.view.file !== properties.file ||
          !this.app.workspace.getLeavesOfType('markdown').includes(properties.view.leaf)) {
        this.dropFloat()
        void this.unmountNativeTaskProperties(true)
      } else if (this.floating && (properties.view.leaf.getViewState().pinned ||
        !this.floating.update(properties.view.containerEl, undefined))) {
        this.dropFloat()
      }
    }))
    this.registerDomEvent(content, 'click', (event) => {
      const target = event.target
      const currentRow = this.taskDetails?.sideRowId
      if (!(this.subview instanceof TableView) || event.defaultPrevented || event.button !== 0 ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          !(target instanceof Element)) return
      if (target.closest('button, a, input, select, textarea, label, [role="button"], [contenteditable], .clickable-icon, .pm-task-title-text, .pm-chip--interactive')) return

      const row = target.closest<HTMLTableRowElement>('tr')
      const blank = target === content || target === this.bodyEl || target.matches('.pm-table-wrapper') ||
        row?.matches('.pm-table-spacer, .pm-table-add-row')
      const native = this.nativeTaskSplit
      if (['native-split', 'floating'].includes(this.plugin.settings.taskEditorSurface) &&
          native && this.app.workspace.getLeavesOfType('markdown').includes(native.leaf) &&
          native.leaf.getViewState().state?.file === native.file.path) {
        if (blank || (this.floating && row?.dataset.pmFoldRow === native.taskId)) {
          this.takePendingTaskClick()
          this.closeNativeTaskDetails()
        } else if (row?.dataset.pmFoldRow && row.dataset.pmFoldRow !== native.taskId) {
          row.querySelector<HTMLElement>('.pm-task-title-text')?.click()
        }
        return
      }
      if (currentRow && (blank ||
          (row?.classList.contains('pm-table-row') && row.dataset.pmFoldRow === currentRow))) {
        void this.taskDetails?.close()
      }
    })

    this.register(
      this.plugin.store.onProjectChanged((path) => {
        if (this.scopeDependsOn(path)) this.redraw()
      })
    )
    this.register(this.plugin.index.onNoteColorChange(() => this.redraw()))
    // A scope changes when a project joins or leaves it, which for a single-project scope
    // includes the project appearing once the index has caught up with the vault.
    this.register(
      this.plugin.index.onChange(() => {
        if (!this.spec) return
        const paths = resolveScopePaths(this.spec, this.plugin.index)
        const current = this.loadedPaths
        if (paths.length !== current.length || paths.some((path, i) => path !== current[i])) {
          void this.loadScope()
        } else {
          this.renderProjectTree()
          if (this.subview instanceof WorkHistoryView || this.subview instanceof ProjectTimelineView) {
            void this.refreshProject()
          }
        }
      })
    )
  }

  private scopeDependsOn(path: string): boolean {
    const projects = this.projectScope?.projects
    if (!projects) return false
    return projects.some(
      (project) =>
        project.filePath === path || this.plugin.index.ancestorRefs(project.filePath).some((ref) => ref.path === path)
    )
  }

  /**
   * Something outside the DOM changed: a project in scope, or a setting that decides how
   * it is drawn. The store keeps one instance per file, so the projects are already
   * current and only the DOM needs catching up.
   */
  redraw(): void {
    if (!this.projectScope || !this.spec) return
    if (!this.projectScope.primary) {
      this.renderEmptyScope()
      return
    }
    // A settings edit may have changed a palette, which the scope has resolved and kept.
    this.projectScope.invalidate()
    refreshTabTitle(this.leaf)
    this.renderProjectTree()
    // Rebuilding the header would drop the caret out of the search box.
    if (this.headerMountEl.contains(activeDocument.activeElement)) this.syncHeader()
    else this.renderHeader()
    void this.refreshProject()
  }

  private async loadScope(viewMode?: ViewMode, revealTaskId?: string): Promise<void> {
    this.ensureInitialized()
    const spec = this.spec
    if (!spec) return
    await this.taskDetails?.close()
    if (this.spec !== spec) return
    if (spec.kind === 'project') this.anchorPath = spec.path
    const paths = resolveScopePaths(spec, this.plugin.index)
    this.loadedPaths = paths
    const projects = await this.plugin.store.loadProjects(paths)
    if (this.spec !== spec) return
    this.projectScope = new ProjectScope(spec, projects, this.plugin.store)
    const revealTask = !!revealTaskId && !!this.projectScope.projectOf(revealTaskId)
    if (revealTask) this.trackTask(revealTaskId)
    else if (this.trackedTaskId && !this.projectScope.projectOf(this.trackedTaskId)) this.trackTask(undefined)
    if (!this.projectScope.primary) {
      this.renderEmptyScope()
      return
    }
    const enteringScope = this.defaultViewAppliedFor !== this.projectScope.key
    if (enteringScope) {
      this.defaultViewAppliedFor = this.projectScope.key
      this.editingGantt = false
      this.currentView = this.projectScope.config.defaultView
    }
    this.loadFilterFromSettings()
    if (viewMode) {
      this.currentView = viewMode
      if (revealTask) this.rememberProjectTimeView(viewMode)
    } else if (enteringScope) {
      const key = this.projectTimeViewKey()
      const remembered = key ? this.app.loadLocalStorage(key) : null
      if (MODES.includes(remembered)) this.currentView = remembered
    }
    this.zoom = clampZoom(Number(this.app.loadLocalStorage(this.zoomKey())) || 100)
    this.queryBarOpen = countActiveFilters(this.query.filter) > 0
    refreshTabTitle(this.leaf)
    this.renderProjectTree()
    this.renderHeader()
    this.renderCurrentView(revealTask)
  }

  /** Let Obsidian capture the old scope before loading the next project. */
  private async navigateProjectTree(scope: ScopeSpec, viewMode?: ViewMode, revealTaskId?: string): Promise<void> {
    await this.leaf.setViewState({
      type: PM_PROJECT_VIEW_TYPE,
      state: { scope, anchor: this.anchorPath ?? undefined, viewMode, revealTaskId }
    })
  }

  private loadFilterFromSettings(): void {
    const saved = this.projectScope ? this.plugin.settings.projectFilters[this.projectScope.key] : undefined
    this.tableManualOrder = saved?.tableManualOrder !== false
    if (saved) {
      this.query.filter = saved.filter
      this.activeSavedViewId = saved.activeSavedViewId
      this.sort = saved.sort
      this.group = saved.group
      this.fields = saved.fields
      this.granularity = saved.ganttGranularity
      this.nonWorkingDays = saved.nonWorkingDays
      return
    }
    this.query.filter = makeDefaultFilter()
    this.activeSavedViewId = null
    this.sort = makeDefaultSort()
    this.group = makeDefaultGroup()
    this.fields = structuredClone(this.plugin.settings.defaultFields)
    this.nonWorkingDays = {}
    this.granularity = this.plugin.settings.ganttGranularity
    // A scope seen for the first time opens with its starred view, and keeps it from then on.
    const starred = this.savedViews().find((view) => view.isDefault)
    if (starred) {
      this.applySavedView(starred)
      void this.persistFilter()
    }
  }

  private applySavedView(view: SavedView): void {
    this.query.filter = structuredClone(view.filter)
    this.activeSavedViewId = view.id
    this.sort = structuredClone(view.sort)
    if (view.group) this.group = structuredClone(view.group)
    if (view.fields) this.fields = structuredClone(view.fields)
    if (view.ganttGranularity) this.granularity = view.ganttGranularity
    if (view.nonWorkingDays) this.nonWorkingDays = structuredClone(view.nonWorkingDays)
    if (view.viewMode) this.currentView = view.viewMode
  }

  private activeView(): SavedView | undefined {
    return this.savedViews().find((view) => view.id === this.activeSavedViewId)
  }

  /** What differs from the active saved view, as the reader would name it. */
  private viewChanges(): string[] {
    const active = this.activeView()
    if (!active) return []
    const labels = {
      filter: t('header.changedFilter'),
      sort: t('header.changedSort'),
      group: t('header.changedGroup'),
      fields: t('header.changedFields'),
      mode: t('header.mode'),
      scale: t('header.scale'),
      days: t('header.changedDays')
    }
    const state = {
      filter: this.query.filter,
      sort: this.sort,
      group: this.group,
      fields: this.fields,
      mode: this.currentView,
      granularity: this.granularity,
      nonWorkingDays: this.nonWorkingDays
    }
    return viewDifferences(active, state).map((part) => labels[part])
  }

  private async persistFilter(): Promise<void> {
    if (!this.projectScope) return
    this.plugin.settings.projectFilters[this.projectScope.key] = {
      filter: this.query.filter,
      activeSavedViewId: this.activeSavedViewId,
      sort: this.sort,
      tableManualOrder: this.tableManualOrder,
      group: this.group,
      fields: this.fields,
      ganttGranularity: this.granularity,
      nonWorkingDays: this.nonWorkingDays
    }
    await this.plugin.saveSettings()
  }

  /** One project owns its saved views; a group of them has no file to keep them in. */
  private savedViews(): SavedView[] {
    if (!this.projectScope) return []
    if (this.projectScope.spec.kind === 'project') return this.projectScope.primary?.savedViews ?? []
    return this.plugin.settings.scopeViews[this.projectScope.key] ?? []
  }

  private async persistSavedViews(views: SavedView[]): Promise<void> {
    if (!this.projectScope) return
    const primary = this.projectScope.primary
    if (this.projectScope.spec.kind === 'project' && primary) {
      primary.savedViews = views
      await this.plugin.store.saveProject(primary)
      return
    }
    this.plugin.settings.scopeViews[this.projectScope.key] = views
    await this.plugin.saveSettings()
  }

  private renderEmptyScope(): void {
    this.projectTreeKey = undefined
    this.projectTreeContent.empty()
    this.syncProjectTree()
    this.header?.destroy()
    this.header = null
    this.filterBar = null
    this.headerMountEl.empty()
    this.bodyEl.empty()
    this.bodyEl.removeClass('pm-hidden')
    this.emptyEl.addClass('pm-hidden')
    const msg = this.bodyEl.createDiv('pm-empty-state')
    msg.createEl('h3', { text: t('projectView.nothingToShow') })
    msg.createEl('p', { text: t('projectView.missing') })
  }

  private renderHeader(): void {
    const scope = this.projectScope
    const primary = scope?.primary
    if (!scope || !primary) return
    this.header?.destroy()
    const header = new ViewHeader(this.headerMountEl)
    header.el.addClass('pm-vh--project-modes')
    this.header = header
    this.renderContextSlot(header.context, scope, primary)
    this.renderModeSwitcher(header.context)
    this.renderViewSlot(header.view)
    this.renderQuerySlot(header.query)
    this.renderOptionsSlot(header.options, scope)
    this.renderActionsSlot(header.actions)
    header
      .setTuneItems(() => this.tuneItems())
      .setTuneSheet(() => this.tuneSheet())
      .setMoreMenu((menu, anchor) => this.fillMoreMenu(menu, anchor))
    this.renderFilterBar()
    this.syncHeader()
  }

  /** Brings the parts that follow the filter, sort and task counts up to date without rebuilding them. */
  private syncHeader(): void {
    const active = this.activeView()
    const counts = this.taskCounts()
    this.viewSlot?.sync({
      name: active?.name ?? t('header.allTasks'),
      saved: !!active,
      dirty: this.viewChanges().length > 0,
      count: this.countLabel(counts)
    })
    this.filterBar?.setSummary(t('header.shownSummary', { shown: counts.shown, total: counts.total }))
    this.syncFilterEmpty(counts)
    const filters = countActiveFilters(this.query.filter)
    this.filterButton?.setBadge(filters).setActive(filters > 0)
    this.searchBox?.setValue(this.query.text)
    this.header?.tune.setBadge(filters).setActive(isQueryActive(this.query))
    if (this.groupButton) {
      const label = this.groupSummary()
      const hidden = this.boardColumnsNow().filter((column) => column.hidden).length
      this.groupButton
        .setLabel(label || t('header.group'))
        .setDetail(hidden ? tn('header.hiddenCount', hidden) : '')
        .setActive(!!label)
    }
    if (this.fieldsButton) {
      const hidden = this.hiddenFieldCount()
      this.fieldsButton
        .setDetail(hidden ? tn('header.hiddenCount', hidden) : '')
        .setActive(this.fields[this.currentView] !== undefined)
    }
    this.zoomStepper?.setValue(`${this.zoom}%`, this.zoom <= MIN_ZOOM, this.zoom >= MAX_ZOOM)
    this.daysButton?.setActive(!!this.nonWorkingDays.weekends || !!this.nonWorkingDays.holidays)
    if (this.sortButton) {
      const manual = this.currentView === 'table' && this.tableManualOrder
      syncSortButton(this.sortButton, manual ? undefined : this.sortSummary())
      this.sortButton.setDetail(manual ? t('header.manualOrder') : '')
    }
    this.header?.fit()
  }

  /** Replaces a body the filter has emptied with a way back: the one condition that frees the most tasks. */
  private syncFilterEmpty(counts: { shown: number; total: number }): void {
    const scope = this.projectScope
    const emptied = !this.usesOverviewLayout && !!scope && isQueryActive(this.query) && counts.shown === 0 && counts.total > 0
    this.emptyEl.empty()
    this.emptyEl.toggleClass('pm-hidden', !emptied)
    this.bodyEl.toggleClass('pm-hidden', emptied)
    if (!scope || !emptied) return
    const state = new EmptyState(this.emptyEl).setIcon('search-x')
    const { conditions } = this.query.filter
    if (!conditions.length) {
      state.setTitle(t('filter.noSearchMatch', { text: this.query.text.trim() }))
      return
    }
    const ctx = scope.filterContext(personKeyer(this.plugin.app))
    const tasks = flattenTasks(scope.tasks()).map((flat) => flat.task)
    const best = bestConditionToDrop(tasks, this.query, ctx)
    const apply = (): void => {
      this.handleFilterMutation()
      this.renderFilterBar()
    }
    state.setTitle(t('filter.emptyTitle'))
    if (best) {
      const label = filterFieldLabel(conditions[best.index].field, ctx.customFields)
      state
        .setBody(tn('filter.emptySuggest', best.shown, { label }))
        .setAction(t('filter.removeNamed', { label }), () => {
          conditions.splice(best.index, 1)
          apply()
        })
    } else {
      state.setBody(t('filter.emptyNone'))
    }
    state.addSecondaryAction(t('filter.clearAllFilters'), () => {
      this.query.filter.conditions = []
      apply()
    })
  }

  /** The tasks shown, and how many projects they come from when there are several. */
  private countLabel(counts: { shown: number; total: number }): string {
    const tasks = isQueryActive(this.query)
      ? t('header.shownOf', { shown: counts.shown, total: counts.total })
      : tn('header.taskCount', counts.total)
    const scope = this.projectScope
    if (!scope?.isMulti) return tasks
    return t('header.scopeCount', { projects: tn('scope.projectCount', scope.projects.length), tasks })
  }

  private taskCounts(): { shown: number; total: number } {
    const scope = this.projectScope
    if (!scope) return { shown: 0, total: 0 }
    const ctx = scope.filterContext(personKeyer(this.plugin.app))
    const all = flattenTasks(scope.tasks())
    const total = all.filter((flat) => this.query.filter.showArchived || !flat.task.archived).length
    const shown = all.filter((flat) => matchesQuery(flat.task, this.query, ctx)).length
    return { shown, total }
  }

  private renderContextSlot(parent: HTMLElement, scope: ProjectScope, primary: Project): void {
    new IconButton(parent)
      .setIcon('arrow-left')
      .setTooltip(t('project.backToDashboard'))
      .onClick(safeAsync(() => this.plugin.router.openDashboard(this.leaf)))
    if (!scope.isMulti && !Platform.isPhone) {
      new ChipButton(parent)
        .setIcon(PROJECT_OVERVIEW_ICON)
        .setLabel(t('views.overview'))
        .setVariant('flat')
        .onClick(safeAsync(() => this.plugin.router.openProjectOverview(primary.filePath, this.leaf)))
    }
  }

  private renderModeSwitcher(context: HTMLElement): void {
    const strip = context.ownerDocument.createElement('div')
    strip.className = 'pm-project-mode-switcher'
    strip.setAttribute('role', 'group')
    strip.setAttribute('aria-label', t('header.mode'))
    context.after(strip)
    const select = (mode: ViewMode, focus: boolean) => {
      this.switchMode(mode)
      if (focus) this.headerMountEl.querySelector<HTMLButtonElement>(`.pm-project-mode-switcher [data-view-mode="${mode}"]`)
        ?.focus({ preventScroll: true })
    }
    for (const [index, mode] of MODES.entries()) {
      const button = strip.createEl('button', {
        attr: { type: 'button', 'data-view-mode': mode, 'aria-pressed': String(mode === this.currentView) }
      })
      const icon = button.createSpan({ attr: { 'aria-hidden': 'true' } })
      setIcon(icon, MODE_ICONS[mode])
      button.createSpan({ text: modeLabel(mode) })
      button.onclick = () => select(mode, button.ownerDocument.activeElement === button)
      button.onkeydown = (event) => {
        const next = {
          ArrowLeft: (index + MODES.length - 1) % MODES.length,
          ArrowRight: (index + 1) % MODES.length,
          Home: 0,
          End: MODES.length - 1
        }[event.key]
        if (next === undefined) return
        event.preventDefault()
        event.stopPropagation()
        select(MODES[next], true)
      }
    }
  }

  private projectTimeViewKey(): string | undefined {
    const scope = this.projectScope
    if (scope?.spec.kind === 'vault') return 'projectmaster-project-time-view:vault'
    if (scope?.spec.kind !== 'project' && scope?.spec.kind !== 'subtree') return
    const id = scope.primary?.id
    return id ? `projectmaster-project-time-view:${id}` : undefined
  }

  private rememberProjectTimeView(mode: ViewMode): void {
    const key = this.projectTimeViewKey()
    if (key) this.app.saveLocalStorage(key, mode)
  }

  private switchMode(mode: ViewMode): void {
    if (mode === this.currentView) return
    const taskId = this.trackedTaskId
    const scope = this.projectScope
    if (this.currentView === 'timeline' && scope && taskId && !scope.projectOf(taskId)) {
      const owner = this.plugin.index.task(taskId)?.projectPath ?? this.trackedTaskProjectPath
      if (owner && this.plugin.index.projectRef(owner)) {
        void safeAsync(() => this.navigateProjectTree({ kind: 'project', path: owner }, mode, taskId))()
        return
      }
    }
    this.rememberProjectTimeView(mode)
    this.editingGantt = false
    this.currentView = mode
    this.app.workspace.requestSaveLayout()
    void this.taskDetails?.close()
    this.renderHeader()
    this.renderCurrentView(true)
  }

  private taskClickTarget(event: MouseEvent) {
    const target = event.target
    if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !(target instanceof Element)) return
    const entry = target.closest<HTMLElement>('[data-task-id]')
    const taskId = entry?.dataset.taskId
    if (!entry || !taskId) return
    const control = target.closest('.pm-task-title-text, .pm-wh-detail-trigger, .pm-tl-row-button, .pm-gantt-label-title, [data-pm-gantt-open]') ??
      (entry.matches('.pm-kanban-card') && !target.closest('button, a, .pm-chip--interactive') ? entry : null)
    return control ? { target, control, taskId, projectPath: entry.dataset.taskProjectPath } : undefined
  }

  private takePendingTaskClick() {
    const pending = this.pendingTaskClick
    if (pending) this.bodyEl.win.clearTimeout(pending.timer)
    this.pendingTaskClick = undefined
    return pending
  }

  private handleTaskClick(event: MouseEvent): void {
    // Keyboard activation and the replayed single click keep their original behavior.
    if (event.detail === 0) return
    const hit = this.taskClickTarget(event)
    if (!hit) return
    // Switching an open side-by-side preview keeps the title in place for a double click.
    if (event.detail === 1 && hit.control.matches('.pm-wh-detail-trigger[aria-expanded="false"]')) {
      const layout = hit.control.closest<HTMLElement>('.pm-wh-layout')
      const divider = layout?.querySelector('.pm-wh-detail-resize')
      if (divider && this.bodyEl.win.getComputedStyle(divider).display !== 'none') {
        this.takePendingTaskClick()?.activate()
        return
      }
    }
    event.preventDefault()
    event.stopPropagation()
    if (event.detail > 1 && this.pendingTaskClick?.control === hit.control) return
    if (event.detail > 1 && !this.pendingTaskClick) return

    this.takePendingTaskClick()?.activate()
    const activate = () => {
      if (!this.bodyEl.contains(hit.target)) return
      hit.target.dispatchEvent(new MouseEvent('click', {
        bubbles: true, cancelable: true, button: event.button,
        clientX: event.clientX, clientY: event.clientY
      }))
    }
    const timer = this.bodyEl.win.setTimeout(() => this.takePendingTaskClick()?.activate(), TASK_DOUBLE_CLICK_WAIT)
    this.pendingTaskClick = { control: hit.control, timer, activate }
  }

  private handleTaskDoubleClick(event: MouseEvent): void {
    const hit = this.taskClickTarget(event)
    if (!hit) return
    event.preventDefault()
    event.stopPropagation()
    this.trackTask(hit.taskId, hit.projectPath)
    const pending = this.takePendingTaskClick()
    if (pending?.control !== hit.control) {
      pending?.activate()
      return
    }
    const alreadyOpen = hit.control.matches('[aria-expanded="true"].pm-wh-detail-trigger') ||
      (this.subview instanceof TableView && this.taskDetails?.sideRowId === hit.taskId)
    if (!alreadyOpen) pending.activate()
  }

  private trackTask(taskId: string | undefined, projectPath?: string): void {
    if (projectPath || this.trackedTaskId !== taskId) this.trackedTaskProjectPath = projectPath
    if (this.trackedTaskId === taskId) return
    this.trackedTaskId = taskId
    if (!taskId) {
      this.trackingStyle.textContent = ''
      return
    }

    const root = '#' + CSS.escape(this.bodyEl.id)
    const task = `[data-task-id="${CSS.escape(taskId)}"]`
    this.trackingStyle.textContent = `
      ${root} :is(.pm-table-row, .pm-kanban-card, .pm-tl-task, .pm-gantt-label-row)${task} {
        background-color: color-mix(in srgb, var(--interactive-accent) 13%, var(--background-primary));
        box-shadow: inset 3px 0 var(--interactive-accent);
      }
    `
  }

  private syncProjectTree(): void {
    const hasProjects = this.projectTreeContent.childElementCount > 0
    const expanded = hasProjects && this.projectTreeOpen
    this.projectTreeEl.hidden = !hasProjects
    this.projectTreeEl.toggleClass('pm-project-tree--collapsed', !expanded)
    this.projectTreeContent.hidden = !expanded
    this.projectTreeResize.hidden = !expanded
    this.projectTreeToggle.setAttribute('aria-expanded', String(expanded))
  }

  private projectTreePreferences(key = this.projectTreeKey): ProjectTreePreferences {
    return key ? ((this.app.loadLocalStorage(key) as ProjectTreePreferences | null) ?? {}) : {}
  }

  private saveProjectTreePreferences(changes: ProjectTreePreferences, key = this.projectTreeKey): void {
    if (key) {
      const saved = this.projectTreePreferences(key)
      const preferences = {
        ...saved,
        ...changes,
        branches: { ...saved.branches, ...changes.branches }
      }
        this.app.saveLocalStorage(key, preferences)
    }
  }

  private savedProjectTreeWidth(): number {
    const shared: unknown = this.app.loadLocalStorage(PROJECT_TREE_WIDTH_KEY)
    if (typeof shared === 'number' && Number.isFinite(shared)) return shared
    const legacy = this.projectTreePreferences().width
    const width = typeof legacy === 'number' && Number.isFinite(legacy) ? legacy : PROJECT_TREE_WIDTH.initial
    this.app.saveLocalStorage(PROJECT_TREE_WIDTH_KEY, width)
    return width
  }

  private saveProjectTreeWidth(width: number): void {
    this.setProjectTreeWidth(width)
    this.app.saveLocalStorage(PROJECT_TREE_WIDTH_KEY, width)
  }

  private setProjectTreeWidth(width: number): void {
    const { min, max } = PROJECT_TREE_WIDTH
    const value = Number.isFinite(width) ? Math.min(max, Math.max(min, Math.round(width))) : PROJECT_TREE_WIDTH.initial
    this.projectTreeEl.style.setProperty('--pm-project-tree-width', `${value}px`)
    this.projectTreeResize.setAttribute('aria-valuenow', String(value))
  }

  private attachProjectTreeResize(layout: HTMLElement): void {
    const { min, max } = PROJECT_TREE_WIDTH
    const handle = layout.createDiv({
      cls: 'pm-project-tree-resize',
      attr: {
        role: 'separator',
        tabindex: '0',
        'aria-orientation': 'vertical',
        'aria-label': t('header.resizeProjectTree'),
        title: t('header.resetProjectTreeWidth'),
        'aria-valuemin': String(min),
        'aria-valuemax': String(max)
      }
    })
    this.projectTreeResize = handle
    handle.hidden = true
    let drag: { id: number; x: number; width: number; key: string | undefined } | undefined
    const direction = () => (getComputedStyle(layout).direction === 'rtl' ? -1 : 1)
    const limit = (width: number) =>
      Math.round(Math.min(max, Math.max(min, Math.min(width, layout.clientWidth * 0.55))))
    const currentWidth = () => this.projectTreeEl.getBoundingClientRect().width
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || drag) return
      handle.setPointerCapture(event.pointerId)
      drag = { id: event.pointerId, x: event.clientX, width: currentWidth(), key: this.projectTreeKey }
      event.preventDefault()
    })
    handle.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.id || drag.key !== this.projectTreeKey) return
      this.setProjectTreeWidth(limit(drag.width + (event.clientX - drag.x) * direction()))
    })
    handle.addEventListener('pointerup', (event) => {
      if (!drag || event.pointerId !== drag.id) return
      const start = drag
      drag = undefined
      if (start.key !== this.projectTreeKey) return
      if (event.clientX === start.x) {
        this.setProjectTreeWidth(this.savedProjectTreeWidth())
        return
      }
      const width = limit(start.width + (event.clientX - start.x) * direction())
      this.saveProjectTreeWidth(width)
    })
    handle.addEventListener('lostpointercapture', () => {
      if (!drag) return
      drag = undefined
      this.setProjectTreeWidth(this.savedProjectTreeWidth())
    })
    handle.addEventListener('dblclick', (event) => {
      if (event.button !== 0 || drag || !this.projectTreeKey) return
      this.saveProjectTreeWidth(PROJECT_TREE_WIDTH.initial)
    })
    handle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      event.preventDefault()
      const width = limit(currentWidth() + (event.key === 'ArrowLeft' ? -16 : 16) * direction())
      this.saveProjectTreeWidth(width)
    })
  }

  renderProjectTree(): void {
    const nav = this.projectTreeContent
    if (!nav) return
    const focused = nav.ownerDocument.activeElement
    const restoreFocus = nav.contains(focused)
    const spec = this.projectScope?.spec
    const index = this.plugin.index
    const primary = this.projectScope?.primary
    const anchor = spec?.kind === 'project' ? spec.path : this.anchorPath
    const active = (anchor ? index.projectRef(anchor) : undefined) ?? (primary && index.projectRef(primary.filePath))
    const scrollTop = nav.scrollTop
    const allSelected = spec?.kind === 'vault'
    nav.empty()
    if (active) {
      const ancestors = index.ancestorRefs(active.path)
      const root = ancestors[0] ?? active
      const includeArchived = this.plugin.settings.showArchivedProjects || index.isArchived(active.path)
      const key = `dotpm-project-tree:${root.id}`
      if (this.projectTreeKey !== key) {
        this.projectTreeKey = key
        const preferences = this.projectTreePreferences()
        this.projectTreeOpen = preferences.visible ?? !Platform.isPhone
        this.setProjectTreeWidth(this.savedProjectTreeWidth())
      }
      const { branches } = this.projectTreePreferences()
      const defaultExpanded = new Set([active.id, ...ancestors.map((ref) => ref.id)])
      const roots = index.orderedProjectRefs(index.rootRefs(includeArchived))
      const selectProject = async (ref: ProjectRef): Promise<void> => {
        const lineage = index.ancestorRefs(ref.path)
        const parent = lineage.at(-1)
        const peers = parent ? index.childRefs(parent.path, includeArchived) : roots
        const branches = Object.fromEntries([
          ...peers.map((peer) => [peer.id, false] as const),
          ...[...lineage, ref].map((branch) => [branch.id, true] as const)
        ])
        this.saveProjectTreePreferences({ branches }, `dotpm-project-tree:${(lineage[0] ?? ref).id}`)
        if (Platform.isPhone) this.projectTreeOpen = false
        if (spec?.kind === 'project' && ref.path === spec.path) this.renderProjectTree()
        else await this.navigateProjectTree({ kind: 'project', path: ref.path })
      }
      const list = nav.createEl('ul')
      const allItem = list.createEl('li', { cls: 'pm-project-tree-root' })
      const allRow = allItem.createDiv('pm-project-tree-row')
      const rootFold = allRow.createEl('button', {
        cls: 'clickable-icon pm-project-tree-fold',
        attr: { type: 'button', 'aria-label': t('header.projectTreeToggleAll') }
      })
      const all = allRow.createEl('button', {
        cls: 'pm-project-tree-project pm-project-tree-all',
        attr: { type: 'button' }
      })
      if (allSelected) all.setAttribute('aria-current', 'page')
      renderGlyph(all, { icon: 'layers' })
      all.createSpan({ cls: 'pm-project-tree-name', text: t('header.projectTreeAllProjects') })
      all.onclick = safeAsync(async () => {
        if (!allSelected) await this.navigateProjectTree({ kind: 'vault' })
      })
      const drag =
        this.plugin.settings.projectManualOrder !== false
          ? this.projectTreeReorder()
          : undefined
      const contextMenu: ProjectContextMenuOptions = {
        plugin: this.plugin,
        openProject: (path, tab) =>
          this.plugin.router.openProjectLink(path, tab === 'current' ? this.leaf : undefined),
        redraw: () => this.renderProjectTree()
      }
      const renderNode = (list: HTMLElement, ref: ProjectRef): void => {
        const children = index.childRefs(ref.path, includeArchived)
        const item = list.createEl('li')
        if (list.parentElement?.tagName === 'LI') {
          const guide = item.createSvg('svg', { cls: 'pm-project-tree-guide', attr: { 'aria-hidden': 'true' } })
          guide.createSvg('rect', { cls: 'pm-project-tree-guide-vertical' })
          guide.createSvg('rect', { cls: 'pm-project-tree-guide-horizontal', attr: { y: '14', width: '14' } })
        }
        const row = item.createDiv('pm-project-tree-row')
        const current = !allSelected && ref.path === (spec?.kind === 'project' ? spec.path : primary?.filePath)
        const branch = children.length
          ? row.createEl('button', {
              cls: 'clickable-icon pm-project-tree-fold',
              attr: { type: 'button', 'aria-label': ref.title }
            })
          : row.createSpan({ cls: 'pm-project-tree-fold', attr: { 'aria-hidden': 'true' } })
        const link = row.createEl('button', {
          cls: 'pm-project-tree-project',
          attr: { type: 'button', title: ref.title }
        })
        drag?.(ref, row, link)
        if (current) link.setAttribute('aria-current', 'page')
        renderGlyph(link, { icon: ref.icon ?? 'folder', color: ref.color })
        link.createSpan({ cls: 'pm-project-tree-name', text: ref.title })
        link.addEventListener('click', safeAsync(() => selectProject(ref)))
        row.addEventListener('contextmenu', (event) => {
          if (!event.defaultPrevented) openProjectContextMenu(contextMenu, ref, event)
        })
        if (!children.length) return
        const childList = item.createEl('ul')
        this.bindProjectTreeBranch(branch, childList, branches?.[ref.id] ?? defaultExpanded.has(ref.id), (expanded) =>
          this.saveProjectTreePreferences({ branches: { [ref.id]: expanded } })
        )
        for (const child of index.orderedProjectRefs(children)) renderNode(childList, child)
      }
      const projects = allItem.createEl('ul')
      this.bindProjectTreeBranch(
        rootFold,
        projects,
        this.app.loadLocalStorage(PROJECT_TREE_ROOT_EXPANDED) !== 'collapsed',
        (expanded) => this.app.saveLocalStorage(PROJECT_TREE_ROOT_EXPANDED, expanded ? 'expanded' : 'collapsed')
      )
      for (const ref of roots) renderNode(projects, ref)
    } else this.projectTreeKey = undefined
    this.syncProjectTree()
    nav.scrollTop = scrollTop
    if (restoreFocus) nav.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ preventScroll: true })
  }

  private bindProjectTreeBranch(
    branch: HTMLElement,
    childList: HTMLUListElement,
    initialExpanded: boolean,
    save: (expanded: boolean) => void
  ): void {
    setIcon(branch, 'chevron-right')
    let foldAnimation: Animation | undefined
    const sync = (expanded: boolean, animate = false): void => {
      branch.setAttribute('aria-expanded', String(expanded))
      childList.inert = !expanded
      if (!animate || branch.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        foldAnimation?.cancel()
        foldAnimation = undefined
        childList.hidden = !expanded
        return
      }
      const from = childList.getBoundingClientRect().height
      foldAnimation?.cancel()
      childList.hidden = false
      const to = expanded ? childList.getBoundingClientRect().height : 0
      const animation = childList.animate(
        [
          { height: `${from}px`, overflow: 'clip' },
          { height: `${to}px`, overflow: 'clip' }
        ],
        { duration: 225, easing: 'cubic-bezier(0.25, 0.8, 0.35, 1)' }
      )
      foldAnimation = animation
      animation.addEventListener('finish', () => {
        if (foldAnimation !== animation) return
        foldAnimation = undefined
        childList.hidden = !expanded
      })
    }
    sync(initialExpanded)
    branch.addEventListener('click', () => {
      const expanded = branch.getAttribute('aria-expanded') !== 'true'
      save(expanded)
      sync(expanded, true)
    })
  }

  private projectTreeReorder() {
    let source: { ref: ProjectRef; link: HTMLButtonElement } | undefined
    let targetRow: HTMLElement | undefined
    const clearTarget = (): void => {
      targetRow?.removeAttribute('data-pm-project-drop')
      targetRow = undefined
    }
    const finish = (): void => {
      source?.link.removeClass('pm-project-tree-dragging')
      source = undefined
      clearTarget()
    }
    return (ref: ProjectRef, row: HTMLElement, link: HTMLButtonElement): void => {
      const placement = (event: DragEvent): TreeDrop => {
        const bounds = row.getBoundingClientRect()
        const offset = (event.clientY - bounds.top) / bounds.height
        return offset < 0.27 ? 'before' : offset > 0.73 ? 'after' : 'inside'
      }
      const canDrop = (moving: string, position: TreeDrop): boolean =>
        projectDropParent(this.plugin, [moving], ref.path, position) !== undefined
      link.draggable = true
      link.addEventListener('dragstart', (event) => {
        if (!event.dataTransfer) return
        finish()
        source = { ref, link }
        event.dataTransfer.setData('application/x-projectm-project', ref.id)
        event.dataTransfer.effectAllowed = 'move'
        link.addClass('pm-project-tree-dragging')
      })
      link.addEventListener('dragend', finish)
      row.addEventListener('dragover', (event) => {
        if (!source) return
        const position = placement(event)
        if (!canDrop(source.ref.path, position)) {
          clearTarget()
          return
        }
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
        if (targetRow !== row) clearTarget()
        row.dataset.pmProjectDrop = position
        targetRow = row
      })
      row.addEventListener('dragleave', (event) => {
        if (targetRow === row && !row.contains(event.relatedTarget as Node | null)) clearTarget()
      })
      row.addEventListener(
        'drop',
        safeAsync(async (event: DragEvent) => {
          if (!source) return
          const moving = source.ref.path
          const position = placement(event)
          finish()
          if (!canDrop(moving, position)) return
          event.preventDefault()
          const treeKey = this.projectTreeKey
          const destinationRoot = this.plugin.index.ancestorRefs(ref.path)[0] ?? ref
          if (!(await moveProjectRows(this.plugin, [moving], ref.path, position)) || position !== 'inside') return
          const changes = { branches: { [ref.id]: true } }
          const destinationKey = `dotpm-project-tree:${destinationRoot.id}`
          this.saveProjectTreePreferences(changes, destinationKey)
          if (treeKey && treeKey !== destinationKey) this.saveProjectTreePreferences(changes, treeKey)
          this.renderProjectTree()
        })
      )
    }
  }

  private renderViewSlot(parent: HTMLElement): void {
    this.viewSlot = new SavedViewSlot(parent, {
      onOpen: (anchor) => this.openSavedViews(anchor),
      onSave: safeAsync(() => this.updateActiveView())
    })
  }

  private openSavedViews(anchor: HTMLElement): void {
    const primary = this.projectScope?.primary
    openSavedViewsPopover(anchor, {
      views: this.savedViews().map((view) => ({
        id: view.id,
        name: view.name,
        modeIcon: view.viewMode ? MODE_ICONS[view.viewMode] : undefined,
        isDefault: view.isDefault
      })),
      activeId: this.activeSavedViewId,
      changes: this.viewChanges(),
      canSave:
        countActiveFilters(this.query.filter) > 0 ||
        !sameValue(this.sort, makeDefaultSort()) ||
        Object.keys(this.fields).length > 0 ||
        this.currentView !== this.projectScope?.config.defaultView,
      builtInName: t('header.allTasks'),
      storageNote:
        this.projectScope?.spec.kind === 'project' && primary
          ? t('header.storedInNote', { name: primary.title })
          : t('header.storedInSettings'),
      onSelect: (id) => this.handleSavedViewSelect(id),
      onSave: (name, isDefault) => this.handleSavedViewSave(name, isDefault),
      onUpdate: (id) => this.handleSavedViewUpdate(id),
      onRevert: () => this.handleSavedViewSelect(this.activeSavedViewId),
      onRename: (id, name) => this.handleSavedViewRename(id, name),
      onDelete: (id) => this.handleSavedViewDelete(id),
      onReorder: (ids) => this.handleSavedViewReorder(ids),
      onSetDefault: (id) => this.handleSavedViewDefault(id)
    })
  }

  private async updateActiveView(): Promise<void> {
    if (this.activeSavedViewId && this.viewChanges().length) await this.handleSavedViewUpdate(this.activeSavedViewId)
  }

  private renderQuerySlot(parent: HTMLElement): void {
    this.searchBox = new SearchBox(parent, this.searchProps())
    this.filterButton = new ChipButton(parent)
      .setIcon('list-filter')
      .setLabel(t('header.filter'))
      .setAriaLabel(t('header.filter'))
      .onClick(() => this.openFilter())
    this.sortButton = null
    this.groupButton = null
    this.fieldsButton = null
    if (this.currentView === 'table' || this.currentView === 'kanban') {
      const sortButton = new ChipButton(parent).setAriaLabel(t('header.sort'))
      sortButton.onClick(() => this.openSort(sortButton.el))
      this.sortButton = sortButton
    }
    if (this.currentView === 'kanban') {
      const groupButton = new ChipButton(parent).setIcon('group').setAriaLabel(t('header.group'))
      groupButton.onClick(() => this.openGroup(groupButton.el))
      this.groupButton = groupButton
    }
    if (this.usesOverviewLayout) return
    const fieldsButton = new ChipButton(parent)
      .setIcon('columns-3')
      .setLabel(t('header.fields'))
      .setAriaLabel(t('header.fields'))
    fieldsButton.onClick(() => this.openFields(fieldsButton.el))
    this.fieldsButton = fieldsButton
  }

  private searchProps(): SearchBoxProps {
    return {
      value: this.query.text,
      label: t('header.search'),
      placeholder: t('taskForm.searchTasks'),
      clearLabel: t('common.clear'),
      onChange: (value) => {
        this.query.text = value
        this.syncHeader()
        this.refreshSubview()
      }
    }
  }

  private openFilter(): void {
    this.queryBarOpen = true
    if (!this.filterBar) this.renderFilterBar()
    this.filterBar?.openPicker()
  }

  private openSort(anchor: HTMLElement): void {
    openSortPopover(anchor, this.sortProps())
  }

  /** What the sort panel edits; `after` runs after each change, for a host that follows it. */
  private sortProps(after?: () => void): SortPopoverProps {
    const sorted = (): void => {
      this.syncHeader()
      this.refreshSubview()
      void this.persistFilter()
      after?.()
    }
    return {
      fields: sortFields(this.projectScope?.config),
      sort: this.sort,
      onChange: sorted,
      manualOrder:
        this.currentView === 'table'
          ? {
              enabled: this.tableManualOrder,
              onChange: (enabled) => {
                this.tableManualOrder = enabled
                this.syncHeader()
                if (this.subview instanceof TableView) this.subview.setManualOrder(enabled)
                void this.persistFilter()
                after?.()
              }
            }
          : undefined,
      onReset: () => {
        this.sort.splice(0, this.sort.length, ...structuredClone(this.activeView()?.sort ?? makeDefaultSort()))
        sorted()
      }
    }
  }

  private openFields(anchor: HTMLElement): void {
    const props = this.fieldsProps()
    if (props) openFieldsPopover(anchor, props)
  }

  private fieldsProps(after?: () => void): FieldsPopoverProps | null {
    const scope = this.projectScope
    if (!scope) return null
    return {
      mode: this.currentView,
      fields: this.fields,
      catalog: scope.fieldCatalog(),
      onChange: () => {
        this.handleFieldsChange()
        after?.()
      }
    }
  }

  /** The sort as the header names it, or nothing at the default. */
  private sortSummary(): SortSummary | undefined {
    return sameValue(this.sort, makeDefaultSort()) ? undefined : summarizeSort(sortFields(), this.sort)
  }

  /** How many of the mode's default fields are hidden, counted only once the mode's fields were changed. */
  private hiddenFieldCount(): number {
    const scope = this.projectScope
    if (!scope || this.fields[this.currentView] === undefined) return 0
    // Counted against the defaults, so fields a mode never shows unless asked don't read as hidden.
    const catalog = scope.fieldCatalog()
    const shown = shownFields(this.fields, this.currentView, catalog)
    return shownFields({}, this.currentView, catalog).filter((id) => !shown.includes(id)).length
  }

  /** The query and option controls as the Tune button lists them in a narrow header. */
  private tuneItems(): TuneItem[][] {
    const scope = this.projectScope
    if (!scope) return []
    const filters = countActiveFilters(this.query.filter)
    const sort = this.sortSummary()
    const hidden = this.hiddenFieldCount()
    const query: TuneItem[] = [
      {
        icon: 'search',
        label: t('header.search'),
        state: this.query.text.trim(),
        onOpen: (anchor) => openSearchPopover(anchor, this.searchProps())
      },
      {
        icon: 'list-filter',
        label: t('header.filter'),
        state: filters ? String(filters) : '',
        onOpen: () => this.openFilter()
      }
    ]
    if (this.currentView === 'table' || this.currentView === 'kanban') {
      query.push({
        icon: 'arrow-down-up',
        label: t('header.sort'),
        state:
          this.currentView === 'table' && this.tableManualOrder
            ? t('header.manualOrder')
            : sort
              ? `${sort.label} ${sort.more}`.trim()
              : '',
        onOpen: (anchor) => this.openSort(anchor)
      })
    }
    if (this.currentView === 'kanban') {
      query.push({
        icon: 'group',
        label: t('header.group'),
        state: this.groupSummary(),
        onOpen: (anchor) => this.openGroup(anchor)
      })
    }
    if (!this.usesOverviewLayout) query.push({
      icon: 'columns-3',
      label: t('header.fields'),
      state: hidden ? tn('header.hiddenCount', hidden) : '',
      onOpen: (anchor) => this.openFields(anchor)
    })
    const options = this.viewOptions(scope).map((option): TuneItem => {
      if (option !== 'zoom') return { icon: option.icon, label: option.label, state: option.value, onOpen: option.run }
      return {
        icon: 'zoom-in',
        label: t('timeline.zoom'),
        control: (parent) => {
          const sync = (): void => {
            stepper.setValue(`${this.zoom}%`, this.zoom <= MIN_ZOOM, this.zoom >= MAX_ZOOM)
          }
          const stepper = new Stepper(parent, this.zoomProps(sync))
          sync()
        }
      }
    })
    return [query, options]
  }

  /** Rebuilt rather than refreshed, so the table keeps its scroll position while its columns change. */
  private handleFieldsChange(): void {
    this.syncHeader()
    this.renderCurrentView()
    void this.persistFilter()
  }

  /** The board's field as the Group button names it, or nothing while the board groups by status untouched. */
  private groupSummary(): string {
    const setup = this.groupSetup()
    if (!setup) return ''
    const field = boardField(setup, this.group)
    const columns = this.group.columns?.[field]
    const changed =
      field !== makeDefaultGroup().field ||
      !!this.group.hideEmpty ||
      !!columns?.hidden?.length ||
      !!columns?.order?.length
    return changed ? filterFieldLabel(field, setup.ctx.customFields) : ''
  }

  private groupSetup() {
    const scope = this.projectScope
    return scope ? scope.filterSetup(this.query.filter, personKeyer(this.plugin.app)) : null
  }

  /** The board's columns as the Group popover lists them: every task the filter lets through. */
  private boardColumnsNow(): BoardColumn[] {
    const setup = this.groupSetup()
    const scope = this.projectScope
    if (!setup || !scope) return []
    const candidates = boardCandidates(scope.tasks(), shownFields(this.fields, 'kanban', scope.fieldCatalog()))
    const shown = candidates.filter((task) => matchesQuery(task, this.query, setup.ctx))
    return boardColumns(setup, this.group, shown)
  }

  private openGroup(anchor: HTMLElement): void {
    const props = this.groupProps()
    if (props) openGroupPopover(anchor, props)
  }

  private groupProps(after?: () => void): GroupPopoverProps | null {
    const setup = this.groupSetup()
    if (!setup) return null
    return {
      fields: groupableFields(setup).map((id) => ({ id, label: filterFieldLabel(id, setup.ctx.customFields) })),
      group: this.group,
      field: () => boardField(setup, this.group),
      columns: () => this.boardColumnsNow(),
      onChange: () => {
        this.syncHeader()
        this.refreshSubview()
        void this.persistFilter()
        after?.()
      }
    }
  }

  /** The phone's sheet: a tab for each query control this mode has, and how many tasks it leaves. */
  private tuneSheet(): TuneSheetProps {
    const tabs: SheetTab[] = []
    const setup = this.filterSetup()
    if (setup) {
      tabs.push({
        id: 'filter',
        label: t('header.filter'),
        badge: () => countActiveFilters(this.query.filter),
        render: (parent, changed) =>
          renderFilterPanel(
            parent,
            setup,
            () => {
              this.handleFilterMutation()
              changed()
            },
            'list',
            { showClear: false }
          )
      })
    }
    if (this.currentView === 'table' || this.currentView === 'kanban') {
      tabs.push({
        id: 'sort',
        label: t('header.sort'),
        render: (parent, changed) => renderSortPanel(parent, this.sortProps(changed))
      })
    }
    if (this.currentView === 'kanban') {
      tabs.push({
        id: 'group',
        label: t('header.group'),
        render: (parent, changed) => {
          const props = this.groupProps(changed)
          if (props) renderGroupPanel(parent, props)
        }
      })
    }
    if (!this.usesOverviewLayout) tabs.push({
      id: 'fields',
      label: t('header.fields'),
      render: (parent, changed) => {
        const props = this.fieldsProps(changed)
        if (props) renderFieldsPanel(parent, props)
      }
    })
    return {
      tabs,
      clear: {
        label: t('filter.clearAll'),
        canClear: () => countActiveFilters(this.query.filter) > 0,
        onClear: () => {
          this.query.filter.conditions = []
          this.query.filter.showArchived = false
          this.handleFilterMutation()
        }
      },
      doneLabel: () => tn('header.showTasks', this.taskCounts().shown)
    }
  }

  /** The phone's "More" menu holds the overview and any view-specific options. */
  private fillMoreMenu(menu: PlatformMenu, anchor: HTMLElement): void {
    const scope = this.projectScope
    const primary = scope?.primary
    if (!scope || !primary) return
    const options = this.viewOptions(scope)
    if (!scope.isMulti) {
      menu.addItem((item) =>
        item.setTitle(t('views.overview')).setIcon(PROJECT_OVERVIEW_ICON)
          .onClick(safeAsync(() => this.plugin.router.openProjectOverview(primary.filePath, this.leaf)))
      )
      if (options.length || this.currentView === 'gantt') menu.addSeparator()
    }
    for (const option of options) {
      if (option === 'zoom') {
        menu.addItem((item) =>
          item
            .setTitle(t('timeline.zoomIn'))
            .setIcon('zoom-in')
            .setDisabled(this.zoom >= MAX_ZOOM)
            .onClick(() => this.setZoom(stepZoom(this.zoom, 1)))
        )
        menu.addItem((item) =>
          item
            .setTitle(t('timeline.zoomOut'))
            .setIcon('zoom-out')
            .setDisabled(this.zoom <= MIN_ZOOM)
            .onClick(() => this.setZoom(stepZoom(this.zoom, -1)))
        )
        continue
      }
      const title = option.value ? `${option.label}: ${option.value}` : option.label
      menu.addItem((item) =>
        item
          .setTitle(title)
          .setIcon(option.icon)
          .onClick(() => option.run(anchor))
      )
    }
    if (this.currentView === 'gantt') {
      if (options.length) menu.addSeparator()
      menu.addItem((item) =>
        item
          .setTitle(t('projectView.addMilestone'))
          .setIcon('diamond')
          .onClick(() => this.addTask(anchor, { type: 'milestone' }))
      )
    }
  }

  private renderOptionsSlot(parent: HTMLElement, scope: ProjectScope): void {
    this.zoomStepper = null
    this.daysButton = null
    for (const option of this.viewOptions(scope)) {
      if (option === 'zoom') {
        this.zoomStepper = new Stepper(parent, this.zoomProps())
        continue
      }
      const chip = new ChipButton(parent).setAriaLabel(option.label)
      if (option.chip === 'value') chip.setLabel(option.value ?? '').setChevron(true)
      else chip.setIcon(option.icon).setLabel(option.chip === 'label' ? option.label : '')
      if (option.chip === 'icon') chip.setTooltip(option.label)
      chip.onClick(() => option.run(chip.el))
      if (option.id === 'days') this.daysButton = chip
    }
  }

  /**
   * The mode's own controls in their order: on the timeline Today, the scale, the zoom and the
   * non-working days, then collapse on anything but the board. The options slot, the Tune list
   * and the More menu all draw this list; `zoom` stands for the stepper, which each draws its own way.
   */
  private viewOptions(scope: ProjectScope): (ViewOption | 'zoom')[] {
    const options: (ViewOption | 'zoom')[] = []
    if (this.currentView === 'timeline') return options
    if (this.currentView === 'gantt') {
      if (!this.editingGantt) return options
      const mode: ViewOption = {
        id: 'timeline-mode',
        icon: 'chart-gantt',
        label: t('views.gantt'),
        chip: 'label',
        run: () => {
          this.editingGantt = false
          this.renderHeader()
          this.renderCurrentView()
        }
      }
      options.push(mode)
      options.push(
        {
          id: 'today',
          icon: 'calendar-check',
          label: t('gantt.today'),
          chip: 'label',
          run: () => this.scrollToToday()
        },
        {
          id: 'scale',
          icon: 'calendar-range',
          label: t('header.scale'),
          value: granularityLabel(this.granularity),
          chip: 'value',
          run: (anchor) => this.openScaleMenu(anchor)
        },
        'zoom',
        {
          id: 'days',
          icon: 'calendar-off',
          label: t('timeline.nonWorkingDays'),
          chip: 'icon',
          run: (anchor) => this.openNonWorkingDays(anchor)
        }
      )
    }
    if (this.currentView !== 'kanban') {
      const anyCollapsed = collapsedTaskIds(this.plugin.settings, scope.projects).size > 0
      options.push({
        id: 'collapse',
        icon: anyCollapsed ? 'chevrons-up-down' : 'chevrons-down-up',
        label: anyCollapsed ? t('gantt.expandAll') : t('gantt.collapseAll'),
        chip: 'icon',
        run: () => this.toggleCollapseAll(scope, anyCollapsed)
      })
    }
    return options
  }

  private get usesOverviewLayout(): boolean {
    return this.currentView === 'timeline' || (this.currentView === 'gantt' && !this.editingGantt)
  }

  private scrollToToday(): void {
    if (this.subview instanceof GanttView) this.subview.scrollToToday()
  }

  private openScaleMenu(anchor: HTMLElement): void {
    const menu = new Menu()
    for (const granularity of GANTT_GRANULARITIES) {
      menu.addItem((item) =>
        item
          .setTitle(granularityLabel(granularity))
          .setChecked(granularity === this.granularity)
          .onClick(() => this.setGranularity(granularity))
      )
    }
    showMenuBelow(menu, anchor)
  }

  /** The zoom stepper's handlers; `onZoom` runs after each step, for a stepper the header doesn't keep current. */
  private zoomProps(onZoom?: () => void): StepperProps {
    const zoomTo = (zoom: number): void => {
      this.setZoom(zoom)
      onZoom?.()
    }
    return {
      decreaseLabel: t('timeline.zoomOut'),
      increaseLabel: t('timeline.zoomIn'),
      resetLabel: t('timeline.resetZoom'),
      onDecrease: () => zoomTo(stepZoom(this.zoom, -1)),
      onIncrease: () => zoomTo(stepZoom(this.zoom, 1)),
      onReset: () => zoomTo(100)
    }
  }

  private openNonWorkingDays(anchor: HTMLElement): void {
    openNonWorkingDaysPopover(anchor, {
      days: this.nonWorkingDays,
      holidays: this.plugin.settings.holidays,
      onChange: () => this.handleTimelineAxisChange(),
      onHolidaysChange: safeAsync(async (holidays: string[]) => {
        this.plugin.settings.holidays = holidays
        await this.plugin.saveSettings()
        if (this.nonWorkingDays.holidays) this.renderCurrentView()
      })
    })
  }

  private toggleCollapseAll(scope: ProjectScope, anyCollapsed: boolean): void {
    setAllCollapsed(this.plugin.settings, scope.projects, !anyCollapsed)
    void this.plugin.saveSettings()
    this.renderHeader()
    this.refreshSubview()
  }

  /** Column widths a phone keeps for itself, since widths set on a wider screen rarely suit it. */
  private phoneWidthsKey(): string {
    return `dotpm-table-widths:${this.projectScope?.key ?? ''}`
  }

  /** The view's fields with this phone's own column widths in place of the view's, for the table to edit. */
  private phoneTableFields(): ViewFields {
    const fields = structuredClone(this.fields)
    const widths = this.app.loadLocalStorage(this.phoneWidthsKey()) as Record<string, number> | null
    if (fields.table) delete fields.table.widths
    if (widths && this.projectScope) {
      const visible = shownFields(this.fields, 'table', this.projectScope.fieldCatalog())
      fields.table = { visible: fields.table?.visible ?? visible, widths }
    }
    return fields
  }

  /** Keeps widths on the device and takes only which columns show back into the view. */
  private handlePhoneTableFields(edited: ViewFields): void {
    const scope = this.projectScope
    if (!scope) return
    const widths = edited.table?.widths
    this.app.saveLocalStorage(this.phoneWidthsKey(), widths && Object.keys(widths).length ? widths : null)
    const catalog = scope.fieldCatalog()
    const visible = shownFields(edited, 'table', catalog)
    if (!sameValue(visible, shownFields(this.fields, 'table', catalog))) {
      this.fields.table = { ...this.fields.table, visible }
      tidyFields(this.fields, catalog)
    }
    this.handleTableWidthChange()
  }

  private handleTableWidthChange(): void {
    this.syncHeader()
    void this.persistFilter()
  }

  /** Zoom is per device, so it is kept in this vault's local storage rather than in the view. */
  private zoomKey(): string {
    return `dotpm-timeline-zoom:${this.projectScope?.key ?? ''}`
  }

  private setZoom(zoom: number): void {
    if (zoom === this.zoom) return
    this.zoom = zoom
    this.rememberZoom()
    if (this.subview instanceof GanttView) this.subview.setZoom(zoom)
  }

  private rememberZoom(): void {
    this.app.saveLocalStorage(this.zoomKey(), this.zoom === 100 ? null : this.zoom)
    this.syncHeader()
  }

  private handleTimelineAxisChange(): void {
    this.syncHeader()
    this.renderCurrentView()
    void this.persistFilter()
  }

  private setGranularity(granularity: GanttGranularity): void {
    if (granularity === this.granularity) return
    this.granularity = granularity
    void this.persistFilter()
    this.renderHeader()
    this.renderCurrentView()
  }

  private renderActionsSlot(parent: HTMLElement): void {
    const add = new SplitButton(parent).setIcon('plus').setLabel(t('projectView.addTask'))
    add.onClick(() => this.addTask(add.el))
    if (this.currentView === 'gantt') {
      add.onMenu(t('header.moreToAdd'), (anchor) => {
        const menu = new Menu()
        menu.addItem((item) =>
          item
            .setTitle(t('projectView.addMilestone'))
            .setIcon('diamond')
            .onClick(() => this.addTask(add.el, { type: 'milestone' }))
        )
        showMenuBelow(menu, anchor, 'right')
      })
    }
  }

  private filterSetup(): FilterSetup | null {
    const scope = this.projectScope
    if (!scope) return null
    const config = scope.config
    return {
      filter: this.query.filter,
      tasks: flattenTasks(scope.tasks()).map((flat) => flat.task),
      ctx: scope.filterContext(personKeyer(this.plugin.app)),
      priorities: config.priorities,
      priorityIcons: config.priorityIcons,
      projects: scope.isMulti
        ? scope.projects.map((project) => ({ id: project.id, title: project.title, color: project.color }))
        : []
    }
  }

  /** The applied filters under the header. A phone reaches them through the Tune sheet instead. */
  private renderFilterBar(): void {
    const header = this.header
    const setup = this.filterSetup()
    if (!header || !setup) return
    header.bar.empty()
    this.filterBar = null
    if (!this.queryBarOpen || Platform.isPhone) return
    const counts = this.taskCounts()
    this.filterBar = new FilterBar(header.bar, {
      ...setup,
      summary: t('header.shownSummary', { shown: counts.shown, total: counts.total }),
      onChange: () => this.handleFilterMutation(),
      onClose: () => {
        this.queryBarOpen = false
        this.renderFilterBar()
      }
    })
  }

  private handleFilterMutation(): void {
    this.syncHeader()
    void this.persistFilter()
    this.refreshSubview()
  }

  private handleSavedViewSelect(id: string | null): void {
    if (!this.projectScope) return
    if (id === null) {
      this.query.filter = makeDefaultFilter()
      this.activeSavedViewId = null
    } else {
      const sv = this.savedViews().find((v) => v.id === id)
      if (!sv) return
      this.applySavedView(sv)
      if (sv.viewMode) this.rememberProjectTimeView(sv.viewMode)
    }
    this.queryBarOpen = countActiveFilters(this.query.filter) > 0
    void this.persistFilter()
    this.renderHeader()
    this.renderCurrentView()
  }

  private async handleSavedViewSave(name: string, isDefault: boolean): Promise<void> {
    if (!this.projectScope) return
    const sv: SavedView = {
      id: makeId(),
      name,
      filter: structuredClone(this.query.filter),
      sort: structuredClone(this.sort),
      group: structuredClone(this.group),
      fields: structuredClone(this.fields),
      viewMode: this.currentView,
      ganttGranularity: this.granularity,
      nonWorkingDays: structuredClone(this.nonWorkingDays),
      ...(isDefault ? { isDefault: true } : {})
    }
    this.activeSavedViewId = sv.id
    const views = isDefault ? withDefault(this.savedViews(), null) : this.savedViews()
    await this.persistSavedViews([...views, sv])
    void this.persistFilter()
    this.syncHeader()
  }

  private async handleSavedViewUpdate(id: string): Promise<void> {
    const views = this.savedViews()
    const sv = views.find((v) => v.id === id)
    if (!sv) return
    sv.filter = structuredClone(this.query.filter)
    sv.viewMode = this.currentView
    sv.sort = structuredClone(this.sort)
    sv.group = structuredClone(this.group)
    sv.fields = structuredClone(this.fields)
    sv.ganttGranularity = this.granularity
    sv.nonWorkingDays = structuredClone(this.nonWorkingDays)
    this.activeSavedViewId = sv.id
    await this.persistSavedViews(views)
    void this.persistFilter()
    this.syncHeader()
  }

  private async handleSavedViewDelete(id: string): Promise<void> {
    if (this.activeSavedViewId === id) this.activeSavedViewId = null
    await this.persistSavedViews(this.savedViews().filter((v) => v.id !== id))
    void this.persistFilter()
    this.syncHeader()
  }

  private async handleSavedViewRename(id: string, name: string): Promise<void> {
    const views = this.savedViews()
    const sv = views.find((v) => v.id === id)
    if (!sv) return
    sv.name = name
    await this.persistSavedViews(views)
    this.syncHeader()
  }

  private async handleSavedViewReorder(ids: string[]): Promise<void> {
    const byId = new Map(this.savedViews().map((view) => [view.id, view]))
    await this.persistSavedViews(ids.flatMap((id) => byId.get(id) ?? []))
  }

  /** One view per scope carries the star; starring another moves it. */
  private async handleSavedViewDefault(id: string | null): Promise<void> {
    await this.persistSavedViews(withDefault(this.savedViews(), id))
  }

  private refreshSubview(): void {
    this.subview?.render()
  }

  /** With several projects in view, a new task has to say which one it belongs to. */
  openTaskDetails(project: Project, opts: Parameters<typeof openTaskModal>[2]): void {
    if (!opts.task || this.closeActiveTableTask(opts.task.id)) return
    void this.taskDetails?.open(project, opts.task, opts.onSave)
  }

  private dropFloat() {
    this.floating?.destroy()
    this.floating = undefined
  }

  openNativeTaskDetails(project: Project, task: Task, onSave: (task: Task) => void | Promise<void>, experimentId?: string, afterInsert?: () => void): boolean {
    const { workspace, vault } = this.app
    const file = task.filePath ? vault.getFileByPath(task.filePath) : null
    if (!file) return false
    const floating = this.plugin.settings.taskEditorSurface === 'floating'
    if (floating && this.floating && this.nativeTaskSplit?.file === file && !experimentId && !afterInsert) {
      this.closeNativeTaskDetails()
      return true
    }
    const request = ++this.nativeTaskRequest
    // Native file changes commit through MarkdownView. Serialize navigation so a
    // second click cannot change its file while the first switch is still saving.
    this.nativeTaskOpen = this.nativeTaskOpen.then(async () => {
      if (request !== this.nativeTaskRequest) return
      if (this.taskDetails?.sideRowId) await this.taskDetails.close(false)
      if (request !== this.nativeTaskRequest || this.taskDetails?.sideRowId) return
      const owned = this.nativeTaskSplit
      const current = owned && workspace.getLeavesOfType('markdown').includes(owned.leaf)
        ? owned.leaf.getViewState()
        : null
      // If the user has pinned the note or navigated elsewhere in the split,
      // preserve their tab instead of replacing it with the next task.
      const reuse = owned && current?.state?.file === owned.file.path &&
        (!current.pinned || owned.file === file)
      if ((!reuse || owned.file !== file) && !(await this.unmountNativeTaskProperties())) return
      if (request !== this.nativeTaskRequest) return
      if (!reuse || !floating) this.dropFloat()
      const target = reuse ? owned.leaf : workspace.createLeafBySplit(this.leaf, 'vertical')
      if (floating && (!reuse || !current?.pinned) && !this.floating) {
        this.floating = FloatingTask.open(this.app, this.containerEl, target, action => this.closeNativeTaskDetails(action))
      }
      if (!reuse || owned.file !== file || ((afterInsert || experimentId) && current?.state?.mode !== 'source')) {
        await this.plugin.openAsMarkdown(file.path, target, { active: false, state: { mode: 'source' } })
        this.nativeTaskSplit = { leaf: target, file, taskId: task.id }
      }
      if (request !== this.nativeTaskRequest) return
      await workspace.revealLeaf(target)
      if (request !== this.nativeTaskRequest) return
      if (target.view instanceof MarkdownView && !this.nativeTaskProperties) {
        this.mountNativeTaskProperties(target.view, file, project, task, onSave)
      }
      if (floating && !this.floating && !target.getViewState().pinned)
        this.floating = FloatingTask.open(this.app, this.containerEl, target, action => this.closeNativeTaskDetails(action))
      if (this.floating && !this.floating.update(target.view.containerEl,
        [...this.plugin.index.ancestorRefs(project.filePath).map(ref => ref.title), project.title], project.icon)) this.dropFloat()
      workspace.setActiveLeaf(target, { focus: true })
      if (afterInsert) {
        if (!(target.view instanceof MarkdownView) || target.view.file !== file || target.view.getMode() !== 'source' ||
          !this.app.metadataCache.getFileCache(file)?.frontmatter?.['pm-task']) {
          new Notice(t('workHistory.invalidExperiment'))
          return
        }
        insertExperiment(target.view.editor, t('workHistory.newExperiment'), headerEnhancerActive(this.app, file.path))
        await target.view.save()
        afterInsert()
      } else if (experimentId && target.view instanceof MarkdownView) {
        this.jumpToExperiment(target.view, experimentId)
      }
    }).catch((error: unknown) => {
      this.dropFloat()
      console.error('[PM] Could not open native task editor', error)
      new Notice(t('common.somethingWentWrong'))
    })
    return true
  }

  private jumpToExperiment(view: MarkdownView, id: string): void {
    const editor = view.editor
    const matches = experimentSections(editor.getValue()).filter(section => section.id === id)
    if (matches.length !== 1) { new Notice(t('workHistory.invalidExperiment')); return }
    const line = matches[0].line
    const pos = { line, ch: /^ {0,3}#{1,2}\s+/.exec(editor.getLine(line))?.[0].length ?? 0 }
    editor.setCursor(pos)
    editor.scrollIntoView({ from: pos, to: pos }, true)
    editor.focus()
  }

  private mountNativeTaskProperties(
    view: MarkdownView, file: TFile, project: Project, task: Task, onSave: (task: Task) => void | Promise<void>
  ): void {
    const mount = view.contentEl.createDiv('pm-native-task-properties pm-te-surface')
    view.contentEl.prepend(mount)
    view.contentEl.addClass('pm-native-task-editor')
    const sameFile = () => view.file === file
    const editor = new TaskEditor(this.app, this.plugin, project, task, null, onSave, {
      surface: 'panel',
      scope: this.keyScope,
      nativeBody: {
        view,
        addExperiment: async () => {
          if (!sameFile() || view.getMode() !== 'source' || !this.app.metadataCache.getFileCache(file)?.frontmatter?.['pm-task']) {
            new Notice(t('workHistory.invalidExperiment'))
            return
          }
          insertExperiment(view.editor, t(this.floating ? 'workHistory.newSubtask' : 'workHistory.newExperiment'), headerEnhancerActive(this.app, file.path))
          await view.save()
        },
        jump: id => { if (sameFile()) this.jumpToExperiment(view, id) },
        syncPurposes: sections => {
          if (sameFile() && this.subview instanceof TableView) this.subview.syncPurposes(task.id, sections)
        },
        save: async () => { if (sameFile()) await view.save() },
        read: () => {
          if (!sameFile()) return ''
          const data = view.getViewData()
          return data.slice(getFrontMatterInfo(data).contentStart)
        }
      },
      close: () => this.closeNativeTaskDetails('closePinned')
    })
    this.nativeTaskProperties = { mount, view, file, editor }
    editor.mount(mount)
  }

  private async unmountNativeTaskProperties(navigated = false): Promise<boolean> {
    const properties = this.nativeTaskProperties
    if (!properties) return true
    if (navigated) {
      this.nativeTaskProperties = undefined
      properties.mount.remove()
      properties.view.contentEl.removeClass('pm-native-task-editor')
    }
    if (this.floating && !navigated && properties.view.file === properties.file) await properties.view.save()
    const saved = await properties.editor.flush()
    if (saved || navigated) {
      if (this.nativeTaskProperties === properties) this.nativeTaskProperties = undefined
      properties.editor.handleClose()
      properties.mount.remove()
      if (!this.nativeTaskProperties || this.nativeTaskProperties.view !== properties.view) {
        properties.view.contentEl.removeClass('pm-native-task-editor')
      }
    }
    return saved
  }

  private closeOwnedFloat() {
    if (this.floating) this.closeNativeTaskDetails('teardown')
    return this.nativeTaskOpen
  }

  private closeNativeTaskDetails(action?: 'closePinned' | 'teardown' | 'markdown'): void {
    const closePinned = action === 'closePinned'
    const teardown = action === 'teardown'
    const request = ++this.nativeTaskRequest
    this.nativeTaskOpen = this.nativeTaskOpen.then(async () => {
      if (request !== this.nativeTaskRequest) return
      const native = this.nativeTaskSplit
      if (!native || !this.app.workspace.getLeavesOfType('markdown').includes(native.leaf)) return
      const state = native.leaf.getViewState()
      if (state.state?.file !== native.file.path || (state.pinned && !closePinned)) return
      if (teardown && !this.floating) return
      if (action === 'markdown' && native.leaf.view instanceof MarkdownView) await native.leaf.view.save()
      if (!teardown) await this.floating?.leave()
      if (request !== this.nativeTaskRequest || native.leaf.getViewState().state?.file !== native.file.path ||
        (native.leaf.getViewState().pinned && !closePinned)) return
      if (!(await this.unmountNativeTaskProperties()) || request !== this.nativeTaskRequest) return
      const latest = native.leaf.getViewState()
      if (latest.state?.file !== native.file.path || (latest.pinned && !closePinned) || (teardown && !this.floating)) return
      this.nativeTaskSplit = undefined
      this.dropFloat()
      native.leaf.detach()
      if (this.subview instanceof TableView) this.subview.clearTaskHighlight()
      if (action === 'markdown') {
        this.app.workspace.setActiveLeaf(this.leaf, { focus: false })
        await this.plugin.openAsMarkdown(native.file.path)
      }
    }).catch((error: unknown) => {
      console.error('[PM] Could not close native task editor', error)
      new Notice(t('common.somethingWentWrong'))
    }).finally(() => this.floating?.cancelLeave())
  }

  openLinkedTaskDetails(project: Project, id: string, path: string): void {
    if (this.closeActiveTableTask(LINKED_ROW_PREFIX + id)) return
    if (this.nativeTaskProperties) this.closeNativeTaskDetails()
    void this.taskDetails?.openLinked(
      project, id, path, () => this.refreshProject()
    )
  }

  private closeActiveTableTask(rowId: string): boolean {
    if (!(this.subview instanceof TableView) || this.taskDetails?.sideRowId !== rowId) return false
    void this.taskDetails.close()
    return true
  }

  private addTask(anchor: HTMLElement, defaults?: Parameters<typeof openTaskModal>[2]['defaults']): void {
    const scope = this.projectScope
    if (!scope?.primary) return
    const open = (project: Project): void => {
      openTaskModal(this.plugin, project, {
        defaults,
        onSave: async () => {
          await this.refreshProject()
        }
      })
    }
    if (!scope.isMulti) {
      open(scope.primary)
      return
    }
    const menu = new Menu()
    for (const project of scope.projects) {
      menu.addItem((item) =>
        item
          .setTitle(project.title)
          .setIcon('plus')
          .onClick(() => open(project))
      )
    }
    showMenuBelow(menu, anchor)
  }

  private renderCurrentView(revealTrackedTask = false): void {
    const scope = this.projectScope
    if (!scope?.primary) return

    const historyWeek = this.subview instanceof WorkHistoryView ? this.subview.weekOffset : 0
    let savedGanttScroll: ReturnType<GanttView['getScrollPosition']> | null = null
    let savedGanttLabelWidth: number | null = null
    if (this.currentView === 'gantt' && this.subview instanceof GanttView) {
      savedGanttScroll = this.subview.getScrollPosition()
      savedGanttLabelWidth = this.subview.getLabelWidth()
    }

    let savedTableScrollTop: number | null = null
    if (this.currentView === 'table' && this.subview instanceof TableView) {
      savedTableScrollTop = this.subview.getScrollTop()
    }

    this.takePendingTaskClick()
    this.subview?.destroy?.()
    this.bodyEl.empty()
    this.bodyEl.removeClass('pm-gantt-view', 'pm-table-view', 'pm-kanban-view')
    this.subview = null

    switch (this.currentView) {
      case 'table': {
        const phone = Platform.isPhone
        const fields = phone ? this.phoneTableFields() : this.fields
        const table = new TableView(
          this.bodyEl,
          scope,
          this.plugin,
          () => this.refreshProject(),
          this.query,
          this.sort,
          this.tableManualOrder,
          safeAsync(async () => {
            this.syncHeader()
            await this.persistFilter()
          }),
          this.keyScope,
          fields,
          () => (phone ? this.handlePhoneTableFields(fields) : this.handleTableWidthChange())
        )
        if (savedTableScrollTop !== null) table.setPendingScrollTop(savedTableScrollTop)
        this.subview = table
        break
      }
      case 'timeline':
        this.subview = new WorkHistoryView(this.bodyEl, scope, this.plugin, this.query, historyWeek)
        break
      case 'gantt': {
        if (!this.editingGantt) {
          this.bodyEl.createDiv('pm-timeline-edit').createEl('button', {
            text: t('projectTimeline.editSchedule'),
            attr: { type: 'button' }
          }).onclick = () => {
            this.editingGantt = true
            this.renderHeader()
            this.renderCurrentView()
          }
          this.subview = new ProjectTimelineView(this.bodyEl.createDiv(), scope, this.plugin, this.query)
          break
        }
        const gantt = new GanttView(
          this.bodyEl,
          scope,
          this.plugin,
          () => this.refreshProject(),
          this.query,
          this.granularity,
          this.keyScope,
          this.fields,
          this.zoom,
          this.nonWorkingDays,
          (zoom) => {
            this.zoom = zoom
            this.rememberZoom()
          }
        )
        if (savedGanttScroll) gantt.setPendingScroll(savedGanttScroll)
        if (savedGanttLabelWidth !== null) gantt.setLabelWidth(savedGanttLabelWidth)
        this.subview = gantt
        break
      }
      case 'kanban':
        this.subview = new KanbanView(
          this.bodyEl,
          scope,
          this.plugin,
          () => this.refreshProject(),
          this.query,
          this.sort,
          this.group,
          this.fields,
          (anchor) => this.openGroup(anchor)
        )
        break
    }
    this.bodyEl.toggleClass('pm-content--kanban', this.currentView === 'kanban')
    const view = this.subview
    const tracked = revealTrackedTask ? this.trackedTaskId : undefined
    const rendered = view?.render(tracked)
    if (view && tracked) {
      void safeAsync(async () => {
        await rendered
        if (this.subview !== view || this.trackedTaskId !== tracked) return
        await view.revealTask?.(tracked)
        if (this.subview !== view || this.trackedTaskId !== tracked) return
        const task = CSS.escape(tracked)
        this.bodyEl.querySelector(`[data-task-id="${task}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })()
    }
  }

  /**
   * Re-render from the projects in memory. Coalesced, so a mutation reporting back
   * through both its own callback and the store's change event paints once.
   */
  refreshProject(): Promise<void> {
    if (this.pendingRefresh) return this.pendingRefresh
    this.pendingRefresh = new Promise((resolve) => {
      window.setTimeout(() => {
        this.pendingRefresh = null
        if (this.projectScope?.primary) {
          if (this.subview?.refresh) this.subview.refresh()
          else if (this.subview) this.subview.render()
          else this.renderCurrentView()
          this.syncHeader()
        }
        resolve()
      }, 0)
    })
    return this.pendingRefresh
  }
}
