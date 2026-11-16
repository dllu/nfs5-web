# Remove the critical-section ceiling

The reported `Critical-section table exhausted` error came from the browser
runtime's fixed 512-entry table, not a game error message. A new regression
reproduced the exact failure on the old build's 513th simultaneously initialized
section (`0x00804000`). Raising that constant would leave the same failure at a
later point and retain a linear search on every lock operation.

Ownership and recursion now live in the game's own 24-byte `CRITICAL_SECTION`
structures. Initialization uses the no-debug-record sentinel in `DebugInfo`;
deletion clears the structure. All updates remain serialized by the machine
lock, recursive acquisition retains ownership until the final release, and
contenders reread guest memory after yielding. Invalid/deleted use, non-owner
release and deletion of an owned section still fail explicitly. Blocked enters
also honor diagnostic run budgets. There is no host allocation, registry or
fixed critical-section quota to exhaust or reset.

The API's caller-allocated storage and recursive acquisition contract are
documented by Microsoft:
[initialization](https://learn.microsoft.com/en-us/windows/win32/api/synchapi/nf-synchapi-initializecriticalsection),
[entry](https://learn.microsoft.com/en-us/windows/win32/api/synchapi/nf-synchapi-entercriticalsection),
[deletion](https://learn.microsoft.com/en-us/windows/win32/api/synchapi/nf-synchapi-deletecriticalsection).

Validation:

- `npm test` passed, including existing thread, audio, startup and lifecycle checks.
- `tests/critical-sections.mjs` passed 73,753 calls: 4,096 live sections, three
  reuse rounds, recursive ownership, invalid-use rejection, neighboring memory
  guards and a real pthread blocked until the owner's final release. The test
  runs as part of `npm test`.
- `npm run test:public` passed against the packaged release, covering startup,
  Showroom and new profiles, browser-restart persistence, backup/restore,
  skyboxes and race/fullscreen resizing.
- Chrome Evolution checks use an isolated Showroom seed with persistence off.
  Four 356 Challenge load/drive/pause/quit/menu cycles passed in one runtime,
  with no guest failure. The last three menu samples have the
  same live guest allocation total (60,913,451 bytes). These are race/menu
  transitions, not completed tournaments or a full campaign playthrough.

Ignored evidence lives in `build/critical-*.log`,
`build/critical-evolution-cycles.json` and the per-transition JSON captures.
The release revision is `33093892223c51c7`; its Wasm SHA-256 is
`febc2b7ccbfdd7e6bd16e9ed0217be29393fa2a7ca1d67fe0f95d128cf8dd133`.
Save storage and its format are unchanged.

Deployed the release to `https://nfspu.com/` at 16:16 PST using
`tools/deploy_public.py`. The production index serves the expected revision;
the downloaded production Wasm matches the SHA-256 above. Both responses have
the required cross-origin isolation headers. The source fix is committed as
`dd3fb52` and pushed to `origin/main`.

`NFS5_PUBLIC_URL=https://nfspu.com/ npm run test:public` also passed against
production, including browser-restart persistence, backup/restore and race
resizing. Reload the page to load the new runtime; existing saves remain
compatible.
