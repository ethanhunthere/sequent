# Sequent

[Watch the 38-second demo](https://raw.githubusercontent.com/ethanhunthere/sequent/main/docs/Sequent-demo.mp4) · [Read the report](docs/Sequent-report.pdf) · [Test results](https://github.com/ethanhunthere/sequent/actions/workflows/ci.yml)

Issue a diploma with a QR code and check a submitted copy against a Compellio Registry commitment. Built for [BlockJump Challenge 1](https://kutia.net/block-jump-kosovo/open-innovation-challenges/). The demonstration uses fictional credentials. The interface supports Albanian and English.

## Run with Compellio

Use Node.js 24 or newer, npm and Docker Compose v2. The first run downloads DCAP.Web and Foundry images.

```sh
npm ci
npm run setup
docker compose up -d
docker compose ps
npm start
```

Setup creates a private .env with a random password and selects Compellio. Existing settings are preserved. Check REGISTRY_MODE if you previously configured the app. Wait for DCAP.Web to finish starting before issuing.

1. Open the [university desk](http://127.0.0.1:3030/admin?lang=en) with username **admin** and ADMIN_PASSWORD from .env. Review the sample and choose **Issue and register**.
2. Expand **Registry evidence**, download the issued PDF and open the verification link. The QR in the PDF opens the same record. For phone access set PUBLIC_URL to a reachable HTTPS origin before issuing. Loopback links work on the host computer only.
3. Upload the PDF. Check all five values and verify. Expand the evidence for the issued TAR, version, digest and, when available, deployment transaction and block.
4. Download the [altered sample](http://127.0.0.1:3030/demo/kopja.pdf). Upload it in the same verification page. The number is unchanged but the programme is Juridik instead of Informatike. Expect a mismatch.
5. The [public verifier](http://127.0.0.1:3030/?lang=en) also accepts documents without QR codes. Changing a verified field clears the old result.

## How it works

The authenticated issuer reviews five fields. Sequent normalizes Unicode and whitespace, uppercases the number and checks the calendar date. SQLite reserves the number per registry mode. The server salts the fields with a random UUID and computes SHA-256 over canonical JSON. Only the digest, random record ID, type and schema version go to POST /api/v1/TAR.

The server checks the issued version against DCAP.Web and the expected EVM chain. The contract uses zero-based indexes, so REST version 1 maps to getChecksum(0). For verification, the same computation runs over submitted fields. A QR additionally binds the comparison to a specific random ID. Verification creates no transactions. A missing transaction log does not invalidate a confirmed checksum.

| Result | Interpretation |
| --- | --- |
| Match | The submitted fields match the commitment and any supplied QR binding. |
| Mismatch | A confirmed record differs from the submitted values or QR binding. |
| Unavailable | No confirmed record, inconsistent storage or insufficient registry evidence. Retry before drawing conclusions. |

Identical reissuance rechecks the existing reference. Conflicting fields are rejected. After an ambiguous registration failure Sequent searches /find for one matching record on retry. If unresolved, inspect DCAP.Web before intervening. Avoid blindly resubmitting. Preserve SQLite and both Docker volumes together.

## Configuration

| Setting | Purpose |
| --- | --- |
| ADMIN_PASSWORD | Required for issuance and issued PDF downloads. |
| HOST, PORT | Default 127.0.0.1 and 3030. |
| PUBLIC_URL | Trusted origin used in QR codes. Defaults to loopback and PORT. |
| REGISTRY_MODE | compellio for DCAP.Web or local for the SQLite simulator. |
| COMPELLIO_URL, CHAIN_RPC_URL | Default loopback ports 6060 and 8545. |
| SEQUENT_DB | Defaults to data/sequent.sqlite. |
| DEMO_REGISTRY_DOWN | Set to 1 to simulate an outage in local mode. |

For a quick offline demo after installing dependencies, set REGISTRY_MODE=local. This mode is labelled and does not demonstrate blockchain integration. Compose uses a publicly known Anvil test key. Keep it on the test network. Do not expose the registry or RPC publicly. The optional host networking override removes port isolation and is intended only for an isolated development machine.

## Reproduce the checks

```sh
npm run check
SEQUENT_TEST_HTTP=1 npm test
npx playwright install chromium
npm run browser
SEQUENT_TEST_REGISTRY=compellio npm test
npm run demo
```

The first command checks formatting and exercises the handler in process, SQLite, PDF and PNG OCR, QR binding, authorization, duplicate issuance, altered copies, outages and simulated DCAP/RPC responses. The second uses real HTTP sockets. Browser checks use a separate temporary database. The last two commands write test TARs and require running Docker services. For custom registry URLs export the environment variables for npm test.

Stop the app before running the browser or recording commands so port 3030 is free. Recording requires FFmpeg and ffprobe. It uses a temporary database and outputs data/Sequent-demo.mp4. A recording only demonstrates the run. Use the normal server to issue permanent test records.

## Design boundaries

The service compares five submitted values. It cannot authenticate visual seals, the presenter or an entire file. PDF text extraction and English OCR target the labelled first page of the sample. Review extracted text before submission. Uploads are processed in memory. Issued fields and salts persist in SQLite. Protect the database and backups.

This is a single-process, single-issuer proof of concept. Before handling real student data, agree on retention and access controls, integrate university identity, add revocation and issuer authorization, isolate document processing and enforce request limits. Use HTTPS for any remote access.

## Repository map

- start.mjs and server.mjs handle startup, validation, storage and HTTP.
- registry.mjs implements the Compellio and local adapters.
- documents.mjs handles PDF generation, QR encoding and extraction.
- views.mjs, app.js and style.css implement the bilingual interface.
- [Public report](docs/Sequent-report.pdf) · [Editable template](docs/Raporti-Sequent.docx) · [Demo guide](docs/Skenari-i-videos.md)
