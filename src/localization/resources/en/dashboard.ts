export const enDashboard = {
  dashboard: {
    remaining: 'left',
    schedule: {
      title: 'Upcoming resets',
      all: 'All',
      empty: 'No upcoming resets',
      weekly: 'Weekly',
      short: '5 hours',
    },
    tasks: {
      progress: '{{done}}/{{total}} steps',
      title: 'Tasks',
      question: 'Waiting for input',
      approval: 'Waiting for approval',
      both: 'Input and approval needed',
      running: 'Running',
      paused: 'Paused',
      failed: 'Failed',
      complete: 'Completed',
      idle: 'Idle',
      empty: 'No open tasks',
      waiting: '{{count}} awaiting a decision',
      setup: 'Connection settings',
    },
    title: 'Dashboard',
    activeAccounts: {
      kicker: 'Active Codex Account',
      lastRefreshed: 'Last updated · {{date}}',
      stale: 'Out of date · {{date}}',
    },
    states: {
      queryFailed: { title: 'Codex accounts could not be loaded' },
      noActive: {
        title: 'No active account selected',
        description:
          'Your saved accounts are ready. Select the active Codex account before starting work.',
        action: 'Choose Account',
      },
      firstUse: {
        title: 'Connect your first Codex account',
        description:
          'Add an account or import the current Codex session to start quota monitoring and safe switching.',
        action: 'Open Accounts',
      },
    },
    health: {
      kicker: 'System Health',
      unavailable: 'Service status is unavailable. Open details and try again.',
      lastUpdated: 'Updated',
      states: {
        idle: 'Idle',
        starting: 'Starting',
        ready: 'Ready',
        degraded: 'Degraded',
        unsupported: 'Unsupported',
        error: 'Error',
      },
      services: {
        config: 'Config',
        security: 'Credential Storage',
        codex_monitor: 'Codex Monitor',
        orpc_transport: 'ORPC Transport',
      },
      messages: {
        config: {
          idle: 'Configuration has not been checked yet.',
          starting: 'Configuration is being prepared.',
          ready: 'Configuration is ready to use.',
          degraded: 'Some configuration features are unavailable.',
          unsupported: 'Configuration is unsupported on this system.',
          error: 'Configuration could not be loaded.',
        },
        security: {
          idle: 'Credential storage has not been checked yet.',
          starting: 'Secure credential storage is being checked.',
          ready: 'Credentials are protected by the operating system vault.',
          degraded: 'Credential storage is operating with limitations.',
          unsupported: 'Secure credential storage is unavailable on this system.',
          error: 'Credential storage cannot be accessed.',
        },
        codex_monitor: {
          idle: 'The Codex monitor has not run yet.',
          starting: 'The Codex monitor is performing its first check.',
          ready: 'Codex accounts are being monitored in the background.',
          degraded: 'Codex accounts can only be monitored with limitations.',
          unsupported: 'Codex CLI is unavailable on this device.',
          error: 'Codex accounts could not be refreshed.',
        },
        orpc_transport: {
          idle: 'In-app communication has not been established yet.',
          starting: 'In-app communication is being established.',
          ready: 'In-app communication is ready.',
          degraded: 'In-app communication is operating with limitations.',
          unsupported: 'In-app communication is unsupported on this system.',
          error: 'In-app communication could not be established.',
        },
      },
    },
    operationalAlerts: {
      kicker: 'Needs attention',
      emptyTitle: 'No pending alerts',
      emptyDescription: 'No action is needed right now.',
      startingTitle: 'Checking status',
      startingDescription: 'Checking accounts and services.',
      items: {
        service: {
          title: 'Check system services',
          description: 'Open system details to review the affected services.',
        },
        session: {
          title: 'Session could not be verified',
          description: 'Check your Codex session in Accounts.',
        },
        fiveHourRisk: '5-hour quota at or below 5%',
        weeklyRisk: 'Weekly quota at or below 5%',
        quotaRiskHint: 'Check the reset time for {{identity}}.',
        quotaUnknown: {
          title: 'Active account quota is out of date',
          description: 'Refresh the quota in Accounts.',
        },
        codexRequiresLogin: {
          title: 'Sign-in required',
          description: 'Sign in again to use {{identity}}.',
        },
        quotaExhausted: {
          title: 'Quota exhausted',
          description: 'Check the reset time for {{identity}}.',
        },
        quotaLimited: {
          title: 'Low quota',
          description: '{{identity}} has 10% or less remaining.',
        },
        pendingActivation: {
          title: 'Account switch pending',
          description: 'Activation will be applied when the running Codex process finishes.',
        },
      },
    },
  },
} as const;
