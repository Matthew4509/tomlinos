// The tool groups, in the order the model is shown them. A new group (Documents, Sheet, Images, CAD, Help...) is a new
// file in groups/ exporting its ToolGroup, and one line here: the loop, the forms and the rules do not change.
import { appsGroup } from './groups/apps.ts';
import { cadGroup } from './groups/cad.ts';
import { documentsGroup } from './groups/documents.ts';
import { filesGroup } from './groups/files.ts';
import { helpGroup } from './groups/help.ts';
import { imagesGroup, newPictureGroup } from './groups/images.ts';
import { moreGroup } from './groups/more.ts';
import { pdfGroup } from './groups/pdf.ts';
import { savingGroup } from './groups/save.ts';
import { sheetGroup } from './groups/sheet.ts';
import type { ToolGroup } from './types.ts';

export const GROUPS: readonly ToolGroup[] = [appsGroup, filesGroup, documentsGroup, sheetGroup, pdfGroup, newPictureGroup, imagesGroup, cadGroup, savingGroup, moreGroup, helpGroup];
