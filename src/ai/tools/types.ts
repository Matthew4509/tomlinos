// The shapes the tool harness shares (src/ai/tools/). A tool is one thing the AI may do: look at something (no card) or
// change something (a card first, "Allow once" or "Not now", pressed by the person). Tools come in groups (Apps, Files,
// and later Documents, Sheet, Images, CAD, Help); each group is a file of its own, listed in groups.ts, so a new group
// is a new file and one line there, never a change to the loop (run.ts), the forms (forms.ts) or the rules (paths.ts,
// fence.ts).
//
// Nothing here touches the page: the host (ToolHost) is what a tool may reach, given by whoever runs the tools (the AI
// conversation pane), so every rule is tested in Node with a stand-in host.
import type { FileSystem } from '../../fs/fs.ts';
import type { DocSurface } from './surfaces.ts';
import type { HelpSearch } from '../help/search.ts';

/** The part of JSON Schema the tools' arguments are written in (and checked against by schema.ts). */
export type ArgSchema =
  | { type: 'string'; description?: string; enum?: readonly string[]; maxLength?: number }
  | { type: 'integer' | 'number'; description?: string; minimum?: number; maximum?: number }
  | { type: 'boolean'; description?: string };

export interface ObjectSchema {
  type: 'object';
  properties: Record<string, ArgSchema>;
  required?: readonly string[];
}

/** Checked arguments: the schema's names, with values of the right kind. */
export type Args = Record<string, string | number | boolean>;

/** A line of a change card: what will change, and in which file or app. */
export interface CardLine {
  what: string;
  where: string;
}

/**
 * A picture a look tool sends (view_image): PNG or JPEG, already made small (at most PICTURE_SIDE a side), as base64.
 * It goes to the model as data, labelled with where it came from (forms.ts), one a call.
 */
export interface ToolPicture {
  mime: 'image/png' | 'image/jpeg';
  base64: string;
  width: number;
  height: number;
  /** What it is, for the label: "view_image /Pictures/house.png". */
  from: string;
}

/** What a tool gives back. `words` are the harness's own; `data` came from the person's files or apps and is fenced. */
export interface ToolOutput {
  ok: boolean;
  words: string;
  data?: { from: string; text: string };
  /** A picture to look at (view_image only), sent to a model that reads pictures. */
  picture?: ToolPicture;
}

/** The window in front, other than the AI's own. */
export interface FrontApp {
  id: string;
  title: string;
  /** The file it shows, when it shows one and the path rules let the AI see it. */
  file: string | null;
}

/** What tools may reach: the signed-in person's files and the desktop's apps, nothing else. */
export interface ToolHost {
  /** The signed-in person's own files (their store; the server keeps each person's apart). */
  readonly fs: FileSystem;
  /** The apps that can be opened on this desktop. */
  apps(): Array<{ id: string; title: string }>;
  /** The app in front, other than the AI's own window; null when none is open. */
  frontApp(): FrontApp | null;
  /** The app the AI was opened from ("Ask..." in its Help menu); null when none. */
  openedFrom(): string | null;
  openApp(id: string, path?: string): Promise<void>;
  /** Moves items to the Recycle Bin (it can put them back). Throws, or returns the reasons any could not go. */
  recycle(paths: string[]): Promise<string[]>;
  /**
   * The documents open in the desktop's windows (surfaces.ts), the front window's first; the AI's own window is never
   * one. Optional: a host with no document apps leaves it out, and the document tools then say nothing is open.
   */
  documents?(): DocSurface[];
  /** The help index (ai/help/search.ts), fetched the first time; null when this copy has none. Optional, as documents. */
  help?(): Promise<HelpSearch | null>;
  /**
   * Lights a menu or button in an app's window for a few seconds so the person can see where it is; it never clicks
   * or opens anything. `app`: the app's id (null: the app Help was asked from, else the one in front).
   */
  showMe?(place: string, app: string | null): { ok: boolean; words: string };
  /**
   * Whether the model of this run reads pictures (a Local runner started with the model's picture file, as it says
   * itself). Left out or false: view_image is not offered, and image_info is the way to look.
   */
  seesPictures?(): boolean;
  /**
   * The person's saving choices, read now: "Allow auto-save" (the AI saves its own edits) and "Keep the original as a
   * .bak". Left out: no auto-save, and a .bak is kept.
   */
  saving?(): Promise<{ auto: boolean; keepBak: boolean }>;
}

/** What a tool run gives each tool. */
export interface ToolContext {
  host: ToolHost;
  signal: AbortSignal;
  /** The most letters of a file one read brings back (the model's context sets it). */
  readLimit: number;
  /** The tool groups of this job beyond the core ones: asked for with use_tools, or offered already (registry.ts). */
  asked?: Set<string>;
}

export interface ToolDef {
  /** snake_case, unique across every group. */
  name: string;
  /** The group's name, as the table in PLAN.md has it ("Apps", "Files"). */
  group: string;
  /** look: runs without a card. change: one card per job, pressed by the person. */
  kind: 'look' | 'change';
  /** For the model: one short sentence. */
  description: string;
  parameters: ObjectSchema;
  /** May run again with the same arguments in one answer (saving again after another change). */
  repeatable?: boolean;
  /** Offered only to a model that reads pictures (ToolHost.seesPictures). */
  needsPictures?: boolean;
  /**
   * A change tool's card line, with every rule the run itself checks (a path outside the person's files is refused
   * here, before any card). Throws ToolRefused with words for the model.
   */
  describe?(args: Args, ctx: ToolContext): Promise<CardLine>;
  run(args: Args, ctx: ToolContext): Promise<ToolOutput>;
}

export interface ToolGroup {
  name: string;
  tools: ToolDef[];
  /**
   * A group beyond the core: it is offered (to every model) only while this says so, such a document being open, or once
   * the model asks for it with use_tools. Left out: a core group, always offered.
   */
  offered?(host: ToolHost): boolean;
}

/** A tool refused what it was asked, in words for the model (and the person). */
export class ToolRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolRefused';
  }
}
