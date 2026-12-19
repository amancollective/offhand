<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/offhand-logo.svg">
    <img src="assets/brand/offhand-logo-on-light.svg" alt="Offhand" width="300">
  </picture>
</p>

<p align="center"><b>Test ten ad angles this week, not two a month.</b><br>Offhand turns a product brief into short creator-style video ads with AI presenters, using your own keys for video models from OpenAI, fal or Replicate. Hooks, scripts, captions and an AI label included. You host it.</p>

<p align="center">
  <a href="#install-it"><b>Install it</b></a> ·
  <a href="https://amancollective.github.io/offhand/app/">Try the demo</a> ·
  <a href="#how-to-use-it">How to use it</a> ·
  <a href="#use-it-honestly">Use it honestly</a>
</p>

![The Offhand studio: a script for each angle with its hook highlighted, clip lengths and the estimated cost, and one line flagged because it reads as a made-up customer's experience.](docs/example.png)

## What it does

New creator videos take weeks of briefs, shipping product and waiting, and most of them flop. Offhand helps you find the hooks that work first, so you know where to spend on real creators.

- **Ten angles from one brief.** Describe your product once: what it does, who it's for, the problem it solves and a few facts. Offhand writes a script for each angle (problem first, three reasons, POV, before you buy, how it works and more), split into clips the model can make. Edit any line.
- **AI presenters you describe.** "A woman in her late twenties with curly hair, in a bright kitchen." Invented people, never real ones.
- **Your video models, your keys.** Sora through OpenAI, or any video model on [fal](https://fal.ai) or [Replicate](https://replicate.com). You pay those services directly, at their prices. Offhand adds nothing on top.
- **Finished videos.** Offhand makes each clip, then joins them into one video with captions and an "AI-generated" label, in vertical, square or horizontal. Download the video, each clip, and the captions as an .srt file.
- **No surprise bills.** You set how many seconds of video Offhand may ask for each month, and it won't start anything past that. If you enter what a model costs per second, every script shows an estimate before you make it.
- **A claims check.** Offhand flags lines where the presenter sounds like a real customer ("I tried this for two weeks"), promises results ("guaranteed") or needs proof ("clinically proven").

[Try the demo](https://amancollective.github.io/offhand/app/) with a made-up product. The videos there are placeholders: nothing is sent to a video service and nothing is saved.

## Use it honestly

An AI presenter has never used your product, and isn't a real person. Offhand is built around that:

- Scripts have the presenter talk *about* the product, never as a made-up customer.
- Lines that sound like personal experience, or describe a real person, are flagged, and Offhand asks you to look again before it makes them.
- Finished videos carry an "AI-generated" label unless you turn it off.

Fake testimonials are against the law in many places. In the US, the FTC's rule on fake reviews and testimonials covers ones from people who don't exist, including AI-generated ones. Ad platforms also have their own rules about AI-generated people and labels, so check them before you run anything. The claims check catches common phrasings, not everything: you're responsible for what your ads say. This isn't legal advice.

## Install it

Pick one way. You'll also need an account and API key with at least one video service.

### On Render

1. Fork this repository on GitHub.
2. In [Render](https://render.com), click **New**, then **Blueprint**, and pick your fork. Render reads `render.yaml` and builds Offhand with ffmpeg included, with a disk for your videos. The disk needs one of Render's paid plans; on the free plan every video would be lost when the app restarts.
3. Render asks for your video service keys. Fill in the ones you have and leave the rest empty, or add them later in Offhand's **Settings**.
4. Open your app's address and sign in. The password is the `OFFHAND_PASSWORD` value Render made for you, under **Environment**.

### With Docker

```bash
docker build -t offhand .
docker run -d -p 8080:8080 -v offhand-data:/data \
  -e OFFHAND_PASSWORD='choose-a-long-password' \
  offhand
```

The image includes ffmpeg.

### On your own computer

You need [Node.js](https://nodejs.org) 22 or newer, and [ffmpeg](https://ffmpeg.org/download.html) to join clips into one video (on a Mac with Homebrew, `brew install ffmpeg`).

```bash
git clone https://github.com/amancollective/offhand.git
cd offhand
npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password, the studio only opens on the computer running it.

## Set up a video service

Open **Settings** in Offhand.

| Service | Key | Models |
| --- | --- | --- |
| **OpenAI** | An API key from your OpenAI account, with access to the video API. | `sora-2` and `sora-2-pro`. Clips of 4, 8 or 12 seconds, vertical or horizontal. |
| **fal** | A key from your fal dashboard. | Any video model, by the name on its fal page, like `fal-ai/veo3/fast`. |
| **Replicate** | An API token from your Replicate account. | Any video model, as `owner/name`, like `google/veo-3-fast`. |

Models on fal and Replicate each take slightly different settings. Offhand sends the prompt, the shape (`aspect_ratio`) and the clip length (`duration`), and the product photo when you ask for it. For anything else a model needs, such as `"generate_audio": true` or a resolution, add it under the model's **Extra settings** as JSON. Check the model's page for the clip lengths it supports and enter them under **Lengths**.

Pick a model that makes speech with lip-sync if you want the presenter to talk. Not every video model does.

**Cost per second** is optional and only for the estimate: copy it from the service's pricing page. Offhand doesn't know what any service charges, and prices change.

## How to use it

1. **Products.** Add your product: its name, what it does (starting with a verb), who it's for, the problem it solves, and at least two facts you can back up. Add a photo if you'd like the first clip to start from it.
2. **Presenters.** Two are ready to use. Add your own: how they look, sound, and where they are.
3. **Make.** Pick the product, presenter, model, shape and look, then press **Write the scripts**. Edit any line, change clip lengths, and press **Make this video** on the ones you like.
4. **Videos.** Clips usually take a few minutes. When they're all done, press **Join into one video**, then download it. If a clip comes out wrong, press **Make again**.
5. **Test.** Run the videos as ads, see which hooks hold attention, and take the winners to real creators.

Every clip you start counts toward the monthly limit, including ones the service turns down or that come out wrong, because most services charge for them anyway.

## Keeping things safe

- **Keys stay on your server.** Keys you enter are kept in the data folder (readable only by the account running Offhand) and are never sent back to the browser. You can also set them as environment variables instead.
- **Your studio, your files.** Products, scripts and videos stay on your server. Prompts go only to the video service you picked.
- **Back up the data folder** if you want to keep your videos.

## Settings

| Setting | What it does |
| --- | --- |
| `OFFHAND_PASSWORD` | Your studio password. Needed on any server. |
| `OFFHAND_OPENAI_KEY`, `OFFHAND_FAL_KEY`, `OFFHAND_REPLICATE_KEY` | Optional. Video service keys, instead of entering them in **Settings**. |
| `OFFHAND_SECRET` | Optional. Signs your sign-in cookie. Set a long random value so sign-ins survive restarts. |
| `OFFHAND_DATA_DIR` | Where everything is kept. Default `./data`. |
| `OFFHAND_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `OFFHAND_CAPTION_FONT` | Optional. A `.ttf` or `.otf` font file for captions. The built-in font covers Latin letters; use another for other scripts. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

## Making changes

```bash
npm test     # scripts, the claims check, the three video services (pretend ones), limits and joining clips with ffmpeg
```

The angles are in `src/scripts.js` and the claims check in `src/claims.js`: both plain lists that are easy to read and change. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Want help?

Offhand is made by **Aman Dudeja**. If you'd like it set up for your brand, or help reading what your ad tests are telling you and the rest of your growth numbers from a fractional CFO, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Offhand is released under the [GNU Affero General Public Licence v3](LICENSE). You can use it for your own brand for free, and change it however you like. If you offer a changed version to other people as a service, you have to share your changes under the same licence. We chose the AGPL because this is a natural product for someone to resell as a hosted service, and we'd like improvements to come back to everyone.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md) and [assets/fonts](assets/fonts)). Sora, Veo and other model names belong to their makers, and Offhand isn't connected with OpenAI, fal, Replicate or any model maker. The product in the demo is made up. The Offhand name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome, especially new angles, better claims checks and support for more video services. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
