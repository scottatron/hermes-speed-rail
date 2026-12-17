# Rail

Rail is a Hermes Desktop plugin for watching recent session activity in one list, newest first. It has no collapsible groups. Click a row to open its session in the owning profile and gateway.

Rail uses the Desktop SDK and your existing gateway connections. It does not create, archive, or edit sessions. The timeline is a recent-session snapshot, not an event log: it fetches up to 75 stored sessions per profile route and refreshes on gateway activity and every 15 seconds while open. Live status depends on what each gateway exposes. Project labels use the workspace folder or repository root when a project name is unavailable.

## Development

Run `node --check plugin.js` to check syntax. Rail is a standalone Desktop plugin with no build step; the SDK is supplied by Hermes Desktop at runtime.
