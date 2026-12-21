# Security policy

## Supported versions

Security fixes go into the latest release. Please update to it before reporting.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem.

Report it privately through GitHub: open the repository's **Security** tab and click **Report a vulnerability**. Include what you found, how to reproduce it and the version you tested.

You can expect a first answer within a few days. Once a fix is released, the report is credited to you unless you prefer otherwise.

## Scope

Ratel runs locally: it reads a git repository, serves its interface on `127.0.0.1` and sends nothing over the network. Reports are especially welcome about:

- the local server being reachable from other machines or other origins;
- reading or writing files outside the analysed project;
- secrets detected by Ratel being exposed somewhere they should not be, such as logs or reports.
