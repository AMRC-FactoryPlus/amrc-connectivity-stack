# Security policy

Report a security vulnerability in the AMRC Connectivity Stack (ACS), its Helm chart or its images privately through GitHub. Only the latest release receives security fixes.

## Supported versions

ACS has one release line. Fixes, including security fixes, are merged into the `dev` branch and reach users in the next release cut from `dev`. Older releases do not get separate patch releases, so you get a fix by upgrading to the release that contains the fix.

| Version | Receives security fixes |
|---|---|
| The latest release | Yes |
| Older releases | No. Upgrade to the latest release. |
| Release candidates (`-rc.N`) and test builds (`-dev.N`) | No |

The [releases page](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/releases) lists every release. [Making a release](docs/development/releasing.md) explains how releases are cut.

## Report a vulnerability

> [!IMPORTANT]
> Do not report a security vulnerability in a public issue, discussion or pull request.

Report the vulnerability privately through GitHub:

1. Open the [new security advisory form](https://github.com/AMRC-FactoryPlus/amrc-connectivity-stack/security/advisories/new). You need to be signed in to GitHub.
2. Fill in the form with the details listed in the next section.
3. Submit the form. Only you and the people who manage security for the repository can see the report.

The maintainers can reply to you in the advisory, ask for more detail there, and publish the advisory when a fixed release is available.

## What to include

Give as much of the following as you can, so the maintainers can understand and reproduce the problem:

- The type of problem (for example SQL injection, cross-site scripting or missing authorisation).
- The ACS version, and the component or file that has the problem, with a tag, branch, commit or link to the affected code.
- Any configuration needed to reproduce the problem, such as Helm values.
- Step-by-step instructions to reproduce the problem.
- Proof-of-concept or exploit code, if you have it.
- The impact, including how an attacker could use the problem.

Remove passwords, tokens, keytabs and the hostnames of real installations from anything you send.
