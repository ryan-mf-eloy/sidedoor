# Releasing

For maintainers. Versions follow [Semantic Versioning](https://semver.org/).

## Every release

1. Set the version in `package.json` with `npm version <version> --no-git-tag-version`.
2. In `CHANGELOG.md`, give *Unreleased* that version and the date.
3. Merge to `main` with every check green.
4. Create a GitHub release with the tag `v<version>`. The workflow
   `.github/workflows/publish.yml` checks the tag, runs lint and tests, and publishes
   with provenance.

To see what a package would contain, without publishing:

```bash
npm pack --dry-run
```

## The first one

npm lets a project publish from GitHub only once the package exists, so the first
version is published by a person. You need an npm account with two-factor
authentication, and a clean checkout of `main`.

```bash
npm login
```

```bash
npm ci && npm publish
```

Then let GitHub do the rest: on npmjs.com open **sidegate → Settings → Trusted
Publisher**, choose GitHub Actions and enter

| Field | Value |
| --- | --- |
| Organization or user | `ryan-mf-eloy` |
| Repository | `sidegate` |
| Workflow filename | `publish.yml` |
| Allowed actions | tick **`npm publish`**. Only `npm stage publish` is allowed otherwise |

npm does not check these when they are saved. If something is missing, the workflow ends
with `404 Not Found - PUT`: correct the setting and choose **Re-run failed jobs** there. The
release can stay.

npm removes this setting if nothing is published through it within two days, so add it
right before the second release. Once that release has worked, choose **Require
two-factor authentication and disallow tokens** under *Publishing access*.

If the repository is renamed, change the setting on npm and the addresses in
`package.json` too: they must match exactly.
