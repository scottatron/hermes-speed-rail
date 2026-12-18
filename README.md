# Speed Rail

Speed Rail puts your recent Hermes sessions in one list, newest first. It sits in a tab next to Chats, so you can see what's running across profiles and gateways without leaving the conversation you're in.

## Get started

Copy [`plugin.js`](plugin.js) into `~/.hermes/desktop-plugins/rail/` (or use your own `HERMES_HOME` if you've set one). From a local copy of this repo:

```sh
plugin_dir="${HERMES_HOME:-$HOME/.hermes}/desktop-plugins/rail"
mkdir -p "$plugin_dir"
cp plugin.js "$plugin_dir/plugin.js"
```

Click the clock icon in the sidebar or run **Open Speed Rail** from the command palette. Both open the tab alongside Chats. Click any row to open that session, or keep your hands on the keyboard:

| Key | What it does |
| --- | --- |
| `⌘;` (`Ctrl+;` on Windows and Linux) | Switch focus between Speed Rail and the message composer |
| `j` / `k` or `↓` / `↑` | Move down or up without opening a session |
| `gg` | Jump to the first row |
| `3j` / `3k` | Move three rows down or up; other counts work too |
| `Enter` | Open the focused session |
| `e` | Archive the focused session without deleting its messages |
| `u` | Undo your last archive from Speed Rail, even if the list is empty |

You can also tab into the list or choose **Focus Speed Rail** from the palette. Change the focus and movement bindings in **Settings → Keyboard Shortcuts**. After archiving, focus moves to the next row (or the previous one if you were at the end). Speed Rail remembers one undo until the plugin reloads.

## What shows up

Click a profile globe to show or hide its sessions. A checkmark means the profile is included. All profiles start out visible, and your choices are saved. Profiles with the same name on different gateways have separate filters.

Speed Rail uses your existing gateway connections. It fetches up to 75 recent sessions per profile and refreshes on gateway activity and every 15 seconds while the tab is open. It's a snapshot of recent activity, not a complete history. Live status depends on what each gateway reports. If a session has no project name, the row shows the workspace or repository folder instead.

## Development

Desktop supplies the plugin SDK at runtime, so there's no build step. Run `node --check plugin.js` to check syntax and `node --test plugin.test.cjs` to run the tests.

## License

[MIT](LICENSE)
