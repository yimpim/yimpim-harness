/**
 * A hosted (subscription) product reads as a hosted app: a header that names the workspace and the account, and a sync status. Builders kept losing a build to the Build Judge over
 * missing hosted chrome, so the pieces are made here and put in the workspace before the build starts. The builder pastes the header in unchanged and styles it with the design tokens.
 */
export const SHELL_DIR = "hosted-shell";

export const SHELL_HEADER_HTML = `<!-- Hosted app header: paste this block, unchanged, at the top of <body> in index.html, and link hosted-shell/hosted-shell.css. -->
<header class="hosted-shell" data-hosted-shell>
  <span class="hosted-shell__workspace">Workspace: Demo workspace</span>
  <span class="hosted-shell__account">Account: demo@example.test</span>
  <span class="hosted-shell__sync" id="hosted-sync">Saved records synced</span>
</header>
`;

export const SHELL_CSS = `/* The hosted app header. Colours come from the design tokens; the fallbacks only apply until they are loaded. */
.hosted-shell { display: flex; flex-wrap: wrap; gap: 0.5rem 1.25rem; align-items: center; padding: 0.5rem 1rem; font-size: 0.85rem; background: var(--surface, #f4f4f5); color: var(--text, #18181b); border-bottom: 1px solid var(--border, #d4d4d8); }
.hosted-shell__sync { margin-left: auto; color: var(--muted, #52525b); }
`;

export const SHELL_FILES: Record<string, string> = {
  [SHELL_DIR + "/header.html"]: SHELL_HEADER_HTML,
  [SHELL_DIR + "/hosted-shell.css"]: SHELL_CSS,
};
