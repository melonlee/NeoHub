<div align="center">

[![NeoHub · An AI workspace for shared interests](docs/media/en/cover.webp)](docs/media/en/tour.mp4)

# NeoHub

**Create with AI. Find your people. Build a library you can use again.**

**English** · [简体中文](README.zh-CN.md) · [36-second tour](docs/media/en/tour.mp4) · [Quick start](#quick-start) · [Setup](#connect-your-services)

`Web`　`macOS · Apple Silicon`　`Admin console`　`Self-hosted`　`0.1.4`

</div>

A flash of blue crosses the river on Saturday morning. You get a blurry photo and jot down a few words. A week later, your birding club wants to make a field guide. Can you still find that observation?

NeoHub brings three parts of creative work together.

| Create with AI | Join an interest group | Grow a personal library |
| --- | --- | --- |
| Turn rough notes into files, illustrate them, or talk through an edit. | Compare observations with people who share your interests. Collect references on a group shelf. | Pick a file or illustration from a past project and bring it into a new conversation. |

> **Self-hosted preview** · Project licensing and runtime distribution are still under review. See [distribution](#distribution) before installing the agent or sharing a build.

## From a single sighting to a field guide

### Create with AI

“Saturday, 7:10 am. Willow Bridge. Blue back, orange chest. Dived from a low branch.” Ask Chat to organize the details, add a question for next time and save the entry as a Markdown file.

![Chat turns rough observations into a field journal entry](docs/media/en/chat.webp)

Open Draw in the composer, choose a landscape frame and describe the bird. Download the illustration or use it as the reference for your next edit.

![A woodblock illustration of the kingfisher](docs/media/en/draw.webp)

If an edit is easier to say, switch to Build. Explain what goes on each side of a field card and start a file task by voice.

![Build on standby with a sample voice request](docs/media/en/build.webp)

### Find your people

One member caught the dive on camera. Another noted the perch. A group manager can add notes to the shared shelf, where newcomers can read them and ask the group assistant questions with citations.

![A birding group comparing notes alongside a shared shelf](docs/media/en/groups.webp)

### Build a library you can use again

A week later, select the illustration and notes in a fresh chat. Ask for a field card for new members. The same materials can become a walking guide next month. **Your personal Library and the group shelf are separate.** Joining a group keeps your personal files private.

![Choosing an illustration and field notes for a new chat](docs/media/en/library.webp)

### Host your own community

Approve groups, issue invite codes, assign roles and review usage. Start with a few friends and decide when to bring more people in.

![An approved birding group in the admin console](docs/media/en/admin.webp)

The tour shows the actual web interface with fictional accounts, scripted responses and prepared artwork. Build shows a sample request on the standby screen. No live call was recorded. The example birding group is not installed by default.

## Quick start

Tested on an Apple Silicon Mac with Node.js 24, npm 11, Git and Xcode Command Line Tools. Use a fresh data directory. Keep an existing local environment file if you have one.

```sh
npm ci
cp -n .env.example .env.local
```

1. Set `FANTASY_ADMIN_EMAILS` in `.env.local` to your own email. Keep `FANTASY_HOST=127.0.0.1`. To load example groups, set `FANTASY_LAB_GROUP_SEEDS=1` before first launch.
2. Run `npm run dev`. Open [sign up](http://127.0.0.1:5173/signup) and register with the listed email, leaving the invite code blank. **Email ownership is not verified.** Complete setup locally and protect registration before exposing the server.
3. Open Admin from the sidebar. The initial admin gets Pro access. Free and Pro are usage tiers assigned by the administrator. Build voice, HD images and group creation require Pro.

You can explore accounts, navigation, groups and the empty Library without a provider. For web-only development, use `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci` if Electron fails to download. The desktop app needs its binary installed.

## Connect your services

Set secrets only in the server environment. Restart after changes. Keep keys out of browser variables and desktop builds.

| Feature | Variables | Requirements |
| --- | --- | --- |
| Chat, Build tasks and group assistant | `MODEL_CROSS_URL`, `MODEL_CROSS_KEY`, `MODEL_CROSS_MODEL`, `FANTASY_MODELS` | OpenAI-compatible model listing and tool calls. Replace the wildcard with allowed model IDs before granting access. |
| Draw and edit | `IMAGE_API_URL`, `IMAGE_API_KEY`, `IMAGE_MODEL`, `IMAGE_EDIT_MODEL` | Images generation and edits with Base64 responses. The edit model defaults to the generation model. |
| Build voice | `SEEDUPLEX_API_KEY` | Seeduplex and microphone permission |

Chat and Build file tasks need the agent runtime, Bun 1.3+ and the system sandbox. After reviewing [distribution](#distribution), run `npm run agent:setup`, then `npm run agent:smoke` to test the runtime with a mock provider. Repeat setup after moving the checkout.

### Web and Mac

Run `npm run build` and `npm start` for the [web app and API](http://127.0.0.1:3001). In a second terminal, run `npm run desktop`. Rebuild after UI changes. To use a remote server, supply an HTTPS origin in `FANTASY_CLOUD_URL` when launching Electron.

| | Web | macOS |
| --- | --- | --- |
| Conversations, files and task execution | On the host, with data in `.neohub/` | On this Mac, with access to selected local files and folders |
| Accounts, groups, allowances and administration | Self-hosted server | Same server |

The configured providers receive relevant requests. The Mac client uses the `~/NeoHub` workspace and `~/Library/Application Support/NeoHub` data paths. Full access permits local file and network operations. Desktop usage reporting is opt-in via `FANTASY_USAGE_REPORTS=1`. Web activity is recorded on the host. Do not point this snapshot at an earlier product database.

### Checks

```sh
npm run build
npm test
# Optional, after agent setup
FANTASY_TEST_CCB_REAL=1 npm test
npm run agent:smoke
```

## Distribution

No project-wide license has been granted in this snapshot. The pinned CCB runtime describes educational and research use in its [upstream README](https://github.com/claude-code-best/claude-code/blob/77a7934e15d69da13879112ed7db695c9ee7a52a/README_EN.md#license). The source archive excludes the runtime and includes integration scripts and patches. Desktop packaging embeds the runtime. Resolve redistribution rights before release. See [scope and release checks in Chinese](docs/open-source-scope.md).
