# APC Companion

APC Companion connects the **Auction Price Capture** World of Warcraft addon to the shared APC price
cloud. Players get the newest prices other players found, and their own scans are shared too, even
when nobody else is online.

**Download:** see [Releases](../../releases/latest). Unzip, start `APC Companion.exe`, then `/reload` in game.

## Updates
From 1.0.1 on, the companion checks for new versions and shows an **Install update** button. It downloads
only from this repository's releases, checks the SHA-256 the APC cloud announces, swaps the files and
restarts. If anything fails, the old version keeps running.

## How it works
- The addon records auction prices in its SavedVariables file (WoW writes it on `/reload` and logout).
- The companion reads that file for every WoW account on the PC, uploads new prices to the APC cloud,
  downloads the newest prices for the player's markets (region, realm, faction), and writes
  `Interface\AddOns\AuctionPriceCapture\NetworkPrices.lua`, which the addon loads on `/reload`.
- In game, the addon also shares prices live over a hidden addon channel, so players without the
  companion get prices from players who run it ("relay").

## What is shared
Item, market (region, realm, faction), price, quantity and when it was seen. Never account,
character or guild names. A PC is identified only by a random key.

## Source
| Path | What |
|---|---|
| `companion/tray/Tray.cs` | `APC Companion.exe`: tray icon, starts the engine, opens the window |
| `companion/companion.js` | Engine: finds WoW, syncs, local window server on 127.0.0.1:8745 |
| `companion/page.js` | The window |
| `board.js`, `cloud/core.js` | SavedVariables parsing, cloud client and price rules |
| `cloud/service.js` | Local test version of the price service |
| `companion/build.ps1` | Builds the release folder and zip |

Build (Windows): `companion\build.ps1 -Node <official node.exe from nodejs.org>`.
Test: `node companion\test-companion.js <a copy of AuctionPriceCapture.lua>`. Self-update:
`node companion\test-update.js <built folder> <zip of a newer test build> <its version>` (make that build with
`build.ps1 -Dev -Version 1.0.2 -Out <folder>`).
