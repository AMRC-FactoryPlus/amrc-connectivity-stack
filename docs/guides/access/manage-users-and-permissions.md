# Manage users and permissions

Create users in the ACS Admin, then grant each one access to the data and pages they need.

A user in ACS is a Kerberos account (a user name and password held by the ACS KDC) linked to a Factory+ principal (an object with a UUID that permissions are granted to). A new user can sign in but holds no permissions, so creating the account and granting access are separate steps. [Access control](../../concepts/access-control.md) describes the model behind users and grants.

The examples use `acs.example.com` as the ACS base URL and `ACS.EXAMPLE.COM` as the Kerberos realm.

## Before you begin

- ACS v7.0.0 or later. Earlier versions have no **Create User** button.
- The User Admin service enabled (`userAdmin.enabled: true`, the default).
- You are signed in to the Admin as a member of the `Administrator` group. On a new install the only such user is `admin`. Sign in at `https://acs.example.com` with user name `admin` and the password from the `admin-password` Secret:

  ```sh
  kubectl get secret admin-password -n <namespace> -o jsonpath="{.data.password}" | base64 --decode
  ```

  Use `admin` to set up named accounts, then use a named account with the permissions it needs for daily work.

## Create a user

1. In the Admin, open **Platform > Access Control** and stay on the **Principals** tab.
2. Click **Create User**.

   ![The Create a New User dialog with Name, Username and Password fields](../../assets/create-user/dialog.png)

3. Fill in the dialog:
   - **Name**: the name the Admin shows for the person, for example `Jane Smith`.
   - **Username**: filled in from the name (`jane.smith`). Change it if you want. Type the user name only, because the service adds `@ACS.EXAMPLE.COM`. Keep it in lower case, because the sign-in page lower-cases what people type.
   - **Password**: type one, or click the button beside the field to generate a 20-character password. A generated password shows once below the field, and you can click it to copy it.
4. Click **Create User**.

Check: the Admin shows "Jane Smith has been created", and `Jane Smith` appears in the **Principals** list with the Kerberos name `jane.smith@ACS.EXAMPLE.COM`.

Give the person their user name and password by a private route. They sign in to the Admin, Grafana and the other front ends on the ACS sign-in page with `jane.smith` and that password.

The **Create User** button shows only to users who hold the "Create and manage human users" permission on Wildcard, which only the `Administrator` group holds by default.

### If Create User fails

| Message | Cause | What to do |
|---|---|---|
| Principal ... already exists | The Auth service already knows that Kerberos name | Pick another user name, or find the existing principal in the list. |
| Principal ... already exists in the KDC | The KDC has that name, but nothing in Factory+ links to it | Pick another user name, or link the existing Kerberos name with **Link User** (below). Create User never changes an existing Kerberos account. |
| Kerberos principal ... was created but the Factory+ user was not. Finish it with Link User. | The KDC step worked and the Factory+ step failed | Create a principal object for the person, then use **Link User** to join the two. |
| Principal must be a single username ... | The user name has a `/`, a space or another realm in it | Use a plain name such as `jane.smith`. |

**Link User** joins an existing Kerberos name to an existing Factory+ principal UUID. It shows to users who hold the Auth `WriteKrb` permission.

## Choose what the user can see

A new user can sign in, but the Admin shows them only **Home** and **Units** until you grant them more. Every principal can read object names, the ISA-95 level names and device placements, engineering units and dataset descriptions, and can read and manage the datasets they create themselves.

Grant what the person needs:

| The user needs | Grant | How |
|---|---|---|
| **Data Explorer** and **Live Activity** for some devices | `Read i3X objects` on each device, on an ISA-95 node (covers every device below it) or on Wildcard (every device) | [Give access to a device or ISA-95 node](#give-access-to-a-device-or-isa-95-node) |
| The same, and to build datasets from those devices | `Device data` on the device or ISA-95 node | [Give access to a device or ISA-95 node](#give-access-to-a-device-or-isa-95-node) |
| The **Visualiser**, and raw Sparkplug traffic over MQTT | Membership of the `Sparkplug global reader` group | [Add the user to a group](#add-the-user-to-a-group) |
| The whole UNS over MQTT | Membership of the `UNS global reader` group | [Add the user to a group](#add-the-user-to-a-group) |
| **Alerts** | `Read alerts of type` or `Read alerts from device` (on Wildcard for every alert) | [Grant a permission](#grant-a-permission) |
| Grafana as Editor or Admin | `Grafana editor` or `Grafana admin` on Wildcard | [Grant a permission](#grant-a-permission) |
| Everything, including user management | Membership of the `Administrator` group | [Add the user to a group](#add-the-user-to-a-group) |

Grafana needs no grant for read-only use, because anyone who signs in becomes a Viewer. Grafana's InfluxDB data source uses one shared token, so every Grafana user can query all historian data. Consider that before you give someone an account.

### Give access to a device or ISA-95 node

The device page, the **ISA-95** page and the **Data Explorer** each have a **Manage access** control that shows who can reach that device or node and lets you add more. In the Data Explorer, **Manage access** shows when you hover over a device's or node's row.

1. Open the device or ISA-95 node and click **Manage access**.
2. Click **Give access**.
3. Under **Who**, search for the user or group and pick it.
4. Under **On**, choose how far the grant reaches: the device only, or everything under the device's ISA-95 node or a node above it. A grant on a node also covers devices placed under it later.
5. Under **Allow**, tick **Browse in i3X**, and **Build datasets from it** if the person makes datasets.
6. Click the button at the bottom of the dialog, which names who gets access and to what.

Check: the person appears in the dialog's list with the access you gave. When they next load the Data Explorer, they see the device.

### Add the user to a group

1. In **Platform > Access Control > Principals**, click the user.
2. On the **Groups** tab, click **Add to Group**.
3. Pick one or more groups and confirm.

Check: the groups appear on the user's **Groups** tab.

### Grant a permission

1. In **Platform > Access Control > Principals**, click the user.
2. On the **Permissions** tab, click **Grant Permissions**.
3. Pick one or more permissions and click **Choose Targets**.
4. Pick the target. **Wildcard** means every object. Tick **Plural** to grant the permission on every member of the target class rather than on the class object itself.

Check: the grant appears on the user's **Permissions** tab with the target you chose.

To take access away, open the row menu on the **Groups** tab and choose **Remove from Group**, or on the **Permissions** tab and choose **Revoke Permission**. For long-term use, grant permissions to a group and add people to it, so that you change access in one place.

## Check what a user can do

In **Platform > Access Control > Principals**, click the user and open the **Effective** tab. The tab lists every permission the user holds, including those that come from groups.

A user can check their own permissions through the Auth API, which needs no permission:

```sh
curl -s -u jane.smith https://auth.acs.example.com/v2/whoami/acl | jq
```

The command signs in with the user name and password. [Call the ACS APIs](call-the-apis.md) covers the other ways to sign in.

### How quickly changes take effect

- ACS services may cache Auth's answers for up to 300 seconds by default (`acs.cacheMaxAge`), so API calls, the Data Explorer and Live Activity can take a few minutes to see a change.
- Keycloak caches each user's details for 60 seconds, and a token carries the permissions from the moment it was issued. Applications that read permissions from the token, such as Grafana, see a change at the user's next sign-in after that minute.
- Grafana sets the role on every sign-in, so removing `Grafana editor` turns an Editor back into a Viewer at their next sign-in.

## Set or change a password

ACS has no page or API that changes or resets a password. Passwords live in the Kerberos KDC. The chart exposes the KDC's password and administration ports (TCP 464 and 749), so the standard Kerberos tools can reach them from a workstation. Both routes below need the `krb5.conf` described in [Call a service with a Kerberos ticket](call-the-apis.md#call-a-service-with-a-kerberos-ticket).

A user changes their own password with `kpasswd`, which asks for the old password and then the new one:

```sh
export KRB5_CONFIG=$PWD/krb5.conf
kpasswd jane.smith@ACS.EXAMPLE.COM
```

An administrator resets a password with the MIT Kerberos `kadmin` tool, signed in as a principal with kadmin rights. The `admin` principal has full kadmin rights:

```sh
export KRB5_CONFIG=$PWD/krb5.conf
kadmin -p admin@ACS.EXAMPLE.COM -q "cpw jane.smith@ACS.EXAMPLE.COM"
```

`kadmin` asks for the `admin` password, then for the new password twice. To let another principal use `kadmin`, list it in `identity.kadminUsers` in your Helm values, with the permissions from the [kadm5.acl format](https://web.mit.edu/kerberos/krb5-latest/doc/admin/conf_files/kadm5_acl.html).

The new password works everywhere at once, because Keycloak, the services and the MQTT broker all check passwords against the KDC.

## Users from another Kerberos realm

People who already have an account in another Kerberos realm can sign in without a local account if you trust that realm. To set up the trust, follow [Let users from another Kerberos realm sign in](cross-realm-sign-in.md). These users appear in **Principals** after their first sign-in, with no permissions, and you grant them access in the same way as local users.

## Next steps

- [Call the ACS APIs](call-the-apis.md): use an account from Postman, `curl` or a script.
- [Use datasets](../data/use-datasets.md): what a user can do with `Device data` access.
- [Authentication reference](../../reference/authentication.md): the built-in accounts, secrets and the User Admin API.
