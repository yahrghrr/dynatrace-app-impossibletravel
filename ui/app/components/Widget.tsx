import { sendIntent } from '@dynatrace-sdk/navigation';
import { Button } from '@dynatrace/strato-components/buttons';
import { CodeSnippet } from '@dynatrace/strato-components/content';
import { ToggleButtonGroup } from '@dynatrace/strato-components/forms';
import { Flex } from '@dynatrace/strato-components/layouts';
import { Heading, Text } from '@dynatrace/strato-components/typography';
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import type { QueryRun } from '../data/result';
import { useStore } from '../data/store';
import { size, stamp } from './format';

interface WidgetProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  /** IDs of the queries behind this widget. `log` stands for every log source. */
  queries: ('rum-sightings' | 'coverage' | 'people' | 'rum-history' | 'rum-failed-logins' | 'login-pages' | 'log' | 'log-history')[];
  /** What the app does with the rows afterwards */
  then: string;
  className?: string;
  /** Lets the content fill the card, for the globe */
  bleed?: boolean;
}

const DqlPanel = ({ runs, then }: { runs: QueryRun[]; then: string }) => {
  const { demo } = useStore();
  const [id, setId] = useState(runs[0]?.id);
  const run = runs.find((r) => r.id === id) ?? runs[0];
  if (!run) return <Text>No query yet. Connect a log source in Data setup.</Text>;
  return (
    <Flex flexDirection="column" gap={12} className="dql">
      <Flex gap={8} flexWrap="wrap" alignItems="center">
        {runs.length > 1 && (
          <ToggleButtonGroup value={run.id} onChange={setId} aria-label="Query">
            {runs.map((r) => <ToggleButtonGroup.Item key={r.id} value={r.id}>{r.title}</ToggleButtonGroup.Item>)}
          </ToggleButtonGroup>
        )}
        <Button onClick={() => sendIntent({ 'dt.query': run.query, 'dt.timeframe': { from: run.from, to: run.to } }, { recommendedAppId: 'dynatrace.notebooks', recommendedIntentId: 'view-query' })}>
          Open in Notebooks
        </Button>
      </Flex>
      <Text textStyle="small">
        {demo
          ? 'Demo mode: this query was not run. Live mode runs exactly this text.'
          : run.error
            ? `Failed: ${run.error}`
            : `Ran ${stamp(run.ranAt ?? 0)} over ${stamp(Date.parse(run.from))} to ${stamp(Date.parse(run.to))}. ${run.rows.toLocaleString('en-US')} rows in ${(run.ms / 1000).toFixed(1)} s${run.bytes === undefined ? '' : `, ${size(run.bytes)} read`}.${run.truncated ? ' The row limit was reached, so older rows are missing.' : ''}`}
      </Text>
      <CodeSnippet language="dql" showLineNumbers={false} maxHeight={420}>{run.query}</CodeSnippet>
      <Text textStyle="small"><strong>Then, in the app:</strong> {then} See <Link to="/technical">Technical design</Link>.</Text>
    </Flex>
  );
};

export const Widget = ({ title, subtitle, queries, then, className = '', bleed, children }: React.PropsWithChildren<WidgetProps>) => {
  const { result } = useStore();
  const [tab, setTab] = useState('view');
  const runs = (result?.runs ?? []).filter((r) => queries.some((q) => r.id === q || r.id.startsWith(`${q}:`)));
  return (
    <section className={`card ${bleed && tab === 'view' ? 'bleed' : ''} ${className}`}>
      <header className="card-head">
        <div>
          <Heading level={6} as="h2">{title}</Heading>
          {subtitle && <Text textStyle="small" className="muted">{subtitle}</Text>}
        </div>
        <ToggleButtonGroup value={tab} onChange={setTab} aria-label="Show the result or its query">
          <ToggleButtonGroup.Item value="view">View</ToggleButtonGroup.Item>
          <ToggleButtonGroup.Item value="dql">DQL</ToggleButtonGroup.Item>
        </ToggleButtonGroup>
      </header>
      {tab === 'view' ? children : <DqlPanel runs={runs} then={then} />}
    </section>
  );
};
