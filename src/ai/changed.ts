// Said when what an AI picker lists may have changed: a key or the Local runner saved or removed, a model saved or
// removed, the person's model list changed. Open pickers (aichat/agentpane.ts) then read it all again. It carries
// nothing: each reader asks the server and the files for itself.
import { Bus } from '../core/bus.ts';

export const aiSettingsChanged = new Bus<void>();
