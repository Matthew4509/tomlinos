// The tool groups, in the order the model is shown them. A new group (Documents, Sheet, Images, CAD, Help...) is a new
// file in groups/ exporting its ToolGroup, and one line here: the loop, the forms and the rules do not change.
import { appsGroup } from './groups/apps.ts';
import { filesGroup } from './groups/files.ts';
import type { ToolGroup } from './types.ts';

export const GROUPS: readonly ToolGroup[] = [appsGroup, filesGroup];
