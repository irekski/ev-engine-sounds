# Coldstart: free engine sounds for quiet cars

A static web app that gives an electric car an engine sound. Open it in a car's built-in browser (landscape) or on a
phone over Bluetooth. The sound follows real GPS speed, shifts through virtual gears, and has a hold-to-rev button and a
parked demo mode. Free, no accounts, no backend, no cookies.

![Landscape in-car layout with the V8 sound and the prairie scene](docs/car-2-v8-prairie-driving.png)

## Audio licensing: there are no audio files

**Every sound is synthesized live in the browser with the Web Audio API** (oscillators, periodic waves, noise, filters
and waveshapers; see `public/js/audio.js` and the five sound definitions in `public/js/profiles.js`). The repository
contains **no recordings, samples or audio files of any kind** (a git history search for wav/mp3/ogg/m4a/flac/aac files
found none), so there is nothing third-party to license or redistribute. The one "silent" track used to register the
page as a media player is generated in code at runtime. The sounds, scenes and layout are original work released under
the MIT licence below.

Fonts are self-hosted under the SIL Open Font Licence (licence files are in `public/fonts/`): Big Shoulders Display and
Barlow Semi Condensed.

## Features

- 5 synthesized sounds (V8, six, turbo four, electric, sci-fi), each with its own gear ratios, idle and redline
- Speed -> gear -> RPM model with an automatic gearbox, estimated throttle, shift torque-cut, rev-match and overrun crackle
- GPS speed smoothing with a spike gate and a position-only fallback
- Manual mode with media-key shifting, parked demo mode, hold-to-rev button
- 3 canvas scenes rendered at the display's own resolution, with adaptive quality on slow devices
- Background play through a media-stream `<audio>` element and Media Session, wake lock
- Optional cookieless Cloudflare Web Analytics (off unless you set a token)

## What is in the box

| Path | What |
| --- | --- |
| `public/index.html`, `style.css` | The single page (instrument-cluster UI, intro, settings) |
| `public/js/drivetrain.js` | Speed -> gear -> RPM / load, auto gearbox, demo physics (pure, unit-tested) |
| `public/js/speed.js` | GPS speed smoothing and the position-only fallback (pure, unit-tested) |
| `public/js/audio.js`, `profiles.js` | Web Audio engine and the 5 sound definitions |
| `public/js/scenes.js` | 3 canvas scenes (+ "Plain") |
| `public/js/display.js` | High-DPI canvas sizing and adaptive quality |
| `public/js/platform.js` | localStorage settings, wake lock, Media Session |
| `public/js/config.js`, `analytics.js` | Optional Cloudflare Web Analytics token (empty = off) |
| `public/_headers` | Security headers and CSP; `X-Robots-Tag: noindex` while it is a preview |
| `wrangler.toml` | Worker with static assets (no backend, no secrets) |

## How the gears work

`public/js/drivetrain.js` models a real car: engine rpm = wheel rpm x gear ratio x final drive, where wheel rpm comes
from speed and tyre size. Throttle is estimated from the smoothed change in speed. Gentle driving upshifts at roughly
2100-2500 rpm; hard acceleration holds each gear near the redline. By default the engine winds down with your speed
instead of downshifting ("Smooth coast" in Settings).

## Run locally

```sh
npm install
npm test               # unit tests: speed -> RPM/gear mapping, GPS smoothing/fallback
npm run test:browser   # headless Chrome (set CHROME_PATH if needed): audio graph, GPS paths, Media Session
npm run dev            # local Worker on http://localhost:8790
npm run shots          # screenshots into docs/
```

## Deploy (Cloudflare Workers, free plan)

```sh
npx wrangler login
npx wrangler deploy
```

`wrangler.toml` has no account id; Wrangler uses the account you are logged in to. Rename the Worker in `wrangler.toml`
if you like. While it is a preview the page has `<meta name="robots" content="noindex">` and an `X-Robots-Tag` header;
remove both (`public/index.html`, `public/_headers`) before sharing it publicly.

### Visit counts (optional)

Create a site in Cloudflare Web Analytics, copy the token from its snippet into `CF_BEACON_TOKEN` in
`public/js/config.js`, and redeploy. The beacon is added only when the token is a valid 32-character hex string. Until
then nothing is counted. The CSP in `public/_headers` already allows the Cloudflare beacon.

## Things that need testing in a real car

Written with Chrome-standard APIs but unproven in-car: background playback, scroll-wheel shifting via media keys,
`coords.speed` GPS accuracy, timers while backgrounded, wake lock and layout fit. Sound quality was only checked
numerically; judge the sounds by ear.

## Licence

MIT. See [LICENSE](LICENSE).
