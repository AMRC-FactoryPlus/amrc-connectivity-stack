# Contributing to ACS

This guide explains how to contribute to the AMRC Connectivity Stack (ACS): how work reaches the `dev` branch, how to write commits and pull requests, and what a pull request needs before it can merge. It is for anyone who wants to report a bug, improve the documentation, fix a problem, or add a driver or a service.

## Ways to contribute

- **Report a bug.** If ACS does not behave as its documentation says, [open a bug report](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/issues/new/choose).
- **Suggest a feature.** [Open a feature request](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/issues/new/choose), or talk the idea through first in the [Ideas category](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/discussions/categories/ideas) of Discussions.
- **Improve the documentation.** Fix a mistake, add a missing step or clarify a page. See [Documentation changes](#documentation-changes).
- **Change the code.** Fix a bug, or add a feature, a driver or a service.

Before you start a large change, open an issue or a discussion that describes it, so you can agree the approach with the maintainers before you write the code.

To ask a question, use [GitHub Discussions](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/discussions/categories/q-a), as [Getting help](SUPPORT.md) describes. To report a security vulnerability, follow the [security policy](SECURITY.md) and never open a public issue.

## Set up a development environment

The [contributor tutorial](docs/development/README.md) takes you from a clone to a passing test run and an image of your change. [Testing](docs/development/testing.md) has the test commands for every language and lists the CI workflows.

## Branches

All work goes into `dev`, which is the default branch. `main` holds the latest full release and only moves when a release is published, so never open a pull request against `main`. Fixes for a release candidate or a released version also go into `dev`, because the next release is published from `dev`.

If you do not have write access to the repository, fork it and open your pull request from your fork.

Name your branch `initials/short-description`, for example `ab/fix-schema-validation`, and keep the name short. For work that spans several pull requests and needs testing as a whole, such as a set of performance changes to one service, maintainers create a `feature/short-description` branch. Those pull requests target the feature branch, and the feature branch is merged into `dev` once it has been tested as a whole.

To bring your branch up to date with `dev`, rebase it onto `dev` instead of merging `dev` into it:

```sh
git fetch origin
git rebase origin/dev
git push --force-with-lease
```

In a fork, add this repository as a second remote (for example `upstream`) and rebase onto `upstream/dev` instead.

## Commits

The `dev` branch only accepts signed commits, so sign every commit on your branch. GitHub's guide to [signing commits](https://docs.github.com/en/authentication/managing-commit-signature-verification/signing-commits) shows how to set up a GPG or SSH signing key. GitHub marks each signed commit as Verified in the pull request.

Write each commit message for someone reading the history later:

- **Subject line.** Use the imperative mood ("Fix", "Add", "Update"), start with a capital letter and leave out the full stop at the end.
- **Body.** If the change needs explaining, leave a blank line after the subject and say why the change was needed, what it fixes or improves, and any side effects. The code shows what changed, so the message should explain why.
- **Issues.** Reference related issues, for example `Fixes #42`, so GitHub closes them when the pull request merges.

Keep each commit to one logical change. If a commit message is hard to write, the commit probably mixes unrelated changes. Do not reformat code you are not changing, or let your editor do so, because it hides the real change in the diff. If code does need reformatting, do it in a separate commit with no other changes.

To correct an earlier commit on your branch, make a fixup commit and squash it in before review:

```sh
git commit --fixup <commit>
git rebase -i --autosquash origin/dev
```

Commit messages, pull requests and issues are public, so write them clearly and leave out internal hostnames, IP addresses, Kerberos realms and the names of real installations.

## Pull requests

Open your pull request against `dev`, or against a `feature/` branch for work that is tested as a whole. Keep each pull request to one issue or one feature, and in general to no more than about a week of work, because small pull requests are faster to review.

The pull request template asks for:

- **What and why.** What the change does and why it is needed, with a link to the issue it fixes.
- **How to test.** Numbered steps a reviewer can follow, with what they should see.
- **Release notes.** One or two sentences for people who run ACS, or "None" if they will not notice the change. Include anything they must do before or after they upgrade.
- **A checklist.** The target branch, signed commits, passing tests, updated docs, and no identifiers from real installations.

Pull requests are merged either with a merge commit or by squashing into one commit. When a pull request is squashed, its title becomes the commit subject on `dev`, so write the title as a short summary of the change. Most titles name the area first, for example `Admin: group the menu into Data and Configuration` or `Edge Agent: apply the deadband set on a metric`.

Update any documentation and component README that describes what you changed, in the same pull request.

## Review and merge rules

A ruleset on `dev` sets what a pull request needs before it can merge:

- **One approving review** from someone with write access.
- **Approval of the latest push.** A new push dismisses earlier approvals, and the most recent push must be approved by someone other than the person who pushed it.
- **Every review thread resolved.**
- **The `lint` check passing.** This is the `helm-lint.yml` workflow, which runs `helm lint` on the ACS chart in `deploy/`.
- **An up-to-date branch.** The required check is strict, so your branch must contain the latest `dev` before it can merge. Rebase onto `dev` when GitHub reports that the branch is out of date.
- **Signed commits.**

Other workflows also run on pull requests, most of them only when the pull request changes the paths they cover, as [Testing](docs/development/testing.md#ci-workflows) lists. Only `lint` blocks a merge, so check the results of the others yourself and fix any failure before you ask for a review.

The same rules apply to `testing/**` and `stable/**` branches. They do not apply to `feature/` branches, but they apply when a feature branch is merged into `dev`.

## Code style

Match the style of the code around your change. New JavaScript and TypeScript code follows the style of the core services (`acs-configdb`, `acs-directory`, `acs-files`, `acs-auth`, `acs-cmdesc`) and the `lib/js-*` libraries: ES modules with explicit `.js` extensions on imports, 4-space indentation, double-quoted strings, semicolons, and `snake_case` names for functions and methods. Elixir code passes `mix format`, `mix credo` and `mix compile --warnings-as-errors`. [Code style](docs/development/code-style.md) has the full rules.

## Documentation changes

The documentation lives in `docs/`, and each component has a README in its own folder. [The documentation index](docs/README.md) shows how the pages are organised.

- Follow [Writing docs](docs/development/writing-docs.md), which sets out the voice, sentence and heading rules, with one top-level heading per page.
- Use relative links between pages, so they work on GitHub and in a clone.
- Use example names such as `example.com`, `acs.example.com`, `ACS.EXAMPLE.COM`, `my-org` and `cell-01`, and documentation IP addresses such as `192.0.2.10`, never names or addresses from a real installation.
- Describe how ACS works now. Changes between versions belong in the [release notes](docs/reference/release-notes.md).

On pull requests that change Markdown, the `docs.yaml` workflow checks every link between files in the repository, and the anchors in those links, in every Markdown file. [Testing](docs/development/testing.md#documentation) shows how to run the same check locally.

## How releases work

Maintainers publish release candidates from the head of `dev`, fix anything found by merging more pull requests into `dev`, and then promote an accepted release candidate to a full release on the same commit, after which `main` is fast-forwarded to it. So a change merged into `dev` ships in the next release candidate and then the next release. [Making a release](docs/development/releasing.md) has the details.

## Licence

ACS is released under the [MIT licence](LICENSE). By contributing, you agree that your contributions are licensed under the same licence.

## Where to go next

- [Develop ACS](docs/development/README.md): the contributor tutorial.
- [Code style](docs/development/code-style.md).
- [Testing](docs/development/testing.md).
- [Writing a driver](docs/development/writing-a-driver.md).
- [Writing a service](docs/development/writing-a-service.md).
