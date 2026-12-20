export const enCommon = {
  appName: 'QuotaWing',
  app: {
    loading: 'Loading application',
    alreadyRunning: {
      title: 'QuotaWing is already running',
      description: 'The existing window was focused instead of starting a second instance.',
    },
    networkHint: {
      title: 'No network connection detected',
      description:
        'Network-dependent Codex actions may fail. Local data and settings remain available.',
    },
  },
  statusBar: {
    checking: 'Checking',
    noSession: 'Not signed in',
    codexRefreshLabel: 'Refresh Codex status',
    refreshFailedTitle: 'Codex refresh failed',
    refreshFailedDescription: 'Codex status could not be refreshed.',
  },
  action: {
    retry: 'Retry',
    cancel: 'Cancel',
    openDiagnostics: 'Open diagnostic report',
    close: 'Close',
  },
  a11y: {
    close: 'Close',
    selectAccount: 'Select {{target}}',
  },
  error: {
    generic: 'An unexpected error occurred.',
    offline: "You're offline right now. Reconnect to continue this network action.",
    keychainUnavailable: 'Credential storage is unavailable.',
    credentialKeyConflict:
      'The stored key does not match the encrypted account data. The operation stopped to protect your data.',
    credentialDecryptFailed: 'Stored credentials could not be decrypted.',
    credentialDecryptHint: {
      relogin: 'Sign in to your Codex account again.',
      clearData: 'If the issue persists, remove the affected Codex account and add it again.',
    },
  },
  nav: {
    primary: 'Primary navigation',
    dashboard: 'Dashboard',
    accounts: 'Accounts',
    settings: 'Settings',
  },
  accounts: {
    title: 'Codex Accounts',
    loading: 'Loading Codex accounts',
  },
  commandPalette: {
    title: 'Command Palette',
    shortLabel: 'Quick Commands',
    description: 'Navigate and run safe Codex account actions.',
    placeholder: 'Search pages, actions, or accounts...',
    searchLabel: 'Search commands',
    empty: 'No matching command found.',
    hint: 'Use arrow keys to navigate and Enter to run.',
    groups: { navigation: 'Navigation', actions: 'Account action', accounts: 'Ready account' },
    commands: {
      dashboard: 'Go to Dashboard',
      accounts: 'Go to Accounts',
      settings: 'Go to Settings',
      refreshAll: 'Refresh All Accounts',
      addAccount: 'Add Codex Account',
      activateAccount: 'Activate {{identity}}',
    },
  },
} as const;
