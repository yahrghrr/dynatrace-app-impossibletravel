import React from 'react';
import type { Band } from '../model/types';
import { BAND } from './globe-shared';

export const BandBadge = ({ band }: { band: Band }) => (
  <span className="band"><i style={{ background: BAND[band].color, color: BAND[band].ink }} aria-hidden>{BAND[band].mark}</i>{BAND[band].label}</span>
);

export const Bar = ({ value, color = 'var(--it-accent)', label }: { value: number; color?: string; label: string }) => (
  <div className="track" role="img" aria-label={`${label}: ${Math.round(value)} of 100`}><div style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: color }} /></div>
);

export const PageHead = ({ title, children, actions }: React.PropsWithChildren<{ title: string; actions?: React.ReactNode }>) => (
  <div className="page-head"><div><h1>{title}</h1><p className="muted">{children}</p></div>{actions}</div>
);

export const Figure = ({ value, note }: { value: React.ReactNode; note: React.ReactNode }) => (
  <><div className="big">{value}</div><div className="muted">{note}</div></>
);
