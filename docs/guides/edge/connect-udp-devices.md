# Connect a UDP device

Connect a device that sends UDP datagrams to an Edge Agent, such as a robot streaming its position, when the device sits on the plant network outside the edge cluster.

The steps apply to connections that use the UDP driver (`edge-udp`, named "UDP" in the Admin's driver list), which needs ACS 7.0.0 or later. [Connect a device](connect-a-device.md) covers adding the connection and the device in the Admin. [Edge Agent and drivers](../../concepts/edge-agent-and-drivers.md) explains how a driver runs beside the Edge Agent.

## Where the device sends

The device sends to the IP address of the edge host the Edge Agent runs on, on the port set on the connection.

When you save a UDP connection with a port, the Admin writes the port into the Edge Agent's deployment, and the driver's container opens that port on its host (a Kubernetes `hostPort`). A datagram sent to the host's address on that port goes straight to the driver, and the driver sees the device's own address as the sender. Nothing needs editing by hand. If you change the port on the connection, the open port moves with it when the Edge Agent restarts with the new deployment.

The address to use depends on how the Edge Agent is placed:

- On a single-node edge cluster, the address is that machine's address on the plant network. The Edge Agent can be pinned to the machine or left floating.
- On a cluster with several hosts, the Edge Agent must be pinned to one host, and the device sends to that host's address. An Edge Agent that is not pinned can move to another host when it restarts, and the device would then be sending to the wrong machine. Before you add the connection, pin the Edge Agent with **Move** on the node's page.

The Admin checks these rules whenever you save the connection or move its Edge Agent:

- In a cluster that reports more than one host, the Admin refuses to save a connection whose Edge Agent is not pinned, and the message says to move the Edge Agent to a host first.
- In such a cluster, the Admin refuses to move an Edge Agent to **Floating** while the Edge Agent has a UDP connection.
- Each port can be open once on a host. The Admin refuses to save a connection, or to move its Edge Agent, if another connection that can run on the same host already uses the port, and the message names that connection. An Edge Agent that is not pinned (in a single-host cluster) counts as on every host.
- A cluster that reports no hosts yet (not set up, or its edge-sync is not running) might have only one, so the Admin allows the save.

The checks run only in the Admin, when you save, so a connection that breaks them still deploys as it is. The exception is two connections on the same Edge Agent that use the same port and protocol. The edge-agent chart refuses to render that deployment, so Flux on the edge cluster reports the Edge Agent's HelmRelease as not ready, with a message that names both drivers. The change is not deployed until you give one of the connections another port. [Check Flux on an edge cluster](manage-edge-deployments.md#check-flux-on-an-edge-cluster) shows how to read that message.

If you upgraded from ACS 6, check the UDP connections that the upgrade moved to the UDP driver. The upgrade does not check pinning. The upgrade does check ports in the same way as the Admin, and moves a connection without its container if another connection on its host already uses its port.

1. Find each UDP connection whose Edge Agent is on a cluster with more than one host, and pin that Edge Agent with **Move** on the node's page.
2. Find any UDP connection that has no data after the upgrade. Give the connection a free port and save it.

The host passes every datagram for the port to the driver, so a program on the host listening on the same port would stop receiving. Use a port that nothing else on the host uses.

Leave the address of every metric empty and use the Data Selector to pick each value out of the datagram, as the [edge-udp README](../../../edge-udp/README.md#addresses) explains.

## What the network must allow

Datagrams travel from the device to the edge host's port. Nothing travels back, so only that one direction needs allowing:

- On firewalls between the device and the host, allow UDP from the device's address to the host's address on the connection's port.
- On the firewall of the edge host itself (for example `ufw`, `firewalld` or nftables rules), allow UDP in on the port from the device's address or subnet.
- If the Edge Agent's namespace has a Kubernetes network policy that denies ingress by default, add one that lets UDP on the port in from the device's subnet to the Edge Agent's pods. The datagrams keep the device's address, so the policy matches on that address.
- The cluster's network plugin must support `hostPort`. The k3s default (flannel with the CNI `portmap` plugin) does, and other plugins may need `hostPort` support turned on.

## Fast devices: raise the host's receive buffer

The driver asks Linux for an 8 MiB receive buffer on its socket, so a burst of datagrams waits in the kernel while the driver catches up. The edge-agent chart does not pass the driver's [buffer settings](../../../edge-udp/README.md#configuration) to the driver, so the driver always asks for 8 MiB. A stock Linux host caps that at `net.core.rmem_max` (208 KiB) and doubles it, so the driver gets 416 KiB.

If the device sends more than about 1,000 datagrams a second, raise the cap on the edge host, because 416 KiB is enough only below that rate.

Tests during the driver's development measured these losses over 50,000 datagrams sent at 10,000 a second:

| Datagrams | Host left at the default (416 KiB buffer) | `rmem_max` raised (8 MiB buffer) |
|---|---|---|
| 100 bytes | 863 lost (1.7%) | none lost |
| JSON | 649 lost (1.3%) | none lost |
| 1,400 bytes | 1,132 lost (2.3%) | none lost |

With the cap raised, no datagrams were lost at 1,000, 2,000, 5,000 or 10,000 a second in any of the three cases. Those runs were on one machine in Docker, so treat them as a guide and not a promise for every host.

To raise the cap, on the edge host as root:

```sh
sysctl -w net.core.rmem_max=8388608
echo 'net.core.rmem_max = 8388608' > /etc/sysctl.d/90-acs-udp.conf
```

The first command takes effect at once, and the second keeps the setting after a reboot. The driver sets its buffer when it opens the port, so the new cap applies the next time the driver starts, for example when the Edge Agent is next redeployed or its pod restarts.

## Check that the device publishes

- The driver reports `UP` to the Edge Agent once it has opened the port, and the device's metrics start to update.
- If datagrams are lost, the driver logs a warning every 10 seconds in which any were dropped. The warning says how many were dropped and where: in the kernel (raise `rmem_max`) or in the driver's queue to the Edge Agent (the agent is not keeping up). [Bursts and dropped datagrams](../../../edge-udp/README.md#bursts-and-dropped-datagrams) in the edge-udp README describes both counts.
- If nothing arrives at all, check these in order:
  1. The device is sending to the host the Edge Agent is running on.
  2. The port matches the connection.
  3. The host and network firewalls let UDP through.
  4. No network policy blocks the datagrams.

## Related

- [Drivers](../../reference/drivers.md): every driver in ACS
