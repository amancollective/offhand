# Contributing to Offhand

Thanks for helping. Offhand writes ads that real people will see. Changes that keep scripts honest, costs predictable and the studio simple are the easiest to accept.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Offhand uses only what comes with Node. To join clips into one video it needs ffmpeg on the same computer.

```bash
npm run dev     # the studio at http://localhost:8080
npm test        # run the tests (they use pretend video services)
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: products, presenters, scripts, videos and settings. |
| `src/scripts.js` | Turns a product brief into hooks and scripts, split into scenes. Runs in the browser too. |
| `src/claims.js` | Flags lines an AI presenter shouldn't say, like made-up personal experience or promised results. Runs in the browser too. |
| `src/prompt.js` | Writes the prompt each video model gets for a scene. |
| `src/providers.js` | Starts and checks video jobs on OpenAI, fal and Replicate. |
| `src/ffmpeg.js` | Joins clips into one video with captions and the AI label. |
| `src/store.js` | Products, presenters, videos and settings, kept as JSON files with videos on disk. |
| `site/app/` | The studio, and the demo. |
| `test/` | Tests using Node's built-in test runner and pretend video services. |

## Guidelines

- **Honest ads.** AI presenters never claim to have used a product, and finished videos carry an AI label unless the user turns it off on purpose.
- **No surprise bills.** Every video shows its length before it starts, and the monthly limit always holds.
- **Keys stay on the server.** API keys are never sent to the browser or written to logs.
- **No dependencies.** The server uses only Node, plus ffmpeg for joining clips; the pages use only the browser.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
