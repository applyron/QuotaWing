import { CodexAccountPanel } from '@/components/CodexAccountPanel';
import { createRouteErrorBoundary } from '@/components/RouteErrorState';

export function AccountsPage() {
  return (
    <div className="page-shell space-y-4" data-testid="accounts-page">
      <CodexAccountPanel />
    </div>
  );
}

export const AccountsPageErrorBoundary = createRouteErrorBoundary('accounts-route-error-state');
