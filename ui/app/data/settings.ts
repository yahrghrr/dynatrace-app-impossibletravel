import { appSettingsObjectsClient } from '@dynatrace-sdk/client-app-settings-v2';
import { stateClient } from '@dynatrace-sdk/client-state';
import { DEFAULT_SETTINGS } from '../model/scoring';
import type { Settings } from '../model/types';
import type { LogSource } from './queries';

const LOG_SOURCE = 'log-source';
const DETECTION = 'detection';

export interface SavedSettings {
  sources: LogSource[];
  detection: Settings;
  detectionObject?: { objectId: string; version: string };
}

export async function loadSettings(): Promise<SavedSettings> {
  const [sources, detection] = await Promise.all(
    [LOG_SOURCE, DETECTION].map((schemaId) =>
      appSettingsObjectsClient.getAppSettingsObjects({ schemaId, addFields: 'value,version', pageSize: 100 })),
  );
  const saved = detection.items[0];
  return {
    sources: sources.items.map((o) => ({ ...(o.value as unknown as LogSource), objectId: o.objectId, version: o.version })),
    detection: { ...DEFAULT_SETTINGS, ...(saved?.value as Partial<Settings> | undefined) },
    detectionObject: saved && { objectId: saved.objectId, version: saved.version },
  };
}

export async function saveSource({ objectId, version, ...value }: LogSource): Promise<void> {
  if (objectId && version)
    await appSettingsObjectsClient.putAppSettingsObjectByObjectId({ objectId, optimisticLockingVersion: version, body: { value: { ...value } } });
  else await appSettingsObjectsClient.postAppSettingsObject({ body: { schemaId: LOG_SOURCE, value: { ...value } } });
}

export async function deleteSource({ objectId, version }: LogSource): Promise<void> {
  if (objectId && version) await appSettingsObjectsClient.deleteAppSettingsObjectByObjectId({ objectId, optimisticLockingVersion: version });
}

export async function saveDetection(value: Settings, object?: { objectId: string; version: string }): Promise<void> {
  if (object)
    await appSettingsObjectsClient.putAppSettingsObjectByObjectId({ objectId: object.objectId, optimisticLockingVersion: object.version, body: { value: { ...value } } });
  else await appSettingsObjectsClient.postAppSettingsObject({ body: { schemaId: DETECTION, value: { ...value } } });
}

export type Review = 'open' | 'expected' | 'confirmed';
const PREFIX = 'case-';

/** Only the hashed case ID and the verdict are stored, because every app user can read app state. */
export async function loadReviews(): Promise<Record<string, Review>> {
  const states = await stateClient.getAppStates({ addFields: 'value', filter: `key starts-with '${PREFIX}'` });
  return Object.fromEntries(states.map((s) => [s.key.slice(PREFIX.length), (s.value ?? 'open') as Review]));
}

export async function saveReview(caseId: string, review: Review): Promise<void> {
  const key = PREFIX + caseId;
  if (review === 'open') await stateClient.deleteAppState({ key });
  // A verdict outlives the default 35 days of RUM data by a little, then goes away with the case.
  else await stateClient.setAppState({ key, body: { value: review, validUntilTime: 'now+60d' } });
}
