# Lan Relay

Lan Relay is a self-hosted web app for sending text and files between Windows and Mac. Run the service on one computer and open the same conversation in both browsers. The host keeps messages and attachments so the other device can pick them up later.

## Quick start

The host needs [Node.js 22 or later](https://nodejs.org/). The other device only needs a modern browser. Lan Relay has no third-party npm dependencies.

```sh
git clone https://github.com/WangAndrewXu/lan-relay.git
cd lan-relay
npm start
```

On Windows, you can also double-click `start-windows.bat`. On the host, open `http://localhost:8787`. On another device connected to the same Wi-Fi or local network, open the network address printed in the host terminal. Enter the connection code shown in the terminal on each device. Keep the host awake and the service running during transfers.

If Windows prompts you to allow Node.js through the firewall, allow access on **Private networks** only when you trust the network. If the terminal lists more than one address, choose the address for your shared Wi-Fi or Ethernet network. If the other device cannot connect, check that both devices are on the same local network and that guest Wi-Fi is not isolating them.

## Access from another network

Use Tailscale Serve to reach a Windows host over HTTPS from a Mac on the same private Tailscale network. Files and history stay on the host. This setup does not require port forwarding.

1. Install [Tailscale](https://tailscale.com/download) on both computers, sign in, and confirm both devices are online in the same tailnet.
2. Stop Lan Relay if it is already running. On Windows, double-click `start-windows-private.bat` to listen on `127.0.0.1:8787`. Keep the terminal open.
3. In an elevated PowerShell window on the host, run the following command. Follow the Tailscale prompts if you need to enable HTTPS.

   ```powershell
   tailscale serve --bg http://127.0.0.1:8787
   ```

4. On the Mac, open the `https://…ts.net` address printed by Tailscale and enter the Lan Relay connection code. Use `tailscale serve status` to check the address and forwarding configuration.

Keep the Windows host awake and running Lan Relay. After stopping Lan Relay, double-click `start-windows-private.bat` to make it available again. [Tailscale Serve documentation](https://tailscale.com/docs/reference/tailscale-cli/serve).

## Windows background launcher

In Windows PowerShell, run `./windows-launcher/build.ps1` to build `windows-launcher/LanRelay.exe` with the Windows .NET Framework 4.x C# compiler. Leave the executable in the `windows-launcher` directory. Double-click it to run the service in the background on `127.0.0.1:8787` and open your default browser. Read the connection code from the `connection-code` file in the host's data directory. Use `start-windows.bat` for direct connections from another device on your local network.

## Send and receive

- Type or paste a message and press **Enter** or click **Send**. Press **Shift + Enter** for a new line. Click **Copy** to copy a message.
- Drop files onto a conversation or click **Add files**. Review the selected files and click **Send**. You can send multiple files, up to 10 GB each. Click **Download** to save a received file.
- The other device can open the conversation later to retrieve messages and files. Transfer history remains available after restarting the host service.

## Conversations and deletion

- Opening or refreshing the page starts a new draft. You can also click **+ New** in the sidebar. A conversation appears on the other device after you send the first message or file. Unsent drafts are discarded when you close or refresh the page. Open the same saved conversation on either device to continue it. An unread dot marks new messages in other conversations. Records from older versions appear in **History**.
- Click **Rename** to name a conversation. Names sync between devices. A draft name is saved with the first message or file.
- Click **Delete** beside a message or file, or click **Delete conversation** to remove the conversation and its records. The changes appear on both devices. The host keeps deleted records and attachments for 30 days before purging them. If the service was stopped when a purge was due, it runs the cleanup at the next startup. Files already downloaded to another location remain there.

## Configuration and storage

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | Listening port |
| `LAN_RELAY_HOST` | `0.0.0.0` | Accepts local-network IPv4 connections. Set it to `127.0.0.1` for host-only access. |
| `LAN_RELAY_DATA` | `%LOCALAPPDATA%\LanRelay` on Windows, `~/.lan-relay` on macOS and Linux | Directory for the connection code, conversations, attachments, and deleted records |

- Use plain HTTP only on trusted local networks. Use Tailscale Serve over HTTPS for access from another network. Avoid router port forwarding or Tailscale Funnel.
- Treat the connection code as a shared password. Connected devices can read or delete all conversations and access attachments. To rotate the code, stop the service, move the `connection-code` file out of the data directory, and restart. The service generates a new code and existing browser sessions expire.
- Run one service process per data directory. To back it up, stop the service and copy the entire directory to a secure location. If an unexpected shutdown leaves partial uploads in `staging`, clear that directory while the service is stopped.

## Development and testing

```sh
npm run check
npm test
```

The integration tests start a real server with isolated temporary data. They cover pairing, concurrent sends, downloads, persistence across restarts, renaming, deletion, and legacy data migration. GitHub Actions runs the suite on Windows, macOS, and Linux and compiles the launcher on Windows.

Released under the [MIT License](LICENSE).
