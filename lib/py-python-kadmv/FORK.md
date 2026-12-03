# python-kadmV fork

python-kadmV is a C extension that gives Python the Kerberos admin API (kadm5), so a Python program can create, change and delete principals and write keytabs. ACS carries a patched copy of python-kadmV in this directory. Read the upstream details and the patch list below before you change the C sources or try to move back to the upstream package.

## Upstream

| | |
|---|---|
| Project | python-kadmV, `https://github.com/xianglei/python-kadmv` |
| Version | 0.1.7, as `setup.py` records |
| Based on | `https://github.com/rjancewicz/python-kadmin` |
| Licence | MIT (`LICENSE.txt`) |

## Why ACS carries a copy

The upstream package stopped building with GCC 14, which is stricter about pointer casts than earlier versions. The ACS images that install the package then failed to build. ACS took a copy of the source into the repository and fixed it here, instead of installing `python-kadmV` from PyPI.

## Which images use the copy

`acs-user-admin` and `acs-krb-keys-operator` use the `kadmin` module to manage principals and keytabs. Their Dockerfiles copy this directory into the build from the `lib` build context. Their `requirements.txt` files then install the package with pip, which compiles the extension.

The build needs a C compiler, the Python headers and the Kerberos development files (`gcc`, `musl-dev`, `python3-dev` and `krb5-dev` on Alpine). The Dockerfiles also install `bison` in case `setup.py` regenerates `getdate.c`.

`setup.py` builds only the `kadmin` module, which talks to a KDC over the network. The section that builds `kadmin_local`, which opens the KDC database directly, is commented out.

## Patches

The first copy already carried the GCC 14 pointer cast fixes. That change did not record its diff against upstream 0.1.7, so compare `src/` with the upstream tarball to see the fixes. The changes since then are:

- `setup.cfg` uses `description_file` instead of `description-file`, because setuptools has deprecated keys with hyphens (setuptools 78.0.1 refused them).
- `src/PyKAdminCommon.c`, `src/PyKAdminPrincipalObject.c`, `src/PyKAdminXDR.c` and `src/PyKAdminXDR.h` fix more errors from newer GCC versions:
  - Function definitions use prototypes.
  - The XDR callbacks take `void *` to match the type `xdr_array` expects.
  - The keytab name check tests the pointer instead of its first character.
  - The loop that copies key data now sits inside the branch that allocates the data, and stops at the first error.
- `src/getdate.y` no longer declares `gmtime` and `localtime` itself, because the system headers already do.
- `src/getdate.c` was generated again from the patched `src/getdate.y` with bison and committed, because builds from a fresh checkout failed while the two were out of step. `setup.py` runs bison only when `getdate.y` is newer than `getdate.c`. A fresh checkout can give both files the same time, so whenever you change `getdate.y`, rerun bison and commit the result.

## Updating

If upstream releases a version that builds with current GCC, compare it with the patches above before you replace this copy. Whenever you change the source here, add the change to the list above.
