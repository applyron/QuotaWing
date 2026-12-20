# Contributing to QuotaWing

Start with the [English guide](README.md) or [Türkçe kılavuz](README.tr.md). Describe the behavior you want to change, include a focused regression test and update both languages for visible changes. Use synthetic accounts, projects and messages in issues, tests and screenshots. Never attach profiles, credentials, archives, raw logs or bot conversations. Report sensitive issues privately to the maintainer.

## Local development

Use Node.js 26 and the npm version in `packageManager`. Install the current system Codex CLI for contract tests. Run `npm ci` and `npm run check`. Use `npm start` in a disposable OS account for interactive development. The development app can access the current user's profile.

| Command                              | Coverage                                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `npm test`                           | Unit tests with synthetic data                                                                    |
| `npm run check`                      | Source graph, asset inventory, lint, formatting, types, unit and contract tests                   |
| `npm run test:e2e`                   | Packaged UI, accessibility, recovery and interaction budgets                                      |
| `npm run test:acceptance:packaged`   | Optional Linux performance matrix and failure recovery in isolated network and process namespaces |
| `npm run test:acceptance:credential` | Explicit host keychain check that creates, reads and deletes a temporary entry                    |

Linux UI tests require Xvfb, xauth and dbus-run-session. The isolated acceptance suite also needs bubblewrap. The Codex contracts use a temporary home, request and cancel a login URL and check a local connection on Linux. Set `CODEX_CLI_PATH` to the native executable if your shell resolves a wrapper. Standard tests require no personal account or Telegram token. Keep live tests separate and use only dedicated test data.

## Packages

From Linux x64, install dpkg-deb, bsdtar, NSIS and the x86_64-w64-mingw32 GCC cross-compiler. Run the following with `target=linux`, then repeat with `target=win32`.

```sh
target=linux
npm run make -- --platform="$target" --arch=x64
npm run verify:packaged -- "$target" x64 production
npm run collect:release -- "$target" x64
```

Run `npm run test:e2e:production -- linux x64` and `npm run test:performance:quick -- linux x64` on the Linux build. Linux uses peak PSS for the 512 MiB cap and reports total RSS separately. The one-minute idle sample does not establish long-term memory stability. Review dependency licenses when updating the lockfile. [Packaging](config/forge/notices.ts) reads installed notices and uses [supplemental texts](config/forge/licenses) for shadcn/ui, drizzle-orm and react-remove-scroll-bar.

## Release policy

Maintainers start [Release QuotaWing](.github/workflows/release.yml) from **Actions → Run workflow** on the default branch. This is a public release operation. Review the changes, applicable service terms and both guides first. The repository must allow the workflow to write the version commit, tag and release. Do not disable branch protections to fix a failed run.

The initial release is **1.0.0**. Afterwards, `auto` uses the highest [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) signal since the last stable version tag, following [semantic versioning](https://semver.org/).

| Change              | Example                                 | From 1.2.3 |
| ------------------- | --------------------------------------- | ---------- |
| Breaking change     | `feat!:` or a `BREAKING CHANGE:` footer | 2.0.0      |
| Compatible feature  | `feat(tray):`                           | 1.3.0      |
| Fix or other change | `fix:`, `perf:` or no recognized marker | 1.2.4      |

Choose **patch**, **minor** or **major** explicitly if the commit messages do not capture the scope. Do not bump files manually. The job checks both dependency audits, runs the source checks, builds both targets, verifies packages and runs the Linux startup test. Only the publishing job has write access. It checks hashes, pushes version files and tag together, and creates a GitHub Release with the DEB, ZIP, EXE and both checksum files. If publication fails after tagging, check the tag and any draft, then finish that same release with the verified artifacts. Do not move the tag or increment again.
