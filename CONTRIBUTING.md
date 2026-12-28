# Contributing to AnyWork

Thanks for helping improve AnyWork!

## Reporting issues and ideas

- Report bugs in [GitHub Issues](https://github.com/Clamours/anywork/issues) with reproduction steps, environment details, and relevant logs.
- Put feature proposals and broader design ideas in [Discussions](https://github.com/Clamours/anywork/discussions).

## Pull requests

<a id="one-problem"></a>

### One problem per PR

Keep each pull request focused on one clear change. Include the updates it needs across contracts, server, clients, tests, and docs, and leave unrelated cleanup or refactors for separate PRs.

<a id="verification"></a>

### Show that it works

Describe the problem, how you fixed it, and how you verified the behavior. Run `vp run check:changed` before pushing. For UI changes, attach before/after screenshots (or a short video for motion/timing changes) directly to the PR rather than committing assets to the repo.

## Development setup

See [docs/operations/development.md](docs/operations/development.md#first-checkout) for local setup, dev server commands, and testing instructions.
