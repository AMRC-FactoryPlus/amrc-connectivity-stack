# Getting help with ACS

Ask questions about the AMRC Connectivity Stack (ACS) in GitHub Discussions, and report bugs and suggest features as GitHub issues.

## Check the documentation first

Many questions are answered in the docs, so start there:

- [The documentation](docs/README.md) lists every guide and reference page.
- [Troubleshooting](docs/guides/operate/troubleshooting.md) covers common problems with an installation.
- [Release notes](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases) say what changed in each version and what you need to do before you upgrade.
- [The Factory+ framework site](https://factoryplus.app.amrc.co.uk) explains the framework that ACS implements.

## Ask a question

Ask questions in [GitHub Discussions](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/discussions), in the [Q&A category](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/discussions/categories/q-a). Search the existing discussions first, because someone may have asked the same thing.

A good question says:

- which ACS version you run (for an install from the ACS Helm repository, `helm list -A` shows it in the APP VERSION column, and for an install from a Git checkout, give the tag or commit),
- which Kubernetes distribution and version you run it on,
- what you are trying to do, what you did and what happened.

Remove passwords, tokens, keytabs and the hostnames of real installations before you post, because Discussions are public.

The maintainers and other users answer questions when they can. There is no guaranteed response time.

## Report a bug

If ACS does not behave as its documentation says, [open a bug report](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/issues/new/choose) and choose **Bug report**. The form asks for the details the maintainers need to reproduce the problem.

## Suggest a feature

To suggest a change or a new feature, [open a feature request](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/issues/new/choose) and choose **Feature request**. To discuss an idea before it is ready for a request, post it in the [Ideas category](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/discussions/categories/ideas) of Discussions.

## Report a security vulnerability

Do not use Discussions or issues for a security problem. To report a security problem privately, follow the [security policy](SECURITY.md).

## Contribute a fix

If you want to fix the problem yourself, read the [contributing guide](CONTRIBUTING.md).
