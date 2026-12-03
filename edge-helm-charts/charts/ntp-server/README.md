# NTP server chart (`ntp-server`)

The `ntp-server` chart runs a [chrony](https://chrony-project.org) NTP server on one edge host, using the [`cturra/ntp`](https://github.com/cturra/docker-ntp) image. Use the chart when devices sit on a network with no NTP server of their own, such as the downstream network of a cell gateway.

## How the NTP server works

- The pod uses the host's network, so the server listens on UDP port 123 on every address the host has. Clients point at the host's own address on their network, and no Service or external IP is needed.
- Because the server's address is the host's address, the deployment must be pinned to a host. A deployment with no host fails to render with `hostname is required`.
- chronyd runs with `-x`, so it never changes the host's clock. Keep the host syncing its own clock as before, for example with `systemd-timesyncd`.
- The server answers any client that can reach it. If the server loses all its upstream servers, it keeps serving its own clock at stratum 10, so clients on an isolated network stay consistent with each other.

## Deploy the NTP server

1. In the Admin, open the edge cluster's page, open the **Deployments** tab and select **New Edge Deployment**.
2. In **Name**, type a name for the deployment.
3. In **Host**, choose the host to serve NTP from. Do not leave **Host** as **Floating**.
4. In **Chart**, choose **NTP Server**.
5. In **Values**, enter any of the values below that you want to change, or leave **Values** empty to use the defaults.
6. Select **Create Edge Deployment**.

[Manage edge deployments](../../../docs/guides/edge/manage-edge-deployments.md) explains how to change the values later.

## Values

| Value | Default | Meaning |
|---|---|---|
| `ntpServers` | `0.pool.ntp.org`, `1.pool.ntp.org`, `2.pool.ntp.org` | The upstream servers to take time from. |
| `resources` | Requests `cpu: 10m`, `memory: 16Mi`. Limits `cpu: 100m`, `memory: 64Mi` | The container's resources. |
| `tolerations.specific` | Tolerates the taint `factoryplus.app.amrc.co.uk/specialised` | The pod's tolerations. If you set `tolerations.specific`, include the default toleration as well, or the pod cannot run on a host with that taint. |

For example, to take time from your own servers:

```yaml
ntpServers:
  - ntp1.example.com
  - ntp2.example.com
```

ACS fills in `name`, `uuid` and `hostname` from the deployment.

## Check the NTP server

On the host, `sudo ss -ulpn 'sport = :123'` should show `chronyd`.

From a client, query the host's address without changing the client's clock:

```sh
# Windows
w32tm /stripchart /computer:192.0.2.10 /samples:3 /dataonly
# Linux, with chrony installed
sudo chronyd -Q 'server 192.0.2.10 iburst'
```

Replace `192.0.2.10` with the host's address on the client's network.
