import { Button } from '@dynatrace/strato-components/buttons';
import { MessageContainer, ProgressCircle } from '@dynatrace/strato-components/content';
import { Switch, ToggleButtonGroup } from '@dynatrace/strato-components/forms';
import { AppHeader, PageLayout } from '@dynatrace/strato-components/layouts';
import React from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { RANGES, StoreProvider, useStore } from './data/store';
import { Cases } from './pages/Cases';
import { Overview } from './pages/Overview';
import { Recommendations } from './pages/Recommendations';
import { Setup } from './pages/Setup';
import { Signals } from './pages/Signals';
import { Technical } from './pages/Technical';
import { Unidentified } from './pages/Unidentified';
import './styles.css';

const TABS = [
  ['/', 'Overview'], ['/cases', 'Cases'], ['/unidentified', 'Unidentified'], ['/signals', 'Signals'],
  ['/recommendations', 'Recommendations'], ['/setup', 'Data setup'], ['/technical', 'Technical design'],
] as const;

const Header = () => {
  const { pathname } = useLocation();
  return (
    <AppHeader>
      <AppHeader.Navigation>
        <AppHeader.Logo as={Link} to="/" appName="Impossible Travel" />
        {TABS.map(([to, label]) => (
          <AppHeader.NavigationItem key={to} as={Link} to={to} isSelected={to === '/' ? pathname === '/' : pathname.startsWith(to)}>{label}</AppHeader.NavigationItem>
        ))}
      </AppHeader.Navigation>
    </AppHeader>
  );
};

const Controls = () => {
  const { demo, setDemo, range, setRange, loading, refresh, result } = useStore();
  return (
    <div className="page-head">
      <div className="row">
        <Switch value={demo} onChange={setDemo}>Demo mode</Switch>
        {demo && <span className="tag demo-tag">Invented data. No queries are run</span>}
        {!demo && loading && <span className="row muted"><ProgressCircle size="small" aria-label="Loading" /> Running queries</span>}
      </div>
      {!demo && (
        <div className="row">
          <ToggleButtonGroup value={range} onChange={setRange} aria-label="Time window">
            {RANGES.map((r) => <ToggleButtonGroup.Item key={r.id} value={r.id}>{r.label}</ToggleButtonGroup.Item>)}
          </ToggleButtonGroup>
          <Button onClick={refresh} disabled={loading && !!result}>Refresh</Button>
        </div>
      )}
    </div>
  );
};

const Notices = () => {
  const { demo, error, settingsError, result, loading, setDemo } = useStore();
  if (demo) return null;
  const failed = result?.runs.filter((r) => r.error) ?? [];
  const hidden = result?.coverage.reduce((n, c) => n + (c.hiddenUser ?? 0), 0) ?? 0;
  const empty = result && !loading && result.health.every((h) => h.records === 0) && failed.length === 0;
  return (
    <>
      {error && <MessageContainer variant="critical"><MessageContainer.Title>Live data could not be loaded</MessageContainer.Title><MessageContainer.Description>{error}</MessageContainer.Description></MessageContainer>}
      {settingsError && <MessageContainer variant="warning"><MessageContainer.Title>Settings could not be read, so defaults are in use and no log source is connected</MessageContainer.Title><MessageContainer.Description>{settingsError}</MessageContainer.Description></MessageContainer>}
      {failed.length > 0 && (
        <MessageContainer variant="warning">
          <MessageContainer.Title>{`${failed.length} of ${result?.runs.length} queries failed, so results are incomplete`}</MessageContainer.Title>
          <MessageContainer.Description>{failed.map((r) => `${r.title}: ${r.error}`).join(' · ')}</MessageContainer.Description>
        </MessageContainer>
      )}
      {hidden > 0 && (
        <MessageContainer variant="warning">
          <MessageContainer.Title>{`You cannot see the user of ${hidden === 1 ? '1 session' : `${hidden} sessions`}, so cases may be missing`}</MessageContainer.Title>
          <MessageContainer.Description>
            Dynatrace recorded a user ID, but hides it from your account. Ask an admin for this permission: <code>ALLOW storage:fieldsets:read WHERE storage:fieldset-name="builtin-sensitive-user-events-and-sessions";</code>
          </MessageContainer.Description>
        </MessageContainer>
      )}
      {empty && (
        <MessageContainer variant="neutral">
          <MessageContainer.Title>No RUM sessions or log records in this time window</MessageContainer.Title>
          <MessageContainer.Description>
            Turn on RUM with user identification, or <Link to="/setup">connect a log source</Link>. <Button onClick={() => setDemo(true)}>Look around in demo mode</Button>
          </MessageContainer.Description>
        </MessageContainer>
      )}
    </>
  );
};

/** Pages that explain or configure work without data. The others wait for the first result. */
const Data = ({ children }: React.PropsWithChildren) => {
  const { result, error } = useStore();
  if (result) return <>{children}</>;
  return error ? null : <div className="row muted"><ProgressCircle aria-label="Loading" /> Loading live data</div>;
};

export const App = () => (
  <StoreProvider>
    <PageLayout>
      <PageLayout.Header><Header /></PageLayout.Header>
      <PageLayout.Content>
        <main className="app">
          <Controls />
          <Notices />
          <Routes>
            <Route path="/" element={<Data><Overview /></Data>} />
            <Route path="/cases" element={<Data><Cases /></Data>} />
            <Route path="/cases/:id" element={<Data><Cases /></Data>} />
            <Route path="/unidentified" element={<Data><Unidentified /></Data>} />
            <Route path="/signals" element={<Data><Signals /></Data>} />
            <Route path="/recommendations" element={<Data><Recommendations /></Data>} />
            <Route path="/setup" element={<Setup />} />
            <Route path="/technical" element={<Technical />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </PageLayout.Content>
    </PageLayout>
  </StoreProvider>
);
