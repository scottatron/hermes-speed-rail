# Speed Rail

Speed Rail is a Hermes Desktop tab alongside Chats for watching recent session activity in one list, newest first. The sidebar icon and **Open Speed Rail** reveal that tab rather than opening a separate page. Click a row to open its session in the owning profile and gateway.

Rail uses the Desktop SDK and your existing gateway connections. The timeline is a recent-session snapshot, not an event log: it fetches up to 75 stored sessions per profile route and refreshes on gateway activity and every 15 seconds while open. Live status depends on what each gateway exposes. Project labels use the workspace folder or repository root when a project name is unavailable.

Click a profile icon above the feed to show or hide its sessions. A checkmark means the profile is included. Rail uses Hermes profile artwork in the filter and next to session titles, with initials on older Desktop versions. Profiles with the same name on different gateways can be toggled separately. Filters are saved, and all profiles are included by default. This changes what Rail displays, not what it fetches.

Tab into the session list or run **Focus Speed Rail** from the command palette to jump to the selected session, or the first row if no selection is visible. While the list is focused, press **j** / **k** (or **↓** / **↑**) to move between visible rows, **gg** to jump to the first row, or type a count before **j** or **k** (e.g. **3j** moves down three rows). Press **Enter** to open the focused session. In Desktop’s **Settings → Keyboard Shortcuts**, you can bind **Focus Speed Rail**, **Speed Rail: Move Up**, and **Speed Rail: Move Down**. The up and down actions only move focus within Rail.

By default, **⌘;** (**Ctrl+;** on Windows and Linux) toggles focus between Rail and the composer. The **Focus Speed Rail** command in the palette always focuses Rail.

Press **e** on a focused session row to archive it without deleting its messages. After the gateway confirms the archive, Rail moves focus to the next visible row, or to the previous row if you were at the end. Holding **e** does not archive multiple sessions. Press **u** while Rail's session list has focus to restore the last session archived from Rail, even if the list is now empty. Rail remembers one undo per plugin load.

## Development

Run `node --check plugin.js` to check syntax. Rail is a standalone Desktop plugin with no build step; the SDK is supplied by Hermes Desktop at runtime.
