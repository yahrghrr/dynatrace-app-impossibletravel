import { DataTable, type DataTableColumnDef } from '@dynatrace/strato-components/tables';
import React, { useMemo } from 'react';
import { RULES } from '../model/scoring';
import type { TravelCase } from '../model/types';
import { BandBadge } from './parts';
import { clock, gapText, speedText, whole } from './format';
import { placeName } from './globe-shared';

interface Props {
  cases: TravelCase[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Hides the user column, for sessions that have none */
  anonymous?: boolean;
}

export const CaseTable = ({ cases, selectedId, onSelect, anonymous }: Props) => {
  const columns = useMemo<DataTableColumnDef<TravelCase>[]>(() => [
    { id: 'band', header: 'Risk', accessor: (c) => c.risk, cell: ({ rowData }) => <DataTable.DefaultCell><BandBadge band={rowData.band} /></DataTable.DefaultCell>, width: 100 },
    { id: 'score', header: 'Score', accessor: 'risk', columnType: 'number', width: 70 },
    { id: 'confidence', header: 'Confidence', accessor: (c) => `${c.confidence}%`, alignment: 'right', width: 105 },
    { id: 'rule', header: 'Rule', accessor: (c) => RULES[c.rule], width: 130 },
    ...(anonymous ? [] : [{ id: 'user', header: 'User', accessor: (c: TravelCase) => c.to.userKey ?? c.from.userKey ?? '', width: '1fr', minWidth: 160 } as DataTableColumnDef<TravelCase>]),
    { id: 'app', header: 'Application', accessor: (c) => c.to.application, width: '1fr', minWidth: 150 },
    { id: 'from', header: 'From', accessor: (c) => placeName(c, 'from'), width: 125 },
    { id: 'to', header: 'To', accessor: (c) => placeName(c, 'to'), width: 125 },
    { id: 'seen', header: 'Seen at B', accessor: (c) => clock(c.to.firstSeen), width: 100 },
    { id: 'gap', header: 'Gap', accessor: gapText, width: 110 },
    { id: 'distance', header: 'Distance', accessor: (c) => `${whole(c.distanceKm)} km`, alignment: 'right', width: 110 },
    { id: 'speed', header: 'Slowest speed', accessor: speedText, alignment: 'right', width: 125 },
  ], [anonymous]);
  const index = cases.findIndex((c) => c.id === selectedId);
  return (
    <DataTable data={cases} columns={columns} fullWidth interactiveRows activeRow={index < 0 ? null : String(index)}
      onActiveRowChange={(row) => onSelect(row === null ? null : (cases[Number(row)]?.id ?? null))}>
      <DataTable.EmptyState>No cases in this time window.</DataTable.EmptyState>
      {cases.length > 10 && <DataTable.Pagination defaultPageSize={10} />}
    </DataTable>
  );
};
