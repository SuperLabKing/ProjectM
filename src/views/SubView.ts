export interface SubView {
  render(trackedTaskId?: string): void | Promise<void>
  revealTask?(taskId: string): void | Promise<void>
  /** Re-render in place, keeping scroll and selection. Falls back to render(). */
  refresh?(): void
  destroy?(): void
}
