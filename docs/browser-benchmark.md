# Cross-browser JPEG checks

The benchmark runs the application's inspector and analysis workers against the same repository JPEG fixture in Playwright Chromium, Firefox, and WebKit. It records the source hash, decoded dimensions, ELA measurements and display gain, the full JPEG quality curve, stored DCT results, ghost search coverage and candidate, SHA-256 hashes of the statistical evidence PNGs, and elapsed time. Hashing runs after timing stops. Compare hashes within the same engine and version because PNG encoders may differ across browsers. These measurements characterize one fixture. They do not establish detector accuracy or cross-browser agreement on other images.

Install the optional benchmark tools and run from the repository root:

```sh
npm install --prefix /tmp/image-forensics-browser playwright@1.58.2
/tmp/image-forensics-browser/node_modules/.bin/playwright install chromium firefox webkit
node scripts/benchmark-browser.mjs /tmp/image-forensics-browser/node_modules/playwright/index.mjs
```

Append one or more engine names to run only those engines. Browser dependencies are platform-specific. The command emits JSON, including per-engine errors, and returns a failure code if any requested check fails to execute.

## Observed results

The input SHA-256 was `28f207ed977ef06c05c4aa17d57100493e14be36924159fe6f9126a2cb8706b2`. Chromium 145.0.7632.6 and Firefox 146.0.1 on Fedora, and WebKit 26.0 in the Playwright Ubuntu 24.04 container, returned identical ELA and DCT metrics for this fixture. All three completed all 64 ghost grid offsets and reported the same largest cluster of 62 blocks at offset (4, 0), with a minimum at browser quality 65. The statistical call took approximately 31–39 seconds on the test machine for this 1.08 megapixel image.

The interactive quality curves agreed across all three engines at 15 of 18 sampled settings. At Q90, mean squared error was 1.371 in Chromium and 0.900 in Firefox. At Q95 it was 0.703 and 0.430, respectively. At Q100 it was 0.058 in Chromium and Firefox and 0.330 in WebKit. The same numeric browser quality setting can produce different measurements on the same file. The WebKit comparison also changes the operating system and codec build, so it does not isolate the browser engine as the cause.
