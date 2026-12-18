// What this release shows. An app named here is left out of the desktop: it is not registered, so no Start menu entry,
// desktop icon, shortcut, key or notice reaches it, and the packager (tools/package.mjs) leaves out its stand-alone
// page. Its code stays in the repository: take the name off this list to bring the app back. The browser tests read
// this list too, so they check the hidden shape now and the whole app once it is back.
// Hidden: the built-in Office Printer (it comes from the app store instead, so it is not there twice) and the game
// Planetziods.
export const HIDDEN_APPS: readonly string[] = ['printer', 'planetziods'];

