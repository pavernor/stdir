# GitHub import notes

Remote `pavernor/stdir` carries the full Stage75 research history with
regenerable giant captures stripped so the push clears GitHub’s 100 MB
blob limit.

## Stripped from git history (kept locally if you still have the original clone)

- `**/trace-v3.jsonl` (Chrome session dumps)
- `**/trace.prev*.json`, `**/trace.attempt*.json` (probe retries)
- `runs/demo/ref-two26/trace.json` (~122 MB fixture trace)

Re-probe or copy those files from the original workstation when a local
run needs them. Compact proofs (`runs/cohort75/*/proof/contract.json`),
`stdir.json`, screenshots, docs, and the compiler pipeline remain.

## Local original vs this remote

The workstation clone that still holds the giant blobs has **different
commit SHAs** after the filter. Treat this GitHub repo as the continuation
point; do not force-merge the unfiltered local history back onto `master`.
