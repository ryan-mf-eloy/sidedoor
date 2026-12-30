# Public access

A provider on the internet cannot reach `localhost`. A tunnel gives your computer a
public address for as long as you need it.

![Public access turned on, with the address of each webhook](screenshots/public-access.webp)

Only the traffic port (`4601`) is exposed. The interface, the API and the agent
connection (`4600`) stay on your computer.

| Tunnel | Account | Address | You need |
| --- | --- | --- | --- |
| Tailscale Funnel | yes | stays the same | [Tailscale](https://tailscale.com/download), with Funnel allowed in your tailnet |
| Cloudflare Tunnel | no | new each time | [`cloudflared`](https://developers.cloudflare.com/tunnel/downloads/) |
| ngrok | yes | depends on your plan | [`ngrok`](https://ngrok.com/download), signed in |

1. Open **Public access** and choose the tunnel. Each one says whether it was found on
   this computer; if something is missing, the screen says what to install or to allow.
2. Look at **What would be reachable**. Protect anything marked *Open to anyone*, one
   by one or all at once.
3. Choose **Turn on**, copy the address of your webhook and paste it at the provider.
4. Save the signing secret the provider shows in the webhook's settings.
5. Turn it off when you are done. Cloudflare and ngrok tunnels also close when
   Sidegate stops; a Tailscale Funnel stays until it is turned off.

> [!WARNING]
> Treat a public address as public. Require authentication or signatures first.

## Tailscale by hand

Sidegate runs these commands for you:

```bash
tailscale funnel --bg 4601
```

```bash
tailscale funnel 4601 off
```

It never runs `tailscale funnel reset`, so other Funnel settings on the computer are
left alone. Funnel needs MagicDNS, HTTPS certificates and the Funnel attribute; see
the [Funnel guide](https://tailscale.com/docs/features/tailscale-funnel). To stay inside your tailnet
use [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) instead.
