# DemoMed risk assessment

This Node.js CLI reads the simulated DemoMed patient list and produces three sorted lists of patient IDs. A normal run only previews the alerts. Submission requires a separate flag and confirmation.

## Run it

Use Node.js 22 or newer. There are no third-party dependencies. From the repository root, run the offline tests without an API key.

```sh
npm test
```

For live requests, set `DEMOMED_API_KEY` in the environment or copy `.env.example` to `.env` and fill in its one value. Keep the key local. The client sends it only in the `x-api-key` header and refuses redirects.

```sh
node src/cli.js                     # preview
node src/cli.js > alerts.json       # save the preview as JSON
node src/cli.js --submit            # fetch again, review, then confirm
```

In submission mode, review the freshly computed lists and type `submit` to send exactly those IDs. Any other response or closed input cancels. Each POST can use one of three attempts. The client sends it once. If a response is lost, check the assessment portal before trying again.

Progress, counts and prompts go to stderr. Standard output contains the alert JSON in preview mode or the assessment response after a confirmed submission. Errors and cancellations return a nonzero exit code. The CLI never writes patient records to disk.

## How it works

- [Scoring](src/scoring.js) evaluates the higher blood pressure stage first. Each invalid field contributes zero and is recorded separately, so a valid zero and a missing value stay distinguishable. A patient can appear in multiple lists.
- [API client](src/api.js) requests 20 patients at a time. It accepts `data`, `patients`, `results` or a bare array. It checks page numbers, totals, next-page flags and unique IDs before accepting a page. With no pagination information, it reads until an empty page. A persistent inconsistency stops the run.
- [CLI](src/cli.js) refuses an empty dataset. It previews the three lists and keeps submission separate from fetching and scoring.

Each GET has a 15-second timeout and up to five attempts. Network failures, malformed pages, HTTP 429 and 5xx responses trigger exponential backoff with jitter. A rate limit without `Retry-After` starts at five seconds. The client respects `Retry-After` in seconds or HTTP-date form up to one minute and stops on longer waits. Authentication errors fail immediately.

The scorer accepts finite numbers and complete decimal strings with surrounding spaces. Blood pressure requires two numbers separated by one slash. It uses the stated thresholds without rounding or extra clinical range checks. For instance, a temperature of 99.55°F is below the 99.6°F fever threshold. These rules are specific to this fictional assessment.

## How I verified this

I worked through these synthetic examples by hand, then compared the totals and overlapping alerts with [the scoring tests](test/scoring.test.js). The points column is blood pressure + temperature + age.

| BP | °F | Age | Points | Alerts |
| --- | --- | ---: | --- | --- |
| 125/80 | 101 | 25 | 2 + 2 + 0 = 4 | High risk, fever |
| 150/ | 99.6 | 65 | 0 + 1 + 1 = 2 | Fever, data quality |
| 140/79 | TEMP_ERROR | 40 | 3 + 0 + 1 = 4 | High risk, data quality |
| 129/79 | 99.5 | 66 | 1 + 0 + 2 = 3 | None |

I ran `npm test`, including boundary values for every band, missing fields, partial pressures and strings such as `101F` and `fifty-three`. [Mock API tests](test/api.test.js) exercised retries, malformed responses, duplicate IDs, changing totals and failed POSTs. [CLI tests](test/cli.test.js) parsed stdout as JSON and checked that confirmation sends the displayed lists exactly once.

For the live check, I reconciled three pages of 20, 20 and 7 distinct patients with the API total of 47. I compared the actual IDs with a separate calculation before submitting. The first retry policy ran out of attempts during a rate limit. After increasing the wait for 429s, page 3 recovered on the live run after waits of about 5 and 10 seconds. The first submission scored **100/100** with all 20 high-risk, 9 fever and 8 data quality IDs matched.

With more time, I'd test a changing dataset where one ID replaces another between pages but the total stays constant. I would also simulate a connection dropping after the server accepts a POST, to check the recovery instructions end to end.

## AI usage

I used OpenAI Codex to draft the implementation and tests, review failure cases, and run the checks above. I used separate prompts to check its work. One asked for an independent calculation from the readings, another asked for a first-time user's review of the preview command, and a third asked for examples where inconsistent pagination could silently lose patients.

The first AI-generated usage tip suggested `npm start > alerts.json`. I caught the problem by piping the output into `JSON.parse`. npm printed its startup banner before the JSON, so parsing failed at the first `>`. I changed the instructions to `node src/cli.js > alerts.json`, kept user feedback on stderr, and added a regression test that parses the entire preview. I also verified the corrected command against the live data.

The assessment confirmed every submitted ID. That verifies the result for this dataset. It cannot establish that every future response format is handled. In particular, if a server omits all pagination metadata and returns an empty page early, the client cannot distinguish that from the end of the list.
