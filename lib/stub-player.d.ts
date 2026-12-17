export interface StubPlayerConfig {
  title: string
  launchUrl: string
  storageKey: string
  passwordHash?: string
  passwordSalt?: string
  isLive?: boolean
  liveReload?: boolean
  courseContent?: string
  startSlide?: string | number
  showHeader?: boolean
  skipGating?: boolean | null
  /** Enforce slide locks and engagement requirements as a learner would meet them. Overrides skipGating. */
  learnerPreview?: boolean
  isDesktop?: boolean
  moduleBasePath?: string
}

export function generateStubPlayer(config: StubPlayerConfig): string
export function escapeHtml(str: string): string
