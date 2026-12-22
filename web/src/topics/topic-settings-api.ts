import { apiParsed } from '../api.ts';
import type { TopicMachineSettings } from '../../../shared/topic-settings.ts';
import { parseTopicLots, parseTopicSettingsView, type TopicSettingsView } from '../../../shared/topic-views.ts';

// [SPEC-TP-8] [SPEC-TP-9] `GET` and `PATCH /api/topic-settings`: the settings of the machine the interface looks at.
// `held` is not sent: it is written in `topics.json`, never by a request.

type MachinePatch = Partial<Omit<TopicMachineSettings, 'held'>>;

export const loadTopicSettings = (): Promise<TopicSettingsView> =>
  apiParsed('/api/topic-settings', parseTopicSettingsView);

export const saveTopicSettings = (patch: MachinePatch): Promise<TopicSettingsView> =>
  apiParsed('/api/topic-settings', parseTopicSettingsView, { method: 'PATCH', body: JSON.stringify(patch) });

export const loadTopicLots = () => apiParsed('/api/topic-lots', parseTopicLots);
