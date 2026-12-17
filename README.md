<div align="center">

# Spec-Match

**Fuel quality screening for cargo and trading desks**

[Open the desk](https://spec-match-sigma.vercel.app/) · [Watch the 52-second tour](https://spec-match-sigma.vercel.app/tour.mp4) · [Run locally](#run-locally)

[![Spec-Match product tour — technical profile of a tanker](web/poster.jpg)](https://spec-match-sigma.vercel.app/tour.mp4)

</div>

Spec-Match reads a fuel Certificate of Quality, lines up the reported measurements with a selected grade and highlights exceptions. The browser runs the comparison locally. You can explore a blend separately and save a report with the source file’s SHA-256 fingerprint.

## Try a cargo

Select **Atlantic diesel** for a December delivery to Rotterdam. Then switch to **Marine bunker** to see how the limits and blend model change. Both examples use synthetic data.

| Question | Example result | Where to look |
| --- | --- | --- |
| Does the diesel meet the winter cold filter plugging point limit? | −4 °C exceeds the Grade F maximum of −20 °C. | First flagged row |
| What happens with 35% cutter by volume? | Predicted flash point falls to 50.7 °C against a 55 °C minimum. | Blend simulator |
| Why is the marine sample flagged? | Viscosity is 450 cSt at 50 °C against the RMG 380 maximum of 380 cSt. | Marine bunker → Viscosity |

The simulator changes one predicted property. It leaves the original measurements intact. It cannot establish blend compatibility or authorise a cargo release.

## Architecture

![Animated browser workflow from local file to normalisation, grade matching, blend modelling and JSON export](web/flow.svg)

| Layer | Responsibility |
| --- | --- |
| [Browser desk](web/desk.js) | Reads local files, calculates SHA-256, renders exceptions and exports JSON. |
| [Extractor](src/extractor/pdfjs-worker.ts) | Recognises labelled measurements and normalises supported units. PDF.js provides selectable text. |
| [Rules](src/specs.ts) | Resolves configured grade and date limits and applies a reproducibility band to distinguish review from failure. |
| [Blending](src/blending.ts) | Models flash point by volume and Refutas viscosity by mass. The TypeScript library also includes inversion and multi-component optimisation. |
| [CLI](src/cli.ts) | Supports repeatable checks, local hash comparison and [PDF or SVG cards](src/card/clearance-card.ts). |

## Check your own file

1. Open a selectable-text PDF or TXT file up to 15 MB and 40 PDF pages. Use one result per line with explicit units. Scans and encrypted PDFs need preprocessing.
2. Select the specification and check date. The browser includes EN 590 with five destination choices, ASTM D975 with New York guidance, ASTM D1655 Jet A-1 and ISO 8217 RMG 380.
3. Expand **Source text & checks**. Confirm each value, unit, reference temperature, method and missing field. Complex tables, repeated properties and unfamiliar number formats can be misread.
4. Export the report locally. Treat the JSON as confidential. **Verify file** compares bytes with a trusted SHA-256 digest. A match says nothing about the issuer’s identity.

> [!IMPORTANT]
> These rules are a screening subset. Verify the relevant edition, local calendar, test method and contractual limits independently. A passing row covers only that measurement. The CLI refuses incomplete required measurements. The browser shows available rows and lists missing checks.

## Run locally

Use Node.js 22 and npm. Serve the generated directory on localhost so browser cryptography and PDF workers are available.

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run build:web
python3 -m http.server 8080 --bind 127.0.0.1 --directory public
```

Open [localhost:8080](http://localhost:8080). In a second terminal, try the CLI.

```sh
node bin/spec-match.mjs demo atlantic-diesel
node bin/spec-match.mjs demo marine-bunker
node bin/spec-match.mjs --help
```

## Deployment and privacy

[The build](build-web.mjs) copies the desk, local PDF.js runtime, examples and media into the static site. [Vercel configuration](vercel.json) restricts network connections to the same origin, blocks embedding and disables camera, microphone and geolocation access.

The production desk uses no account, analytics, remote OCR or payment service. The optional Cloudflare Worker source is outside the deployed directory. Its integrations and the example verification URLs in CLI cards are unconfigured. Use local hash comparison for file checks.
